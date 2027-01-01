// @ts-check
import { describe, it, expect } from 'vitest'
import {
  mergeFinmindHistory,
  readFinmindHistory,
  buildFinmindFailureRows,
} from '../../src/lib/finmindHistory.js'
import { summarizeFinMindDailyConfirmation } from '../../src/lib/finmindPromptRuntime.js'

const old = [{ date: '2026-10-15', per: 20, pbr: 2 }]
const failure = (reason = 'api-timeout') => ({
  error: { reason },
  degraded: true,
  fetchedAt: '2026-10-17T12:00:00+08:00',
})

describe('#1478 historical data and current attempt are independent', () => {
  for (const reason of ['quota-exceeded', 'api-timeout', 'upstream-schema-error']) {
    for (const incoming of [
      [],
      [{ date: '2026-10-17', per: NaN }],
      [{ date: '2026-10-14', per: 99 }],
      [{ per: 99 }],
      [{ code: '9999', date: '2026-10-17', per: 99 }],
    ]) {
      it(`${reason} keeps original values/provenance for ${JSON.stringify(incoming)}`, () => {
        const base = { valuation: old }
        const next = mergeFinmindHistory(
          base,
          { valuation: incoming },
          { valuation: failure(reason) },
          '2330'
        )
        const twice = mergeFinmindHistory(base, next, next.datasets, '2330')
        expect(twice.valuation).toBe(old)
        expect(twice.datasets.valuation.error.reason).toBe(reason)
        const [row] = buildFinmindFailureRows([{ code: '2330', finmind: twice }])
        expect(row.history.sourceDate).toBe('2026-10-15')
        expect(row.history.values).toEqual(['本益比: 20', '股價淨值比: 2'])
      })
    }
  }
  it('only comparable newer complete data replaces base; healthy empty retains its original meaning', () => {
    const newer = [{ date: '2026-10-16', per: 21 }]
    expect(
      mergeFinmindHistory(
        { valuation: old },
        { valuation: newer },
        { valuation: failure() },
        '2330'
      ).valuation
    ).toBe(newer)
    expect(
      mergeFinmindHistory(
        { valuation: [{ per: 20 }] },
        { valuation: newer },
        { valuation: failure() },
        '2330'
      ).valuation
    ).toEqual([{ per: 20 }])
    expect(
      mergeFinmindHistory({ valuation: old }, { valuation: [] }, {}, '2330').valuation
    ).toEqual([])
    expect(
      mergeFinmindHistory(
        { valuation: old },
        { valuation: [{ date: '2026-10-14', per: 1 }] },
        { valuation: { freshness: 'cached' } },
        '2330'
      ).valuation
    ).toBe(old)
  })
  it('zero is data; metadata/booleans/arrays/nonfinite and incomplete institutional nets are not', () => {
    expect(readFinmindHistory('revenue', [{ revenue: 0 }], '2330')?.sourceDate).toBeNull()
    for (const per of [null, undefined, true, [20], {}, Infinity, NaN])
      expect(readFinmindHistory('valuation', [{ date: '2026-10-15', per }], '2330')).toBeNull()
    expect(readFinmindHistory('institutional', [{ foreign: 0, investment: 0 }], '2330')).toBeNull()
    expect(
      buildFinmindFailureRows([
        {
          code: '2330',
          finmind: {
            datasets: {
              valuation: { ...failure(), fallbackSnapshot: { snapshotDate: '2026-10-15' } },
            },
          },
        },
      ])[0].history
    ).toBeNull()
  })
})

describe('#1478 confirmation checks failure before dates', () => {
  for (const key of ['institutional', 'valuation', 'margin']) {
    for (const state of [
      failure(),
      failure('analysis-unavailable'),
      { degraded: true },
      { freshness: 'fallback' },
      { provenance: { fallbackReason: 'cache-fallback' } },
    ]) {
      it(`${key} with current rows cannot confirm ${JSON.stringify(state)}`, () => {
        const finmind = Object.fromEntries(
          ['institutional', 'valuation', 'margin'].map((k) => [k, [{ date: '2026-10-15' }]])
        )
        finmind.datasets = { [key]: state }
        const result = summarizeFinMindDailyConfirmation(
          [{ code: '2330', finmind }],
          '2026-10-15',
          {
            now: new Date('2026-10-15T22:00:00+08:00'),
          }
        )
        expect(result.coreConfirmed).toBe(false)
        expect(result.coverage[0].datasets[key].status).toBe('pending')
        for (const healthy of ['institutional', 'valuation', 'margin'].filter((k) => k !== key))
          expect(result.coverage[0].datasets[healthy].status).toBe('confirmed')
      })
    }
  }
})

it('#1478 mixed scopes never borrow a date/value from another stock or healthy dataset', () => {
  const dossiers = [
    {
      code: '2330',
      finmind: {
        valuation: [{ date: '2026-10-15', per: 20 }],
        revenue: [{ revenue: 0 }],
        datasets: {
          valuation: failure(),
          revenue: failure('quota-exceeded'),
          financials: { data: [], error: null },
        },
      },
    },
    {
      code: '2454',
      finmind: { valuation: [], datasets: { valuation: failure('upstream-schema-error') } },
    },
  ]
  const rows = buildFinmindFailureRows(dossiers)
  expect(
    rows.map((row) => [row.code, row.dataset, row.reason, row.history?.sourceDate ?? null])
  ).toEqual([
    ['2330', 'valuation', 'api-timeout', '2026-10-15'],
    ['2330', 'revenue', 'quota-exceeded', null],
    ['2454', 'valuation', 'schema-error', null],
  ])
  expect(rows[1].history.values).toEqual(['營收: 0'])
  expect(rows[2].history).toBeNull()
})

it('#1478 newer but incomplete range is not allowed to replace saved complete history', () => {
  const next = mergeFinmindHistory(
    { valuation: old },
    { valuation: [{ date: '2026-10-16', per: 99 }] },
    { valuation: { ...failure(), rangeCoverage: { failed: ['2026-10-15'] } } },
    '2330'
  )
  expect(next.valuation).toBe(old)
})

it('#1478 healthy cached empty results keep their dataset absence semantics', () => {
  expect(
    mergeFinmindHistory(
      { valuation: old },
      { valuation: [] },
      { valuation: { freshness: 'cached', error: null } },
      '2330'
    ).valuation
  ).toEqual([])
})

it('#1478 malformed saved arrays and unknown dataset metadata cannot fabricate historical data', () => {
  expect(readFinmindHistory('valuation', Array(2), '2330')).toBeNull()
  expect(readFinmindHistory('__proto__', [{ per: 20 }], '2330')).toBeNull()
  expect(
    buildFinmindFailureRows([
      {
        code: '2330',
        finmind: { datasets: JSON.parse('{"__proto__":{"error":{"reason":"api-timeout"}}}') },
      },
    ])
  ).toEqual([])
})

it('#1478 a saved valid historical row survives malformed neighbors; partial candidate cannot replace it', () => {
  const rows = [
    { date: '2026-10-15', per: 20 },
    { date: '2026-10-16', per: Infinity },
  ]
  const kept = mergeFinmindHistory(
    { valuation: rows },
    {
      valuation: [
        { date: '2026-10-17', per: 99 },
        { date: '2026-10-16', per: null },
      ],
    },
    { valuation: failure() },
    '2330'
  )
  expect(kept.valuation).toEqual([{ date: '2026-10-15', per: 20 }])
  const [row] = buildFinmindFailureRows([{ code: '2330', finmind: kept }])
  expect(row.history.sourceDate).toBe('2026-10-15')
  expect(row.history.values).toEqual(['本益比: 20'])
})

it('#1478 an empty perDataset map does not erase a legacy non-quota failure', () => {
  const finmind = {
    institutional: [{ date: '2026-10-15' }],
    valuation: [{ date: '2026-10-15' }],
    margin: [{ date: '2026-10-15' }],
    datasets: {},
    degraded: true,
    error: { reason: 'api-timeout' },
  }
  const result = summarizeFinMindDailyConfirmation([{ code: '2330', finmind }], '2026-10-15', {
    now: '2026-10-15T22:00:00+08:00',
  })
  expect(result.coreConfirmed).toBe(false)
  expect(result.coverage[0].datasets.valuation).toMatchObject({
    status: 'pending',
    reason: 'api-timeout',
  })
})

describe('#1478 successful official routing fallback is not failed historical data', () => {
  it('keeps a non-routing cache-fallback pending even with live FinMind provenance', () => {
    const finmind = Object.fromEntries(
      ['institutional', 'valuation', 'margin'].map((key) => [key, [{ date: '2026-10-15' }]])
    )
    finmind.datasets = {
      institutional: {
        data: finmind.institutional,
        source: 'finmind',
        provenance: { source: 'finmind', freshness: 'live', fallbackReason: 'cache-fallback' },
      },
    }
    const result = summarizeFinMindDailyConfirmation([{ code: '2330', finmind }], '2026-10-15', {
      now: '2026-10-15T22:00:00+08:00',
    })
    expect(result.coreConfirmed).toBe(false)
    expect(result.coverage[0].datasets.institutional.status).toBe('pending')
  })
  for (const reason of ['twse-failed', 'tpex-failed'])
    for (const freshness of ['live', 'cached']) {
      it(`${reason}/${freshness} confirms a complete live FinMind result`, () => {
        const finmind = Object.fromEntries(
          ['institutional', 'valuation', 'margin'].map((key) => [key, [{ date: '2026-10-15' }]])
        )
        finmind.datasets = {
          institutional: {
            data: finmind.institutional,
            error: null,
            degraded: false,
            source: 'finmind',
            provenance: { source: 'finmind', freshness, fallbackReason: reason },
          },
        }
        expect(
          summarizeFinMindDailyConfirmation([{ code: '2330', finmind }], '2026-10-15', {
            now: '2026-10-15T22:00:00+08:00',
          }).coreConfirmed
        ).toBe(true)
      })
    }
})

it('#1478 news/risk retain their existing contracts and never receive an unverified zero-history claim', () => {
  const news = [{ date: '2026-10-15', title: 'synthetic news' }]
  const risk = { active: [{ date: '2026-10-15', type: 'warning' }], source: null }
  const datasets = {
    news: { error: { reason: 'quota-exceeded' } },
    risk: { error: { reason: 'api-timeout' } },
  }
  const failed = mergeFinmindHistory(
    { news, risk },
    { news: [], risk: { active: [], source: null } },
    datasets,
    '2330'
  )
  expect(failed.news).toBe(news)
  expect(failed.risk).toBe(risk)
  expect(buildFinmindFailureRows([{ code: '2330', finmind: failed }])).toEqual([])
  expect(mergeFinmindHistory({}, { news }, { news: { freshness: 'cached' } }, '2330').news).toBe(
    news
  )
  expect(
    mergeFinmindHistory(
      {},
      { news },
      { news: { ...failure('quota-exceeded'), freshness: 'stale-fallback' } },
      '2330'
    ).news
  ).toBe(news)
  expect(
    mergeFinmindHistory({ risk }, { risk: { active: [], source: null } }, {}, '2330').risk.active
  ).toEqual([])
})

it('#1478 renderer and reducer use the same per-key legacy metadata fallback', () => {
  const finmind = {
    valuation: old,
    margin: [{ date: '2026-10-15', marginBalance: 0 }],
    datasets: { valuation: failure() },
    __meta: { perDataset: { margin: failure('quota-exceeded') } },
  }
  expect(
    buildFinmindFailureRows([{ code: '2330', finmind }]).map((row) => [row.dataset, row.reason])
  ).toEqual([
    ['valuation', 'api-timeout'],
    ['margin', 'quota-exceeded'],
  ])
})

it('#1478 optional legacy failure does not contaminate required healthy datasets when the primary map is empty', () => {
  const finmind = Object.fromEntries(
    ['institutional', 'valuation', 'margin'].map((key) => [key, [{ date: '2026-10-15' }]])
  )
  finmind.datasets = {}
  finmind.__meta = { perDataset: { shareholding: failure() } }
  finmind.error = { reason: 'api-timeout' }
  const result = summarizeFinMindDailyConfirmation([{ code: '2330', finmind }], '2026-10-15', {
    now: '2026-10-15T22:00:00+08:00',
  })
  expect(result.coreConfirmed).toBe(true)
  expect(result.coverage[0].datasets.shareholding.status).toBe('pending')
})

it('PD-96 M3: legacy corrupted financials quarter omits Revenue from failure-row history values', () => {
  const legacyBrokenQuarter = {
    date: '2025-12-31',
    quarter: '2025Q4',
    statementPeriodMode: 'reported-unverified',
    monthlyRevenueQuarterSum: 100_000,
    reportedRevenue: 300_000,
    Revenue: 100_000,
    GrossProfit: 120_000,
    EPS: 3.5,
    statementWarnings: ['revenue-period-mismatch:300000:100000:4'],
  }
  const merged = mergeFinmindHistory(
    { financials: [legacyBrokenQuarter] },
    { financials: [] },
    { financials: failure('quota-exceeded') },
    '2330'
  )
  const [row] = buildFinmindFailureRows([{ code: '2330', finmind: merged }])
  expect(row.dataset).toBe('financials')
  expect(row.history?.values.some((text) => text.startsWith('營收:'))).toBe(false)
  expect(row.history?.values).toContain('每股盈餘: 3.5')
})
