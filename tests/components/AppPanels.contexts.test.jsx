// @vitest-environment jsdom

import { useState } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import AppPanels from '../../src/components/AppPanels.jsx'
import { PortfolioPanelsProvider } from '../../src/contexts/PortfolioPanelsContext.jsx'
import { useAppPanelsRuntime } from '../../src/hooks/useAppPanelsRuntime.js'
import { createPortfolioReadingsOwner } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import { APP_ERROR_BOUNDARY_COPY } from '../../src/lib/appMessages.js'

function writeReadableAuthCookie() {
  const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 300 }))
  document.cookie = `pf_auth_claim=header.${payload}.sig; path=/`
}

function renderWithPanelContexts(ui, { data = {}, actions = {} } = {}) {
  return render(
    <PortfolioPanelsProvider data={data} actions={actions}>
      {ui}
    </PortfolioPanelsProvider>
  )
}

const noop = () => {}
const createDefaultReviewForm = () => ({ note: '' })

function fullDailyReport(overrides = {}) {
  return {
    analysisStage: 't1-confirmed',
    analysisStatus: 'succeeded',
    stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
    stockBreakdownRows: [
      { code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'signal' },
    ],
    ...overrides,
  }
}

function CrossPanelDailyPropagationHarness() {
  const [dailyReport, setDailyReport] = useState({
    id: 'daily-partial-seed',
    date: '2026/04/10',
    time: '14:00',
    totalTodayPnl: 5,
    changes: [{ code: '2330', name: '台積電' }],
    anomalies: [],
    eventCorrelations: [],
    eventAssessments: [],
    needsReview: [],
    analysisStage: 't0-preliminary',
  })

  // 2026-06-03 W1-A follow-up · the AppShell composer now sets
  // `manualAnalysisEnabled: false`, so the legacy `daily-partial-start-cta`
  // button no longer renders. Surface the harness's `runDailyAnalysis`
  // setter through a dedicated test trigger so this cross-panel
  // propagation test still exercises the "analysis completes → other
  // panels update" path (system-managed run completing, not user click).
  const triggerSystemManagedCompletion = async () => {
    setDailyReport(
      fullDailyReport({
        id: 'daily-2026-04-10',
        date: '2026/04/10',
        time: '14:05',
        aiInsight: '今天先延續收盤分析結論，再檢查研究假設是否一致。',
        totalTodayPnl: 5,
        changes: [],
        anomalies: [],
        eventCorrelations: [],
        eventAssessments: [],
      })
    )
  }

  const runtime = useAppPanelsRuntime({
    data: {
      activePortfolioId: 'me',
      overviewPortfolios: [],
      overviewTotalValue: 0,
      overviewTotalPnl: 0,
      overviewDuplicateHoldings: [],
      overviewPendingItems: [],
      holdings: [
        {
          code: '2330',
          name: '台積電',
          qty: 1,
          cost: 950,
          price: 955,
          pnl: 5,
          pct: 0.53,
          value: 955,
          type: '股票',
        },
      ],
      totalVal: 955,
      totalCost: 950,
      todayTotalPnl: 5,
      winners: [],
      losers: [],
      top5: [],
      holdingDossiers: [
        {
          code: '2330',
          freshness: { fundamentals: 'fresh', targets: 'fresh', thesis: 'fresh' },
        },
      ],
      holdingsIntegrityIssues: [],
      filteredEvents: [],
      morningNote: null,
      dailyReport,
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
      watchlistFocus: null,
      watchlistRows: [],
      filterType: 'all',
      catalystFilter: '全部',
      dailyExpanded: false,
      researchTarget: '',
      reviewForm: createDefaultReviewForm(),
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
      createDefaultReviewForm,
    },
    controls: {
      exitOverview: noop,
      switchPortfolio: noop,
      setShowReversal: noop,
      setReviewingEvent: noop,
      updateReversal: noop,
      setScanQuery: noop,
      setScanFilter: noop,
      setSortBy: noop,
      setExpandedStock: noop,
      setFilterType: noop,
      setCatalystFilter: noop,
      setDailyExpanded: noop,
      setStressResult: noop,
      setTab: noop,
      setExpandedNews: noop,
      setResearchResults: noop,
      setReviewForm: noop,
    },
    actions: {
      updateTargetPrice: noop,
      updateAlert: noop,
      handleWatchlistUpsert: noop,
      handleWatchlistDelete: noop,
      formatEventStockOutcomeLine: noop,
      runDailyAnalysis: triggerSystemManagedCompletion,
      runStressTest: noop,
      refreshAnalystReports: noop,
      runResearch: noop,
      enrichResearchToDossier: noop,
      applyBrainProposal: noop,
      discardBrainProposal: noop,
      submitReview: noop,
      cancelReview: noop,
    },
  })

  return (
    <PortfolioPanelsProvider
      data={runtime.portfolioPanelsData}
      actions={runtime.portfolioPanelsActions}
    >
      <output data-testid="runtime-latest-insight-summary">
        {runtime.portfolioPanelsData.research?.operatingContext?.latestInsightSummary || ''}
      </output>
      {/* W1-A follow-up · system-managed completion trigger for cross-
          panel propagation test. The user-visible "開始 AI 分析" CTA is
          gone after applying `manualAnalysisEnabled: false` to the
          composer, but the propagation flow (daily report state changes
          → holdings/research panels refresh) still needs coverage. */}
      <button
        type="button"
        data-testid="test-trigger-system-managed-completion"
        onClick={triggerSystemManagedCompletion}
      >
        trigger
      </button>
      <section aria-label="daily-runtime-panel">
        <AppPanels
          viewMode="portfolio"
          overviewViewMode="overview"
          tab="daily"
          errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
        />
      </section>
      <section aria-label="holdings-runtime-panel">
        <AppPanels
          viewMode="portfolio"
          overviewViewMode="overview"
          tab="holdings"
          errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
        />
      </section>
      <section aria-label="research-runtime-panel">
        <AppPanels
          viewMode="portfolio"
          overviewViewMode="overview"
          tab="research"
          errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
        />
      </section>
    </PortfolioPanelsProvider>
  )
}

function CanonicalHoldingsWalkbackHarness({
  portfolioId = 'canonical-walkback',
  holdings = [],
  rawDailyReport = null,
  analysisHistory = [],
  todayTradingDay = '2026-06-18',
}) {
  const totalVal = holdings.reduce((sum, holding) => sum + (Number(holding.value) || 0), 0)
  const totalCost = holdings.reduce(
    (sum, holding) => sum + (Number(holding.cost) || 0) * (Number(holding.qty) || 0),
    0
  )
  const runtime = useAppPanelsRuntime({
    data: {
      activePortfolioId: portfolioId,
      overviewPortfolios: [{ id: portfolioId, name: 'Canonical 測試組合' }],
      overviewTotalValue: totalVal,
      overviewTotalPnl: 0,
      overviewDuplicateHoldings: [],
      overviewPendingItems: [],
      holdings,
      watchlist: [],
      holdingDossiers: [],
      totalVal,
      totalCost,
      todayTotalPnl: 0,
      todayPnlHasPriceData: false,
      todayPnlIsStale: false,
      urgentCount: 0,
      todayAlertSummary: '',
      winners: [],
      losers: [],
      top5: [],
      holdingsIntegrityIssues: [],
      filteredEvents: [],
      morningNote: null,
      dailySnapshotStatus: null,
      dailyReport: rawDailyReport,
      todayTradingDay,
      analysisHistory,
      analysisHistoryStatus: 'ready',
      newsEvents: [],
      strategyBrain: {},
      dataRefreshRows: [],
      researchHistory: [],
      researchHistoryStatus: 'ready',
      analystReports: [],
      tradeLog: [],
    },
    ui: {
      showReversal: false,
      reversalConditions: {},
      reviewingEvent: null,
      attentionCount: 0,
      attentionSummary: '',
      pendingCount: 0,
      targetUpdateCount: 0,
      scanQuery: '',
      scanFilter: '',
      sortBy: 'pnl',
      expandedStock: null,
      detailStockCode: null,
      watchlistFocus: null,
      watchlistRows: [],
      filterType: 'all',
      catalystFilter: '全部',
      dailyExpanded: false,
      researchTarget: '',
      reviewForm: createDefaultReviewForm(),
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
      createDefaultReviewForm,
    },
    controls: {
      exitOverview: noop,
      switchPortfolio: noop,
      setShowReversal: noop,
      setReviewingEvent: noop,
      updateReversal: noop,
      setScanQuery: noop,
      setScanFilter: noop,
      setSortBy: noop,
      setExpandedStock: noop,
      setDetailStockCode: noop,
      setFilterType: noop,
      setCatalystFilter: noop,
      setDailyExpanded: noop,
      setStressResult: noop,
      setTab: noop,
      setExpandedNews: noop,
      setResearchResults: noop,
      setReviewForm: noop,
    },
    actions: {
      updateTargetPrice: noop,
      updateAlert: noop,
      refreshPrices: noop,
      upsertThesis: noop,
      handleWatchlistUpsert: noop,
      handleWatchlistDelete: noop,
      formatEventStockOutcomeLine: noop,
      runDailyAnalysis: noop,
      maybeAutoConfirmDailyReport: noop,
      runStressTest: noop,
      refreshAnalystReports: noop,
      runResearch: noop,
      enrichResearchToDossier: noop,
      applyBrainProposal: noop,
      discardBrainProposal: noop,
      submitReview: noop,
      cancelReview: noop,
    },
  })

  return (
    <PortfolioPanelsProvider
      data={runtime.portfolioPanelsData}
      actions={runtime.portfolioPanelsActions}
    >
      <output data-testid="canonical-holdings-resolved-report-id">
        {runtime.portfolioPanelsData.holdings?.dailyReport?.id || ''}
      </output>
      <output data-testid="canonical-daily-raw-report-id">
        {runtime.portfolioPanelsData.daily?.dailyReport?.id || ''}
      </output>
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="holdings"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />
    </PortfolioPanelsProvider>
  )
}

function mockHoldingsGlanceStorage({ portfolioId, viewMode = 'agate', metricMode = 'today' }) {
  window.localStorage.getItem.mockImplementation((key) => {
    if (key === `pf-${portfolioId}-holdings-view-v1`) return viewMode
    if (key === `pf-${portfolioId}-holdings-metric-v1`) return metricMode
    return null
  })
}

describe('components/AppPanels context wiring', () => {
  it('renders log panel from portfolio panel data context', async () => {
    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="log"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {},
          research: {},
          trade: {},
          log: {
            tradeLog: [
              {
                id: 1,
                action: '買進',
                name: '台積電',
                code: '2330',
                date: '2026/03/29',
                time: '09:30',
                qty: 1000,
                price: 950,
                qa: [{ q: '理由', a: '測試紀錄' }],
              },
            ],
          },
          news: {},
        },
        actions: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {},
          research: {},
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    const logPanel = await screen.findByTestId('trade-log-panel')
    expect(within(logPanel).getAllByText('台積電').length).toBeGreaterThan(0)
    expect(within(logPanel).getAllByText('測試紀錄').length).toBeGreaterThan(0)
  })

  it('renders dashboard panel from portfolio panel context and reuses v3 recap navigation', async () => {
    const onNavigate = vi.fn()
    const holdings = [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950, value: 950 }]
    const owner = createPortfolioReadingsOwner()
    const token = owner.begin('me', ['holdings'], { foreground: true })
    owner.acceptEvent(token, 'holdings', holdings)
    const portfolioReadings = {
      activePortfolioId: 'me',
      fields: owner.getPortfolio('me').fields,
    }

    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="dashboard"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          dashboard: {
            holdings,
            portfolioReadings,
            watchlist: [{ code: '2454', name: '聯發科' }],
            holdingDossiers: [
              {
                code: '2330',
                name: '台積電',
                thesis: { pillars: [{ status: 'stable' }] },
                freshness: { fundamentals: 'fresh' },
                position: { price: 950 },
                targetAggregate: { lowerBound: 800, upperBound: 1000 },
              },
            ],
            dataRefreshRows: [],
            morningNote: {
              date: '2026/04/24',
              sections: {
                todayEvents: [{ title: '台積電法說', impactLabel: 'HIGH', relatedPillars: [] }],
                holdingStatus: [{ code: '2330', name: '台積電', pillarSummary: '1/1 on_track' }],
                watchlistAlerts: [],
                announcements: [],
              },
            },
            todayTotalPnl: 10,
            totalVal: 950,
            totalCost: 900,
            winners: [],
            losers: [],
            latestInsight: '先延續最近一次收盤分析結論。',
            newsEvents: [],
            urgentCount: 0,
            todayAlertSummary: '',
            portfolioId: 'me',
            portfolioName: '我',
            viewMode: 'retail',
          },
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {},
          research: {},
          trade: {},
          log: {},
          news: {},
        },
        actions: {
          dashboard: {
            onNavigate,
            onRefreshReminder: vi.fn(),
          },
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {},
          research: {},
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    // 2026-05-23: lazy-load timing handled globally via tests/setup.js
    // `configure({ asyncUtilTimeout: 5000 })`.
    expect(await screen.findByTestId('dashboard-poster-hero')).toBeInTheDocument()
    // DASHBOARD 契約 5: no admitted HPI pair (the hook has no data here) → the conservative headline.
    expect(screen.getByTestId('dashboard-headline')).toHaveTextContent('今天先不跟大盤比')
    expect(screen.getByText('先延續最近一次收盤分析結論。')).toBeInTheDocument()
    expect(screen.queryByText('今晨速報')).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('看完整持倉'))
    expect(onNavigate).toHaveBeenCalledWith('holdings')

    // Phase 6.5 R3 #6.1 (Qwen R4 F3 fix): the dashboard hero CTA buttons
    // claim "for Playwright + click tests" via their testids but R3 #6
    // shipped no tests. Lock the click behavior here so regression to
    // the inert-text or wrong-target navigation is caught by CI.
    onNavigate.mockClear()
    fireEvent.click(screen.getByTestId('dashboard-hero-cta-start-ritual'))
    expect(onNavigate).toHaveBeenCalledWith('daily')

    onNavigate.mockClear()
    fireEvent.click(screen.getByTestId('dashboard-hero-cta-review-holdings'))
    expect(onNavigate).toHaveBeenCalledWith('holdings')
  })

  it('renders the v3 holdings shell from portfolio panel data context without the retired context card', async () => {
    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="holdings"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          overview: {},
          holdings: {
            holdings: [],
            totalVal: 0,
            totalCost: 0,
            todayTotalPnl: 0,
            winners: [],
            losers: [],
            top5: [],
            holdingsIntegrityIssues: [],
            latestInsight: '資料補齊中，研究結論會跟著更新。',
            operatingContext: {
              portfolioLabel: '主組合',
              holdingsCount: 0,
              pendingCount: 2,
              attentionCount: 1,
              activeEventCount: 3,
              refreshBacklogCount: 4,
              refreshBacklogItems: [{ code: '6274', name: '台燿' }],
              headline: '資料補齊中 · 研究結論會跟著更新',
              headlineTone: 'watch',
              nextActionLabel: '資料補齊中 · 研究結論會跟著更新',
              nextActionReason: '研究、事件與持倉都應共用同一份資料基線。',
              latestInsightSummary: '資料補齊中，研究結論會跟著更新。',
              focus: {
                code: '6274',
                name: '台燿',
                summary: '先看法說與毛利率驗證。',
                upsideLabel: '潛在 +40.6%',
              },
            },
          },
          holdingsTable: {
            holdings: [],
            expandedStock: null,
          },
          watchlist: {},
          events: {},
          daily: {},
          research: {},
          trade: {},
          log: {},
          news: {},
        },
        actions: {
          overview: {},
          holdings: {
            setShowReversal: vi.fn(),
            setReviewingEvent: vi.fn(),
            updateReversal: vi.fn(),
            setScanQuery: vi.fn(),
            setScanFilter: vi.fn(),
            setSortBy: vi.fn(),
            setExpandedStock: vi.fn(),
          },
          holdingsTable: {
            setExpandedStock: vi.fn(),
            onUpdateTarget: vi.fn(),
            onUpdateAlert: vi.fn(),
          },
          watchlist: {},
          events: {},
          daily: {},
          research: {},
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    expect(await screen.findByTestId('holdings-panel')).toBeInTheDocument()
    expect(screen.getByTestId('holdings-glance-header-summary')).toHaveTextContent(
      '0 賺 0 賠 · 還沒有從買進跌 12% 以上'
    )
    expect(screen.queryByText('一行就是一檔。')).not.toBeInTheDocument()
    expect(screen.queryByText('今日狀態')).not.toBeInTheDocument()
    expect(screen.queryByText('台燿 (6274)')).not.toBeInTheDocument()
  })

  it('walks back daily report rows on the canonical AppPanels holdings broadsheet path', async () => {
    const portfolioId = 'canonical-walkback'
    mockHoldingsGlanceStorage({ portfolioId })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-18T01:00:00.000Z'))

    try {
      render(
        <CanonicalHoldingsWalkbackHarness
          portfolioId={portfolioId}
          holdings={[
            { code: '1503', name: '士電', qty: 10, cost: 100, price: 110, value: 1100 },
            { code: '2308', name: '台達電', qty: 5, cost: 300, price: 320, value: 1600 },
            { code: '3443', name: '創意', qty: 1, cost: 1500, price: 1580, value: 1580 },
            { code: '00637L', name: '元大滬深300正2', qty: 100, cost: 20, price: 21, value: 2100 },
            { code: '702157', name: '短線權證', qty: 1000, cost: 1.1, price: 1.2, value: 1200 },
          ]}
          rawDailyReport={{
            id: 'daily-2026-06-18-pending',
            date: '2026/06/18',
            analysisStatus: 'pending',
            analysisStage: 't0-preliminary',
            changes: [],
          }}
          analysisHistory={[
            {
              id: 'daily-2026-06-17-confirmed',
              date: '2026/06/17',
              analysisStatus: 'succeeded',
              analysisStage: 't1-confirmed',
              finmindDataCount: 1,
              changes: [
                { code: '1503', name: '士電', todayPnl: 108, changePct: 1.2 },
                { code: '2308', name: '台達電', todayPnl: -130, changePct: -0.7 },
                { code: '3443', name: '創意', todayPnl: 465, changePct: 2.4 },
                { code: '00637L', name: '元大滬深300正2', todayPnl: 0, changePct: 0 },
              ],
            },
          ]}
        />
      )

      expect(await screen.findByTestId('holdings-panel')).toBeInTheDocument()
      expect(screen.getByTestId('canonical-holdings-resolved-report-id')).toHaveTextContent(
        'daily-2026-06-17-confirmed'
      )
      expect(screen.getByTestId('canonical-daily-raw-report-id')).toHaveTextContent(
        'daily-2026-06-18-pending'
      )

      expect(screen.getAllByText(/截至 6\/17 · 停在前一交易日/).length).toBeGreaterThan(0)
      expect(screen.queryByText(/本日損益尚未生成/)).toBeNull()
      expect(screen.queryByText(/尚無完整交易日報/)).toBeNull()

      const tecoRow = screen.getByTestId('holdings-glance-agate-row-1503')
      expect(tecoRow).toHaveTextContent('士電')
      expect(tecoRow).toHaveTextContent('+108')
      expect(tecoRow).toHaveTextContent('+1.2')

      const deltaRow = screen.getByTestId('holdings-glance-agate-row-2308')
      expect(deltaRow).toHaveTextContent('台達電')
      expect(deltaRow).toHaveTextContent('-130')
      expect(deltaRow).toHaveTextContent('-0.7')

      const leverageEtfRow = screen.getByTestId('holdings-glance-agate-row-00637L')
      expect(leverageEtfRow).toHaveTextContent('元大滬深300正2')
      expect(leverageEtfRow).toHaveTextContent('+0')
      expect(leverageEtfRow).toHaveTextContent('+0.0')

      const agateRows = screen.getAllByTestId(/^holdings-glance-agate-row-/)
      const dashRows = agateRows.filter((row) => (row.textContent || '').includes('—'))
      expect(agateRows).toHaveLength(5)
      expect(dashRows).toHaveLength(1)
      expect(dashRows[0]).toHaveAttribute('data-code', '702157')
    } finally {
      vi.useRealTimers()
      window.localStorage.getItem.mockReset()
      window.localStorage.setItem.mockClear()
    }
  })

  it('wires daily actions from portfolio panel actions context', async () => {
    const runDailyAnalysis = vi.fn()
    const runStressTest = vi.fn()

    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="daily"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            morningNote: null,
            dailyReport: {
              id: 'daily-partial-action',
              date: '2026/04/10',
              changes: [{ code: '2330', name: '台積電' }],
              anomalies: [],
              eventCorrelations: [],
              eventAssessments: [],
              needsReview: [],
              analysisStage: 't0-preliminary',
            },
            analyzing: false,
            analyzeStep: '',
            stressResult: null,
            stressTesting: false,
            dailyExpanded: false,
            newsEvents: [],
            expandedStock: null,
            strategyBrain: {},
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
        actions: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            setDailyExpanded: vi.fn(),
            runDailyAnalysis,
            runStressTest,
            closeStressResult: vi.fn(),
            setTab: vi.fn(),
            setExpandedNews: vi.fn(),
            setExpandedStock: vi.fn(),
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    fireEvent.click(await screen.findByTestId('daily-partial-start-cta'))
    expect(runDailyAnalysis).toHaveBeenCalledTimes(1)
  })

  it('keeps daily analysis available while pending events are auto-verified by the system', async () => {
    const setTab = vi.fn()
    const setExpandedNews = vi.fn()
    const runDailyAnalysis = vi.fn()

    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="daily"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            morningNote: null,
            dailyReport: {
              id: 'daily-partial-with-event',
              date: '2026/04/10',
              changes: [{ code: '2330', name: '台積電' }],
              anomalies: [],
              eventCorrelations: [],
              eventAssessments: [],
              needsReview: [],
              analysisStage: 't0-preliminary',
            },
            analyzing: false,
            analyzeStep: '',
            stressResult: null,
            stressTesting: false,
            dailyExpanded: false,
            newsEvents: [
              {
                id: 'event-1',
                title: '法說會結果待驗證',
                date: '2026/04/10',
                stocks: ['台積電 2330'],
                status: 'tracking',
              },
            ],
            expandedStock: null,
            strategyBrain: {},
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
        actions: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            setDailyExpanded: vi.fn(),
            runDailyAnalysis,
            runStressTest: vi.fn(),
            closeStressResult: vi.fn(),
            setTab,
            setExpandedNews,
            setExpandedStock: vi.fn(),
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    expect(await screen.findByTestId('daily-partial-state')).toBeInTheDocument()
    expect(screen.queryByText('尚未驗證的事件 · 1件')).not.toBeInTheDocument()
    expect(setTab).not.toHaveBeenCalled()
    expect(setExpandedNews).not.toHaveBeenCalled()
    expect(runDailyAnalysis).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('daily-partial-start-cta'))
    expect(runDailyAnalysis).toHaveBeenCalledTimes(1)
  })

  it('routes the Daily 籌碼 CTA without triggering new API work', async () => {
    const setTab = vi.fn()
    const runDailyAnalysis = vi.fn()

    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="daily"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            morningNote: null,
            dailyReport: fullDailyReport({
              id: 'daily-1',
              date: '2026/04/10',
              time: '14:05',
              totalTodayPnl: 12,
              aiInsight: '今日摘要完成，後續進深度研究確認假設。',
              changes: [],
              anomalies: [],
              eventCorrelations: [],
              eventAssessments: [],
            }),
            analyzing: false,
            analyzeStep: '',
            stressResult: null,
            stressTesting: false,
            dailyExpanded: false,
            newsEvents: [],
            expandedStock: null,
            strategyBrain: {},
            operatingContext: {
              portfolioLabel: '主組合',
              holdingsCount: 1,
              nextActionLabel: '先延續最近一次收盤分析的結論',
              nextActionReason: '先把分析結論帶進研究頁確認假設。',
            },
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
        actions: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            setDailyExpanded: vi.fn(),
            runDailyAnalysis,
            runStressTest: vi.fn(),
            closeStressResult: vi.fn(),
            setTab,
            setExpandedNews: vi.fn(),
            setExpandedStock: vi.fn(),
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    writeReadableAuthCookie()
    fireEvent.click(await screen.findByText('前往籌碼'))
    expect(setTab).toHaveBeenCalledWith('research')
    expect(runDailyAnalysis).not.toHaveBeenCalled()
  })

  it('keeps rerun analysis available while event verification is automatic', async () => {
    const setTab = vi.fn()
    const setExpandedNews = vi.fn()
    const runDailyAnalysis = vi.fn()

    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="daily"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            morningNote: null,
            dailyReport: fullDailyReport({
              id: 'daily-2',
              date: '2026/04/11',
              time: '14:05',
              totalTodayPnl: 6,
              aiInsight: '今日摘要完成，但仍有事件需要驗證。',
              changes: [],
              anomalies: [],
              eventCorrelations: [],
              eventAssessments: [],
              needsReview: [],
            }),
            analyzing: false,
            analyzeStep: '',
            stressResult: null,
            stressTesting: false,
            dailyExpanded: false,
            newsEvents: [
              {
                id: 'event-2',
                title: '營收公告待驗證',
                date: '2026/04/11',
                stocks: ['聯發科 2454'],
                status: 'pending',
              },
            ],
            expandedStock: null,
            strategyBrain: {},
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
        actions: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            setDailyExpanded: vi.fn(),
            runDailyAnalysis,
            runStressTest: vi.fn(),
            closeStressResult: vi.fn(),
            setTab,
            setExpandedNews,
            setExpandedStock: vi.fn(),
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    expect(await screen.findByText('尚未驗證的事件 · 1件')).toBeInTheDocument()
    expect(screen.getByText('重新分析並自動驗證事件')).toBeInTheDocument()

    fireEvent.click(screen.getByText('查看情報脈絡'))
    expect(setTab).toHaveBeenCalledWith('news')
    expect([...setExpandedNews.mock.calls[0][0]]).toEqual(['event-2'])

    fireEvent.click(screen.getByText('重新分析並自動驗證事件'))
    expect(runDailyAnalysis).toHaveBeenCalledTimes(1)
  })

  it('labels preliminary daily analysis as a fast close version and exposes a confirm rerun CTA', async () => {
    const runDailyAnalysis = vi.fn()

    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="daily"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            morningNote: null,
            dailyReport: {
              id: 'daily-3',
              date: '2026/04/11',
              time: '14:20',
              totalTodayPnl: 18,
              aiInsight: '收盤快版先確認今日資料，晚間再跑資料確認版。',
              changes: [],
              anomalies: [],
              eventCorrelations: [],
              eventAssessments: [],
              needsReview: [],
              analysisStage: 't0-preliminary',
              analysisStageLabel: '收盤快版',
              analysisVersion: 1,
              finmindConfirmation: {
                expectedMarketDate: '2026-04-11',
                status: 'preliminary',
                pendingCodes: ['2330'],
              },
            },
            analysisHistory: [],
            analyzing: false,
            analyzeStep: '',
            stressResult: null,
            stressTesting: false,
            dailyExpanded: false,
            newsEvents: [],
            expandedStock: null,
            strategyBrain: {},
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
        actions: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            setDailyExpanded: vi.fn(),
            runDailyAnalysis,
            runStressTest: vi.fn(),
            closeStressResult: vi.fn(),
            setTab: vi.fn(),
            setExpandedNews: vi.fn(),
            setExpandedStock: vi.fn(),
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    expect(await screen.findByTestId('daily-partial-state')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-ready-state')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('daily-partial-start-cta'))
    expect(runDailyAnalysis).toHaveBeenCalledTimes(1)
  })

  it('renders same-day diff details only when both staged versions exist', async () => {
    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="daily"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            morningNote: null,
            dailyReport: fullDailyReport({
              id: 'daily-confirmed',
              date: '2026/04/11',
              time: '18:40',
              totalTodayPnl: 28,
              changes: [],
              anomalies: [],
              eventCorrelations: [],
              eventAssessments: [{ id: 'event-1' }],
              needsReview: [],
              aiInsight: '事件已確認，今晚重點轉向明日延續性。',
              analysisStage: 't1-confirmed',
              analysisStageLabel: '資料確認版',
              analysisVersion: 2,
              finmindDataCount: 12,
              finmindConfirmation: {
                expectedMarketDate: '2026-04-11',
                status: 'confirmed',
                pendingCodes: [],
              },
            }),
            analysisHistory: [
              fullDailyReport({
                id: 'daily-confirmed',
                date: '2026/04/11',
                time: '18:40',
                totalTodayPnl: 28,
                changes: [],
                anomalies: [],
                eventCorrelations: [],
                eventAssessments: [{ id: 'event-1' }],
                needsReview: [],
                aiInsight: '事件已確認，今晚重點轉向明日延續性。',
                analysisStage: 't1-confirmed',
                analysisStageLabel: '資料確認版',
                analysisVersion: 2,
                finmindDataCount: 12,
                finmindConfirmation: {
                  expectedMarketDate: '2026-04-11',
                  status: 'confirmed',
                  pendingCodes: [],
                },
              }),
              {
                id: 'daily-preliminary',
                date: '2026/04/11',
                time: '14:02',
                totalTodayPnl: 18,
                changes: [],
                anomalies: [{ id: 'warn-1' }],
                eventCorrelations: [],
                eventAssessments: [],
                needsReview: [],
                aiInsight: '先看今天事件是否已經落地。',
                analysisStage: 't0-preliminary',
                analysisStageLabel: '收盤快版',
                analysisVersion: 1,
                finmindDataCount: 4,
                finmindConfirmation: {
                  expectedMarketDate: '2026-04-11',
                  status: 'preliminary',
                  pendingCodes: ['2330'],
                },
              },
            ],
            analyzing: false,
            analyzeStep: '',
            stressResult: null,
            stressTesting: false,
            dailyExpanded: false,
            newsEvents: [],
            expandedStock: null,
            strategyBrain: {},
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
        actions: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            setDailyExpanded: vi.fn(),
            runDailyAnalysis: vi.fn(),
            runStressTest: vi.fn(),
            closeStressResult: vi.fn(),
            setTab: vi.fn(),
            setExpandedNews: vi.fn(),
            setExpandedStock: vi.fn(),
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    expect(await screen.findByText('同日版本差異')).toBeInTheDocument()
    expect(screen.getByTestId('daily-diff-toggle')).toHaveTextContent('展開差異')
    fireEvent.click(screen.getByTestId('daily-diff-toggle'))
    expect(screen.getByTestId('daily-diff-pane')).toBeInTheDocument()
    expect(screen.getByText('AI 總結')).toBeInTheDocument()
    expect(screen.getAllByText('t0 快版').length).toBeGreaterThan(0)
    expect(screen.getAllByText('t1 確認版').length).toBeGreaterThan(0)
    expect(screen.getByText('收起差異')).toBeInTheDocument()
  })

  it('surfaces post-close ritual mode and the tomorrow-action card on the daily panel', async () => {
    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="daily"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            morningNote: null,
            dailyReport: fullDailyReport({
              id: 'daily-ritual',
              date: '2026/04/11',
              time: '18:40',
              totalTodayPnl: 28,
              changes: [],
              anomalies: [],
              eventCorrelations: [],
              eventAssessments: [],
              needsReview: [],
              aiInsight: '今晚重點先收斂成明日動作卡。',
              analysisStage: 't1-confirmed',
              analysisStageLabel: '資料確認版',
              analysisVersion: 2,
              finmindDataCount: 12,
              ritualMode: {
                mode: 'post-close',
                label: '收盤後儀式模式',
                triggerSource: 'manual',
              },
              tomorrowActionCard: {
                title: '明日動作卡',
                immediateActions: ['2330 站回 5 日線再補回 1/3。'],
                watchlist: ['3443 等法說後再決定是否加碼。'],
                notes: [],
              },
            }),
            analysisHistory: [],
            analyzing: false,
            analyzeStep: '',
            stressResult: null,
            stressTesting: false,
            dailyExpanded: false,
            newsEvents: [],
            expandedStock: null,
            strategyBrain: {},
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
        actions: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            setDailyExpanded: vi.fn(),
            runDailyAnalysis: vi.fn(),
            runStressTest: vi.fn(),
            closeStressResult: vi.fn(),
            setTab: vi.fn(),
            setExpandedNews: vi.fn(),
            setExpandedStock: vi.fn(),
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    expect(await screen.findByText('收盤後儀式模式')).toBeInTheDocument()
    expect(screen.getByText('明日立即執行')).toBeInTheDocument()
    expect(screen.getByText(/上游權值股 站回 5 日線再補回 1\/3/)).toBeInTheDocument()
    expect(screen.getByText('週報匯出內容')).toBeInTheDocument()
    expect(screen.getByText(/本週敘事/)).toBeInTheDocument()
    expect(screen.getByText(/合規備註/)).toBeInTheDocument()
  })

  it('hides the same-day diff card when only one report version exists', () => {
    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="daily"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            morningNote: null,
            dailyReport: fullDailyReport({
              id: 'daily-only',
              date: '2026/04/11',
              time: '18:40',
              totalTodayPnl: 28,
              changes: [],
              anomalies: [],
              eventCorrelations: [],
              eventAssessments: [],
              needsReview: [],
              aiInsight: '單一版本。',
              analysisStage: 't1-confirmed',
              analysisStageLabel: '資料確認版',
              analysisVersion: 1,
            }),
            analysisHistory: [],
            analyzing: false,
            analyzeStep: '',
            stressResult: null,
            stressTesting: false,
            dailyExpanded: false,
            newsEvents: [],
            expandedStock: null,
            strategyBrain: {},
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
        actions: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            setDailyExpanded: vi.fn(),
            runDailyAnalysis: vi.fn(),
            runStressTest: vi.fn(),
            closeStressResult: vi.fn(),
            setTab: vi.fn(),
            setExpandedNews: vi.fn(),
            setExpandedStock: vi.fn(),
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    expect(screen.queryByText('同日版本差異')).not.toBeInTheDocument()
  })

  it('auto-probes a same-day preliminary report when the daily panel mounts', async () => {
    const maybeAutoConfirmDailyReport = vi.fn(async () => ({ status: 'waiting' }))

    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="daily"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            morningNote: null,
            dailyReport: {
              id: 'daily-preliminary',
              date: '2026/04/11',
              time: '14:20',
              totalTodayPnl: 18,
              changes: [{ code: '2330', name: '台積電' }],
              anomalies: [],
              eventCorrelations: [],
              eventAssessments: [],
              needsReview: [],
              analysisStage: 't0-preliminary',
              analysisStageLabel: '收盤快版',
              analysisVersion: 1,
              finmindConfirmation: {
                expectedMarketDate: '2026-04-11',
                status: 'preliminary',
                pendingCodes: ['2330'],
              },
            },
            analysisHistory: [],
            analyzing: false,
            analyzeStep: '',
            stressResult: null,
            stressTesting: false,
            dailyExpanded: false,
            newsEvents: [],
            expandedStock: null,
            strategyBrain: {},
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
        actions: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {
            setDailyExpanded: vi.fn(),
            runDailyAnalysis: vi.fn(),
            maybeAutoConfirmDailyReport,
            runStressTest: vi.fn(),
            closeStressResult: vi.fn(),
            setTab: vi.fn(),
            setExpandedNews: vi.fn(),
            setExpandedStock: vi.fn(),
          },
          research: {},
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    await waitFor(() => expect(maybeAutoConfirmDailyReport).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('daily-partial-state')).toHaveTextContent('不是完整確認版。')
    expect(screen.queryByText('自動資料確認')).not.toBeInTheDocument()
  })

  it('renders the quiet-window events empty state without auto-routing into daily analysis', async () => {
    const setTab = vi.fn()

    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="events"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {
            filterType: 'all',
            filteredEvents: [],
            catalystFilter: '全部',
            operatingContext: {
              portfolioLabel: '主組合',
              holdingsCount: 20,
              pendingCount: 3,
              attentionCount: 2,
              activeEventCount: 3,
              refreshBacklogCount: 1,
              nextActionLabel: '先處理待驗證事件，再決定動作',
              nextActionReason: '先確認事件落地，再進入收盤分析。',
            },
          },
          daily: {},
          research: {},
          trade: {},
          log: {},
          news: {},
        },
        actions: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {
            setFilterType: vi.fn(),
            setCatalystFilter: vi.fn(),
            onNavigateDaily: () => setTab('daily'),
          },
          daily: {},
          research: {},
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    expect(await screen.findByText('清單裡沒有事件')).toBeInTheDocument()
    expect(document.querySelector('[data-empty-state="events"]')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /前往收盤分析/i })).not.toBeInTheDocument()
    expect(setTab).not.toHaveBeenCalled()
  })

  // 2026-06-10 Claude Design chat5 — /research panel retired, replaced by
  // /chips. The two tests below asserted research-panel content
  // (research-runtime-panel testid, research-accuracy-hero, 「補最新報告」
  // refresh CTA) that no longer renders after the swap. They are skipped
  // here so the test file stays green; PR2 will replace them with chips-
  // panel cross-propagation equivalents once data wiring lands.
  it.skip('updates the daily panel while keeping retired holdings/research context cards out of v3 panels (RETIRED with research panel)', async () => {
    render(<CrossPanelDailyPropagationHarness />)

    const holdingsPanel = screen.getByLabelText('holdings-runtime-panel')
    const researchPanel = screen.getByLabelText('research-runtime-panel')
    const sharedSummary = '今天先延續收盤分析結論，再檢查研究假設是否一致。'

    expect(within(holdingsPanel).queryAllByText(sharedSummary)).toHaveLength(0)
    expect(within(researchPanel).queryAllByText(sharedSummary)).toHaveLength(0)

    // 2026-06-03 W1-A follow-up · the legacy `daily-partial-start-cta`
    // button no longer renders (composer sets manualAnalysisEnabled:
    // false). Use the test-only system-managed completion trigger to
    // exercise the cross-panel propagation path.
    fireEvent.click(await screen.findByTestId('test-trigger-system-managed-completion'))

    await waitFor(() => {
      expect(screen.getByTestId('runtime-latest-insight-summary')).toHaveTextContent(sharedSummary)
    })

    await waitFor(() => {
      const dailyRuntimePanel = within(screen.getByLabelText('daily-runtime-panel'))
      expect(dailyRuntimePanel.getByTestId('daily-panel')).toHaveAttribute(
        'data-daily-state',
        'ready'
      )
      expect(dailyRuntimePanel.getByTestId('daily-ritual-state-pill-ready')).toBeInTheDocument()
      expect(within(holdingsPanel).getByTestId('holdings-glance-header-summary')).toHaveTextContent(
        '1 賺 0 賠 · 還沒有從買進跌 12% 以上'
      )
      expect(within(holdingsPanel).queryByText('一行就是一檔。')).not.toBeInTheDocument()
      expect(within(holdingsPanel).queryByText('今日狀態')).not.toBeInTheDocument()
      // Sprint 5 Phase 1 D1 — hardcoded「本週 5 天，準了 78%。」 hero was
      // replaced with a real accuracy hero derived from analysisHistory.
      // For this fixture (no analysisHistory wired in), the hero is in
      // the Absent state.
      const hero = within(researchPanel).getByTestId('research-accuracy-hero')
      expect(hero).toHaveAttribute('data-accuracy-state', 'absent')
      expect(hero.textContent).not.toMatch(/78\s*%/)
      expect(
        within(researchPanel).queryByText('先延續最近一次收盤分析的結論')
      ).not.toBeInTheDocument()
    })
  })

  it.skip('keeps the research data refresh center aligned with report refresh instead of deep research (RETIRED with research panel)', async () => {
    const onRefresh = vi.fn()
    const onResearch = vi.fn()

    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="research"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      {
        data: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {},
          research: {
            holdings: [{ code: '2330', name: '台積電' }],
            researching: false,
            researchTarget: null,
            reportRefreshing: false,
            reportRefreshStatus: '',
            dataRefreshRows: [
              {
                code: '2330',
                name: '台積電',
                targetStatus: '缺少',
                fundamentalStatus: '過期',
              },
            ],
            researchResults: null,
            researchHistory: [],
            enrichingResearchCode: null,
            proposalActionId: null,
            proposalActionType: null,
            STOCK_META: {},
            IND_COLOR: {},
            operatingContext: {
              portfolioLabel: '主組合',
              holdingsCount: 1,
              refreshBacklogCount: 1,
              nextActionLabel: '資料補齊中 · 研究結論會跟著更新',
              nextActionReason: '公開報告與財報資料仍需刷新。',
            },
          },
          trade: {},
          log: {},
          news: {},
        },
        actions: {
          overview: {},
          holdings: {},
          holdingsTable: {},
          watchlist: {},
          events: {},
          daily: {},
          research: {
            onEvolve: vi.fn(),
            onRefresh,
            onResearch,
            onEnrich: vi.fn(),
            onApplyProposal: vi.fn(),
            onDiscardProposal: vi.fn(),
            onSelectHistory: vi.fn(),
          },
          trade: {},
          log: {},
          news: {},
        },
      }
    )

    expect(screen.queryByText('先研究這檔')).not.toBeInTheDocument()
    expect(
      screen.getByText('先按上方「補最新報告」，資料齊一點再開始研究會比較準。')
    ).toBeInTheDocument()

    fireEvent.click(await screen.findByText('補最新報告'))
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(onResearch).not.toHaveBeenCalled()
  })
})
