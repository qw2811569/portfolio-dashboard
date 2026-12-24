// @vitest-environment jsdom
import { createElement as h } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChipsPanel } from '../../src/components/chips/ChipsPanel.jsx'
import { DashboardPanel } from '../../src/components/overview/DashboardPanel.jsx'
import { OverviewPanel } from '../../src/components/overview/OverviewPanel.jsx'
import { HoldingsTable } from '../../src/components/holdings/HoldingsTable.jsx'
import { DailyReportPanel } from '../../src/components/reports/DailyReportPanel.jsx'
import { WatchlistPanel } from '../../src/components/watchlist/WatchlistPanel.jsx'
import { EventsPanel } from '../../src/components/events/EventsPanel.jsx'
import { NewsAnalysisPanel } from '../../src/components/news/NewsPanel.jsx'
import { TradePanel } from '../../src/components/trade/TradePanel.jsx'
import TradeWizardStep3Preview from '../../src/components/trade/TradeWizardStep3Preview.jsx'
import { LogPanel } from '../../src/components/log/LogPanel.jsx'
import { usePortfolioDerivedData } from '../../src/hooks/usePortfolioDerivedData.js'
import { buildWeeklyExportViewModel } from '../../src/lib/weeklyExportViewModel.js'
import {
  buildWeeklyPdfDataFromViewModel,
  renderWeeklyReportText,
} from '../../src/lib/weeklyExportAdapters.js'
import {
  buildTradeKnowledge,
  checkTradeRows,
  describeTradeRow,
  resolveKnownTradeName,
} from '../../src/lib/tradeRowCheck.js'
import { previewTradeApply } from '../../src/lib/tradeApply.js'
import {
  ALL_SWEEP_STRINGS,
  SWEEP_HOLDINGS,
  SWEEP_LEGACY_MORNING_NOTE,
  SWEEP_LEGACY_REPORT,
  SWEEP_MARKET_QUOTES,
  SWEEP_NEWS_EVENTS,
  SWEEP_STRATEGY_BRAIN,
  SWEEP_TOKENS,
  SWEEP_TRADE_LOG,
  SWEEP_WATCHLIST,
  SWEEP_WATCHLIST_ROWS,
  collectAllExposedSurfaceStrings,
  findLeakedTokens,
} from '../lib/aggregateOnlySweepFixture.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
}

function makeStorage(seed = {}) {
  const map = new Map(Object.entries(seed))
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(String(k), String(v)),
    removeItem: (k) => map.delete(String(k)),
    key: (i) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size
    },
    clear: () => map.clear(),
  }
  vi.stubGlobal('localStorage', storage)
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage })
  return storage
}

function buildReadingsSnapshot(portfolios, activePortfolioId = 'alpha') {
  const selected = (value) => ({ projectionKind: 'confirmed', selected: { value } })
  return {
    activePortfolioId,
    byPortfolio: Object.fromEntries(
      portfolios.map((portfolio) => [
        portfolio.id,
        {
          fields: {
            holdings: selected(portfolio.holdings || []),
            newsEvents: selected(portfolio.newsEvents || []),
            portfolioNotes: selected(portfolio.notes || {}),
          },
        },
      ])
    ),
  }
}

function buildDerivedOverview(portfolios, activePortfolioId = 'alpha') {
  const portfolioReadings = buildReadingsSnapshot(portfolios, activePortfolioId)
  const { result } = renderHook(() =>
    usePortfolioDerivedData({
      portfolioReadings,
      holdings: portfolios[0]?.holdings || [],
      watchlist: [],
      tradeLog: [],
      sortBy: 'code',
      holdingDossiers: [],
      targets: {},
      fundamentals: {},
      analystReports: {},
      theses: [],
      newsEvents: portfolios[0]?.newsEvents || [],
      researchHistory: [],
      strategyBrain: SWEEP_STRATEGY_BRAIN,
      marketPriceCache: { prices: SWEEP_MARKET_QUOTES },
      marketPriceSync: {},
      activePortfolioId,
      portfolioSummaries: portfolios.map(({ id, name, complianceMode, isOwner }) => ({
        id,
        name,
        ...(complianceMode ? { complianceMode } : {}),
        ...(typeof isOwner === 'boolean' ? { isOwner } : {}),
      })),
      portfolioSwitching: false,
      switchingToPortfolioId: null,
      viewMode: 'overview',
      currentUser: 'alpha',
      portfolioNotes: {},
      reportRefreshMeta: {},
      helpers: {
        normalizeHoldingDossiers: (x) => x || [],
        buildHoldingDossiers: () => [],
        getHoldingMarketValue: (row) => row?.value ?? null,
        applyMarketQuotesToHoldings: (x) => x || [],
        clonePortfolioNotes: () => ({}),
        normalizeNewsEvents: (x) => x || [],
        getEventStockCodes: () => [],
        isClosedEvent: () => false,
        parseFlexibleDate: () => null,
        todayStorageDate: () => '2026-12-24',
        formatDateToStorageDate: () => '2026-12-24',
        getTaipeiClock: () => ({ marketDate: '2026-12-24', hour: 15, minute: 0, minutes: 900 }),
      },
      constants: {
        OWNER_PORTFOLIO_ID: 'alpha',
        PORTFOLIO_VIEW_MODE: 'portfolio',
        OVERVIEW_VIEW_MODE: 'overview',
        STOCK_META: {},
      },
    })
  )
  return result.current
}

function renderAllNinePages(viewMode) {
  makeStorage()
  const fetchSpy = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }))
  vi.stubGlobal('fetch', fetchSpy)
  const client = makeQueryClient()

  const operatingContext = {
    portfolio: {
      id: viewMode === 'insider-compressed' ? 'demoinsider' : 'me',
      name: viewMode === 'insider-compressed' ? '示範乙組合' : '主組合',
    },
    portfolioLabel: viewMode === 'insider-compressed' ? '示範乙組合' : '主組合',
    holdingsCount: SWEEP_HOLDINGS.length,
    pendingCount: SWEEP_NEWS_EVENTS.length,
    attentionCount: 1,
    attentionSummary:
      viewMode === 'insider-compressed' ? '' : `${SWEEP_TOKENS.holdingMain.name}提醒`,
    latestInsightSummary: viewMode === 'insider-compressed' ? null : SWEEP_LEGACY_REPORT.aiInsight,
    nextActionLabel: '追蹤中',
    nextActionReason:
      viewMode === 'insider-compressed' ? '查看目前狀態。' : SWEEP_LEGACY_REPORT.aiInsight,
    focus:
      viewMode === 'insider-compressed'
        ? null
        : {
            code: SWEEP_TOKENS.watchlist.code,
            name: SWEEP_TOKENS.watchlist.name,
            summary: `${SWEEP_TOKENS.watchlist.name}留意量能`,
            upsideLabel: '距進場 +6.7%',
          },
    refreshBacklogItems:
      viewMode === 'insider-compressed' ? [] : [{ code: SWEEP_TOKENS.holdingMain.code }],
  }

  const surfaces = {}

  const dash = render(
    h(DashboardPanel, {
      holdings: SWEEP_HOLDINGS,
      watchlist: SWEEP_WATCHLIST,
      tradeLog: SWEEP_TRADE_LOG,
      morningNote: SWEEP_LEGACY_MORNING_NOTE,
      dailyReport: SWEEP_LEGACY_REPORT,
      latestInsight: viewMode === 'insider-compressed' ? null : SWEEP_LEGACY_REPORT.aiInsight,
      newsEvents: SWEEP_NEWS_EVENTS,
      portfolioName: operatingContext.portfolioLabel,
      portfolioId: operatingContext.portfolio.id,
      viewMode,
      totalVal: 200000,
      totalCost: 170000,
      todayTotalPnl: 1200,
    })
  )
  surfaces.dashboard = collectAllExposedSurfaceStrings(dash.container)
  dash.unmount()

  const hold = render(
    h(HoldingsTable, {
      holdings: SWEEP_HOLDINGS,
      portfolioId: operatingContext.portfolio.id,
      viewMode,
      expandedStock: null,
      detailStockCode: null,
      dossierByCode: new Map(),
      newsEvents: SWEEP_NEWS_EVENTS,
    })
  )
  surfaces.holdings = collectAllExposedSurfaceStrings(hold.container)
  hold.unmount()

  const daily = render(
    h(DailyReportPanel, {
      morningNote: SWEEP_LEGACY_MORNING_NOTE,
      dailyReport: SWEEP_LEGACY_REPORT,
      analysisHistory: [SWEEP_LEGACY_REPORT],
      holdings: SWEEP_HOLDINGS,
      watchlist: SWEEP_WATCHLIST,
      tradeLog: SWEEP_TRADE_LOG,
      newsEvents: SWEEP_NEWS_EVENTS,
      strategyBrain: SWEEP_STRATEGY_BRAIN,
      operatingContext,
      viewMode,
      dailyExpanded: true,
      totalVal: 200000,
    })
  )
  surfaces.daily = collectAllExposedSurfaceStrings(daily.container)
  daily.unmount()

  const watch = render(
    h(WatchlistPanel, {
      watchlistRows: SWEEP_WATCHLIST_ROWS,
      operatingContext,
      viewMode,
    })
  )
  surfaces.watchlist = collectAllExposedSurfaceStrings(watch.container)
  watch.unmount()

  const events = render(
    h(EventsPanel, {
      filterType: '全部',
      setFilterType: () => {},
      filteredEvents: SWEEP_NEWS_EVENTS,
      eventSourceEvents: SWEEP_NEWS_EVENTS,
      operatingContext,
      holdingCodes: SWEEP_HOLDINGS.map((row) => row.code),
      holdings: SWEEP_HOLDINGS,
      watchlist: SWEEP_WATCHLIST,
      tradeLog: SWEEP_TRADE_LOG,
      viewMode,
      calendarLoading: false,
    })
  )
  surfaces.events = collectAllExposedSurfaceStrings(events.container)
  events.unmount()

  const news = render(
    h(NewsAnalysisPanel, {
      operatingContext,
      filteredEvents: SWEEP_NEWS_EVENTS,
      newsEvents: SWEEP_NEWS_EVENTS,
      holdingCodes: SWEEP_HOLDINGS.map((row) => row.code),
      holdings: SWEEP_HOLDINGS,
      watchlist: SWEEP_WATCHLIST,
      watchlistRows: SWEEP_WATCHLIST_ROWS,
      tradeLog: SWEEP_TRADE_LOG,
      viewMode,
    })
  )
  surfaces.news = collectAllExposedSurfaceStrings(news.container)
  news.unmount()

  const chips = render(
    h(
      QueryClientProvider,
      { client },
      h(ChipsPanel, {
        portfolioId: operatingContext.portfolio.id,
        holdings: SWEEP_HOLDINGS,
        holdingDossiers: [],
        viewMode,
        operatingContext,
      })
    )
  )
  surfaces.chips = collectAllExposedSurfaceStrings(chips.container)
  chips.unmount()

  const trade = render(
    h(TradePanel, {
      portfolioId: operatingContext.portfolio.id,
      holdings: SWEEP_HOLDINGS,
      tradeLog: SWEEP_TRADE_LOG,
      watchlist: SWEEP_WATCHLIST,
      marketQuotes: SWEEP_MARKET_QUOTES,
      viewMode,
      operatingContext,
    })
  )
  surfaces.trade = collectAllExposedSurfaceStrings(trade.container)
  trade.unmount()

  const log = render(
    h(LogPanel, {
      portfolioId: operatingContext.portfolio.id,
      tradeLog: SWEEP_TRADE_LOG,
      viewMode,
    })
  )
  surfaces.log = collectAllExposedSurfaceStrings(log.container)
  log.unmount()

  return surfaces
}

// Shown by weekly exports (strategy brain) and by the morning note itself (f2MutationGuards Q8-8),
// not by these nine pages, so their normal-mode check lives there.
const SHOWN_ELSEWHERE = [SWEEP_TOKENS.strategyBrain, SWEEP_TOKENS.legacyMorning].flatMap((t) => [
  t.code,
  t.name,
])

describe('full-surface aggregate-only sweep with normal-mode parity', () => {
  it('leaks ZERO stock codes or names across 9 pages in aggregate-only mode and exposes every token in normal mode', () => {
    const aggSurfaces = renderAllNinePages('insider-compressed')
    for (const [page, text] of Object.entries(aggSurfaces)) {
      const leaked = findLeakedTokens(text)
      expect(leaked, `aggregate-only page "${page}" leaked: ${leaked.join(', ')}`).toEqual([])
    }
    // This report has no confirmed data, so the page is the partial one, which prints no AI text.
    expect(aggSurfaces.daily).toContain('不顯示個股細節')
    expect(aggSurfaces.log).not.toContain('後台同步')

    const normalSurfaces = renderAllNinePages('retail')
    const normalAll = Object.values(normalSurfaces).join('\n')
    const missingInNormal = ALL_SWEEP_STRINGS.filter(
      (token) => !SHOWN_ELSEWHERE.includes(token) && !normalAll.includes(token)
    )
    expect(missingInNormal, `normal mode missing tokens: ${missingInNormal.join(', ')}`).toEqual([])
  })

  it('Overview hides aggregate-only duplicates, unpriced names, and pending events (incl. sold-out) while keeping counts', () => {
    const sharedHolding = {
      code: SWEEP_TOKENS.holdingDup.code,
      name: SWEEP_TOKENS.holdingDup.name,
      qty: 1000,
      cost: 40,
      price: 50,
      value: 50000,
      pnl: 10000,
    }
    const soldOutEvent = {
      id: 'ev-sweep-soldout-overview',
      title: `${SWEEP_TOKENS.soldOutLog.name}股東臨時會`,
      detail: `前持股 ${SWEEP_TOKENS.soldOutLog.code}`,
      date: '2026/12/31',
      eventDate: '2026-12-31',
      stocks: [],
      stockCodes: [],
      recordType: 'event',
      status: 'pending',
      eventType: 'shareholding-meeting',
    }
    const aggPortfolios = [
      {
        id: 'alpha',
        name: '一般甲組合',
        isOwner: true,
        holdings: [sharedHolding],
        newsEvents: [],
        notes: {},
      },
      {
        id: 'demoinsider',
        name: '示範乙組合',
        complianceMode: 'insider',
        holdings: SWEEP_HOLDINGS,
        newsEvents: [...SWEEP_NEWS_EVENTS, soldOutEvent],
        notes: {},
      },
    ]
    const derived = buildDerivedOverview(aggPortfolios, 'alpha')
    expect(derived.overviewDuplicateHoldings).toEqual([])
    expect(derived.overviewUnpricedHoldings).toEqual([])
    expect(derived.overviewPendingItems).toEqual([])
    const aggSummary = derived.overviewPortfolios.find((p) => p.id === 'demoinsider')
    expect(aggSummary?.pendingEventsCount).toBe(SWEEP_NEWS_EVENTS.length + 1)

    const rendered = render(
      h(OverviewPanel, {
        portfolioCount: 2,
        totalValue: 250000,
        totalPnl: 40000,
        portfolios: derived.overviewPortfolios,
        tradeLog: [],
        activePortfolioId: 'alpha',
        duplicateHoldings: derived.overviewDuplicateHoldings,
        pendingItems: derived.overviewPendingItems,
        watchlistCount: 0,
        missingTargetCount: 0,
        onExit: () => {},
        onSwitch: () => {},
      })
    )
    expect(findLeakedTokens(collectAllExposedSurfaceStrings(rendered.container))).toEqual([])
    rendered.unmount()

    const normalDerived = buildDerivedOverview(
      [
        aggPortfolios[0],
        {
          ...aggPortfolios[1],
          id: 'beta',
          name: '一般乙組合',
          complianceMode: 'retail',
        },
      ],
      'alpha'
    )
    expect(normalDerived.overviewDuplicateHoldings.map((item) => item.code)).toContain(
      SWEEP_TOKENS.holdingDup.code
    )
    expect(normalDerived.overviewUnpricedHoldings.map((item) => item.code)).toContain(
      SWEEP_TOKENS.holdingUnpriced.code
    )
    expect(normalDerived.overviewPendingItems.map((item) => item.title).join('\n')).toContain(
      SWEEP_TOKENS.soldOutLog.name
    )
  })

  it('weekly exports (copy/Markdown/PDF) drop strategy brain and filter follow-up events in aggregate-only mode', () => {
    const model = buildWeeklyExportViewModel({
      portfolio: { id: 'demoinsider', name: '示範乙組合', complianceMode: 'insider' },
      portfolioName: '示範乙組合',
      viewMode: 'insider-compressed',
      complianceMode: 'insider',
      holdings: SWEEP_HOLDINGS,
      watchlist: SWEEP_WATCHLIST,
      tradeLog: SWEEP_TRADE_LOG,
      newsEvents: SWEEP_NEWS_EVENTS,
      strategyBrain: SWEEP_STRATEGY_BRAIN,
      analysisHistory: [SWEEP_LEGACY_REPORT],
      now: new Date('2026-12-24T12:00:00Z'),
    })
    const md = renderWeeklyReportText(model)
    const pdfJson = JSON.stringify(buildWeeklyPdfDataFromViewModel(model))
    expect(md).not.toContain('策略大腦')
    expect(findLeakedTokens(md)).toEqual([])
    expect(findLeakedTokens(pdfJson)).toEqual([])
    expect(md).toContain('美國 CPI 公布')
    expect(pdfJson).toContain('美國 CPI 公布')

    const normalModel = buildWeeklyExportViewModel({
      portfolio: { id: 'me', name: '主組合' },
      portfolioName: '主組合',
      viewMode: 'retail',
      complianceMode: 'retail',
      holdings: SWEEP_HOLDINGS,
      watchlist: SWEEP_WATCHLIST,
      tradeLog: SWEEP_TRADE_LOG,
      newsEvents: SWEEP_NEWS_EVENTS,
      strategyBrain: SWEEP_STRATEGY_BRAIN,
      analysisHistory: [SWEEP_LEGACY_REPORT],
      now: new Date('2026-12-24T12:00:00Z'),
    })
    const normalMd = renderWeeklyReportText(normalModel)
    expect(normalMd).toContain('## 策略大腦')
    expect(normalMd).toContain(SWEEP_TOKENS.strategyBrain.name)
    expect(normalMd).toContain(SWEEP_TOKENS.strategyBrain.code)
  })

  it('trade check and step 3 preview redact held counts, names, prices, and per-trade PnL without changing blocking', () => {
    const trades = [
      {
        code: SWEEP_TOKENS.holdingMain.code,
        name: SWEEP_TOKENS.holdingDup.name,
        action: '賣出',
        qty: 99999,
        price: 1,
        date: '2026/12/24',
        sourceRowId: 'row-1',
        sourceIndex: 0,
      },
      {
        code: SWEEP_TOKENS.holdingDup.code,
        name: '',
        action: '賣出',
        qty: 100,
        price: 55,
        date: '2026/12/24',
        sourceRowId: 'row-2',
        sourceIndex: 1,
      },
    ]
    const aggKnown = buildTradeKnowledge({
      today: '2026-12-24',
      holdings: SWEEP_HOLDINGS,
      watchlist: SWEEP_WATCHLIST,
      marketQuotes: SWEEP_MARKET_QUOTES,
      tradeLog: SWEEP_TRADE_LOG,
      aggregateOnly: true,
    })
    const normalKnown = buildTradeKnowledge({
      today: '2026-12-24',
      holdings: SWEEP_HOLDINGS,
      watchlist: SWEEP_WATCHLIST,
      marketQuotes: SWEEP_MARKET_QUOTES,
      tradeLog: SWEEP_TRADE_LOG,
      aggregateOnly: false,
    })
    const aggProblems = checkTradeRows(trades, aggKnown)
    const normalProblems = checkTradeRows(trades, normalKnown)
    expect(aggProblems.map((p) => p.length)).toEqual(normalProblems.map((p) => p.length))
    expect(aggProblems[0].join('\n')).toContain('賣出股數比持有的多')
    expect(aggProblems[0].join('\n')).toContain('代號和股名對不起來，請核對')
    expect(aggProblems[0].join('\n')).toContain('和最近的價格差很多，請核對')
    expect(aggProblems[0].join('\n')).not.toContain('1,000')
    expect(aggProblems[0].join('\n')).not.toContain(SWEEP_TOKENS.holdingMain.name)
    expect(resolveKnownTradeName(SWEEP_TOKENS.holdingDup.code, aggKnown)).not.toBe(
      SWEEP_TOKENS.holdingDup.name
    )
    expect(describeTradeRow(trades[1], aggKnown)).not.toContain(SWEEP_TOKENS.holdingDup.name)

    const aggPreview = previewTradeApply({
      holdings: SWEEP_HOLDINGS,
      trades: [trades[1]],
      marketQuotes: SWEEP_MARKET_QUOTES,
      aggregateOnly: true,
    })
    const normalPreview = previewTradeApply({
      holdings: SWEEP_HOLDINGS,
      trades: [trades[1]],
      marketQuotes: SWEEP_MARKET_QUOTES,
      aggregateOnly: false,
    })
    expect(aggPreview.blockReasons.length).toBe(normalPreview.blockReasons.length)

    const step3Agg = render(
      h(TradeWizardStep3Preview, {
        preview: aggPreview,
        onBack: () => {},
        onApply: () => {},
        onRequestDisclaimer: () => {},
        disclaimerAcked: true,
        aggregateOnly: true,
      })
    )
    const step3AggText = collectAllExposedSurfaceStrings(step3Agg.container)
    expect(step3AggText).not.toContain(SWEEP_TOKENS.holdingDup.name)
    expect(step3AggText).not.toContain('-100 股')
    expect(step3AggText).not.toContain('前：')
    expect(step3AggText).not.toContain('後：')
    expect(step3AggText).toContain('這個組合不列單筆損益')
    step3Agg.unmount()

    const step3Normal = render(
      h(TradeWizardStep3Preview, {
        preview: normalPreview,
        onBack: () => {},
        onApply: () => {},
        onRequestDisclaimer: () => {},
        disclaimerAcked: true,
        aggregateOnly: false,
      })
    )
    const step3NormalText = collectAllExposedSurfaceStrings(step3Normal.container)
    expect(step3NormalText).toContain(SWEEP_TOKENS.holdingDup.name)
    expect(step3NormalText).toContain('前：')
    expect(step3NormalText).toContain('後：')
    step3Normal.unmount()
  })
})
