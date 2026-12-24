import { readFieldOutcome } from '../lib/portfolioReadings.js'
import { getEncryptedPortfolioFieldKey } from '../lib/localStorageCrypto.js'
import { PORTFOLIO_ALIAS_TO_SUFFIX } from '../constants.js'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import {
  usePortfolioReadingsRuntime,
  composePortfolioReadingsTransport,
  PORTFOLIO_READING_FIELDS,
  projectReadingStatus,
} from './usePortfolioReadingsRuntime.js'
import { resolveRuntimeDailyReportOutcome } from '../lib/dailyReportRuntimeSelection.js'
import { OWNER_PORTFOLIO_ID, PORTFOLIO_VIEW_MODE } from '../constants.js'
import { usePortfolioManagement } from './usePortfolioManagement.js'
import { usePortfolioBootstrap } from './usePortfolioBootstrap.js'
import { usePortfolioPersistence } from './usePortfolioPersistence.js'
import { usePortfolioDossierActions } from './usePortfolioDossierActions.js'
import { useWatchlistActions } from './useWatchlistActions.js'
import { useTransientUiActions } from './useTransientUiActions.js'
import { useAppRuntimeSyncRefs } from './useAppRuntimeSyncRefs.js'
import { useAutoEventCalendar } from './useAutoEventCalendar.js'
import { useDeferredAutoEventsFetch } from './useDeferredAutoEventsFetch.js'
import { useWatchlistStorageSync } from './useWatchlistStorageSync.js'
import { usePortfolioListsSync } from './usePortfolioListsSync.js'
import {
  useAppBootRuntimeComposer,
  useAppLifecycleRuntimeComposer,
  usePortfolioManagementComposer,
} from './useAppRuntimeComposer.js'
import { usePortfolioSnapshotRuntime } from './usePortfolioSnapshotRuntime.js'
import { useBackupImportPause } from './useBackupImportPause.js'
import { useEventLifecycleSync } from './useEventLifecycleSync.js'
import { useMarketData } from './useMarketData.js'

export function useAppRuntimeCoreLifecycle({ state, setters, ui, runtime, refs, helpers }) {
  const readings = usePortfolioReadingsRuntime()
  const readingsOwner = readings.owner
  const pendingEditsRef = useRef(new Map())
  const { paused: backupImportPaused, controller: backupImportPause } =
    useBackupImportPause(pendingEditsRef)
  useLayoutEffect(() => {
    for (const [key, pending] of pendingEditsRef.current) {
      if (!pending.computed) continue
      pendingEditsRef.current.delete(key)
      readingsOwner.finishEdit(pending.token, pending.value)
    }
  }, [state, readings, readingsOwner])
  const {
    ready,
    holdings,
    watchlist,
    newsEvents,
    tradeLog,
    targets,
    fundamentals,
    analystReports,
    reportRefreshMeta,
    holdingDossiers,
    analysisHistory,
    dailyReport,
    reversalConditions,
    strategyBrain,
    brainValidation,
    researchHistory,
    portfolioNotes,
    cloudSync,
    tab,
  } = state

  const {
    setReady,
    setBootstrapState,
    setCloudSync,
    setHoldingsSyncConflict,
    setHoldings,
    setTradeLog,
    setTargets,
    setFundamentals,
    setWatchlist,
    setAnalystReports,
    setReportRefreshMeta,
    setHoldingDossiers,
    setNewsEvents,
    setAnalysisHistory,
    setAnalysisHistoryStatus,
    setReversalConditions,
    setStrategyBrain,
    setBrainValidation,
    setResearchHistory,
    setResearchHistoryStatus,
    setPortfolioNotes,
    setDailyReport,
  } = setters

  const { restoreTabForPortfolio, resetTransientUiState, setReviewingEvent, setReviewForm } = ui
  const { flashSaved, requestAppConfirmation, runtimeTaipeiClock = null } = runtime
  const {
    targetStore,
    activePortfolioIdRef,
    viewModeRef,
    portfoliosRef,
    portfolioSetterRef,
    bootRuntimeRef,
    cloudSyncStateRef,
    cloudSaveTimersRef,
  } = refs

  const fieldSetters = useMemo(
    () =>
      Object.fromEntries(
        PORTFOLIO_READING_FIELDS.map((field) => {
          const key = `set${field[0].toUpperCase()}${field.slice(1)}`
          return [
            key,
            (update) => {
              const pid = activePortfolioIdRef.current
              if (!pid) return setters[key](update)
              const token = readingsOwner.reserveEdit(pid, field)
              const pending = { token, computed: false, value: undefined }
              pendingEditsRef.current.set(`${pid}:${field}`, pending)
              setters[key]((previous) => {
                const value = typeof update === 'function' ? update(previous) : update
                // Capture only the pure updater result; owner publication happens
                // after commit, so StrictMode replay never mutates authority.
                pending.value = value
                pending.computed = true
                return value
              })
              readingsOwner.publish()
            },
          ]
        })
      ),
    [readingsOwner, setters, activePortfolioIdRef, pendingEditsRef]
  )
  const {
    createDefaultReviewForm,
    migrateLegacyPortfolioStorageIfNeeded,
    seedDemoinsiderIfNeeded,
    ensurePortfolioRegistry,
    applyTradeBackfillPatchesIfNeeded,
    loadPortfolioSnapshot,
    readSyncAt,
    writeSyncAt,
    normalizeHoldings,
    buildHoldingPriceHints,
    getPortfolioFallback,
    savePortfolioData,
    buildHoldingDossiers,
    applyMarketQuotesToHoldings,
    normalizeHoldingDossiers,
    normalizeAnalysisHistoryEntries,
    normalizeStrategyBrain,
    normalizeNewsEvents,
    normalizeDailyReportEntry,
    normalizeBrainValidationStore,
    normalizeFundamentalsStore,
    normalizeWatchlist,
    normalizeAnalystReportsStore,
    normalizeReportRefreshMeta,
    clonePortfolioNotes,
    save,
    toSlashDate,
    getEventStockCodes,
    parseSlashDate,
    appendPriceHistory,
  } = helpers

  const { marketDataArgs, portfolioSnapshotArgs } = useAppBootRuntimeComposer({
    readingsOwner,
    holdings,
    watchlist,
    newsEvents,
    portfoliosRef,
    activePortfolioIdRef,
    viewModeRef,
    setHoldings,
    flashSaved,
    requestAppConfirmation,
    ready,
    marketPriceCache: null,
    cloudSyncStateRef,
    portfolioSetterRef,
    setCloudSync,
    tradeLog,
    targets,
    fundamentals,
    analystReports,
    reportRefreshMeta,
    holdingDossiers,
    analysisHistory,
    dailyReport,
    reversalConditions,
    strategyBrain,
    researchHistory,
    portfolioNotes,
    setTradeLog,
    setTargets,
    setFundamentals,
    setWatchlist,
    setAnalystReports,
    setReportRefreshMeta,
    setHoldingDossiers,
    setNewsEvents,
    setAnalysisHistory,
    setAnalysisHistoryStatus,
    setReversalConditions,
    setStrategyBrain,
    setBrainValidation,
    setResearchHistory,
    setResearchHistoryStatus,
    setPortfolioNotes,
    setDailyReport,
    normalizeAnalysisHistoryEntries,
    applyMarketQuotesToHoldings,
    normalizeFundamentalsStore,
    normalizeWatchlist,
    normalizeAnalystReportsStore,
    normalizeReportRefreshMeta,
    normalizeHoldingDossiers,
    normalizeNewsEvents,
    normalizeStrategyBrain,
    normalizeBrainValidationStore,
    normalizeDailyReportEntry,
    clonePortfolioNotes,
    loadPortfolioSnapshot,
    readSyncAt,
    save,
    savePortfolioData,
  })

  const marketRuntime = useMarketData(marketDataArgs)
  const {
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
  } = marketRuntime

  const {
    applyPortfolioSnapshot,
    flushCurrentPortfolio,
    livePortfolioSnapshot,
    loadPortfolio,
    readPortfolioSnapshot,
  } = usePortfolioSnapshotRuntime({
    targetStore,
    ...portfolioSnapshotArgs,
    marketPriceCache,
  })

  const portfolioManagementArgs = usePortfolioManagementComposer({
    portfolioReadings: readings,
    ready,
    ownerPortfolioId: OWNER_PORTFOLIO_ID,
    portfolioViewMode: PORTFOLIO_VIEW_MODE,
    holdings,
    newsEvents,
    portfolioNotes,
    marketPriceCache,
    marketPriceSync,
    runtimeTaipeiClock,
    flushCurrentPortfolio,
    restoreTabForPortfolio,
    resetTransientUiState,
    loadPortfolio,
    flashSaved,
  })

  const {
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
  } = usePortfolioManagement(portfolioManagementArgs)

  const {
    canUseCloud,
    runtimeSyncRefsArgs,
    portfolioBootstrapArgs,
    portfolioPersistenceArgs,
    dossierActionArgs,
    watchlistActionsArgs,
    transientUiArgs,
    eventLifecycleArgs,
  } = useAppLifecycleRuntimeComposer({
    readingsOwner,
    backupImportPaused,
    isBackupImportPaused: backupImportPause.isPaused,
    backupImportPause,
    ready,
    ownerPortfolioId: OWNER_PORTFOLIO_ID,
    portfolioViewMode: PORTFOLIO_VIEW_MODE,
    holdings,
    newsEvents,
    portfolioNotes,
    marketPriceCache,
    flashSaved,
    restoreTabForPortfolio,
    activePortfolioId,
    viewMode,
    portfolios,
    setPortfolios,
    setActivePortfolioId,
    setViewMode,
    portfolioSwitching,
    tradeLog,
    targets,
    fundamentals,
    watchlist,
    analystReports,
    reportRefreshMeta,
    holdingDossiers,
    analysisHistory,
    dailyReport,
    reversalConditions,
    strategyBrain,
    brainValidation,
    researchHistory,
    marketPriceSync,
    tab,
    cloudSyncStateRef,
    cloudSaveTimersRef,
    activePortfolioIdRef,
    viewModeRef,
    portfoliosRef,
    portfolioSetterRef,
    bootRuntimeRef,
    applyPortfolioSnapshot,
    portfolioTransitionRef,
    getMarketQuotesForCodes,
    normalizeHoldings,
    savePortfolioData,
    buildHoldingDossiers,
    applyMarketQuotesToHoldings,
    normalizeHoldingDossiers,
    normalizeAnalysisHistoryEntries,
    readSyncAt,
    writeSyncAt,
    setReady,
    setBootstrapState,
    setCloudSync,
    setHoldingsSyncConflict,
    setHoldingDossiers,
    setAnalysisHistory,
    setAnalysisHistoryStatus,
    setResearchHistory,
    setResearchHistoryStatus,
    setTargets,
    setFundamentals,
    setWatchlist,
    setReviewingEvent,
    setReviewForm,
    createDefaultReviewForm,
    migrateLegacyPortfolioStorageIfNeeded,
    seedDemoinsiderIfNeeded,
    ensurePortfolioRegistry,
    applyTradeBackfillPatchesIfNeeded,
    loadPortfolioSnapshot: readPortfolioSnapshot,
    buildHoldingPriceHints,
    getPortfolioFallback,
    setStrategyBrain,
    setNewsEvents,
    setDailyReport,
    normalizeStrategyBrain,
    normalizeNewsEvents,
    normalizeDailyReportEntry,
    setHoldings,
    setReversalConditions,
    toSlashDate,
    getEventStockCodes,
    parseSlashDate,
    appendPriceHistory,
  })

  useEffect(() => {
    for (const portfolio of portfolios) {
      if (!readingsOwner.getSnapshot().byPortfolio[portfolio.id]) {
        readingsOwner.load(portfolio.id, { reason: 'overview', foreground: false }).catch(() => {})
      }
    }
  }, [portfolios, readingsOwner])
  useEffect(() => {
    const handleStorage = async (event) => {
      const pid = Object.keys(readingsOwner.getSnapshot().byPortfolio).find((id) =>
        PORTFOLIO_READING_FIELDS.some((field) => {
          const key = `pf-${id}-${PORTFOLIO_ALIAS_TO_SUFFIX[field]}`
          return event.key === key || event.key === getEncryptedPortfolioFieldKey(key)
        })
      )
      if (!pid) return
      const field = PORTFOLIO_READING_FIELDS.find((name) => {
        const key = `pf-${pid}-${PORTFOLIO_ALIAS_TO_SUFFIX[name]}`
        return event.key === key || event.key === getEncryptedPortfolioFieldKey(key)
      })
      if (pid === activePortfolioIdRef.current && field === 'analysisHistory') return
      const foreground = pid === activePortfolioIdRef.current
      const token = readingsOwner.begin(pid, [field], {
        foreground,
        activatePortfolio: false,
        reason: 'realtime-storage',
      })
      const outcome = await readFieldOutcome({ portfolioId: pid, field })
      if (!readingsOwner.settle(token, { [field]: outcome }, { projectionKind: 'external' })) return
      if (foreground && outcome.status === 'confirmed') {
        const key = `set${field[0].toUpperCase()}${field.slice(1)}`
        setters[key](readingsOwner.getPortfolio(pid).legacy[field])
      }
    }
    window.addEventListener('storage', handleStorage)
    return () => window.removeEventListener('storage', handleStorage)
  }, [readingsOwner, activePortfolioIdRef, setters])

  const priceEvidence = marketRuntime?.priceEvidence
  const priceRead = marketRuntime?.priceRead
  const serverToday = marketPriceSync?.serverToday
  const portfolioReadings = useMemo(() => {
    const readonlyReadings = {
      activePortfolioId: readings.activePortfolioId,
      byPortfolio: readings.byPortfolio,
      fields: readings.fields,
      effectiveHoldings: readings.effectiveHoldings,
      dataVersion: readings.dataVersion,
      cohort: readings.cohort,
    }
    return composePortfolioReadingsTransport(
      {
        ...readonlyReadings,
        dailyReport: resolveRuntimeDailyReportOutcome(readings.fields.analysisHistory, {
          serverToday,
          requireRowTodayPnl: true,
        }),
      },
      { priceEvidence, priceRead }
    )
  }, [readings, priceEvidence, priceRead, serverToday])

  useAppRuntimeSyncRefs(runtimeSyncRefsArgs)
  usePortfolioBootstrap(portfolioBootstrapArgs)
  const holdingsSyncActions = usePortfolioPersistence({
    ...portfolioPersistenceArgs,
    cloudSync,
    targetStore,
    dailyReportWrite: state.dailyReportWrite,
  })
  const analysisHistoryReading = readings.byPortfolio[activePortfolioId]?.fields.analysisHistory
  const researchHistoryReading = readings.byPortfolio[activePortfolioId]?.fields.researchHistory
  useEffect(() => {
    // A rejected reply has no setter callback. Project the owner's terminal
    // attempt too, so an edit/navigation cannot leave legacy status loading.
    const fields = readingsOwner.getPortfolio(activePortfolioId).fields
    for (const [field, setStatus] of [
      ['analysisHistory', setAnalysisHistoryStatus],
      ['researchHistory', setResearchHistoryStatus],
    ]) {
      if (!fields[field] || !setStatus) continue
      const projected = projectReadingStatus(fields[field])
      setStatus((previous) =>
        previous?.status === projected.status && previous?.message === projected.message
          ? previous
          : projected
      )
    }
  }, [
    activePortfolioId,
    analysisHistoryReading,
    researchHistoryReading,
    readingsOwner,
    setAnalysisHistoryStatus,
    setResearchHistoryStatus,
  ])
  useWatchlistStorageSync({
    portfolioId: activePortfolioId,
    enabled: ready && viewMode === PORTFOLIO_VIEW_MODE && !portfolioSwitching,
    onWatchlistSync: setWatchlist,
  })
  usePortfolioListsSync({
    ready: ready && !portfolioSwitching,
    viewMode,
    activePortfolioId,
    activePortfolioIdRef,
    isBackupImportPaused: backupImportPause.isPaused,
    readingsOwner,
    setWatchlist,
    setTradeLog,
  })

  // 自動事件行事曆：boot 完成後載入公共事件（FOMC、央行、財報季、除權息）
  // Item 5 defer logic lives in `useDeferredAutoEventsFetch` so the
  // scheduling contract (idle + guaranteed fallback + idempotence) can be
  // unit-tested in isolation.
  const { fetchAutoEvents } = useAutoEventCalendar({ setNewsEvents, activePortfolioId })
  useDeferredAutoEventsFetch({
    ready,
    holdings,
    fetchAutoEvents,
    activePortfolioId,
    cloudSettled: cloudSync,
  })

  const { updateTargetPrice, updateAlert, upsertTargetReport, upsertFundamentalsEntry } =
    usePortfolioDossierActions({
      ...dossierActionArgs,
      targetStore,
      activePortfolioId,
      persistTargetTransaction: holdingsSyncActions.persistTargetTransaction,
      setHoldings: fieldSetters.setHoldings,
    })
  const { upsertWatchlist: handleWatchlistUpsert, removeWatchlist: handleWatchlistDelete } =
    useWatchlistActions(watchlistActionsArgs)
  const { updateReversal, cancelReview } = useTransientUiActions(transientUiArgs)
  useEventLifecycleSync(eventLifecycleArgs)

  return {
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
  }
}
