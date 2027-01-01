// @vitest-environment jsdom
// The header, dashboard, holdings page and overview must print the same totals for the same day.
// Everything from storage and /api/twse to the rendered page is real; the holdings are made up.
import { createElement as h } from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppRuntime } from '../../src/hooks/useAppRuntime.js'
import Header from '../../src/components/Header.jsx'
import { DashboardPanel } from '../../src/components/overview/DashboardPanel.jsx'
import { OverviewPanel } from '../../src/components/overview/OverviewPanel.jsx'
import HoldingsPanelChunk from '../../src/components/holdings/HoldingsPanelChunk.jsx'
import {
  MARKET_PRICE_CACHE_KEY,
  MARKET_PRICE_SYNC_KEY,
  PORTFOLIO_STORAGE_FIELDS,
} from '../../src/constants.js'
import { response } from '../fixtures/price-envelope.js'

vi.mock('../../src/hooks/useAutoEventCalendar.js', () => ({
  useAutoEventCalendar: () => ({ fetchAutoEvents: () => {} }),
}))
vi.mock('../../src/hooks/useDeferredAutoEventsFetch.js', () => ({
  useDeferredAutoEventsFetch: () => {},
}))
vi.mock('../../src/hooks/useTrackedStocksSync.js', () => ({ useTrackedStocksSync: () => {} }))
vi.mock('../../src/hooks/useWatchlistStorageSync.js', () => ({ useWatchlistStorageSync: () => {} }))
vi.mock('../../src/hooks/useEventLifecycleSync.js', () => ({ useEventLifecycleSync: () => {} }))
vi.mock('../../src/lib/dataAdapters/cronTargetsAdapter.js', () => ({
  fetchCronTargets: async () => null,
  isCronTargetUsable: () => false,
}))
vi.mock('../../src/hooks/useAppRuntimeHelperCatalog.js', async (original) => {
  const actual = await original()
  return {
    ...actual,
    APP_RUNTIME_CORE_LIFECYCLE_HELPERS: {
      ...actual.APP_RUNTIME_CORE_LIFECYCLE_HELPERS,
      migrateLegacyPortfolioStorageIfNeeded: async () => {},
      seedDemoinsiderIfNeeded: async () => {},
      applyTradeBackfillPatchesIfNeeded: async () => 0,
      ensurePortfolioRegistry: async () => ({
        portfolios: [{ id: 'me', name: '測試組合' }],
        activePortfolioId: 'me',
        viewMode: 'portfolio',
      }),
    },
  }
})

const stocks = Array.from({ length: 17 }, (_, index) => ({
  code: String(1101 + index),
  name: `測試股${index + 1}`,
  qty: 100,
  cost: 10,
  price: 11,
}))
const warrants = ['030001', '030002', '030003'].map((code, index) => ({
  code,
  name: `測試權證${index + 1}`,
  type: '權證',
  qty: 1000,
  cost: 2,
  price: 5,
}))
// Day P&L 17 x 100 x 1; value 17 x 100 x 12; P&L 17 x 100 x (12 - 10).
const COVERAGE = '17/20 檔有報價 · 截至 10/12 · 3 檔沒有當天報價，沒算在裡面'

let runtime
function Pages() {
  runtime = useAppRuntime()
  if (!runtime.ready) return null
  const { overview, dashboard, holdings, holdingsTable } = runtime.panelsData
  return h(
    MemoryRouter,
    null,
    h('div', { 'data-testid': 'page-header' }, h(Header, runtime.headerProps)),
    h('div', { 'data-testid': 'page-dashboard' }, h(DashboardPanel, dashboard)),
    h('div', { 'data-testid': 'page-overview' }, h(OverviewPanel, overview)),
    h(
      'div',
      { 'data-testid': 'page-holdings' },
      h(HoldingsPanelChunk, { panelProps: holdings, tableProps: holdingsTable })
    )
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-12T14:00:00+08:00'))
  const values = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }),
  })
  for (const field of PORTFOLIO_STORAGE_FIELDS)
    localStorage.setItem(`pf-me-${field.suffix}`, JSON.stringify(field.emptyFallback()))
  localStorage.setItem('pf-me-holdings-v2', JSON.stringify([...stocks, ...warrants]))
  // The previous session did quote the first warrant. That price must not pass as 10/12.
  localStorage.setItem(
    MARKET_PRICE_CACHE_KEY,
    JSON.stringify({
      marketDate: '2026-10-08',
      syncedAt: '2026-10-08T14:00:00+08:00',
      prices: { '030001': { price: 5, yesterday: 4, change: 1, changePct: 25 } },
    })
  )
  localStorage.setItem(
    MARKET_PRICE_SYNC_KEY,
    JSON.stringify({ marketDate: '2026-10-08', status: 'success' })
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options) => {
      if (String(url).includes('/api/twse'))
        return response({
          serverToday: '2026-10-12',
          msgArray: [
            ...stocks.map((row) => ({ c: row.code, d: '20261012', z: '12', o: '11', y: '11' })),
            // No trade today: the exchange still sends the previous close.
            { c: '030002', d: '20261012', z: '-', o: '-', h: '-', y: '5' },
          ],
        })
      if (String(url).includes('/api/close-price')) return response({ status: 'unavailable' })
      const action = options?.body ? JSON.parse(options.body).action : ''
      if (action === 'load-holdings') return response({ holdings: [], version: 'v1' })
      if (action === 'load-events') return response({ events: [] })
      if (String(url).includes('action=history')) return response({ history: [] })
      if (String(url).includes('research')) return response({ reports: [] })
      return response({ brain: null, ok: true, version: 'v2', data: [] })
    })
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('three warrants without a quote: every page shows the same totals, 17/20 and the date', async () => {
  render(h(Pages))
  await act(async () => {
    for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(50)
  })
  expect(runtime.ready).toBe(true)
  const header = within(screen.getByTestId('page-header'))
  const dashboard = within(screen.getByTestId('page-dashboard'))
  const overview = screen.getByTestId('page-overview')
  const holdings = within(screen.getByTestId('page-holdings'))

  // Total P&L
  expect(header.getByTestId('header-portfolio-pnl-money')).toHaveTextContent('+$3,400')
  expect(header.getByTestId('header-portfolio-pnl-percent')).toHaveTextContent('+20.00%')
  expect(holdings.getByTestId('holdings-glance-net-value')).toHaveTextContent('+$3,400')
  expect(overview).toHaveTextContent('總損益+3,400')

  // Total value: without the 15,000 of stored warrant prices
  expect(dashboard.getByTestId('dashboard-total-assets-value')).toHaveTextContent('20,400')
  expect(overview).toHaveTextContent('總市值20,400')

  // Day P&L
  expect(dashboard.getByTestId('dashboard-today-pnl-metric')).toHaveTextContent('+$1,700')

  // Coverage and date
  expect(header.getByTestId('header-portfolio-pnl-coverage')).toHaveTextContent(
    '17/20 檔有報價，3 檔沒算在裡面'
  )
  expect(header.getByTestId('header-portfolio-pnl-asof')).toHaveTextContent('截至 10/12 收盤')
  expect(dashboard.getByTestId('dashboard-pnl-coverage')).toHaveTextContent(COVERAGE)
  expect(holdings.getByTestId('holdings-glance-coverage')).toHaveTextContent(COVERAGE)
  expect(within(overview).getByTestId('overview-quote-coverage')).toHaveTextContent(COVERAGE)
  expect(holdings.getByTestId('holdings-glance-left-out')).toHaveTextContent(
    '測試權證1、測試權證2、測試權證3'
  )

  // 「本日」 on the holdings page is the same number as on the dashboard.
  act(() => holdings.getByTestId('holdings-glance-metric-toggle-today').click())
  expect(holdings.getByTestId('holdings-glance-net-value')).toHaveTextContent('+$1,700')
  expect(holdings.getByTestId('holdings-glance-coverage')).toHaveTextContent(COVERAGE)
})

it('cash plus a holding without a quote: no page turns the unknown P&L into 0', async () => {
  localStorage.setItem(
    'pf-me-holdings-v2',
    JSON.stringify([
      { code: '2330', name: '測試股', qty: 100, cost: 10, price: 11 },
      { code: 'CASH', name: '現金', type: '現金', qty: 1, cost: 5000, price: 5000 },
    ])
  )
  render(h(Pages))
  await act(async () => {
    for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(50)
  })
  const header = within(screen.getByTestId('page-header'))
  const dashboard = within(screen.getByTestId('page-dashboard'))
  const overview = screen.getByTestId('page-overview')
  const holdings = within(screen.getByTestId('page-holdings'))

  expect(runtime.headerProps.portfolioHeadlineEnvelope.money).toBeNull()
  expect(runtime.headerProps.portfolioHeadlineEnvelope.percent).toBeNull()
  expect(runtime.headerProps.portfolioSummaries[0]).toMatchObject({ totalPnl: null, retPct: null })
  expect(header.queryByTestId('header-portfolio-pnl-money')).toBeNull()
  expect(header.queryByTestId('header-portfolio-pnl-percent')).toBeNull()
  expect(dashboard.getByTestId('dashboard-today-pnl-value')).toHaveTextContent('—')
  expect(dashboard.getByTestId('dashboard-total-assets-value')).toHaveTextContent('5,000')
  expect(overview).toHaveTextContent('總損益—')
  expect(overview).not.toHaveTextContent(/[+-]?0\.0+%/)
  expect(holdings.getByTestId('holdings-glance-headline')).toHaveTextContent(
    '累積損益，待估暫不判斷。'
  )
  expect(holdings.getByTestId('holdings-glance-net-value')).toHaveTextContent('—')
})
