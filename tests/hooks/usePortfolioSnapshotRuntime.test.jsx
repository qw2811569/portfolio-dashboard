import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { usePortfolioSnapshotRuntime } from '../../src/hooks/usePortfolioSnapshotRuntime.js'
import {
  BAD_DAILY_REPORT_2026_05_13,
  GOOD_DAILY_REPORT_2026_05_12,
} from '../fixtures/dailyReports.js'

describe('hooks/usePortfolioSnapshotRuntime.js', () => {
  it('applies a loaded portfolio snapshot and falls back daily report to history head', () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    const setTargets = vi.fn()
    const setFundamentals = vi.fn()
    const setWatchlist = vi.fn()
    const setAnalystReports = vi.fn()
    const setReportRefreshMeta = vi.fn()
    const setHoldingDossiers = vi.fn()
    const setNewsEvents = vi.fn()
    const setAnalysisHistory = vi.fn()
    const setAnalysisHistoryStatus = vi.fn()
    const setReversalConditions = vi.fn()
    const setStrategyBrain = vi.fn()
    const setBrainValidation = vi.fn()
    const setResearchHistory = vi.fn()
    const setResearchHistoryStatus = vi.fn()
    const setPortfolioNotes = vi.fn()
    const setDailyReport = vi.fn()

    const { result } = renderHook(() =>
      usePortfolioSnapshotRuntime({
        ready: true,
        marketPriceCache: { prices: { 2330: { price: 980 } } },
        cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
        portfolioSetterRef: { current: { setActivePortfolioId: vi.fn(), setViewMode: vi.fn() } },
        setCloudSync: vi.fn(),
        holdings: null,
        tradeLog: null,
        targets: null,
        fundamentals: null,
        watchlist: null,
        analystReports: null,
        reportRefreshMeta: null,
        holdingDossiers: null,
        newsEvents: null,
        analysisHistory: null,
        dailyReport: null,
        reversalConditions: null,
        strategyBrain: null,
        brainValidation: null,
        researchHistory: null,
        portfolioNotes: null,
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
        normalizeAnalysisHistoryEntries: (items) => items || [],
        applyMarketQuotesToHoldings: (rows, quotes) =>
          (rows || []).map((item) => ({ ...item, lastPrice: quotes?.[item.code]?.price || null })),
        normalizeFundamentalsStore: (value) => value,
        normalizeWatchlist: (value) => value,
        normalizeAnalystReportsStore: (value) => value,
        normalizeReportRefreshMeta: (value) => value,
        normalizeHoldingDossiers: (value) => value,
        normalizeNewsEvents: (value) => value,
        normalizeStrategyBrain: (value) => value,
        normalizeBrainValidationStore: (value) => value,
        normalizeDailyReportEntry: (value) => value,
        clonePortfolioNotes: () => ({ summary: '' }),
        loadPortfolioSnapshot: vi.fn(),
        readSyncAt: vi.fn(() => 0),
        save: vi.fn(),
        savePortfolioData: vi.fn(),
      })
    )

    const historyHead = {
      id: 'report-1',
      aiInsight: 'latest',
      analysisStatus: 'succeeded',
      stockSignalMeta: { validCount: 1 },
      stockBreakdownRows: [{ signal: '穩 · 按計畫檢查' }],
    }

    act(() => {
      result.current.applyPortfolioSnapshot({
        holdings: [{ code: '2330', qty: 1 }],
        tradeLog: [{ id: 'trade-1' }],
        targets: { 2330: { targetPrice: 1000 } },
        fundamentals: { 2330: { thesis: 'ok' } },
        watchlist: [{ code: '2317' }],
        analystReports: { 2330: [{ id: 'ar-1' }] },
        reportRefreshMeta: { __daily: { date: '2026-03-29' } },
        holdingDossiers: { 2330: { code: '2330' } },
        newsEvents: [{ id: 'event-1' }],
        analysisHistory: [historyHead],
        dailyReport: null,
        reversalConditions: { 2330: { note: 'watch' } },
        strategyBrain: { rules: [] },
        brainValidation: { cases: [] },
        researchHistory: [{ code: '2330' }],
        portfolioNotes: null,
      })
    })

    expect(setHoldings).toHaveBeenCalledWith([{ code: '2330', qty: 1, lastPrice: 980 }])
    expect(setAnalysisHistory).toHaveBeenCalledWith([historyHead])
    expect(setDailyReport).toHaveBeenCalledWith(expect.objectContaining(historyHead))
    expect(setPortfolioNotes).toHaveBeenCalledWith({ summary: '' })
  })

  it('uses the latest usable history report when a snapshot daily report is failed', () => {
    const setDailyReport = vi.fn()

    const { result } = renderHook(() =>
      usePortfolioSnapshotRuntime({
        ready: true,
        marketPriceCache: { prices: {} },
        cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
        portfolioSetterRef: { current: { setActivePortfolioId: vi.fn(), setViewMode: vi.fn() } },
        setCloudSync: vi.fn(),
        holdings: null,
        tradeLog: null,
        targets: null,
        fundamentals: null,
        watchlist: null,
        analystReports: null,
        reportRefreshMeta: null,
        holdingDossiers: null,
        newsEvents: null,
        analysisHistory: null,
        dailyReport: null,
        reversalConditions: null,
        strategyBrain: null,
        brainValidation: null,
        researchHistory: null,
        portfolioNotes: null,
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        setTargets: vi.fn(),
        setFundamentals: vi.fn(),
        setWatchlist: vi.fn(),
        setAnalystReports: vi.fn(),
        setReportRefreshMeta: vi.fn(),
        setHoldingDossiers: vi.fn(),
        setNewsEvents: vi.fn(),
        setAnalysisHistory: vi.fn(),
        setAnalysisHistoryStatus: vi.fn(),
        setReversalConditions: vi.fn(),
        setStrategyBrain: vi.fn(),
        setBrainValidation: vi.fn(),
        setResearchHistory: vi.fn(),
        setResearchHistoryStatus: vi.fn(),
        setPortfolioNotes: vi.fn(),
        setDailyReport,
        normalizeAnalysisHistoryEntries: (items) => items || [],
        applyMarketQuotesToHoldings: (rows) => rows || [],
        normalizeFundamentalsStore: (value) => value,
        normalizeWatchlist: (value) => value,
        normalizeAnalystReportsStore: (value) => value,
        normalizeReportRefreshMeta: (value) => value,
        normalizeHoldingDossiers: (value) => value,
        normalizeNewsEvents: (value) => value,
        normalizeStrategyBrain: (value) => value,
        normalizeBrainValidationStore: (value) => value,
        normalizeDailyReportEntry: (value) => value,
        clonePortfolioNotes: () => ({ summary: '' }),
        loadPortfolioSnapshot: vi.fn(),
        readSyncAt: vi.fn(() => 0),
        save: vi.fn(),
        savePortfolioData: vi.fn(),
      })
    )

    act(() => {
      result.current.applyPortfolioSnapshot({
        holdings: [],
        tradeLog: [],
        targets: {},
        fundamentals: {},
        watchlist: [],
        analystReports: {},
        reportRefreshMeta: {},
        holdingDossiers: {},
        newsEvents: [],
        analysisHistory: [BAD_DAILY_REPORT_2026_05_13, GOOD_DAILY_REPORT_2026_05_12],
        dailyReport: BAD_DAILY_REPORT_2026_05_13,
        reversalConditions: {},
        strategyBrain: {},
        brainValidation: {},
        researchHistory: [],
        portfolioNotes: {},
      })
    })

    expect(setDailyReport).toHaveBeenCalledWith(
      expect.objectContaining({
        id: GOOD_DAILY_REPORT_2026_05_12.id,
        canonical: true,
        usable: true,
      })
    )
  })

  it('flushes the live snapshot and saves active runtime selection', async () => {
    const savePortfolioData = vi.fn().mockResolvedValue(undefined)
    const save = vi.fn().mockResolvedValue(undefined)

    const { result } = renderHook(() =>
      usePortfolioSnapshotRuntime({
        ready: true,
        marketPriceCache: null,
        cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
        portfolioSetterRef: { current: { setActivePortfolioId: vi.fn(), setViewMode: vi.fn() } },
        setCloudSync: vi.fn(),
        holdings: [{ code: '2330', qty: 1 }],
        tradeLog: [{ id: 'trade-1' }],
        targets: { 2330: { targetPrice: 1000 } },
        fundamentals: null,
        watchlist: null,
        analystReports: null,
        reportRefreshMeta: null,
        holdingDossiers: null,
        newsEvents: null,
        analysisHistory: null,
        dailyReport: null,
        reversalConditions: null,
        strategyBrain: null,
        brainValidation: null,
        researchHistory: null,
        portfolioNotes: { summary: 'memo' },
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        setTargets: vi.fn(),
        setFundamentals: vi.fn(),
        setWatchlist: vi.fn(),
        setAnalystReports: vi.fn(),
        setReportRefreshMeta: vi.fn(),
        setHoldingDossiers: vi.fn(),
        setNewsEvents: vi.fn(),
        setAnalysisHistory: vi.fn(),
        setAnalysisHistoryStatus: vi.fn(),
        setReversalConditions: vi.fn(),
        setStrategyBrain: vi.fn(),
        setBrainValidation: vi.fn(),
        setResearchHistory: vi.fn(),
        setResearchHistoryStatus: vi.fn(),
        setPortfolioNotes: vi.fn(),
        setDailyReport: vi.fn(),
        normalizeAnalysisHistoryEntries: (items) => items || [],
        applyMarketQuotesToHoldings: (rows) => rows || [],
        normalizeFundamentalsStore: (value) => value,
        normalizeWatchlist: (value) => value,
        normalizeAnalystReportsStore: (value) => value,
        normalizeReportRefreshMeta: (value) => value,
        normalizeHoldingDossiers: (value) => value,
        normalizeNewsEvents: (value) => value,
        normalizeStrategyBrain: (value) => value,
        normalizeBrainValidationStore: (value) => value,
        normalizeDailyReportEntry: (value) => value,
        clonePortfolioNotes: () => ({ summary: '' }),
        loadPortfolioSnapshot: vi.fn(),
        readSyncAt: vi.fn(() => 0),
        save,
        savePortfolioData,
      })
    )

    await act(async () => {
      await result.current.flushCurrentPortfolio('me')
    })

    expect(savePortfolioData).toHaveBeenCalledWith('me', 'holdings-v2', [{ code: '2330', qty: 1 }])
    expect(savePortfolioData).toHaveBeenCalledWith('me', 'log-v2', [{ id: 'trade-1' }])
    expect(save).toHaveBeenCalledWith('pf-active-portfolio-v1', 'me')
    expect(save).toHaveBeenCalledWith('pf-view-mode-v1', 'portfolio')
  })

  it('absorbs schema-drifted snapshot payloads through the provided normalizers', () => {
    const setFundamentals = vi.fn()
    const setWatchlist = vi.fn()
    const setAnalysisHistory = vi.fn()
    const setDailyReport = vi.fn()

    const { result } = renderHook(() =>
      usePortfolioSnapshotRuntime({
        ready: true,
        marketPriceCache: { prices: {} },
        cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
        portfolioSetterRef: { current: { setActivePortfolioId: vi.fn(), setViewMode: vi.fn() } },
        setCloudSync: vi.fn(),
        holdings: null,
        tradeLog: null,
        targets: null,
        fundamentals: null,
        watchlist: null,
        analystReports: null,
        reportRefreshMeta: null,
        holdingDossiers: null,
        newsEvents: null,
        analysisHistory: null,
        dailyReport: null,
        reversalConditions: null,
        strategyBrain: null,
        brainValidation: null,
        researchHistory: null,
        portfolioNotes: null,
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        setTargets: vi.fn(),
        setFundamentals,
        setWatchlist,
        setAnalystReports: vi.fn(),
        setReportRefreshMeta: vi.fn(),
        setHoldingDossiers: vi.fn(),
        setNewsEvents: vi.fn(),
        setAnalysisHistory,
        setAnalysisHistoryStatus: vi.fn(),
        setReversalConditions: vi.fn(),
        setStrategyBrain: vi.fn(),
        setBrainValidation: vi.fn(),
        setResearchHistory: vi.fn(),
        setResearchHistoryStatus: vi.fn(),
        setPortfolioNotes: vi.fn(),
        setDailyReport,
        normalizeAnalysisHistoryEntries: () => [],
        applyMarketQuotesToHoldings: (rows) => rows || [],
        normalizeFundamentalsStore: () => ({ repaired: true }),
        normalizeWatchlist: () => [],
        normalizeAnalystReportsStore: (value) => value,
        normalizeReportRefreshMeta: (value) => value,
        normalizeHoldingDossiers: (value) => value,
        normalizeNewsEvents: (value) => value,
        normalizeStrategyBrain: (value) => value,
        normalizeBrainValidationStore: (value) => value,
        normalizeDailyReportEntry: () => null,
        clonePortfolioNotes: () => ({ summary: '' }),
        loadPortfolioSnapshot: vi.fn(),
        readSyncAt: vi.fn(() => 0),
        save: vi.fn(),
        savePortfolioData: vi.fn(),
      })
    )

    act(() => {
      result.current.applyPortfolioSnapshot({
        holdings: [],
        tradeLog: [],
        targets: {},
        fundamentals: 'schema-drift',
        watchlist: 'schema-drift',
        analystReports: {},
        reportRefreshMeta: {},
        holdingDossiers: {},
        newsEvents: [],
        analysisHistory: 'schema-drift',
        dailyReport: { broken: true },
        reversalConditions: {},
        strategyBrain: {},
        brainValidation: {},
        researchHistory: [],
        portfolioNotes: {},
      })
    })

    expect(setFundamentals).toHaveBeenCalledWith({ repaired: true })
    expect(setWatchlist).toHaveBeenCalledWith([])
    expect(setAnalysisHistory).toHaveBeenCalledWith([])
    expect(setDailyReport).toHaveBeenCalledWith(null)
  })

  it('preserves calendar events on same-portfolio reload when preserveCalendarEvents is true and replaces on portfolio switch', () => {
    const calendarEvent = {
      id: 'fomc-2027-01-27',
      date: '2027-01-27',
      eventDate: '2027-01-27',
      type: 'macro',
      source: 'auto-calendar',
      title: 'FOMC 利率決議',
      stocks: [],
      status: 'pending',
      pred: 'neutral',
    }
    const storedEvent = {
      id: 'manual-1',
      date: '2026-12-28',
      source: 'manual',
      title: '自訂事件',
      stocks: [],
    }
    let newsState = [calendarEvent]
    const setNewsEvents = vi.fn((updater) => {
      newsState = typeof updater === 'function' ? updater(newsState) : updater
    })

    const { result } = renderHook(() =>
      usePortfolioSnapshotRuntime({
        ready: true,
        marketPriceCache: { prices: {} },
        cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
        portfolioSetterRef: { current: { setActivePortfolioId: vi.fn(), setViewMode: vi.fn() } },
        setCloudSync: vi.fn(),
        holdings: null,
        tradeLog: null,
        targets: null,
        fundamentals: null,
        watchlist: null,
        analystReports: null,
        reportRefreshMeta: null,
        holdingDossiers: null,
        newsEvents: newsState,
        analysisHistory: null,
        dailyReport: null,
        reversalConditions: null,
        strategyBrain: null,
        brainValidation: null,
        researchHistory: null,
        portfolioNotes: null,
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        setTargets: vi.fn(),
        setFundamentals: vi.fn(),
        setWatchlist: vi.fn(),
        setAnalystReports: vi.fn(),
        setReportRefreshMeta: vi.fn(),
        setHoldingDossiers: vi.fn(),
        setNewsEvents,
        setAnalysisHistory: vi.fn(),
        setAnalysisHistoryStatus: vi.fn(),
        setReversalConditions: vi.fn(),
        setStrategyBrain: vi.fn(),
        setBrainValidation: vi.fn(),
        setResearchHistory: vi.fn(),
        setResearchHistoryStatus: vi.fn(),
        setPortfolioNotes: vi.fn(),
        setDailyReport: vi.fn(),
        normalizeAnalysisHistoryEntries: (items) => items || [],
        applyMarketQuotesToHoldings: (rows) => rows || [],
        normalizeFundamentalsStore: (value) => value,
        normalizeWatchlist: (value) => value,
        normalizeAnalystReportsStore: (value) => value,
        normalizeReportRefreshMeta: (value) => value,
        normalizeHoldingDossiers: (value) => value,
        normalizeNewsEvents: (value) => value || [],
        normalizeStrategyBrain: (value) => value,
        normalizeBrainValidationStore: (value) => value,
        normalizeDailyReportEntry: (value) => value,
        clonePortfolioNotes: () => ({ summary: '' }),
        loadPortfolioSnapshot: vi.fn(),
        readSyncAt: vi.fn(() => 0),
        save: vi.fn(),
        savePortfolioData: vi.fn(),
      })
    )

    const baseSnapshot = {
      holdings: [],
      tradeLog: [],
      targets: {},
      fundamentals: {},
      watchlist: [],
      analystReports: {},
      reportRefreshMeta: {},
      holdingDossiers: {},
      analysisHistory: [],
      dailyReport: null,
      reversalConditions: {},
      strategyBrain: {},
      brainValidation: {},
      researchHistory: [],
      portfolioNotes: {},
    }

    act(() => {
      result.current.applyPortfolioSnapshot({
        ...baseSnapshot,
        portfolioId: 'me',
        newsEvents: [storedEvent],
      })
    })
    // Initial hydration for 'me' sets baseline portfolio id and replaces
    expect(newsState.map((e) => e.id)).toEqual(['manual-1'])

    // Calendar arrives after hydration
    newsState = [storedEvent, calendarEvent]
    act(() => {
      result.current.applyPortfolioSnapshot({
        ...baseSnapshot,
        portfolioId: 'me',
        preserveCalendarEvents: true,
        newsEvents: [storedEvent],
      })
    })
    expect(newsState.map((e) => e.id).sort()).toEqual(['fomc-2027-01-27', 'manual-1'])

    // Switching to another portfolio replaces even when preserveCalendarEvents is passed
    act(() => {
      result.current.applyPortfolioSnapshot({
        ...baseSnapshot,
        portfolioId: 'p2',
        preserveCalendarEvents: true,
        newsEvents: [{ id: 'p2-event', date: '2026-12-31', source: 'manual', title: 'P2 事件' }],
      })
    })
    expect(newsState.map((e) => e.id)).toEqual(['p2-event'])
  })

  it('keeps stored monthly revenue holdings when reloading snapshot over a market-wide empty-stocks calendar event', () => {
    const storedRev = {
      id: 'rev-2027-01-11',
      date: '2027-01-11',
      eventDate: '2027-01-11',
      type: 'revenue',
      eventType: 'earnings',
      source: 'auto-calendar',
      title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
      detail: '原定 1/10，遇假日順延至 1/11 公布截止 · 關注：台積電(2330)、聯發科(2454)',
      stocks: ['2330', '2454'],
      status: 'pending',
      pred: 'neutral',
    }
    const marketWideEmptyRev = {
      id: 'rev-2027-01-11',
      date: '2027-01-11',
      eventDate: '2027-01-11',
      type: 'revenue',
      eventType: 'earnings',
      source: 'auto-calendar',
      title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
      detail: '原定 1/10，遇假日順延至 1/11 公布截止',
      stocks: [],
      status: 'pending',
      pred: 'neutral',
    }
    let newsState = [storedRev]
    const setNewsEvents = vi.fn((updater) => {
      newsState = typeof updater === 'function' ? updater(newsState) : updater
    })

    const { result } = renderHook(() =>
      usePortfolioSnapshotRuntime({
        ready: true,
        marketPriceCache: { prices: {} },
        cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
        portfolioSetterRef: { current: { setActivePortfolioId: vi.fn(), setViewMode: vi.fn() } },
        setCloudSync: vi.fn(),
        holdings: null,
        tradeLog: null,
        targets: null,
        fundamentals: null,
        watchlist: null,
        analystReports: null,
        reportRefreshMeta: null,
        holdingDossiers: null,
        newsEvents: newsState,
        analysisHistory: null,
        dailyReport: null,
        reversalConditions: null,
        strategyBrain: null,
        brainValidation: null,
        researchHistory: null,
        portfolioNotes: null,
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        setTargets: vi.fn(),
        setFundamentals: vi.fn(),
        setWatchlist: vi.fn(),
        setAnalystReports: vi.fn(),
        setReportRefreshMeta: vi.fn(),
        setHoldingDossiers: vi.fn(),
        setNewsEvents,
        setAnalysisHistory: vi.fn(),
        setAnalysisHistoryStatus: vi.fn(),
        setReversalConditions: vi.fn(),
        setStrategyBrain: vi.fn(),
        setBrainValidation: vi.fn(),
        setResearchHistory: vi.fn(),
        setResearchHistoryStatus: vi.fn(),
        setPortfolioNotes: vi.fn(),
        setDailyReport: vi.fn(),
        normalizeAnalysisHistoryEntries: (items) => items || [],
        applyMarketQuotesToHoldings: (rows) => rows || [],
        normalizeFundamentalsStore: (value) => value,
        normalizeWatchlist: (value) => value,
        normalizeAnalystReportsStore: (value) => value,
        normalizeReportRefreshMeta: (value) => value,
        normalizeHoldingDossiers: (value) => value,
        normalizeNewsEvents: (value) => value || [],
        normalizeStrategyBrain: (value) => value,
        normalizeBrainValidationStore: (value) => value,
        normalizeDailyReportEntry: (value) => value,
        clonePortfolioNotes: () => ({ summary: '' }),
        loadPortfolioSnapshot: vi.fn(),
        readSyncAt: vi.fn(() => 0),
        save: vi.fn(),
        savePortfolioData: vi.fn(),
      })
    )

    const baseSnapshot = {
      holdings: [],
      tradeLog: [],
      targets: {},
      fundamentals: {},
      watchlist: [],
      analystReports: {},
      reportRefreshMeta: {},
      holdingDossiers: {},
      analysisHistory: [],
      dailyReport: null,
      reversalConditions: {},
      strategyBrain: {},
      brainValidation: {},
      researchHistory: [],
      portfolioNotes: {},
    }

    act(() => {
      result.current.applyPortfolioSnapshot({
        ...baseSnapshot,
        portfolioId: 'me',
        newsEvents: [storedRev],
      })
    })
    // Market-wide calendar arrived before stored events reloaded.
    newsState = [marketWideEmptyRev]
    act(() => {
      result.current.applyPortfolioSnapshot({
        ...baseSnapshot,
        portfolioId: 'me',
        preserveCalendarEvents: true,
        newsEvents: [storedRev],
      })
    })

    const codes = newsState[0].stocks.map(
      (item) => String(item).match(/\d{4,6}[A-Z]?L?/i)?.[0] || item
    )
    expect(codes).toEqual(['2330', '2454'])
    expect(newsState[0].detail).toContain('關注：')
    expect(newsState[0].detail).toContain('2330')
    expect(newsState[0].detail).toContain('2454')
  })
})
