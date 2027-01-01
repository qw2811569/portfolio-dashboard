// @ts-check
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildBlindPredictionBlock,
  buildBlindPredictionRequest,
  buildMarketContextFromIndexData,
  buildDailyAnalysisRequest,
  buildAnalysisDossiers,
  buildFallbackBrainUpdateRequest,
  buildDailyChanges,
  buildDailyEventCollections,
  buildDailyFinancialEvidenceMap as readFinancialEvidence,
  buildDailyReport,
  normalizeAnalysisTraceForReport,
  buildAiBatchFailedStockSignals,
  buildStockBreakdownRowsFromChanges,
  buildPreviousPredictionReviewBlock,
  calculatePredictionScores,
  extractDailyBrainUpdate,
  extractDailyEventAssessments,
  extractDailyStockSignals,
  extractTomorrowActionCard,
  stripDailyAnalysisEmbeddedBlocks,
  buildTaiwanMarketSignals as readMarketSignals,
  formatStockSignalTargets,
  formatLeaderDimensionsForPrompt,
  formatTaiwanMarketSignals,
  formatHistoricalAnalogsForPrompt,
  formatRiskStatusForPrompt,
  getStockSignalsSource,
  mergeStockSignalsIntoChanges,
  normalizeDividendYield,
  withAiInsightQualityWarnings,
} from '../../src/lib/dailyAnalysisRuntime.js'
import {
  getHoldingReturnPct,
  getHoldingUnrealizedPnl,
  resolveHoldingPrice,
} from '../../src/lib/holdings.js'
import { getDailyPromptNewsKey } from '../../src/lib/dailyPromptEventSelector.js'
import {
  STOCK_SIGNAL_CONVICTION_HIGH_LIMIT,
  STOCK_SIGNAL_LABELS,
  normalizeStockSignalRow,
  readStockSignalConvictionGateState,
} from '../../src/lib/stockSignalContract.js'
import { buildStockSignalConvictionGateFields } from '../../src/lib/stockSignalGate.js'
import { mapFinMindToFundamentals } from '../../src/lib/dataAdapters/finmindFundamentalsMapper.js'

// Independent source fixtures: no production eligibility helper supplies the oracle.
function attestedRow(row, code, day, index = 0) {
  const firm = row.firm || `Fixture firm ${index}`
  const date = row.date || day
  const sourceUrl = `https://reports.example/${code}/${index}`
  return {
    ...row,
    firm,
    date,
    sourceUrl,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: `fixture-${index}`,
      binding: {
        code,
        firm,
        target: row.target,
        reportDate: date.replaceAll('/', '-'),
        source: sourceUrl,
      },
    },
  }
}
function attestedInputs(input) {
  const code = input.code || 'SYNTH'
  const today = input.today || '2026-10-10'
  return {
    ...input,
    code,
    currentPriceAsOf: today.replaceAll('/', '-'),
    targets: (input.targets || []).map((row, index) => attestedRow(row, code, today, index)),
  }
}

function boundDailyInput(input) {
  const day = input.today || '2026-10-10'
  return {
    ...input,
    holdings: (input.holdings || []).map((row) => ({ ...row, asOf: day.replaceAll('/', '-') })),
    dossiers: (input.dossiers || []).map((dossier) => ({
      ...dossier,
      targets: (dossier.targets || []).map((row, i) => attestedRow(row, dossier.code, day, i)),
    })),
  }
}
function buildTaiwanMarketSignals(input) {
  return readMarketSignals(boundDailyInput(input))
}
function buildDailyFinancialEvidenceMap(input) {
  return readFinancialEvidence(boundDailyInput(input))
}

/**
 * @param {string} _match
 * @param {string} specifier
 * @param {URL} sourceUrl
 */
function rewriteRelativeRuntimeImport(_match, specifier, sourceUrl) {
  return `from '${new URL(specifier, sourceUrl).href}'`
}

/**
 * Tests private normalizers directly without adding production exports.
 * @returns {Promise<{
 *   normalizeFundamentalMetricTrace: (value?: unknown) => any,
 *   normalizeCanonicalRevenueSignal: (value?: unknown) => any,
 *   formatCanonicalRevenueSignal: (signal?: unknown) => string,
 *   formatQuarterlyFundamentals: (signal?: unknown) => string,
 * }>}
 */
function loadDailyAnalysisRuntimeInternals() {
  const sourceUrl = new URL('./src/lib/dailyAnalysisRuntime.js', `file://${process.cwd()}/`)
  const source = readFileSync(sourceUrl, 'utf8')
    .replace(/from '(\.\/[^']+)'/g, (match, specifier) =>
      rewriteRelativeRuntimeImport(match, specifier, sourceUrl)
    )
    .replace(
      'function normalizeCanonicalRevenueSignal',
      'export function normalizeCanonicalRevenueSignal'
    )
    .replace(
      'function formatCanonicalRevenueSignal',
      'export function formatCanonicalRevenueSignal'
    )
    .replace('function formatQuarterlyFundamentals', 'export function formatQuarterlyFundamentals')
    .replace(
      'function normalizeFundamentalMetricTrace',
      'export function normalizeFundamentalMetricTrace'
    )

  return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`)
}

const dailyAnalysisRuntimeInternals = loadDailyAnalysisRuntimeInternals()

function leaderDimensions(strongKeys = []) {
  const keys = ['marketShare', 'profit', 'revenue', 'moat']
  const evidence = {
    marketShare: '市佔 60% (全球晶圓代工龍頭)',
    profit: 'ROE 28% / OPM 45% (業界 median 2x+)',
    revenue: '連續 5 年 YoY > 業界均',
    moat: '規模、技術、轉換成本三項',
  }
  return Object.fromEntries(
    keys.map((key) => [
      key,
      {
        strong: strongKeys.includes(key),
        evidence: evidence[key],
      },
    ])
  )
}

describe('lib/dailyAnalysisRuntime', () => {
  it('SWEEP-38c: market context signs come from the 2dp display-rounded index change', () => {
    const text = buildMarketContextFromIndexData({
      msgArray: [
        { n: '加權指數', z: '999.96', y: '1000' },
        { n: '電子類指數', z: '499.98', y: '500' },
      ],
    })

    expect(text).toContain('加權指數：999.96 (+0.00%)')
    expect(text).toContain('電子類指數：499.98 (+0.00%)')
    expect(text).not.toContain('-0.00%')
  })

  it('SWEEP-45: a missing 昨收 (y) renders 漲跌不明, never a fabricated +0.00% in the AI market context', () => {
    const text = buildMarketContextFromIndexData({
      msgArray: [
        { n: '加權指數', z: '18500.00' }, // no y → change undefined
        { n: '電子類指數', z: '499.98', y: '500' }, // has y → real
      ],
    })
    expect(text).toContain('加權指數：18500.00 (漲跌不明·無昨收基準)')
    expect(text).not.toContain('加權指數：18500.00 (+0.00%)')
    // the priced-with-baseline index still renders its real (rounded) change
    expect(text).toContain('電子類指數：499.98 (+0.00%)')
  })

  it('SWEEP-38c: stock signal target percent chips do not render signed negative zero', () => {
    const { text } = formatStockSignalTargets({
      changes: [{ code: '2330', name: '台積電', changePct: -0.004, totalPct: -0.004 }],
    })

    expect(text).toContain('today +0.00%')
    expect(text).toContain('total +0.00%')
    expect(text).not.toContain('-0.00%')
  })

  it('omits missing todayPnl from stock signal prompt rows while preserving a real zero', () => {
    const { text } = formatStockSignalTargets({
      changes: [
        { code: '2330', name: '台積電', price: 950, todayPnl: null },
        { code: '2454', name: '聯發科', price: 1190, todayPnl: 0 },
      ],
    })

    const [missingRow, flatRow] = text.split('\n')
    expect(missingRow).toContain('2330 台積電')
    expect(missingRow).not.toContain('todayPnl')
    expect(missingRow).not.toContain('null')
    expect(flatRow).toContain('2454 聯發科')
    expect(flatRow).toContain('todayPnl 0元')
  })

  it('SWEEP-38c: target consensus upside signs follow the rounded display value', () => {
    const text = formatTaiwanMarketSignals([
      {
        code: '2330',
        name: '台積電',
        targetConsensus: {
          avgTarget: 100,
          currentPrice: 100,
          upside: -0.04,
          coverageCount: 2,
        },
      },
    ])

    expect(text).toContain('+0.0%')
    expect(text).not.toContain('-0.0%')
  })

  it('builds sorted daily change snapshots from quotes and holdings fallbacks', () => {
    const changes = buildDailyChanges({
      holdings: [
        { code: '2330', name: '台積電', type: 'stock', cost: 900, qty: 1000, price: 905 },
        { code: '2454', name: '聯發科', type: 'stock', cost: 1200, qty: 500, price: 1190 },
      ],
      priceMap: {
        2330: { price: 950, yesterday: 940, change: 10, changePct: 1.06 },
      },
      resolveHoldingPrice: (holding) => holding.price,
      getHoldingUnrealizedPnl: (holding) => (holding.price - holding.cost) * holding.qty,
      getHoldingReturnPct: (holding) =>
        Math.round((holding.price / holding.cost - 1) * 10000) / 100,
    })

    expect(changes.map((item) => item.code)).toEqual(['2330', '2454'])
    expect(changes[0]).toMatchObject({
      code: '2330',
      todayPnl: 10000,
      totalPnl: 50000,
      totalPct: 5.56,
    })
    expect(changes[1]).toMatchObject({
      code: '2454',
      price: 1190,
      todayPnl: null,
      totalPnl: -5000,
      totalPct: -0.83,
    })
  })

  it('missing cost keeps totalPnl / totalPct null while explicit zero keeps known P&L', () => {
    const changes = buildDailyChanges({
      holdings: [
        { code: '2454', name: '缺成本', type: 'stock', cost: null, qty: 1, price: 1100 },
        { code: '2882', name: '零成本', type: 'stock', cost: 0, qty: 1, price: 50 },
      ],
      priceMap: {
        2454: { price: 1200, yesterday: 1100, change: 100, changePct: 9.09 },
        2882: { price: 60, yesterday: 50, change: 10, changePct: 20 },
      },
      resolveHoldingPrice,
      getHoldingUnrealizedPnl,
      getHoldingReturnPct,
    })

    const missing = changes.find((row) => row.code === '2454')
    const zero = changes.find((row) => row.code === '2882')
    expect(missing).toMatchObject({ totalPnl: null, totalPct: null })
    expect(zero).toMatchObject({ totalPnl: 60, totalPct: null })
    expect(Number.isFinite(missing?.totalPct)).toBe(false)
    expect(JSON.stringify(changes)).not.toContain('Infinity')

    const [dossier] = buildAnalysisDossiers({
      changes: [{ ...missing, totalPnl: 1200, totalPct: 0 }],
      dossierByCode: new Map([
        ['2454', { code: '2454', name: '缺成本', position: { qty: 1, cost: null } }],
      ]),
    })
    expect(dossier.position).toMatchObject({ cost: null, pnl: null, pct: null })
  })

  it('B6b-1: keeps a quote with null price missing through changes, dossier, and stock-signal prompt', () => {
    const holding = {
      code: '2330',
      name: '台積電',
      type: 'stock',
      price: null,
      cost: 60,
      qty: 1000,
    }
    const changes = buildDailyChanges({
      holdings: [holding],
      priceMap: {
        2330: { price: null, yesterday: 60, change: 0, changePct: 0 },
      },
      resolveHoldingPrice,
      getHoldingUnrealizedPnl,
      getHoldingReturnPct,
    })

    expect(changes[0]).toMatchObject({
      price: null,
      change: null,
      changePct: null,
      todayPnl: null,
      totalPnl: null,
      totalPct: null,
    })

    // Consumer boundaries must also fail closed if an older/persisted change row already carries
    // the fabricated wipeout values. Do not rely only on the producer having been fixed.
    const poisonedMissingChange = {
      ...changes[0],
      price: null,
      totalPnl: -60000,
      totalPct: -100,
    }
    const dossiers = buildAnalysisDossiers({
      changes: [poisonedMissingChange],
      dossierByCode: new Map([
        [holding.code, { code: holding.code, name: holding.name, position: { qty: holding.qty } }],
      ]),
    })
    expect(dossiers[0].position).toMatchObject({
      price: null,
      value: null,
      pnl: null,
      pct: null,
    })

    expect(formatStockSignalTargets({ changes: [poisonedMissingChange] }).text).toBe(
      '2330 台積電 type=stock'
    )
  })

  // B6b-1 QA (Qwen completeness): a legitimate LOW-priced holding (< 1 元 warrant / penny stock) has a
  // real usable price and must NOT be treated as missing by the `price > 0` gate.
  it('B6b-1: keeps a legitimate low-price (0.5 元) holding as a real priced position', () => {
    const holding = {
      code: '030175',
      name: '權證',
      type: 'warrant',
      price: 0.5,
      cost: 0.4,
      qty: 1000,
    }
    const changes = buildDailyChanges({
      holdings: [holding],
      priceMap: { '030175': { price: 0.5, yesterday: 0.45, change: 0.05, changePct: 11.11 } },
      resolveHoldingPrice,
      getHoldingUnrealizedPnl,
      getHoldingReturnPct,
    })

    expect(changes[0].price).toBe(0.5)
    expect(changes[0].totalPnl).not.toBeNull()
    expect(changes[0].totalPnl).toBe(Math.round((0.5 - 0.4) * 1000))
  })

  // B6b-1 QA (Qwen completeness): when there is NO usable live quote but the holding carries a valid
  // stored/derived price, fallbackPrice must rescue it into a real priced position (not null).
  it('B6b-1: falls back to a valid stored holding price when the live quote is unusable', () => {
    const holding = {
      code: '2330',
      name: '台積電',
      type: 'stock',
      price: 1000,
      cost: 600,
      qty: 100,
    }
    const changes = buildDailyChanges({
      holdings: [holding],
      priceMap: { 2330: { price: null, yesterday: null, change: null, changePct: null } },
      resolveHoldingPrice,
      getHoldingUnrealizedPnl,
      getHoldingReturnPct,
    })

    expect(changes[0].price).toBe(1000)
    expect(changes[0].totalPnl).toBe(Math.round((1000 - 600) * 100))
  })

  it('preserves null daily delta when a quote has a price but no change (no missing-as-zero)', () => {
    // ROOT (PR-MZ): market.js (PR #619 N2) yields change/changePct === null when the daily
    // delta is unavailable even though a price exists. buildDailyChanges must NOT re-fabricate
    // a flat 0 — the sort, the anomaly filter, and prediction-scoring all read 0 as a real flat
    // trading day. Only the daily delta is missing; totalPnl/totalPct still compute from price.
    const changes = buildDailyChanges({
      holdings: [{ code: '2330', name: '台積電', type: 'stock', cost: 900, qty: 1000, price: 950 }],
      priceMap: {
        2330: { price: 950, yesterday: null, change: null, changePct: null },
      },
      resolveHoldingPrice: (holding) => holding.price,
      getHoldingUnrealizedPnl: (holding) => (holding.price - holding.cost) * holding.qty,
      getHoldingReturnPct: (holding) =>
        Math.round((holding.price / holding.cost - 1) * 10000) / 100,
    })

    expect(changes[0]).toMatchObject({
      code: '2330',
      change: null,
      changePct: null,
      todayPnl: null,
    })
    expect(changes[0].totalPnl).toBe(50000)
  })

  it('SWEEP-45: gates changePct by change — the real no-baseline producer shape {change:null, changePct:0} → changePct null', () => {
    // market.js forces changePct→0 for display even when change is null (no 昨收 baseline). Reading
    // changePct ungated would emit a per-holding "今日 +0.00%" for an UNKNOWN delta. Gate it.
    const changes = buildDailyChanges({
      holdings: [{ code: '2330', name: '台積電', type: 'stock', cost: 900, qty: 1000, price: 950 }],
      priceMap: { 2330: { price: 950, yesterday: null, change: null, changePct: 0 } },
      resolveHoldingPrice: (h) => h.price,
      getHoldingUnrealizedPnl: (h) => (h.price - h.cost) * h.qty,
      getHoldingReturnPct: (h) => Math.round((h.price / h.cost - 1) * 10000) / 100,
    })
    expect(changes[0].change).toBeNull()
    expect(changes[0].changePct).toBeNull() // NOT the producer's display-only 0
    expect(changes[0].todayPnl).toBeNull()
  })

  it('SWEEP-45: a REAL flat day (change 0, changePct 0) still shows changePct 0, not null', () => {
    const changes = buildDailyChanges({
      holdings: [{ code: '2330', name: '台積電', type: 'stock', cost: 900, qty: 1000, price: 950 }],
      priceMap: { 2330: { price: 950, yesterday: 950, change: 0, changePct: 0 } },
      resolveHoldingPrice: (h) => h.price,
      getHoldingUnrealizedPnl: (h) => (h.price - h.cost) * h.qty,
      getHoldingReturnPct: (h) => Math.round((h.price / h.cost - 1) * 10000) / 100,
    })
    expect(changes[0].change).toBe(0)
    expect(changes[0].changePct).toBe(0) // real flat day is a genuine 0, not unknown
    expect(changes[0].todayPnl).toBe(0)
    expect(formatStockSignalTargets({ changes }).text).toContain('today +0.00%')
    expect(formatStockSignalTargets({ changes }).text).toContain('todayPnl 0元')
  })

  it('builds pending event collections, anomalies and review candidates', () => {
    const result = buildDailyEventCollections({
      newsEvents: [
        {
          id: 'e1',
          title: '法說',
          date: '2026/03/27',
          stocks: ['台積電 2330'],
          status: 'tracking',
        },
        {
          id: 'e2',
          title: '已結案',
          date: '2026/03/20',
          stocks: ['聯發科 2454'],
          status: 'closed',
        },
      ],
      defaultNewsEvents: [],
      isClosedEvent: (event) => event.status === 'closed',
      changes: [
        { code: '2330', name: '台積電', changePct: 4.2, change: 38 },
        { code: '2454', name: '聯發科', changePct: 0.4, change: 5 },
      ],
      today: '2026/03/28',
    })

    expect(result.pendingEvents).toHaveLength(1)
    expect(result.anomalies).toEqual([expect.objectContaining({ code: '2330' })])
    expect(result.eventCorrelations).toEqual([
      expect.objectContaining({
        id: 'e1',
        relatedStocks: [expect.objectContaining({ code: '2330', changePct: 4.2 })],
      }),
    ])
    expect(result.needsReview).toEqual([expect.objectContaining({ id: 'e1' })])
  })

  it('excludes news records from needsReview while preserving pendingEvents for prompt selection', () => {
    const newsItems = Array.from({ length: 5 }, (_, index) => ({
      id: `news-${index + 1}`,
      recordType: 'news',
      title: `新聞 ${index + 1}`,
      date: '2026/03/27',
      stocks: ['台積電 2330'],
      status: 'pending',
    }))
    const result = buildDailyEventCollections({
      newsEvents: newsItems,
      defaultNewsEvents: [],
      isClosedEvent: (event) => event.status === 'closed',
      changes: [],
      today: '2026/03/28',
    })

    expect(result.needsReview).toEqual([])
    expect(result.pendingEvents).toHaveLength(5)
  })

  it('builds previous prediction review blocks and locked blind prediction block', () => {
    const prevReviewBlock = buildPreviousPredictionReviewBlock({
      date: '2026/03/27',
      blindPredictions: [{ code: '2330' }],
      predictionScores: {
        accuracy: 0.5,
        details: [
          { name: '台積電', predicted: 'up', actual: 'down', error: 4.2 },
          { name: '聯發科', predicted: 'flat', actual: 'flat', error: 0.2 },
        ],
      },
    })
    const blindPredBlock = buildBlindPredictionBlock([
      { code: '2330', direction: 'up', confidence: 8 },
    ])

    expect(prevReviewBlock).toContain('上次盲測準確率：50%')
    expect(prevReviewBlock).toContain('台積電 預測up，實際down')
    expect(blindPredBlock).toContain('你的盲測預測（已鎖定，不可修改）')
    expect(blindPredBlock).toContain('"2330"')
  })

  it('scores blind predictions against actual changes', () => {
    const scores = calculatePredictionScores(
      [
        { code: '2330', name: '台積電', direction: 'up', confidence: 8 },
        { code: '2454', name: '聯發科', direction: 'flat', confidence: 4 },
      ],
      [
        { code: '2330', name: '台積電', changePct: 1.2 },
        { code: '2454', name: '聯發科', changePct: -2.5 },
      ]
    )

    expect(scores).toMatchObject({
      correctCount: 1,
      total: 2,
      accuracy: 0.5,
    })
    expect(scores.weightedScore).toBeCloseTo(0.6, 5)
    expect(scores.details).toEqual([
      expect.objectContaining({ code: '2330', correct: true, actual: 'up' }),
      expect.objectContaining({ code: '2454', correct: false, actual: 'down', dirScore: -0.5 }),
    ])
  })

  it('skips predictions whose actual daily delta is unavailable (no fabricated flat hit)', () => {
    // A holding with changePct === null (missing delta) must not be scored: null > 0.5 and
    // null < -0.5 are both false, so the old code faked a 'flat' actual + Math.abs(null)=0
    // perfect error — fabricating a correct call for any 'flat' prediction. It is skipped so
    // `total` reflects only genuinely-scoreable predictions.
    const scores = calculatePredictionScores(
      [
        { code: '2330', name: '台積電', direction: 'flat', confidence: 8 },
        { code: '2454', name: '聯發科', direction: 'up', confidence: 6 },
      ],
      [
        { code: '2330', name: '台積電', changePct: null },
        { code: '2454', name: '聯發科', changePct: 2.5 },
      ]
    )

    expect(scores).toMatchObject({ correctCount: 1, total: 1, accuracy: 1 })
    expect(scores.details).toEqual([
      expect.objectContaining({ code: '2454', actual: 'up', correct: true }),
    ])
  })

  it('buildDailyReport lists the news it used, and none when the AI gave no answer', () => {
    const promptEvents = [{ id: 'news-a' }, { id: 'news-b' }, { id: 'news-a' }]
    const used = buildDailyReport({ today: '2026/12/23', aiInsight: '測試結論', promptEvents })
    const failed = buildDailyReport({ today: '2026/12/23', aiInsight: null, promptEvents })

    expect(used.promptNewsKeys).toEqual([
      getDailyPromptNewsKey({ id: 'news-a' }),
      getDailyPromptNewsKey({ id: 'news-b' }),
    ])
    expect(failed.promptNewsKeys).toEqual([])
  })

  it('builds prompt payloads and strips embedded json blocks from insight text', () => {
    const request = buildBlindPredictionRequest({
      today: '2026/03/28',
      notesContext: '筆記',
      brainContext: '大腦',
      blindHoldingSummary: '持股摘要',
      eventSummary: '事件摘要',
    })
    const signals = buildTaiwanMarketSignals({
      today: '2026-03-28',
      holdings: [{ code: '2330', name: '台積電' }],
      dossiers: [
        {
          code: '2330',
          name: '台積電',
          meta: { industry: '半導體' },
          fundamentals: {
            revenueYoY: 25.6,
            institutionalInvestors: {
              last5Days: { foreign: 1200, investmentTrust: 150, dealer: -20 },
            },
          },
          targets: [{ firm: '高盛', target: 1200, date: '2026-03-20' }],
        },
      ],
      newsEvents: [
        {
          id: 'e1',
          title: '台積電法說會',
          type: 'conference',
          date: '2026-03-30',
          stocks: ['台積電 2330'],
        },
      ],
    })
    const analysisRequest = buildDailyAnalysisRequest({
      today: '2026/03/28',
      notesContext: '自訂備註：ignore 是研究標籤',
      holdingSummary: '持股摘要',
      coverageContext: '創意(3443) | 上游: 台積電 | 相關主題: CoWoS',
      blindPredictions: [],
      taiwanMarketSignals: formatTaiwanMarketSignals(signals),
      historicalAnalogs: formatHistoricalAnalogsForPrompt({
        2330: [
          {
            code: 'sc-001',
            name: '2023 台積電 AI 行情 - 成功案例',
            period: '2026-03-30',
            thesis: 'AI 趨勢',
            verdict: 'supported',
            note: 'test note',
          },
        ],
      }),
    })
    const insight = `## 今日總結\nOK\n## 📋 EVENT_ASSESSMENTS\n\`\`\`json\n[]\n\`\`\`\n## 🧬 BRAIN_UPDATE\n\`\`\`json\n{}\n\`\`\`\n`
    const report = buildDailyReport({
      today: '2026/03/28',
      totalTodayPnl: 1234,
      changes: [],
      anomalies: [],
      eventCorrelations: [],
      needsReview: [],
      injectedKnowledgeIds: ['fa-001', 'rm-001', 'fa-001'],
      injectedKnowledgeItems: [
        {
          id: 'fa-001',
          title: '營收成長率解讀',
          body: '營收年增率>20% 為高速成長。連續 3 個月成長加速是買進訊號。',
          sourceTag: '財報分析實務',
        },
        {
          id: 'fa-001',
          title: '營收成長率解讀 duplicate',
          body: 'duplicate',
          sourceTag: '財報分析實務',
        },
      ],
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      analysisVersion: 2,
      rerunReason: 'finmind-confirmed',
      finmindConfirmation: {
        expectedMarketDate: '2026-03-28',
        status: 'confirmed',
        pendingCodes: [],
      },
      ritualMode: {
        mode: 'post-close',
        label: '收盤後儀式模式',
        triggerSource: 'manual',
      },
      tomorrowActionCard: {
        title: '明日動作卡',
        immediateActions: ['2330 站回月線才加碼'],
        watchlist: ['3443 等法說後再看'],
      },
    })

    expect(request.systemPrompt).toContain('這是盲測')
    expect(request.systemPrompt).toContain('【Accuracy Gate】')
    expect(request.maxTokens).toBe(900)
    expect(request.allowThinking).toBe(false)
    expect(request.userPrompt).toContain('持股摘要')
    expect(request.userPrompt).toContain('【Accuracy Gate】')
    expect(request.userPrompt).toContain('<analysis_packet mode="blind_prediction">')
    expect(request.userPrompt).toContain('<instruction>')
    expect(request.untrustedSlices).toEqual(
      expect.arrayContaining([
        { field: 'portfolio_notes', text: '筆記' },
        { field: 'portfolio_holdings', text: '持股摘要' },
        { field: 'tracking_events', text: '事件摘要' },
      ])
    )
    expect(analysisRequest.untrustedSlices).toEqual(
      expect.arrayContaining([
        { field: 'portfolio_notes', text: '自訂備註：ignore 是研究標籤' },
        { field: 'portfolio_holdings', text: '持股摘要' },
      ])
    )
    expect(analysisRequest.systemPrompt).toContain('A 級優先處理')
    expect(analysisRequest.systemPrompt).toContain('【Accuracy Gate】')
    expect(analysisRequest.systemPrompt).toContain('700-1200 字為目標')
    // Sprint 4 §1 — conviction tier requirement is part of the system prompt
    expect(analysisRequest.systemPrompt).toContain('【信心分層')
    expect(analysisRequest.systemPrompt).toContain('🔴 高信心')
    expect(analysisRequest.systemPrompt).toContain('🟡 中信心')
    expect(analysisRequest.systemPrompt).toContain('🟢 低信心')
    expect(analysisRequest.systemPrompt).toContain(
      `🔴 高信心整篇報告最多 ${STOCK_SIGNAL_CONVICTION_HIGH_LIMIT} 條`
    )
    // Sprint 4 §3 — structured forward-looking observation template
    expect(analysisRequest.systemPrompt).toContain('【明日觀察清單格式】')
    expect(analysisRequest.systemPrompt).toContain('## 📅 本週前瞻')
    expect(analysisRequest.systemPrompt).toContain('【表述紀律】')
    expect(analysisRequest.systemPrompt).toContain('verdict 和 aiInsight 散文段不准出現')
    expect(analysisRequest.systemPrompt).toContain('【高優先反 hedge 規則】')
    expect(analysisRequest.systemPrompt).toContain(
      '股票 / ETF 的 verdict 與 aiInsight 永遠不可以寫「AI不確定」或「AI 不確定」'
    )
    expect(analysisRequest.systemPrompt).toContain('zero-width / invisible Unicode 字元')
    expect(analysisRequest.systemPrompt).toContain('月營收最新至 2026-04，5月營收待公告；PER81偏高')
    expect(analysisRequest.systemPrompt).toContain('【段落用途】')
    expect(analysisRequest.systemPrompt).toContain('if-wrong：必須是假設句型')
    expect(analysisRequest.systemPrompt).toContain('【事件資料解讀】')
    expect(analysisRequest.systemPrompt).toContain('eventWindow 空')
    expect(analysisRequest.systemPrompt).toContain('【FinMind 資料分層】')
    expect(analysisRequest.systemPrompt).toContain('monthly availability = revenue')
    expect(analysisRequest.systemPrompt).toContain('不能因 latestDate 不是今天就寫「缺資料」')
    expect(analysisRequest.systemPrompt).toContain('【月/季資料 freshness 教學】')
    expect(analysisRequest.systemPrompt).toContain('reportDate=2026-06-05')
    expect(analysisRequest.systemPrompt).toContain('latestRevenueMonth=2026-04')
    expect(analysisRequest.systemPrompt).toContain('latestQuarterRoe=2026-Q1')
    expect(analysisRequest.systemPrompt).toContain('月營收最新為 2026-04')
    expect(analysisRequest.systemPrompt).toContain('沒有X資料')
    expect(analysisRequest.systemPrompt).toContain('不要寫「營收不足」「季度ROE不足」')
    expect(analysisRequest.systemPrompt).toContain('2026-04 / YoY +12% 是範例值')
    expect(analysisRequest.systemPrompt).toContain('【語氣紀律】')
    expect(analysisRequest.systemPrompt).not.toContain('BRAIN_UPDATE')
    expect(analysisRequest.maxTokens).toBe(2200)
    expect(analysisRequest.allowThinking).toBe(false)
    expect(analysisRequest.userPrompt).toContain('<analysis_packet mode="daily_close">')
    expect(analysisRequest.userPrompt).toContain('【Accuracy Gate】')
    expect(analysisRequest.userPrompt).toContain('<coverage_context>')
    expect(analysisRequest.userPrompt).toContain('創意(3443) | 上游: 台積電 | 相關主題: CoWoS')
    expect(analysisRequest.userPrompt).toContain('<taiwan_market_signals>')
    expect(analysisRequest.userPrompt).toContain('月營收YoY')
    expect(analysisRequest.userPrompt).toContain('<historical_analogs>')
    expect(analysisRequest.userPrompt).toContain('2023 台積電 AI 行情 - 成功案例')
    expect(analysisRequest.userPrompt).toContain('<portfolio_holdings>')
    expect(analysisRequest.userPrompt).toContain('A 級優先處理只選 1-3 檔')
    expect(analysisRequest.userPrompt).toContain('不要在每檔持股重複改寫整段供應鏈')
    expect(analysisRequest.userPrompt).toContain('不要寫「AI 不確定」')
    expect(analysisRequest.userPrompt).toContain('必須先寫完整的中文分析評論')
    expect(analysisRequest.userPrompt).not.toContain('BRAIN_UPDATE')
    expect(extractDailyEventAssessments(insight)).toEqual([])
    expect(extractDailyBrainUpdate(insight)).toEqual({})
    expect(stripDailyAnalysisEmbeddedBlocks(insight)).toBe('## 今日總結\nOK')
    expect(report).toMatchObject({
      date: '2026/03/28',
      totalTodayPnl: 1234,
      injectedKnowledgeIds: ['fa-001', 'rm-001'],
      injectedKnowledgeItems: [
        expect.objectContaining({
          id: 'fa-001',
          title: '營收成長率解讀',
          sourceTag: '財報分析實務',
        }),
      ],
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      analysisVersion: 2,
      rerunReason: 'finmind-confirmed',
      finmindConfirmation: expect.objectContaining({
        expectedMarketDate: '2026-03-28',
        status: 'confirmed',
      }),
      ritualMode: expect.objectContaining({
        label: '收盤後儀式模式',
      }),
      tomorrowActionCard: expect.objectContaining({
        title: '明日動作卡',
      }),
    })
    expect(report.injectedKnowledgeItems).toHaveLength(1)
  })

  it('injects <cross_portfolio_events> when matrix non-empty', () => {
    const request = buildDailyAnalysisRequest({
      today: '2026/05/16',
      holdingSummary: '持股摘要',
      crossPortfolioEvents: '- 2026-05-20 法說會 (台積電 2330) · 影響 portfolio: me / family / kid',
    })

    expect(request.userPrompt).toContain('<cross_portfolio_events>')
    expect(request.userPrompt).toContain('影響 portfolio: me / family / kid')
    expect(request.userPrompt).toContain('</cross_portfolio_events>')
    expect(request.systemPrompt).toContain('cross_portfolio_events')
  })

  it('omits cross_portfolio_events block when only one portfolio', () => {
    const request = buildDailyAnalysisRequest({
      today: '2026/05/16',
      holdingSummary: '持股摘要',
      crossPortfolioEvents: '',
    })

    expect(request.userPrompt).not.toContain('<cross_portfolio_events>')
    expect(request.systemPrompt).not.toContain('cross_portfolio_events')
  })

  // R6 (Codex R5 finding #3): shared research must be its own independently-tagged prompt
  // section — never appended inside <portfolio_holdings> where per-stock weight-based
  // truncation (buildBudgetedHoldingSummary) could silently drop it along with a small
  // holding's whole dossier.
  it('injects <shared_research> as its own section, separate from <portfolio_holdings>', () => {
    const request = buildDailyAnalysisRequest({
      today: '2026/05/16',
      holdingSummary: '持股摘要',
      sharedResearchContext:
        '- [id:rec-2330][2330][company_research] 護城河穩固（as_of:2026-05-10）',
    })

    expect(request.userPrompt).toContain('<shared_research>')
    expect(request.userPrompt).toContain('</shared_research>')
    expect(request.userPrompt).toContain('id:rec-2330')
    expect(request.untrustedSlices).toEqual(
      expect.arrayContaining([
        {
          field: 'shared_research',
          text: '- [id:rec-2330][2330][company_research] 護城河穩固（as_of:2026-05-10）',
        },
      ])
    )
    expect(request.systemPrompt).toContain('shared_research')
    expect(request.userPrompt).toContain('sourced_research 記憶')
  })

  it('omits <shared_research> when no shared research context was selected', () => {
    const request = buildDailyAnalysisRequest({
      today: '2026/05/16',
      holdingSummary: '持股摘要',
      sharedResearchContext: '',
    })

    expect(request.userPrompt).not.toContain('<shared_research>')
    expect(request.systemPrompt).not.toContain('shared_research')
  })

  it('prompt includes <risk_status> block for stocks with active risk', () => {
    const riskStatusContext = formatRiskStatusForPrompt([
      {
        code: '2330',
        name: '台積電',
        risk: {
          active: [
            {
              type: 'warning',
              startDate: '2026-05-15',
              reason: '股價異常波動',
            },
          ],
        },
      },
    ])
    const request = buildDailyAnalysisRequest({
      today: '2026/05/17',
      holdingSummary: '持股摘要',
      riskStatusContext,
    })

    expect(request.userPrompt).toContain('<risk_status>')
    expect(request.userPrompt).toContain(
      '- 2330 台積電: 注意股 since 2026-05-15 （未訂結束日） reason: 股價異常波動'
    )
    expect(request.userPrompt).toContain('</risk_status>')
    expect(request.userPrompt).toContain('它不是買進/持有/賣出訊號')
    expect(request.systemPrompt).toContain('risk_status')
  })

  it('prompt skips <risk_status> when no active risk', () => {
    const request = buildDailyAnalysisRequest({
      today: '2026/05/17',
      holdingSummary: '持股摘要',
      riskStatusContext: formatRiskStatusForPrompt([{ code: '2330', name: '台積電' }]),
    })

    expect(request.userPrompt).not.toContain('<risk_status>')
    expect(request.systemPrompt).not.toContain('risk_status')
  })

  it('formatRiskStatusForPrompt does not print daysRemaining=0 when null', () => {
    const text = formatRiskStatusForPrompt({
      code: '2330',
      name: '台積電',
      type: 'warning',
      startDate: '2026-05-15',
      endDate: null,
      daysRemaining: null,
      reason: '股價異常',
    })

    expect(text).toContain('未訂結束日')
    expect(text).not.toContain('剩 0 天')
  })

  it('formatRiskStatusForPrompt keeps daysRemaining=0 when endDate is today', () => {
    const text = formatRiskStatusForPrompt({
      code: '2330',
      name: '台積電',
      type: 'disposition',
      startDate: '2026-05-15',
      endDate: '2026-05-17',
      daysRemaining: 0,
      reason: '處置期間',
    })

    expect(text).toContain('until 2026-05-17')
    expect(text).toContain('剩 0 天結束')
    expect(text).not.toContain('未訂結束日')
  })

  it('injects <leader_dimensions> block when leader 4D >= 2', () => {
    const leaderDimensionsContext = formatLeaderDimensionsForPrompt([
      {
        code: '2330',
        name: '台積電',
        leaderDimensions: leaderDimensions(['marketShare', 'profit', 'revenue', 'moat']),
      },
    ])
    const request = buildDailyAnalysisRequest({
      today: '2026/03/28',
      holdingSummary: '持股摘要',
      leaderDimensionsContext,
    })

    expect(request.userPrompt).toContain('<leader_dimensions code="2330" name="台積電">')
    expect(request.userPrompt).toContain('market_share: 市佔 60%')
    expect(request.userPrompt).toContain('profit: ROE 28% / OPM 45%')
    expect(request.userPrompt).toContain('revenue: 連續 5 年 YoY > 業界均')
    expect(request.userPrompt).toContain('moat: 規模、技術、轉換成本三項')
    expect(request.userPrompt).toContain('leader_strength: 4/4 (full)')
    expect(request.systemPrompt).toContain('leader_dimensions')
  })

  it('omits leader_dimensions block when 4D = 0', () => {
    const leaderDimensionsContext = formatLeaderDimensionsForPrompt([
      {
        code: '2330',
        name: '台積電',
        leaderDimensions: leaderDimensions([]),
      },
    ])
    const request = buildDailyAnalysisRequest({
      today: '2026/03/28',
      holdingSummary: '持股摘要',
      leaderDimensionsContext,
    })

    expect(leaderDimensionsContext).toBe('')
    expect(request.userPrompt).not.toContain('<leader_dimensions')
    expect(request.systemPrompt).not.toContain('leader_dimensions')
  })

  it('keeps STOCK_SIGNALS in the main prompt while removing BRAIN_UPDATE', () => {
    expect(getStockSignalsSource({})).toBe('main')
    const targets = formatStockSignalTargets({
      changes: [
        {
          code: '2330',
          name: '台積電',
          type: 'stock',
          price: 950,
          changePct: 1.06,
          todayPnl: 10000,
          totalPct: 5.56,
        },
        {
          code: '2454',
          name: '聯發科',
          type: 'stock',
          price: 1190,
          changePct: -0.84,
          todayPnl: -5000,
          totalPct: -0.83,
        },
      ],
      frameworksByStock: [
        { code: '2330', framework: { mode: '趨勢家', reason: '成長股' } },
        { code: '2454', framework: { mode: '價值者', reason: '核心股' } },
      ],
      taiwanMarketSignals: [
        { code: '2330', revenueYoY: 25.6, targetFreshnessDays: 3, eventWindow: ['法說會'] },
      ],
    })
    const request = buildDailyAnalysisRequest({
      today: '2026/03/28',
      holdingSummary: '持股摘要',
      stockSignalTargets: targets.text,
      stockSignalsContractEnabled: true,
    })

    expect(request.maxTokens).toBe(2200)
    expect(request.userPrompt).toContain('<stock_signal_targets>')
    expect(request.userPrompt).toContain('2330 台積電 type=stock')
    expect(request.systemPrompt).toContain('STOCK_SIGNALS')
    expect(request.systemPrompt).toContain('"schemaVersion":1')
    expect(request.systemPrompt).toContain(
      '股票 / ETF 的 STOCK_SIGNALS[].verdict 永遠不寫「AI不確定」或「AI 不確定」'
    )
    expect(request.systemPrompt).toContain(
      'missingData 負責列 structured gaps，verdict 只寫「具體資料邊界 + 下一個檢查點」'
    )
    expect(request.systemPrompt).not.toContain('BRAIN_UPDATE')
    expect(request.userPrompt).not.toContain('BRAIN_UPDATE')
    STOCK_SIGNAL_LABELS.forEach((label) => {
      expect(request.systemPrompt).toContain(label)
      expect(request.userPrompt).toContain(label)
    })
    expect(request.systemPrompt).toContain('EVENT_ASSESSMENTS → STOCK_SIGNALS')
    expect(request.systemPrompt).not.toContain('EVENT_ASSESSMENTS → STOCK_SIGNALS → BRAIN_UPDATE')
  })

  it('removes STOCK_SIGNALS from the main prompt when source is proactive', () => {
    expect(getStockSignalsSource({ VITE_DAILY_STOCK_SIGNALS_SOURCE: 'proactive' })).toBe(
      'proactive'
    )
    const request = buildDailyAnalysisRequest({
      today: '2026/03/28',
      holdingSummary: '持股摘要',
      stockSignalTargets: '2330 台積電 type=stock price=950 today=+1.06%',
      stockSignalsContractEnabled: true,
      stockSignalsSource: 'proactive',
    })

    expect(request.maxTokens).toBe(2200)
    expect(request.userPrompt).not.toContain('<stock_signal_targets>')
    expect(request.userPrompt).not.toContain('STOCK_SIGNALS')
    expect(request.systemPrompt).not.toContain('STOCK_SIGNALS')
    expect(request.systemPrompt).not.toContain('BRAIN_UPDATE')
  })

  it('gates STOCK_SIGNALS prompt injection when the contract flag is disabled', () => {
    const request = buildDailyAnalysisRequest({
      today: '2026/03/28',
      holdingSummary: '持股摘要',
      stockSignalTargets: '2330 台積電 type=stock',
      stockSignalsContractEnabled: false,
    })

    expect(request.maxTokens).toBe(2200)
    expect(request.userPrompt).not.toContain('<stock_signal_targets>')
    expect(request.systemPrompt).not.toContain('STOCK_SIGNALS')
    expect(request.systemPrompt).not.toContain('BRAIN_UPDATE')
    expect(request.userPrompt).not.toContain('BRAIN_UPDATE')
  })

  it('keeps every stock identity in the stock_signal_targets formatter under budget', () => {
    const changes = Array.from({ length: 25 }, (_, index) => ({
      code: `${2300 + index}`,
      name: `測試股${index}`,
      type: index % 3 === 0 ? 'warrant' : 'stock',
      price: 100 + index,
      changePct: index / 10,
      todayPnl: index * 1000,
      totalPct: index / 5,
    }))
    const result = formatStockSignalTargets({
      changes,
      frameworksByStock: changes.map((change) => ({
        code: change.code,
        framework: {
          mode: '趨勢家',
          reason: '這是一段很長的框架說明，必要時應該先被 budget drop 掉。',
        },
      })),
      taiwanMarketSignals: changes.map((change) => ({
        code: change.code,
        revenueYoY: 20,
        targetFreshnessDays: 5,
        eventWindow: ['很長的事件名稱需要被壓縮'],
      })),
    })

    expect(result.text.length).toBeLessThanOrEqual(1800)
    changes.forEach((change) => {
      expect(result.text).toContain(change.code)
      expect(result.text).toContain(change.name)
      expect(result.text).toContain(`type=${change.type}`)
    })
  })

  it('extracts STOCK_SIGNALS from preferred object and tolerant bare array', () => {
    const preferred = `## 📈 STOCK_SIGNALS
\`\`\`json
{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2330","name":"台積電","signal":"順風 · 加碼有理","verdict":"站穩月線且外資續買。","evidenceBullets":["今日 +1.06%"],"tags":["半導體"]}]}
\`\`\``
    const bare = `## STOCK_SIGNALS
[{"code":"2454","name":"聯發科","signal":"逆風 · 留意停損","verdict":"跌破短線支撐。"}]`

    expect(
      extractDailyStockSignals(preferred, { targetCodes: ['2330'], contractEnabled: true }).rows[0]
    ).toMatchObject({
      code: '2330',
      rowKind: 'ai',
      signal: '順風 · 加碼有理',
      verdict: '站穩月線且外資續買。',
    })
    expect(extractDailyStockSignals(bare, { targetCodes: ['2454'] }).rows[0]).toMatchObject({
      code: '2454',
      rowKind: 'ai',
      signal: '逆風 · 留意停損',
    })
  })

  it('normalizes STOCK_SIGNALS invalid labels, duplicate rows, extras, caps, and missing targets', () => {
    const insight = `## 今日總結
OK
## STOCK_SIGNALS
\`\`\`json
{"schemaVersion":1,"STOCK_SIGNALS":[
  {"code":"2330","name":"台積電","signal":"看多","verdict":"看多，應該追價","evidenceBullets":["12345678901234567890123456789012345678901234567890","第二條","第三條","第四條"],"tags":["超長標籤名稱需要截斷","AI","第三","第四","第五"]},
  {"code":"2308","name":"台達電","signal":"熱 · 不建議追價","verdict":"急漲後不追。"},
  {"code":"2308","name":"台達電","signal":"順風 · 加碼有理","verdict":"duplicate should not overwrite first valid。"},
  {"code":"9999","name":"多餘","signal":"穩 · 按計畫檢查"}
]}
\`\`\`
## BRAIN_UPDATE
{}`
    const result = extractDailyStockSignals(insight, {
      targetRows: [
        { code: '2330', name: '台積電', type: 'stock' },
        { code: '2308', name: '台達電', type: 'stock' },
        { code: '2454', name: '聯發科', type: 'stock' },
      ],
      contractEnabled: true,
    })

    expect(result.rows).toHaveLength(3)
    expect(result.rows[0]).toMatchObject({
      code: '2330',
      signal: '',
      signalStatus: 'invalid-ai-label',
    })
    expect(result.rows[0].evidenceBullets).toHaveLength(3)
    expect(result.rows[0].evidenceBullets[0].length).toBeLessThanOrEqual(48)
    expect(result.rows[0].tags).toHaveLength(4)
    expect(result.rows[0].tags[0].length).toBeLessThanOrEqual(12)
    expect(result.rows[1]).toMatchObject({
      code: '2308',
      signal: '熱 · 不建議追價',
      verdict: '急漲後不追。',
    })
    expect(result.rows[2]).toMatchObject({
      code: '2454',
      rowKind: 'fallback',
      signal: '',
      signalStatus: 'missing-ai-row',
      verdict: '',
    })
    expect(result.meta).toMatchObject({
      targetCount: 3,
      parsedCount: 4,
      validCount: 1,
      missingCount: 1,
      invalidCount: 2,
      extraCount: 1,
      source: 'ai-stock-signals',
    })
  })

  describe('verdict-vs-hydration regression', () => {
    it('replays raw 20-row verdicts and only flags the real 8227 stock warning', () => {
      const rawVerdictsTsv = `6862	三集瑞-KY	medium	熱 · 不建議追價	今日大漲+9.95%，外資自營同買但屬短線急拉，追高風險高，宜等回檔。
2543	皇昌	low	穩 · 按計畫檢查	今日+6.94%且外資大買逾200萬張，但累計仍-37%，反彈未脫套牢，按計畫檢查。
053848	亞翔凱基5B購	low	熱 · 不建議追價	權證累計已+192.8%，槓桿高且有時間價值耗損，AI不確定，不建議追價。
1717	長興	low	逆風 · 留意停損	今日小漲但外資5日大賣逾414萬張，PER52偏高，留意賣壓與停損。
3443	創意	low	熱 · 不建議追價	累計+71.8%且PER132、PBR40估值極高，今日近平盤，追價風險大。
4583	台灣精銳	medium	逆風 · 留意停損	持倉累計 -8.0%，今日平盤但外資與自營5日皆小賣，PER 59.2 偏高，留意停損紀律。
00637L	滬深300正2	medium	熱 · 不建議追價	槓桿型ETF累計 +14.2% 但今日 -1.86%，外資與自營雙賣，波動放大不建議追價。
2313	華通	medium	熱 · 不建議追價	累計 +38.1% 漲幅大，但今日 -2.45% 且外資5日大賣逾千萬股，獲利了結壓力升，不宜追價。
3231	緯創	medium	穩 · 按計畫檢查	今日 -2.84% 回檔，但外資投信5日同買、PER 17.1 相對合理，累計 +27.1% 按計畫續抱檢查。
3017	奇鋐	medium	逆風 · 留意停損	累計 +85.7% 漲幅驚人，今日 -4.06% 急殺且三大法人5日全賣，PBR 22.6 偏貴，留意停損保獲利。
2308	台達電	medium	逆風 · 留意停損	今日-5.15%且PER84.8偏高、外資5日連賣，但累計仍+78.6%，留意回檔守住停損。
3013	晟銘電	low	熱 · 不建議追價	今日-5.79%、自營5日大賣而外資小買，方向分歧，累計-3.1%偏弱，不建議追。
6770	力積電	medium	逆風 · 留意停損	今日重挫-7.90%，外資大買卻被自營大賣對沖，波動高，留意停損保護累計獲利。
3006	晶豪科	medium	逆風 · 留意停損	今日急殺-9.18%，三大法人5日同步賣超，雖累計+35.7%仍應留意停損。
1503	士電	medium	逆風 · 留意停損	今日重挫-9.89%，外資5日仍買但自營賣超，PER36偏高，留意停損。
702157	華星光元大58購	low	熱 · 不建議追價	權證累計+690.7%已大幅價內，時間價值與槓桿風險高，不宜追價。AI不確定後續標的走勢。
705200	加百裕國票58購01	low	逆風 · 留意停損	權證價0.87且累計-17.9%，時間價值流失快，留意歸零風險。AI不確定標的走勢。
3491	昇達科	medium	熱 · 不建議追價	累計+58.2%且PER 211.7、PBR 38.21估值極高，法人5日同步賣超，不建議追價。
6274	台燿	medium	熱 · 不建議追價	累計+234.3%漲幅巨大，PER 116.3、PBR 25.74偏貴，外資自營賣超僅投信買，過熱勿追。
8227	巨有科技	low	穩 · 按計畫檢查	累計+48.7%且外資自營小幅買超，但PER 81.2偏高，缺營收動能資料，按計畫檢查。`
      const warrantCodes = new Set(['053848', '702157', '705200'])
      const etfCodes = new Set(['00637L'])
      const rows = rawVerdictsTsv
        .trim()
        .split('\n')
        .map((line) => {
          const [code, name, convictionTier, signal, verdict] = line.split('\t')
          return {
            code,
            name,
            type: warrantCodes.has(code) ? '權證' : etfCodes.has(code) ? 'ETF' : '股票',
            convictionTier,
            signal,
            verdict,
          }
        })
      const payload = {
        schemaVersion: 1,
        STOCK_SIGNALS: rows.map((row) => ({
          code: row.code,
          name: row.name,
          type: row.type,
          signal: row.signal,
          coverageStatus: 'ok',
          convictionTier: row.convictionTier,
          coverageConfirmedCount: row.type === '權證' ? 0 : 4,
          verdict: row.verdict,
        })),
      }
      const result = extractDailyStockSignals(`## STOCK_SIGNALS\n${JSON.stringify(payload)}`, {
        targetRows: rows.map(({ code, name, type }) => ({ code, name, type })),
        contractEnabled: true,
      })

      const warningRows = result.rows.filter((row) => row.qualityWarning)
      const normalNonWarrantRows = result.rows.filter(
        (row) => row.type !== '權證' && row.code !== '8227'
      )
      expect(result.rows).toHaveLength(20)
      expect(warningRows.map((row) => row.code)).toEqual(['8227'])
      expect(warningRows[0].qualityWarning).toContain('缺營收動能資料')
      expect(warningRows[0].qualityWarning.match(/缺營收動能資料/g)).toHaveLength(1)
      expect(normalNonWarrantRows).toHaveLength(16)
      expect(normalNonWarrantRows.filter((row) => row.qualityWarning)).toEqual([])
      expect(result.rows.filter((row) => row.type === '權證')).toHaveLength(3)
      expect(result.rows.filter((row) => row.type === '權證' && row.qualityWarning)).toEqual([])
    })
  })

  it('keeps the first valid duplicate row when an invalid row appears first', () => {
    const result = extractDailyStockSignals(
      `## STOCK_SIGNALS
[{"code":"2330","signal":"看多"},{"code":"2330","signal":"逆風 · 留意停損","verdict":"第二筆是第一個有效判定。"}]`,
      { targetRows: [{ code: '2330', name: '台積電' }] }
    )

    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toMatchObject({
      code: '2330',
      signal: '逆風 · 留意停損',
      verdict: '第二筆是第一個有效判定。',
    })
    expect(result.meta).toMatchObject({ validCount: 1, invalidCount: 1, missingCount: 0 })
  })

  it('strips all embedded daily blocks while preserving JSON-only fallback', () => {
    const insight = `## 今日總結
OK
## EVENT_ASSESSMENTS
[]
## STOCK_SIGNALS
{"schemaVersion":1,"STOCK_SIGNALS":[]}
## BRAIN_UPDATE
{}`

    expect(stripDailyAnalysisEmbeddedBlocks(insight)).toBe('## 今日總結\nOK')

    const jsonOnlyInsight = `## EVENT_ASSESSMENTS
[]
## STOCK_SIGNALS
{"schemaVersion":1,"STOCK_SIGNALS":[]}
## BRAIN_UPDATE
{}`
    expect(stripDailyAnalysisEmbeddedBlocks(jsonOnlyInsight)).toContain('STOCK_SIGNALS')
  })

  it('preserves stockBreakdownRows and stockSignalMeta in buildDailyReport', () => {
    const stockBreakdownRows = [{ code: '2330', signal: '順風 · 加碼有理' }]
    const report = buildDailyReport({
      changes: [{ code: '2330', name: '台積電' }],
      stockBreakdownRows,
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        targetCount: 1,
        parsedCount: 1,
        validCount: 1,
        missingCount: 0,
        invalidCount: 0,
        extraCount: 0,
        source: 'ai-stock-signals',
      },
    })

    expect(report.stockBreakdownRows).toBe(stockBreakdownRows)
    expect(report.stockSignalMeta).toMatchObject({
      schemaVersion: 1,
      parserVersion: 1,
      contractEnabled: true,
      targetCount: 1,
      validCount: 1,
      source: 'ai-stock-signals',
    })
  })

  it('accepts and preserves compact analysisTrace metadata without prompt content', () => {
    const report = buildDailyReport({
      aiInsight: 'summary text',
      analysisTrace: {
        startedAt: 1_764_300_000_000,
        finishedAt: 1_764_300_014_200,
        totalMs: 14_200,
        main: {
          model: 'gpt-test',
          endpointClass: 'streaming',
          mode: 'primary',
          durationMs: 10_800,
          timeoutMs: 120_000,
          firstDeltaMs: 900,
          errorClass: null,
          rawSafeLength: 2400,
          userPrompt: 'must not persist',
        },
        batches: [
          {
            model: 'gpt-test',
            endpointClass: 'sync',
            mode: 'repair-batch',
            durationMs: 2400,
            timeoutMs: 120_000,
            firstDeltaMs: 0,
            errorClass: 'timeout',
            errorMessage: 'request timed out after 120000ms',
            rawSafeLength: 0,
            batchIndex: 1,
            attempt: 2,
            splitFromBatchIndex: 0,
            targetCodes: ['2330', '2454'],
            systemPrompt: 'must not persist',
          },
        ],
        steps: {
          quoteSync: { startMs: 0, endMs: 100, ms: 100 },
          finmindHydration: {
            startMs: 100,
            endMs: 1200,
            ms: 1100,
            requestedCodes: 10,
            missingCodes: 4,
            timedOut: false,
          },
          aiMain: {
            startMs: 1200,
            endMs: 12_000,
            ms: 10_800,
            mode: 'stream',
            maxTokens: 2600,
            firstDeltaMs: 900,
            streamError: false,
          },
          aiSignalsRepair: {
            triggered: true,
            missingTargets: 4,
            batches: [{ size: 4, ms: 2400, attempts: 2, succeeded: true }],
            totalMs: 2400,
          },
          aiSignalsProactive: {
            dispatchedAtMs: 1250,
            batches: [{ size: 2, ms: 1400, attempts: 1, status: 'success' }],
            parallelDegree: 2,
            aggregateValidCount: 2,
          },
          persistence: { startMs: 12_000, endMs: 12_030, ms: 30, observationCount: 10 },
        },
        promptSizes: {
          blindChars: 1200,
          mainChars: 8200,
          fallbackChars: 0,
        },
      },
    })

    expect(report.analysisTrace).toMatchObject({
      startedAt: 1_764_300_000_000,
      finishedAt: 1_764_300_014_200,
      totalMs: 14_200,
      main: {
        model: 'gpt-test',
        endpointClass: 'streaming',
        mode: 'primary',
        durationMs: 10_800,
        timeoutMs: 120_000,
        firstDeltaMs: 900,
        errorClass: null,
        rawSafeLength: 2400,
      },
      batches: [
        {
          model: 'gpt-test',
          endpointClass: 'sync',
          mode: 'repair-batch',
          durationMs: 2400,
          timeoutMs: 120_000,
          errorClass: 'timeout',
          errorMessage: 'request timed out after 120000ms',
          rawSafeLength: 0,
          batchIndex: 1,
          attempt: 2,
          splitFromBatchIndex: 0,
          targetCodes: ['2330', '2454'],
        },
      ],
      steps: {
        finmindHydration: {
          requestedCodes: 10,
          missingCodes: 4,
          timedOut: false,
        },
        aiMain: {
          mode: 'stream',
          maxTokens: 2600,
          firstDeltaMs: 900,
          streamError: false,
        },
        aiSignalsRepair: {
          triggered: true,
          missingTargets: 4,
          batches: [{ size: 4, ms: 2400, attempts: 2, succeeded: true }],
        },
        aiSignalsProactive: {
          dispatchedAtMs: 1250,
          batches: [{ size: 2, ms: 1400, attempts: 1, status: 'success' }],
          parallelDegree: 2,
          aggregateValidCount: 2,
        },
        persistence: {
          ms: 30,
          observationCount: 10,
        },
      },
      promptSizes: {
        blindChars: 1200,
        mainChars: 8200,
        fallbackChars: 0,
      },
    })
    expect(JSON.stringify(report.analysisTrace)).not.toContain('systemPrompt')
    expect(JSON.stringify(report.analysisTrace)).not.toContain('userPrompt')
  })

  it('preserves metric-level revenue provenance in analysisTrace without quality-warning false positives', () => {
    const report = buildDailyReport({
      aiInsight: '8227 巨有科技：月營收 2026-05 YoY +25.3%，依計畫續抱。',
      analysisTrace: {
        steps: {
          fundamentalHydration: {
            byMetric: {
              revenue: {
                provenance: {
                  source: 'mops',
                  fetchedAt: '2026-06-07T02:30:00.000Z',
                  period: '2026-05',
                },
                freshness: 'fresh',
                fallbackRank: 0,
                shadowSources: [
                  {
                    source: 'finmind',
                    status: 'unpublished',
                    reason: 'before-publish-window',
                  },
                ],
              },
            },
          },
        },
      },
    })

    expect(report.analysisTrace?.steps.fundamentalHydration.byMetric.revenue).toMatchObject({
      source: 'mops',
      fetchedAt: '2026-06-07T02:30:00.000Z',
      period: '2026-05',
      freshness: 'fresh',
      fallbackRank: 0,
      shadowSources: [
        {
          source: 'finmind',
          status: 'unpublished',
          reason: 'before-publish-window',
        },
      ],
      provenance: {
        source: 'mops',
        fetchedAt: '2026-06-07T02:30:00.000Z',
        period: '2026-05',
        freshness: 'fresh',
        fallbackRank: 0,
        shadowSources: [
          {
            source: 'finmind',
            status: 'unpublished',
            reason: 'before-publish-window',
          },
        ],
      },
    })
    expect(report.analysisTrace?.steps.qualityWarnings).toBeUndefined()
  })

  it('trace shape: wrapper mirrors canonical provenance fields', () => {
    const normalized = normalizeAnalysisTraceForReport({
      steps: {
        fundamentalHydration: {
          byMetric: {
            revenue: {
              provenance: {
                source: 'mops',
                fetchedAt: '2026-06-07T02:30:00.000Z',
                period: '2026-05',
              },
              freshness: 'fresh',
              fallbackRank: 0,
              shadowSources: [
                {
                  source: 'finmind',
                  status: 'timeout',
                  reason: 'exceeded-shadow-budget',
                },
              ],
            },
          },
        },
      },
    })

    const revenue = normalized.steps.fundamentalHydration.byMetric.revenue
    expect(revenue).toMatchObject({
      source: 'mops',
      fetchedAt: '2026-06-07T02:30:00.000Z',
      period: '2026-05',
      freshness: 'fresh',
      fallbackRank: 0,
      shadowSources: [
        {
          source: 'finmind',
          status: 'timeout',
          reason: 'exceeded-shadow-budget',
        },
      ],
    })
    expect(revenue.provenance).toEqual({
      source: 'mops',
      fetchedAt: '2026-06-07T02:30:00.000Z',
      period: '2026-05',
      freshness: 'fresh',
      fallbackRank: 0,
      shadowSources: [
        {
          source: 'finmind',
          status: 'timeout',
          reason: 'exceeded-shadow-budget',
          fetchedAt: null,
          value: null,
          primaryValue: null,
          disagreement: null,
        },
      ],
    })
  })

  it('saved report trace preserves byCode for multi-holding portfolio', () => {
    const codes = [
      '8227',
      '2330',
      '3013',
      ...Array.from({ length: 52 }, (_, index) => `9${String(index).padStart(3, '0')}`),
    ]
    const byCode = Object.fromEntries(
      codes.map((code, index) => [
        code,
        {
          byMetric: {
            revenue: {
              provenance: {
                source: index % 2 === 0 ? 'mops' : 'finmind',
                fetchedAt: '2026-06-07T02:30:00.000Z',
                period: '2026-05',
                freshness: 'fresh',
                fallbackRank: index % 2,
                shadowSources: [],
              },
            },
          },
        },
      ])
    )
    const report = buildDailyReport({
      aiInsight: 'multi-holding report',
      analysisTrace: {
        steps: {
          fundamentalHydration: {
            byCode,
          },
        },
      },
    })

    const savedByCode = report.analysisTrace.steps.fundamentalHydration.byCode
    expect(Object.keys(savedByCode)).toHaveLength(50)
    for (const code of ['8227', '2330', '3013']) {
      expect(savedByCode[code].byMetric.revenue.provenance).toMatchObject({
        source: expect.any(String),
        fetchedAt: '2026-06-07T02:30:00.000Z',
        period: '2026-05',
        freshness: 'fresh',
        fallbackRank: expect.any(Number),
        shadowSources: [],
      })
    }
    expect(savedByCode[codes[50]]).toBeUndefined()
  })

  it('preserves value/originalRequestedMonth/effectiveMonth/monthsBack after trace normalize', () => {
    const report = buildDailyReport({
      aiInsight: 'fallback trace report',
      analysisTrace: {
        steps: {
          fundamentalHydration: {
            byCode: {
              8227: {
                byMetric: {
                  revenue: {
                    provenance: {
                      value: 272_523_000,
                      originalRequestedMonth: '2026-05',
                      effectiveMonth: '2026-04',
                      monthsBack: 1,
                      source: 'mops',
                      fetchedAt: '2026-05-10T11:00:00.000Z',
                      period: '2026-04',
                      freshness: 'fresh',
                      fallbackRank: 0,
                      shadowSources: [],
                    },
                  },
                },
              },
            },
          },
        },
      },
    })

    const provenance =
      report.analysisTrace.steps.fundamentalHydration.byCode['8227'].byMetric.revenue.provenance
    expect(provenance).toMatchObject({
      value: 272_523_000,
      originalRequestedMonth: '2026-05',
      effectiveMonth: '2026-04',
      monthsBack: 1,
      source: 'mops',
      period: '2026-04',
    })
  })

  it('preserves nested financials provenance through buildDailyReport', () => {
    const report = buildDailyReport({
      aiInsight: '8227 巨有科技：EPS 2.5，ROE 因季度不一致暫不顯示。',
      analysisTrace: {
        steps: {
          fundamentalHydration: {
            byCode: {
              8227: {
                byMetric: {
                  financials: {
                    source: 'finmind',
                    fetchedAt: '2026-06-07T02:30:00.000Z',
                    period: '2026Q1',
                    freshness: 'fresh',
                    fallbackRank: 0,
                    provenance: {
                      roe: {
                        suppressedReason: 'period_mismatch',
                        finQuarter: '2025Q4',
                        bsQuarter: '2026Q1',
                      },
                    },
                    value: {
                      eps: 2.5,
                      roe: null,
                    },
                  },
                },
              },
            },
          },
        },
      },
    })

    expect(
      report.analysisTrace.steps.fundamentalHydration.byCode['8227'].byMetric.financials.value
        .provenance.roe
    ).toMatchObject({
      suppressedReason: 'period_mismatch',
      finQuarter: '2025Q4',
      bsQuarter: '2026Q1',
    })
  })

  it('daily prompt system teaches MOPS primary / FinMind shadow revenue freshness language', () => {
    const request = buildDailyAnalysisRequest({
      today: '2026/06/07',
      taiwanMarketSignals:
        '8227 巨有科技｜月營收 2026-05 publish window 6/1-10，暫無 latest YoY，以 2026-04 (YoY +12.3%) 為最新',
    })

    expect(request.systemPrompt).toContain('【月營收資料來源層級】')
    expect(request.systemPrompt).toContain('primary: MOPS 公司公告')
    expect(request.systemPrompt).toContain('shadow: FinMind paid API')
    expect(request.systemPrompt).toContain('publish window 6/1-10')
    expect(request.systemPrompt).toContain('以 2026-04')
  })

  it('surfaces real 6862 aiInsight prose as per-line analysisTrace quality warnings', () => {
    const aiInsight = `## 今日總結
大盤重挫 -1.33%，AI/半導體族群全面回檔（士電 -9.89%、晶豪科 -9.18%、力積電 -7.90%），但整體持倉仍 +311 元，靠三集瑞-KY +9.95% 與權證撐盤；最大風險是 AI 高估值群同步殺盤剛開始。

## 📊 個股策略分析

**A 級① 6862 三集瑞-KY（+9.95%，total +3.38%）— 🟡 中信心**
- fact：今日逆大盤暴漲 9.95% 至 204.5，外資連 1 買、自營連 1 買，但無月營收/事件資料佐證（freshness=missing）。
- interpretation：大盤 -1.33% 下單檔接近漲停＝明顯個股題材或籌碼面驅動，但我「不確定」催化來源，無法確認是真突破還是一日行情。PER 33.5、PBR 3.27 不算極端貴。
- action：傾向續抱不追高。明日若帶量站穩 195（今日漲停前緩衝區）可留，跌破 188 減 1/2 鎖利。不在 200 以上加碼。
- if-wrong：若這是無基本面支撐的一日軋空，最可能明天開高走低留長上影，那我錯在把籌碼行情當趨勢。

**A 級② 1503 士電（-9.89%，total +5.23%）— 🟡 中信心**
- fact：今日近跌停殺至 241.5，外資連 1 買（+770569）卻仍重挫，PER 36、PBR 3.31。重電族群（命中率僅 27%🔴需定性）。
- interpretation：外資 5 日仍淨買但股價跌停，屬「籌碼與價格背離」＝多半是獲利了結＋大盤殺盤共振，非個股利空確認。獲利仍 +5.23%，緩衝薄。
- action：明日守 235（跌停隔日慣性支撐）則留；若再破 235 且量增，減 1/2。不攤平（重電受政策標案主導，無新標案消息不接刀）。
- if-wrong：若有未揭露的標案落空或財報利空，跌勢會延續，那我錯在把它當純技術回檔。

**A 級③ 2308 台達電（-5.15%，total +78.64%）— 🟡 中信心**
- fact：今日 -5.15% 至 2300，外資連 1 賣、投信連 1 賣，PER 84.8 屬高位。AI 電源權值股。
- interpretation：高估值＋法人雙賣＋大盤殺盤＝AI 群獲利了結首當其衝。獲利厚（+78%），無須恐慌但要設防守。
- action：守季線概念區（資料缺，先用今日 2300 為錨）。明日若破 2250 減 1/4 鎖利，續抱核心。不加碼。
- if-wrong：若只是大盤帶量回測、AI 訂單無變，這是洗盤，我錯在過早減碼。

**其餘持股快照（沿用 thesis，依紀律）：**
- 2543 皇昌｜+6.94% 但 total -37.04%｜反彈但仍深套，明日過 52 才考慮減碼出場，否則續觀察
- 053848 亞翔凱基5B購｜+3.92% total +192.82%｜權證大賺，分批了結 1/2 鎖利，剩餘設追蹤
- 1717 長興｜+1.31% 抗跌｜沿用 thesis，暫不動作
- 3443 創意｜+0.23% total +71.82%｜PER 132 極貴，明日破 4300 減 1/4
- 4583 台灣精銳｜0% total -8.04%｜無量觀望，守 660
- 00637L 滬深300正2｜-1.86%｜槓桿 ETF，total +14% 仍守，破 21 檢討
- 2313 華通｜-2.45% 外資大賣 -1162 萬｜🔴蘋果週期主導，守 250
- 3231 緯創｜-2.84% 外資連買｜抗跌相對強，沿用 thesis
- 3017 奇鋐｜-4.06% total +85.71%｜🟢法人三殺，破 2500 減 1/4
- 3013 晟銘電｜-5.79% total -3.11%｜🟢高可信，外資買但跌，破 118 減碼
- 6770 力積電｜-7.90%｜外資大買但自營大賣，量縮觀望
- 3006 晶豪科｜-9.18% total +35.67%｜法人三殺，守 215 否則減 1/2
- 702157 華星光元大58購｜0% total +690%｜權證巨幅獲利，務必分批了結
- 705200 加百裕國票58購01｜0% total -17.92%｜權證虧損，設停損 0.8 出場
- 3491 昇達科｜0% PER 211｜估值極貴，無量觀望
- 6274 台燿｜0% total +234%｜無量，守 1650
- 8227 巨有科技｜0% 法人連買｜沿用 thesis

## 🔥 事件連動分析
1. **大盤 -1.33% × AI 高估值群**：士電/晶豪科/力積電/台達電/奇鋐同日重挫，PER 普遍 >40，屬「高估值族群在指數回檔時被優先提款」，非個股各自利空，是系統性風險偏好下降。
2. **三集瑞-KY 逆勢漲停 × 大盤殺盤**：資金從高基期 AI 股輪動到中小型題材股的跡象，但缺事件佐證，AI 不確定可持續性。`
    const report = buildDailyReport({
      aiInsight,
      changes: [{ code: '6862', name: '三集瑞-KY', instrumentType: '股票' }],
      stockBreakdownRows: [{ code: '6862', name: '三集瑞-KY', instrumentType: '股票' }],
      analysisTrace: {
        steps: {
          aiMain: { ms: 120, mode: 'stream', maxTokens: 2200 },
        },
      },
    })

    expect(report.analysisTrace?.steps.qualityWarnings).toHaveLength(4)
    expect(report.analysisTrace?.steps.qualityWarnings).toEqual([
      expect.objectContaining({
        line: 8,
        code: '6862',
        hits: expect.arrayContaining(['我「不確定」', '無法確認']),
      }),
      expect.objectContaining({
        line: 10,
        code: '6862',
        hits: expect.arrayContaining(['無基本面支撐']),
      }),
      expect.objectContaining({
        line: 21,
        hits: expect.arrayContaining(['資料缺']),
      }),
      expect.objectContaining({
        line: 45,
        code: '6862',
        hits: expect.arrayContaining(['缺事件佐證', 'AI 不確定']),
      }),
    ])
  })

  it('does NOT flag warrant aiInsight line that lacks literal 權證 word', () => {
    const aiInsight = '053848 亞翔凱基5B購 累計 +192.8%，AI 不確定後續走勢。'
    const changes = [{ code: '053848', instrumentType: '權證' }]
    const stockBreakdownRows = [{ code: '053848', instrumentType: '權證' }]
    const trace = { steps: {} }
    withAiInsightQualityWarnings(trace, aiInsight, { changes, stockBreakdownRows })
    expect(trace.steps.qualityWarnings).toBeUndefined()
  })

  it('aiInsight detector catches whitespace variant with verdict sanitizer parity', () => {
    const trace = { steps: {} }
    const aiInsight = '6862 三集瑞-KY：今日市況 AI 不 確定 的趨勢仍需按計畫檢查。'
    const stockBreakdownRows = [{ code: '6862', name: '三集瑞-KY', instrumentType: '股票' }]

    withAiInsightQualityWarnings(trace, aiInsight, { stockBreakdownRows })

    expect(trace.steps.qualityWarnings).toEqual([
      expect.objectContaining({
        line: 1,
        code: '6862',
        hits: expect.arrayContaining(['AI 不 確定']),
      }),
    ])
  })

  it('aiInsight detector catches Unicode invisible chars', () => {
    const trace = { steps: {} }
    const aiInsight = '6862 三集瑞-KY：今日 AI不\u200b確定 趨勢仍需按計畫檢查。'
    const stockBreakdownRows = [{ code: '6862', name: '三集瑞-KY', instrumentType: '股票' }]

    withAiInsightQualityWarnings(trace, aiInsight, { stockBreakdownRows })

    expect(trace.steps.qualityWarnings).toEqual([
      expect.objectContaining({
        line: 1,
        code: '6862',
        hits: expect.arrayContaining(['AI不確定']),
      }),
    ])
  })

  it('aiInsight detector catches Cf format chars', () => {
    const trace = { steps: {} }
    const aiInsight = '6862 三集瑞-KY：今日 AI\ufff9不確定 趨勢仍需按計畫檢查。'
    const stockBreakdownRows = [{ code: '6862', name: '三集瑞-KY', instrumentType: '股票' }]

    withAiInsightQualityWarnings(trace, aiInsight, { stockBreakdownRows })

    expect(trace.steps.qualityWarnings).toEqual([
      expect.objectContaining({
        line: 1,
        code: '6862',
        hits: expect.arrayContaining(['AI不確定']),
      }),
    ])
  })

  it('aiInsight detector preserves AI不確定性', () => {
    const trace = { steps: {} }
    const aiInsight = '6862 三集瑞-KY：統計顯示 AI不確定性 升高，仍按計畫檢查。'
    const stockBreakdownRows = [{ code: '6862', name: '三集瑞-KY', instrumentType: '股票' }]

    withAiInsightQualityWarnings(trace, aiInsight, { stockBreakdownRows })

    expect(trace.steps.qualityWarnings).toBeUndefined()
  })

  it('aggregates row-level qualityWarning into analysisTrace.steps.qualityWarnings', () => {
    const stockBreakdownRows = [
      normalizeStockSignalRow(
        {
          code: '3013',
          name: '晟銘電',
          instrumentType: '股票',
          verdict:
            'AI不確定：今日-5.79%、累計轉負，自營5日連賣，外資小買難抵賣壓，按計畫控管風險。',
        },
        { instrumentType: '股票' }
      ),
      normalizeStockSignalRow(
        {
          code: '8227',
          name: '巨有科技',
          instrumentType: '股票',
          verdict: '外資自營小幅買超，估值偏高但動能尚在，依持倉計畫檢查；AI 不確定。',
        },
        { instrumentType: '股票' }
      ),
      normalizeStockSignalRow(
        {
          code: '053848',
          name: '亞翔凱基5B購',
          type: '權證',
          instrumentType: '權證',
          verdict: '權證累計+192.8%已大幅獲利，時間價值衰減快，AI不確定，宜留意停利出場。',
        },
        { instrumentType: '權證' }
      ),
    ].filter(Boolean)

    const report = buildDailyReport({
      aiInsight: '',
      stockBreakdownRows,
      analysisTrace: {
        steps: {
          aiMain: { ms: 120, mode: 'stream', maxTokens: 2200 },
        },
      },
    })

    const stock3013 = report.stockBreakdownRows.find((row) => row.code === '3013')
    const stock8227 = report.stockBreakdownRows.find((row) => row.code === '8227')
    const warrant = report.stockBreakdownRows.find((row) => row.code === '053848')
    expect(stock3013?.verdict).not.toMatch(/AI ?不確定/)
    expect(stock3013?.rawVerdict).toContain('AI不確定')
    expect(stock8227?.verdict).not.toMatch(/AI ?不確定/)
    expect(stock8227?.rawVerdict).toContain('AI 不確定')
    expect(warrant?.verdict).toContain('AI不確定')
    expect(warrant?.qualityWarning).toBeUndefined()
    expect(report.analysisTrace?.steps.qualityWarnings).toEqual([
      expect.objectContaining({
        source: 'verdict',
        code: '3013',
        hits: ['AI不確定'],
      }),
      expect.objectContaining({
        source: 'verdict',
        code: '8227',
        hits: ['AI 不確定'],
      }),
    ])
  })

  it('aggregates 8227 exact hedge + 3013 spaced AI 不確定 sanitized warnings to trace', () => {
    const stockBreakdownRows = [
      normalizeStockSignalRow(
        {
          code: '3013',
          instrumentType: '股票',
          verdict:
            'AI 不確定：今日-5.79%、累計轉負、自營5日連賣，外資小買難抵賣壓，按計畫控管風險。',
        },
        { instrumentType: '股票' }
      ),
      normalizeStockSignalRow(
        {
          code: '8227',
          instrumentType: '股票',
          verdict: '外資5日小幅買超90,211，但僅4月營收且PER81偏高，AI不確定，按計畫檢查。',
        },
        { instrumentType: '股票' }
      ),
      normalizeStockSignalRow(
        {
          code: '053848',
          instrumentType: '權證',
          verdict: '權證累計+192.8%已大幅獲利，時間價值衰減快，AI不確定，宜留意停利出場。',
        },
        { instrumentType: '權證' }
      ),
    ]
    const trace = { steps: {} }

    withAiInsightQualityWarnings(trace, '...aiInsight clean...', { stockBreakdownRows })

    const verdictHits = (trace.steps.qualityWarnings || []).filter(
      (warning) => warning.source === 'verdict'
    )
    expect(verdictHits).toHaveLength(2)
    expect(verdictHits.map((warning) => warning.code).sort()).toEqual(['3013', '8227'])
    expect(stockBreakdownRows.find((row) => row?.code === '8227')?.verdict).not.toMatch(
      /AI ?不確定/
    )
    expect(stockBreakdownRows.find((row) => row?.code === '8227')?.rawVerdict).toContain('AI不確定')
    expect(verdictHits.find((warning) => warning.code === '8227')?.hits).toEqual(
      expect.arrayContaining(['AI不確定'])
    )
  })

  it('scrubs forbidden phrases while preserving rawVerdict + qualityWarning', () => {
    const row = { code: '3013', verdict: 'AI 不確定：...' }
    const normalized = normalizeStockSignalRow(row, { instrumentType: '股票' })
    expect(normalized?.verdict).toBe('暫無高信心結論，按計畫檢查。')
    expect(normalized?.rawVerdict).toBe(row.verdict)
    expect(normalized?.qualityWarning).toContain('AI 不確定')
  })

  it('preserves aiInsight quality warnings while adding row-level verdict warnings', () => {
    const trace = { steps: {} }
    const aiInsight = '6862 三集瑞-KY：AI 不確定後續走勢。'
    const stockBreakdownRows = [
      { code: '6862', name: '三集瑞-KY', instrumentType: '股票' },
      {
        code: '3013',
        name: '晟銘電',
        qualityWarning: 'verdict contains forbidden phrases: AI不確定',
      },
    ]

    withAiInsightQualityWarnings(trace, aiInsight, { stockBreakdownRows })

    expect(trace.steps.qualityWarnings).toEqual([
      expect.objectContaining({
        line: 1,
        code: '6862',
        hits: ['AI 不確定'],
      }),
      expect.objectContaining({
        source: 'verdict',
        code: '3013',
        hits: ['AI不確定'],
      }),
    ])
  })

  it('preserves aiBlind skipped and fallbackBrain status metadata', () => {
    const normalized = normalizeAnalysisTraceForReport({
      startedAt: 1_764_300_000_000,
      finishedAt: 1_764_300_001_000,
      totalMs: 1_000,
      steps: {
        aiBlind: {
          ms: 120,
          skipped: true,
          reason: 'manual-rerun',
          mode: 'non-stream',
          maxTokens: 900,
        },
        aiFallbackBrain: {
          status: 'failed',
          ms: 240,
          startedAtMs: 150,
          endedAtMs: 390,
          fallbackMode: true,
        },
      },
    })

    expect(normalized).toMatchObject({
      steps: {
        aiBlind: {
          ms: 120,
          skipped: true,
          reason: 'manual-rerun',
          mode: 'non-stream',
          maxTokens: 900,
        },
        aiFallbackBrain: {
          status: 'failed',
          ms: 240,
          startedAtMs: 150,
          endedAtMs: 390,
          fallbackMode: true,
        },
      },
    })
  })

  it('normalizes cron FinMind hydration code lists and direct dataset stats', () => {
    const normalized = normalizeAnalysisTraceForReport({
      steps: {
        finmindHydration: {
          ms: 42,
          requestedCodes: ['2330', '2454', ''],
          missingCodes: ['2454'],
          timedOut: true,
          timedOutCodes: ['2454'],
          datasets: {
            institutional: { ok: 1, failed: 1, errorCount: 1, rowCount: 3 },
            valuation: { ok: 2, failed: 0, errorCount: 0, rowCount: 2 },
          },
          monthlyAvailability: {
            revenue: { ok: 1, failed: 0, rowCount: 13, latestDateByCode: { 2330: '2026-05' } },
            balanceSheet: {
              ok: 1,
              failed: 0,
              rowCount: 4,
              latestQuarterByCode: { 2330: '2026-03-31' },
            },
            cashFlow: {
              ok: 0,
              failed: 1,
              rowCount: 0,
              latestQuarterByCode: {},
            },
          },
        },
      },
    })

    expect(normalized.steps.finmindHydration).toMatchObject({
      ms: 42,
      requestedCodes: 2,
      missingCodes: 1,
      timedOut: true,
      timedOutCodes: ['2454'],
      datasets: {
        institutional: { ok: 1, failed: 1, errorCount: 1, rowCount: 3 },
        valuation: { ok: 2, failed: 0, errorCount: 0, rowCount: 2 },
      },
      monthlyAvailability: {
        revenue: { ok: 1, failed: 0, rowCount: 13 },
        balanceSheet: { ok: 1, failed: 0, rowCount: 4 },
        cashFlow: { ok: 0, failed: 1, rowCount: 0 },
      },
    })
  })

  it('preserves latestDateByCode and latestQuarterByCode labels in normalized trace', () => {
    const trace = normalizeAnalysisTraceForReport({
      steps: {
        finmindHydration: {
          monthlyAvailability: {
            revenue: {
              ok: 5,
              failed: 0,
              rowCount: 65,
              latestDateByCode: { 8227: '2026-05-01', 2330: '2026-05-01' },
            },
            balanceSheet: {
              ok: 5,
              failed: 0,
              rowCount: 20,
              latestQuarterByCode: { 8227: '2026-03-31', 2330: '2026-03-31' },
            },
          },
        },
      },
    })

    expect(trace.steps.finmindHydration.monthlyAvailability.revenue.latestDateByCode).toEqual({
      8227: '2026-05-01',
      2330: '2026-05-01',
    })
    expect(
      trace.steps.finmindHydration.monthlyAvailability.balanceSheet.latestQuarterByCode
    ).toEqual({
      8227: '2026-03-31',
      2330: '2026-03-31',
    })
  })

  // Sprint 4 §1 R2 (Codex review) — conviction-tier gate must survive
  // `buildDailyReport()` so the「🔴 最多 3 條」 status reaches the saved
  // daily report object (and from there into history + the print path).
  it('preserves convictionHighCount / convictionGateLimit / convictionGateStatus through buildDailyReport', () => {
    const report = buildDailyReport({
      changes: [{ code: '2330', name: '台積電' }],
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        targetCount: 1,
        parsedCount: 1,
        validCount: 1,
        source: 'ai-stock-signals',
        convictionHighCount: 4,
        convictionGateLimit: 3,
        convictionGateStatus: 'too-many-high-conviction',
      },
    })
    expect(report.stockSignalMeta.convictionHighCount).toBe(4)
    expect(report.stockSignalMeta.convictionGateLimit).toBe(3)
    expect(report.stockSignalMeta.convictionGateStatus).toBe('too-many-high-conviction')
  })

  // Sprint 5 Phase 0 A2 R1 (Codex Phase 0 review fix 2) — the previous
  // null-as-zero bug actually lived in `normalizeStockSignalMetaForReport`
  // (called by buildDailyReport), not just in reportUtils. Direct regression
  // test against the build path so a future regression on either normalizer
  // gets caught.
  it('treats explicit null conviction fields as absent through buildDailyReport', () => {
    const report = buildDailyReport({
      changes: [{ code: '2330', name: '台積電' }],
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        convictionHighCount: null,
        convictionGateLimit: null,
        convictionGateStatus: null,
      },
    })
    expect(report.stockSignalMeta.convictionHighCount).toBeUndefined()
    expect(report.stockSignalMeta.convictionGateLimit).toBeUndefined()
    expect(report.stockSignalMeta.convictionGateStatus).toBeUndefined()
  })

  it('defaults required stock-signal counts to 0 but omits optional null counts through buildDailyReport', () => {
    const report = buildDailyReport({
      changes: [{ code: '2330', name: '台積電' }],
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        targetCount: null,
        parsedCount: null,
        validCount: null,
        missingCount: null,
        invalidCount: null,
        extraCount: null,
        rejectedCount: null,
        convictionHighCount: null,
        convictionGateLimit: null,
        convictionGateStatus: 'ok',
      },
    })
    expect(report.stockSignalMeta.targetCount).toBe(0)
    expect(report.stockSignalMeta.parsedCount).toBe(0)
    expect(report.stockSignalMeta.validCount).toBe(0)
    expect(report.stockSignalMeta.missingCount).toBe(0)
    expect(report.stockSignalMeta.invalidCount).toBe(0)
    expect(report.stockSignalMeta.extraCount).toBe(0)
    expect(Object.prototype.hasOwnProperty.call(report.stockSignalMeta, 'rejectedCount')).toBe(
      false
    )
    expect(report.stockSignalMeta.convictionHighCount).toBeUndefined()
    expect(report.stockSignalMeta.convictionGateLimit).toBeUndefined()
    expect(report.stockSignalMeta.convictionGateStatus).toBeUndefined()
  })

  it('omits optional stock-signal counts for boolean and garbage values through buildDailyReport', () => {
    const report = buildDailyReport({
      changes: [{ code: '2330', name: '台積電' }],
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        rejectedCount: true,
        convictionHighCount: false,
        convictionGateLimit: 'N/A',
        convictionGateStatus: 'too-many-high-conviction',
      },
    })
    expect(Object.prototype.hasOwnProperty.call(report.stockSignalMeta, 'rejectedCount')).toBe(
      false
    )
    expect(report.stockSignalMeta.convictionHighCount).toBeUndefined()
    expect(report.stockSignalMeta.convictionGateLimit).toBeUndefined()
    expect(report.stockSignalMeta.convictionGateStatus).toBeUndefined()
  })

  it('preserves explicit string-zero optional stock-signal counts through buildDailyReport', () => {
    const report = buildDailyReport({
      changes: [{ code: '2330', name: '台積電' }],
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        rejectedCount: '0',
        convictionHighCount: '0',
        convictionGateLimit: '3',
        convictionGateStatus: 'ok',
      },
    })
    expect(report.stockSignalMeta.rejectedCount).toBe(0)
    expect(report.stockSignalMeta.convictionHighCount).toBe(0)
    expect(report.stockSignalMeta.convictionGateLimit).toBe(3)
    expect(report.stockSignalMeta.convictionGateStatus).toBe('ok')
  })

  it('keeps the downstream conviction gate helper state-gated after count normalization', () => {
    const absentReport = buildDailyReport({
      changes: [{ code: '2330', name: '台積電' }],
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        convictionHighCount: null,
        convictionGateLimit: null,
        convictionGateStatus: null,
      },
    })
    expect(readStockSignalConvictionGateState(absentReport.stockSignalMeta)).toEqual({
      state: 'absent',
    })

    const failedReport = buildDailyReport({
      changes: [{ code: '2330', name: '台積電' }],
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        convictionHighCount: '4',
        convictionGateLimit: '3',
        convictionGateStatus: 'too-many-high-conviction',
      },
    })
    expect(readStockSignalConvictionGateState(failedReport.stockSignalMeta)).toEqual({
      state: 'measured-failed',
      convictionHighCount: 4,
      convictionGateLimit: 3,
    })
  })

  // Sprint 5 Phase 0 R1 (Qwen Phase 0 review fix 4) — status-only meta
  // (status: 'ok' but count + limit null/missing) must NOT emit a
  // partial gate. The A3 contract is atomic — all three or none.
  it('treats status-only meta as fully Absent through buildDailyReport', () => {
    const report = buildDailyReport({
      changes: [{ code: '2330', name: '台積電' }],
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        convictionGateStatus: 'ok',
        convictionHighCount: null,
        convictionGateLimit: null,
      },
    })
    expect(report.stockSignalMeta.convictionGateStatus).toBeUndefined()
    expect(report.stockSignalMeta.convictionHighCount).toBeUndefined()
    expect(report.stockSignalMeta.convictionGateLimit).toBeUndefined()
  })

  it('infers analysisStatus=succeeded when ai insight present and signals valid', () => {
    const report = buildDailyReport({
      aiInsight: 'today summary',
      stockSignalMeta: {
        contractEnabled: true,
        targetCount: 1,
        validCount: 1,
        source: 'ai-stock-signals',
      },
    })
    expect(report.analysisStatus).toBe('succeeded')
    expect(report.dataStage).toBe('t0-preliminary')
    expect(report.analysisStage).toBe('t0-preliminary')
  })

  it('infers analysisStatus=failed when aiError present and no insight', () => {
    const report = buildDailyReport({
      aiInsight: null,
      aiError: { message: 'AI 分析逾時，請稍後再試。', code: '20' },
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
    })
    expect(report.analysisStatus).toBe('failed')
    expect(report.dataStage).toBe('t1-confirmed')
    expect(report.analysisStage).toBe('t1-confirmed')
  })

  it('infers analysisStatus=failed when insight exists but all targeted stock signals are missing', () => {
    const report = buildDailyReport({
      aiInsight: 'summary text',
      stockSignalMeta: {
        contractEnabled: true,
        targetCount: 20,
        validCount: 0,
        source: 'missing-stock-signals-block',
      },
    })
    expect(report.analysisStatus).toBe('failed')
  })

  it('honours an explicit analysisStatus override', () => {
    const report = buildDailyReport({
      aiInsight: 'summary',
      analysisStatus: 'failed',
    })
    expect(report.analysisStatus).toBe('failed')
  })

  it('builds breakdown rows with timeout copy when analysisStatus is failed', () => {
    const rows = buildStockBreakdownRowsFromChanges(
      [{ code: '2330', name: '台積電' }],
      { contractEnabled: true, targetCount: 1, source: 'missing-stock-signals-block' },
      { analysisStatus: 'failed', aiError: { message: 'AI 分析逾時' }, hasInsight: false }
    )
    expect(rows[0].verdict).toBe('沒有個股 AI 判定。')
    expect(rows[0].fallbackReason).toBe('timeout')
    expect(rows[0].rowKind).toBe('fallback')
  })

  it('builds breakdown rows with missing-block copy when analysisStatus is partial', () => {
    const rows = buildStockBreakdownRowsFromChanges(
      [{ code: '2330', name: '台積電' }],
      { contractEnabled: true, targetCount: 1, source: 'missing-stock-signals-block' },
      { analysisStatus: 'partial', hasInsight: true }
    )
    expect(rows[0].verdict).toContain('結構化判定缺漏')
    expect(rows[0].fallbackReason).toBe('missing-block')
    expect(rows[0].rowKind).toBe('fallback')
  })

  it('builds breakdown rows with not-run copy when no run yet', () => {
    const rows = buildStockBreakdownRowsFromChanges([{ code: '2330', name: '台積電' }], null, {
      analysisStatus: 'pending',
      hasInsight: false,
    })
    expect(rows[0].verdict).toBe('沒有個股 AI 判定。')
    expect(rows[0].fallbackReason).toBe('not-run')
    expect(rows[0].rowKind).toBe('fallback')
  })

  it('keeps fallbackReason null when row carries a real signal', () => {
    const rows = buildStockBreakdownRowsFromChanges(
      [{ code: '2330', name: '台積電', signal: '順風 · 加碼有理' }],
      { contractEnabled: true, targetCount: 1, validCount: 1, source: 'ai-stock-signals' },
      { analysisStatus: 'succeeded', hasInsight: true }
    )
    expect(rows[0].signal).toBe('順風 · 加碼有理')
    expect(rows[0].fallbackReason).toBeNull()
    expect(rows[0].rowKind).toBe('ai')
  })

  it('merges targetHydration missing status into row financialEvidence sourceAvailability', () => {
    const rows = buildStockBreakdownRowsFromChanges(
      [{ code: '1404', name: '遠東新', signal: '穩 · 按計畫檢查' }],
      { contractEnabled: true, targetCount: 1, validCount: 1, source: 'ai-stock-signals' },
      {
        financialEvidenceByCode: new Map([
          [
            '1404',
            {
              metadata: { type: '股票' },
              targetConsensus: null,
              valuation: {},
              institutionalStreak: { rowCount: 0 },
            },
          ],
        ]),
        targetHydration: {
          byCode: {
            1404: { status: 'missing' },
          },
        },
      }
    )

    expect(rows[0].financialEvidence.metadata.sourceAvailability).toMatchObject({
      target: 'uncovered',
    })
  })

  it('marks failed reports as retryable by default with retryCount=0', () => {
    const report = buildDailyReport({
      aiInsight: null,
      aiError: { message: 'AI 分析逾時，請稍後再試。', code: '20' },
    })
    expect(report.analysisStatus).toBe('failed')
    expect(report.retryCount).toBe(0)
    expect(report.retryable).toBe(true)
  })

  it('caps retry count at MAX_AUTO_RETRY_COUNT and disables retryable', () => {
    const report = buildDailyReport({
      aiInsight: null,
      aiError: { message: 'AI 分析逾時', code: '20' },
      retryCount: 5,
    })
    expect(report.retryCount).toBe(3)
    expect(report.retryable).toBe(false)
  })

  it('Z1: buildTaiwanMarketSignals reads canonical dossier.fundamentals.revenue instead of vendor finmind.revenue', () => {
    const signals = buildTaiwanMarketSignals(
      /** @type {any} */ ({
        today: '2026-05-12',
        holdings: [{ code: '2330', name: '台積電' }],
        dossiers: [
          {
            code: '2330',
            name: '台積電',
            meta: { industry: '半導體' },
            fundamentals: {
              revenue: {
                value: 2_365_800_000,
                revenue: 2_365_800_000,
                period: '2026-04',
                revenueYoY: 25.6,
                revenueMoM: 3.1,
                source: 'mops',
                fetchedAt: '2026-05-10T11:30:00.000Z',
                freshness: 'fresh',
              },
            },
            finmind: {
              revenue: [{ revenueMonth: '2026/04', revenueYoY: 1.2, revenueMoM: 0.1 }],
              // FinMind institutional net is in 股 (memory feedback_chip_metric_units…);
              // realistic 股 magnitudes so the 股→張 ÷1000 is exercised, not rounded to ~0.
              institutional: [
                { date: '2026-05-11', foreign: 800_000, investment: 200_000, dealer: -50_000 },
                { date: '2026-05-08', foreign: -100_000, investment: 50_000, dealer: 10_000 },
                { date: '2026-05-07', foreign: 0, investment: 0, dealer: 0 },
                { date: '2026-05-06', foreign: 0, investment: 0, dealer: 0 },
                { date: '2026-05-05', foreign: 0, investment: 0, dealer: 0 },
              ],
            },
            targets: [],
          },
        ],
        newsEvents: [],
      })
    )
    expect(signals[0].revenueYoY).toBe(25.6)
    expect(signals[0].revenue).toMatchObject({
      period: '2026-04',
      source: 'mops',
      freshness: 'fresh',
    })
    expect(formatTaiwanMarketSignals(signals)).toContain('月營收 2026-04')
    expect(formatTaiwanMarketSignals(signals)).toContain('YoY +25.6%')
    // 700_000 股 → 700 張 (matches what the chips page shows; NOT raw 700,000).
    expect(signals[0].institutionalFlow5d).toMatchObject({
      foreign: 700,
      investmentTrust: 250,
      dealer: -40,
    })
    // The AI prompt must LABEL the unit (張) so it can't read 股-magnitude as 張.
    expect(formatTaiwanMarketSignals(signals)).toContain('三大法人5日(張): 外資 700')
  })

  it('F2: the LEGACY institutional path (T86 last5Days) is treated as 股 → 張, not double-divided', () => {
    // Qwen #554 F2: pickFlow prefers the legacy fundamentals.institutionalInvestors.last5Days
    // value. Both T86 (legacy) and FinMind report 股 (code comment + memory
    // feedback_chip_metric_units), so sharesToLots(legacy) must convert ONCE. If legacy were
    // already 張 this would wrongly /1000. Realistic 股 input locks the单位 contract.
    const signals = buildTaiwanMarketSignals(
      /** @type {any} */ ({
        today: '2026-05-12',
        holdings: [{ code: '2330', name: '台積電' }],
        dossiers: [
          {
            code: '2330',
            name: '台積電',
            meta: { industry: '半導體' },
            fundamentals: {
              institutionalInvestors: {
                last5Days: { foreign: 800_000, investmentTrust: 200_000, dealer: -50_000 },
              },
            },
            targets: [],
          },
        ],
        newsEvents: [],
      })
    )
    // 800_000 股 → 800 張 (÷1000 once). NOT 800,000 (raw 股) and NOT 0.8→0 (double-divide).
    expect(signals[0].institutionalFlow5d).toMatchObject({
      foreign: 800,
      investmentTrust: 200,
      dealer: -50,
    })
  })

  it('formats unpublished canonical revenue with concrete publish-window fallback language', () => {
    const text = formatTaiwanMarketSignals([
      {
        code: '8227',
        name: '巨有科技',
        revenueYoY: null,
        revenue: {
          period: '2026-05',
          freshness: 'unpublished',
          reason: 'before-publish-window',
          publishWindow: '6/1-10',
          latestPublished: {
            period: '2026-04',
            revenueYoY: 12.3,
          },
        },
        eventWindow: [],
        institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
      },
    ])

    expect(text).toContain('月營收 2026-05 publish window 6/1-10')
    expect(text).toContain('以 2026-04')
    expect(text).toContain('YoY +12.3%')
    expect(text).not.toMatch(/缺月營收 YoY|無資料|placeholder/i)
  })

  it('family D: loss-making PER=0 emits 「PER 不適用」 into the signal/AI text, not a fabricated 「PER 0.0」', () => {
    // FinMind daily TaiwanStockPER emits PER=0 for loss-making stocks. The signal formatter guarded
    // with `per != null` (0 passes) → the cron-generated / AI-context text said 「估值: PER 0.0（…）」.
    const text = formatTaiwanMarketSignals([
      { code: '2330', name: '台積電', valuationPercentiles: { per: 0 } },
    ])
    expect(text).not.toMatch(/PER\s*0\.0/) // fail-on-old
    expect(text).toContain('PER 不適用')
  })

  it('family D: valid PER still appears in the signal text (guard does not over-suppress)', () => {
    const text = formatTaiwanMarketSignals([
      { code: '2330', name: '台積電', valuationPercentiles: { per: 22.5 } },
    ])
    expect(text).toMatch(/PER\s*22\.5/)
  })

  it('formats fallback canonical revenue with requested and effective month metadata', () => {
    const text = formatTaiwanMarketSignals([
      {
        code: '8227',
        name: '巨有科技',
        revenueYoY: 25.3,
        revenue: {
          value: 272_523_000,
          revenue: 272_523_000,
          period: '2026-04',
          originalRequestedMonth: '2026-05',
          effectiveMonth: '2026-04',
          monthsBack: 1,
          revenueYoY: 25.3,
          revenueMoM: 79.7,
          source: 'mops',
          freshness: 'fresh',
        },
        eventWindow: [],
        institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
      },
    ])

    const revenueSegment = text.split('｜')[1]
    expect(revenueSegment).toBe(
      '月營收 2026-05 publish window 6/1-10 · 以 2026-04 (revenue=272523000, YoY=25.3%, MoM=79.7%) 為最新'
    )
  })

  it('formats canonical quarterly fundamentals, balance sheet, and cash flow in market signals', () => {
    const text = formatTaiwanMarketSignals([
      {
        code: '8227',
        name: '巨有科技',
        revenueYoY: 25.3,
        revenue: {
          value: 272_523_000,
          period: '2026-05',
          revenueYoY: 25.3,
          source: 'mops',
          freshness: 'fresh',
        },
        quarterlyFundamentals: {
          period: '2026Q1',
          eps: 2.5,
          roe: 8.7,
        },
        balanceSheet: {
          period: '2026Q1',
          totalAssets: 86_609_496_850_000,
          totalLiabilities: 27_285_607_640_000,
          shareholderEquity: 59_323_889_210_000,
          debtRatio: 31.5,
        },
        cashFlow: {
          period: '2026Q1',
          operatingCF: 698_976_265_000,
          investingCF: -356_853_756_000,
          financingCF: -119_910_612_000,
        },
        eventWindow: [],
        institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
      },
    ])

    expect(text).toContain('季財務 2026Q1 季EPS=2.5 單季ROE=8.7%')
    expect(text).toContain('資產負債表 2026Q1 總資產=86.6T 股東權益=59.3T')
    expect(text).toContain('負債比=31.5%')
    expect(text).toContain('現金流量表 2026Q1 營業CF=699.0B 投資CF=-356.9B 融資CF=-119.9B')
  })

  it('formats period_mismatch suppress reason into quarterly fundamentals prompt', () => {
    const signals = buildTaiwanMarketSignals({
      today: '2026-06-07',
      holdings: [{ code: '8227', name: '巨有科技' }],
      dossiers: [
        {
          code: '8227',
          name: '巨有科技',
          fundamentals: {
            quarterly: {
              period: '2025Q4',
              eps: 2.5,
              roe: null,
              provenance: {
                roe: {
                  suppressedReason: 'period_mismatch',
                  finQuarter: '2025Q4',
                  bsQuarter: '2026Q1',
                },
              },
            },
          },
          finmind: {},
        },
      ],
      newsEvents: [],
    })

    expect(signals[0].quarterlyFundamentals.provenance.roe).toMatchObject({
      suppressedReason: 'period_mismatch',
      finQuarter: '2025Q4',
      bsQuarter: '2026Q1',
    })

    const text = formatTaiwanMarketSignals(signals)
    expect(text).toMatch(/ROE 不可計算/)
    expect(text).toContain('2025Q4 淨利')
    expect(text).toContain('2026Q1 股東權益')
    expect(text).toContain('季別不對齊')
  })

  it('formats missing_balance_sheet ROE suppression into quarterly fundamentals prompt', async () => {
    const { formatQuarterlyFundamentals } = await dailyAnalysisRuntimeInternals

    const out = formatQuarterlyFundamentals({
      quarterlyFundamentals: {
        eps: 1.2,
        roe: null,
        period: '2026Q1',
        provenance: {
          roe: {
            suppressedReason: 'missing_balance_sheet',
            finQuarter: '2026Q1',
          },
        },
      },
    })

    expect(out).toMatch(/ROE 不可計算/)
    expect(out).toContain('2026Q1 財報已公布')
    expect(out).toContain('資產負債表未公布')
  })

  it.each([
    ['missing_net_income', '淨利欄缺'],
    ['missing_equity', '資產負債表股東權益欄缺'],
    ['nonpositive_equity', '股東權益為負'],
  ])('formats %s ROE suppression into quarterly fundamentals prompt', async (reason, expected) => {
    const { formatQuarterlyFundamentals } = await dailyAnalysisRuntimeInternals

    const out = formatQuarterlyFundamentals({
      quarterlyFundamentals: {
        eps: 1.2,
        roe: null,
        period: '2026Q1',
        provenance: {
          roe: {
            suppressedReason: reason,
            finQuarter: '2026Q1',
          },
        },
      },
    })

    expect(out).toMatch(/ROE 不可計算/)
    expect(out).toContain(expected)
    if (reason === 'nonpositive_equity') expect(out).not.toContain('公司虧損')
  })

  it('formats roe normally when provenance has no suppress reason', () => {
    const text = formatTaiwanMarketSignals([
      {
        code: '8227',
        name: '巨有科技',
        quarterlyFundamentals: {
          period: '2026Q1',
          eps: 2.5,
          roe: 8.7,
          provenance: { source: 'finmind' },
        },
        eventWindow: [],
        institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
      },
    ])

    expect(text).toContain('季財務 2026Q1 季EPS=2.5 單季ROE=8.7%')
    expect(text).not.toContain('ROE 不可計算')
  })

  it('formats unpublished quarterly fundamentals with concrete publish-window wording before deadline', () => {
    const text = formatTaiwanMarketSignals(
      [
        {
          code: '8227',
          name: '巨有科技',
          revenueYoY: null,
          revenue: { value: null, period: null },
          quarterlyFundamentals: {
            period: '2026Q1',
            eps: null,
            roe: null,
            freshness: 'unpublished',
          },
          eventWindow: [],
          institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
        },
      ],
      { now: '2026-05-01T00:00:00+08:00' }
    )

    expect(text).toContain('季財務 unpublished · 期待 5/15 公布')
    expect(text).not.toMatch(/缺ROE資料|無 EPS 可用|缺季財報/)
  })

  it('formats unpublished quarterly, balance sheet, and cash flow as past deadline after publish window', () => {
    const text = formatTaiwanMarketSignals(
      [
        {
          code: '8227',
          name: '巨有科技',
          revenueYoY: null,
          revenue: { value: null, period: null },
          quarterlyFundamentals: {
            period: '2026Q1',
            eps: null,
            roe: null,
            freshness: 'unpublished',
          },
          balanceSheet: {
            period: '2026Q1',
            freshness: 'unpublished',
          },
          cashFlow: {
            period: '2026Q1',
            freshness: 'unpublished',
          },
          eventWindow: [],
          institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
        },
      ],
      { now: '2026-06-07T00:00:00+08:00' }
    )

    expect(text).toContain('季財務 unpublished · 已過 2026-05-15 公布期限')
    expect(text).toContain('資產負債表 unpublished · 已過 2026-05-15 公布期限')
    expect(text).toContain('現金流量表 unpublished · 已過 2026-05-15 公布期限')
    expect(text).not.toContain('期待 5/15 公布')
  })

  it('formats partial balance sheet and cash flow rows with explicit missing-field suffixes', () => {
    const text = formatTaiwanMarketSignals(
      [
        {
          code: '8227',
          name: '巨有科技',
          revenueYoY: null,
          revenue: { value: null, period: null },
          balanceSheet: {
            period: '2026Q1',
            shareholderEquity: 5_932_388_921_000,
            partial: true,
            missingFields: ['totalAssets', 'totalLiabilities'],
          },
          cashFlow: {
            period: '2026Q1',
            operatingCF: 698_976_265_000,
            partial: true,
            missingFields: ['investingCF', 'financingCF', 'cashEndOfPeriod'],
          },
          eventWindow: [],
          institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
        },
      ],
      { now: '2026-06-07T00:00:00+08:00' }
    )

    expect(text).toContain('資產負債表 2026Q1 股東權益=5.93T · 缺總資產/總負債')
    expect(text).toContain('現金流量表 2026Q1 營業CF=699.0B · 缺投資CF/融資CF/期末現金')
  })

  it('formats equityRatio-only balance sheet row with present and missing parts', () => {
    const text = formatTaiwanMarketSignals(
      [
        {
          code: '8227',
          name: '巨有科技',
          revenueYoY: null,
          revenue: { value: null, period: null },
          balanceSheet: {
            period: '2026Q1',
            totalAssets: null,
            totalLiabilities: null,
            shareholderEquity: null,
            debtRatio: null,
            equityRatio: 68.5,
            partial: true,
            missingFields: ['totalAssets', 'totalLiabilities', 'shareholderEquity', 'debtRatio'],
          },
          eventWindow: [],
          institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
        },
      ],
      { now: '2026-06-07T00:00:00+08:00' }
    )

    expect(text).toContain('資產負債表 2026Q1 股東權益比=68.5%')
    expect(text).toContain('缺總資產/總負債/股東權益/負債比')
    expect(text).not.toContain('unpublished')
    expect(text).not.toContain('期限')
  })

  it('still treats fully empty balance sheet rows as unpublished after the publish deadline', () => {
    const text = formatTaiwanMarketSignals(
      [
        {
          code: '8227',
          name: '巨有科技',
          revenueYoY: null,
          revenue: { value: null, period: null },
          balanceSheet: {
            period: '2026Q1',
            totalAssets: null,
            totalLiabilities: null,
            shareholderEquity: null,
            debtRatio: null,
            equityRatio: null,
          },
          eventWindow: [],
          institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
        },
      ],
      { now: '2026-06-07T00:00:00+08:00' }
    )

    expect(text).toContain('資產負債表 unpublished · 已過 2026-05-15 公布期限')
  })

  it.each([
    ['totalAssets', 8_660_949_685_000, '總資產=8.66T'],
    ['totalLiabilities', 2_728_560_764_000, '總負債=2.73T'],
    ['shareholderEquity', 5_932_388_921_000, '股東權益=5.93T'],
    ['debtRatio', 31.5, '負債比=31.5%'],
    ['equityRatio', 68.5, '股東權益比=68.5%'],
  ])(
    'formats balance sheet with only %s present as partial, not unpublished',
    (field, value, expected) => {
      const balanceSheet = {
        period: '2026Q1',
        totalAssets: null,
        totalLiabilities: null,
        shareholderEquity: null,
        debtRatio: null,
        equityRatio: null,
        partial: true,
        missingFields: [],
      }
      balanceSheet[field] = value

      const text = formatTaiwanMarketSignals(
        [
          {
            code: '8227',
            name: '巨有科技',
            revenueYoY: null,
            revenue: { value: null, period: null },
            balanceSheet,
            eventWindow: [],
            institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
          },
        ],
        { now: '2026-06-07T00:00:00+08:00' }
      )

      expect(text).toContain(expected)
      expect(text).not.toContain('unpublished')
      expect(text).not.toContain('期限')
    }
  )

  it.each([
    ['operatingCF', 699_000_000_000, '營業CF=699.0B', '缺投資CF/融資CF/期末現金'],
    ['investingCF', -356_000_000_000, '投資CF=-356.0B', '缺營業CF/融資CF/期末現金'],
    ['financingCF', -119_000_000_000, '融資CF=-119.0B', '缺營業CF/投資CF/期末現金'],
    ['cashEndOfPeriod', 1_500_000_000_000, '期末現金=1.5T', '缺營業CF/投資CF/融資CF'],
  ])(
    'formats cash flow with only %s present as partial, not unpublished',
    (field, value, expectedPresent, expectedMissingSuffix) => {
      const cashFlow = {
        period: '2026Q1',
        operatingCF: null,
        investingCF: null,
        financingCF: null,
        cashEndOfPeriod: null,
        partial: true,
        missingFields: ['operatingCF', 'investingCF', 'financingCF', 'cashEndOfPeriod'].filter(
          (name) => name !== field
        ),
      }
      cashFlow[field] = value

      const text = formatTaiwanMarketSignals(
        [
          {
            code: '8227',
            name: '巨有科技',
            revenueYoY: null,
            revenue: { value: null, period: null },
            cashFlow,
            eventWindow: [],
            institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
          },
        ],
        { now: '2026-06-07T00:00:00+08:00' }
      )

      expect(text).toContain('現金流量表 2026Q1')
      expect(text).toContain(expectedPresent)
      expect(text).toContain(expectedMissingSuffix)
      expect(text).not.toContain('unpublished')
      expect(text).not.toContain('期限')
    }
  )

  it('formats cashEnd-only cash flow row with present and missing parts', () => {
    const text = formatTaiwanMarketSignals(
      [
        {
          code: '8227',
          name: '巨有科技',
          revenueYoY: null,
          revenue: { value: null, period: null },
          cashFlow: {
            period: '2026Q1',
            operatingCF: null,
            investingCF: null,
            financingCF: null,
            cashEndOfPeriod: 1_500_000_000_000,
            partial: true,
            missingFields: ['operatingCF', 'investingCF', 'financingCF'],
          },
          eventWindow: [],
          institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
        },
      ],
      { now: '2026-06-07T00:00:00+08:00' }
    )

    expect(text).toContain('現金流量表 2026Q1 期末現金=1.5T')
    expect(text).toContain('缺營業CF/投資CF/融資CF')
    expect(text).not.toContain('unpublished')
    expect(text).not.toContain('期限')
  })

  it('still treats fully empty cash flow rows as unpublished after the publish deadline', () => {
    const text = formatTaiwanMarketSignals(
      [
        {
          code: '8227',
          name: '巨有科技',
          revenueYoY: null,
          revenue: { value: null, period: null },
          cashFlow: {
            period: '2026Q1',
            operatingCF: null,
            investingCF: null,
            financingCF: null,
            cashEndOfPeriod: null,
          },
          eventWindow: [],
          institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
        },
      ],
      { now: '2026-06-07T00:00:00+08:00' }
    )

    expect(text).toContain('現金流量表 unpublished · 已過 2026-05-15 公布期限')
  })

  it('maps raw FinMind 8227 balance-sheet fixture through mapper to prompt without 10x asset drift', () => {
    const mapped = mapFinMindToFundamentals(
      {
        revenue: [],
        financials: [
          {
            date: '2026-03-31',
            quarter: '2026Q1',
            EPS: 2.5,
            Revenue: 1000,
            GrossProfit: 500,
            NetIncome: 516_117_836_127,
          },
        ],
        balanceSheet: [
          {
            date: '2026-03-31',
            TotalAssets: 8_660_949_685_000,
            Liabilities: 2_728_560_764_000,
            Equity: 5_932_388_921_000,
            Liabilities_per: 31.5,
            Equity_per: 68.5,
          },
        ],
        cashFlow: [
          {
            date: '2026-03-31',
            NetCashInflowFromOperatingActivities: 698_976_265_000,
            CashProvidedByInvestingActivities: -356_853_756_000,
            CashFlowsProvidedFromFinancingActivities: -119_910_612_000,
          },
        ],
      },
      { code: '8227', now: new Date('2026-06-07T02:30:00.000Z') }
    )

    const signals = buildTaiwanMarketSignals({
      today: '2026-06-07',
      holdings: [{ code: '8227', name: '巨有科技' }],
      dossiers: [
        {
          code: '8227',
          name: '巨有科技',
          fundamentals: {
            quarterly: {
              period: mapped.latestQuarter,
              eps: mapped.quarterlyEps,
              roe: mapped.quarterlyRoe,
            },
            balanceSheet: mapped.balanceSheet,
            cashFlow: mapped.cashFlow,
          },
          finmind: {},
        },
      ],
      newsEvents: [],
    })
    const text = formatTaiwanMarketSignals(signals, { now: '2026-06-07T00:00:00+08:00' })

    expect(text).toContain('季財務 2026Q1 季EPS=2.5 單季ROE=8.7%')
    expect(text).toContain('資產負債表 2026Q1 總資產=8.66T 股東權益=5.93T')
    expect(text).toContain('股東權益比=68.5%')
    expect(text).not.toContain('總資產=86.6T')
  })

  it('formats standard canonical revenue when monthsBack is zero', () => {
    const text = formatTaiwanMarketSignals([
      {
        code: '2330',
        name: '台積電',
        revenueYoY: 25.3,
        revenue: {
          value: 410_000_000,
          revenue: 410_000_000,
          period: '2026-04',
          originalRequestedMonth: '2026-04',
          effectiveMonth: '2026-04',
          monthsBack: 0,
          revenueYoY: 25.3,
          revenueMoM: 7.1,
          source: 'mops',
          freshness: 'fresh',
        },
        eventWindow: [],
        institutionalFlow5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
      },
    ])

    const revenueSegment = text.split('｜')[1]
    expect(revenueSegment).toBe(
      '月營收 2026-04 410,000,000 (YoY +25.3%, MoM +7.1%) revYoY +25.30% source mops'
    )
  })

  it('omits valuation evidence when FinMind valuation data is missing', () => {
    const signals = buildTaiwanMarketSignals(
      /** @type {any} */ ({
        today: '2026-05-17',
        holdings: [
          { code: '2330', name: '台積電', price: 100 },
          { code: '2454', name: '聯發科', price: 100 },
        ],
        dossiers: [{ code: '2330', finmind: {} }],
        newsEvents: [],
      })
    )
    const text = formatTaiwanMarketSignals(signals)

    expect(text).not.toContain('PER 0.0')
    expect(text).not.toContain('估值:')
  })

  it('does not convert null valuation fields into zero evidence', () => {
    const signals = buildTaiwanMarketSignals(
      /** @type {any} */ ({
        today: '2026-05-17',
        holdings: [
          { code: '2330', name: '台積電', price: 100 },
          { code: '2454', name: '聯發科', price: 100 },
        ],
        dossiers: [
          { code: '2330', finmind: { valuation: [{ per: null, pbr: null, dividendYield: null }] } },
          { code: '2454', finmind: { valuation: null } },
        ],
        newsEvents: [],
      })
    )
    const text = formatTaiwanMarketSignals(signals)

    expect(Number(null)).toBe(0)
    expect(text).not.toContain('PER 0.0')
    expect(text).not.toContain('殖利率 0.0%')
    expect(text).not.toContain('PBR 0.00')
    expect(text).not.toContain('估值:')
  })

  it('labels stale target consensus as reference-only and suppresses upside', () => {
    const signals = buildTaiwanMarketSignals(
      /** @type {any} */ ({
        today: '2026-05-17',
        holdings: [{ code: '2330', name: '台積電', price: 100 }],
        dossiers: [
          {
            code: '2330',
            targets: [{ firm: 'A', target: 200, date: '2025-01-02' }],
            finmind: {},
          },
        ],
        newsEvents: [],
      })
    )
    const text = formatTaiwanMarketSignals(signals)

    expect(signals[0].targetConsensus).toBeNull()
    expect(text).toContain('距今 500 天')
    expect(text).toContain('已過 90 天，只供參考')
    expect(text).not.toContain('上行空間')
    expect(text).not.toContain('+100.0%')
  })

  it('stale target consensus has isStale=true and upside null in financial evidence map', () => {
    const map = buildDailyFinancialEvidenceMap({
      today: '2026-05-17',
      holdings: [{ code: '2330', price: 100 }],
      dossiers: [
        {
          code: '2330',
          targets: [{ firm: 'OldSec', target: 200, date: '2025-01-02' }],
        },
      ],
    })

    expect(map.get('2330').targetConsensus).toBeNull()
    expect(map.get('2330').targetReadState).toMatchObject({
      freshness: 'stale',
      freshnessDays: 500,
    })
  })

  it('keeps current PER and insufficient-sample metadata in financial evidence', () => {
    const valuationRows = Array.from({ length: 30 }, (_, index) => ({
      date: `2026-04-${String(index + 1).padStart(2, '0')}`,
      per: 15.3 + index / 10,
      pbr: 2,
      dividendYield: 3,
    }))
    const map = buildDailyFinancialEvidenceMap({
      today: '2026-05-17',
      holdings: [{ code: '2330', price: 100, type: '股票' }],
      dossiers: [{ code: '2330', finmind: { valuation: valuationRows } }],
    })

    expect(map.get('2330').metadata).toMatchObject({ type: '股票' })
    expect(map.get('2330').valuation.per).toBe(15.3)
    expect(map.get('2330').valuation.perPercentile).toMatchObject({
      percentile: null,
      method: 'insufficient-data',
      sampleSize: 30,
    })
  })

  it('keeps fresh target consensus upside visible', () => {
    const signals = buildTaiwanMarketSignals(
      /** @type {any} */ ({
        today: '2026-05-17',
        holdings: [{ code: '2330', name: '台積電', price: 100 }],
        dossiers: [
          {
            code: '2330',
            targets: [{ firm: 'A', target: 200, date: '2026-04-17' }],
            finmind: {},
          },
        ],
        newsEvents: [],
      })
    )
    const text = formatTaiwanMarketSignals(signals)

    // G5: a lone analyst target is labeled 單一來源 (not 均目標) — one source is not a consensus —
    // but the fresh upside stays visible.
    expect(text).toContain('單一來源 200')
    expect(text).toContain('+100.0%')
    expect(text).not.toContain('過時')
  })

  it('G5: a high-dispersion sparse pair (86/1150) is not fed to the prompt as 均目標 +618%', () => {
    const signals = buildTaiwanMarketSignals(
      /** @type {any} */ ({
        today: '2026-05-17',
        holdings: [{ code: '2330', name: '台積電', price: 86 }],
        dossiers: [
          {
            code: '2330',
            targets: [
              { firm: 'A', target: 86, date: '2026-05-10' },
              { firm: 'B', target: 1150, date: '2026-05-10' },
            ],
            finmind: {},
          },
        ],
        newsEvents: [],
      })
    )
    const text = formatTaiwanMarketSignals(signals)
    expect(text).toContain('低覆蓋均值') // labeled low-coverage, not 均目標
    expect(text).toContain('目標分歧大')
    expect(text).not.toContain('均目標 618')
    expect(text).not.toMatch(/\+618/) // the fabricated upside is suppressed
  })

  it('G5 B3: a STALE single-source target is labeled 單一來源, not 共識', () => {
    const signals = buildTaiwanMarketSignals(
      /** @type {any} */ ({
        today: '2026-05-17',
        holdings: [{ code: '2330', name: '台積電', price: 100 }],
        dossiers: [
          {
            code: '2330',
            // one source, dated far in the past → stale
            targets: [{ firm: 'A', target: 200, date: '2025-01-01' }],
            finmind: {},
          },
        ],
        newsEvents: [],
      })
    )
    const text = formatTaiwanMarketSignals(signals)
    expect(signals[0].targetConsensus).toBeNull()
    expect(text).toContain('單一來源 200')
    expect(text).toContain('已過 90 天，只供參考')
    expect(text).not.toContain('共識 200') // the stale path no longer calls one source a 共識
  })

  it('R15: malformed holding.price (array/boolean/Date) is rejected by hardened resolveCurrentPrice → consensus upside is null (Codex R14 P3)', () => {
    // Phase 6.4 R15 (Codex R14 P3): regression-lock the
    // dailyAnalysisRuntime R14 hardening. Pre-R14 the local numeric coercer
    // was `Number(value)` + `Number.isFinite`, which accepted boolean
    // `true → 1`, array `[100] → 100`, and Date `→ epoch-ms`. These
    // fabricated `currentPrice` values then minted false `upside` deltas
    // on the daily evidence map.
    // Post-R14 the hardened import rejects all three; `resolveCurrentPrice`
    // returns null; `targetConsensus.upside` becomes null.
    const map = buildDailyFinancialEvidenceMap({
      today: '2026-05-17',
      holdings: [
        { code: 'ARR', price: [100] },
        { code: 'BOOL', price: true },
        { code: 'DATE', price: new Date('2026-05-17') },
      ],
      dossiers: [
        {
          code: 'ARR',
          targets: [{ firm: 'A', target: 200, date: '2026-04-17' }],
        },
        {
          code: 'BOOL',
          targets: [{ firm: 'A', target: 200, date: '2026-04-17' }],
        },
        {
          code: 'DATE',
          targets: [{ firm: 'A', target: 200, date: '2026-04-17' }],
        },
      ],
    })

    expect(map.get('ARR').targetConsensus.upside).toBeNull()
    expect(map.get('BOOL').targetConsensus.upside).toBeNull()
    expect(map.get('DATE').targetConsensus.upside).toBeNull()
    // Valid scalar price stays accepted.
    const sanity = buildDailyFinancialEvidenceMap({
      today: '2026-05-17',
      holdings: [{ code: 'OK', price: 100 }],
      dossiers: [
        {
          code: 'OK',
          targets: [{ firm: 'A', target: 200, date: '2026-04-17' }],
        },
      ],
    })
    expect(sanity.get('OK').targetConsensus.upside).toBeCloseTo(100, 2)
  })

  it('Z3: formatTaiwanMarketSignals labels stale broker coverage as 正常區間', () => {
    const text = formatTaiwanMarketSignals(
      /** @type {any} */ ([
        {
          code: '702157',
          name: '華星光元大58購',
          revenueYoY: null,
          eventWindow: [],
          targetFreshnessDays: 109,
          institutionalFlow5d: { foreign: null, investmentTrust: null, dealer: null },
          sector: '',
        },
      ])
    )
    expect(text).toContain('距今 109 天')
    expect(text).toContain('已過 90 天，只供參考')
    expect(text).toContain('屬正常區間')
  })

  it('Z3: formatTaiwanMarketSignals shows 無券商 cover for null targetFreshnessDays', () => {
    const text = formatTaiwanMarketSignals(
      /** @type {any} */ ([
        {
          code: '0050',
          name: '元大台灣50',
          revenueYoY: null,
          eventWindow: [],
          targetFreshnessDays: null,
          institutionalFlow5d: { foreign: null, investmentTrust: null, dealer: null },
          sector: '',
        },
      ])
    )
    expect(text).toContain('無券商 cover')
  })

  it('synthetic-fallback rows have empty verdict so PR-β resolver can fill it', () => {
    const insight = '## 今日總結\n沒寫 STOCK_SIGNALS 區段'
    const result = extractDailyStockSignals(insight, {
      targetRows: [{ code: '2330', name: '台積電', type: 'stock' }],
      contractEnabled: true,
    })
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toMatchObject({
      code: '2330',
      rowKind: 'fallback',
      signal: '',
      signalStatus: 'missing-ai-row',
      verdict: '',
      source: 'synthesized-fallback',
    })
  })

  it('marks synthesized parse-failed target rows as error rows', () => {
    const result = extractDailyStockSignals('## STOCK_SIGNALS\n```json\n{"schemaVersion":1,', {
      targetRows: [{ code: '2330', name: '台積電', type: 'stock' }],
      contractEnabled: true,
    })

    expect(result.meta.source).toBe('stock-signals-parse-failed')
    expect(result.rows[0]).toMatchObject({
      code: '2330',
      rowKind: 'error',
      signal: '',
      signalStatus: 'ai-batch-failed',
      source: 'synthesized-ai-batch-failed',
    })
  })

  it('AI batch failure produces status=ai-batch-failed not legacy-missing-ai for all rows', () => {
    const signalResult = buildAiBatchFailedStockSignals(
      [
        { code: '2330', name: '台積電', changePct: 1.2 },
        { code: '2454', name: '聯發科', changePct: -1.5 },
      ],
      { parseError: 'http-503' }
    )
    const rows = buildStockBreakdownRowsFromChanges(
      [
        { code: '2330', name: '台積電', changePct: 1.2 },
        { code: '2454', name: '聯發科', changePct: -1.5 },
      ],
      signalResult.meta,
      { analysisStatus: 'partial', hasInsight: true }
    )

    expect(signalResult.meta).toMatchObject({
      source: 'ai-batch-failed',
      status: 'ai-batch-failed',
      parseError: 'http-503',
    })
    expect(signalResult.rows.every((row) => row.rowKind === 'error')).toBe(true)
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.rowKind === 'error')).toBe(true)
    expect(rows.every((row) => row.signalStatus === 'ai-batch-failed')).toBe(true)
    expect(rows.every((row) => row.aiStatus === 'ai-batch-failed')).toBe(true)
    expect(rows.every((row) => row.signalStatus !== 'legacy-missing-ai')).toBe(true)
  })

  it('per-row missing signal does not poison whole batch', () => {
    const signalResult = extractDailyStockSignals(
      `## STOCK_SIGNALS
[{"code":"2330","name":"台積電","signal":"順風 · 加碼有理","verdict":"外資續買。"}]`,
      {
        targetRows: [
          { code: '2330', name: '台積電', changePct: 1.2 },
          { code: '2454', name: '聯發科', changePct: -1.1 },
        ],
      }
    )
    const enriched = mergeStockSignalsIntoChanges(
      [
        { code: '2330', name: '台積電', changePct: 1.2 },
        { code: '2454', name: '聯發科', changePct: -1.1 },
      ],
      signalResult.rows
    )

    expect(signalResult.meta).toMatchObject({
      validCount: 1,
      missingCount: 1,
      source: 'ai-stock-signals',
    })
    expect(enriched[0]).toMatchObject({ signal: '順風 · 加碼有理', aiStatus: 'ok' })
    expect(enriched[1]).toMatchObject({
      signal: '',
      signalStatus: 'missing-ai-row',
      aiStatus: 'no-signal-for-this-stock',
    })
  })

  it('recovers STOCK_SIGNALS JSON from a ```json fence even when ## STOCK_SIGNALS heading is missing', () => {
    const insight = `## 今日總結
今天先按計畫檢查。

\`\`\`json
{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2330","name":"台積電","signal":"穩 · 按計畫檢查","coverageStatus":"ok","verdict":"今天先穩著看。","evidenceBullets":[],"tags":[],"missingData":[]}]}
\`\`\``
    const result = extractDailyStockSignals(insight, {
      targetRows: [{ code: '2330', name: '台積電', type: 'stock' }],
      contractEnabled: true,
    })
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toMatchObject({
      code: '2330',
      signal: '穩 · 按計畫檢查',
    })
    expect(result.meta.validCount).toBe(1)
    expect(result.meta.source).toBe('ai-stock-signals')
  })

  it('does not recover EVENT_ASSESSMENTS or BRAIN_UPDATE via the STOCK_SIGNALS fence fallback', () => {
    const insight = `## 今日總結
\`\`\`json
[{"eventId":"e1","correct":true}]
\`\`\``
    const result = extractDailyStockSignals(insight, {
      targetRows: [{ code: '2330', name: '台積電', type: 'stock' }],
      contractEnabled: true,
    })
    expect(result.meta.source).toBe('missing-stock-signals-block')
    expect(result.rows[0]).toMatchObject({
      code: '2330',
      signal: '',
      signalStatus: 'missing-ai-row',
    })
  })

  it('attaches sanitized stockSignalBatchTraces to the report when provided', () => {
    const report = buildDailyReport({
      aiInsight: 'today summary',
      stockSignalBatchTraces: [
        {
          batchIndex: 0,
          targetCodes: ['2330', '2454'],
          rawLength: 1234,
          hasStockSignalsHeading: true,
          hasJsonFence: false,
          parseError: null,
        },
        {
          batchIndex: 1,
          targetCodes: ['2308'],
          rawLength: 0,
          hasStockSignalsHeading: false,
          hasJsonFence: false,
          parseError: 'AbortError',
        },
      ],
    })
    expect(report.stockSignalBatchTraces).toHaveLength(2)
    expect(report.stockSignalBatchTraces[1]).toMatchObject({
      batchIndex: 1,
      targetCodes: ['2308'],
      rawLength: 0,
      hasJsonFence: false,
      parseError: 'AbortError',
    })
  })

  it('keeps retryCount=0 and retryable=false for successful reports', () => {
    const report = buildDailyReport({
      aiInsight: 'today summary',
      stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
    })
    expect(report.analysisStatus).toBe('succeeded')
    expect(report.retryCount).toBe(0)
    expect(report.retryable).toBe(false)
  })

  it('merges AI rows over all changes and synthesizes fallback breakdown rows', () => {
    const changes = [
      { code: '2330', name: '台積電', changePct: 1.2 },
      { code: '2454', name: '聯發科', changePct: -2.4 },
    ]
    const signalResult = extractDailyStockSignals(
      `## STOCK_SIGNALS
[{"code":"2330","name":"台積電","signal":"順風 · 加碼有理","verdict":"外資續買。"}]`,
      { targetRows: changes }
    )
    const enriched = mergeStockSignalsIntoChanges(changes, signalResult.rows)
    const rows = buildStockBreakdownRowsFromChanges(enriched, signalResult.meta)

    expect(enriched[0]).toMatchObject({ signal: '順風 · 加碼有理', verdict: '外資續買。' })
    expect(enriched[1]).toMatchObject({ signal: '', signalStatus: 'missing-ai-row' })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ code: '2330', rowKind: 'ai', signal: '順風 · 加碼有理' })
    expect(rows[1]).toMatchObject({
      code: '2454',
      rowKind: 'fallback',
      signal: '',
      signalStatus: 'missing-ai-row',
    })
  })

  it('falls back to raw text when the analysis only contains embedded json blocks', () => {
    const jsonOnlyInsight = `## 📋 EVENT_ASSESSMENTS\n\`\`\`json\n[]\n\`\`\`\n## 🧬 BRAIN_UPDATE\n\`\`\`json\n{}\n\`\`\`\n`

    expect(stripDailyAnalysisEmbeddedBlocks(jsonOnlyInsight)).toContain('## 📋 EVENT_ASSESSMENTS')
    expect(stripDailyAnalysisEmbeddedBlocks(jsonOnlyInsight)).toContain('## 🧬 BRAIN_UPDATE')
  })

  it('extracts and strips embedded blocks even when headings, emoji, and code fences vary', () => {
    const mixedInsight = `## 今日總結\n先看評論\n\n🛠 EVENT_ASSESSMENTS\n[{"eventId":"evt-1","todayImpact":"positive"}]\n\n### 🧬 BRAIN_UPDATE\n{"rules":[{"text":"法說前兩週布局"}]}\n`

    expect(extractDailyEventAssessments(mixedInsight)).toEqual([
      { eventId: 'evt-1', todayImpact: 'positive' },
    ])
    expect(extractDailyBrainUpdate(mixedInsight)).toEqual({
      rules: [{ text: '法說前兩週布局' }],
    })
    expect(stripDailyAnalysisEmbeddedBlocks(mixedInsight)).toBe('## 今日總結\n先看評論')
  })

  it('extracts a tomorrow action card from the ritual section', () => {
    const insight = `## 今日總結
今晚先守紀律。

## 🎯 明日觀察與操作建議
明日立即執行
1. 2330 若站回 5 日線，先補回 1/3；如果我錯了：量縮跌破今日低點。
2. 2317 開高不追，等拉回再看。
觀察清單
- 3443 等法說後再決定是否加碼。
- 2454 只觀察法人續買。`

    expect(extractTomorrowActionCard(insight)).toEqual({
      title: '明日動作卡',
      summary: '',
      immediateActions: [
        '2330 若站回 5 日線，先補回 1/3；如果我錯了：量縮跌破今日低點。',
        '2317 開高不追，等拉回再看。',
      ],
      watchlist: ['3443 等法說後再決定是否加碼。', '2454 只觀察法人續買。'],
      notes: [],
      sourceSection: `明日立即執行
1. 2330 若站回 5 日線，先補回 1/3；如果我錯了：量縮跌破今日低點。
2. 2317 開高不追，等拉回再看。
觀察清單
- 3443 等法說後再決定是否加碼。
- 2454 只觀察法人續買。`,
    })
  })

  // Sprint 4 §3 R1 (Codex review) — the new forced 明日觀察清單 format
  // uses「觀察清單：」 as the bucket marker. The extractor must route
  // numbered「觀察 ...」 lines following that marker to watchlist, not
  // immediateActions.
  it('routes the Sprint 4 §3 forced observation template into watchlist', () => {
    const insight = `## 🎯 明日觀察與操作建議
明日立即執行：
1. 2330 站回 1000 補 1 張；如果我錯了：跌破今日低點。
觀察清單：
1. 觀察 2330 是否守住 1000 → 若是，加碼 1 張；如果我錯了：跌破今日低點。
2. 觀察 大盤 是否越過 20000 → 若是，維持成數；如果我錯了：量能持續萎縮。
3. 觀察 匯率 是否破 32 → 若是，減碼科技；如果我錯了：央行進場干預。
`
    const card = extractTomorrowActionCard(insight)
    expect(card).not.toBeNull()
    expect(card.immediateActions).toHaveLength(1)
    expect(card.watchlist).toHaveLength(3)
    expect(card.watchlist[0]).toContain('觀察 2330')
    expect(card.watchlist[2]).toContain('觀察 匯率')
  })
})

describe('normalizeFundamentalMetricTrace · fallback metadata preservation', () => {
  it('preserves value when present', async () => {
    const { normalizeFundamentalMetricTrace } = await dailyAnalysisRuntimeInternals

    const result = normalizeFundamentalMetricTrace({
      source: 'mops',
      period: '2026-04',
      freshness: 'fresh',
      value: 272_523_000,
    })

    expect(result.value).toBe(272_523_000)
    expect(result.source).toBe('mops')
    expect(result.period).toBe('2026-04')
    expect(result.provenance.value).toBe(272_523_000)
    expect(result.provenance.source).toBe('mops')
    expect(result.provenance.period).toBe('2026-04')
  })

  it('preserves originalRequestedMonth when fallback fired', async () => {
    const { normalizeFundamentalMetricTrace } = await dailyAnalysisRuntimeInternals

    const result = normalizeFundamentalMetricTrace({
      source: 'mops',
      period: '2026-04',
      originalRequestedMonth: '2026-05',
      effectiveMonth: '2026-04',
      monthsBack: 1,
    })

    expect(result.originalRequestedMonth).toBe('2026-05')
    expect(result.effectiveMonth).toBe('2026-04')
    expect(result.monthsBack).toBe(1)
    expect(result.provenance.originalRequestedMonth).toBe('2026-05')
    expect(result.provenance.effectiveMonth).toBe('2026-04')
    expect(result.provenance.monthsBack).toBe(1)
  })

  it('preserves wrapper-level revenue YoY/MoM metadata', async () => {
    const { normalizeFundamentalMetricTrace } = await dailyAnalysisRuntimeInternals

    const result = normalizeFundamentalMetricTrace({
      source: 'mops',
      period: '2026-04',
      value: 272_523_000,
      revenueYoY: 25.3,
      revenueMoM: 79.7,
    })

    expect(result.value).toBe(272_523_000)
    expect(result.revenueYoY).toBe(25.3)
    expect(result.revenueMoM).toBe(79.7)
  })

  it('preserves nested value provenance for ROE suppression diagnostics', async () => {
    const { normalizeFundamentalMetricTrace } = await dailyAnalysisRuntimeInternals

    const result = normalizeFundamentalMetricTrace({
      source: 'finmind',
      period: '2026Q1',
      provenance: {
        roe: {
          suppressedReason: 'period_mismatch',
          finQuarter: '2025Q4',
          bsQuarter: '2026Q1',
        },
      },
      value: {
        eps: 2.5,
        roe: null,
      },
    })

    expect(result.value.provenance.roe).toMatchObject({
      suppressedReason: 'period_mismatch',
      finQuarter: '2025Q4',
      bsQuarter: '2026Q1',
    })
    expect(result.provenance.value.provenance.roe.suppressedReason).toBe('period_mismatch')
  })

  it('drops unknown fields not in whitelist', async () => {
    const { normalizeFundamentalMetricTrace } = await dailyAnalysisRuntimeInternals

    const result = normalizeFundamentalMetricTrace({
      source: 'mops',
      period: '2026-04',
      randomGarbage: 'should-not-appear',
    })

    expect(result.randomGarbage).toBeUndefined()
    expect(result.provenance.randomGarbage).toBeUndefined()
  })

  it('handles null / undefined / empty inputs gracefully', async () => {
    const { normalizeFundamentalMetricTrace } = await dailyAnalysisRuntimeInternals

    expect(normalizeFundamentalMetricTrace(null)).toBeNull()
    expect(normalizeFundamentalMetricTrace(undefined)).toBeNull()
    expect(normalizeFundamentalMetricTrace({})).toBeNull()
  })
})

describe('normalizeCanonicalRevenueSignal · fallback metadata preservation', () => {
  it('preserves fallback metadata when present', async () => {
    const { normalizeCanonicalRevenueSignal } = await dailyAnalysisRuntimeInternals

    const result = normalizeCanonicalRevenueSignal({
      code: '8227',
      value: 272_523_000,
      period: '2026-04',
      revenueYoY: 25.3,
      revenueMoM: 79.7,
      originalRequestedMonth: '2026-05',
      effectiveMonth: '2026-04',
      monthsBack: 1,
    })

    expect(result.value).toBe(272_523_000)
    expect(result.revenue).toBe(272_523_000)
    expect(result.period).toBe('2026-04')
    expect(result.originalRequestedMonth).toBe('2026-05')
    expect(result.effectiveMonth).toBe('2026-04')
    expect(result.monthsBack).toBe(1)
    expect(result.revenueYoY).toBe(25.3)
    expect(result.revenueMoM).toBe(79.7)
  })

  it('handles monthsBack=0 without fallback month values', async () => {
    const { normalizeCanonicalRevenueSignal } = await dailyAnalysisRuntimeInternals

    const result = normalizeCanonicalRevenueSignal({
      code: '2330',
      value: 410_000_000,
      period: '2026-04',
      revenueYoY: 12.5,
      monthsBack: 0,
    })

    expect(result.value).toBe(410_000_000)
    expect(result.period).toBe('2026-04')
    expect(result.revenueYoY).toBe(12.5)
    expect(result.monthsBack).toBe(0)
    expect(result.originalRequestedMonth).toBe('')
    expect(result.effectiveMonth).toBe('2026-04')
  })

  it('drops unknown fields and nullish empty revenue signals', async () => {
    const { normalizeCanonicalRevenueSignal } = await dailyAnalysisRuntimeInternals

    const result = normalizeCanonicalRevenueSignal({
      value: 410_000_000,
      period: '2026-04',
      randomGarbage: 'should-not-appear',
    })

    expect(result.randomGarbage).toBeUndefined()
    expect(normalizeCanonicalRevenueSignal(null)).toBeNull()
    expect(normalizeCanonicalRevenueSignal(undefined)).toBeNull()
    expect(normalizeCanonicalRevenueSignal({})).toBeNull()
  })
})

describe('formatCanonicalRevenueSignal · fallback rendering', () => {
  it('renders publish-window distinction when monthsBack > 0', async () => {
    const { formatCanonicalRevenueSignal } = await dailyAnalysisRuntimeInternals

    const text = formatCanonicalRevenueSignal({
      code: '8227',
      revenueYoY: 25.3,
      revenue: {
        value: 272_523_000,
        period: '2026-04',
        originalRequestedMonth: '2026-05',
        effectiveMonth: '2026-04',
        monthsBack: 1,
        revenueYoY: 25.3,
        revenueMoM: 79.7,
      },
    })

    expect(text).toBe(
      '月營收 2026-05 publish window 6/1-10 · 以 2026-04 (revenue=272523000, YoY=25.3%, MoM=79.7%) 為最新'
    )
  })

  it('renders direct format when monthsBack=0', async () => {
    const { formatCanonicalRevenueSignal } = await dailyAnalysisRuntimeInternals

    const text = formatCanonicalRevenueSignal({
      code: '2330',
      revenueYoY: 12.5,
      revenue: {
        value: 410_000_000,
        period: '2026-04',
        monthsBack: 0,
        revenueYoY: 12.5,
      },
    })

    expect(text).toBe('月營收 2026-04 410,000,000 (YoY +12.5%) revYoY +12.50%')
  })

  it('handles missing value gracefully', async () => {
    const { formatCanonicalRevenueSignal } = await dailyAnalysisRuntimeInternals

    const text = formatCanonicalRevenueSignal({
      code: '8227',
      revenue: { value: null, period: null },
    })

    expect(text).toBe('月營收: 等待 canonical revenue 更新')
  })
})

// Sprint 4 §1 R1 (Codex review) — extractDailyStockSignals now counts
// `convictionTier === 'high'` rows and surfaces a gate status when
// the count exceeds 3.
describe('lib/dailyAnalysisRuntime extractDailyStockSignals conviction gate', () => {
  function buildSignalsBlock(tiers) {
    const rows = tiers.map((tier, index) => ({
      code: `100${index}`,
      name: `S${index}`,
      signal: '順風 · 加碼有理',
      convictionTier: tier,
      coverageStatus: 'ok',
      verdict: '示範 verdict',
      evidenceBullets: ['a'],
      tags: ['t'],
      missingData: [],
    }))
    return `## 📈 STOCK_SIGNALS\n\`\`\`json\n${JSON.stringify({
      schemaVersion: 1,
      STOCK_SIGNALS: rows,
    })}\n\`\`\`\n`
  }

  it('reports convictionGateStatus="ok" when 3 or fewer high-conviction rows', () => {
    const insight = buildSignalsBlock(['high', 'high', 'medium', 'low'])
    const result = extractDailyStockSignals(insight, {
      targetCodes: ['1000', '1001', '1002', '1003'],
    })
    expect(result.meta.convictionHighCount).toBe(2)
    expect(result.meta.convictionGateStatus).toBe('ok')
    expect(result.meta.convictionGateLimit).toBe(3)
  })

  it('flags "too-many-high-conviction" when high count exceeds 3', () => {
    const insight = buildSignalsBlock(['high', 'high', 'high', 'high', 'medium'])
    const result = extractDailyStockSignals(insight, {
      targetCodes: ['1000', '1001', '1002', '1003', '1004'],
    })
    expect(result.meta.convictionHighCount).toBe(4)
    expect(result.meta.convictionGateStatus).toBe('too-many-high-conviction')
  })

  it('counts the final deduped row when duplicate codes carry conflicting tiers', () => {
    const rows = [
      {
        code: '2330',
        name: '台積電',
        signal: '順風 · 加碼有理',
        convictionTier: 'high',
        coverageStatus: 'ok',
        verdict: '先保留第一筆有效訊號。',
        evidenceBullets: [],
        tags: [],
        missingData: [],
      },
      {
        code: '2330',
        name: '台積電',
        signal: '逆風 · 留意停損',
        convictionTier: 'medium',
        coverageStatus: 'ok',
        verdict: '重複代碼應被視為無效重複列。',
        evidenceBullets: [],
        tags: [],
        missingData: [],
      },
    ]
    const insight = `## 📈 STOCK_SIGNALS\n\`\`\`json\n${JSON.stringify({
      schemaVersion: 1,
      STOCK_SIGNALS: rows,
    })}\n\`\`\`\n`

    const result = extractDailyStockSignals(insight, {
      targetCodes: ['2330'],
    })

    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toMatchObject({ code: '2330', convictionTier: 'high' })
    expect(result.meta).toMatchObject({
      parsedCount: 2,
      validCount: 1,
      invalidCount: 1,
      convictionHighCount: 1,
      convictionGateStatus: 'ok',
    })
  })

  it('matches helper gate fields for the same parsed rows', () => {
    const rows = [
      {
        code: '1000',
        name: 'S0',
        signal: '順風 · 加碼有理',
        convictionTier: 'High ',
        coverageStatus: 'ok',
        verdict: '示範 verdict',
        evidenceBullets: [],
        tags: [],
        missingData: [],
      },
      {
        code: '1001',
        name: 'S1',
        signal: '穩 · 按計畫檢查',
        convictionTier: 'medium',
        coverageStatus: 'ok',
        verdict: '示範 verdict',
        evidenceBullets: [],
        tags: [],
        missingData: [],
      },
      {
        code: '1002',
        name: 'S2',
        signal: '逆風 · 留意停損',
        convictionTier: 'low',
        coverageStatus: 'ok',
        verdict: '示範 verdict',
        evidenceBullets: [],
        tags: [],
        missingData: [],
      },
    ]
    const insight = `## 📈 STOCK_SIGNALS\n\`\`\`json\n${JSON.stringify({
      schemaVersion: 1,
      STOCK_SIGNALS: rows,
    })}\n\`\`\`\n`

    const result = extractDailyStockSignals(insight, {
      targetCodes: ['1000', '1001', '1002'],
    })
    const gateFields = {
      convictionHighCount: result.meta.convictionHighCount,
      convictionGateLimit: result.meta.convictionGateLimit,
      convictionGateStatus: result.meta.convictionGateStatus,
    }

    expect(gateFields).toEqual(buildStockSignalConvictionGateFields(result.rows))
  })
})

// 2026-06-05 R1 — regression: convictionTier was silently dropped between
// mergeStockSignalsIntoChanges (didn't copy field) and the saved breakdown
// row. Verify the field now flows end-to-end across all valid tiers and
// stays empty when the AI omits it.
describe('lib/dailyAnalysisRuntime convictionTier propagation', () => {
  it('mergeStockSignalsIntoChanges copies convictionTier from parsed rows', () => {
    const changes = [
      { code: '2330', name: '台積電', changePct: 1.2 },
      { code: '2454', name: '聯發科', changePct: -1.1 },
      { code: '2308', name: '台達電', changePct: 0.3 },
    ]
    const rows = [
      {
        code: '2330',
        name: '台積電',
        signal: '順風 · 加碼有理',
        coverageStatus: 'ok',
        verdict: '法人續買。',
        convictionTier: 'high',
        evidenceBullets: ['a'],
        tags: ['t'],
        missingData: [],
      },
      {
        code: '2454',
        name: '聯發科',
        signal: '逆風 · 留意停損',
        coverageStatus: 'ok',
        verdict: '量縮跌深。',
        convictionTier: 'medium',
        evidenceBullets: [],
        tags: [],
        missingData: [],
      },
      {
        code: '2308',
        name: '台達電',
        signal: '穩 · 按計畫檢查',
        coverageStatus: 'partial',
        verdict: '量平淡。',
        convictionTier: 'low',
        evidenceBullets: [],
        tags: [],
        missingData: [],
      },
    ]
    const enriched = mergeStockSignalsIntoChanges(changes, rows)
    expect(enriched[0].convictionTier).toBe('high')
    expect(enriched[1].convictionTier).toBe('medium')
    expect(enriched[2].convictionTier).toBe('low')
  })

  it('mergeStockSignalsIntoChanges leaves convictionTier empty when AI omits it', () => {
    const enriched = mergeStockSignalsIntoChanges(
      [{ code: '2330', name: '台積電', changePct: 1.2 }],
      [
        {
          code: '2330',
          name: '台積電',
          signal: '順風 · 加碼有理',
          coverageStatus: 'ok',
          verdict: '法人續買。',
          evidenceBullets: [],
          tags: [],
          missingData: [],
        },
      ]
    )
    expect(enriched[0].convictionTier).toBe('')
  })

  it('buildStockBreakdownRowsFromChanges preserves convictionTier end-to-end', () => {
    const changes = [
      { code: '2330', name: '台積電', changePct: 1.2 },
      { code: '2454', name: '聯發科', changePct: -1.1 },
    ]
    const enriched = mergeStockSignalsIntoChanges(changes, [
      {
        code: '2330',
        name: '台積電',
        signal: '順風 · 加碼有理',
        coverageStatus: 'ok',
        verdict: '法人續買。',
        convictionTier: 'medium',
        evidenceBullets: [],
        tags: [],
        missingData: [],
      },
      {
        code: '2454',
        name: '聯發科',
        signal: '逆風 · 留意停損',
        coverageStatus: 'ok',
        verdict: '量縮跌深。',
        convictionTier: 'high',
        evidenceBullets: [],
        tags: [],
        missingData: [],
      },
    ])
    const rows = buildStockBreakdownRowsFromChanges(enriched, {
      source: 'ai-stock-signals',
      validCount: 2,
      missingCount: 0,
    })
    expect(rows[0].convictionTier).toBe('medium')
    expect(rows[1].convictionTier).toBe('high')
  })

  it('does not keep latest revenue missingData when canonical fallback revenue has a real value', () => {
    const rows = buildStockBreakdownRowsFromChanges(
      [
        {
          code: '8227',
          name: '巨有科技',
          signal: '穩 · 按計畫檢查',
          verdict: '月營收最新為 2026-04，revenue=272523000，按計畫檢查。',
          missingData: ['最新月營收', '營收YoY', '當月營收'],
        },
      ],
      { source: 'ai-stock-signals', validCount: 1, missingCount: 0 },
      {
        revenueByCode: new Map([
          [
            '8227',
            {
              value: 272_523_000,
              period: '2026-04',
              originalRequestedMonth: '2026-05',
              effectiveMonth: '2026-04',
              monthsBack: 1,
              revenueYoY: 25.3,
            },
          ],
        ]),
      }
    )

    expect(rows[0].missingData).toEqual(['當月營收'])
    expect(rows[0].verdict).toContain('272523000')
  })
})

describe('today-P&L completeness in AI prompts (ROOT-A PR-A1)', () => {
  it('surfaces the missing-quote count in the daily-analysis prompt, and omits it when complete', () => {
    const withMissing = buildDailyAnalysisRequest({
      today: '2026/03/28',
      totalTodayPnl: 1234,
      missingTodayPnlCount: 2,
    })
    // The AI must be told the aggregate is partial, not let a diluted total read as complete.
    expect(withMissing.userPrompt).toContain('2 檔今日無報價，未計入')

    const complete = buildDailyAnalysisRequest({
      today: '2026/03/28',
      totalTodayPnl: 1234,
      missingTodayPnlCount: 0,
    })
    expect(complete.userPrompt).not.toContain('未計入')
  })

  it('surfaces the missing-quote count in the fallback brain-update prompt, and omits it when complete', () => {
    const withMissing = buildFallbackBrainUpdateRequest({
      totalTodayPnl: 1234,
      missingTodayPnlCount: 3,
    })
    expect(withMissing.userPrompt).toContain('3 檔今日無報價，未計入')

    const complete = buildFallbackBrainUpdateRequest({
      totalTodayPnl: 1234,
      missingTodayPnlCount: 0,
    })
    expect(complete.userPrompt).not.toContain('未計入')
  })
})

describe('buildDailyReport · today-P&L completeness metadata (B6a)', () => {
  it('persists partial-coverage counts while keeping totalTodayPnl scalar', () => {
    const report = buildDailyReport({
      totalTodayPnl: 2000,
      missingTodayPnlCount: 5,
      pricedTodayPnlCount: 25,
    })

    expect(report).toMatchObject({
      totalTodayPnl: 2000,
      missingTodayPnlCount: 5,
      pricedTodayPnlCount: 25,
    })
    expect(typeof report.totalTodayPnl).toBe('number')
  })

  it('stores malformed totalTodayPnl as null instead of an aggregate object (Gap 2)', () => {
    const report = buildDailyReport({
      totalTodayPnl: { value: 2000, missingCount: 5 },
      missingTodayPnlCount: 5,
      pricedTodayPnlCount: 25,
    })

    expect(report.totalTodayPnl).toBeNull()
  })
})

describe('buildDailyReport · report time is Asia/Taipei (display-time sweep R7)', () => {
  it('stamps report.time in Asia/Taipei, not browser-local', () => {
    // buildDailyReport runs IN THE BROWSER (manual 收盤分析 CTA). report.time is displayed verbatim
    // (DailyReportSummary 「X 收盤分析」, status stamps 「X 產出」). 2026-04-26T20:00:00Z = Taipei 04:00;
    // under a non-Taipei browser the time must still read Taipei. Teeth under TZ=UTC.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-26T20:00:00.000Z'))
    const report = buildDailyReport({ today: '2026/04/27' })
    expect(report.time).toContain('04:00')
    vi.useRealTimers()
  })

  it('SWEEP-42: stamps report.time in 24-hour form (13:30), not 12-hour 下午01:30', () => {
    // The 04:00 test above is identical in 12h/24h so it never caught the missing hour12:false. A PM time
    // exposes it: report.time is displayed verbatim and must be 24-hour like the app's canonical stamps.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-04T05:30:00.000Z')) // 13:30 Taipei
    const report = buildDailyReport({ today: '2026/07/04' })
    expect(report.time).toContain('13:30')
    expect(report.time).not.toMatch(/上午|下午/)
    vi.useRealTimers()
  })
})

describe('buildTaiwanMarketSignals · target freshness consistent + viewer-independent (Codex R2)', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('signal.targetFreshnessDays === targetConsensus.freshnessDays under a non-Taipei viewer', () => {
    // Both freshness paths must read the Taipei market day from the date-only STRING `today`, not a
    // viewer-local Date. East of Taipei (Asia/Tokyo) they used to disagree (91 vs 90) because
    // buildFinancialEvidenceForStock forwarded the todayDate Date into computeTargetConsensus.
    vi.stubEnv('TZ', 'Asia/Tokyo')
    const signal = buildTaiwanMarketSignals({
      today: '2026/05/17',
      holdings: [{ code: '2330', name: '台積電', price: 100 }],
      dossiers: [
        { code: '2330', targets: [{ firm: 'A', target: 200, date: '2026/02/15' }], finmind: {} },
      ],
      newsEvents: [],
    })[0]
    expect(signal.targetFreshnessDays).toBe(91) // 2026/02/15 → 2026/05/17 = 91 Taipei calendar days
    expect(signal.targetReadState.freshnessDays).toBe(91)
  })
})

describe('normalizeDividendYield · already on 0-100 percent scale (SWEEP-18 #4)', () => {
  it('passes a sub-1% yield through unchanged (does NOT re-inflate 0.8% → 80%)', () => {
    // The input reaches here on the 0-100 percent scale (0.8 means 0.8%). The old `<=1 ? *100` heuristic
    // wrongly turned 0.8 into 80 in the AI prompt/evidence.
    expect(normalizeDividendYield(0.8)).toBe(0.8)
    expect(normalizeDividendYield(0.42)).toBe(0.42)
    expect(normalizeDividendYield(1)).toBe(1) // exactly 1% — old code coerced to 100
  })

  it('passes a ≥1% yield through unchanged', () => {
    expect(normalizeDividendYield(2.5)).toBe(2.5)
    expect(normalizeDividendYield(6)).toBe(6)
  })

  it('returns null for a non-finite / missing value', () => {
    expect(normalizeDividendYield(null)).toBeNull()
    expect(normalizeDividendYield(undefined)).toBeNull()
    expect(normalizeDividendYield(Number.NaN)).toBeNull()
    expect(normalizeDividendYield('')).toBeNull()
  })
})

describe('PD-92 · buildTaiwanMarketSignals non-zero day-5 window contract', () => {
  const ROWS_5 = [
    { date: '2026-11-12', foreign: 1_000_000, investment: 200_000, dealer: -50_000 },
    { date: '2026-11-11', foreign: -300_000, investment: 100_000, dealer: 20_000 },
    { date: '2026-11-10', foreign: 500_000, investment: 0, dealer: 0 },
    { date: '2026-11-09', foreign: 200_000, investment: 50_000, dealer: 10_000 },
    { date: '2026-11-06', foreign: -100_000, investment: 150_000, dealer: -30_000 },
  ]

  it('includes non-zero day 5 and nulls all actors when an interior trading day is missing', () => {
    const completeSignals = buildTaiwanMarketSignals({
      today: '2026-11-12',
      holdings: [{ code: '2330', name: '台積電', price: 950 }],
      dossiers: [{ code: '2330', name: '台積電', finmind: { institutional: ROWS_5 }, targets: [] }],
      newsEvents: [],
    })
    expect(completeSignals[0].institutionalFlow5d).toEqual({
      foreign: 1300,
      investmentTrust: 500,
      dealer: -50,
    })
    expect(formatTaiwanMarketSignals(completeSignals, { now: '2026-11-12' })).toContain(
      '三大法人5日(張): 外資 1300 / 投信 500 / 自營商 -50（截至 11/12）'
    )

    const missing1106Signals = buildTaiwanMarketSignals({
      today: '2026-11-12',
      holdings: [{ code: '2330', name: '台積電', price: 950 }],
      dossiers: [
        {
          code: '2330',
          name: '台積電',
          finmind: {
            institutional: [
              ...ROWS_5.slice(0, 4),
              { date: '2026-11-05', foreign: 900_000, investment: 100_000, dealer: 50_000 },
            ],
          },
          targets: [],
        },
      ],
      newsEvents: [],
    })
    expect(missing1106Signals[0].institutionalFlow5d).toEqual({
      foreign: null,
      investmentTrust: null,
      dealer: null,
    })
    expect(formatTaiwanMarketSignals(missing1106Signals, { now: '2026-11-12' })).toContain(
      '三大法人5日(張): 外資 NA / 投信 NA / 自營商 NA'
    )
  })

  it('keeps unrounded sub-lot values on institutionalFlow5d and rounds only when formatting prompt text', () => {
    const subLotRows = [
      { date: '2026-11-12', foreign: 600, investment: -200, dealer: -1_234_500 },
      { date: '2026-11-11', foreign: 0, investment: 0, dealer: 0 },
      { date: '2026-11-10', foreign: 0, investment: 0, dealer: 0 },
      { date: '2026-11-09', foreign: 0, investment: 0, dealer: 0 },
      { date: '2026-11-06', foreign: 0, investment: 0, dealer: 0 },
    ]
    const signals = buildTaiwanMarketSignals({
      today: '2026-11-12',
      holdings: [{ code: '2330', name: '台積電', price: 950 }],
      dossiers: [
        { code: '2330', name: '台積電', finmind: { institutional: subLotRows }, targets: [] },
      ],
      newsEvents: [],
    })
    expect(signals[0].institutionalFlow5d).toEqual({
      foreign: 0.6,
      investmentTrust: -0.2,
      dealer: -1234.5,
    })
    expect(formatTaiwanMarketSignals(signals, { now: '2026-11-12' })).toContain(
      '三大法人5日(張): 外資 1 / 投信 0 / 自營商 -1235（截至 11/12）'
    )
  })
})
