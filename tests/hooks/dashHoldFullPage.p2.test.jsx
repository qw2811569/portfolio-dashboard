// @vitest-environment jsdom
import { createElement as h } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppRuntime } from '../../src/hooks/useAppRuntime.js'
import { __resetHolding52wRangeCacheForTests } from '../../src/hooks/useHolding52wRange.js'
import { __resetHoldingShareholdingCacheForTests } from '../../src/hooks/useHoldingShareholding.js'
import { __resetNewsFeedRequestCacheForTests } from '../../src/lib/newsPanelHelpers.js'
import HoldingsPanelChunk from '../../src/components/holdings/HoldingsPanelChunk.jsx'
import {
  MARKET_PRICE_CACHE_KEY,
  MARKET_PRICE_SYNC_KEY,
  PORTFOLIO_STORAGE_FIELDS,
} from '../../src/constants.js'
import { getTrackedStocksSyncStorageKey } from '../../src/lib/trackedStocksSync.js'
import { response } from '../fixtures/price-envelope.js'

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
      ensurePortfolioRegistry: async () => ({
        portfolios: [{ id: 'me', name: '測試組合' }],
        activePortfolioId: 'me',
        viewMode: 'portfolio',
      }),
    },
  }
})

afterEach(() => {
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

const day = (n, base = '2026-12-24') => {
  const d = new Date(`${base}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - n)
  return d.toISOString().slice(0, 10)
}

const weekdays = (count, from = '2026-12-23') => {
  const out = []
  for (let i = 0; out.length < count; i += 1) {
    const s = day(i, from)
    const w = new Date(`${s}T00:00:00Z`).getUTCDay()
    if (w && w !== 6) out.push(s)
  }
  return out
}

const STOCKS = [
  ['9901', '測試甲', 1000, 100, 110],
  ['9902', '測試乙', 1000, 100, 80],
  ['9903', '測試丙', 2000, 50, 40],
  ['9904', '測試丁', 1000, 200, 198],
  ['9905', '測試戊', 1000, 60, 60],
].map(([code, name, qty, cost, price]) => ({ code, name, qty, cost, price }))

const DEFAULT_CLOSE = {
  9901: [112, 110],
  9902: [79, 80],
  9903: [40.5, 40],
  9904: [199, 198],
  9905: [60, 61],
}

const makeQuotes = (map = DEFAULT_CLOSE) =>
  STOCKS.filter((s) => map[s.code]).map((s) => ({
    c: s.code,
    d: '20261224',
    t: '13:30:00',
    z: String(map[s.code][0]),
    o: String(map[s.code][1]),
    y: String(map[s.code][1]),
  }))

const D5 = weekdays(240, '2026-12-23')

function finmindPayload(urlStr, over = {}) {
  const q = new URL(urlStr, 'http://localhost').searchParams
  const code = q.get('code')
  const dataset = q.get('dataset')
  const base = {
    institutional: D5.slice(0, 20).map((date, i) => ({
      date,
      foreign: 100000 * (i + 1),
      investment: 0,
      dealer: 0,
    })),
    valuation: D5.slice(0, 100).map((date, i) => ({
      date,
      per: 14 + (i % 100) / 10,
      pbr: i === 0 ? 1.6 : 1.2 + (i % 100) / 100,
      dividendYield: i === 0 ? 4 : 3 + (i % 100) / 50,
    })),
    revenue: [{ date: '2026-12-10', revenueMonth: '2026-11', revenueYoY: 10, revenue: 1e9 }],
    shareholding: D5.slice(0, 20).map((date, i) => ({
      date,
      foreignShareRatio: 30 - i * 0.1,
      foreignUpperLimitRatio: 100,
    })),
    price: D5.slice(0, 240).map((date, i) => ({
      date,
      open: 100,
      high: 130,
      low: 70,
      close: i === 0 && code === '9901' ? 110 : 100,
      max: 130,
      min: 70,
      spread: 0,
    })),
  }
  return {
    success: true,
    code,
    dataset,
    data: { ...base, ...over }[dataset] || [],
  }
}

async function openPages({
  holdings = STOCKS,
  twse = makeQuotes(),
  prices = {},
  store = {},
  raw = {},
  over = {},
  routes = null,
} = {}) {
  window.history.replaceState(null, '', '/')
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-24T22:30:00+08:00'))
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
    ls.setItem(`pf-me-${field.suffix}`, JSON.stringify(field.emptyFallback()))
  }
  ls.setItem('pf-me-holdings-v2', JSON.stringify(holdings))
  for (const [k, v] of Object.entries(store)) {
    ls.setItem(`pf-me-${k}`, JSON.stringify(v))
  }
  for (const [k, v] of Object.entries(raw)) {
    ls.setItem(k, typeof v === 'string' ? v : JSON.stringify(v))
  }
  ls.setItem(
    MARKET_PRICE_CACHE_KEY,
    JSON.stringify({
      marketDate: '2026-12-23',
      syncedAt: '2026-12-23T14:00:00+08:00',
      prices,
    })
  )
  ls.setItem(MARKET_PRICE_SYNC_KEY, JSON.stringify({ marketDate: '2026-12-23', status: 'success' }))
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
      if (u.includes('/api/twse')) return response({ serverToday: '2026-12-24', msgArray: twse })
      if (u.includes('/api/close-price')) return response({ status: 'unavailable' })
      if (u.includes('/api/valuation')) return new Response(null, { status: 304 })
      if (u.includes('/api/finmind')) return response(finmindPayload(u, over))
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

const hold = () => screen.getByTestId('p-hold')
const tap = async (el, n = 40) => {
  await act(async () => {
    fireEvent.click(el)
  })
  await tick(n)
}

describe('B-fix-13 Section 2 full-page checks (H-17, H-2, P-7, P-16, P-17)', () => {
  it('H-17: replaces misleading tracked-stocks badge with close-price sync failure notice when price sync fails', async () => {
    const prevPrices = Object.fromEntries(
      STOCKS.map((s) => [
        s.code,
        {
          price: s.price,
          yesterday: s.price,
          change: 0,
          changePct: 0,
          asOf: '2026-12-23',
          source: 'twse-close',
        },
      ])
    )
    await openPages({
      prices: prevPrices,
      raw: {
        [getTrackedStocksSyncStorageKey('me')]: {
          portfolioId: 'me',
          status: 'fresh',
          lastSyncedAt: '2026-12-24T14:30:00.000Z',
          totalTracked: STOCKS.length,
        },
      },
      routes: async (u) => {
        if (u.includes('/api/twse')) return new Response('{"error":"down"}', { status: 500 })
        if (u.includes('/api/finmind') && u.includes('dataset=price')) {
          return new Response('{"error":"down"}', { status: 500 })
        }
        return undefined
      },
    })

    await tap(within(hold()).getByTestId('holdings-refresh-prices'), 120)

    expect(within(hold()).queryByTestId('tracked-stocks-sync-badge')).toBeNull()
    expect(hold().textContent).not.toContain('已同步 12/24 22:30')
    expect(within(hold()).getByTestId('holdings-price-sync-failed')).toHaveTextContent(
      '12/24 22:30 收盤價同步失敗，現在是 12/23 的價'
    )
  })

  it('H-17 control: keeps tracked-stocks badge visible when close-price sync succeeds', async () => {
    await openPages({
      raw: {
        [getTrackedStocksSyncStorageKey('me')]: {
          portfolioId: 'me',
          status: 'fresh',
          lastSyncedAt: '2026-12-24T14:30:00.000Z',
          totalTracked: STOCKS.length,
        },
      },
    })

    expect(within(hold()).queryByTestId('holdings-price-sync-failed')).toBeNull()
    expect(within(hold()).getByTestId('tracked-stocks-sync-badge')).toHaveTextContent(
      '已同步 12/24 22:30'
    )
  })

  it('H-2: keeps header net value and quote coverage on the full portfolio when list filter chips narrow rows', async () => {
    await openPages()
    await tap(within(hold()).getByTestId('holdings-glance-view-switcher-list'), 60)

    const netBefore = within(hold()).getByTestId('holdings-glance-net-value').textContent
    const coverageBefore = within(hold()).getByTestId('holdings-glance-coverage').textContent
    const rowsBefore = hold().querySelectorAll('[data-testid^="holding-row-"]').length
    expect(rowsBefore).toBe(5)
    expect(coverageBefore).toContain('5/5 檔有報價')

    const lossChip = within(hold())
      .getAllByRole('button')
      .find((btn) => /^賠/.test(btn.textContent?.trim() || ''))
    expect(lossChip).toBeTruthy()
    await tap(lossChip, 40)

    const rowsAfter = hold().querySelectorAll('[data-testid^="holding-row-"]').length
    expect(rowsAfter).toBe(3)
    expect(within(hold()).getByTestId('holdings-glance-net-value').textContent).toBe(netBefore)
    expect(within(hold()).getByTestId('holdings-glance-coverage').textContent).toBe(coverageBefore)
  })

  it('P-7: shows the as-of date next to the 5-day institutional flow summary in the drawer', async () => {
    await openPages({
      over: {
        institutional: weekdays(5, '2026-12-10').map((date, i) => ({
          date,
          foreign: 100000 * (i + 1),
          investment: 0,
          dealer: 0,
        })),
      },
    })

    await tap(within(hold()).getByTestId('holdings-glance-spectrum-bar-9902'), 160)
    const pane = document.querySelector('[data-testid^="holding-detail-pane"]')
    expect(pane).toBeTruthy()
    expect(within(pane).getByText('三大法人 5 日累計 +1,500 張')).toBeInTheDocument()
    expect(within(pane).getByTestId('holding-drawer-flow-as-of')).toHaveTextContent(
      '（截至 12/10）'
    )
  })

  it('P-16: sorts drawer industry news newest-first, shows M/D dates instead of -7d, and makes links clickable', async () => {
    const makeNews = (n) => ({
      id: `p16-${n}`,
      title: `${n} 天前的消息`,
      detail: 'x',
      date: day(n).replaceAll('-', '/'),
      pubDate: `${day(n)}T09:00:00+08:00`,
      source: '測試報',
      link: `https://example.com/news/${n}`,
      stocks: ['測試甲 9901'],
      recordType: 'news',
      status: 'tracking',
    })
    await openPages({
      store: { 'news-events-v1': [7, 5, 3, 1, 0].map(makeNews) },
    })

    await tap(within(hold()).getByTestId('holdings-glance-spectrum-bar-9901'), 160)
    const pane = document.querySelector('[data-testid^="holding-detail-pane"]')
    const card = within(pane).getByTestId('industry-news-card')
    const initialTitles = within(card).getAllByTestId('industry-news-title')
    expect(initialTitles.map((el) => el.textContent)).toEqual([
      '0 天前的消息',
      '1 天前的消息',
      '3 天前的消息',
    ])
    expect(initialTitles[0].tagName).toBe('A')
    expect(initialTitles[0]).toHaveAttribute('href', 'https://example.com/news/0')
    expect(initialTitles[0]).toHaveAttribute('target', '_blank')
    expect(initialTitles[0]).toHaveAttribute('rel', 'noopener noreferrer')

    await tap(within(card).getByTestId('industry-news-expand'), 20)
    expect(card.textContent).toContain('12/17')
    expect(card.textContent).not.toContain('-7d')
  })

  it('P-17: fetches /api/news-feed on drawer open when localStorage only has a 7-day-old item and renders fresh news', async () => {
    let feedCalls = 0
    const staleItem = {
      id: 'p17-stale',
      title: '7 天前的舊聞',
      detail: 'x',
      date: '2026/12/17',
      pubDate: '2026-12-17T09:00:00+08:00',
      source: '測試報',
      link: 'https://example.com/news/stale',
      stocks: ['測試甲 9901'],
      recordType: 'news',
      status: 'tracking',
    }
    await openPages({
      store: { 'news-events-v1': [staleItem] },
      routes: async (u) => {
        if (u.includes('/api/news-feed')) {
          feedCalls += 1
          return {
            items: [
              {
                title: '測試甲 今日新消息',
                link: 'https://example.com/news/today',
                pubDate: '2026-12-24T09:00:00+08:00',
                relatedStocks: [{ code: '9901', name: '測試甲' }],
                source: '測試報',
              },
            ],
            qualityPolicyMode: 'off',
            coverage: { byStock: {} },
            collectedAt: '2026-12-24T14:30:00Z',
          }
        }
        return undefined
      },
    })

    await tap(within(hold()).getByTestId('holdings-glance-spectrum-bar-9901'), 160)
    const pane = document.querySelector('[data-testid^="holding-detail-pane"]')
    const card = within(pane).getByTestId('industry-news-card')
    expect(feedCalls).toBe(1)
    expect(card.textContent).toContain('測試甲 今日新消息')
    expect(card.textContent).not.toContain('新聞更新到 12/17')
  })

  it('P-17: shows latest stale date in header after fetching empty /api/news-feed when only 7-day-old news exists', async () => {
    let feedCalls = 0
    const staleItem = {
      id: 'p17-stale-empty',
      title: '7 天前的舊聞',
      detail: 'x',
      date: '2026/12/17',
      pubDate: '2026-12-17T09:00:00+08:00',
      source: '測試報',
      link: 'https://example.com/news/stale',
      stocks: ['測試甲 9901'],
      recordType: 'news',
      status: 'tracking',
    }
    await openPages({
      store: { 'news-events-v1': [staleItem] },
      routes: async (u) => {
        if (u.includes('/api/news-feed')) {
          feedCalls += 1
          return {
            items: [],
            qualityPolicyMode: 'off',
            coverage: { byStock: {} },
            collectedAt: '2026-12-24T14:30:00Z',
          }
        }
        return undefined
      },
    })

    await tap(within(hold()).getByTestId('holdings-glance-spectrum-bar-9901'), 160)
    const pane = document.querySelector('[data-testid^="holding-detail-pane"]')
    const card = within(pane).getByTestId('industry-news-card')
    expect(feedCalls).toBe(1)
    expect(card.textContent).toContain('產業新聞 · 1 則相關 · 新聞更新到 12/17')
  })
})
