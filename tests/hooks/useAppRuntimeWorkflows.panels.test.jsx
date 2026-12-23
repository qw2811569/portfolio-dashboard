// @ts-check
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const captured = vi.hoisted(() => ({
  panelsArgs: [],
  dailyArgs: [],
}))

const hpiCalls = vi.hoisted(() => [])
vi.mock('../../src/hooks/useHoldingsPriceIndex.js', () => ({
  useHoldingsPriceIndex: vi.fn((portfolioId) => {
    hpiCalls.push(portfolioId)
    return { status: 'ready', data: { portfolioId }, error: null, marker: `hpi:${portfolioId}` }
  }),
}))

vi.mock('../../src/hooks/useAppReportRuntime.js', () => ({
  useAppReportRuntime: vi.fn(() => ({
    reportRefreshing: false,
    reportRefreshStatus: '',
    enrichingResearchCode: null,
    refreshAnalystReports: vi.fn(),
    enrichResearchToDossier: vi.fn(),
  })),
}))

vi.mock('../../src/hooks/useAppDailyAnalysisRuntime.js', () => ({
  useAppDailyAnalysisRuntime: vi.fn((workflowArgs) => {
    captured.dailyArgs.push(workflowArgs)
    return {
      runDailyAnalysis: vi.fn(),
      maybeAutoConfirmDailyReport: vi.fn(),
    }
  }),
}))

vi.mock('../../src/hooks/useAppStressTestRuntime.js', () => ({
  useAppStressTestRuntime: vi.fn(() => ({
    stressTesting: false,
    stressResult: null,
    setStressResult: vi.fn(),
    runStressTest: vi.fn(),
  })),
}))

vi.mock('../../src/hooks/useAppEventReviewRuntime.js', () => ({
  useAppEventReviewRuntime: vi.fn(() => ({
    submitReview: vi.fn(),
  })),
}))

vi.mock('../../src/hooks/useAppWeeklyReportRuntime.js', () => ({
  useAppWeeklyReportRuntime: vi.fn(() => ({
    copyWeeklyReport: vi.fn(),
    downloadWeeklyReportMarkdown: vi.fn(),
    downloadWeeklyReportPdf: vi.fn(),
  })),
}))

vi.mock('../../src/hooks/useAppTradeRuntime.js', () => ({
  useAppTradeRuntime: vi.fn(() => ({})),
}))

vi.mock('../../src/hooks/useAppResearchRuntime.js', () => ({
  useAppResearchRuntime: vi.fn(() => ({
    runResearch: vi.fn(),
    applyBrainProposal: vi.fn(),
    discardBrainProposal: vi.fn(),
    proposalActionId: null,
    proposalActionType: null,
  })),
}))

vi.mock('../../src/hooks/useAppLocalBackupRuntime.js', () => ({
  useAppLocalBackupRuntime: vi.fn(() => ({
    backupFileInputRef: { current: null },
    exportLocalBackup: vi.fn(),
    importLocalBackup: vi.fn(),
  })),
}))

vi.mock('../../src/hooks/useAppPanelsRuntime.js', () => ({
  useAppPanelsRuntime: vi.fn((args) => {
    captured.panelsArgs.push(args)
    return {
      portfolioPanelsData: { holdings: {}, daily: {} },
      portfolioPanelsActions: {},
    }
  }),
}))

function makeWorkflowProps(overrides = {}) {
  const dailyReport = {
    id: 'daily-2026-06-18-pending',
    date: '2026/06/18',
    analysisStatus: 'pending',
    changes: [],
  }
  const analysisHistory = [
    {
      id: 'daily-2026-06-17-confirmed',
      date: '2026/06/17',
      analysisStatus: 'succeeded',
      finmindDataCount: 1,
      changes: [{ code: '1503', todayPnl: 108, changePct: 1.2 }],
    },
  ]
  return {
    state: {
      ready: true,
      viewMode: 'portfolio',
      portfolioViewMode: 'portfolio',
      activePortfolioId: 'me',
      canUseCloud: false,
      holdings: [],
      tradeLog: [],
      marketPriceCache: null,
      newsEvents: [],
      analysisHistory,
      analysisHistoryStatus: { status: 'ready', message: '' },
      strategyBrain: null,
      portfolioNotes: {},
      reversalConditions: {},
      reportRefreshMeta: {},
      researchHistory: [],
      researchHistoryStatus: { status: 'ready', message: '' },
      analystReports: [],
      portfolios: [],
      morningNote: null,
      dailySnapshotStatus: null,
      dailyReport,
      refreshing: false,
    },
    derived: {
      todayMarketClock: null,
      shouldTriggerPostCloseSelfHeal: false,
      todayRefreshKey: '2026-06-18',
      dossierByCode: new Map(),
      H: [],
      W: [],
      totalCost: 0,
      totalVal: 0,
      totalPnl: 0,
      todayTotalPnl: 0,
      todayPnlHasPriceData: false,
      todayPnlIsStale: false,
      retPct: 0,
      marketPriceSync: null,
      overviewPortfolios: [],
      overviewTotalValue: 0,
      overviewTotalPnl: 0,
      overviewDuplicateHoldings: [],
      overviewPendingItems: [],
      urgentCount: 0,
      todayAlertSummary: '',
      winners: [],
      losers: [],
      top5: [],
      holdingsIntegrityIssues: [],
      attentionCount: 0,
      attentionSummary: '',
      pendingCount: 0,
      targetUpdateCount: 0,
      dataRefreshRows: [],
      reportRefreshCandidates: [],
      watchlistFocus: null,
      watchlistRows: [],
      renderViewMode: 'retail',
    },
    ui: {
      tab: 'holdings',
      detailStockCode: null,
      filterType: 'all',
      catalystFilter: '全部',
      scanQuery: '',
      scanFilter: '',
      sortBy: 'pnl',
      showReversal: false,
      expandedStock: null,
      dailyExpanded: false,
      researchTarget: '',
      reviewForm: {},
      reviewingEvent: null,
      expandedNews: null,
    },
    asyncState: {
      analyzing: false,
      setAnalyzing: vi.fn(),
      analyzeStep: '',
      setAnalyzeStep: vi.fn(),
      researching: false,
      setResearching: vi.fn(),
    },
    actions: {
      upsertTargetReport: vi.fn(),
      upsertFundamentalsEntry: vi.fn(),
      updateReversal: vi.fn(),
      updateTargetPrice: vi.fn(),
      updateAlert: vi.fn(),
      refreshPrices: vi.fn(),
      upsertThesis: vi.fn(),
      applyEventReviewToTheses: vi.fn(),
      handleWatchlistUpsert: vi.fn(),
      handleWatchlistDelete: vi.fn(),
      cancelReview: vi.fn(),
      switchPortfolio: vi.fn(),
      exitOverview: vi.fn(),
    },
    setters: {
      setResearchTarget: vi.fn(),
      setResearchResults: vi.fn(),
      setReviewForm: vi.fn(),
      setReviewingEvent: vi.fn(),
      setAnalystReports: vi.fn(),
      setReportRefreshMeta: vi.fn(),
      setNewsEvents: vi.fn(),
      setStrategyBrain: vi.fn(),
      setBrainValidation: vi.fn(),
      setDailyReport: vi.fn(),
      setAnalysisHistory: vi.fn(),
      setHoldings: vi.fn(),
      setLastUpdate: vi.fn(),
      setTradeLog: vi.fn(),
      setResearchHistory: vi.fn(),
      setPortfolios: vi.fn(),
      setActivePortfolioId: vi.fn(),
      setViewMode: vi.fn(),
      setCloudSync: vi.fn(),
      setShowReversal: vi.fn(),
      setScanQuery: vi.fn(),
      setScanFilter: vi.fn(),
      setSortBy: vi.fn(),
      setExpandedStock: vi.fn(),
      setDetailStockCode: vi.fn(),
      setFilterType: vi.fn(),
      setCatalystFilter: vi.fn(),
      setDailyExpanded: vi.fn(),
      setTab: vi.fn(),
      setExpandedNews: vi.fn(),
    },
    resources: {
      defaultNewsEvents: [],
      researchResults: null,
      stockMeta: {},
      indColor: {},
    },
    runtime: {
      flashSaved: vi.fn(),
      requestAppConfirmation: vi.fn(),
    },
    refs: {
      activePortfolioIdRef: { current: 'me' },
      priceSelfHealRef: { current: null },
      syncPostClosePrices: vi.fn(),
      refreshAnalystReportsRef: { current: null },
      resetTradeCaptureRef: { current: null },
      applyPortfolioSnapshot: vi.fn(),
      portfolioTransitionRef: { current: null },
      cloudSyncStateRef: { current: null },
      livePortfolioSnapshot: {},
    },
    helpers: {
      formatEventStockOutcomeLine: vi.fn(() => ''),
      isClosedEvent: vi.fn(() => false),
      resolveHoldingPrice: vi.fn(),
      getHoldingUnrealizedPnl: vi.fn(),
      getHoldingReturnPct: vi.fn(),
      getMarketQuotesForCodes: vi.fn(),
      buildDailyHoldingDossierContext: vi.fn(),
      formatPortfolioNotesContext: vi.fn(),
      formatBrainChecklistsForPrompt: vi.fn(),
      formatBrainRulesForValidationPrompt: vi.fn(),
      normalizeStrategyBrain: vi.fn((value) => value),
      createEmptyBrainAudit: vi.fn(() => ({})),
      ensureBrainAuditCoverage: vi.fn((value) => value),
      enforceTaiwanHardGatesOnBrainAudit: vi.fn((value) => value),
      mergeBrainWithAuditLifecycle: vi.fn((_raw, current) => current),
      appendBrainValidationCases: vi.fn((value) => value),
      normalizeHoldings: vi.fn((value) => value),
      applyTradeEntryToHoldings: vi.fn((value) => value),
      createDefaultFundamentalDraft: vi.fn(() => ({})),
      toSlashDate: vi.fn(() => '2026/06/18'),
      createDefaultReviewForm: vi.fn(() => ({})),
    },
    ...overrides,
  }
}

describe('hooks/useAppRuntimeWorkflows panels data', () => {
  it('passes analysisHistory with raw dailyReport into the canonical AppPanels runtime', async () => {
    const { useAppRuntimeWorkflows } = await import('../../src/hooks/useAppRuntimeWorkflows.js')
    const props = makeWorkflowProps()

    renderHook(() => useAppRuntimeWorkflows(props))

    const latestArgs = captured.panelsArgs.at(-1)
    expect(latestArgs?.data.dailyReport).toBe(props.state.dailyReport)
    expect(latestArgs?.data.analysisHistory).toBe(props.state.analysisHistory)
    expect(latestArgs?.data.analysisHistoryStatus).toBe(props.state.analysisHistoryStatus)
    expect(latestArgs?.data.todayTradingDay).toBe(props.derived.todayRefreshKey)
  })

  it.each(['me', '9990'])(
    'HPI: calls useHoldingsPriceIndex with activePortfolioId %s and hands that state to the panels',
    async (portfolioId) => {
      const { useAppRuntimeWorkflows } = await import('../../src/hooks/useAppRuntimeWorkflows.js')
      const props = makeWorkflowProps()
      props.state.activePortfolioId = portfolioId
      hpiCalls.length = 0

      renderHook(() => useAppRuntimeWorkflows(props))

      expect(hpiCalls.length).toBeGreaterThan(0)
      expect(new Set(hpiCalls)).toEqual(new Set([portfolioId]))
      expect(captured.panelsArgs.at(-1)?.data.holdingsPriceIndexState?.marker).toBe(
        `hpi:${portfolioId}`
      )
    }
  )

  it('FG1 (Codex #753 R6): passes the shared activePortfolioIdRef into useAppDailyAnalysisRuntime', async () => {
    // Covers the useAppRuntimeWorkflows consumer hop (the daily inline object's
    // `activePortfolioIdRef: refs.activePortfolioIdRef`). Deleting that line lets the daily hook fall
    // back to a local commit-time ref, silently reopening the enqueue-before-commit cross-write window.
    captured.dailyArgs.length = 0
    const { useAppRuntimeWorkflows } = await import('../../src/hooks/useAppRuntimeWorkflows.js')
    const props = makeWorkflowProps()

    renderHook(() => useAppRuntimeWorkflows(props))

    expect(captured.dailyArgs.at(-1)?.activePortfolioIdRef).toBe(props.refs.activePortfolioIdRef)
  })

  it('forwards todayMarketClock and todayRetPct from derived into useAppPanelsRuntime data', async () => {
    captured.panelsArgs.length = 0
    const { useAppRuntimeWorkflows } = await import('../../src/hooks/useAppRuntimeWorkflows.js')
    const clock = { marketDate: '2026-12-29', minutes: 600, isWeekend: false }
    const props = makeWorkflowProps()
    props.derived.todayMarketClock = clock
    props.derived.todayRetPct = 1.96

    renderHook(() => useAppRuntimeWorkflows(props))

    const latestData = captured.panelsArgs.at(-1)?.data
    expect(latestData?.todayMarketClock).toBe(clock)
    expect(latestData?.todayRetPct).toBe(1.96)
  })
})
