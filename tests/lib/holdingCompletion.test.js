import { describe, expect, it } from 'vitest'
import {
  buildHoldingCompletion,
  buildCompletionWorkflowCue,
  completionBook,
  readCompletionHistory,
  readCompletionFinancialErrors,
} from '../../src/lib/holdingCompletion.js'

import { completionReadings, holding, history } from '../fixtures/holding-completion.js'

const build = (rows, extra = {}) =>
  buildHoldingCompletion({
    portfolioId: 'me',
    readings: completionReadings(rows),
    history: history(),
    ...extra,
  })
const financial = { code: '2330', eps: 0, quarter: '2026Q2', source: '本人輸入' }

describe('#881 completion presence and scope, independent of freshness', () => {
  it('deduplicates double missing by code, sorts full >6 rows by Unicode, excludes closed positions', () => {
    const data = build(
      ['8', '2', '1', '9', '7', '6', '3', '4']
        .map((code) => holding(code))
        .concat([holding('2'), holding('0', { qty: 0 })])
    )
    expect(data.rows.map((r) => r.code)).toEqual(['1', '2', '3', '4', '6', '7', '8', '9'])
    expect([data.count, data.targetCount, data.financialCount]).toEqual([8, 8, 8])
    expect(buildCompletionWorkflowCue(data).items).toHaveLength(6)
    expect(buildCompletionWorkflowCue(data).targetTab).toBe('holdings')
  })
  it('target-only, fundamentals-only, reference-only with/without financial history', () => {
    const data = build([holding()], {
      history: history({ fundamentals: { terminal: true, value: { 2330: financial } } }),
    })
    expect(data.rows[0].fundamentals.state).toBe('available')
    expect([data.targetCount, data.financialCount]).toEqual([1, 0])
    const reference = history({
      targets: { terminal: true, value: { 2330: { reports: [{ targetPrice: 120 }] } } },
    })
    const referenceData = build([holding()], { history: reference })
    expect(referenceData.rows[0].target.state).toBe('reference-only')
    expect([referenceData.targetCount, referenceData.financialCount]).toEqual([0, 1])
    reference.fundamentals.value = { 2330: financial }
    expect(build([holding()], { history: reference }).count).toBe(0)
  })
  it('unknown is separate; invalid qty is never empty or a confirmed gap, inapplicable ETF is not missing', () => {
    const cold = build([holding()], { history: null })
    expect([cold.count, cold.unknownCount, cold.status]).toEqual([0, 1, '補齊狀態尚未確認。'])
    expect(buildCompletionWorkflowCue(cold)).toBeNull()
    expect(build([holding('2330', { qty: NaN })]).unknownCount).toBe(1)
    expect(build([holding('0050', { type: 'ETF' })]).status).toBe('目前持倉沒有待補齊資料。')
    expect(build([]).status).toBe('目前沒有持股，沒有待補齊項目。')
  })
  it('known missing plus unknown, including two states on one code', () => {
    const data = build([holding(), holding('2317', { qty: 'bad' })], {
      history: history({ fundamentals: { terminal: false } }),
    })
    expect([data.count, data.targetCount, data.unknownCount]).toEqual([1, 1, 2])
    expect(data.rows[0].fundamentals.state).toBe('unknown')
    expect(data.unknownRows.map((r) => r.code)).toEqual(['2317'])
    expect(data.status).toBe('補齊狀態尚未確認。')
  })
  it('retains legal zero/undated financial history, ignores metadata-only, NaN and foreign code', () => {
    for (const invalid of [
      { updatedAt: '2026-10-17', source: 'cache' },
      { eps: NaN },
      { code: '2317', eps: 1 },
    ]) {
      expect(
        build([holding()], {
          history: history({ fundamentals: { terminal: true, value: { 2330: invalid } } }),
        }).financialCount
      ).toBe(1)
    }
    const data = build([holding()], {
      history: history({
        holdingDossiers: {
          terminal: true,
          value: [
            { code: '2330', fundamentals: financial, freshness: { fundamentals: 'missing' } },
          ],
        },
      }),
    })
    expect(data.financialCount).toBe(0)
    expect(data.rows[0].fundamentals.values).toContain('EPS 0（2026Q2）')
    expect(data.rows[0].fundamentals.values).not.toContain('來源日期未知')

    const undated = build([holding()], {
      history: history({
        holdingDossiers: {
          terminal: true,
          value: [{ code: '2330', fundamentals: { code: '2330', eps: 0 } }],
        },
      }),
    })
    expect(undated.financialCount).toBe(0)
    expect(undated.rows[0].fundamentals.values).toContain('EPS 0')
    expect(undated.rows[0].fundamentals.values).toContain('來源日期未知')
  })
  it('rejects old portfolio / old holdings-version live data even for the same code', () => {
    const readings = completionReadings([holding()])
    const scope = completionBook(readings, 'me').scope
    const live = { portfolioId: 'other', scope, fundamentals: { 2330: financial }, targets: {} }
    expect(build([holding()], { readings, live }).financialCount).toBe(1)
    live.portfolioId = 'me'
    expect(build([holding()], { readings, live }).financialCount).toBe(0)
    expect(
      build([holding()], { readings: completionReadings([holding()], 'me', 2), live })
        .financialCount
    ).toBe(1)
    expect(build([holding()], { readings: completionReadings([holding()], 'other') }).status).toBe(
      '補齊狀態尚未確認。'
    )
  })
  it('read histories distinguishes missing, unreadable encrypted bytes and scope identities', async () => {
    const absent = await readCompletionHistory('me', { getItem: () => null })
    expect(Object.values(absent).every((r) => r.terminal)).toBe(true)
    const broken = await readCompletionHistory('me', { getItem: () => '{' })
    expect(Object.values(broken).every((r) => !r.terminal)).toBe(true)
    const read = await readCompletionHistory('other', {
      getItem: (key) =>
        key === 'pf-other-fundamentals-v1' ? JSON.stringify({ 2330: financial }) : null,
    })
    expect(read.fundamentals.portfolioId).toBe('other')
    expect(read.fundamentals.value).toEqual({ 2330: financial })
  })
})

it('#881 preserves Saturday report provenance and never passes a report day to trading-date formatting', () => {
  const report = {
    firm: '測試券商',
    targetPrice: 120,
    date: '2026-10-17',
    sourceDocumentId: 'synthetic-owner-record',
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: 'synthetic-881',
      binding: {
        code: '2330',
        firm: '測試券商',
        target: 120,
        reportDate: '2026-10-17',
        source: 'synthetic-owner-record',
      },
    },
  }
  const data = build([holding()], {
    history: history({ targets: { terminal: true, value: { 2330: { reports: [report] } } } }),
  })
  expect(data.targetCount).toBe(0)
  expect(data.financialCount).toBe(1)
  expect(data.rows[0].target.state).toBe('available')
  expect(data.rows[0].target.values[0]).toContain('2026-10-17(Sat)')
})

it('#881 completion does not mutate old target-only rows or freshness when financial-only data is missing', () => {
  const dossier = {
    code: '2330',
    targets: [{ targetPrice: 120 }],
    fundamentals: null,
    freshness: { fundamentals: 'missing', targets: 'unverified' },
  }
  const before = JSON.stringify(dossier)
  const data = build([holding()], {
    history: history({ holdingDossiers: { terminal: true, value: [dossier] } }),
  })
  expect(data.targetCount).toBe(0)
  expect(data.financialCount).toBe(1)
  expect(JSON.stringify(dossier)).toBe(before)
})

it('#881 reuses settled per-code history after a book revision, while rejecting another portfolio', () => {
  const readings = completionReadings([holding()], 'me', 2)
  const scope = completionBook(readings, 'me').scope
  const live = {
    portfolioId: 'me',
    scope,
    dossiers: [
      {
        code: '2330',
        completionPortfolioId: 'me',
        completionScope: 'old-book',
        fundamentals: { eps: 3 },
      },
    ],
  }
  expect(build([holding()], { readings, live }).financialCount).toBe(0)
  live.dossiers[0].completionPortfolioId = 'other'
  expect(build([holding()], { readings, live }).financialCount).toBe(1)
})

it('#881 attributes financial failures to the requested dataset and keeps the original reason', () => {
  const quota = { reason: 'quota-exceeded' }
  const timeout = { reason: 'api-timeout' }
  expect(readCompletionFinancialErrors({ error: quota }, ['valuation'])).toEqual({})
  expect(
    readCompletionFinancialErrors(
      {
        data: { revenue: [{ revenue: 1 }] },
        error: quota,
        datasets: { institutional: { error: quota } },
      },
      ['institutional', 'revenue']
    )
  ).toEqual({})
  expect(
    readCompletionFinancialErrors(
      { data: {}, datasets: { revenue: { error: timeout } }, error: quota },
      ['institutional', 'revenue']
    )
  ).toEqual({ revenue: timeout })
  expect(
    readCompletionFinancialErrors({ data: null, error: quota }, ['institutional', 'revenue'])
  ).toEqual({ revenue: quota })
  expect(readCompletionFinancialErrors(null, ['revenue'], timeout)).toEqual({ revenue: timeout })
})

// Keep the UI holding-set identity independent of asynchronous read generations.
it('keeps view scope across prices but cancels it on holding-set or portfolio changes', () => {
  const first = completionBook(completionReadings([holding('2330', { price: 100 })]), 'me')
  const quote = completionBook(completionReadings([holding('2330', { price: 101 })], 'me', 2), 'me')
  expect(quote.scope).not.toBe(first.scope)
  expect(quote.viewScope).toBe(first.viewScope)
  expect(
    completionBook(completionReadings([holding('2330'), holding('2317')]), 'me').viewScope
  ).not.toBe(first.viewScope)
  expect(
    completionBook(completionReadings([holding('2330')], 'other'), 'other').viewScope
  ).not.toBe(first.viewScope)
})
