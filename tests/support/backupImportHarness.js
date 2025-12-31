// #1387 harness: the real readings owner, snapshot runtime (owner reader + apply), daily
// report entry, import pause and backup hook, composed the way the App composes them.
// Only the API boundary is absent; storage is whatever the test stubbed.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { usePortfolioReadingsRuntime } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import { usePortfolioSnapshotRuntime } from '../../src/hooks/usePortfolioSnapshotRuntime.js'
import { useBackupImportPause } from '../../src/hooks/useBackupImportPause.js'
import { useDailyReportState } from '../../src/hooks/useDailyReportState.js'
import { useLocalBackupWorkflow } from '../../src/hooks/useLocalBackupWorkflow.js'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import { usePortfolioDossierActions } from '../../src/hooks/usePortfolioDossierActions.js'
import { usePortfolioBootstrap } from '../../src/hooks/usePortfolioBootstrap.js'
import { buildHoldingPriceHints, normalizeHoldings } from '../../src/lib/holdings.js'
import {
  clonePortfolioNotes,
  ensurePortfolioRegistry,
  getPortfolioFallback,
  migrateLegacyPortfolioStorageIfNeeded,
  readSyncAt,
  savePortfolioData,
  writeSyncAt,
} from '../../src/lib/portfolioUtils.js'
import { createTargetReportStore } from '../../src/lib/targetReportMerge.js'
import { normalizeAnalysisHistoryEntries } from '../../src/lib/reportUtils.js'

const identity = (value) => value
const noDossiers = () => []
// Stable module-level stubs: hook dependencies (the owner reader, the bootstrap effect)
// must keep their identity across renders, as the App's do.
const ignore = () => {}
const loadNothing = async () => null
const saveNothing = async () => {}
const neverSynced = () => 0
const confirmAll = async () => true
export const HARNESS_PORTFOLIOS = [
  { id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' },
  { id: 'b-1', name: 'B 組合', isOwner: false, createdAt: '2026-04-01' },
]

/** @param {Record<string, any>} options created once per test, so identities stay stable */
export function useBackupImportHarness(options = {}) {
  const readings = usePortfolioReadingsRuntime()
  const owner = readings.owner
  const [ready, setReady] = useState(options.ready ?? true)
  const [activePortfolioId, setActivePortfolioId] = useState(options.initialPid || 'me')
  const activePortfolioIdRef = useRef(activePortfolioId)
  activePortfolioIdRef.current = activePortfolioId
  const [portfolios, setPortfolios] = useState(options.portfolios || HARNESS_PORTFOLIOS)
  const [viewMode, setViewMode] = useState('portfolio')
  const [holdings, setHoldings] = useState([])
  const [tradeLog, setTradeLog] = useState([])
  // The App's target authority is an external store; only race tests opt into it here.
  const [store] = useState(() => createTargetReportStore(null, options.initialPid || 'me'))
  const targetStore = options.targetStore ? store : null
  const storeTargets = useSyncExternalStore(store.subscribe, store.getState, store.getState)
  const [stateTargets, setStateTargets] = useState({})
  const targets = targetStore ? storeTargets : stateTargets
  const setTargets = targetStore ? store.setState : setStateTargets
  const [fundamentals, setFundamentals] = useState({})
  const [watchlist, setWatchlist] = useState([])
  const [analystReports, setAnalystReports] = useState({})
  const [reportRefreshMeta, setReportRefreshMeta] = useState({})
  const [holdingDossiers, setHoldingDossiers] = useState([])
  const [newsEvents, setNewsEvents] = useState([])
  const [analysisHistory, setAnalysisHistory] = useState([])
  const [reversalConditions, setReversalConditions] = useState({})
  const [strategyBrain, setStrategyBrain] = useState(null)
  const [researchHistory, setResearchHistory] = useState([])
  const [portfolioNotes, setPortfolioNotes] = useState(() => clonePortfolioNotes())
  const daily = useDailyReportState(activePortfolioIdRef)
  const [portfolioSetterRef] = useState(() => ({ current: {} }))
  portfolioSetterRef.current = { setActivePortfolioId, setViewMode }
  const [cloudSyncStateRef] = useState(() => ({ current: { enabled: false, syncedAt: 0 } }))
  const [cloudSync, setCloudSyncState] = useState(false)
  const onCloudSync = options.setCloudSync
  const setCloudSync = useCallback(
    (value) => {
      onCloudSync?.(value)
      setCloudSyncState(value)
    },
    [onCloudSync]
  )
  const [pendingEditsRef] = useState(() => ({ current: new Map() }))
  const pause = useBackupImportPause(pendingEditsRef)
  const rt = usePortfolioSnapshotRuntime({
    targetStore,
    readingsOwner: owner,
    ready,
    marketPriceCache: null,
    cloudSyncStateRef,
    portfolioSetterRef,
    // The option spy observes only the backup hook, as before; the runtime moves the state.
    setCloudSync: setCloudSyncState,
    holdings,
    tradeLog,
    targets,
    fundamentals,
    watchlist,
    analystReports,
    reportRefreshMeta,
    holdingDossiers,
    newsEvents,
    analysisHistory,
    dailyReport: daily.dailyReport,
    reversalConditions,
    strategyBrain,
    researchHistory,
    portfolioNotes,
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
    setAnalysisHistoryStatus: ignore,
    setReversalConditions,
    setStrategyBrain,
    setBrainValidation: ignore,
    setResearchHistory,
    setResearchHistoryStatus: ignore,
    setPortfolioNotes,
    setDailyReport: daily.setDailyReport,
    normalizeAnalysisHistoryEntries,
    applyMarketQuotesToHoldings: identity,
    normalizeFundamentalsStore: identity,
    normalizeWatchlist: identity,
    normalizeAnalystReportsStore: identity,
    normalizeReportRefreshMeta: identity,
    normalizeHoldingDossiers: identity,
    normalizeNewsEvents: identity,
    normalizeStrategyBrain: identity,
    normalizeBrainValidationStore: identity,
    normalizeDailyReportEntry: identity,
    clonePortfolioNotes,
    loadPortfolioSnapshot: loadNothing,
    readSyncAt: neverSynced,
    save: saveNothing,
    savePortfolioData: saveNothing,
  })
  const readPortfolioSnapshot = options.wrapReader
    ? options.wrapReader(rt.readPortfolioSnapshot, owner)
    : rt.readPortfolioSnapshot
  const backup = useLocalBackupWorkflow({
    portfolios,
    activePortfolioId,
    viewMode,
    requestConfirmation: options.requestConfirmation || confirmAll,
    applyPortfolioSnapshot: options.wrapApply
      ? options.wrapApply(rt.applyPortfolioSnapshot, owner)
      : rt.applyPortfolioSnapshot,
    portfolioTransitionRef: options.portfolioTransitionRef,
    cloudSyncStateRef,
    setPortfolios,
    setActivePortfolioId,
    setViewMode,
    setCloudSync,
    flashSaved: options.flashSaved || ignore,
    liveSnapshot: rt.livePortfolioSnapshot,
    readingsOwner: owner,
    dailyReportWrite: daily.dailyReportWrite,
    readPortfolioSnapshot,
    importPause: pause.controller,
  })
  return {
    owner,
    rt,
    backup,
    pause,
    pendingEditsRef,
    cloudSyncStateRef,
    cloudSync,
    ready,
    viewMode,
    targetStore,
    activePortfolioId,
    portfolios,
    portfolioNotes,
    analysisHistory,
    dailyReport: daily.dailyReport,
    dailyReportWrite: daily.dailyReportWrite,
    watchlist,
    holdings,
    tradeLog,
    targets,
    fundamentals,
    analystReports,
    reportRefreshMeta,
    holdingDossiers,
    newsEvents,
    reversalConditions,
    strategyBrain,
    researchHistory,
    setReady,
    setCloudSync,
    setPortfolios,
    setViewMode,
    setActivePortfolioId,
    setPortfolioNotes,
    setAnalysisHistory,
    setHoldings,
    setTradeLog,
    setTargets,
    setNewsEvents,
    setResearchHistory,
    setWatchlist,
    setStrategyBrain,
    setAnalystReports,
    setReportRefreshMeta,
    setHoldingDossiers,
    setLocalDailyReport: daily.setLocalDailyReport,
    setDailyReport: daily.setDailyReport,
  }
}

/** #1387 race harness: the base harness plus the real persistence writers and target
 * transactions, wired to the same import-pause controller the App's core passes on.
 * Like the App, writers stay off until the first load is applied: mount, load, then
 * `setReady(true)` (see `mountRaceHarness`).
 * @param {Record<string, any>} options created once per test */
export function useBackupImportRaceHarness(options = {}) {
  const base = useBackupImportHarness({ targetStore: true, ready: false, ...options })
  const [cloudSaveTimersRef] = useState(() => ({ current: {} }))
  const [holdingsSyncConflict, setHoldingsSyncConflict] = useState(null)
  const canPersistPortfolioData = base.ready && base.viewMode === 'portfolio' && !base.pause.paused
  const persistence = usePortfolioPersistence({
    targetStore: base.targetStore,
    readingsOwner: base.owner,
    activePortfolioId: base.activePortfolioId,
    canPersistPortfolioData,
    isBackupImportPaused: base.pause.controller.isPaused,
    backupImportPause: base.pause.controller,
    canUseCloud: base.viewMode === 'portfolio' && base.activePortfolioId === 'me',
    tab: options.tab || 'holdings',
    holdings: base.holdings,
    tradeLog: base.tradeLog,
    targets: base.targets,
    fundamentals: base.fundamentals,
    watchlist: base.watchlist,
    analystReports: base.analystReports,
    reportRefreshMeta: base.reportRefreshMeta,
    holdingDossiers: base.holdingDossiers,
    newsEvents: base.newsEvents,
    analysisHistory: base.analysisHistory,
    dailyReport: base.dailyReport,
    dailyReportWrite: base.dailyReportWrite,
    reversalConditions: base.reversalConditions,
    strategyBrain: base.strategyBrain,
    brainValidation: null,
    researchHistory: base.researchHistory,
    portfolioNotes: base.portfolioNotes,
    marketPriceCache: null,
    marketPriceSync: null,
    setHoldingDossiers: base.setHoldingDossiers,
    setAnalysisHistory: base.setAnalysisHistory,
    setAnalysisHistoryStatus: ignore,
    setDailyReport: base.setDailyReport,
    setResearchHistory: base.setResearchHistory,
    setResearchHistoryStatus: ignore,
    setHoldings: base.setHoldings,
    setHoldingsSyncConflict,
    notifySaved: options.flashSaved || ignore,
    cloudSyncStateRef: base.cloudSyncStateRef,
    cloudSaveTimersRef,
    normalizeHoldings: identity,
    savePortfolioData,
    buildHoldingDossiers: noDossiers,
    applyMarketQuotesToHoldings: identity,
    normalizeHoldingDossiers: identity,
    normalizeAnalysisHistoryEntries,
    normalizeDailyReportEntry: identity,
    readSyncAt,
    writeSyncAt,
  })
  const dossier = usePortfolioDossierActions({
    targetStore: base.targetStore,
    activePortfolioId: base.activePortfolioId,
    persistTargetTransaction: persistence.persistTargetTransaction,
    setHoldings: base.setHoldings,
    setTargets: base.setTargets,
    flashSaved: options.flashSaved || ignore,
  })
  return {
    ...base,
    persistence,
    dossier,
    holdingsSyncConflict,
    setHoldingsSyncConflict,
    canPersistPortfolioData,
  }
}

/** Mounts `useHarness` (the race harness or a hook built on it), loads `pid` and turns the
 * writers on, the order the App's bootstrap uses. */
export async function mountRaceHarness(renderHook, act, useHarness, options = {}, pid = 'me') {
  const hook = renderHook(() => useHarness(options))
  await act(async () => {
    await hook.result.current.rt.loadPortfolio(pid)
  })
  await act(async () => {
    hook.result.current.setReady(true)
  })
  return hook
}

const noBackfill = async () => 0
const noSeed = async () => undefined

/** #1387 boot harness: the race harness plus the real bootstrap, wired as the App's boot
 * composer wires it (raw savePortfolioData, the owner reader as loader, the same import-pause
 * controller). The bootstrap starts on mount and turns `ready` on itself.
 * Options: `backfill` (default: no patches), `savePortfolioData`, `onReady(value)`.
 * @param {Record<string, any>} options created once per test */
export function useBackupImportBootHarness(options = {}) {
  const [portfolioTransitionRef] = useState(() => ({
    current: { isHydrating: false, fromPid: 'me', toPid: 'me' },
  }))
  const race = useBackupImportRaceHarness({ ...options, portfolioTransitionRef })
  const [bootRuntimeRef] = useState(() => ({ current: null }))
  const latestHoldingsRef = useRef(race.holdings)
  useLayoutEffect(() => {
    latestHoldingsRef.current = race.holdings
  }, [race.holdings])
  const { activePortfolioId, rt, setActivePortfolioId, setReady } = race
  const onReady = options.onReady
  const setReadyObserved = useCallback(
    (value) => {
      onReady?.(value)
      setReady(value)
    },
    [onReady, setReady]
  )
  // Declared before the bootstrap so its effect sees the runtime, as in the App.
  useEffect(() => {
    bootRuntimeRef.current = {
      activePortfolioId,
      marketPriceQuotes: null,
      applyPortfolioSnapshot: rt.applyPortfolioSnapshot,
      setPortfolios: race.setPortfolios,
      setActivePortfolioId,
      setViewMode: race.setViewMode,
      portfolioTransitionRef,
      getCurrentHoldings: () => latestHoldingsRef.current,
    }
  })
  usePortfolioBootstrap({
    readingsOwner: race.owner,
    bootRuntimeRef,
    setReady: setReadyObserved,
    setBootstrapState: ignore,
    setCloudSync: race.setCloudSync,
    cloudSyncStateRef: race.cloudSyncStateRef,
    setHoldings: race.setHoldings,
    setStrategyBrain: race.setStrategyBrain,
    setNewsEvents: race.setNewsEvents,
    setAnalysisHistory: race.setAnalysisHistory,
    setAnalysisHistoryStatus: ignore,
    setDailyReport: race.setDailyReport,
    setResearchHistory: race.setResearchHistory,
    setResearchHistoryStatus: ignore,
    setHoldingsSyncConflict: race.setHoldingsSyncConflict,
    restoreTabForPortfolio: ignore,
    migrateLegacyPortfolioStorageIfNeeded,
    seedDemoinsiderIfNeeded: noSeed,
    ensurePortfolioRegistry,
    applyTradeBackfillPatchesIfNeeded: options.backfill || noBackfill,
    loadPortfolioSnapshot: rt.readPortfolioSnapshot,
    readSyncAt,
    writeSyncAt,
    normalizeHoldings,
    buildHoldingPriceHints,
    getPortfolioFallback,
    savePortfolioData: options.savePortfolioData || savePortfolioData,
    normalizeStrategyBrain: identity,
    normalizeNewsEvents: identity,
    normalizeAnalysisHistoryEntries,
    normalizeDailyReportEntry: identity,
    importPause: race.pause.controller,
  })
  return { ...race, bootRuntimeRef, portfolioTransitionRef }
}
