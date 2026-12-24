import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useAppRuntimeWorkflowArgs } from '../../src/hooks/useAppRuntimeArgs.js'
import {
  useAppBootRuntimeComposer,
  useAppLifecycleRuntimeComposer,
  usePortfolioManagementComposer,
  pickPnlTone,
  buildFundamentalDraft,
  composePortfolioDerivedDataInput,
  composeAppHeaderProps,
  composeAppShellFrameRuntime,
  composeReportRefreshWorkflowArgs,
  composeDailyAnalysisWorkflowArgs,
  composeStressTestWorkflowArgs,
  composeEventReviewWorkflowArgs,
  composeWeeklyReportClipboardArgs,
  composeTradeCaptureRuntimeArgs,
  composeResearchWorkflowArgs,
  composeLocalBackupWorkflowArgs,
  composePortfolioPanelsContextInput,
} from '../../src/hooks/useAppRuntimeComposer.js'

describe('hooks/useAppRuntimeComposer.js', () => {
  it('composes boot runtime args with shared refs and persistence setters', () => {
    const result = renderHook(() =>
      useAppBootRuntimeComposer({
        holdings: [{ code: '2330' }],
        watchlist: [{ code: '2454' }],
        newsEvents: [{ id: 'evt-1' }],
        portfoliosRef: { current: [] },
        activePortfolioIdRef: { current: 'me' },
        viewModeRef: { current: 'portfolio' },
        setHoldings: vi.fn(),
        flashSaved: vi.fn(),
        requestAppConfirmation: vi.fn(),
        ready: true,
        marketPriceCache: { prices: { 2330: { price: 980 } } },
        cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
        portfolioSetterRef: { current: { setActivePortfolioId: vi.fn(), setViewMode: vi.fn() } },
        setCloudSync: vi.fn(),
        tradeLog: [],
        targets: {},
        fundamentals: {},
        analystReports: {},
        reportRefreshMeta: {},
        holdingDossiers: {},
        analysisHistory: [],
        dailyReport: null,
        reversalConditions: {},
        strategyBrain: {},
        researchHistory: [],
        portfolioNotes: {},
        setTradeLog: vi.fn(),
        setTargets: vi.fn(),
        setFundamentals: vi.fn(),
        setWatchlist: vi.fn(),
        setAnalystReports: vi.fn(),
        setReportRefreshMeta: vi.fn(),
        setHoldingDossiers: vi.fn(),
        setNewsEvents: vi.fn(),
        setAnalysisHistory: vi.fn(),
        setReversalConditions: vi.fn(),
        setStrategyBrain: vi.fn(),
        setBrainValidation: vi.fn(),
        setResearchHistory: vi.fn(),
        setPortfolioNotes: vi.fn(),
        setDailyReport: vi.fn(),
        normalizeAnalysisHistoryEntries: vi.fn(),
        applyMarketQuotesToHoldings: vi.fn(),
        normalizeFundamentalsStore: vi.fn(),
        normalizeWatchlist: vi.fn(),
        normalizeAnalystReportsStore: vi.fn(),
        normalizeReportRefreshMeta: vi.fn(),
        normalizeHoldingDossiers: vi.fn(),
        normalizeNewsEvents: vi.fn(),
        normalizeStrategyBrain: vi.fn(),
        normalizeBrainValidationStore: vi.fn(),
        normalizeDailyReportEntry: vi.fn(),
        clonePortfolioNotes: vi.fn(),
        loadPortfolioSnapshot: vi.fn(),
        readSyncAt: vi.fn(),
        save: vi.fn(),
        savePortfolioData: vi.fn(),
      })
    )

    expect(result.result.current.marketDataArgs.holdings).toEqual([{ code: '2330' }])
    expect(result.result.current.portfolioSnapshotArgs.watchlist).toEqual([{ code: '2454' }])
  })

  it('composes portfolio management and lifecycle args with cloud flag', () => {
    const management = renderHook(() =>
      usePortfolioManagementComposer({
        ready: true,
        holdings: [{ code: '2330' }],
        newsEvents: [{ id: 'evt-1' }],
        portfolioNotes: { customNotes: 'memo' },
        marketPriceCache: { prices: {} },
        flushCurrentPortfolio: vi.fn(),
        resetTransientUiState: vi.fn(),
        loadPortfolio: vi.fn(),
        flashSaved: vi.fn(),
      })
    )

    expect(management.result.current.initialActivePortfolioId).toBe('me')
    expect(management.result.current.initialViewMode).toBe('portfolio')

    const lifecycle = renderHook(() =>
      useAppLifecycleRuntimeComposer({
        ready: true,
        activePortfolioId: 'me',
        viewMode: 'portfolio',
        portfolioSwitching: false,
        portfolios: [{ id: 'me' }],
        setPortfolios: vi.fn(),
        setActivePortfolioId: vi.fn(),
        setViewMode: vi.fn(),
        activePortfolioIdRef: { current: 'me' },
        viewModeRef: { current: 'portfolio' },
        portfoliosRef: { current: [{ id: 'me' }] },
        portfolioSetterRef: { current: {} },
        bootRuntimeRef: { current: null },
        marketPriceCache: { marketDate: '2026-07-22', prices: {} },
        marketPriceSync: {},
        holdings: [],
        tradeLog: [],
        targets: {},
        fundamentals: {},
        watchlist: [],
        analystReports: {},
        reportRefreshMeta: {},
        holdingDossiers: {},
        newsEvents: [],
        analysisHistory: [],
        dailyReport: null,
        reversalConditions: {},
        strategyBrain: {},
        brainValidation: {},
        researchHistory: [],
        portfolioNotes: {},
        tab: 'holdings',
        cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
        cloudSaveTimersRef: { current: {} },
        applyPortfolioSnapshot: vi.fn(),
        portfolioTransitionRef: { current: { isHydrating: false } },
        setReady: vi.fn(),
        setCloudSync: vi.fn(),
        setHoldings: vi.fn(),
        setTargets: vi.fn(),
        setFundamentals: vi.fn(),
        setWatchlist: vi.fn(),
        setHoldingDossiers: vi.fn(),
        setAnalysisHistory: vi.fn(),
        setReversalConditions: vi.fn(),
        setStrategyBrain: vi.fn(),
        setNewsEvents: vi.fn(),
        setDailyReport: vi.fn(),
        setResearchHistory: vi.fn(),
        setReviewingEvent: vi.fn(),
        setReviewForm: vi.fn(),
        flashSaved: vi.fn(),
        createDefaultReviewForm: vi.fn(),
        migrateLegacyPortfolioStorageIfNeeded: vi.fn(),
        seedDemoinsiderIfNeeded: vi.fn(),
        ensurePortfolioRegistry: vi.fn(),
        applyTradeBackfillPatchesIfNeeded: vi.fn(),
        loadPortfolioSnapshot: vi.fn(),
        readSyncAt: vi.fn(),
        writeSyncAt: vi.fn(),
        normalizeHoldings: vi.fn(),
        buildHoldingPriceHints: vi.fn(),
        getPortfolioFallback: vi.fn(),
        savePortfolioData: vi.fn(),
        buildHoldingDossiers: vi.fn(),
        applyMarketQuotesToHoldings: vi.fn(),
        normalizeHoldingDossiers: vi.fn(),
        normalizeAnalysisHistoryEntries: vi.fn(),
        normalizeStrategyBrain: vi.fn(),
        normalizeNewsEvents: vi.fn(),
        normalizeDailyReportEntry: vi.fn(),
        toSlashDate: vi.fn(),
        getMarketQuotesForCodes: vi.fn(),
        getEventStockCodes: vi.fn(),
        parseSlashDate: vi.fn(),
        appendPriceHistory: vi.fn(),
      })
    )

    expect(lifecycle.result.current.canUseCloud).toBe(true)
    expect(lifecycle.result.current.portfolioPersistenceArgs.activePortfolioId).toBe('me')
    expect(lifecycle.result.current.eventLifecycleArgs.tab).toBeUndefined()
    expect(lifecycle.result.current.eventLifecycleArgs.marketPriceDate).toBe('2026-07-22')
  })

  it('builds helper/runtime view composers for app shell wiring', () => {
    expect(pickPnlTone(null, { textMute: '#999', up: '#0f0', down: '#f00' })).toBe('#999')
    expect(pickPnlTone(1, { textMute: '#999', up: '#0f0', down: '#f00' })).toBe('#0f0')
    expect(buildFundamentalDraft({ conviction: 'mid' }, { conviction: 'high' })).toEqual({
      conviction: 'high',
    })

    const derivedInput = composePortfolioDerivedDataInput({
      data: {
        holdings: [],
        watchlist: [],
        sortBy: 'pnl',
        holdingDossiers: [],
        targets: {},
        fundamentals: {},
        analystReports: {},
        newsEvents: [],
        researchHistory: [],
        strategyBrain: {},
        marketPriceCache: null,
        marketPriceSync: null,
        activePortfolioId: 'me',
        portfolioSummaries: [],
        viewMode: 'portfolio',
        portfolioNotes: {},
        reportRefreshMeta: {},
      },
      helperFns: {
        normalizeHoldingDossiers: vi.fn(),
        buildHoldingDossiers: vi.fn(),
        getHoldingMarketValue: vi.fn(),
        getHoldingCostBasis: vi.fn(),
        getHoldingUnrealizedPnl: vi.fn(),
        getHoldingReturnPct: vi.fn(),
        applyMarketQuotesToHoldings: vi.fn(),
        clonePortfolioNotes: vi.fn(),
        normalizeNewsEvents: vi.fn(),
        getEventStockCodes: vi.fn(),
        isClosedEvent: vi.fn(),
        parseFlexibleDate: vi.fn(),
        todayStorageDate: vi.fn(),
        formatDateToStorageDate: vi.fn(),
        getTaipeiClock: vi.fn(),
        parseStoredDate: vi.fn(),
        readStorageValue: vi.fn(),
        pfKey: vi.fn(),
        getPortfolioFallback: vi.fn(),
      },
      constants: {
        OWNER_PORTFOLIO_ID: 'me',
        PORTFOLIO_VIEW_MODE: 'portfolio',
        OVERVIEW_VIEW_MODE: 'overview',
        POST_CLOSE_SYNC_MINUTES: 10,
        STOCK_META: {},
        C: {},
      },
    })

    expect(derivedInput.constants.PORTFOLIO_VIEW_MODE).toBe('portfolio')
    expect(typeof derivedInput.helpers.todayStorageDate).toBe('function')

    const headerProps = composeAppHeaderProps({
      theme: { C: { bg: '#fff' }, pc: vi.fn() },
      sync: {
        cloudSync: true,
        saved: '',
        refreshPrices: vi.fn(),
        refreshing: false,
        copyWeeklyReport: vi.fn(),
        downloadWeeklyReportMarkdown: vi.fn(),
        exportLocalBackup: vi.fn(),
        backupFileInputRef: { current: null },
        importLocalBackup: vi.fn(),
        priceSyncStatusTone: 'ok',
        priceSyncStatusLabel: '同步中',
        activePriceSyncAt: null,
        lastUpdate: null,
      },
      pnl: { displayedTotalPnl: 10, displayedRetPct: 2.5 },
      portfolio: {
        activePortfolioId: 'me',
        switchPortfolio: vi.fn(),
        ready: true,
        portfolioSwitching: false,
        portfolioSummaries: [],
        createPortfolio: vi.fn(),
        viewMode: 'portfolio',
        exitOverview: vi.fn(),
        openOverview: vi.fn(),
        showPortfolioManager: false,
        setShowPortfolioManager: vi.fn(),
        renamePortfolio: vi.fn(),
        deletePortfolio: vi.fn(),
      },
      overview: { overviewTotalValue: 123 },
      notes: { portfolioNotes: {}, setPortfolioNotes: vi.fn() },
      tabs: {
        urgentCount: 0,
        todayAlertSummary: '',
        portfolioTabs: [],
        tab: 'holdings',
        setTab: vi.fn(),
        workflowCue: {
          label: '先處理待驗證事件，再決定動作',
          reason: '先看事件，再接收盤分析。',
          targetTab: 'events',
          actionLabel: '前往事件',
        },
      },
      dialogs: { portfolioEditor: null, portfolioDeleteDialog: null },
      constants: {
        OWNER_PORTFOLIO_ID: 'me',
        PORTFOLIO_VIEW_MODE: 'portfolio',
        OVERVIEW_VIEW_MODE: 'overview',
      },
    })

    const runtime = composeAppShellFrameRuntime({
      ready: true,
      loadingMessage: '載入中',
      loadingState: { phase: 'ready', title: 'ok', detail: 'done' },
      headerBoundaryCopy: { title: 't', description: 'd' },
      headerProps,
      panelsData: { a: 1 },
      panelsActions: { b: 2 },
      panels: {
        viewMode: 'portfolio',
        overviewViewMode: 'overview',
        tab: 'holdings',
        errorBoundaryCopy: {},
      },
      confirmDialog: {
        open: true,
        title: 'x',
        message: 'y',
        confirmLabel: 'ok',
        cancelLabel: 'cancel',
        tone: 'normal',
      },
      closeAppConfirmDialog: vi.fn(),
    })

    expect(runtime.headerProps).toBe(headerProps)
    expect(runtime.loadingState.title).toBe('ok')
    expect(runtime.panelsProps.tab).toBe('holdings')
    expect(runtime.confirmDialogProps.open).toBe(true)
    expect(runtime.headerProps.workflowCue?.targetTab).toBe('events')
  })

  it('FG1: useAppRuntimeWorkflowArgs threads the shared activePortfolioIdRef into the workflow refs bucket', () => {
    // Codex #753 R5: the composer-only identity test does not cover the useAppRuntimeArgs hop —
    // deleting the `activePortfolioIdRef: refs.activePortfolioIdRef` line at useAppRuntimeArgs.js:~217
    // (the refs bucket that feeds useAppRuntimeWorkflows) still passed. This asserts that PRODUCTION
    // hop (useAppRuntime.js:389 calls useAppRuntimeWorkflowArgs) preserves the ref by identity.
    const sharedRef = { current: 'me' }
    const out = useAppRuntimeWorkflowArgs({
      state: {},
      derived: {},
      ui: {},
      asyncState: {},
      actions: {},
      setters: {},
      resources: {},
      runtime: { flashSaved: vi.fn(), requestAppConfirmation: vi.fn() },
      refs: { activePortfolioIdRef: sharedRef },
      helpers: {},
    })
    expect(out.refs.activePortfolioIdRef).toBe(sharedRef)
  })

  it('FG1 (Codex #753 R7): useAppRuntime lists activePortfolioIdRef in the workflow-input refs bucket', () => {
    // The :515 CALLER hop — the refs bucket useAppRuntime passes into useAppRuntimeWorkflowArgs — must
    // include activePortfolioIdRef. Deleting that single line leaves the full hooks suite green while
    // silently dropping the shared ref in production (the daily hook falls back to a local commit-time
    // ref, reopening the FG1 enqueue-before-commit window — Codex verified 606/606 stay green). Rendering
    // the whole root app hook (16 composed hooks, no props) is disproportionate; this structural wiring
    // contract catches that specific deletion cheaply.
    const here = dirname(fileURLToPath(import.meta.url))
    const src = readFileSync(join(here, '../../src/hooks/useAppRuntime.js'), 'utf8')
    const callIdx = src.indexOf('useAppRuntimeWorkflowArgs({')
    expect(callIdx).toBeGreaterThan(-1)
    const refsIdx = src.indexOf('refs: {', callIdx)
    const refsBlock = src.slice(refsIdx, src.indexOf('},', refsIdx))
    expect(refsBlock).toContain('activePortfolioIdRef')
  })

  it('#1387 wiring: owner, daily entry, owner reader and import pause cross the workflow refs adapter by identity', () => {
    const refs = {
      readingsOwner: { owner: true },
      dailyReportWrite: { value: null, portfolioId: 'me', source: 'local' },
      readPortfolioSnapshot: async () => null,
      backupImportPause: { isPaused: () => false },
    }
    const out = useAppRuntimeWorkflowArgs({
      state: {},
      derived: {},
      ui: {},
      asyncState: {},
      actions: {},
      setters: {},
      resources: {},
      runtime: { flashSaved: vi.fn(), requestAppConfirmation: vi.fn() },
      refs,
      helpers: {},
    })
    for (const key of Object.keys(refs)) expect(out.refs[key], key).toBe(refs[key])

    // Caller hops the adapter test cannot see: core return → useAppRuntime refs bucket →
    // workflows → backup runtime → backup hook. Deleting any one line leaves hooks green.
    const here = dirname(fileURLToPath(import.meta.url))
    const read = (file) => readFileSync(join(here, '../../src/hooks', file), 'utf8')
    const blockAfter = (src, marker, end = '\n  })') => {
      const start = src.indexOf(marker)
      expect(start, marker).toBeGreaterThan(-1)
      return src.slice(start, src.indexOf(end, start))
    }
    const core = read('useAppRuntimeCoreLifecycle.js')
    const coreReturn = core.slice(core.lastIndexOf('  return {'))
    expect(coreReturn).toContain('readPortfolioSnapshot,')
    expect(coreReturn).toContain('backupImportPause,')
    const runtime = read('useAppRuntime.js')
    const coreDestructure = blockAfter(
      runtime,
      '  const {\n    portfolioReadings,',
      '} = useAppRuntimeCoreLifecycle'
    )
    for (const name of ['readingsOwner,', 'readPortfolioSnapshot,', 'backupImportPause,'])
      expect(coreDestructure, name).toContain(name)
    const workflowRefs = blockAfter(runtime, 'refs: {\n      activePortfolioIdRef,')
    for (const name of [
      'readingsOwner,',
      'dailyReportWrite: runtimeState.dailyReportWrite,',
      'readPortfolioSnapshot,',
      'backupImportPause,',
    ])
      expect(workflowRefs, name).toContain(name)
    const workflows = read('useAppRuntimeWorkflows.js')
    const backupCall = blockAfter(workflows, 'useAppLocalBackupRuntime({', '\n  })')
    for (const name of [
      'readingsOwner,',
      'dailyReportWrite,',
      'readPortfolioSnapshot,',
      'backupImportPause,',
    ])
      expect(backupCall, name).toContain(name)
    const backupRuntime = read('useAppLocalBackupRuntime.js')
    for (const name of [
      'readingsOwner,',
      'dailyReportWrite,',
      'readPortfolioSnapshot,',
      'importPause: backupImportPause,',
    ])
      expect(backupRuntime, name).toContain(name)
  })

  it('#1387 wiring: the import pause turns canPersistPortfolioData off and forwards the write-time check', () => {
    const isBackupImportPaused = () => true
    const backupImportPause = { isPaused: isBackupImportPaused }
    const args = {
      ready: true,
      activePortfolioId: 'me',
      viewMode: 'portfolio',
      portfolioSwitching: false,
      isBackupImportPaused,
      backupImportPause,
    }
    const paused = useAppLifecycleRuntimeComposer({ ...args, backupImportPaused: true })
    expect(paused.portfolioPersistenceArgs.canPersistPortfolioData).toBe(false)
    expect(paused.portfolioPersistenceArgs.isBackupImportPaused).toBe(isBackupImportPaused)
    // K2 (M-W2): persistence epochs read the same controller instance the core created.
    expect(paused.portfolioPersistenceArgs.backupImportPause).toBe(backupImportPause)
    // K3 (M-W1): the bootstrap captures its epoch from that same instance.
    expect(paused.portfolioBootstrapArgs.importPause).toBe(backupImportPause)
    const running = useAppLifecycleRuntimeComposer({ ...args, backupImportPaused: false })
    expect(running.portfolioPersistenceArgs.canPersistPortfolioData).toBe(true)
    const core = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '../../src/hooks/useAppRuntimeCoreLifecycle.js'
      ),
      'utf8'
    )
    const lifecycleCall = core.slice(core.indexOf('useAppLifecycleRuntimeComposer({'))
    expect(lifecycleCall.slice(0, 400)).toContain('backupImportPaused,')
    expect(lifecycleCall.slice(0, 400)).toContain(
      'isBackupImportPaused: backupImportPause.isPaused,'
    )
    expect(lifecycleCall.slice(0, 400)).toContain('    backupImportPause,\n')
  })

  it('#1387 wiring: workflows that capture pre-import values read the core import pause', () => {
    const importPause = { captureEpoch: () => 0, isEpochCurrent: () => true }
    // K4 (M-W3): the allowlist adapter keeps the controller by identity.
    expect(composeDailyAnalysisWorkflowArgs({ importPause }).importPause).toBe(importPause)
    const workflows = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '../../src/hooks/useAppRuntimeWorkflows.js'),
      'utf8'
    )
    // The call's own arguments only: up to its closing line (`  )` or `  })`).
    const callArgs = (runtime) => {
      const start = workflows.indexOf(`${runtime}(`)
      expect(start, runtime).toBeGreaterThan(-1)
      const end = workflows.slice(start).search(/\n {2}\}?\)/)
      expect(end, runtime).toBeGreaterThan(-1)
      return workflows.slice(start, start + end)
    }
    expect(callArgs('useAppDailyAnalysisRuntime')).toContain('importPause: backupImportPause,')
    // K5 (M-W4): the three user-started async actions read the same controller.
    expect(composeEventReviewWorkflowArgs({ importPause }).importPause).toBe(importPause)
    expect(composeTradeCaptureRuntimeArgs({ importPause }).importPause).toBe(importPause)
    expect(composeResearchWorkflowArgs({ importPause }).importPause).toBe(importPause)
    for (const runtime of [
      'useAppEventReviewRuntime',
      'useAppTradeRuntime',
      'useAppResearchRuntime',
    ])
      expect(callArgs(runtime), runtime).toContain('importPause: backupImportPause,')
  })

  it('composes workflow args and panel context input payloads', () => {
    const flashSaved = vi.fn()
    const setTab = vi.fn()
    // FG1 (Codex #753 R4): the shared activePortfolioIdRef must survive the daily-workflow composer by
    // OBJECT IDENTITY — else the daily hook falls back to a local commit-time ref and the enqueue-
    // before-commit cross-write window reopens in production.
    const sharedActivePortfolioIdRef = { current: 'me' }

    const refreshArgs = composeReportRefreshWorkflowArgs({
      holdings: [],
      dossierByCode: new Map(),
      analystReports: {},
      reportRefreshMeta: {},
      reportRefreshCandidates: [],
      todayRefreshKey: '2026-03-30',
      upsertTargetReport: vi.fn(),
      upsertFundamentalsEntry: vi.fn(),
      setAnalystReports: vi.fn(),
      setReportRefreshMeta: vi.fn(),
      flashSaved,
      toSlashDate: vi.fn(),
    })

    const dailyArgs = composeDailyAnalysisWorkflowArgs({
      analyzing: false,
      setAnalyzing: vi.fn(),
      setAnalyzeStep: vi.fn(),
      holdings: [],
      losers: [],
      newsEvents: [],
      defaultNewsEvents: [],
      analysisHistory: [],
      strategyBrain: {},
      portfolioNotes: {},
      reversalConditions: {},
      reportRefreshMeta: {},
      todayRefreshKey: '2026-03-30',
      dossierByCode: new Map(),
      activePortfolioId: 'me',
      activePortfolioIdRef: sharedActivePortfolioIdRef,
      canUseCloud: true,
      getMarketQuotesForCodes: vi.fn(),
      resolveHoldingPrice: vi.fn(),
      getHoldingUnrealizedPnl: vi.fn(),
      getHoldingReturnPct: vi.fn(),
      buildDailyHoldingDossierContext: vi.fn(),
      formatPortfolioNotesContext: vi.fn(),
      formatBrainChecklistsForPrompt: vi.fn(),
      formatBrainRulesForValidationPrompt: vi.fn(),
      normalizeStrategyBrain: vi.fn(),
      createEmptyBrainAudit: vi.fn(),
      ensureBrainAuditCoverage: vi.fn(),
      enforceTaiwanHardGatesOnBrainAudit: vi.fn(),
      mergeBrainWithAuditLifecycle: vi.fn(),
      appendBrainValidationCases: vi.fn(),
      normalizeHoldings: vi.fn(),
      isClosedEvent: vi.fn(),
      toSlashDate: vi.fn(),
      setDailyReport: vi.fn(),
      setAnalysisHistory: vi.fn(),
      setStrategyBrain: vi.fn(),
      setBrainValidation: vi.fn(),
      setHoldings: vi.fn(),
      setLastUpdate: vi.fn(),
      flashSaved,
    })

    const stressArgs = composeStressTestWorkflowArgs({
      stressTesting: false,
      analyzing: false,
      setStressTesting: vi.fn(),
      setAnalyzeStep: vi.fn(),
      holdings: [],
      dossierByCode: new Map(),
      getMarketQuotesForCodes: vi.fn(),
      resolveHoldingPrice: vi.fn(),
      getHoldingUnrealizedPnl: vi.fn(),
      getHoldingReturnPct: vi.fn(),
      buildDailyHoldingDossierContext: vi.fn(),
      toSlashDate: vi.fn(),
      setStressResult: vi.fn(),
    })

    const reviewArgs = composeEventReviewWorkflowArgs({
      newsEvents: [],
      defaultNewsEvents: [],
      reviewForm: {},
      setNewsEvents: vi.fn(),
      setReviewingEvent: vi.fn(),
      setReviewForm: vi.fn(),
      flashSaved,
      activePortfolioId: 'me',
      portfolios: [],
      strategyBrain: {},
      portfolioNotes: {},
      dossierByCode: new Map(),
      setStrategyBrain: vi.fn(),
      setBrainValidation: vi.fn(),
      toSlashDate: vi.fn(),
    })

    const weeklyArgs = composeWeeklyReportClipboardArgs({
      holdings: [],
      watchlist: [],
      analysisHistory: [],
      newsEvents: [],
      strategyBrain: {},
      totalCost: 0,
      totalVal: 0,
      totalPnl: 0,
      retPct: 0,
      isClosedEvent: vi.fn(),
      resolveHoldingPrice: vi.fn(),
      getHoldingUnrealizedPnl: vi.fn(),
      getHoldingReturnPct: vi.fn(),
      brainRuleSummary: vi.fn(),
      flashSaved,
    })

    const tradeArgs = composeTradeCaptureRuntimeArgs({
      holdings: null,
      tradeLog: null,
      marketQuotes: null,
      setHoldings: vi.fn(),
      setTradeLog: vi.fn(),
      upsertTargetReport: vi.fn(),
      upsertFundamentalsEntry: vi.fn(),
      applyTradeEntryToHoldings: vi.fn(),
      createDefaultFundamentalDraft: vi.fn(),
      toSlashDate: vi.fn(),
      flashSaved,
      setTab,
    })

    const researchArgs = composeResearchWorkflowArgs({
      researching: false,
      setResearching: vi.fn(),
      setResearchTarget: vi.fn(),
      holdings: [],
      dossierByCode: new Map(),
      stockMeta: {},
      strategyBrain: {},
      portfolioNotes: {},
      canUseCloud: true,
      newsEvents: [],
      analysisHistory: [],
      resolveHoldingPrice: vi.fn(),
      getHoldingUnrealizedPnl: vi.fn(),
      getHoldingReturnPct: vi.fn(),
      setResearchResults: vi.fn(),
      setResearchHistory: vi.fn(),
      setStrategyBrain: vi.fn(),
      flashSaved,
      enrichResearchToDossier: vi.fn(),
      mergeBrainPreservingCoachLessons: vi.fn(),
    })

    const backupArgs = composeLocalBackupWorkflowArgs({
      portfolios: [],
      activePortfolioId: 'me',
      viewMode: 'portfolio',
      marketQuotes: null,
      requestAppConfirmation: vi.fn(),
      applyPortfolioSnapshot: vi.fn(),
      setPortfolios: vi.fn(),
      setActivePortfolioId: vi.fn(),
      setViewMode: vi.fn(),
      setCloudSync: vi.fn(),
      flashSaved,
    })

    const panelsInput = composePortfolioPanelsContextInput({
      data: {
        activePortfolioId: 'me',
        overviewPortfolios: [],
        overviewTotalValue: 0,
        overviewTotalPnl: 0,
        overviewDuplicateHoldings: [],
        overviewPendingItems: [],
        holdings: [],
        totalVal: 0,
        totalCost: 0,
        winners: [],
        losers: [],
        top5: [],
        holdingsIntegrityIssues: [],
        filteredEvents: [],
        morningNote: '',
        dailyReport: null,
        newsEvents: [],
        strategyBrain: {},
        dataRefreshRows: [],
        researchHistory: [],
        tradeLog: [],
      },
      ui: {
        showReversal: false,
        reversalConditions: {},
        reviewingEvent: null,
        attentionCount: 0,
        pendingCount: 0,
        targetUpdateCount: 0,
        scanQuery: '',
        scanFilter: '',
        sortBy: 'pnl',
        expandedStock: null,
        detailStockCode: '2330',
        watchlistFocus: '',
        watchlistRows: [],
        filterType: 'all',
        catalystFilter: '全部',
        dailyExpanded: false,
        researchTarget: '',
        reviewForm: {},
        expandedNews: null,
      },
      asyncState: {
        analyzing: false,
        analyzeStep: '',
        stressResult: null,
        stressTesting: false,
        researching: false,
        reportRefreshing: false,
        reportRefreshStatus: '',
        enrichingResearchCode: null,
        proposalActionId: null,
        proposalActionType: null,
      },
      resources: {
        researchResults: null,
        stockMeta: {},
        indColor: {},
        tradeCapture: {},
        createDefaultReviewForm: vi.fn(),
      },
      controls: {
        exitOverview: vi.fn(),
        switchPortfolio: vi.fn(),
        setShowReversal: vi.fn(),
        setReviewingEvent: vi.fn(),
        updateReversal: vi.fn(),
        setScanQuery: vi.fn(),
        setScanFilter: vi.fn(),
        setSortBy: vi.fn(),
        setExpandedStock: vi.fn(),
        setDetailStockCode: vi.fn(),
        setFilterType: vi.fn(),
        setCatalystFilter: vi.fn(),
        setDailyExpanded: vi.fn(),
        setStressResult: vi.fn(),
        setTab: vi.fn(),
        setExpandedNews: vi.fn(),
        setResearchResults: vi.fn(),
        setReviewForm: vi.fn(),
      },
      actions: {
        updateTargetPrice: vi.fn(),
        updateAlert: vi.fn(),
        handleWatchlistUpsert: vi.fn(),
        handleWatchlistDelete: vi.fn(),
        formatEventStockOutcomeLine: vi.fn(),
        runDailyAnalysis: vi.fn(),
        runStressTest: vi.fn(),
        refreshAnalystReports: vi.fn(),
        runResearch: vi.fn(),
        enrichResearchToDossier: vi.fn(),
        applyBrainProposal: vi.fn(),
        discardBrainProposal: vi.fn(),
        submitReview: vi.fn(),
        cancelReview: vi.fn(),
      },
    })

    expect(refreshArgs.flashSaved).toBe(flashSaved)
    expect(dailyArgs.notifySaved).toBe(flashSaved)
    // FG1: shared ref threads through by identity (production daily hook reads the synchronously-
    // updated app ref, not a local commit-time fallback).
    expect(dailyArgs.activePortfolioIdRef).toBe(sharedActivePortfolioIdRef)
    expect(stressArgs.setStressResult).toBeTypeOf('function')
    expect(reviewArgs.activePortfolioId).toBe('me')
    expect(weeklyArgs.brainRuleSummary).toBeTypeOf('function')
    expect(tradeArgs.holdings).toEqual([])
    expect(researchArgs.notifySaved).toBe(flashSaved)
    expect(backupArgs.requestConfirmation).toBeTypeOf('function')
    expect(panelsInput.activePortfolioId).toBe('me')
    expect(panelsInput.detailStockCode).toBe('2330')

    tradeArgs.afterSubmit({ remainingUploads: 0 })
    expect(setTab).toHaveBeenCalledWith('holdings')
  })
})

describe('QD header shadow isolation', () => {
  it('isolates envelope while retaining exact legacy display values', () => {
    const envelope = { money: null, percent: null, asOf: null, state: 'incomplete' }
    const props = composeAppHeaderProps({
      theme: {},
      sync: {},
      pnl: { displayedTotalPnl: 12, displayedRetPct: 3, portfolioHeadlineEnvelope: envelope },
      portfolio: {},
      overview: {},
      notes: {},
      tabs: {},
      dialogs: {},
      constants: {},
    })
    expect(props.shadow.portfolioHeadlineEnvelope).toBe(envelope)
    expect(props.displayedTotalPnl).toBe(12)
    expect(props.displayedRetPct).toBe(3)
    expect(props.portfolioHeadlineEnvelope).toBe(envelope)
  })
})

describe('composePortfolioPanelsContextInput clock forwarding', () => {
  it('threads data.todayMarketClock into the panels context composer input', () => {
    const todayMarketClock = { marketDate: '2026-12-29', minutes: 600, isWeekend: false }
    const input = composePortfolioPanelsContextInput({
      data: { todayMarketClock },
      ui: {},
      asyncState: {},
      resources: {},
      controls: {},
      actions: {},
    })
    expect(input.todayMarketClock).toBe(todayMarketClock)
  })
})
