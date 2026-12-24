// @vitest-environment jsdom
import { createElement as h } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChipsPanel } from '../../src/components/chips/ChipsPanel.jsx'
import { TradePanel } from '../../src/components/trade/TradePanel.jsx'
import { NewsAnalysisPanel } from '../../src/components/news/NewsPanel.jsx'
import { EventsPanel } from '../../src/components/events/EventsPanel.jsx'
import { WatchlistPanel } from '../../src/components/watchlist/WatchlistPanel.jsx'
import { LogPanel } from '../../src/components/log/LogPanel.jsx'
import { MorningNoteSection } from '../../src/components/reports/MorningNoteSection.jsx'
import { StockBreakdownSection } from '../../src/components/reports/StockBreakdownSection.jsx'
import { usePortfolioDerivedData } from '../../src/hooks/usePortfolioDerivedData.js'
import { buildWeeklyExportViewModel } from '../../src/lib/weeklyExportViewModel.js'
import {
  buildWeeklyPdfDataFromViewModel,
  renderWeeklyReportText,
} from '../../src/lib/weeklyExportAdapters.js'
import { resolveViewMode } from '../../src/lib/viewModeContract.js'

const FAKE_STOCKS = [
  { code: '9901', name: '甲股', qty: 1000, cost: 900, price: 950, alert: '甲股法說提醒' },
  { code: '9902', name: '乙股', qty: 2000, cost: 180, price: 170 },
  { code: '9903', name: '丙股', qty: 500, cost: 1100, price: 1200 },
]
const FAKE_TOKENS = FAKE_STOCKS.flatMap((s) => [s.code, s.name])

const FAKE_TRADE_LOG = [
  {
    id: 'log-1',
    date: '2026/12/23',
    time: '10:30',
    loggedAt: '2026-12-23T02:30:00Z',
    action: '買進',
    code: '9901',
    name: '甲股',
    qty: 1000,
    price: 900,
    amount: 900000,
    memo: '9901 測試成交',
  },
]

const FAKE_NEWS_EVENTS = [
  {
    id: 'ev-stock-1',
    title: '甲股法說會即將登場',
    detail: '關注 9901 毛利率展望',
    date: '2026/12/29',
    eventDate: '2026-12-29',
    stocks: ['9901'],
    stockCodes: ['9901'],
    recordType: 'event',
    status: 'pending',
    eventType: 'conference',
  },
  {
    id: 'ev-untagged-title',
    title: '甲股法說時間調整',
    detail: '尚未標股號的事件標題',
    date: '2026/12/28',
    eventDate: '2026-12-28',
    stocks: [],
    stockCodes: [],
    recordType: 'event',
    status: 'pending',
    eventType: 'conference',
  },
  {
    id: 'ev-untagged-detail',
    title: '供應鏈觀察',
    detail: '關注乙股毛利率變化',
    date: '2026/12/27',
    eventDate: '2026-12-27',
    stocks: [],
    stockCodes: [],
    recordType: 'event',
    status: 'pending',
    eventType: 'macro',
  },
  {
    id: 'news-stock-1',
    title: '乙股 AI 伺服器出貨增溫',
    detail: '9902 供應鏈拉貨',
    date: '2026/12/24',
    pubDate: '2026-12-24T08:00:00+08:00',
    stocks: ['9902'],
    stockCodes: ['9902'],
    recordType: 'news',
    status: 'tracking',
    link: 'https://example.com/9902',
  },
  {
    id: 'ev-macro-1',
    title: '美國 CPI 公布',
    detail: '總經數據觀察',
    date: '2026/12/30',
    eventDate: '2026-12-30',
    stocks: [],
    stockCodes: [],
    recordType: 'event',
    status: 'pending',
    eventType: 'macro',
  },
  {
    id: 'ev-macro-partial',
    title: '甲級債券殖利率走勢',
    detail: '總經債市觀察',
    date: '2026/12/31',
    eventDate: '2026-12-31',
    stocks: [],
    stockCodes: [],
    recordType: 'event',
    status: 'pending',
    eventType: 'macro',
  },
]

const FAKE_WATCHLIST_ROWS = [
  {
    item: {
      code: '9903',
      name: '丙股',
      entryPrice: 1100,
      currentPrice: 1200,
      priceSource: 'market',
      status: '觀察中',
      note: '留意法說',
    },
    relatedEvents: [],
    eventsChecked: false,
    hits: 0,
    misses: 0,
    pendingCount: 0,
    trackingCount: 0,
  },
]

function collectExposedStrings(root) {
  const values = [root.textContent || '']
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
  let node = root
  while (node) {
    if (node instanceof Element) {
      for (const attr of node.attributes) {
        if (
          attr.name === 'title' ||
          attr.name === 'aria-label' ||
          attr.name === 'placeholder' ||
          attr.name.startsWith('data-')
        ) {
          values.push(attr.value)
        }
      }
    }
    node = walker.nextNode()
  }
  return values.join('\n')
}

function expectNoStockIdentity(root, tokens = FAKE_TOKENS) {
  const combined = collectExposedStrings(root)
  for (const token of tokens) {
    expect(combined, `leaked token "${token}" in DOM or attrs`).not.toContain(token)
  }
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
}

function installRealStorage() {
  const map = new Map()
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

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('aggregate-only (insider-compressed) hides individual stocks across all surfaces', () => {
  it('ChipsPanel hides all stock codes/names/held dots and never fetches per-stock chips', () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)
    const client = makeQueryClient()

    const demoData = {
      flow: [{ sector: '半導體', amt: 12.5, held: true }],
      weeklyVerdict: {
        highlight: '測試',
        remainder: '標題',
        body: '內容',
        statNumerator: 1,
        statDenominator: 1,
        statCaption: '持倉族群',
      },
      radarCards: [
        {
          code: '9901',
          name: '甲股',
          industry: '半導體',
          headline: '測試雷達標題',
          trendLabel: '5 日籌碼',
          trend: [1, 2, 3, 2, 4],
          stats: [
            { k: '外資', v: '+10' },
            { k: '投信', v: '+2' },
          ],
          relation: '持股',
        },
      ],
      focusCards: [
        {
          code: '9902',
          name: '乙股',
          tone: 'warn',
          tag: '分歧',
          headline: '乙股焦點',
          chartLabel: '5 日背離',
          price: [100, 102, 101, 103, 105],
          chips: [10, 8, 5, 2, -1],
          body: '測試內容',
        },
      ],
      holdingsByCode: {
        9901: { inst: 10, big: 1, margin: -5, verdict: '中性' },
      },
    }

    const { container, rerender } = render(
      h(
        QueryClientProvider,
        { client },
        h(ChipsPanel, {
          holdings: FAKE_STOCKS,
          portfolioId: 'demoinsider',
          resolvedTradingDay: '2026-12-24',
          isDemo: true,
          demoData,
          viewMode: 'insider-compressed',
        })
      )
    )

    expect(screen.getByTestId('chips-aggregate-only-notice')).toHaveTextContent(
      '這個組合只看合計，不列個股籌碼。'
    )
    expect(container.querySelector('[data-flow-held="true"]')).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
    expectNoStockIdentity(container)

    rerender(
      h(
        QueryClientProvider,
        { client },
        h(ChipsPanel, {
          holdings: FAKE_STOCKS,
          portfolioId: 'me',
          resolvedTradingDay: '2026-12-24',
          isDemo: true,
          demoData,
          viewMode: 'owner',
        })
      )
    )
    expect(screen.queryByTestId('chips-aggregate-only-notice')).toBeNull()
    expect(container.textContent).toContain('9901')
    expect(container.textContent).toContain('甲股')

    // Switching back to insider-compressed hides everything immediately
    rerender(
      h(
        QueryClientProvider,
        { client },
        h(ChipsPanel, {
          holdings: FAKE_STOCKS,
          portfolioId: 'demoinsider',
          resolvedTradingDay: '2026-12-24',
          isDemo: true,
          demoData,
          viewMode: 'insider-compressed',
        })
      )
    )
    expectNoStockIdentity(container)
  })

  it('TradePanel hides existing holdings and last upload codes, while keeping trade entry open', () => {
    installRealStorage()
    const { container, rerender } = render(
      h(TradePanel, {
        portfolioId: 'demoinsider',
        holdings: FAKE_STOCKS,
        tradeLog: FAKE_TRADE_LOG,
        watchlist: [],
        marketQuotes: {},
        viewMode: 'insider-compressed',
        toSlashDate: () => '2026/12/24',
      })
    )

    expect(screen.getByTestId('trade-holding-scope-aggregate-only')).toHaveTextContent(
      '這個組合只看合計，不列現有持股明細。'
    )
    expect(screen.queryByTestId('trade-last-upload-codes')).toBeNull()
    expect(screen.getByTestId('trade-wizard')).toBeInTheDocument()
    expectNoStockIdentity(container)

    // User can enter their own manual trade and see it on step 2/3, without revealing prior qty
    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '9901' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '甲股' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '500' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '955' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    expect(screen.getByTestId('trade-holding-scope-aggregate-only')).toBeInTheDocument()
    expect(screen.queryByText(/目前持倉.*9901/)).toBeNull()

    rerender(
      h(TradePanel, {
        portfolioId: 'me',
        holdings: FAKE_STOCKS,
        tradeLog: FAKE_TRADE_LOG,
        watchlist: [],
        marketQuotes: {},
        viewMode: 'owner',
        toSlashDate: () => '2026/12/24',
      })
    )
    expect(screen.queryByTestId('trade-holding-scope-aggregate-only')).toBeNull()
    expect(screen.getByTestId('trade-last-upload-codes')).toHaveTextContent('9901 甲股')
    expect(container.querySelector('[data-trade-holding-code="9901"]')).toBeTruthy()
  })

  it('NewsAnalysisPanel hides all stock codes/names and news items in aggregate-only mode', () => {
    const loadCoverageSpy = vi.fn()
    const { container, rerender } = render(
      h(NewsAnalysisPanel, {
        filteredEvents: FAKE_NEWS_EVENTS,
        newsEvents: FAKE_NEWS_EVENTS,
        holdingCodes: FAKE_STOCKS.map((s) => s.code),
        holdings: FAKE_STOCKS,
        onLoadCoverage: loadCoverageSpy,
        resolvedTradingDay: '2026-12-24',
        viewMode: 'insider-compressed',
      })
    )

    expect(screen.getByTestId('news-aggregate-only-notice')).toHaveTextContent(
      '這個組合只看合計，不列個股新聞與持股相關情報。'
    )
    expect(loadCoverageSpy).not.toHaveBeenCalled()
    expectNoStockIdentity(container)

    rerender(
      h(NewsAnalysisPanel, {
        filteredEvents: FAKE_NEWS_EVENTS,
        newsEvents: FAKE_NEWS_EVENTS,
        holdingCodes: FAKE_STOCKS.map((s) => s.code),
        holdings: FAKE_STOCKS,
        onLoadCoverage: loadCoverageSpy,
        resolvedTradingDay: '2026-12-24',
        viewMode: 'owner',
      })
    )
    expect(screen.queryByTestId('news-aggregate-only-notice')).toBeNull()
    expect(container.textContent).toContain('9902')
  })

  it('EventsPanel, WatchlistPanel, LogPanel, MorningNoteSection, and StockBreakdownSection hide individual stocks in aggregate-only mode', () => {
    const operatingContext = {
      portfolio: { id: 'demoinsider', name: '示範乙' },
      holdingsCount: 3,
      attentionCount: 1,
      attentionSummary: '',
      refreshBacklogCount: 1,
      refreshBacklogItems: [],
      nextActionLabel: '目前還有 1 檔尚未取得目標價',
      focus: null,
    }

    // EventsPanel
    const eventsRender = render(
      h(EventsPanel, {
        filterType: '全部',
        setFilterType: () => {},
        filteredEvents: FAKE_NEWS_EVENTS,
        eventSourceEvents: FAKE_NEWS_EVENTS,
        operatingContext,
        holdingCodes: FAKE_STOCKS.map((s) => s.code),
        holdings: FAKE_STOCKS,
        calendarLoading: false,
        viewMode: 'insider-compressed',
      })
    )
    expect(screen.getByTestId('events-aggregate-only-notice')).toBeInTheDocument()
    expect(eventsRender.container.textContent).toContain('美國 CPI 公布')
    expect(eventsRender.container.textContent).toContain('甲級債券殖利率走勢')
    expectNoStockIdentity(eventsRender.container)
    eventsRender.rerender(
      h(EventsPanel, {
        filterType: '全部',
        setFilterType: () => {},
        filteredEvents: FAKE_NEWS_EVENTS,
        eventSourceEvents: FAKE_NEWS_EVENTS,
        operatingContext,
        holdingCodes: FAKE_STOCKS.map((s) => s.code),
        holdings: FAKE_STOCKS,
        calendarLoading: false,
        viewMode: 'owner',
      })
    )
    expect(eventsRender.container.textContent).toContain('甲股')
    eventsRender.unmount()

    // WatchlistPanel
    const watchRender = render(
      h(WatchlistPanel, {
        watchlistFocus: { item: FAKE_WATCHLIST_ROWS[0].item, summary: '丙股觀察' },
        watchlistRows: FAKE_WATCHLIST_ROWS,
        expandedStock: null,
        setExpandedStock: () => {},
        operatingContext,
        viewMode: 'insider-compressed',
      })
    )
    expect(screen.getByTestId('watchlist-aggregate-only-notice')).toBeInTheDocument()
    expectNoStockIdentity(watchRender.container)
    watchRender.rerender(
      h(WatchlistPanel, {
        watchlistFocus: { item: FAKE_WATCHLIST_ROWS[0].item, summary: '丙股觀察' },
        watchlistRows: FAKE_WATCHLIST_ROWS,
        expandedStock: null,
        setExpandedStock: () => {},
        operatingContext,
        viewMode: 'owner',
      })
    )
    expect(watchRender.container.textContent).toContain('丙股')
    watchRender.unmount()

    // LogPanel
    const fetchSpy = vi.fn(
      async () => new Response(JSON.stringify({ entries: [] }), { status: 200 })
    )
    vi.stubGlobal('fetch', fetchSpy)
    const logRender = render(
      h(LogPanel, {
        tradeLog: FAKE_TRADE_LOG,
        portfolioId: 'demoinsider',
        viewMode: 'insider-compressed',
      })
    )
    expect(screen.getByTestId('trade-log-aggregate-only-notice')).toBeInTheDocument()
    expect(fetchSpy).not.toHaveBeenCalled()
    expectNoStockIdentity(logRender.container)
    logRender.rerender(
      h(LogPanel, {
        tradeLog: FAKE_TRADE_LOG,
        portfolioId: 'me',
        viewMode: 'owner',
      })
    )
    expect(logRender.container.textContent).toContain('9901')
    logRender.unmount()

    // MorningNoteSection (legacy branch)
    const morningRender = render(
      h(MorningNoteSection, {
        viewMode: 'insider-compressed',
        holdings: FAKE_STOCKS,
        morningNote: {
          resolvedTradingDay: '2026-12-24',
          marketDate: '2026-12-24',
          staleStatus: 'fresh',
          sections: {
            todayEvents: FAKE_NEWS_EVENTS,
            holdingStatus: [{ code: '9901', name: '甲股', conviction: 'high' }],
            watchlistAlerts: [{ code: '9903', name: '丙股', entryPrice: 1100 }],
            announcements: [{ code: '9902', name: '乙股', title: '乙股重訊' }],
          },
        },
      })
    )
    expectNoStockIdentity(morningRender.container)
    expect(morningRender.container.textContent).toContain('美國 CPI 公布')
    expect(morningRender.container.textContent).toContain('甲級債券殖利率走勢')
    morningRender.unmount()

    // StockBreakdownSection defense-in-depth
    const breakdownRender = render(
      h(StockBreakdownSection, {
        viewMode: 'insider-compressed',
        holdings: FAKE_STOCKS,
        dailyReport: {
          id: 'r1',
          analysisStatus: 'succeeded',
          stockBreakdownRows: [{ code: '9901', name: '甲股', rowKind: 'ai', verdict: '甲股觀察' }],
        },
      })
    )
    expect(breakdownRender.container.innerHTML).toBe('')
  })

  it('weekly export Markdown & PDF strip individual stock names/codes/alerts in aggregate-only mode', () => {
    const model = buildWeeklyExportViewModel({
      portfolio: { id: 'demoinsider', name: '示範乙', complianceMode: 'insider' },
      portfolioName: '示範乙',
      viewMode: resolveViewMode({ portfolio: { id: 'demoinsider', complianceMode: 'insider' } }),
      complianceMode: 'insider',
      holdings: FAKE_STOCKS,
      watchlist: [FAKE_WATCHLIST_ROWS[0].item],
      newsEvents: FAKE_NEWS_EVENTS,
      analysisHistory: [{ date: '2026/12/23', aiInsight: '甲股 9901 展望' }],
      now: new Date('2026-12-24T12:00:00Z'),
    })
    const md = renderWeeklyReportText(model)
    const pdfJson = JSON.stringify(buildWeeklyPdfDataFromViewModel(model))
    for (const token of FAKE_TOKENS) {
      expect(md).not.toContain(token)
      expect(pdfJson).not.toContain(token)
    }
    expect(md).toContain('這個組合只看合計，不列個股明細。')
    expect(md).toContain('這個組合只看合計，不列觀察股明細。')
    expect(pdfJson).toContain('這個組合只看合計，不列個股明細。')
  })

  it('usePortfolioDerivedData switches viewMode to insider-compressed immediately during portfolioSwitching (zero flash)', () => {
    const { result } = renderHook(() =>
      usePortfolioDerivedData({
        holdings: FAKE_STOCKS,
        watchlist: [],
        sortBy: 'code',
        holdingDossiers: [],
        targets: {},
        fundamentals: {},
        analystReports: {},
        theses: [],
        newsEvents: [],
        researchHistory: [],
        strategyBrain: null,
        marketPriceCache: { prices: {} },
        marketPriceSync: {},
        activePortfolioId: 'me',
        portfolioSummaries: [
          { id: 'me', name: '我', isOwner: true },
          { id: 'demoinsider', name: '示範乙', complianceMode: 'insider' },
        ],
        portfolioSwitching: true,
        switchingToPortfolioId: 'demoinsider',
        viewMode: 'portfolio',
        currentUser: 'me',
        portfolioNotes: {},
        reportRefreshMeta: {},
        helpers: {
          normalizeHoldingDossiers: (x) => x || [],
          buildHoldingDossiers: () => [],
          getHoldingMarketValue: () => 0,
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
          OWNER_PORTFOLIO_ID: 'me',
          PORTFOLIO_VIEW_MODE: 'portfolio',
          OVERVIEW_VIEW_MODE: 'overview',
          STOCK_META: {},
        },
      })
    )
    expect(result.current.viewMode).toBe('insider-compressed')
    expect(result.current.coverageState).toBe('aggregate-only')
    expect(result.current.todayAlertSummary).toBe('1 項提醒')
    expect(result.current.todayAlertSummary).not.toContain('甲股')
  })
})
