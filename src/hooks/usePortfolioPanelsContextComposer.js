// @ts-check
import { POST_CLOSE_SYNC_MINUTES } from '../constants.js'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { readTargetEligibility } from '../lib/targetEligibility.js'
import { useMemo } from 'react'
import {
  buildQuoteDayReport,
  quotesAnswerToday,
  summarizeDayValuation,
  tagDayQuotes,
} from '../lib/dayValuation.js'
import { useSharedNewsFeed } from './useSharedNewsFeed.js'
import { buildDashboardHeadline } from '../lib/dashboardHeadline.js'
import {
  resolveRuntimeDailyReportFreshness,
  resolveRuntimeDailyReportOutcome,
} from '../lib/dailyReportRuntimeSelection.js'
import { collectReportedNewsKeys } from '../lib/dailyPromptEventSelector.js'
import { extractEventPrimaryStockCode } from '../lib/eventUtils.js'
import { buildHoldingDetailDossier } from '../lib/holdingDetailDossier.js'
import { useRouteMarketAsOf } from './useRouteMarketAsOf.js'
import { buildOverviewDashboardHeadline } from '../lib/overviewCompare.js'
import { displayPortfolioName } from '../lib/portfolioDisplay.js'
import { confirmedMetricField, metricHoldingsFromSelection } from '../lib/dashboardMetricMeaning.js'
import { computeWeeklyHitRateDetails } from '../lib/dashboardWeeklyHitRate.js'
import {
  resolveHoldingGlanceMetric,
  summarizeHoldingsGlance,
} from '../lib/holdingsGlanceMetrics.js'
import {
  buildDailyPartialMarketSnapshot,
  resolveDailyPartialPreviewEvents,
} from '../lib/dailyPartialSurfaceData.js'
import { readReportTodayPnl } from '../lib/dailyPnlAggregate.js'
import { toNullableNumber, roundForSignedDisplay } from '../lib/numericUtils.js'
import { getTaipeiClock, normalizeTradingDayKey, todayStorageDate } from '../lib/datetime.js'
import { isMarketDateFallback } from '../lib/market.js'
import { isViewModeEnabled } from '../lib/viewModeContract.js'
import { areAllStopLossQuotesStale } from '../lib/stopLossState.js'

const EMPTY_LIST = []

/** Trades are dated by the Taipei calendar, wherever the device is. */
function todayInTaipei() {
  return todayStorageDate().replaceAll('-', '/')
}

/**
 * Backfill a holding's display name from the market quote when it's missing or
 * equals the code. A holding uploaded without a 名稱 column lands with
 * `name === code` (e.g. 6239) because the app has NO code→name source; the TWSE
 * quote already carries the name (`quotePrices[code].name`, from mis `n`), so we
 * resolve it for display. Non-destructive (the stored record is untouched).
 * Returns the SAME array ref when nothing changes, so callers can use it as a
 * stable useMemo result without spurious downstream re-renders.
 *
 * @param {any[]} holdings
 * @param {Record<string, { name?: string }> | null | undefined} quotePrices
 * @returns {any[]}
 */
export function backfillHoldingNamesFromQuotes(holdings, quotePrices) {
  const list = Array.isArray(holdings) ? holdings : EMPTY_LIST
  if (!quotePrices || list.length === 0) return list
  let changed = false
  const next = list.map((holding) => {
    const code = String(holding?.code || '').trim()
    const current = String(holding?.name || '').trim()
    if (!code || (current && current !== code)) return holding
    const quoteName = String(quotePrices[code]?.name || '').trim()
    if (!quoteName || quoteName === code) return holding
    changed = true
    return { ...holding, name: quoteName }
  })
  return changed ? next : list
}

/**
 * @param {unknown} activePortfolioId
 * @param {string | null} stockCode
 */
function replaceDailyFocusUrl(activePortfolioId, stockCode) {
  if (typeof window === 'undefined') return
  const portfolioId = String(activePortfolioId || 'me').trim() || 'me'
  const search = stockCode ? `?expandedStock=${encodeURIComponent(stockCode)}` : ''
  window.history.replaceState(window.history.state, '', `/portfolio/${portfolioId}/daily${search}`)
}

function resolvePendingEventsCount(portfolio) {
  const explicitCount = toNullableNumber(portfolio?.pendingEventsCount)
  if (explicitCount != null) return explicitCount

  if (Array.isArray(portfolio?.pendingEvents)) {
    return portfolio.pendingEvents.filter((event) => event?.recordType !== 'news').length
  }

  return toNullableNumber(portfolio?.pendingEvents) ?? 0
}

function buildNewsPriceChangePctByCode(holdings, quoteDayReport) {
  if (!quoteDayReport) return {}
  const next = {}
  const rows = Array.isArray(holdings) ? holdings : EMPTY_LIST
  for (const holding of rows) {
    const dayPrice =
      holding?.dayQuote?.current === true ? toNullableNumber(holding.dayQuote.price) : null
    const effectiveHolding =
      dayPrice != null && dayPrice > 0 && !(toNullableNumber(holding?.price) > 0)
        ? { ...holding, price: dayPrice, integrityIssue: undefined }
        : holding
    const metric = resolveHoldingGlanceMetric(effectiveHolding, quoteDayReport, 'today')
    const code = String(metric?.code || holding?.code || '').trim()
    const pct = metric?.pct
    if (!code || !Number.isFinite(pct)) continue
    next[code] = pct
  }
  return next
}

export function usePortfolioPanelsContextComposer({
  portfolioReadings = null,
  ready = true,
  activePortfolioId,
  overviewPortfolios,
  overviewTotalValue,
  overviewTotalPnl,
  overviewPnlReason = null,
  overviewQuoteDates = [],
  overviewDuplicateHoldings,
  overviewPendingItems,
  holdings,
  watchlist,
  holdingDossiers,
  totalVal,
  totalCost,
  todayTotalPnl,
  todayRetPct = null,
  todayPnlHasPriceData,
  todayPnlIsStale,
  urgentCount,
  todayAlertSummary,
  winners,
  losers,
  top5,
  holdingsIntegrityIssues,
  showReversal,
  reversalConditions,
  reviewingEvent,
  attentionCount,
  attentionBreakdown,
  attentionSummary,
  pendingCount,
  targetUpdateCount,
  scanQuery,
  scanFilter,
  sortBy,
  expandedStock,
  detailStockCode,
  watchlistFocus,
  watchlistRows,
  filterType,
  filteredEvents,
  catalystFilter,
  morningNote,
  dailySnapshotStatus,
  dailyReport,
  todayMarketClock = null,
  todayTradingDay = null,
  holdingsPriceIndexState = null,
  exRightsState = null,
  analysisHistory,
  analysisHistoryStatus = null,
  analyzing,
  analyzeStep,
  stressResult,
  stressTesting,
  dailyExpanded,
  newsEvents,
  // Explicit override for bounded consumers/tests; production learns the server policy from responses.
  newsQualityPolicyMode = null,
  strategyBrain,
  renderViewMode = 'retail',
  researching,
  researchTarget,
  reportRefreshing,
  reportRefreshStatus,
  reportRefreshMeta = {},
  dataRefreshRows,
  marketPriceCache = null,
  marketPriceSync,
  refreshing = false,
  researchResults,
  researchHistory,
  analystReports,
  enrichingResearchCode,
  proposalActionId,
  proposalActionType,
  tradeLog,
  reviewForm,
  expandedNews,
  stockMeta,
  indColor,
  tradeCapture,
  exitOverview,
  switchPortfolio,
  setShowReversal,
  setReviewingEvent,
  updateReversal,
  setScanQuery,
  setScanFilter,
  setSortBy,
  setExpandedStock,
  setDetailStockCode,
  updateTargetPrice,
  updateAlert,
  refreshPrices,
  upsertThesis,
  handleWatchlistUpsert,
  handleWatchlistDelete,
  formatEventStockOutcomeLine,
  setFilterType,
  setCatalystFilter,
  setDailyExpanded,
  runDailyAnalysis,
  maybeAutoConfirmDailyReport,
  runStressTest,
  setStressResult,
  setTab,
  setExpandedNews,
  refreshAnalystReports,
  runResearch,
  applyBrainProposal,
  discardBrainProposal,
  enrichResearchToDossier,
  setResearchResults,
  setReviewForm,
  submitReview,
  cancelReview,
  createDefaultReviewForm,
}) {
  const safeOverviewPortfolios = Array.isArray(overviewPortfolios) ? overviewPortfolios : EMPTY_LIST
  const safeOverviewDuplicateHoldings = Array.isArray(overviewDuplicateHoldings)
    ? overviewDuplicateHoldings
    : EMPTY_LIST
  const safeOverviewPendingItems = Array.isArray(overviewPendingItems)
    ? overviewPendingItems
    : EMPTY_LIST
  const rawHoldings = Array.isArray(holdings) ? holdings : EMPTY_LIST
  // 6239 name fix: a holding uploaded without a 名稱 column has name === code
  // (the app has no code→name source). Backfill the display name from the market
  // quote, which carries it (TWSE mis `n`), so every panel shows 力成 not 6239.
  // Non-destructive: display only, the stored record is untouched. Returns the
  // SAME ref when nothing changes so downstream memos keyed on safeHoldings don't
  // needlessly re-fire.
  const quotePrices = marketPriceCache?.prices || null
  const safeHoldings = useMemo(
    () => backfillHoldingNamesFromQuotes(rawHoldings, quotePrices),
    [rawHoldings, quotePrices]
  )
  const valuationClockDay = todayMarketClock?.marketDate || todayTradingDay || null
  const valuationClockAfterClose =
    typeof todayMarketClock?.minutes === 'number'
      ? todayMarketClock.minutes >= POST_CLOSE_SYNC_MINUTES
      : null
  const valuationClock = useMemo(
    () =>
      valuationClockDay && valuationClockAfterClose != null
        ? {
            marketDate: valuationClockDay,
            minutes: valuationClockAfterClose ? POST_CLOSE_SYNC_MINUTES : 0,
          }
        : null,
    [valuationClockDay, valuationClockAfterClose]
  )
  // The pages that print totals get rows that say whether they have a quote for the day.
  const dayQuoteHoldings = useMemo(
    () => tagDayQuotes(safeHoldings, marketPriceCache, marketPriceSync, valuationClock),
    [safeHoldings, marketPriceCache, marketPriceSync, valuationClock]
  )
  const safeWatchlist = Array.isArray(watchlist) ? watchlist : EMPTY_LIST
  const safeHoldingDossiers = Array.isArray(holdingDossiers) ? holdingDossiers : EMPTY_LIST
  const sharedNewsFeed = useSharedNewsFeed({
    holdings: safeHoldings,
    holdingDossiers: safeHoldingDossiers,
    newsEvents: Array.isArray(newsEvents) ? newsEvents : EMPTY_LIST,
    detailStockCode,
    portfolioId: activePortfolioId,
    qualityPolicyMode: newsQualityPolicyMode,
  })
  const safeNewsEvents = sharedNewsFeed.events
  const newsEmptyCopyByCode = sharedNewsFeed.emptyCopyByCode
  const holdingNewsEmptyCopyByCode = sharedNewsFeed.holdingEmptyCopyByCode
  const loadNewsCoverage = sharedNewsFeed.load
  const safeAnalysisHistory = Array.isArray(analysisHistory) ? analysisHistory : EMPTY_LIST
  const safeResearchHistory = Array.isArray(researchHistory) ? researchHistory : EMPTY_LIST
  const safeDataRefreshRows = Array.isArray(dataRefreshRows) ? dataRefreshRows : EMPTY_LIST
  const holdingsFreshnessServerToday =
    String(marketPriceSync?.serverToday || todayTradingDay || '').trim() || null
  const reportedNewsKeys = useMemo(
    () => collectReportedNewsKeys([dailyReport, ...safeAnalysisHistory]),
    [dailyReport, safeAnalysisHistory]
  )
  const holdingsDailyReportFreshness = useMemo(
    () =>
      resolveRuntimeDailyReportFreshness({
        dailyReport,
        history: safeAnalysisHistory,
        serverToday: holdingsFreshnessServerToday,
        requireRowTodayPnl: true,
      }),
    [dailyReport, holdingsFreshnessServerToday, safeAnalysisHistory]
  )
  const dashboardDailyOutcome = useMemo(() => {
    if (!portfolioReadings) return holdingsDailyReportFreshness
    const selected = confirmedMetricField(portfolioReadings, activePortfolioId, 'analysisHistory')
    const record = portfolioReadings.fields?.analysisHistory
    return resolveRuntimeDailyReportOutcome(
      selected ? record : { latestAttempt: record?.latestAttempt },
      {
        serverToday: holdingsFreshnessServerToday,
        requireRowTodayPnl: true,
      }
    )
  }, [
    portfolioReadings,
    activePortfolioId,
    holdingsFreshnessServerToday,
    holdingsDailyReportFreshness,
  ])
  const holdingsDailyReport = holdingsDailyReportFreshness.data
  const showHoldingsRows = isViewModeEnabled('showHoldingsRows', renderViewMode)
  const latestInsight = showHoldingsRows
    ? dailyReport?.insight || dailyReport?.aiInsight || null
    : null
  // An older insight may be shown with its date, but it may not become the page's next action.
  const insightDay = normalizeTradingDayKey(dailyReport?.date)
  const marketDay = normalizeTradingDayKey(marketPriceCache?.marketDate)
  const insightMayLead = Boolean(latestInsight && insightDay && !(marketDay > insightDay))
  const weeklyHitRateDetails = useMemo(() => {
    const selected = confirmedMetricField(portfolioReadings, activePortfolioId, 'analysisHistory')
    if (!selected) return null
    return {
      ...computeWeeklyHitRateDetails(selected.value),
      portfolioId: activePortfolioId,
      requestId: selected.requestId,
      dataVersion: selected.dataVersion,
    }
  }, [portfolioReadings, activePortfolioId])
  const weeklyHitRate = weeklyHitRateDetails?.hitRate ?? null
  const dashboardMetricRead = useMemo(() => {
    const selected = confirmedMetricField(portfolioReadings, activePortfolioId, 'holdings')
    if (!selected) return { portfolioId: activePortfolioId, status: 'unconfirmed', daily: null }
    const valuation = summarizeDayValuation(
      tagDayQuotes(
        metricHoldingsFromSelection(selected, safeHoldings),
        marketPriceCache,
        marketPriceSync,
        valuationClock
      )
    )
    return {
      portfolioId: activePortfolioId,
      requestId: selected.requestId,
      dataVersion: selected.dataVersion,
      status: 'confirmed',
      valuation,
      daily: valuation.today,
      resolvedTradingDay: valuation.day || marketPriceSync?.marketDate || null,
    }
  }, [
    portfolioReadings,
    activePortfolioId,
    safeHoldings,
    marketPriceCache,
    marketPriceSync,
    valuationClock,
  ])
  const dailyReportTodayPnl = useMemo(() => readReportTodayPnl(dailyReport), [dailyReport])
  const portfolioFloatPct = useMemo(() => {
    const explicit = dailyReportTodayPnl.isUnavailable
      ? null
      : toNullableNumber(dailyReport?.totalTodayPnlPct)
    if (explicit != null) return explicit
    return dashboardMetricRead.status === 'confirmed'
      ? toNullableNumber(dashboardMetricRead.daily?.todayRetPct)
      : toNullableNumber(todayRetPct)
  }, [
    dailyReport?.totalTodayPnlPct,
    dailyReportTodayPnl.isUnavailable,
    dashboardMetricRead.status,
    dashboardMetricRead.daily?.todayRetPct,
    todayRetPct,
  ])
  const portfolioFloatIsIntraday = useMemo(() => {
    if (dailyReportTodayPnl.totalTodayPnl != null) return false
    if (dashboardMetricRead.status === 'confirmed') {
      return Boolean(dashboardMetricRead.valuation?.isIntraday)
    }
    return summarizeDayValuation(dayQuoteHoldings).isIntraday
  }, [
    dailyReportTodayPnl.totalTodayPnl,
    dashboardMetricRead.status,
    dashboardMetricRead.valuation?.isIntraday,
    dayQuoteHoldings,
  ])
  const marketSnapshot = useMemo(
    () =>
      buildDailyPartialMarketSnapshot(dailyReport, {
        portfolioFloat: todayTotalPnl,
        portfolioFloatPct,
        portfolioFloatIsIntraday,
      }),
    [dailyReport, portfolioFloatIsIntraday, portfolioFloatPct, todayTotalPnl]
  )
  const previewEvents = useMemo(() => resolveDailyPartialPreviewEvents(dailyReport), [dailyReport])
  const dossierByCode = useMemo(
    () => new Map(safeHoldingDossiers.map((dossier) => [dossier.code, dossier])),
    [safeHoldingDossiers]
  )
  const sharedStaleStatus = useMemo(() => {
    let nextStatus = 'fresh'
    const rank = { fresh: 0, stale: 1, missing: 2, failed: 3 }

    for (const dossier of safeHoldingDossiers) {
      const targetRead = readTargetEligibility(dossier)
      const targetsFreshness =
        targetRead.contributions.length === 0 && targetRead.aggregate
          ? 'fresh'
          : targetRead.freshness
      for (const value of Object.values({
        ...dossier?.freshness,
        targets: targetsFreshness,
      })) {
        const normalized =
          value === 'aging'
            ? 'stale'
            : ['fresh', 'stale', 'missing', 'failed'].includes(value)
              ? value
              : ''
        if (!normalized) continue
        if (rank[normalized] > rank[nextStatus]) nextStatus = normalized
      }
    }

    return nextStatus
  }, [safeHoldingDossiers])

  const dashboardHeadline = useMemo(
    () =>
      buildDashboardHeadline(safeHoldingDossiers, {
        viewMode: renderViewMode,
      }),
    [renderViewMode, safeHoldingDossiers]
  )
  const normalizedOverviewPortfolios = useMemo(
    () =>
      safeOverviewPortfolios.map((portfolio) => ({
        ...portfolio,
        pendingEventsCount: resolvePendingEventsCount(portfolio),
      })),
    [safeOverviewPortfolios]
  )
  const activePortfolio = useMemo(
    () =>
      normalizedOverviewPortfolios.find((portfolio) => portfolio?.id === activePortfolioId) || {
        id: activePortfolioId,
      },
    [activePortfolioId, normalizedOverviewPortfolios]
  )
  const overviewDashboardHeadline = useMemo(
    () =>
      buildOverviewDashboardHeadline({
        duplicateHoldingsCount: safeOverviewDuplicateHoldings.length,
        pendingItemsCount: safeOverviewPendingItems.length,
      }),
    [safeOverviewDuplicateHoldings.length, safeOverviewPendingItems.length]
  )
  const overviewLoading = ready === false && normalizedOverviewPortfolios.length === 0
  const detailDossier = useMemo(
    () =>
      buildHoldingDetailDossier({
        code: detailStockCode,
        holdings: dayQuoteHoldings,
        holdingDossiers: safeHoldingDossiers,
        dailyReport: holdingsDailyReport,
        analysisHistory: safeAnalysisHistory,
        researchHistory: safeResearchHistory,
        newsEvents: safeNewsEvents,
        strategyBrain,
      }),
    [
      detailStockCode,
      holdingsDailyReport,
      safeAnalysisHistory,
      dayQuoteHoldings,
      safeHoldingDossiers,
      safeNewsEvents,
      safeResearchHistory,
      strategyBrain,
    ]
  )

  const actionableRefreshRows = useMemo(
    () =>
      safeDataRefreshRows.filter((row) => {
        const status = String(row?.targetStatus || '').toLowerCase()
        return status === 'missing' || status === 'failed'
      }),
    [safeDataRefreshRows]
  )

  const operatingContext = useMemo(() => {
    const realEvents = safeNewsEvents.filter((event) => event?.recordType !== 'news')
    const pendingEventCount = realEvents.filter((event) => event?.status === 'pending').length
    const trackingEventCount = realEvents.filter((event) => event?.status === 'tracking').length
    const autoReviewedEvents = realEvents.filter((event) => event?.autoReviewed === true)
    const autoReviewedCorrect = autoReviewedEvents.filter((event) => event?.correct === true).length
    const autoReviewedWrong = autoReviewedEvents.filter((event) => event?.correct === false).length

    const refreshBacklogCount = actionableRefreshRows.length
    const focusItem = showHoldingsRows ? watchlistFocus?.item || null : null
    const focusSummary = showHoldingsRows
      ? watchlistFocus?.summary || watchlistFocus?.action || ''
      : ''
    // SWEEP-38b: same watchlist-focus distance label rendered by OperatingContextCard.
    // Round before choosing the sign so a sub-precision negative that rounds to zero
    // renders "距進場 +0.0%", not "距進場 -0.0%" (operator-preserving `>= 0`).
    const focusUpsideRounded =
      typeof watchlistFocus?.upside === 'number'
        ? (roundForSignedDisplay(watchlistFocus.upside, 1) ?? 0)
        : null
    const focusUpsideLabel =
      focusUpsideRounded == null
        ? ''
        : `距進場 ${focusUpsideRounded >= 0 ? '+' : ''}${focusUpsideRounded.toFixed(1)}%`
    let nextActionLabel = '持倉健檢與待處理事件都整理在這裡'
    let nextActionReason = '目前持股、觀察名單與事件清單可以一起對照主線。'

    if (refreshBacklogCount > 0) {
      nextActionLabel = '資料補齊中 · 研究結論會跟著更新'
      nextActionReason = `目前還有 ${refreshBacklogCount} 檔尚未取得目標價。資料到位後，研究與事件判讀會更一致。`
    } else if (
      autoReviewedEvents.length > 0 &&
      pendingEventCount === 0 &&
      trackingEventCount === 0
    ) {
      nextActionLabel = `事件自動驗證完成：${autoReviewedCorrect} 件正確、${autoReviewedWrong} 件錯誤`
      nextActionReason = `共 ${autoReviewedEvents.length} 件事件已自動驗證預測方向與實際走勢，可直接查看結果。`
    } else if (pendingCount > 0) {
      // R25: hero count must match the explicit chip definition (待驗證 = pendingCount).
      // R24 used Math.max(pendingCount, pendingEventCount) which gave 25 when chip showed 20.
      // chip OperatingContextCard.jsx:217 uses pendingCount directly, so hero must too.
      nextActionLabel = `待驗證 ${pendingCount} 件 · 等待自動驗證`
      nextActionReason = '事件將在取得收盤價後自動驗證，不需手動操作。'
    } else if (focusItem) {
      nextActionLabel = `先聚焦 ${focusItem.name} 的事件追蹤`
      nextActionReason =
        watchlistFocus?.action || focusSummary || '先看焦點標的與相關事件是否支持下一步操作。'
    } else if (insightMayLead) {
      nextActionLabel = '先延續最近一次收盤分析的結論'
      nextActionReason = latestInsight
    }

    return {
      portfolio: activePortfolio,
      portfolioLabel: displayPortfolioName(activePortfolio),
      holdingsCount: safeHoldings.length,
      pendingCount,
      attentionCount,
      attentionBreakdown,
      attentionSummary: showHoldingsRows ? attentionSummary : '',
      activeEventCount: pendingEventCount + trackingEventCount,
      autoReviewedCount: autoReviewedEvents.length,
      autoReviewedCorrect,
      autoReviewedWrong,
      refreshBacklogCount,
      refreshBacklogItems: showHoldingsRows ? actionableRefreshRows : [],
      headline: dashboardHeadline.headline,
      targetComposition: dashboardHeadline.targetComposition,
      headlineTone: dashboardHeadline.tone,
      lastAnalysisLabel: dailyReport?.date
        ? [dailyReport.date, dailyReport.time].filter(Boolean).join(' ')
        : '',
      latestInsightSummary: latestInsight,
      nextActionLabel,
      nextActionReason,
      focus: focusItem
        ? {
            code: focusItem.code,
            name: focusItem.name,
            summary: focusSummary,
            upsideLabel: focusUpsideLabel,
          }
        : null,
    }
  }, [
    activePortfolio,
    actionableRefreshRows,
    attentionCount,
    attentionBreakdown,
    attentionSummary,
    dashboardHeadline,
    dailyReport,
    safeHoldings.length,
    latestInsight,
    insightMayLead,
    safeNewsEvents,
    pendingCount,
    showHoldingsRows,
    watchlistFocus,
  ])

  // Resolve the as-of trading day on the canonical composer path. useRouteMarketAsOf is a hook
  // (useState + async
  // effect), so it must be called unconditionally at the composer top level —
  // never inside a useMemo. On cold-start (no marketPriceCache) it walks back
  // to the last complete trading day via fetchOfficialClosePrices; true
  // zero-history stays asOf:null so panels never fabricate today's date.
  const {
    resolvedTradingDay: dashboardResolvedTradingDay,
    asOfIsFallback: dashboardAsOfIsFallback,
    asOfUpdateAvailability: dashboardAsOfUpdateAvailability,
  } = useRouteMarketAsOf({ marketPriceCache, marketPriceSync })

  // 「本日」 on the holdings page reads the same quotes as the dashboard, unless the daily report
  // is from a newer session.
  const holdingsQuoteDay = useMemo(() => {
    const report = buildQuoteDayReport(dayQuoteHoldings)
    const dailyReportDay = summarizeHoldingsGlance(safeHoldings, holdingsDailyReport, 'today')
      .hasAnyPnl
      ? holdingsDailyReportFreshness.resolvedTradingDay
      : null
    return quotesAnswerToday(report?.marketDate, dailyReportDay)
      ? {
          report,
          resolvedTradingDay: report.marketDate,
          isFallback: Boolean(dashboardAsOfIsFallback),
        }
      : null
  }, [
    dayQuoteHoldings,
    safeHoldings,
    holdingsDailyReport,
    holdingsDailyReportFreshness.resolvedTradingDay,
    dashboardAsOfIsFallback,
  ])
  const newsPriceChangePctByCode = useMemo(
    () => buildNewsPriceChangePctByCode(dayQuoteHoldings, holdingsQuoteDay?.report || null),
    [dayQuoteHoldings, holdingsQuoteDay?.report]
  )
  const holdingsQuoteDayIsFallback = Boolean(
    dashboardAsOfIsFallback ||
    isMarketDateFallback(
      holdingsQuoteDay?.resolvedTradingDay || dashboardResolvedTradingDay,
      holdingsFreshnessServerToday
    )
  )
  // Stop-loss defers ONLY after POST_CLOSE_SYNC_MINUTES (13:35) on a trading day when zero
  // active holdings carry today's close. Separate from holdingsQuoteDayIsFallback so the header
  // keeps showing「停在前一交易日」before 13:35 while stop-loss evaluates the latest close.
  const holdingsStopLossQuotesStale = areAllStopLossQuotesStale({
    clock: todayMarketClock || getTaipeiClock(new Date()),
    holdings: dayQuoteHoldings,
    quoteDay: holdingsQuoteDay?.resolvedTradingDay || dashboardResolvedTradingDay,
  })

  const portfolioPanelsData = useMemo(
    () => ({
      overview: {
        portfolioReadings,
        portfolioCount: normalizedOverviewPortfolios.length,
        totalValue: overviewTotalValue,
        totalPnl: overviewTotalPnl,
        pnlReason: overviewPnlReason,
        quoteDates: overviewQuoteDates,
        portfolios: normalizedOverviewPortfolios,
        tradeLog,
        activePortfolioId,
        holdingsPriceIndexState,
        duplicateHoldings: safeOverviewDuplicateHoldings,
        pendingItems: safeOverviewPendingItems,
        watchlistCount: Array.isArray(watchlistRows) ? watchlistRows.length : 0,
        staleStatus: sharedStaleStatus,
        missingTargetCount: actionableRefreshRows.length,
        dashboardHeadline: overviewDashboardHeadline,
        resolvedTradingDay: dashboardResolvedTradingDay,
        asOfIsFallback: dashboardAsOfIsFallback,
        asOfUpdateAvailability: dashboardAsOfUpdateAvailability,
        loading: overviewLoading,
      },
      dashboard: {
        portfolioReadings,
        dashboardMetricRead,
        holdings: dayQuoteHoldings,
        watchlist: safeWatchlist,
        holdingDossiers: safeHoldingDossiers,
        dataRefreshRows: safeDataRefreshRows,
        morningNote,
        dailySnapshotStatus,
        dailyReport,
        holdingsDailyReport: dashboardDailyOutcome.data,
        holdingsDailyReportFreshness: dashboardDailyOutcome,
        holdingsResolvedTradingDay: dashboardDailyOutcome.resolvedTradingDay,
        holdingsDailyReportIsFallback: dashboardDailyOutcome.isFallback,
        analysisHistory: safeAnalysisHistory,
        todayTotalPnl,
        todayPnlHasPriceData,
        todayPnlIsStale,
        totalVal,
        totalCost,
        weeklyHitRate,
        weeklyHitRateDetails,
        attentionCount,
        attentionBreakdown,
        winners,
        losers,
        latestInsight,
        newsEvents: safeNewsEvents,
        urgentCount,
        todayAlertSummary,
        portfolioId: activePortfolioId,
        portfolioName: activePortfolio?.displayName || activePortfolio?.name || '',
        viewMode: renderViewMode,
        tradeLog,
        reportRefreshMeta,
        marketPriceSync,
        resolvedTradingDay: dashboardResolvedTradingDay,
        asOfIsFallback: dashboardAsOfIsFallback,
        asOfUpdateAvailability: dashboardAsOfUpdateAvailability,
        stopLossQuotesStale: holdingsStopLossQuotesStale,
        marketSnapshot,
        portfolioFloatPct,
        holdingsPriceIndexState,
        exRightsState,
      },
      holdings: {
        portfolioReadings,
        activePortfolioId,
        holdings: dayQuoteHoldings,
        holdingDossiers: safeHoldingDossiers,
        newsEvents: safeNewsEvents,
        totalVal,
        totalCost,
        todayTotalPnl,
        todayPnlHasPriceData,
        todayPnlIsStale,
        dailyReport: holdingsDailyReport,
        quoteDay: holdingsQuoteDay,
        quoteDayIsFallback: holdingsQuoteDayIsFallback,
        stopLossQuotesStale: holdingsStopLossQuotesStale,
        dailyReportFreshness: holdingsDailyReportFreshness,
        resolvedTradingDay: holdingsDailyReportFreshness.resolvedTradingDay,
        dailyReportIsFallback: holdingsDailyReportFreshness.isFallback,
        dailyReportEmptyReason: holdingsDailyReportFreshness.emptyReason,
        winners,
        losers,
        top5,
        holdingsIntegrityIssues,
        showReversal,
        reversalConditions,
        reviewingEvent,
        attentionCount,
        attentionBreakdown,
        pendingCount,
        targetUpdateCount,
        scanQuery,
        scanFilter,
        sortBy,
        expandedStock,
        latestInsight,
        operatingContext,
        reportRefreshMeta,
        marketPriceSync,
        refreshing,
        tradeLog,
        exRightsState,
      },
      holdingsTable: {
        holdings: dayQuoteHoldings,
        portfolioId: activePortfolioId,
        expandedStock,
        detailStockCode,
        detailDossier,
        dossierByCode,
        staleStatus: sharedStaleStatus,
        viewMode: renderViewMode,
        thesisWriteEnabled: typeof upsertThesis === 'function',
        onUpsertThesis: upsertThesis,
        // Audit 2026-05-18: wire newsEvents so HoldingsTable can forward to
        // HoldingDetailPane → IndustryNewsCard. Without this, the drawer's
        // industry-news card always renders empty state even when /api/
        // news-feed returns items (PR #159/#160 fixed upstream; this PR
        // closes the final prop-pass gap to the canonical panel runtime).
        newsEvents: safeNewsEvents,
        emptyCopy:
          holdingNewsEmptyCopyByCode[
            String(detailStockCode || '')
              .trim()
              .toUpperCase()
          ] || null,
      },
      watchlist: {
        portfolioId: activePortfolioId,
        watchlistFocus,
        watchlistRows,
        holdings: safeHoldings,
        marketQuotes: quotePrices,
        stockMeta,
        verifyWatchlistCode: async (code) => {
          const normalized = String(code || '')
            .trim()
            .toUpperCase()
          if (!normalized || typeof fetch !== 'function') return { found: null, name: '' }
          try {
            const exCh = `tse_${normalized}.tw|otc_${normalized}.tw`
            const response = await fetch(
              `${API_ENDPOINTS.TWSE}?ex_ch=${encodeURIComponent(exCh)}`,
              {
                signal:
                  typeof AbortSignal?.timeout === 'function'
                    ? AbortSignal.timeout(6000)
                    : undefined,
              }
            )
            if (!response.ok) return { found: null, name: '' }
            const data = await response.json().catch(() => null)
            if (!data || data.degraded) return { found: null, name: '' }
            const match = (Array.isArray(data.msgArray) ? data.msgArray : []).find(
              (row) =>
                String(row?.c || '')
                  .trim()
                  .toUpperCase() === normalized
            )
            if (!match) return { found: false, name: '' }
            return { found: true, name: String(match?.n || '').trim() }
          } catch {
            return { found: null, name: '' }
          }
        },
        expandedStock,
        operatingContext,
        asOfUpdateAvailability: dashboardAsOfUpdateAvailability,
        viewMode: renderViewMode,
      },
      events: {
        filterType,
        filteredEvents,
        eventSourceEvents: safeNewsEvents,
        catalystFilter,
        operatingContext,
        holdingCodes: safeHoldings.map((h) => h.code).filter(Boolean),
        holdings: safeHoldings,
        watchlist: safeWatchlist,
        tradeLog,
        viewMode: renderViewMode,
      },
      daily: {
        morningNote,
        dailyReport,
        todayTradingDay,
        analysisHistory: safeAnalysisHistory,
        analysisHistoryStatus,
        attentionCount,
        attentionBreakdown,
        analyzing,
        analyzeStep,
        stressResult,
        stressTesting,
        dailyExpanded,
        newsEvents: safeNewsEvents,
        expandedStock,
        strategyBrain,
        staleStatus: sharedStaleStatus,
        staleStatusScope: 'holdings',
        operatingContext,
        maybeAutoConfirmDailyReport,
        viewMode: renderViewMode,
        watchlist: safeWatchlist,
        tradeLog,
        // §3.7 print payload bridge needs the runtime portfolio context
        // so the export button can hand a populated payload to the print
        // page (without these the schema's groupedHoldings / totalVal
        // would silently be empty — Codex §3.7 R0 flagged this gap).
        holdings: dayQuoteHoldings,
        totalVal,
        weeklyHitRate,
        weeklyHitRateBreakdown: {
          hits: weeklyHitRateDetails?.hitDays ?? 0,
          total: weeklyHitRateDetails?.totalDays ?? 0,
        },
        portfolioFloat: todayTotalPnl,
        portfolioFloatPct,
        portfolioFloatIsIntraday,
        marketSnapshot,
        previewEvents,
        portfolioName: activePortfolio?.displayName || activePortfolio?.name || '',
        holdingsPriceIndexState,
      },
      research: {
        portfolioId: activePortfolioId,
        holdings: safeHoldings,
        holdingDossiers: safeHoldingDossiers,
        // Chips §1 kicker (ChipsPanel) lives under the Research/chips tab on the canonical
        // App.jsx→AppPanels path. Thread the SAME walk-back-resolved as-of as
        // news/overview/dashboard (not the raw cache date),
        // so on cold-start weekends/holidays chips shows the last-complete-trading-day instead
        // of dropping the date while sibling tabs show it (deep-scan R4 cross-panel divergence).
        resolvedTradingDay: dashboardResolvedTradingDay,
        asOfIsFallback: dashboardAsOfIsFallback,
        researching,
        researchTarget,
        reportRefreshing,
        reportRefreshStatus,
        reportRefreshMeta,
        dataRefreshRows: safeDataRefreshRows,
        researchResults,
        researchHistory: safeResearchHistory,
        // Sprint 5 Phase 1 D1 R1 (Codex review P1 #1) — canonical
        // AppPanels path must also pass `analysisHistory` so the Research
        // tab's accuracy hero can render the real measured state. Without
        // this, only the standalone route page works; the main app's
        // Research surface would permanently stay in `absent` state.
        analysisHistory: safeAnalysisHistory,
        analystReports,
        enrichingResearchCode,
        proposalActionId,
        proposalActionType,
        STOCK_META: stockMeta,
        IND_COLOR: indColor,
        operatingContext,
        viewMode: renderViewMode,
      },
      trade: {
        ...tradeCapture,
        portfolioId: activePortfolioId,
        targetDossiers: safeHoldingDossiers,
        watchlist: safeWatchlist,
        viewMode: renderViewMode,
      },
      log: {
        portfolioId: activePortfolioId,
        tradeLog,
        holdings: rawHoldings,
        displayHoldings: safeHoldings,
        holdingsConfirmed: dashboardMetricRead.status === 'confirmed',
        disclaimerAckedAt: tradeCapture?.tradeDisclaimer?.ackedAt || '',
        viewMode: renderViewMode,
      },
      news: {
        newsEvents: safeNewsEvents,
        emptyCopyByCode: newsEmptyCopyByCode,
        onLoadCoverage: loadNewsCoverage,
        filteredEvents,
        watchlistRows,
        reviewingEvent,
        reviewForm,
        expandedNews,
        operatingContext,
        holdingCodes: safeHoldings.map((h) => h.code).filter(Boolean),
        holdings: safeHoldings,
        watchlist: safeWatchlist,
        tradeLog,
        priceChangePctByCode: newsPriceChangePctByCode,
        reportedNewsKeys,
        resolvedTradingDay: dashboardResolvedTradingDay,
        asOfIsFallback: dashboardAsOfIsFallback,
        asOfUpdateAvailability: dashboardAsOfUpdateAvailability,
        viewMode: renderViewMode,
      },
    }),
    [
      portfolioReadings,
      activePortfolio,
      activePortfolioId,
      actionableRefreshRows,
      analyzing,
      analyzeStep,
      attentionCount,
      attentionBreakdown,
      catalystFilter,
      dailyExpanded,
      dailyReport,
      detailDossier,
      detailStockCode,
      safeAnalysisHistory,
      analysisHistoryStatus,
      quotePrices,
      safeDataRefreshRows,
      dossierByCode,
      enrichingResearchCode,
      expandedNews,
      expandedStock,
      filterType,
      filteredEvents,
      safeHoldings,
      rawHoldings,
      dayQuoteHoldings,
      holdingsQuoteDay,
      holdingsQuoteDayIsFallback,
      holdingsStopLossQuotesStale,
      safeHoldingDossiers,
      holdingsDailyReport,
      holdingsDailyReportFreshness,
      holdingsIntegrityIssues,
      indColor,
      latestInsight,
      losers,
      morningNote,
      marketSnapshot,
      newsPriceChangePctByCode,
      reportedNewsKeys,
      dailySnapshotStatus,
      dashboardAsOfIsFallback,
      dashboardAsOfUpdateAvailability,
      dashboardResolvedTradingDay,
      safeNewsEvents,
      newsEmptyCopyByCode,
      holdingNewsEmptyCopyByCode,
      loadNewsCoverage,
      operatingContext,
      renderViewMode,
      safeOverviewDuplicateHoldings,
      safeOverviewPendingItems,
      normalizedOverviewPortfolios,
      overviewDashboardHeadline,
      overviewLoading,
      overviewTotalPnl,
      overviewPnlReason,
      overviewQuoteDates,
      overviewTotalValue,
      pendingCount,
      previewEvents,
      reportRefreshing,
      reportRefreshStatus,
      reportRefreshMeta,
      analystReports,
      marketPriceSync,
      refreshing,
      safeResearchHistory,
      researchResults,
      researchTarget,
      researching,
      proposalActionId,
      proposalActionType,
      reviewForm,
      reviewingEvent,
      reversalConditions,
      scanFilter,
      scanQuery,
      showReversal,
      sharedStaleStatus,
      sortBy,
      stockMeta,
      strategyBrain,
      stressResult,
      stressTesting,
      maybeAutoConfirmDailyReport,
      urgentCount,
      targetUpdateCount,
      todayTotalPnl,
      todayTradingDay,
      todayPnlHasPriceData,
      todayPnlIsStale,
      todayAlertSummary,
      top5,
      totalCost,
      totalVal,
      tradeCapture,
      tradeLog,
      safeWatchlist,
      watchlistFocus,
      watchlistRows,
      winners,
      upsertThesis,
      weeklyHitRate,
      weeklyHitRateDetails,
      dashboardMetricRead,
      dashboardDailyOutcome,
      portfolioFloatPct,
      portfolioFloatIsIntraday,
      holdingsPriceIndexState,
      exRightsState,
    ]
  )

  const portfolioPanelsActions = useMemo(
    () => ({
      overview: {
        onExit: exitOverview,
        onSwitch: switchPortfolio,
      },
      dashboard: {
        onNavigate: (target, options = {}) => {
          const code = String(options?.code || '').trim()
          if (code && typeof setDetailStockCode === 'function') setDetailStockCode(code)
          if (target && typeof setTab === 'function') setTab(target)
        },
        onMorningNoteHandoff: ({ target = 'daily', code = '' } = {}) => {
          if (code && typeof setDetailStockCode === 'function') setDetailStockCode(code)
          if (target && typeof setTab === 'function') setTab(target)
        },
        onRefreshReminder: () => refreshAnalystReports({ force: true }),
      },
      holdings: {
        setShowReversal,
        setReviewingEvent,
        updateReversal,
        setScanQuery,
        setScanFilter,
        setSortBy,
        setExpandedStock,
        refreshPrices,
      },
      holdingsTable: {
        setExpandedStock,
        onOpenDetail: setDetailStockCode,
        onCloseDetail: () => {
          const normalizedDetailCode = String(detailStockCode || '').trim()
          const normalizedExpandedStock = String(expandedStock || '').trim()
          setDetailStockCode(null, { replace: true })
          if (normalizedDetailCode && normalizedExpandedStock === normalizedDetailCode) {
            setExpandedStock(null)
          }
        },
        onUpdateTarget: updateTargetPrice,
        onUpdateAlert: updateAlert,
        onUpsertThesis: upsertThesis,
      },
      watchlist: {
        setExpandedStock,
        onUpsertItem: handleWatchlistUpsert,
        handleWatchlistDelete,
        formatEventStockOutcomeLine,
      },
      events: {
        setFilterType,
        setCatalystFilter,
        onNavigateDaily: (eventLike) => {
          // A7 deep-link: shared extractor handles all event shapes (stocks /
          // stockCodes / relatedStocks / top-level code|ticker). Per Codex
          // Round 5 hardening in 2026-05-10 audit.
          // A7 deep-link: extract primary stock from event and focus the
          // daily tab on it. When extractor returns null (FOMC, macro,
          // unstamped event), clear stale focus so the previous expanded
          // stock doesn't leak across unrelated CTAs (Codex Round 7
          // hardening, 2026-05-10 audit).
          const stockCode = extractEventPrimaryStockCode(eventLike)
          setExpandedStock(stockCode || null)
          setTab('daily')
          replaceDailyFocusUrl(activePortfolioId, stockCode)
        },
      },
      daily: {
        setDailyExpanded,
        runDailyAnalysis,
        // 2026-06-03 W1-A → 2026-06-09 dogfood revert:
        // The original W1-A change set both flags to `false` so AI analysis
        // would be system-managed-only (cron + storage-driven). In real
        // dogfood that left users stuck: when the system cron lagged or
        // the user hit an edge state at midnight, there was no way to
        // re-trigger analysis, and the partial state copy implied
        // "system will eventually do it" without a manual escape hatch.
        // Per user direction ("結果齊了卻無法分析"), restore both flags
        // so the manual CTA renders again. The system cron path still
        // runs unchanged — this just re-adds the manual escape hatch.
        manualAnalysisEnabled: true,
        canRunAnalysis: true,
        maybeAutoConfirmDailyReport,
        runStressTest,
        closeStressResult: () => setStressResult(null),
        setTab,
        onAddTradeClick: () => setTab('trade'),
        setExpandedNews,
        setExpandedStock,
      },
      research: {
        onEvolve: () => runResearch('evolve'),
        onRefresh: () => refreshAnalystReports({ force: true }),
        onResearch: runResearch,
        onEnrich: enrichResearchToDossier,
        onApplyProposal: applyBrainProposal,
        onDiscardProposal: discardBrainProposal,
        onSelectHistory: setResearchResults,
      },
      trade: {
        setDragOver: tradeCapture.setDragOver,
        processFile: tradeCapture.processFile,
        processFiles: tradeCapture.processFiles,
        parseShot: tradeCapture.parseShot,
        setParsed: tradeCapture.setParsed,
        setTradeDate: tradeCapture.setTradeDate,
        setMemoIn: tradeCapture.setMemoIn,
        submitMemo: tradeCapture.submitMemo,
        selectUpload: tradeCapture.selectUpload,
        removeUpload: tradeCapture.removeUpload,
        clearUploads: tradeCapture.clearUploads,
        setTpCode: tradeCapture.setTpCode,
        setTpFirm: tradeCapture.setTpFirm,
        setTpVal: tradeCapture.setTpVal,
        setFundamentalDraft: tradeCapture.setFundamentalDraft,
        upsertTargetReport: tradeCapture.upsertTargetReport,
        upsertFundamentalsEntry: tradeCapture.upsertFundamentalsEntry,
        createDefaultFundamentalDraft: tradeCapture.createDefaultFundamentalDraft,
        toSlashDate: todayInTaipei,
      },
      log: {
        setHoldings: tradeCapture.setHoldings || null,
        setTradeLog: tradeCapture.setTradeLog || null,
        flashSaved: tradeCapture.flashSaved || null,
      },
      news: {
        setReviewForm,
        submitReview,
        cancelReview,
        setExpandedNews,
        setTab,
        setReviewingEvent,
        createDefaultReviewForm,
        onNavigateDaily: (eventLike) => {
          // A7 deep-link: same contract as events.onNavigateDaily — uses the
          // shared extractor so payload shapes (stocks / stockCodes /
          // relatedStocks / top-level code|ticker) are all handled.
          // A7 deep-link: extract primary stock from event and focus the
          // daily tab on it. When extractor returns null (FOMC, macro,
          // unstamped event), clear stale focus so the previous expanded
          // stock doesn't leak across unrelated CTAs (Codex Round 7
          // hardening, 2026-05-10 audit).
          const stockCode = extractEventPrimaryStockCode(eventLike)
          setExpandedStock(stockCode || null)
          setTab('daily')
          replaceDailyFocusUrl(activePortfolioId, stockCode)
        },
      },
    }),
    [
      activePortfolioId,
      cancelReview,
      createDefaultReviewForm,
      enrichResearchToDossier,
      exitOverview,
      formatEventStockOutcomeLine,
      handleWatchlistDelete,
      handleWatchlistUpsert,
      applyBrainProposal,
      discardBrainProposal,
      maybeAutoConfirmDailyReport,
      refreshPrices,
      refreshAnalystReports,
      runDailyAnalysis,
      runResearch,
      runStressTest,
      setCatalystFilter,
      setDailyExpanded,
      setExpandedNews,
      expandedStock,
      setExpandedStock,
      detailStockCode,
      setDetailStockCode,
      setFilterType,
      setResearchResults,
      setReviewForm,
      setReviewingEvent,
      setScanFilter,
      setScanQuery,
      setShowReversal,
      setSortBy,
      setStressResult,
      setTab,
      submitReview,
      switchPortfolio,
      tradeCapture,
      updateAlert,
      updateReversal,
      updateTargetPrice,
      upsertThesis,
    ]
  )

  return { portfolioPanelsData, portfolioPanelsActions }
}
