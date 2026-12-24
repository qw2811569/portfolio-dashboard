// @ts-check
import {
  averageTargetFromEntry,
  summarizeTargetReportsForPrompt,
} from '../../src/lib/reportUtils.js'
import { buildTodayActions } from '../../src/lib/holdingsActionRail.js'
import { buildHoldingsFilterModel } from '../../src/lib/holdingsFilters.js'
import { buildScenarioFingerprintFromDossier } from '../../src/lib/brainRuntime.js'
import {
  buildTaiwanMarketSignals,
  formatTaiwanMarketSignals,
} from '../../src/lib/dailyAnalysisRuntime.js'
import { buildBatchTargetContextLines } from '../../src/lib/stockSignalsBatch.js'
import { formatFrameworkSections } from '../../src/lib/analysisFramework.js'
import { describe, expect, it, vi, afterEach } from 'vitest'
import {
  parseTargetReportDay,
  resolveTargetPriceAsOf,
  readTargetEligibility,
  qualifyTargetReport,
  qualifyTargetAggregate,
} from '../../src/lib/targetEligibility.js'
import {
  computeTargetConsensus,
  resolveOperationalTarget,
  sanitizeTargetFinancialEvidence,
} from '../../src/lib/targetConsensus.js'
import { createPersonalTargetOrigin } from '../../src/lib/targetProvenance.js'
import {
  buildValuationSlice,
  buildHoldingDetailDossier,
} from '../../src/lib/holdingDetailDossier.js'
import { buildPriceDeviationBadgeMeta } from '../../src/lib/priceDeviation.js'
import { buildDashboardHeadline } from '../../src/lib/dashboardHeadline.js'
import { buildReportRefreshCandidates } from '../../src/lib/reportRefreshRuntime.js'
import {
  buildHoldingDossiers,
  buildDailyHoldingDossierContext,
  buildResearchHoldingDossierContext,
} from '../../src/lib/dossierUtils.js'

const code = 'SYNTH'
const today = '2026-10-10'
const position = {
  code,
  name: '合成資料',
  price: 10,
  qty: 2,
  cost: 9,
  value: 20,
  pnl: 2,
  pct: 11,
  asOf: today,
}
// Independent evidence fixture. Expected outcomes are handwritten, not derived from the reader.
function report(firm = '測試證券甲', target = 12, date = '2026-10-08') {
  const sourceUrl = `https://example.test/original/${firm}`
  return {
    code,
    firm,
    target,
    date,
    sourceUrl,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: `attest-${firm}-${date}`,
      binding: { code, firm, target, reportDate: date, source: sourceUrl },
    },
  }
}
function dossier(targets = []) {
  return {
    code,
    name: '合成資料',
    position,
    targets,
    finmind: {},
    freshness: { targets: 'fresh', analyst: 'fresh' },
  }
}
afterEach(() => vi.useRealTimers())

describe('target eligibility containment', () => {
  it.each([
    '2026-02-30',
    '2026-13-01',
    '2026-00-01',
    '2026-10',
    '10/08',
    '2026-10-08T00:00:00Z',
    true,
    [],
    new Date(),
  ])('rejects imprecise, rollover and non-day input %#', (value) =>
    expect(parseTargetReportDay(value)).toBeNull()
  )
  it('round-trips valid complete days without inventing a day', () => {
    expect(parseTargetReportDay('2026/10/08')).toBe('2026-10-08')
    expect(parseTargetReportDay('2024-02-29')).toBe('2024-02-29')
  })
  it.each([null, 0, -1, NaN, Infinity, true, [12], new Date(), { valueOf: () => 12 }])(
    'rejects malformed observation values %#',
    (target) => {
      const row = report()
      row.target = target
      expect(qualifyTargetReport(row, { code, today }).eligible).toBe(false)
    }
  )
  it.each([
    (row) => ({ ...row, date: null }),
    (row) => ({ ...row, date: '2026-10-11' }),
    (row) => ({ ...row, date: '2026-02-30' }),
    (row) => ({ ...row, sourceUrl: '' }),
    (row) => ({ ...row, firm: '外資' }),
    (row) => ({ ...row, targetType: 'per-band' }),
    (row) => ({ ...row, provenance: { ...row.provenance, evidenceKind: 'source-verified' } }),
    (row) => ({ ...row, provenance: { ...row.provenance, ingestionChannel: 'ocr' } }),
    (row) => ({
      ...row,
      provenance: { ...row.provenance, binding: { ...row.provenance.binding, code: 'OTHER' } },
    }),
    (row) => ({ ...row, date: '2026-10-07' }),
    (row) => ({ ...row, target: 15 }),
    (row) => ({ ...row, conflict: true }),
  ])('requires matching source evidence, date, identity and owner operation %#', (mutate) => {
    expect(qualifyTargetReport(mutate(report()), { code, today }).eligible).toBe(false)
  })
  it('legacy collection dates and stored verified words do not mint authority', () => {
    const raw = {
      firm: '測試證券',
      target: 12,
      date: null,
      updatedAt: today,
      publishedAt: today,
      verified: true,
    }
    const state = readTargetEligibility(dossier([raw]), { today })
    expect(state).toMatchObject({ targetPresence: 'reference-only', freshness: 'unverified' })
    expect(
      computeTargetConsensus({
        code,
        targets: [raw],
        currentPrice: 10,
        today,
        currentPriceAsOf: today,
      })
    ).toBeNull()
    expect(state.rows[0].row).toEqual(raw)
  })
  it('deduplicates each firm and isolates same-day contradictory values', () => {
    const state = readTargetEligibility(
      dossier([
        report('測試證券甲'),
        report('測試證券甲'),
        report('測試證券乙', 14),
        report('測試證券乙', 15),
      ]),
      { today }
    )
    expect(state.contributions).toHaveLength(1)
    expect(state.rows.filter((row) => row.dateStatus === 'conflict')).toHaveLength(2)
    expect(
      computeTargetConsensus({ code, targets: state.rows.map((row) => row.row), today })
        ?.ownerAttestedFirmCount
    ).toBe(1)
  })
  it('does not release unresolved isolation after serialize/hydrate', () => {
    const input = {
      ...dossier([report()]),
      targetConflicts: [{ firm: '測試證券甲', resolved: false }],
    }
    expect(
      readTargetEligibility(JSON.parse(JSON.stringify(input)), { today }).contributions
    ).toHaveLength(0)
  })
  it('fresh and stale values contribute independently, never borrow a newer date', () => {
    const result = computeTargetConsensus({
      code,
      targets: [report('測試證券甲', 12), report('測試證券乙', 99, '2026-01-01')],
      currentPrice: 10,
      currentPriceAsOf: today,
      today,
    })
    expect(result?.avgTarget).toBe(12)
    expect(result?.coverageCount).toBe(1)
    expect(result?.ownerAttestedFirmCount).toBe(1)
    expect(result?.upside).toBe(20)
  })
  it('as-of is required for distance even with a qualified source', () => {
    const d = dossier([report()])
    d.position = { ...position }
    delete d.position.asOf
    expect(resolveOperationalTarget(d.position, d, { today })).toBeNull()
    expect(
      computeTargetConsensus({ code, targets: d.targets, currentPrice: 10, today })?.upside
    ).toBeNull()
  })
  it('does not promote unknown personal scalar; attested personal and legacy thesis remain separate', () => {
    expect(
      resolveOperationalTarget({ ...position, targetPrice: 12 }, dossier(), { today })
    ).toBeNull()
    const holding = {
      ...position,
      targetPrice: 12,
      targetOrigin: createPersonalTargetOrigin(code, 12),
    }
    expect(resolveOperationalTarget(holding, dossier(), { today })?.source).toBe('personal')
    expect(
      resolveOperationalTarget(position, { ...dossier(), thesis: { targetPrice: 12 } }, { today })
        ?.source
    ).toBe('thesis')
  })
  it('unknown mean/count scalar cannot supply a deviation badge', () => {
    expect(
      buildPriceDeviationBadgeMeta({
        ...position,
        targetMeanPrice: 15,
        targetCoverageCount: 10,
        targetPrice: 12,
      })
    ).toBeNull()
  })
  it('stats require separate sample/source/as-of binding; dates alone do not qualify', () => {
    const aggregate = {
      meanTarget: 12,
      firmsCount: 4,
      rateDate: '2026-10-08',
      sourceUrl: 'https://example.test/statistics',
    }
    expect(qualifyTargetAggregate(aggregate, { code, today })).toBeNull()
    aggregate.provenance = {
      evidenceKind: 'verified-statistic',
      sampleScope: 'forecast sample',
      binding: {
        code,
        source: aggregate.sourceUrl,
        asOf: aggregate.rateDate,
        value: 12,
        sampleCount: 4,
      },
    }
    expect(qualifyTargetAggregate(aggregate, { code, today })?.count).toBe(4)
    expect(
      computeTargetConsensus({
        code,
        targetAggregate: aggregate,
        currentPrice: 10,
        currentPriceAsOf: today,
        today,
      })?.evidenceKind
    ).toBe('verified-statistic')
  })
  it('cached evidence never trusts its average/flags or other stock binding', () => {
    expect(
      sanitizeTargetFinancialEvidence({
        targetConsensus: { avgTarget: 12, upside: 20, verified: true },
      }).targetConsensus
    ).toBeNull()
    const targetConsensus = computeTargetConsensus({
      code,
      targets: [report()],
      currentPrice: 10,
      currentPriceAsOf: today,
      today,
    })
    expect(
      sanitizeTargetFinancialEvidence({ targetConsensus }, { code: 'OTHER', today }).targetConsensus
    ).toBeNull()
    expect(
      sanitizeTargetFinancialEvidence({ targetConsensus }, { code, today }).targetConsensus
        ?.avgTarget
    ).toBe(12)
  })
  it('natural dossier and prompt paths keep references and honest empty consensus without NaN', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
    const d = dossier([{ firm: '測試證券甲', target: 12, date: null }])
    const detail = buildHoldingDetailDossier({ code, holdings: [position], holdingDossiers: [d] })
    expect(detail.valuation.targetPrice).toBeNull()
    expect(detail.valuation.targetPresence).toBe('reference-only')
    expect(detail.freshness.statuses.targets).toBe('unverified')
    expect(buildValuationSlice(position, d, code).targetConsensus).toBeNull()
    for (const output of [
      buildDailyHoldingDossierContext(d, {}),
      buildResearchHoldingDossierContext(d),
    ]) {
      expect(output).toContain('報告日期不明')
      expect(output).not.toMatch(/NaN|undefined/)
    }
    expect(buildDashboardHeadline([d], { viewMode: 'insider-compressed' }).headline).not.toMatch(
      /上緣|待補齊/
    )
    expect(
      buildReportRefreshCandidates({ holdings: [position], dossierByCode: new Map([[code, d]]) })
    ).toEqual([])
    const missingOther = { ...d, freshness: { ...d.freshness, analyst: 'missing' } }
    expect(
      buildReportRefreshCandidates({
        holdings: [position],
        dossierByCode: new Map([[code, missingOther]]),
      })[0].score
    ).toBe(4)
  })
})

describe('prompt reader containment', () => {
  function clock() {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
  }
  const framework = {
    mode: 'event-driven',
    reason: '測試',
    sections: ['風險控制', '估值區間', '交易計畫'],
  }
  it('batch reference-only never becomes an actionable broker line', () => {
    clock()
    const d = dossier([{ firm: '未核對', target: 140, date: null }])
    const result = buildBatchTargetContextLines({
      dossier: d,
      change: { price: 100, changePct: 2, totalPct: 3 },
    })
    expect(result).not.toContain('券商目標 ')
    expect(result).toContain('報告日期不明')
    expect(result.split('\n').filter((line) => !line.startsWith('券商目標價資格：'))).toEqual([
      '價 100 · 今日 +2.00% · 累計 +3.0%',
    ])
  })
  it('framework risk control preserves reference qualification', () => {
    clock()
    const result = formatFrameworkSections(
      framework,
      dossier([{ firm: '未核對', target: 140, date: null }])
    )
    const risk = result.split('\n').find((line) => line.startsWith('- 風險控制'))
    expect(risk).not.toContain('目標價 140，')
    expect(risk).toContain('目前無可核對的券商共識')
    expect(risk).toContain('需確認停損與部位大小')
  })
  it('framework valuation does not count references as valuation inputs', () => {
    clock()
    const result = formatFrameworkSections(
      framework,
      dossier([{ firm: '未核對', target: 140, date: null }])
    )
    const valuation = result.split('\n').find((line) => line.startsWith('- 估值區間'))
    expect(valuation).not.toContain('目標價數 1 筆')
    expect(valuation).toContain('不可計算距離')
    expect(result.split('\n').filter((line) => !/^\- (風險控制|估值區間)/.test(line))).toEqual([
      '分析框架：event-driven',
      '原因：測試',
      '- 交易計畫：結合事件日期、法人與估值決定，不要只看單日漲跌',
    ])
  })
  it('qualified prompt composition agrees with distinct owner-attested rows', () => {
    clock()
    const d = dossier([report('測試甲', 120), report('測試乙', 140)])
    for (const result of [
      buildBatchTargetContextLines({ dossier: d }),
      formatFrameworkSections(framework, d),
    ]) {
      expect(result).toContain('ownerAttestedFirmCount=2')
      expect(result).toContain('含本人登錄 2 家')
      expect(result).toContain('evidenceKind=owner-attested')
    }
  })
  it('no observations preserve omitted batch line and derivative explanation', () => {
    clock()
    expect(buildBatchTargetContextLines({ dossier: dossier() })).toBe('')
    expect(buildBatchTargetContextLines({ dossier: dossier(), change: { type: '權證' } })).toBe(
      '（衍生性商品 · 無券商目標價）'
    )
    expect(formatFrameworkSections(framework, dossier())).toContain(
      '- 風險控制：目標價 無，需確認停損與部位大小'
    )
  })
})

describe('empty consumer exits stay explicit and preserve independent signals', () => {
  function clock() {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
  }
  it('action rail keeps a neutral fallback instead of a legacy-scalar sell action', () => {
    clock()
    const holding = { ...position, price: 119, targetPrice: 120 }
    const result = buildTodayActions({
      holdings: [holding],
      dossiers: [{ ...dossier(), position: holding }],
    })
    expect(result.doItems).toEqual([
      { tone: 'mute', title: '沒有立即動作', body: '今天先維持觀察，只處理已觸發的提醒。' },
    ])
    expect(JSON.stringify(result)).not.toMatch(/NaN|接近目標價/)
  })
  it('review filter does not infer a trigger from unknown scalar and preserves reversal flags', () => {
    clock()
    const holding = { ...position, targetPrice: 90 }
    const options = { holdings: [holding], holdingDossiers: [{ ...dossier(), position: holding }] }
    expect(buildHoldingsFilterModel(options).rows[0].reviewFlags).toEqual([])
    expect(
      buildHoldingsFilterModel({ ...options, reversalConditions: { [code]: '跌破關鍵支撐' } })
        .rows[0].reviewFlags
    ).toEqual(['needsReview'])
  })
  it('brain historical summary cannot supply a target gap or pretend no observation', () => {
    clock()
    const d = { ...dossier(), targets: { avgTarget: 140, freshness: 'fresh' } }
    expect(readTargetEligibility(d).targetPresence).toBe('reference-only')
    expect(buildScenarioFingerprintFromDossier(d).priceState.targetGapBand).toBe('unknown')
    expect(buildScenarioFingerprintFromDossier(d).freshness.targets).not.toBe('fresh')
  })
  it('daily natural signal uses an explicit reference label instead of missing cover', () => {
    clock()
    const d = dossier([{ firm: '參考報告', target: 140, date: null, updatedAt: today }])
    const signals = buildTaiwanMarketSignals({ holdings: [position], dossiers: [d], today })
    const output = formatTaiwanMarketSignals(signals)
    expect(output).toContain('報告日期不明，已留作參考')
    expect(output).not.toMatch(/無券商 cover|NaN|undefined/)
  })
})

it('personal action rail is explicitly personal instead of broker consensus', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
  const holding = {
    ...position,
    price: 119,
    targetPrice: 120,
    targetOrigin: createPersonalTargetOrigin(code, 120),
  }
  const result = buildTodayActions({
    holdings: [holding],
    dossiers: [{ ...dossier(), position: holding }],
  })
  expect(result.doItems[0].body).toContain('個人目標')
  expect(result.doItems[0].body).not.toContain('券商')
})

it('report utility summary and average reject bare observations without dropping references', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
  const raw = [{ code, firm: '未核對', target: 140, date: null }]
  expect(averageTargetFromEntry({ code, reports: raw })).toBeNull()
  expect(summarizeTargetReportsForPrompt(raw)).toContain('報告日期不明')
  expect(summarizeTargetReportsForPrompt(raw)).toContain('不可計算距離')
})
it('professional headline does not put reference-only above-upper targets in the risk bucket', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
  const d = dossier([{ code, firm: '未核對', target: 90, date: null }])
  expect(buildDashboardHeadline([d], { viewMode: 'insider-compressed' }).headline).not.toContain(
    '上緣'
  )
  expect(buildDashboardHeadline([d], { viewMode: 'insider-compressed' }).tone).toBe('calm')
})
it('collection day cannot rescue an otherwise bound report with a missing publication day', () => {
  const r = report()
  r.updatedAt = r.date
  r.date = null
  expect(qualifyTargetReport(r, { code, today }).eligible).toBe(false)
})

it('revalidates qualified expired evidence as stale without restoring average or distance', () => {
  const evidence = {
    targetReadEvidence: {
      code,
      targets: [report('測試來源', 140, '2026-07-01')],
      currentPrice: 100,
      currentPriceAsOf: today,
    },
  }
  const result = sanitizeTargetFinancialEvidence(evidence, { code, today })
  expect(result).toMatchObject({
    targetPresence: 'eligible-source',
    targetConsensus: null,
    targetReadState: { freshness: 'stale', latestReportDate: '2026-07-01' },
  })
  expect(result.targetReadState.freshnessDays).toBeGreaterThan(90)
  expect(
    sanitizeTargetFinancialEvidence(JSON.parse(JSON.stringify(result)), { code, today })
      .targetPresence
  ).toBe('eligible-source')
  expect(sanitizeTargetFinancialEvidence(evidence, { code: 'OTHER', today }).targetPresence).toBe(
    'none'
  )
})
it('an expired cached qualified source does not become unknown on a later read day', () => {
  const cached = computeTargetConsensus({
    code,
    targets: [report()],
    currentPrice: 100,
    currentPriceAsOf: today,
    today,
  })
  const result = sanitizeTargetFinancialEvidence(
    { targetConsensus: cached },
    { code, today: '2027-01-15' }
  )
  expect(result.targetPresence).toBe('eligible-source')
  expect(result.targetReadState.freshness).toBe('stale')
  expect(result.targetConsensus).toBeNull()
})
it.each(['ETF', '權證'])('non-company %s keeps its non-applicable target axis neutral', (type) => {
  const holding = { ...position, type }
  const d = { ...dossier(), position: holding }
  expect(readTargetEligibility(d, { today })).toMatchObject({
    targetPresence: 'none',
    freshness: 'fresh',
  })
  expect(
    buildReportRefreshCandidates({ holdings: [holding], dossierByCode: new Map([[code, d]]) })
  ).toEqual([])
  expect(readTargetEligibility(dossier(), { today }).freshness).toBe('missing')
})
it('canonical dossier preserves unknown observations and distinguishes collection freshness', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
  const result = buildHoldingDossiers({
    holdings: [position],
    targets: {
      [code]: { reports: [{ firm: '參考', target: 140, date: today, updatedAt: today }] },
    },
  })
  expect(result[0].freshness.targets).toBe('unverified')
  expect(readTargetEligibility(result[0], { today }).targetPresence).toBe('reference-only')
})
it('reference-only cannot inherit a stored stale refresh priority', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
  const d = {
    ...dossier([{ firm: '參考', target: 140, date: '2026-01-01' }]),
    freshness: { targets: 'stale', analyst: 'fresh' },
  }
  expect(
    buildReportRefreshCandidates({ holdings: [position], dossierByCode: new Map([[code, d]]) })
  ).toEqual([])
})

it('daily target baseline cannot borrow an old date for a changed price or a foreign position', async () => {
  const { buildDailyFinancialEvidenceMap } = await import('../../src/lib/dailyAnalysisRuntime.js')
  const run = (changes, d = dossier([report('測試證券甲', 120)])) =>
    buildDailyFinancialEvidenceMap({
      today,
      holdings: [position],
      dossiers: [d],
      changes,
    }).get(code)
  expect(run([{ code, price: 110 }]).targetConsensus.upside).toBeNull()
  expect(run([{ code, price: 110, asOf: today }]).targetConsensus.upside).toBeCloseTo(100 / 11, 8)
  const foreign = { ...dossier([report()]), position: { ...position, code: 'OTHER' } }
  const withoutHolding = buildDailyFinancialEvidenceMap({ today, dossiers: [foreign] }).get(code)
  expect(withoutHolding.targetConsensus.upside).toBeNull()
  expect(withoutHolding.institutionalStreak.rowCount).toBe(0)
})
it('non-applicable top-level instrument survives repeated evidence reads and no-dossier refresh', () => {
  const raw = { targetReadEvidence: { code, type: 'ETF', targets: [] } }
  const first = sanitizeTargetFinancialEvidence(raw, { code, today })
  expect(first.targetReadState.freshness).toBe('fresh')
  expect(sanitizeTargetFinancialEvidence(first, { code, today })).toEqual(first)
  const refreshed = buildReportRefreshCandidates({ holdings: [{ code, type: 'ETF' }] })
  expect(refreshed[0].targetStatus).toBe('fresh')
  expect(refreshed[0].score).toBe(4) // Only the independent missing analyst axis.
})

it('review trigger cannot consume an unclassified scalar below the actual stock price', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
  const holding = { ...position, price: 100, targetPrice: 90 }
  const d = { ...dossier(), position: holding }
  expect(
    buildHoldingsFilterModel({ holdings: [holding], holdingDossiers: [d] }).rows[0].reviewFlags
  ).toEqual([])
})
it('headline does not derive an upper-bound alert from a lower raw report value', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
  const d = {
    ...dossier([{ firm: '未核對', target: 90, date: null }]),
    position: { ...position, price: 100 },
  }
  const out = buildDashboardHeadline([d], { viewMode: 'insider-compressed' })
  expect(out.tone).toBe('calm')
  expect(out.headline).not.toContain('上緣')
})

it('today priority does not turn an unknown aggregate into a breach or stale-data alert', async () => {
  const { rankTodayPriority } = await import('../../src/lib/todayPriorityRanking.js')
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
  const holding = { ...position, price: 100 }
  const d = {
    ...dossier(),
    position: holding,
    targetAggregate: { highTarget: 90, lowerBound: 70 },
    freshness: { targets: 'missing' },
  }
  const out = rankTodayPriority({ holdings: [holding], holdingDossiers: [d], totalVal: 100 })
  expect(out.items).toEqual([])
  expect(out.insiderCompressed).toBe(false)
})

it('operational target resolves a price observation before merging other holding fields', () => {
  const d = dossier([report('測試證券甲', 120)])
  expect(resolveOperationalTarget({ code, price: 110 }, d, { today })).toBeNull()
  expect(
    resolveOperationalTarget({ code, currentPrice: 110, asOf: today }, d, { today }).currentPrice
  ).toBe(110)
  expect(resolveOperationalTarget({ code, price: 110, asOf: today }, d, { today }).value).toBe(120)
})

it('daily natural changes carry only the matching quote observation date', async () => {
  const { buildDailyChanges, buildDailyFinancialEvidenceMap } =
    await import('../../src/lib/dailyAnalysisRuntime.js')
  const holdings = [{ ...position, price: 100, asOf: '2026-10-01' }]
  const run = (priceMap, priceRows = {}) => {
    const changes = buildDailyChanges({
      holdings,
      priceMap,
      priceRows,
      resolveHoldingPrice: (h) => h.price,
    })
    return buildDailyFinancialEvidenceMap({
      today,
      holdings,
      dossiers: [dossier([report('測試證券甲', 150)])],
      changes,
    }).get(code)
  }
  const quote = { price: 120, change: 1, changePct: 1 }
  expect(run({ [code]: quote }).targetConsensus.upside).toBeNull()
  expect(
    run({ [code]: quote }, { [code]: { code, price: 120, asOf: today } }).targetConsensus.upside
  ).toBe(25)
  expect(
    run({ [code]: quote }, { [code]: { code, price: 100, asOf: today } }).targetConsensus.upside
  ).toBeNull()
  expect(
    run({ [code]: quote }, { [code]: { code: 'OTHER', price: 120, asOf: today } }).targetConsensus
      .upside
  ).toBeNull()
  expect(
    run({ [code]: { ...quote, code: 'OTHER', asOf: today } }).targetConsensus.currentPrice
  ).toBe(100)
  expect(run({ [code]: { ...quote, asOf: '2026-10-11' } }).targetConsensus.upside).toBeNull()
})

it('daily target hydration uses the injected run clock rather than host wall clock', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-04-10T04:00:00Z'))
  const { hydrateDailyDossierTargetPrices } =
    await import('../../api/cron/generate-daily-analysis.js')
  const dossierByCode = new Map([[code, dossier()]])
  await hydrateDailyDossierTargetPrices({
    dossierByCode,
    holdings: [position],
    today,
    readTargetSnapshot: async () => ({
      code,
      targets: { reports: [report()], source: 'synthetic-owner-fixture', updatedAt: today },
    }),
    logger: { warn: () => {} },
  })
  expect(dossierByCode.get(code).freshness.targets).toBe('fresh')
})

it('daily analysis dossier assembly clears dates inherited from a replaced price', async () => {
  const { buildAnalysisDossiers } = await import('../../src/lib/dailyAnalysisRuntime.js')
  const raw = dossier([report('測試證券甲', 150)])
  const changes = [{ code, price: 120, cost: position.cost, qty: position.qty }]
  const [assembled] = buildAnalysisDossiers({ changes, dossierByCode: new Map([[code, raw]]) })
  expect(assembled.position.asOf).toBeNull()
  expect(resolveOperationalTarget(assembled.position, assembled, { today })).toBeNull()
  const [dated] = buildAnalysisDossiers({
    changes: [{ ...changes[0], asOf: today }],
    dossierByCode: new Map([[code, raw]]),
  })
  expect(resolveOperationalTarget(dated.position, dated, { today }).currentPrice).toBe(120)
})

it('same top-level code cannot hide a foreign nested price-date observation', () => {
  const foreign = { code, position: { code: 'OTHER', price: 100, asOf: today } }
  expect(resolveTargetPriceAsOf({ code, price: 100 }, foreign, today)).toBeNull()
  expect(resolveTargetPriceAsOf({ code, price: 100, asOf: today }, foreign, today)).toBe(today)
})

it('native daily quote evidence does not stamp a session day onto yesterday-only reference price', async () => {
  const { loadMarketQuotesViaApi } = await import('../../api/cron/generate-daily-analysis.js')
  const fetchImpl = async (url) => ({
    ok: true,
    json: async () =>
      String(url).includes('/api/twse')
        ? { msgArray: [{ c: code, d: '20261010', z: '-', h: '-', o: '-', y: '100' }] }
        : {},
  })
  const result = await loadMarketQuotesViaApi([code], { fetchImpl })
  expect(result.quotes[code].price).toBe(100)
  expect(result.priceRows[code].asOf).toBeNull()
})

it('canonical drawer premerge cannot bind a changed or foreign price to an old date', () => {
  const raw = dossier([report('測試證券甲', 150)])
  const changed = buildHoldingDetailDossier({
    code,
    holdings: [{ code, price: 120 }],
    holdingDossiers: [raw],
    now: new Date('2026-10-10T04:00:00Z'),
  })
  expect(changed.position.asOf).toBeNull()
  expect(changed.valuation.targetUpside).toBeNull()
  const foreign = buildHoldingDetailDossier({
    code,
    holdings: [{ code }],
    holdingDossiers: [{ ...raw, position: { ...position, code: 'OTHER' } }],
    now: new Date('2026-10-10T04:00:00Z'),
  })
  expect(foreign.position.price).toBeNull()
  expect(foreign.valuation.currentPrice).toBeNull()
  expect(foreign.valuation.targetUpside).toBeNull()
})

it('future publication day with an otherwise exact binding stays ineligible', () => {
  const row = report('未來來源', 150, '2026-10-11')
  expect(qualifyTargetReport(row, { code, today })).toMatchObject({
    eligible: false,
    dateStatus: 'invalid',
  })
})

it('owner composition counts only the kept distinct firms after outlier trimming', () => {
  const targets = [100, 110, 120, 1000].map((value, i) => report(`離群檢查來源${i}`, value))
  expect(
    computeTargetConsensus({ code, targets, currentPrice: 100, currentPriceAsOf: today, today })
  ).toMatchObject({ rawCount: 4, keptCount: 3, ownerAttestedFirmCount: 3 })
})

function statisticProof() {
  const sourceUrl = 'https://reports.example/statistic-proof'
  return {
    avgTarget: 150,
    firmsCount: 4,
    rateDate: today,
    sourceUrl,
    provenance: {
      evidenceKind: 'verified-statistic',
      sampleScope: 'four named research firms',
      binding: { code, source: sourceUrl, asOf: today, value: 150, sampleCount: 4, bounds: {} },
    },
  }
}
it('statistic as-of is independently bound to the published statistic date', () => {
  const aggregate = statisticProof()
  aggregate.provenance.binding.asOf = '2026-10-09'
  expect(qualifyTargetAggregate(aggregate, { code, today })).toBeNull()
})
it('statistic range endpoints require their own binding and never inherit average qualification', () => {
  const aggregate = { ...statisticProof(), upperBound: 200, lowerBound: 80 }
  const unbound = resolveOperationalTarget(
    position,
    { code, targetAggregate: aggregate },
    { today }
  )
  expect(unbound.upperBound).toBeNull()
  expect(unbound.lowerBound).toBeNull()
  aggregate.provenance.binding.bounds = { upperBound: 200, lowerBound: 80 }
  const bound = resolveOperationalTarget(position, { code, targetAggregate: aggregate }, { today })
  expect(bound.upperBound).toBeNull()
  expect(bound.lowerBound).toBe(80)
})
it('broker aggregate endpoints cannot masquerade as historical PER bands', () => {
  const slice = buildValuationSlice(
    position,
    { code, targets: [], targetAggregate: { lowerBound: 888, upperBound: 999 }, finmind: {} },
    code,
    { now: new Date('2026-10-10T04:00:00Z') }
  )
  expect(slice.peBand).toBeNull()
})

it.each([0, -1, '', false, NaN])(
  'invalid top scalar cannot hide a nested reference observation %#',
  (top) => {
    const read = readTargetEligibility(
      { code, targetPrice: top, position: { targetPrice: 140 } },
      { today }
    )
    expect(read.targetPresence).toBe('reference-only')
    expect(read.freshness).toBe('unverified')
    expect(read.contributions).toEqual([])
    expect(
      resolveOperationalTarget(
        { code, price: 100, asOf: today },
        { code, targetPrice: top, position: { targetPrice: 140 } },
        { today }
      )
    ).toBeNull()
  }
)
