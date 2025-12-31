import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useAppDailyAnalysisRuntime } from '../../src/hooks/useAppDailyAnalysisRuntime.js'
import { useAppPanelsRuntime } from '../../src/hooks/useAppPanelsRuntime.js'
import { useAppWeeklyReportRuntime } from '../../src/hooks/useAppWeeklyReportRuntime.js'
import { useAppLocalBackupRuntime } from '../../src/hooks/useAppLocalBackupRuntime.js'
import { useAppStressTestRuntime } from '../../src/hooks/useAppStressTestRuntime.js'
import { useAppTradeRuntime } from '../../src/hooks/useAppTradeRuntime.js'

describe('hooks/app workflow runtimes', () => {
  it('wraps the daily-analysis workflow behind a dedicated runtime slice', () => {
    const refreshAnalystReportsRef = { current: vi.fn() }

    const { result } = renderHook(() =>
      useAppDailyAnalysisRuntime(
        {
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
          todayRefreshKey: '2026-03-31',
          dossierByCode: new Map(),
          activePortfolioId: 'me',
          canUseCloud: false,
          getMarketQuotesForCodes: vi.fn(),
          resolveHoldingPrice: vi.fn(),
          getHoldingUnrealizedPnl: vi.fn(),
          getHoldingReturnPct: vi.fn(),
          buildDailyHoldingDossierContext: vi.fn(),
          formatPortfolioNotesContext: vi.fn(),
          formatBrainChecklistsForPrompt: vi.fn(),
          formatBrainRulesForValidationPrompt: vi.fn(),
          normalizeStrategyBrain: vi.fn((value) => value),
          createEmptyBrainAudit: vi.fn(() => ({})),
          ensureBrainAuditCoverage: vi.fn((value) => value),
          enforceTaiwanHardGatesOnBrainAudit: vi.fn((value) => value),
          mergeBrainWithAuditLifecycle: vi.fn((_raw, current) => current),
          appendBrainValidationCases: vi.fn((prev) => prev),
          normalizeHoldings: vi.fn((rows) => rows),
          isClosedEvent: vi.fn(() => false),
          toSlashDate: vi.fn(() => '2026/03/31'),
          setDailyReport: vi.fn(),
          setAnalysisHistory: vi.fn(),
          setStrategyBrain: vi.fn(),
          setBrainValidation: vi.fn(),
          setHoldings: vi.fn(),
          setLastUpdate: vi.fn(),
          flashSaved: vi.fn(),
        },
        refreshAnalystReportsRef
      )
    )

    expect(typeof result.current.runDailyAnalysis).toBe('function')
  })

  it('exposes local stress-test runtime state alongside the workflow action', () => {
    const { result } = renderHook(() =>
      useAppStressTestRuntime({
        analyzing: false,
        setAnalyzeStep: vi.fn(),
        workflowArgs: {
          holdings: [{ code: '2330' }],
          dossierByCode: new Map(),
          getMarketQuotesForCodes: vi.fn(),
          resolveHoldingPrice: vi.fn(),
          getHoldingUnrealizedPnl: vi.fn(),
          getHoldingReturnPct: vi.fn(),
          buildDailyHoldingDossierContext: vi.fn(),
          toSlashDate: vi.fn(),
        },
      })
    )

    expect(result.current.stressTesting).toBe(false)
    expect(result.current.stressResult).toBeNull()
    expect(typeof result.current.runStressTest).toBe('function')

    act(() => {
      result.current.setStressResult({ totalValue: 123 })
    })

    expect(result.current.stressResult).toEqual({ totalValue: 123 })
  })

  it('does not expose or accept a stale stress result after the active portfolio changes', () => {
    const setAnalyzeStep = vi.fn()
    const workflowArgs = {
      holdings: [{ code: '2330' }],
      dossierByCode: new Map(),
      getMarketQuotesForCodes: vi.fn(),
      resolveHoldingPrice: vi.fn(),
      getHoldingUnrealizedPnl: vi.fn(),
      getHoldingReturnPct: vi.fn(),
      buildDailyHoldingDossierContext: vi.fn(),
      toSlashDate: vi.fn(),
    }
    const { result, rerender } = renderHook(
      ({ activePortfolioId }) =>
        useAppStressTestRuntime({
          activePortfolioId,
          analyzing: false,
          setAnalyzeStep,
          workflowArgs,
        }),
      { initialProps: { activePortfolioId: 'me' } }
    )

    const stalePortfolioSetter = result.current.setStressResult
    act(() => {
      stalePortfolioSetter({ portfolioId: 'me', totalValue: 123 })
    })
    expect(result.current.stressResult).toMatchObject({ portfolioId: 'me', totalValue: 123 })

    rerender({ activePortfolioId: '9990' })

    expect(result.current.stressResult).toBeNull()
    expect(result.current.stressTesting).toBe(false)
    expect(setAnalyzeStep).toHaveBeenCalledWith('')

    act(() => {
      stalePortfolioSetter({ portfolioId: 'me', totalValue: 999 })
    })
    expect(result.current.stressResult).toBeNull()

    act(() => {
      result.current.setStressResult({ portfolioId: '9990', totalValue: 456 })
    })
    expect(result.current.stressResult).toMatchObject({
      portfolioId: '9990',
      totalValue: 456,
    })

    act(() => {
      stalePortfolioSetter({ portfolioId: 'me', totalValue: 999 })
    })
    rerender({ activePortfolioId: 'me' })
    expect(result.current.stressResult).toBeNull()
  })

  it('ignores an in-flight stress test that settles after the portfolio changes', async () => {
    let rejectQuotes = () => {}
    const pendingQuotes = new Promise((_resolve, reject) => {
      rejectQuotes = reject
    })
    const setAnalyzeStep = vi.fn()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const workflowArgs = {
      holdings: [{ code: '2330' }],
      dossierByCode: new Map(),
      getMarketQuotesForCodes: vi.fn(() => pendingQuotes),
      resolveHoldingPrice: vi.fn(),
      getHoldingUnrealizedPnl: vi.fn(),
      getHoldingReturnPct: vi.fn(),
      buildDailyHoldingDossierContext: vi.fn(),
      toSlashDate: vi.fn(() => '2026/07/26'),
    }
    const { result, rerender } = renderHook(
      ({ activePortfolioId }) =>
        useAppStressTestRuntime({
          activePortfolioId,
          analyzing: false,
          setAnalyzeStep,
          workflowArgs,
        }),
      { initialProps: { activePortfolioId: 'me' } }
    )

    let runPromise
    await act(async () => {
      runPromise = result.current.runStressTest()
      await Promise.resolve()
    })
    expect(result.current.stressTesting).toBe(true)

    rerender({ activePortfolioId: '9990' })
    expect(result.current.stressTesting).toBe(false)
    expect(result.current.stressResult).toBeNull()
    setAnalyzeStep.mockClear()

    await act(async () => {
      rejectQuotes(new Error('late portfolio A request'))
      await runPromise
    })

    expect(result.current.stressTesting).toBe(false)
    expect(result.current.stressResult).toBeNull()
    expect(setAnalyzeStep).not.toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalledTimes(1)
    consoleError.mockRestore()
  })

  it('wraps weekly-report clipboard workflow behind its own runtime slice', () => {
    const { result } = renderHook(() =>
      useAppWeeklyReportRuntime({
        holdings: [],
        watchlist: [],
        analysisHistory: [],
        newsEvents: [],
        strategyBrain: null,
        totalCost: 0,
        totalVal: 0,
        totalPnl: 0,
        retPct: 0,
        isClosedEvent: vi.fn(() => false),
        resolveHoldingPrice: vi.fn(),
        getHoldingUnrealizedPnl: vi.fn(),
        getHoldingReturnPct: vi.fn(),
        brainRuleSummary: vi.fn(() => ''),
        flashSaved: vi.fn(),
      })
    )

    expect(typeof result.current.generateWeeklyReport).toBe('function')
    expect(typeof result.current.copyWeeklyReport).toBe('function')
    expect(typeof result.current.downloadWeeklyReportMarkdown).toBe('function')
    expect(result.current.downloadWeeklyReportHtml).toBeUndefined()
  })

  it('wraps local-backup workflow behind its own runtime slice', () => {
    const { result } = renderHook(() =>
      useAppLocalBackupRuntime({
        workflowArgs: {
          portfolios: [],
          activePortfolioId: 'me',
          viewMode: 'portfolio',
          marketQuotes: null,
          requestAppConfirmation: vi.fn(async () => true),
          applyPortfolioSnapshot: vi.fn(),
          setPortfolios: vi.fn(),
          setActivePortfolioId: vi.fn(),
          setViewMode: vi.fn(),
          setCloudSync: vi.fn(),
          flashSaved: vi.fn(),
        },
        portfolioTransitionRef: { current: { isHydrating: false } },
        cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
        livePortfolioSnapshot: {},
      })
    )

    expect(result.current).toHaveProperty('backupFileInputRef')
    expect(typeof result.current.exportLocalBackup).toBe('function')
    expect(typeof result.current.importLocalBackup).toBe('function')
  })

  it('#1387 local-backup runtime forwards the owner, daily entry, reader and import pause', async () => {
    const flashSaved = vi.fn()
    const getSnapshot = vi.fn(() => ({ activePortfolioId: 'me', byPortfolio: {} }))
    const isPaused = vi.fn(() => true)
    const { result } = renderHook(() =>
      useAppLocalBackupRuntime({
        workflowArgs: {
          portfolios: [],
          activePortfolioId: 'me',
          viewMode: 'portfolio',
          marketQuotes: null,
          requestAppConfirmation: vi.fn(async () => true),
          applyPortfolioSnapshot: vi.fn(),
          setPortfolios: vi.fn(),
          setActivePortfolioId: vi.fn(),
          setViewMode: vi.fn(),
          setCloudSync: vi.fn(),
          flashSaved,
        },
        portfolioTransitionRef: { current: { isHydrating: false } },
        cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
        livePortfolioSnapshot: { portfolioNotes: { customNotes: 'SCREEN' } },
        readingsOwner: { getSnapshot, canPersist: vi.fn(() => true) },
        dailyReportWrite: { value: null, portfolioId: null, source: 'projection' },
        readPortfolioSnapshot: vi.fn(),
        backupImportPause: { isPaused },
      })
    )
    await act(async () => {
      await result.current.exportLocalBackup()
    })
    expect(isPaused).toHaveBeenCalled()
    expect(flashSaved).toHaveBeenCalledWith(
      '⚠️ 上一次匯入的畫面還沒套用；請重新整理後再備份或匯入',
      expect.any(Number)
    )
    isPaused.mockReturnValue(false)
    await act(async () => {
      await result.current.exportLocalBackup()
    })
    // The owner grant is read at click time; without a record the screen notes stay out.
    expect(getSnapshot).toHaveBeenCalled()
  })

  it('wraps panel context assembly behind its own runtime slice', () => {
    const refreshPrices = vi.fn()

    const { result } = renderHook(() =>
      useAppPanelsRuntime({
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
          morningNote: null,
          dailyReport: null,
          newsEvents: [],
          strategyBrain: null,
          dataRefreshRows: [],
          refreshing: true,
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
          watchlistFocus: null,
          watchlistRows: [],
          filterType: 'all',
          catalystFilter: '全部',
          dailyExpanded: false,
          researchTarget: null,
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
        },
        resources: {
          researchResults: null,
          stockMeta: {},
          indColor: {},
          tradeCapture: {},
          createDefaultReviewForm: vi.fn(() => ({})),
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
          refreshPrices,
          handleWatchlistUpsert: vi.fn(),
          handleWatchlistDelete: vi.fn(),
          formatEventStockOutcomeLine: vi.fn(() => ''),
          runDailyAnalysis: vi.fn(),
          runStressTest: vi.fn(),
          refreshAnalystReports: vi.fn(),
          runResearch: vi.fn(),
          enrichResearchToDossier: vi.fn(),
          submitReview: vi.fn(),
          cancelReview: vi.fn(),
        },
      })
    )

    expect(result.current).toHaveProperty('portfolioPanelsData')
    expect(result.current).toHaveProperty('portfolioPanelsActions')
    expect(result.current.portfolioPanelsData.holdings.refreshing).toBe(true)
    expect(result.current.portfolioPanelsActions.holdings.refreshPrices).toBe(refreshPrices)
  })

  it('derives the overview headline from pending items and duplicates only, never from today returns (#1099)', () => {
    const args = {
      data: {
        ready: true,
        activePortfolioId: '9990',
        overviewPortfolios: [
          {
            id: 'me',
            name: '我',
            pendingEvents: [{ id: 'evt-1' }],
            todayRetPct: 0.7,
            todayTopContributor: { code: '2330', name: '台積電', pnl: 80 },
          },
          {
            id: '9990',
            name: '示範乙',
            pendingEventsCount: 2,
            todayRetPct: 0.6,
            todayTopDrag: { code: '2489', pnl: -20 },
          },
        ],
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
        morningNote: null,
        dailyReport: null,
        newsEvents: [],
        strategyBrain: null,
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
        watchlistFocus: null,
        watchlistRows: [],
        filterType: 'all',
        catalystFilter: '全部',
        dailyExpanded: false,
        researchTarget: null,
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
      },
      resources: {
        researchResults: null,
        stockMeta: {},
        indColor: {},
        tradeCapture: {},
        createDefaultReviewForm: vi.fn(() => ({})),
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
        formatEventStockOutcomeLine: vi.fn(() => ''),
        runDailyAnalysis: vi.fn(),
        runStressTest: vi.fn(),
        refreshAnalystReports: vi.fn(),
        runResearch: vi.fn(),
        enrichResearchToDossier: vi.fn(),
        submitReview: vi.fn(),
        cancelReview: vi.fn(),
      },
    }
    const { result, rerender } = renderHook((props) => useAppPanelsRuntime(props), {
      initialProps: args,
    })

    // both portfolios carry today returns, but nothing is pending or duplicated: no headline, and the
    // retired compare strip reaches neither panel
    expect(result.current.portfolioPanelsData.overview.dashboardHeadline).toBeNull()
    expect(result.current.portfolioPanelsData.overview).not.toHaveProperty('compareStrip')
    expect(result.current.portfolioPanelsData.dashboard).not.toHaveProperty('compareStrip')
    expect(result.current.portfolioPanelsData.overview.portfolios[0].pendingEventsCount).toBe(1)

    const pendingSeven = Array.from({ length: 7 }, (_, index) => ({ id: `pending-${index}` }))
    const duplicatesNineteen = Array.from({ length: 19 }, (_, index) => ({ code: `D${index}` }))
    rerender({
      ...args,
      data: {
        ...args.data,
        overviewPendingItems: pendingSeven,
        overviewDuplicateHoldings: duplicatesNineteen,
      },
    })
    // counts as standalone numbers plus the subject word; the LOCK does not pin the wording
    const eventsFirst = result.current.portfolioPanelsData.overview.dashboardHeadline
    expect(eventsFirst.headline).toMatch(/(?<![\d.])7(?![\d.])/u)
    expect(eventsFirst.headline).toMatch(/事件/u)
    expect(eventsFirst.headline).not.toMatch(/(?<![\d.])19(?![\d.])/u)
    expect(eventsFirst.headline).not.toMatch(/今天比|更穩|節奏接近|差距|pp/)
    expect(eventsFirst.tone).toBe('watch')

    rerender({ ...args, data: { ...args.data, overviewDuplicateHoldings: duplicatesNineteen } })
    const duplicatesOnly = result.current.portfolioPanelsData.overview.dashboardHeadline
    expect(duplicatesOnly.headline).toMatch(/(?<![\d.])19(?![\d.])/u)
    expect(duplicatesOnly.headline).toMatch(/重複/u)
  })

  it('keeps trade runtime behavior while syncing late-bound callback refs', () => {
    const refreshAnalystReportsRef = { current: null }
    const resetTradeCaptureRef = { current: null }
    const refreshAnalystReports = vi.fn()

    const { result } = renderHook(() =>
      useAppTradeRuntime({
        workflowArgs: {
          holdings: [],
          tradeLog: [],
          marketQuotes: null,
          setHoldings: vi.fn(),
          setTradeLog: vi.fn(),
          upsertTargetReport: vi.fn(),
          upsertFundamentalsEntry: vi.fn(),
          applyTradeEntryToHoldings: vi.fn((rows) => rows),
          createDefaultFundamentalDraft: vi.fn(() => ({})),
          toSlashDate: vi.fn(() => '2026/03/31'),
          flashSaved: vi.fn(),
          setTab: vi.fn(),
        },
        refreshAnalystReportsRef,
        refreshAnalystReports,
        resetTradeCaptureRef,
      })
    )

    expect(result.current).toHaveProperty('resetTradeCapture')
    expect(refreshAnalystReportsRef.current).toBe(refreshAnalystReports)
    expect(typeof resetTradeCaptureRef.current).toBe('function')
  })
})
