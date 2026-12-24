// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const captured = vi.hoisted(() => ({
  derivedInputs: [],
  silentSyncInputs: [],
  workflowArgsInputs: [],
}))

vi.mock('../../src/lib/holdingCompletion.js', () => ({
  buildCompletionWorkflowCue: vi.fn(() => null),
}))
vi.mock('../../src/hooks/useCompletionFocusIntent.js', () => ({
  useCompletionFocusIntent: vi.fn(() => ({ intent: null, open: vi.fn() })),
}))
vi.mock('../../src/hooks/useAppRuntimeComposer.panels.js', () => ({
  composePortfolioPanelsReadingsTransport: vi.fn((data) => data),
}))
vi.mock('../../src/hooks/useAppConfirmationDialog.js', () => ({
  useAppConfirmationDialog: vi.fn(() => ({
    appConfirmDialog: null,
    requestAppConfirmation: vi.fn(),
    closeAppConfirmDialog: vi.fn(),
  })),
}))
vi.mock('../../src/hooks/useSavedToast.js', () => ({
  useSavedToast: vi.fn(() => ({ saved: '', flashSaved: vi.fn() })),
}))
vi.mock('../../src/hooks/useAppShellUiState.js', () => ({
  useAppShellUiState: vi.fn(() => ({
    tab: 'holdings',
    tabDirection: 0,
    setTab: vi.fn(),
    restoreTabForPortfolio: vi.fn(),
    sortBy: 'value',
    setReviewingEvent: vi.fn(),
    setReviewForm: vi.fn(),
    resetTransientUiState: vi.fn(),
    detailStockCode: null,
    filterType: 'all',
    catalystFilter: '全部',
    scanQuery: '',
    scanFilter: '',
    showReversal: false,
    expandedStock: null,
    dailyExpanded: false,
    researchTarget: '',
    reviewForm: {},
    reviewingEvent: null,
    expandedNews: null,
    researchResults: null,
    setShowReversal: vi.fn(),
    setScanQuery: vi.fn(),
    setScanFilter: vi.fn(),
    setSortBy: vi.fn(),
    setExpandedStock: vi.fn(),
    setDetailStockCode: vi.fn(),
    setFilterType: vi.fn(),
    setCatalystFilter: vi.fn(),
    setDailyExpanded: vi.fn(),
    setExpandedNews: vi.fn(),
    setResearchTarget: vi.fn(),
    setResearchResults: vi.fn(),
  })),
}))
vi.mock('../../src/hooks/useCanonicalLocalhostRedirect.js', () => ({
  useCanonicalLocalhostRedirect: vi.fn(),
}))
vi.mock('../../src/hooks/useAppRuntimeComposer.js', () => ({
  pickPnlTone: vi.fn(() => '#000'),
  composeAppShellFrameRuntime: vi.fn((frame) => frame),
}))
vi.mock('../../src/hooks/usePortfolioThesisRuntime.js', () => ({
  usePortfolioThesisRuntime: vi.fn(() => ({
    theses: [],
    upsertThesis: vi.fn(),
    applyEventReviewToTheses: vi.fn(),
  })),
}))
vi.mock('../../src/hooks/useAppRuntimeWorkflows.js', () => ({
  useAppRuntimeWorkflows: vi.fn(() => ({
    copyWeeklyReport: vi.fn(),
    downloadWeeklyReportMarkdown: vi.fn(),
    downloadWeeklyReportPdf: vi.fn(),
    exportLocalBackup: vi.fn(),
    importLocalBackup: vi.fn(),
    portfolioPanelsData: { holdings: {} },
    portfolioPanelsActions: {},
  })),
}))
vi.mock('../../src/hooks/usePostCloseSilentSync.js', () => ({
  usePostCloseSilentSync: vi.fn((input) => {
    captured.silentSyncInputs.push(input)
  }),
}))
vi.mock('../../src/hooks/useDailySnapshotStatus.js', () => ({
  useDailySnapshotStatus: vi.fn(() => null),
}))
vi.mock('../../src/hooks/useMorningNoteRuntime.js', () => ({
  useMorningNoteRuntime: vi.fn(() => null),
}))
vi.mock('../../src/hooks/useAppRuntimeCoreLifecycle.js', () => ({
  useAppRuntimeCoreLifecycle: vi.fn(() => ({
    portfolioReadings: null,
    readingsOwner: null,
    fieldSetters: { setPortfolioNotes: vi.fn() },
    marketPriceCache: null,
    marketPriceSync: null,
    lastUpdate: '',
    setLastUpdate: vi.fn(),
    refreshing: false,
    priceSyncStatusLabel: '',
    priceSyncLoading: false,
    priceSyncStatusTone: 'neutral',
    activePriceSyncAt: null,
    refreshPrices: vi.fn(),
    syncPostClosePrices: vi.fn(),
    getMarketQuotesForCodes: vi.fn(),
    priceSelfHealRef: { current: null },
    applyPortfolioSnapshot: vi.fn(),
    readPortfolioSnapshot: vi.fn(),
    backupImportPause: false,
    livePortfolioSnapshot: {},
    portfolios: [{ id: 'me', name: '測試投組' }],
    setPortfolios: vi.fn(),
    activePortfolioId: 'me',
    setActivePortfolioId: vi.fn(),
    viewMode: 'portfolio',
    setViewMode: vi.fn(),
    portfolioSwitching: false,
    showPortfolioManager: false,
    setShowPortfolioManager: vi.fn(),
    portfolioTransitionRef: { current: null },
    portfolioSummaries: [{ id: 'me', name: '測試投組' }],
    createPortfolio: vi.fn(),
    renamePortfolio: vi.fn(),
    deletePortfolio: vi.fn(),
    portfolioEditor: null,
    portfolioDeleteDialog: null,
    switchPortfolio: vi.fn(),
    openOverview: vi.fn(),
    exitOverview: vi.fn(),
    canUseCloud: false,
    holdingsSyncActions: {},
    updateTargetPrice: vi.fn(),
    updateAlert: vi.fn(),
    upsertTargetReport: vi.fn(),
    upsertFundamentalsEntry: vi.fn(),
    handleWatchlistUpsert: vi.fn(),
    handleWatchlistDelete: vi.fn(),
    updateReversal: vi.fn(),
    cancelReview: vi.fn(),
  })),
}))
vi.mock('../../src/hooks/useAppRuntimeArgs.js', () => ({
  useAppRuntimeCoreArgs: vi.fn((args) => args),
  useAppRuntimeWorkflowArgs: vi.fn((args) => {
    captured.workflowArgsInputs.push(args)
    return args
  }),
}))
vi.mock('../../src/hooks/useAppRuntimePortfolioDerivedData.js', () => ({
  useAppRuntimePortfolioDerivedData: vi.fn((input) => {
    captured.derivedInputs.push(input)
    return {
      H: [],
      W: [],
      dossierByCode: new Map(),
      totalVal: 104000,
      totalCost: 100000,
      totalPnl: 4000,
      todayTotalPnl: 2000,
      todayRetPct: 1.96,
      todayPnlHasPriceData: true,
      todayPnlIsStale: false,
      retPct: 4,
      todayMarketClock: input?.data?.runtimeTaipeiClock || null,
      holdingsIntegrityIssues: [],
      shouldTriggerPostCloseSelfHeal: false,
      overviewPortfolios: [],
      overviewTotalValue: 0,
      overviewTotalPnl: 0,
      portfolioHeadlineEnvelope: null,
      displayedTotalPnl: 4000,
      displayedRetPct: 4,
      overviewDuplicateHoldings: [],
      overviewPendingItems: [],
      urgentCount: 0,
      holdingAlertCount: 0,
      pendingEventsTodayCount: 0,
      todayAlertSummary: '',
      viewMode: 'retail',
      coverageState: null,
      watchlistRows: [],
      watchlistFocus: null,
      top5: [],
      winners: [],
      losers: [],
      attentionCount: 0,
      pendingCount: 0,
      targetUpdateCount: 0,
      dataRefreshRows: [],
      completionData: null,
      todayRefreshKey: input?.data?.runtimeTaipeiClock?.marketDate || null,
      reportRefreshCandidates: [],
    }
  }),
}))
vi.mock('../../src/hooks/useAppRuntimeHeaderProps.js', () => ({
  useAppRuntimeHeaderProps: vi.fn(() => ({})),
}))
vi.mock('../../src/hooks/useAppRuntimeState.js', () => ({
  useAppRuntimeState: vi.fn(() => ({
    ready: true,
    bootstrapState: null,
    holdings: [],
    targets: {},
    fundamentals: {},
    watchlist: [],
    analystReports: {},
    reportRefreshMeta: {},
    holdingDossiers: [],
    analyzing: false,
    setAnalyzing: vi.fn(),
    analyzeStep: '',
    setAnalyzeStep: vi.fn(),
    newsEvents: [],
    strategyBrain: null,
    portfolioNotes: {},
    cloudSync: false,
    holdingsSyncConflict: null,
    researching: false,
    setResearching: vi.fn(),
    researchHistory: [],
    runtimeState: { ready: true, dailyReportWrite: null },
    runtimeSetters: {},
    refs: {
      targetStore: { getIdentity: () => ({ pid: 'me' }) },
      cloudSaveTimersRef: { current: {} },
      cloudSyncStateRef: { current: null },
      portfolioSetterRef: { current: null },
      portfoliosRef: { current: [] },
      activePortfolioIdRef: { current: 'me' },
      viewModeRef: { current: 'portfolio' },
      bootRuntimeRef: { current: null },
      refreshAnalystReportsRef: { current: null },
      resetTradeCaptureRef: { current: null },
    },
  })),
}))
vi.mock('../../src/hooks/useAppRuntimeHelperCatalog.js', () => ({
  APP_RUNTIME_CORE_LIFECYCLE_HELPERS: {},
  APP_RUNTIME_WORKFLOW_HELPERS: {},
}))
vi.mock('../../src/lib/portfolioRealtimeSync.js', () => ({
  broadcastAnalysisStatusSync: vi.fn(),
  subscribePortfolioRealtimeSync: vi.fn(() => () => {}),
}))

import { useAppRuntime } from '../../src/hooks/useAppRuntime.js'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  captured.derivedInputs.length = 0
  captured.silentSyncInputs.length = 0
  captured.workflowArgsInputs.length = 0
})

describe('hooks/useAppRuntime clock wake, day rollover sync, and todayRetPct wiring', () => {
  it('refreshes runtimeTaipeiClock immediately on visibilitychange and focus without waiting for the interval', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-29T10:00:00+08:00'))
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    })

    renderHook(() => useAppRuntime())

    expect(captured.derivedInputs.at(-1)?.data?.runtimeTaipeiClock).toMatchObject({
      marketDate: '2026-12-29',
      minutes: 600,
    })
    expect(captured.silentSyncInputs.at(-1)?.marketDate).toBe('2026-12-29')
    expect(captured.workflowArgsInputs.at(-1)?.derived?.todayRetPct).toBe(1.96)

    // Wake via visibilitychange without advancing timers.
    vi.setSystemTime(new Date('2026-12-29T13:35:00+08:00'))
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })

    expect(captured.derivedInputs.at(-1)?.data?.runtimeTaipeiClock).toMatchObject({
      marketDate: '2026-12-29',
      minutes: 815,
    })

    // Roll over to next day via window focus without advancing timers.
    vi.setSystemTime(new Date('2026-12-30T09:05:00+08:00'))
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })

    expect(captured.derivedInputs.at(-1)?.data?.runtimeTaipeiClock).toMatchObject({
      marketDate: '2026-12-30',
      minutes: 545,
    })
    expect(captured.silentSyncInputs.at(-1)?.marketDate).toBe('2026-12-30')
  })
})
