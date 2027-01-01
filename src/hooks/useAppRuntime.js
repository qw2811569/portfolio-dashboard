import { buildCompletionWorkflowCue } from '../lib/holdingCompletion.js'
import { resolveViewMode } from '../lib/viewModeContract.js'
import { useCompletionFocusIntent } from './useCompletionFocusIntent.js'
import { composePortfolioPanelsReadingsTransport } from './useAppRuntimeComposer.panels.js'
import { useCallback, useEffect, useState } from 'react'
import { C } from '../theme.js'
import { IND_COLOR, STOCK_META } from '../seedData.js'
import { useAppConfirmationDialog } from './useAppConfirmationDialog.js'
import { useSavedToast } from './useSavedToast.js'
import { useAppShellUiState } from './useAppShellUiState.js'
import { useCanonicalLocalhostRedirect } from './useCanonicalLocalhostRedirect.js'
import { pickPnlTone, composeAppShellFrameRuntime } from './useAppRuntimeComposer.js'
import { usePortfolioThesisRuntime } from './usePortfolioThesisRuntime.js'
import { useAppRuntimeWorkflows } from './useAppRuntimeWorkflows.js'
import { usePostCloseSilentSync } from './usePostCloseSilentSync.js'
import { useDailySnapshotStatus } from './useDailySnapshotStatus.js'
import { useMorningNoteRuntime } from './useMorningNoteRuntime.js'
import { useAppRuntimeCoreLifecycle } from './useAppRuntimeCoreLifecycle.js'
import { useAppRuntimeCoreArgs, useAppRuntimeWorkflowArgs } from './useAppRuntimeArgs.js'
import { useAppRuntimePortfolioDerivedData } from './useAppRuntimePortfolioDerivedData.js'
import { useAppRuntimeHeaderProps } from './useAppRuntimeHeaderProps.js'
import { useAppRuntimeState } from './useAppRuntimeState.js'
import {
  APP_RUNTIME_CORE_LIFECYCLE_HELPERS,
  APP_RUNTIME_WORKFLOW_HELPERS,
} from './useAppRuntimeHelperCatalog.js'
import {
  OWNER_PORTFOLIO_ID,
  PORTFOLIO_VIEW_MODE,
  OVERVIEW_VIEW_MODE,
  POST_CLOSE_SYNC_MINUTES,
} from '../constants.js'
import { normalizeHoldingDossiers } from '../lib/brainRuntime.js'
import {
  getHoldingCostBasis,
  getHoldingMarketValue,
  getHoldingUnrealizedPnl,
  getHoldingReturnPct,
  applyMarketQuotesToHoldings,
} from '../lib/holdings.js'
import {
  formatDateToStorageDate,
  getTaipeiClock,
  parseStoredDate,
  todayStorageDate,
} from '../lib/datetime.js'
import { buildHoldingDossiers } from '../lib/dossierUtils.js'
import {
  getEventStockCodes,
  isClosedEvent,
  normalizeNewsEvents,
  parseFlexibleDate,
} from '../lib/eventUtils.js'
import {
  clonePortfolioNotes,
  getPortfolioFallback,
  pfKey,
  readStorageValue,
} from '../lib/portfolioUtils.js'
import { APP_ERROR_BOUNDARY_COPY, APP_LOADING_MESSAGE } from '../lib/appMessages.js'
import {
  broadcastAnalysisStatusSync,
  subscribePortfolioRealtimeSync,
} from '../lib/portfolioRealtimeSync.js'

/**
 * 匯出是為了讓測試用**跟 production 同一份** helpers 去 render
 * `usePortfolioDerivedData`。在測試裡自己拼一份等價物會漂：production 換了
 * 一個 helper，測試那份不會跟著換，於是測試仍綠而畫面壞掉。
 */
export const PORTFOLIO_DERIVED_HELPERS = {
  normalizeHoldingDossiers,
  buildHoldingDossiers,
  getHoldingMarketValue,
  getHoldingCostBasis,
  getHoldingUnrealizedPnl,
  getHoldingReturnPct,
  applyMarketQuotesToHoldings,
  clonePortfolioNotes,
  normalizeNewsEvents,
  getEventStockCodes,
  isClosedEvent,
  parseFlexibleDate,
  todayStorageDate,
  formatDateToStorageDate,
  getTaipeiClock,
  parseStoredDate,
  readStorageValue,
  pfKey,
  getPortfolioFallback,
}

export const PORTFOLIO_DERIVED_CONSTANTS = {
  OWNER_PORTFOLIO_ID,
  PORTFOLIO_VIEW_MODE,
  OVERVIEW_VIEW_MODE,
  POST_CLOSE_SYNC_MINUTES,
  STOCK_META,
  C,
}

const pickHeaderPnlTone = (value) => pickPnlTone(value, C)
const RUNTIME_MARKET_CLOCK_TICK_MS = 60 * 1000

function readRuntimeTaipeiClock() {
  return getTaipeiClock(new Date())
}

function isSameRuntimeTaipeiClock(left, right) {
  return (
    left?.marketDate === right?.marketDate &&
    left?.minutes === right?.minutes &&
    left?.isWeekend === right?.isWeekend
  )
}

export function useAppRuntime() {
  const [runtimeTaipeiClock, setRuntimeTaipeiClock] = useState(readRuntimeTaipeiClock)

  useEffect(() => {
    const refreshClock = () => {
      const nextClock = readRuntimeTaipeiClock()
      setRuntimeTaipeiClock((currentClock) =>
        isSameRuntimeTaipeiClock(currentClock, nextClock) ? currentClock : nextClock
      )
    }
    const handleVisibilityChange = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') refreshClock()
    }
    const intervalId = setInterval(refreshClock, RUNTIME_MARKET_CLOCK_TICK_MS)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', refreshClock)
    }
    return () => {
      clearInterval(intervalId)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange)
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', refreshClock)
      }
    }
  }, [])

  const {
    ready,
    bootstrapState,
    holdings,
    targets,
    fundamentals,
    watchlist,
    analystReports,
    reportRefreshMeta,
    holdingDossiers,
    analyzing,
    setAnalyzing,
    analyzeStep,
    setAnalyzeStep,
    newsEvents,
    strategyBrain,
    portfolioNotes,
    cloudSync,
    holdingsSyncConflict,
    researching,
    setResearching,
    researchHistory,
    runtimeState,
    runtimeSetters,
    refs: {
      targetStore,
      cloudSaveTimersRef,
      cloudSyncStateRef,
      portfolioSetterRef,
      portfoliosRef,
      activePortfolioIdRef,
      viewModeRef,
      bootRuntimeRef,
      refreshAnalystReportsRef,
      resetTradeCaptureRef,
    },
  } = useAppRuntimeState()
  const { saved, flashSaved } = useSavedToast()

  useCanonicalLocalhostRedirect()

  const appUiState = useAppShellUiState({
    resetTradeCaptureRef,
  })

  const {
    tab,
    setTab,
    restoreTabForPortfolio,
    sortBy,
    setReviewingEvent,
    setReviewForm,
    resetTransientUiState,
  } = appUiState

  const { appConfirmDialog, requestAppConfirmation, closeAppConfirmDialog } =
    useAppConfirmationDialog()

  const coreLifecycleArgs = useAppRuntimeCoreArgs({
    state: runtimeState,
    setters: runtimeSetters,
    ui: {
      tab,
      restoreTabForPortfolio,
      resetTransientUiState,
      setReviewingEvent,
      setReviewForm,
    },
    runtime: {
      flashSaved,
      requestAppConfirmation,
      runtimeTaipeiClock,
    },
    refs: {
      targetStore,
      activePortfolioIdRef,
      viewModeRef,
      portfoliosRef,
      portfolioSetterRef,
      bootRuntimeRef,
      cloudSyncStateRef,
      cloudSaveTimersRef,
    },
    helpers: APP_RUNTIME_CORE_LIFECYCLE_HELPERS,
  })

  const {
    portfolioReadings,
    readingsOwner,
    fieldSetters,
    marketPriceCache,
    marketPriceSync,
    lastUpdate,
    setLastUpdate,
    refreshing,
    priceSyncStatusLabel,
    priceSyncLoading,
    priceSyncStatusTone,
    activePriceSyncAt,
    refreshPrices,
    syncPostClosePrices,
    getMarketQuotesForCodes,
    priceSelfHealRef,
    applyPortfolioSnapshot,
    readPortfolioSnapshot,
    backupImportPause,
    livePortfolioSnapshot,
    portfolios,
    setPortfolios,
    activePortfolioId,
    setActivePortfolioId,
    viewMode,
    setViewMode,
    portfolioSwitching,
    switchingToPortfolioId,
    showPortfolioManager,
    setShowPortfolioManager,
    portfolioTransitionRef,
    portfolioSummaries,
    createPortfolio,
    renamePortfolio,
    deletePortfolio,
    portfolioEditor,
    portfolioDeleteDialog,
    switchPortfolio,
    openOverview,
    exitOverview,
    canUseCloud,
    holdingsSyncActions,
    updateTargetPrice,
    updateAlert,
    upsertTargetReport,
    upsertFundamentalsEntry,
    handleWatchlistUpsert,
    handleWatchlistDelete,
    updateReversal,
    cancelReview,
  } = useAppRuntimeCoreLifecycle(coreLifecycleArgs)

  const activePortfolio = portfolios.find((portfolio) => portfolio?.id === activePortfolioId) || {
    id: activePortfolioId,
    isOwner: activePortfolioId === OWNER_PORTFOLIO_ID,
  }
  const activePortfolioName = activePortfolio?.name || ''
  const targetPortfolioForMorningNote =
    portfolioSwitching && switchingToPortfolioId
      ? portfolios.find((portfolio) => portfolio?.id === switchingToPortfolioId) || {
          id: switchingToPortfolioId,
          isOwner: switchingToPortfolioId === OWNER_PORTFOLIO_ID,
        }
      : activePortfolio
  const resolvedPortfolioViewMode = resolveViewMode({
    portfolio: targetPortfolioForMorningNote,
    currentUser: OWNER_PORTFOLIO_ID,
  })
  // Holdings perf Item 3: signal to useMorningNoteRuntime whether the
  // portfolios array has hydrated for the active id. While false the
  // morning-note effect skips the remote fetch so we don't burn a
  // generic-URL request that the named request immediately supersedes
  // (Codex R1 + Qwen R3 reconciled to C').
  const portfolioMetaReady = Boolean(
    activePortfolioId && portfolios.some((portfolio) => portfolio?.id === activePortfolioId)
  )

  useEffect(() => {
    if (!ready || !activePortfolioId) return
    broadcastAnalysisStatusSync({
      portfolioId: activePortfolioId,
      analyzing,
      analyzeStep,
    })
  }, [activePortfolioId, analyzeStep, analyzing, ready])

  useEffect(() => {
    if (!activePortfolioId) return undefined

    return subscribePortfolioRealtimeSync((payload) => {
      if (payload?.type !== 'analysis-status') return
      if (String(payload.portfolioId || '').trim() !== String(activePortfolioId || '').trim())
        return
      setAnalyzing(Boolean(payload.analyzing))
      setAnalyzeStep(String(payload.analyzeStep || ''))
    })
  }, [activePortfolioId, setAnalyzeStep, setAnalyzing])

  const { theses, upsertThesis, applyEventReviewToTheses } =
    usePortfolioThesisRuntime(activePortfolioId)
  const morningNote = useMorningNoteRuntime({
    portfolioId: activePortfolioId,
    portfolioName: activePortfolioName,
    viewMode: resolvedPortfolioViewMode,
    holdings,
    theses,
    newsEvents,
    watchlist,
    portfolioMetaReady,
  })
  const dailySnapshotStatus = useDailySnapshotStatus()

  usePostCloseSilentSync({
    ready,
    viewMode,
    portfolioViewMode: PORTFOLIO_VIEW_MODE,
    activePortfolioId,
    syncPostClosePrices,
    marketDate: runtimeTaipeiClock?.marketDate,
  })

  const {
    H,
    W,
    dossierByCode,
    totalVal,
    totalCost,
    totalPnl,
    todayTotalPnl,
    todayRetPct,
    todayPnlHasPriceData,
    todayPnlIsStale,
    retPct,
    todayMarketClock,
    holdingsIntegrityIssues,
    shouldTriggerPostCloseSelfHeal,
    overviewPortfolios,
    overviewTotalValue,
    overviewTotalPnl,
    overviewPnlReason,
    overviewQuoteDates,
    portfolioHeadlineEnvelope,
    overviewDuplicateHoldings,
    overviewPendingItems,
    urgentCount,
    holdingAlertCount,
    pendingEventsTodayCount,
    todayAlertSummary,
    viewMode: renderViewMode,
    coverageState,
    watchlistRows,
    watchlistFocus,
    top5,
    winners,
    losers,
    attentionCount,
    attentionBreakdown,
    pendingCount,
    targetUpdateCount,
    dataRefreshRows,
    completionData,
    todayRefreshKey,
    reportRefreshCandidates,
  } = useAppRuntimePortfolioDerivedData({
    data: {
      portfolioReadings,
      datasetPortfolioId: targetStore.getIdentity().pid,
      holdings,
      watchlist,
      sortBy,
      holdingDossiers,
      targets,
      fundamentals,
      analystReports,
      theses,
      newsEvents,
      researchHistory,
      strategyBrain,
      marketPriceCache,
      marketPriceSync,
      activePortfolioId,
      portfolioSummaries,
      portfolioSwitching,
      switchingToPortfolioId,
      viewMode,
      currentUser: OWNER_PORTFOLIO_ID,
      portfolioNotes,
      reportRefreshMeta,
      runtimeTaipeiClock,
    },
    helperFns: PORTFOLIO_DERIVED_HELPERS,
    constants: PORTFOLIO_DERIVED_CONSTANTS,
  })

  const workflowArgs = useAppRuntimeWorkflowArgs({
    state: {
      ...runtimeState,
      viewMode,
      portfolioViewMode: PORTFOLIO_VIEW_MODE,
      activePortfolioId,
      canUseCloud,
      marketPriceCache,
      refreshing,
      portfolios,
      morningNote,
      dailySnapshotStatus,
    },
    derived: {
      H,
      W,
      dossierByCode,
      totalVal,
      totalCost,
      totalPnl,
      todayTotalPnl,
      todayRetPct,
      todayPnlHasPriceData,
      todayPnlIsStale,
      retPct,
      marketPriceSync,
      todayMarketClock,
      holdingsIntegrityIssues,
      shouldTriggerPostCloseSelfHeal,
      overviewPortfolios,
      overviewTotalValue,
      overviewTotalPnl,
      overviewPnlReason,
      overviewQuoteDates,
      overviewDuplicateHoldings,
      overviewPendingItems,
      urgentCount,
      todayAlertSummary,
      winners,
      losers,
      top5,
      attentionCount,
      attentionBreakdown,
      pendingCount,
      targetUpdateCount,
      dataRefreshRows,
      todayRefreshKey,
      reportRefreshCandidates,
      renderViewMode,
      coverageState,
      watchlistRows,
      watchlistFocus,
    },
    ui: {
      tab: appUiState.tab,
      detailStockCode: appUiState.detailStockCode,
      filterType: appUiState.filterType,
      catalystFilter: appUiState.catalystFilter,
      scanQuery: appUiState.scanQuery,
      scanFilter: appUiState.scanFilter,
      sortBy: appUiState.sortBy,
      showReversal: appUiState.showReversal,
      expandedStock: appUiState.expandedStock,
      dailyExpanded: appUiState.dailyExpanded,
      researchTarget: appUiState.researchTarget,
      reviewForm: appUiState.reviewForm,
      reviewingEvent: appUiState.reviewingEvent,
      expandedNews: appUiState.expandedNews,
    },
    asyncState: {
      analyzing,
      setAnalyzing,
      analyzeStep,
      setAnalyzeStep,
      researching,
      setResearching,
    },
    actions: {
      upsertTargetReport,
      upsertFundamentalsEntry,
      updateReversal,
      updateTargetPrice,
      updateAlert,
      refreshPrices,
      upsertThesis,
      // P5 #2 / SA §6.12 — atomic event-review thesis writer.
      applyEventReviewToTheses,
      handleWatchlistUpsert,
      handleWatchlistDelete,
      cancelReview,
      switchPortfolio,
      exitOverview,
    },
    setters: {
      ...runtimeSetters,
      ...fieldSetters,
      setLastUpdate,
      setPortfolios,
      setActivePortfolioId,
      setViewMode,
      setShowReversal: appUiState.setShowReversal,
      setScanQuery: appUiState.setScanQuery,
      setScanFilter: appUiState.setScanFilter,
      setSortBy: appUiState.setSortBy,
      setExpandedStock: appUiState.setExpandedStock,
      setDetailStockCode: appUiState.setDetailStockCode,
      setFilterType: appUiState.setFilterType,
      setCatalystFilter: appUiState.setCatalystFilter,
      setDailyExpanded: appUiState.setDailyExpanded,
      setTab: appUiState.setTab,
      setExpandedNews: appUiState.setExpandedNews,
      setResearchTarget: appUiState.setResearchTarget,
      setResearchResults: appUiState.setResearchResults,
      setReviewForm: appUiState.setReviewForm,
      setReviewingEvent: appUiState.setReviewingEvent,
    },
    resources: {
      defaultNewsEvents: [],
      researchResults: appUiState.researchResults,
      stockMeta: STOCK_META,
      indColor: IND_COLOR,
      theses,
    },
    runtime: {
      flashSaved,
      requestAppConfirmation,
    },
    refs: {
      activePortfolioIdRef,
      priceSelfHealRef,
      syncPostClosePrices,
      refreshAnalystReportsRef,
      resetTradeCaptureRef,
      applyPortfolioSnapshot,
      portfolioTransitionRef,
      cloudSyncStateRef,
      livePortfolioSnapshot,
      // #1387: backup export authorizes from the same owner/daily entry as App writes,
      // and import rehydrates through the same owner reader under the import pause.
      readingsOwner,
      dailyReportWrite: runtimeState.dailyReportWrite,
      readPortfolioSnapshot,
      backupImportPause,
    },
    helpers: {
      ...APP_RUNTIME_WORKFLOW_HELPERS,
      getMarketQuotesForCodes,
    },
  })

  const {
    copyWeeklyReport,
    downloadWeeklyReportMarkdown,
    downloadWeeklyReportPdf,
    exportLocalBackup,
    importLocalBackup,
    portfolioPanelsData,
    portfolioPanelsActions,
  } = useAppRuntimeWorkflows({ ...workflowArgs, portfolioReadings })

  const triggerDataRefresh = useCallback(
    (options = {}) => refreshAnalystReportsRef.current?.({ force: true, ...options }),
    [refreshAnalystReportsRef]
  )
  const completionFocus = useCompletionFocusIntent({
    scope: completionData?.viewScope,
    portfolioId: activePortfolioId,
    tab,
    setTab,
  })
  const completionDetailsBase = buildCompletionWorkflowCue(completionData, true)
  const workflowCueBase = buildCompletionWorkflowCue(completionData)
  const workflowCue = workflowCueBase
    ? {
        ...workflowCueBase,
        viewMode: renderViewMode,
        onOpen: completionFocus.open,
        onRefresh: completionData.targetCount > 0 ? triggerDataRefresh : null,
      }
    : null

  const headerProps = useAppRuntimeHeaderProps({
    theme: {
      C,
      pc: pickHeaderPnlTone,
    },
    sync: {
      cloudSync,
      saved,
      refreshPrices,
      refreshing,
      copyWeeklyReport,
      downloadWeeklyReportMarkdown,
      downloadWeeklyReportPdf,
      exportLocalBackup,
      importLocalBackup,
      priceSyncStatusTone,
      priceSyncStatusLabel,
      priceSyncLoading,
      activePriceSyncAt,
      lastUpdate,
    },
    pnl: {
      portfolioHeadlineEnvelope,
    },
    portfolio: {
      readings: portfolioReadings,
      activePortfolioId,
      switchPortfolio,
      ready,
      portfolioSwitching,
      portfolioSummaries,
      createPortfolio,
      viewMode,
      complianceViewMode: renderViewMode,
      exitOverview,
      openOverview,
      showPortfolioManager,
      setShowPortfolioManager,
      renamePortfolio,
      deletePortfolio,
    },
    overview: {
      overviewTotalValue,
    },
    notes: {
      portfolioNotes,
      setPortfolioNotes: fieldSetters.setPortfolioNotes,
    },
    tabs: {
      urgentCount,
      holdingAlertCount,
      pendingEventsTodayCount,
      todayAlertSummary,
      analyzing,
      researching,
      tab,
      setTab,
      workflowCue,
      completionDetails: {
        ...completionDetailsBase,
        viewMode: renderViewMode,
        onOpen: completionFocus.open,
      },
    },
    dialogs: {
      portfolioEditor,
      portfolioDeleteDialog,
    },
    constants: {
      OWNER_PORTFOLIO_ID,
      PORTFOLIO_VIEW_MODE,
      OVERVIEW_VIEW_MODE,
    },
  })

  return composeAppShellFrameRuntime({
    ready,
    loadingMessage: APP_LOADING_MESSAGE,
    loadingState: bootstrapState,
    headerBoundaryCopy: APP_ERROR_BOUNDARY_COPY.header,
    headerProps,
    holdingsSync: {
      conflict: activePortfolioId === OWNER_PORTFOLIO_ID ? holdingsSyncConflict : null,
      ...holdingsSyncActions,
    },
    panelsData: composePortfolioPanelsReadingsTransport(
      {
        ...portfolioPanelsData,
        holdings: {
          ...portfolioPanelsData.holdings,
          completionData,
          completionFocusIntent: completionFocus.intent,
        },
      },
      portfolioReadings
    ),
    panelsActions: portfolioPanelsActions,
    panels: {
      viewMode,
      overviewViewMode: OVERVIEW_VIEW_MODE,
      tab,
      tabDirection: appUiState.tabDirection,
      errorBoundaryCopy: APP_ERROR_BOUNDARY_COPY,
    },
    confirmDialog: appConfirmDialog,
    closeAppConfirmDialog,
  })
}
