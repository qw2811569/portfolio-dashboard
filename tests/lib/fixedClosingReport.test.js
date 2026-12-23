import { describe, expect, it } from 'vitest'
import {
  FIXED_DAILY_REPORT_FORMAT,
  FIXED_NO_AI_COPY,
  buildFixedClosingContentFingerprint,
  buildFixedClosingReport,
  compareFixedClosingReports,
  evaluateFixedClosingCoverage,
  getFixedDailyReportDataDate,
  isFixedFormatDailyReport,
} from '../../src/lib/fixedClosingReport.js'
import {
  DAILY_REPORT_USABLE_TIER,
  getReportUsableTier,
  hasGenuineAiStockSignals,
  isDiagnosticDailyReport,
  isExportableDailyReport,
} from '../../src/lib/dailyReportContract.js'
import {
  normalizeDailyReportEntry,
  upgradeDailyReportStockSignals,
} from '../../src/lib/reportUtils.js'
import { buildDailyStageMeta } from '../../src/lib/dailyReportHelpers.js'
import { buildInlineConfirmationStatus } from '../../src/lib/dailyConfirmationStatus.js'
import { resolveDailyAccuracyGate } from '../../src/lib/accuracyGateUi.js'
import { computeWeeklyHitRateDetails, scoreEntry } from '../../src/lib/dashboardWeeklyHitRate.js'
import {
  composeDailyHitRateHistory,
  composeDailyReportRitual,
} from '../../src/lib/dailyReportComposer.js'
import { buildDashboardHeroHeadline } from '../../src/lib/dashboardHeadlineEngine.js'
import { buildResearchHistoryPromptSummary } from '../../src/lib/researchPromptSummary.js'
import { buildWeeklyReportTemplate } from '../../src/lib/promptTemplateCatalog.js'

const BASE_HOLDINGS = [
  { code: '2330', name: '台積電', qty: 1000, cost: 900, type: 'stock' },
  { code: '2317', name: '鴻海', qty: 2000, cost: 180, type: 'stock' },
  { code: '2454', name: '聯發科', qty: 1000, cost: 1200, type: 'stock' },
]

const BASE_CLOSE_PRICES = {
  2330: { close: 1000, previousClose: 990, change: 10, asOf: '2026-12-23' },
  2317: { close: 185, previousClose: 180, change: 5, asOf: '2026-12-23' },
  2454: { close: 1180, previousClose: 1200, change: -20, asOf: '2026-12-23' },
}

const BASE_CHIPS = {
  2330: { verdict: '外資買超', reason: '連 3 買' },
  2317: { verdict: '投信買超', reason: '連 2 買' },
  2454: { verdict: '中性', reason: '量縮' },
}

function makeFixedReport(overrides = {}) {
  return buildFixedClosingReport({
    dataDate: '2026-12-23',
    holdings: BASE_HOLDINGS,
    closePrices: BASE_CLOSE_PRICES,
    chips: BASE_CHIPS,
    chipsDate: '2026-12-23',
    previousChips: {
      2330: { verdict: '中性', reason: '觀望' },
      2317: { verdict: '投信買超', reason: '續抱' },
      2454: { verdict: '中性', reason: '量縮' },
    },
    previousChipsDate: '2026-12-22',
    valuations: {},
    newsItems: [],
    events: [],
    eventsStatus: 'empty',
    generatedAt: '2026-12-23T22:35:00+08:00',
    ...overrides,
  })
}

describe('fixedClosingReport contract', () => {
  it('builds a fixed-format closing report with zero fake AI or prediction fields', () => {
    const report = makeFixedReport()

    expect(isFixedFormatDailyReport(report)).toBe(true)
    expect(report.reportFormat).toBe(FIXED_DAILY_REPORT_FORMAT)
    expect(getFixedDailyReportDataDate(report)).toBe('2026-12-23')
    expect(report.date).toBe('2026/12/23')
    expect(report.analysisStage).toBe('t1-confirmed')
    expect(report.analysisStatus).toBe('succeeded')
    expect(report.aiInsight).toBe('')
    expect(report.aiError).toBeNull()
    expect(report.eventAssessments).toEqual([])
    expect(report.blindPredictions).toEqual([])
    expect(report.predictionScores).toBeNull()
    expect(report.hitRate).toBeNull()
    expect(report.confidence).toBeNull()
    expect(report.tomorrowActionCard).toBeNull()
    expect(report.stockBreakdownRows).toEqual([])
    expect(report.stockSignalMeta).toBeNull()
    expect(report.accuracyDebriefAudit).toBeNull()
    // (10 * 1000) + (5 * 2000) + (-20 * 1000) = 0
    expect(report.totalTodayPnl).toBe(0)
    expect(report.pricedTodayPnlCount).toBe(3)
    expect(report.missingTodayPnlCount).toBe(0)
    expect(report.changes).toHaveLength(3)
    for (const change of report.changes) {
      expect(change).not.toHaveProperty('signal')
      expect(change).not.toHaveProperty('verdict')
      expect(change).not.toHaveProperty('action')
    }
  })

  it('produces identical content fingerprints regardless of run timestamp', () => {
    const first = makeFixedReport({
      id: 100,
      time: '22:35',
      generatedAt: '2026-12-23T22:35:00+08:00',
    })
    const second = makeFixedReport({
      id: 200,
      time: '22:55',
      generatedAt: '2026-12-23T22:55:00+08:00',
    })

    expect(buildFixedClosingContentFingerprint(first)).toBe(
      buildFixedClosingContentFingerprint(second)
    )
    expect(compareFixedClosingReports(first, second)).toBe('same')
  })

  it('protects better reports from regression and allows upgrades', () => {
    const preliminaryNoChips = makeFixedReport({
      chips: null,
      chipsDate: null,
      previousChips: null,
      previousChipsDate: null,
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
    })
    const confirmedWithChips = makeFixedReport({
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
    })

    expect(compareFixedClosingReports(preliminaryNoChips, confirmedWithChips)).toBe('upgraded')
    expect(compareFixedClosingReports(confirmedWithChips, preliminaryNoChips)).toBe('regressed')

    const legacyAiReport = {
      date: '2026/12/23',
      aiInsight: '完整的舊版 AI 分析內容',
      analysisStatus: 'succeeded',
      aiError: null,
    }
    expect(compareFixedClosingReports(legacyAiReport, confirmedWithChips)).toBe('regressed')
  })

  it('preserves fixed report shape in reportUtils without legacy-upgrade placeholders', () => {
    const report = makeFixedReport()
    const normalized = normalizeDailyReportEntry(report)
    const upgraded = upgradeDailyReportStockSignals(report)

    expect(normalized.reportFormat).toBe('fixed')
    expect(normalized.analysisStatus).toBe('succeeded')
    expect(normalized.stockBreakdownRows).toEqual([])
    expect(normalized.stockSignalMeta).toBeNull()
    expect(normalized.predictionScores).toBeNull()
    expect(normalized.hitRate).toBeNull()
    expect(normalized.confidence).toBeNull()
    expect(normalized.tomorrowActionCard).toBeNull()
    expect(normalized.accuracyDebriefAudit).toBeNull()
    expect(upgraded.stockSignalMeta).toBeNull()
  })

  it('maps fixed reports to accurate tiers and never claims genuine AI signals', () => {
    const succeeded = makeFixedReport({ analysisStatus: 'succeeded' })
    const partial = makeFixedReport({ analysisStatus: 'partial', analysisStage: 't0-preliminary' })
    const failed = { ...makeFixedReport(), analysisStatus: 'failed' }

    expect(getReportUsableTier(succeeded)).toBe(DAILY_REPORT_USABLE_TIER.FULL)
    expect(getReportUsableTier(partial)).toBe(DAILY_REPORT_USABLE_TIER.SUMMARY)
    expect(getReportUsableTier(failed)).toBe(DAILY_REPORT_USABLE_TIER.UNUSABLE)
    expect(isDiagnosticDailyReport(succeeded)).toBe(false)
    expect(isDiagnosticDailyReport(failed)).toBe(true)
    expect(hasGenuineAiStockSignals(succeeded)).toBe(false)
    expect(isExportableDailyReport(succeeded)).toBe(true)
    expect(isExportableDailyReport(partial)).toBe(true)
    expect(isExportableDailyReport(failed)).toBe(false)
  })

  it('disables accuracy gate and reports fixed stage copy honestly', () => {
    const prelim = makeFixedReport({
      analysisStage: 't0-preliminary',
      chips: null,
      chipsDate: null,
    })
    const confirmed = makeFixedReport({ analysisStage: 't1-confirmed' })

    expect(resolveDailyAccuracyGate({ report: prelim, staleStatus: 'stale' })).toBeNull()
    expect(
      resolveDailyAccuracyGate({ report: confirmed, viewMode: 'insider-compressed' })
    ).toBeNull()
    expect(buildDailyStageMeta(prelim).summary).toBe('2026/12/23 收盤版')
    expect(buildDailyStageMeta(confirmed).summary).toContain('2026/12/23 盤後籌碼')
    expect(buildInlineConfirmationStatus(prelim)).toBe('收盤版')
    expect(buildInlineConfirmationStatus(confirmed)).toBe('確認版')

    const partialChips = makeFixedReport({
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      chips: { 2330: { verdict: '外資買超', reason: '連 3 買' } },
      chipsDate: '2026-12-23',
    })
    expect(buildDailyStageMeta(partialChips).summary).toBe('已含 2026/12/23 盤後籌碼（1/3 檔）')
  })

  it('never counts fixed reports as 0%, never pollutes hit-rate denominators, and never advances periodEnd/resolvedTradingDay', async () => {
    const fixedReport = makeFixedReport({
      // Even if stray fields appear, fixed format must be ignored by hit-rate scoring.
      hitRate: '0%',
      eventAssessments: [{ correct: false }],
    })
    const legacyAiHit = {
      id: 1,
      date: '2026/12/22',
      marketDate: '2026-12-22',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      aiInsight: '昨日分析',
      finmindConfirmation: { status: 'confirmed', coreConfirmed: true },
      changes: [{ code: '2330', changePct: 1 }],
      eventAssessments: [{ correct: true }],
    }

    expect(scoreEntry(fixedReport)).toBeNull()
    const weekly = computeWeeklyHitRateDetails([fixedReport, legacyAiHit])
    expect(weekly.scoredEntries).toBe(1)
    expect(weekly.hitRate).toBe(100)
    expect(weekly.periodEnd).toBe('2026-12-22')
    expect(weekly.resolvedTradingDay).toBe('2026-12-22')

    const historyProjection = await composeDailyHitRateHistory({
      history: [fixedReport, legacyAiHit],
      serverToday: '2026-12-23',
    })
    const fixedRow = historyProjection.rows.find((row) => row.date === '2026-12-23')
    expect(fixedRow).toBeDefined()
    expect(fixedRow.rate).toBeNull()
    expect(fixedRow.source).toBe('fixed-no-prediction')
    expect(fixedRow.status).toContain('固定格式（無預測）')
    expect(historyProjection.scoredCount).toBe(1)
    expect(historyProjection.mean).toBe(100)
    expect(historyProjection.resolvedTradingDay).toBe('2026-12-22')

    // 6 July AI reports + 5 December fixed reports must still keep July hit rate & 7/15 date
    const julyHistory = [
      {
        id: 10,
        date: '2026/07/15',
        marketDate: '2026-07-15',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        aiInsight: 'a',
        finmindConfirmation: { status: 'confirmed', coreConfirmed: true },
        changes: [{ code: '2330', changePct: 1 }],
        eventAssessments: [{ correct: true }],
      },
      {
        id: 9,
        date: '2026/07/14',
        marketDate: '2026-07-14',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        aiInsight: 'a',
        finmindConfirmation: { status: 'confirmed', coreConfirmed: true },
        changes: [{ code: '2330', changePct: 1 }],
        eventAssessments: [{ correct: false }],
      },
      {
        id: 8,
        date: '2026/07/13',
        marketDate: '2026-07-13',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        aiInsight: 'a',
        finmindConfirmation: { status: 'confirmed', coreConfirmed: true },
        changes: [{ code: '2330', changePct: 1 }],
        eventAssessments: [{ correct: true }],
      },
      {
        id: 7,
        date: '2026/07/10',
        marketDate: '2026-07-10',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        aiInsight: 'a',
        finmindConfirmation: { status: 'confirmed', coreConfirmed: true },
        changes: [{ code: '2330', changePct: 1 }],
        eventAssessments: [{ correct: true }],
      },
      {
        id: 6,
        date: '2026/07/09',
        marketDate: '2026-07-09',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        aiInsight: 'a',
        finmindConfirmation: { status: 'confirmed', coreConfirmed: true },
        changes: [{ code: '2330', changePct: 1 }],
        eventAssessments: [{ correct: false }],
      },
    ]
    const decFixed = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-28'].map(
      (d, idx) => makeFixedReport({ id: 100 + idx, dataDate: d, chipsDate: d })
    )
    const weeklyJuly = computeWeeklyHitRateDetails([...decFixed, ...julyHistory])
    expect(weeklyJuly.hitRate).toBe(60)
    expect(weeklyJuly.periodEnd).toBe('2026-07-15')
    expect(weeklyJuly.resolvedTradingDay).toBe('2026-07-15')
  })

  it('suppresses synthesized buy/sell actions in composer and skips fixed claims in headline', () => {
    const report = makeFixedReport({
      closePrices: {
        2330: { close: 1100, previousClose: 1000, change: 100, asOf: '2026-12-23' },
        2317: { close: 160, previousClose: 180, change: -20, asOf: '2026-12-23' },
        2454: { close: 1200, previousClose: 1200, change: 0, asOf: '2026-12-23' },
      },
    })
    const ritual = composeDailyReportRitual({
      dailyReport: report,
      analysisHistory: [report],
      holdings: BASE_HOLDINGS,
    })

    expect(ritual.holdingActions).toEqual([])
    expect(ritual.canShowHitRate).toBe(false)
    expect(ritual.canShowAIActions).toBe(false)
    expect(ritual.copyText).toContain('沒有用 AI')
    expect(ritual.hero.text).toContain('沒有用 AI')
    expect(ritual.pillars.every((p) => !p.body.includes('已驗證催化'))).toBe(true)

    const headline = buildDashboardHeroHeadline({
      holdings: BASE_HOLDINGS,
      dailyReport: report,
      analysisHistory: [report],
      holdingsPriceIndex: {
        status: 'ready',
        error: null,
        data: {
          status: 'ready',
          reason: null,
          basis: 'price-return',
          asOf: '2026-12-23',
          index: { observationDate: '2026-12-23', previousDate: '2026-12-22' },
          drawdown: { status: 'ready', reason: null },
          vsBenchmark: {
            status: 'ready',
            reason: null,
            latestDate: '2026-12-23',
            previousDate: '2026-12-22',
            portfolioReturnPct: 1.5,
            benchmarkReturnPct: 0.5,
          },
          coverage: { eligibleCount: 3, pricedCount: 3, heldCount: 3, excludedWarrantCount: 0 },
          disclosures: [
            'price_return_only',
            'excludes_dividends_cash_and_flows',
            'excludes_warrants',
            'previous_close_rebalance',
          ],
        },
      },
      today: '2026-12-23',
    })
    expect(headline.subcopy).toContain('今天沒有可引用的前幾日判斷')
  })

  it('renders honest fixed-format labels in research and weekly templates', () => {
    const report = makeFixedReport()
    const researchText = buildResearchHistoryPromptSummary([report])
    expect(researchText).toContain(FIXED_NO_AI_COPY)
    expect(researchText).toContain('沒有用 AI')

    const weeklyTemplate = buildWeeklyReportTemplate({
      today: '2026-12-23',
      holdings: BASE_HOLDINGS,
      analysisHistory: [report],
      newsEvents: [],
      totalCost: 2460000,
      totalVal: 2550000,
      totalPnl: 90000,
      retPct: 3.66,
      resolveHoldingPrice: () => 1000,
      getHoldingUnrealizedPnl: () => 100,
      getHoldingReturnPct: () => 10,
    })
    expect(weeklyTemplate).toContain(FIXED_NO_AI_COPY)
    expect(weeklyTemplate).not.toContain('（無 AI 分析）')
  })

  it('excludes ETFs from chips coverage while keeping ETFs in close coverage and rejects unusable chip entries', () => {
    const d = '2026-12-24'
    const okChip = { verdict: '集中', status: 'ok' }
    const withEtf = [
      { code: '2330', name: '台積電', qty: 1000, type: '股票' },
      { code: '2317', name: '鴻海', qty: 1000, type: '股票' },
      { code: '0050', name: '元大台灣50', qty: 1000, type: 'ETF' },
    ]
    const closeOf = (...codes) => Object.fromEntries(codes.map((code) => [code, { close: 100 }]))

    // 1. 2 stocks with usable chips + 1 ETF without chips -> confirmed, close 3/3, chips 2/2
    const etfCoverage = evaluateFixedClosingCoverage({
      holdings: withEtf,
      closePrices: closeOf('2330', '2317', '0050'),
      chips: { 2330: okChip, 2317: okChip },
      chipsDate: d,
      dataDate: d,
    })
    expect(etfCoverage.closeCoveredCount).toBe(3)
    expect(etfCoverage.closeExpectedCount).toBe(3)
    expect(etfCoverage.chipsCoveredCount).toBe(2)
    expect(etfCoverage.chipsExpectedCount).toBe(2)
    expect(etfCoverage.isConfirmed).toBe(true)

    const etfReport = buildFixedClosingReport({
      dataDate: d,
      holdings: withEtf,
      closePrices: closeOf('2330', '2317', '0050'),
      chips: { 2330: okChip, 2317: okChip },
      chipsDate: d,
    })
    expect(etfReport.analysisStage).toBe('t1-confirmed')
    expect(etfReport.dataCoverage.closeExpectedCount).toBe(3)
    expect(etfReport.dataCoverage.chipsExpectedCount).toBe(2)
    expect(etfReport.finmindConfirmation.chipsExpectedCount).toBe(2)

    // 2. fetch_failed and empty object chip entries are NOT usable -> not confirmed, denominator excludes ETF
    const fetchFailedCoverage = evaluateFixedClosingCoverage({
      holdings: withEtf,
      closePrices: closeOf('2330', '2317', '0050'),
      chips: { 2330: okChip, 2317: { status: 'fetch_failed', verdict: null } },
      chipsDate: d,
      dataDate: d,
    })
    expect(fetchFailedCoverage.chipsCoveredCount).toBe(1)
    expect(fetchFailedCoverage.chipsExpectedCount).toBe(2)
    expect(fetchFailedCoverage.isConfirmed).toBe(false)

    const fetchFailedReport = buildFixedClosingReport({
      dataDate: d,
      holdings: withEtf,
      closePrices: closeOf('2330', '2317', '0050'),
      chips: { 2330: okChip, 2317: { status: 'fetch_failed', verdict: null } },
      chipsDate: d,
    })
    expect(fetchFailedReport.analysisStage).toBe('t0-preliminary')
    expect(buildDailyStageMeta(fetchFailedReport).summary).toBe(
      '已含 2026/12/24 盤後籌碼（1/2 檔）'
    )

    const emptyObjCoverage = evaluateFixedClosingCoverage({
      holdings: withEtf.slice(0, 2),
      closePrices: closeOf('2330', '2317'),
      chips: { 2330: okChip, 2317: {} },
      chipsDate: d,
      dataDate: d,
    })
    expect(emptyObjCoverage.chipsCoveredCount).toBe(1)
    expect(emptyObjCoverage.chipsExpectedCount).toBe(2)
    expect(emptyObjCoverage.isConfirmed).toBe(false)

    // 3. ETF-only portfolio with close present -> confirmed, chips 0/0
    const etfOnlyCoverage = evaluateFixedClosingCoverage({
      holdings: withEtf.slice(2),
      closePrices: closeOf('0050'),
      chips: {},
      chipsDate: d,
      dataDate: d,
    })
    expect(etfOnlyCoverage.closeCoveredCount).toBe(1)
    expect(etfOnlyCoverage.closeExpectedCount).toBe(1)
    expect(etfOnlyCoverage.chipsCoveredCount).toBe(0)
    expect(etfOnlyCoverage.chipsExpectedCount).toBe(0)
    expect(etfOnlyCoverage.isConfirmed).toBe(true)

    const etfOnlyReport = buildFixedClosingReport({
      dataDate: d,
      holdings: withEtf.slice(2),
      closePrices: closeOf('0050'),
      chips: {},
      chipsDate: d,
    })
    expect(etfOnlyReport.analysisStage).toBe('t1-confirmed')

    // 4. Halted stock missing close and chips -> preliminary with exact counts
    const haltedCoverage = evaluateFixedClosingCoverage({
      holdings: withEtf.slice(0, 2),
      closePrices: closeOf('2330'),
      chips: { 2330: okChip },
      chipsDate: d,
      dataDate: d,
    })
    expect(haltedCoverage.closeCoveredCount).toBe(1)
    expect(haltedCoverage.closeExpectedCount).toBe(2)
    expect(haltedCoverage.chipsCoveredCount).toBe(1)
    expect(haltedCoverage.chipsExpectedCount).toBe(2)
    expect(haltedCoverage.isConfirmed).toBe(false)

    const haltedReport = buildFixedClosingReport({
      dataDate: d,
      holdings: withEtf.slice(0, 2),
      closePrices: closeOf('2330'),
      chips: { 2330: okChip },
      chipsDate: d,
    })
    expect(haltedReport.analysisStage).toBe('t0-preliminary')
    expect(haltedReport.dataCoverage.closeCoveredCount).toBe(1)
    expect(haltedReport.dataCoverage.closeExpectedCount).toBe(2)
    expect(haltedReport.dataCoverage.chipsCoveredCount).toBe(1)
    expect(haltedReport.dataCoverage.chipsExpectedCount).toBe(2)
  })

  it('forwards expectedDataDate and explicit null news/events dates into buildFixedMarketNote', () => {
    const walkbackReport = buildFixedClosingReport({
      dataDate: '2026-12-22',
      targetDate: '2026-12-23',
      expectedDataDate: '2026-12-23',
      closeDate: '2026-12-22',
      holdings: BASE_HOLDINGS,
      closePrices: {
        2330: { close: 990, previousClose: 980, asOf: '2026-12-22' },
      },
      chips: BASE_CHIPS,
      chipsDate: '2026-12-22',
      newsItems: [],
      newsCollectedDate: null,
      events: [],
      eventsGeneratedDate: null,
      eventsStatus: 'empty',
    })
    const missingItems = walkbackReport.fixedMarketNote.blocks
      .find((block) => block.id === 'missing')
      .items.join('\n')
    expect(missingItems).toContain('缺少 12/23 收盤價，改用 12/22 收盤。')
    expect(missingItems).toContain('新聞檔沒有收集日期，不確定是哪天的。')
    expect(missingItems).toContain('事件檔沒有產生日期，這幾天有沒有事件不知道。')
  })

  it('omits ETF from missing-chips copy in closing report while matching chipsExpectedCount', () => {
    const d = '2026-12-24'
    const sevenStocks = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
      { code: '2317', name: '鴻海', qty: 1000, cost: 180, type: '股票' },
      { code: '2454', name: '聯發科', qty: 500, cost: 1200, type: '股票' },
      { code: '2308', name: '台達電', qty: 1000, cost: 350, type: '股票' },
      { code: '2881', name: '富邦金', qty: 2000, cost: 80, type: '股票' },
      { code: '2382', name: '廣達', qty: 1000, cost: 260, type: '股票' },
      { code: '2892', name: '第一金', qty: 3000, cost: 25, type: '股票' },
    ]
    const etf = { code: '0050', name: '元大台灣50', qty: 1000, cost: 180, type: 'ETF' }
    const allHoldings = [...sevenStocks, etf]
    const allClose = Object.fromEntries(
      allHoldings.map((row) => [row.code, { close: 100, previousClose: 99, asOf: d }])
    )
    const okChip = { verdict: '集中', reason: 'ok', status: 'ok', inst: {}, margin: {} }
    const fullChips = Object.fromEntries(sevenStocks.map((row) => [row.code, okChip]))
    const sixChips = Object.fromEntries(sevenStocks.slice(0, 6).map((row) => [row.code, okChip]))

    // 7/7 stocks with chips + 1 ETF without chips -> confirmed, no missing-chips line
    const fullReport = buildFixedClosingReport({
      dataDate: d,
      targetDate: d,
      expectedDataDate: d,
      holdings: allHoldings,
      closePrices: allClose,
      chips: fullChips,
      chipsDate: d,
      previousChips: fullChips,
      previousChipsDate: '2026-12-23',
      valuations: {},
      newsItems: [],
      newsCollectedDate: d,
      events: [],
      eventsGeneratedDate: d,
      eventsStatus: 'empty',
    })
    expect(fullReport.analysisStage).toBe('t1-confirmed')
    expect(fullReport.dataCoverage.chipsExpectedCount).toBe(7)
    const fullMissing = fullReport.fixedMarketNote.blocks.find((b) => b.id === 'missing').items
    expect(fullMissing.some((line) => line.includes('籌碼'))).toBe(false)

    // 6/7 stocks with chips + 1 ETF without chips -> preliminary, says 1 檔 (not 2 檔)
    const oneMissingReport = buildFixedClosingReport({
      dataDate: d,
      targetDate: d,
      expectedDataDate: d,
      holdings: allHoldings,
      closePrices: allClose,
      chips: sixChips,
      chipsDate: d,
      previousChips: fullChips,
      previousChipsDate: '2026-12-23',
      valuations: {},
      newsItems: [],
      newsCollectedDate: d,
      events: [],
      eventsGeneratedDate: d,
      eventsStatus: 'empty',
    })
    expect(oneMissingReport.analysisStage).toBe('t0-preliminary')
    expect(oneMissingReport.dataCoverage.chipsCoveredCount).toBe(6)
    expect(oneMissingReport.dataCoverage.chipsExpectedCount).toBe(7)
    const oneMissingItems = oneMissingReport.fixedMarketNote.blocks.find(
      (b) => b.id === 'missing'
    ).items
    expect(oneMissingItems).toContain('1 檔持股缺少 12/24 籌碼資料。')
    expect(oneMissingItems.some((line) => line.includes('2 檔持股缺少'))).toBe(false)

    // ETF-only portfolio with chips: null -> confirmed, chipsExpectedCount 0, zero chips copy
    const etfOnlyReport = buildFixedClosingReport({
      dataDate: d,
      targetDate: d,
      expectedDataDate: d,
      holdings: [etf],
      closePrices: { '0050': { close: 185, previousClose: 184, asOf: d } },
      chips: null,
      chipsDate: null,
      previousChips: null,
      previousChipsDate: null,
      valuations: {},
      newsItems: [],
      newsCollectedDate: d,
      events: [],
      eventsGeneratedDate: d,
      eventsStatus: 'empty',
    })
    expect(etfOnlyReport.analysisStage).toBe('t1-confirmed')
    expect(etfOnlyReport.dataCoverage.chipsExpectedCount).toBe(0)
    expect(etfOnlyReport.fixedMarketNote.blocks.find((b) => b.id === 'summary').text).not.toContain(
      '籌碼'
    )
    expect(etfOnlyReport.fixedMarketNote.blocks.find((b) => b.id === 'chips-flips').emptyText).toBe(
      '沒有。'
    )
    const etfOnlyMissing = etfOnlyReport.fixedMarketNote.blocks.find(
      (b) => b.id === 'missing'
    ).items
    expect(etfOnlyMissing.some((line) => line.includes('籌碼'))).toBe(false)
  })

  it('forwards holdingsLastChangedExact, newsCollectedAt, and sameDayCorporateActions into fixedMarketNote', () => {
    const d = '2026-12-22'
    const report = buildFixedClosingReport({
      dataDate: d,
      targetDate: d,
      expectedDataDate: d,
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' }],
      holdingsLastChangedDate: d,
      holdingsLastChangedExact: true,
      closePrices: { 2330: { close: 1000, previousClose: 990, asOf: d } },
      newsItems: [],
      newsCollectedDate: d,
      newsCollectedAt: '2026-12-22T18:00:00+08:00',
      events: [],
      sameDayCorporateActions: [
        { date: d, title: '台積電(2330) 除息', type: 'ex-dividend', stocks: ['2330'] },
      ],
      eventsGeneratedDate: d,
      eventsStatus: 'empty',
    })
    expect(report.fixedMarketNote.blocks.find((b) => b.id === 'news').title).toBe(
      '跟你持股有關的新聞（收到 12/22 18:00 為止）'
    )
    const missing = report.fixedMarketNote.blocks.find((b) => b.id === 'missing').items
    expect(missing).toContain(
      '持股清單 12/22 改過，當日損益是用改過的股數、從前一天收盤價算起，不是從你的買價。'
    )
    expect(missing).toContain('台積電12/22 除息，漲跌和損益是跟除息前比的，股息沒有加回。')
  })
})
