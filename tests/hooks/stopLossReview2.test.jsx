// @vitest-environment jsdom
import { createElement as h } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppRuntime } from '../../src/hooks/useAppRuntime.js'
import { __resetHolding52wRangeCacheForTests } from '../../src/hooks/useHolding52wRange.js'
import { __resetHoldingShareholdingCacheForTests } from '../../src/hooks/useHoldingShareholding.js'
import { __resetNewsFeedRequestCacheForTests } from '../../src/lib/newsPanelHelpers.js'
import { DashboardPanel } from '../../src/components/overview/DashboardPanel.jsx'
import HoldingsPanelChunk from '../../src/components/holdings/HoldingsPanelChunk.jsx'
import {
  MARKET_PRICE_CACHE_KEY,
  MARKET_PRICE_SYNC_KEY,
  PORTFOLIO_STORAGE_FIELDS,
} from '../../src/constants.js'
import { response } from '../fixtures/price-envelope.js'

const registryRef = {
  portfolios: [{ id: 'me', name: '測試組合' }],
  activePortfolioId: 'me',
  viewMode: 'portfolio',
}

vi.mock('../../src/hooks/useAutoEventCalendar.js', () => ({
  useAutoEventCalendar: () => ({ fetchAutoEvents: () => {} }),
}))
vi.mock('../../src/hooks/useDeferredAutoEventsFetch.js', () => ({
  useDeferredAutoEventsFetch: () => {},
}))
vi.mock('../../src/hooks/useTrackedStocksSync.js', () => ({
  useTrackedStocksSync: () => {},
}))
vi.mock('../../src/hooks/useWatchlistStorageSync.js', () => ({
  useWatchlistStorageSync: () => {},
}))
vi.mock('../../src/hooks/useEventLifecycleSync.js', () => ({
  useEventLifecycleSync: () => {},
}))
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
      ensurePortfolioRegistry: async () => registryRef,
    },
  }
})

afterEach(() => {
  registryRef.portfolios = [{ id: 'me', name: '測試組合' }]
  registryRef.activePortfolioId = 'me'
  registryRef.viewMode = 'portfolio'
  __resetHolding52wRangeCacheForTests()
  __resetHoldingShareholdingCacheForTests()
  __resetNewsFeedRequestCacheForTests()
  cleanup()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function Pages() {
  const r = useAppRuntime()
  if (!r.ready) return null
  const A = r.panelsActions || {}
  const D = r.panelsData
  return h(
    MemoryRouter,
    null,
    h('div', { 'data-testid': 'p-dash' }, h(DashboardPanel, { ...D.dashboard, ...A.dashboard })),
    h(
      'div',
      { 'data-testid': 'p-hold' },
      h(HoldingsPanelChunk, {
        panelProps: { ...D.holdings, ...A.holdings },
        tableProps: { ...D.holdingsTable, ...A.holdingsTable },
      })
    )
  )
}

const tick = (n = 80) =>
  act(async () => {
    for (let i = 0; i < n; i += 1) await vi.advanceTimersByTimeAsync(50)
  })

const STOCKS = [
  { code: '2330', name: '台積電', type: '股票', qty: 1000, cost: 900, price: 1000 },
  { code: '2317', name: '鴻海', type: '股票', qty: 1000, cost: 200, price: 160 }, // -20% triggered
  { code: '2454', name: '聯發科', type: '股票', qty: 1000, cost: 1000, price: 1050 },
  { code: '0050', name: '元大台灣50', type: 'ETF', qty: 1000, cost: 150, price: 155 },
  {
    code: '030001',
    name: '台積電測試01購',
    type: '權證',
    qty: 10000,
    cost: 1.2,
    price: 0.9, // -25% triggered
  },
]

const DEC24_PRICES = {
  2330: {
    price: 1000,
    yesterday: 990,
    change: 10,
    changePct: 1.01,
    asOf: '2026-12-24',
    source: 'twse-close',
  },
  2317: {
    price: 160,
    yesterday: 165,
    change: -5,
    changePct: -3.03,
    asOf: '2026-12-24',
    source: 'twse-close',
  },
  2454: {
    price: 1050,
    yesterday: 1040,
    change: 10,
    changePct: 0.96,
    asOf: '2026-12-24',
    source: 'twse-close',
  },
  '0050': {
    price: 155,
    yesterday: 154,
    change: 1,
    changePct: 0.65,
    asOf: '2026-12-24',
    source: 'twse-close',
  },
  '030001': {
    price: 0.9,
    yesterday: 0.95,
    change: -0.05,
    changePct: -5.26,
    asOf: '2026-12-24',
    source: 'twse-close',
  },
}

async function openPages({
  now = '2026-12-28T08:45:00+08:00',
  holdings = STOCKS,
  marketDate = '2026-12-24',
  prices = DEC24_PRICES,
  twseDown = true,
  routes = null,
  portfolio = { id: 'me', name: '測試組合' },
} = {}) {
  registryRef.portfolios = [portfolio]
  registryRef.activePortfolioId = portfolio.id
  registryRef.viewMode = 'portfolio'
  window.history.replaceState(null, '', '/')
  vi.useFakeTimers()
  vi.setSystemTime(new Date(now))
  const backing = new Map()
  const ls = {
    getItem: (k) => backing.get(k) ?? null,
    setItem: (k, v) => backing.set(k, String(v)),
    removeItem: (k) => backing.delete(k),
    key: (i) => [...backing.keys()][i] ?? null,
    get length() {
      return backing.size
    },
    clear: () => backing.clear(),
  }
  vi.stubGlobal('localStorage', ls)
  Object.defineProperty(window, 'localStorage', { configurable: true, value: ls })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (media) => ({
      matches: false,
      media,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }),
  })
  for (const field of PORTFOLIO_STORAGE_FIELDS) {
    ls.setItem(`pf-${portfolio.id}-${field.suffix}`, JSON.stringify(field.emptyFallback()))
  }
  ls.setItem(`pf-${portfolio.id}-holdings-v2`, JSON.stringify(holdings))
  ls.setItem(
    MARKET_PRICE_CACHE_KEY,
    JSON.stringify({
      marketDate,
      syncedAt: `${marketDate}T14:00:00+08:00`,
      prices,
    })
  )
  ls.setItem(
    MARKET_PRICE_SYNC_KEY,
    JSON.stringify({
      marketDate,
      serverToday: now.slice(0, 10),
      status: 'success',
    })
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options) => {
      const u = String(url)
      let action = ''
      try {
        action = JSON.parse(options?.body || '{}').action || ''
      } catch {
        action = ''
      }
      if (routes) {
        const res = await routes(u, action)
        if (res !== undefined) return res && typeof res.json === 'function' ? res : response(res)
      }
      if (u.includes('/api/twse')) {
        return twseDown
          ? new Response('{"error":"down"}', { status: 500 })
          : response({ serverToday: now.slice(0, 10), msgArray: [] })
      }
      if (u.includes('/api/close-price')) return response({ status: 'unavailable' })
      if (u.includes('/api/valuation')) return new Response(null, { status: 304 })
      if (u.includes('/api/finmind')) return response({ success: true, data: [] })
      if (action === 'load-holdings') return response({ holdings: [], version: 'v1' })
      if (action === 'load-events') return response({ events: [] })
      if (u.includes('action=history')) return response({ history: [] })
      if (u.includes('research')) return response({ reports: [] })
      return response({ brain: null, ok: true, version: 'v2', data: [] })
    })
  )
  render(h(Pages))
  await tick(80)
}

const dash = () => screen.getByTestId('p-dash')
const hold = () => screen.getByTestId('p-hold')
const tap = async (el, n = 40) => {
  await act(async () => {
    fireEvent.click(el)
  })
  await tick(n)
}

function countStopLossChips(container, selector) {
  return [...container.querySelectorAll(selector)].filter((el) =>
    (el.textContent || '').includes('停損')
  ).length
}

async function expectAllFiveSurfacesJudged(expectedCount = 2) {
  expect(within(hold()).getByTestId('holdings-glance-headline')).toHaveTextContent(
    `${expectedCount} 檔從買進跌 12% 以上`
  )
  expect(dash().textContent || '').toContain('台積電測試01購從買進到現在 -25.00%')
  expect(dash().textContent || '').not.toContain('今天收盤價尚未取得，暫不判斷停損與虧損風險。')

  await tap(within(hold()).getByTestId('holdings-glance-view-switcher-spectrum'), 30)
  expect(countStopLossChips(hold(), '[data-testid^="holdings-glance-spectrum-bar-"]')).toBe(
    expectedCount
  )

  await tap(within(hold()).getByTestId('holdings-glance-view-switcher-agate'), 30)
  expect(countStopLossChips(hold(), '[data-testid^="holdings-glance-agate-row-"]')).toBe(
    expectedCount
  )

  await tap(within(hold()).getByTestId('holdings-glance-view-switcher-list'), 30)
  expect(countStopLossChips(hold(), '[data-testid^="holding-row-"]')).toBe(expectedCount)
}

async function expectAllFiveSurfacesDeferred() {
  expect(within(hold()).getByTestId('holdings-glance-headline')).toHaveTextContent('暫不判斷停損')
  expect(dash().textContent || '').toContain('今天收盤價尚未取得，暫不判斷停損與虧損風險。')

  await tap(within(hold()).getByTestId('holdings-glance-view-switcher-spectrum'), 30)
  expect(countStopLossChips(hold(), '[data-testid^="holdings-glance-spectrum-bar-"]')).toBe(0)

  await tap(within(hold()).getByTestId('holdings-glance-view-switcher-agate'), 30)
  expect(countStopLossChips(hold(), '[data-testid^="holdings-glance-agate-row-"]')).toBe(0)

  await tap(within(hold()).getByTestId('holdings-glance-view-switcher-list'), 30)
  expect(countStopLossChips(hold(), '[data-testid^="holding-row-"]')).toBe(0)
}

describe('B-fix-15-review2 full-page checks', () => {
  it('evaluates 2 stop-losses on trading day 08:45 using previous close while header keeps 停在前一交易日', async () => {
    await openPages({ now: '2026-12-28T08:45:00+08:00' })
    expect(hold().textContent || '').toContain('停在前一交易日')
    await expectAllFiveSurfacesJudged(2)
  })

  it('evaluates at 13:34 and defers across all 5 surfaces at 13:36 when today close is missing', async () => {
    await openPages({ now: '2026-12-28T13:34:00+08:00' })
    await expectAllFiveSurfacesJudged(2)

    cleanup()
    await openPages({ now: '2026-12-28T13:36:00+08:00' })
    await expectAllFiveSurfacesDeferred()
  })

  it('switches automatically from judged (13:34) to deferred (13:36) without reloading', async () => {
    await openPages({ now: '2026-12-28T13:34:00+08:00' })
    await expectAllFiveSurfacesJudged(2)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    })
    await tick(20)

    await expectAllFiveSurfacesDeferred()
  })

  it('evaluates stop-losses on Saturday and market holidays', async () => {
    await openPages({ now: '2026-12-26T14:00:00+08:00' })
    await expectAllFiveSurfacesJudged(2)

    cleanup()
    await openPages({ now: '2026-12-25T14:00:00+08:00' })
    await expectAllFiveSurfacesJudged(2)
  })

  it('omits all stock names and codes from text and attributes in insider-compressed mode (1 and 2 triggered)', async () => {
    const forbidden = [
      '台積電測試01購',
      '台積電',
      '鴻海',
      '聯發科',
      '元大台灣50',
      '2330',
      '2317',
      '2454',
      '0050',
      '030001',
    ]
    const assertNoLeak = (root) => {
      const text = root.textContent || ''
      const attrValues = [...root.querySelectorAll('*')].flatMap((el) =>
        [...el.attributes].map((attr) => attr.value)
      )
      const haystack = `${text}\n${attrValues.join('\n')}`
      for (const token of forbidden) {
        expect(haystack).not.toContain(token)
      }
    }

    await openPages({
      now: '2026-12-28T08:45:00+08:00',
      portfolio: { id: 'ins', name: '合規組合', type: 'insider' },
    })
    expect(within(hold()).getByTestId('holdings-glance-header-summary')).toHaveTextContent(
      '2 檔從買進跌 12% 以上'
    )
    assertNoLeak(hold())
    assertNoLeak(dash())

    cleanup()
    await openPages({
      now: '2026-12-28T08:45:00+08:00',
      holdings: STOCKS.slice(0, 4),
      portfolio: { id: 'ins', name: '合規組合', type: 'insider' },
    })
    expect(within(hold()).getByTestId('holdings-glance-header-summary')).toHaveTextContent(
      '1 檔從買進跌 12% 以上'
    )
    assertNoLeak(hold())
    assertNoLeak(dash())
  })

  it('shows（日期不明）across spectrum, agate, list, and drawer when a stale price has no date', async () => {
    const mixedPrices = {
      2330: { ...DEC24_PRICES['2330'], asOf: '2026-12-28' },
      2317: { ...DEC24_PRICES['2317'], asOf: '2026-12-28' },
      2454: { ...DEC24_PRICES['2454'], asOf: '2026-12-28' },
      '0050': { ...DEC24_PRICES['0050'], asOf: '2026-12-28' },
      '030001': {
        price: 0.9,
        yesterday: 0.9,
        change: 0,
        changePct: 0,
        unconfirmed: true,
      },
    }
    await openPages({
      now: '2026-12-28T14:00:00+08:00',
      marketDate: '2026-12-28',
      prices: mixedPrices,
      twseDown: true,
    })

    await tap(within(hold()).getByTestId('holdings-glance-view-switcher-spectrum'), 30)
    expect(
      within(hold()).getByTestId('holdings-glance-spectrum-bar-030001').textContent || ''
    ).toContain('（日期不明）')

    await tap(within(hold()).getByTestId('holdings-glance-view-switcher-agate'), 30)
    expect(
      within(hold()).getByTestId('holdings-glance-agate-row-030001').textContent || ''
    ).toContain('（日期不明）')

    await tap(within(hold()).getByTestId('holdings-glance-view-switcher-list'), 30)
    const row = within(hold()).getByTestId('holding-row-030001')
    expect(row.textContent || '').toContain('（日期不明）')

    await tap(row, 40)
    const expanded = within(hold()).getByTestId('holding-editorial-expanded-030001')
    expect(expanded.textContent || '').toContain('（日期不明）')
    await tap(within(expanded).getByRole('button', { name: /展開完整詳情/ }), 120)
    const pane = document.querySelector('[data-testid^="holding-detail-pane"]')
    expect(pane).toBeTruthy()
    expect(pane.textContent || '').toContain('（日期不明）')
    expect(pane.textContent || '').not.toContain('資料日期待補')
  })

  it('keeps（截至 M/D）when a stale price has a known date', async () => {
    const mixedPrices = {
      2330: { ...DEC24_PRICES['2330'], asOf: '2026-12-28' },
      2317: { ...DEC24_PRICES['2317'], asOf: '2026-12-28' },
      2454: { ...DEC24_PRICES['2454'], asOf: '2026-12-28' },
      '0050': { ...DEC24_PRICES['0050'], asOf: '2026-12-28' },
      '030001': { ...DEC24_PRICES['030001'], asOf: '2026-12-24' },
    }
    await openPages({
      now: '2026-12-28T14:00:00+08:00',
      marketDate: '2026-12-28',
      prices: mixedPrices,
      twseDown: true,
    })

    await tap(within(hold()).getByTestId('holdings-glance-view-switcher-list'), 30)
    expect(within(hold()).getByTestId('holding-row-030001').textContent || '').toContain(
      '（截至 12/24）'
    )
  })

  it('preserves explicit holding tag while hiding derived 停損 chips at 13:36 without today close', async () => {
    const holdingsWithCustomTag = STOCKS.map((row) =>
      row.code === '2330' ? { ...row, tag: '自訂觀察' } : row
    )
    await openPages({
      now: '2026-12-28T13:36:00+08:00',
      holdings: holdingsWithCustomTag,
      twseDown: true,
    })

    await tap(within(hold()).getByTestId('holdings-glance-view-switcher-list'), 30)
    expect(within(hold()).getByTestId('holding-row-2330').textContent || '').toContain('自訂觀察')
    expect(countStopLossChips(hold(), '[data-testid^="holding-row-"]')).toBe(0)
  })
})
