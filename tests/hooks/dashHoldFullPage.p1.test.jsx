// @vitest-environment jsdom
import { createElement as h } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppRuntime } from '../../src/hooks/useAppRuntime.js'
import { __resetHolding52wRangeCacheForTests } from '../../src/hooks/useHolding52wRange.js'
import { __resetHoldingFinancialsCacheForTests } from '../../src/hooks/useHoldingFinancials.js'
import { __resetHoldingShareholdingCacheForTests } from '../../src/hooks/useHoldingShareholding.js'
import { DashboardPanel } from '../../src/components/overview/DashboardPanel.jsx'
import HoldingsPanelChunk from '../../src/components/holdings/HoldingsPanelChunk.jsx'
import Header from '../../src/components/Header.jsx'
import {
  MARKET_PRICE_CACHE_KEY,
  MARKET_PRICE_SYNC_KEY,
  PORTFOLIO_STORAGE_FIELDS,
} from '../../src/constants.js'
import { INIT_HOLDINGS } from '../../src/seedData.js'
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
  __resetHoldingFinancialsCacheForTests()
  __resetHoldingShareholdingCacheForTests()
  cleanup()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function Pages({ withHeader = false }) {
  const r = useAppRuntime()
  if (!r.ready) return null
  const A = r.panelsActions || {}
  const D = r.panelsData
  return h(
    MemoryRouter,
    null,
    withHeader ? h('div', { 'data-testid': 'p-header' }, h(Header, r.headerProps)) : null,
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
  over = {},
  routes = null,
  noBook = false,
  withHeader = false,
} = {}) {
  window.history.replaceState(null, '', '/')
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-24T22:30:00+08:00'))
  const store = new Map()
  const ls = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    key: (i) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
    clear: () => store.clear(),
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
  if (noBook) {
    store.delete('pf-me-holdings-v2')
  } else {
    ls.setItem('pf-me-holdings-v2', JSON.stringify(holdings))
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
  render(h(Pages, { withHeader }))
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
const openDrawer = (code) =>
  tap(within(hold()).getByTestId(`holdings-glance-spectrum-bar-${code}`), 160)
const getPane = () => document.querySelector('[data-testid^="holding-detail-pane"]')

describe('B-fix-13 Batch 1A full-page checks (P-5, P-19)', () => {
  it('P-5: uses today dayQuote (79) across all drawer metrics even when valuation file has yesterday (80) or undated 6/14 price (60)', async () => {
    await openPages({
      routes: async (u) =>
        u.includes('/api/valuation') && u.includes('9902')
          ? {
              code: '9902',
              currentPrice: 80,
              currentPriceAsOf: '2026-12-23',
              per: 20,
              pbr: 1.6,
              dividendYield: 4,
              updatedAt: '2026-12-24T07:15:00+08:00',
            }
          : undefined,
    })

    await openDrawer('9902')
    const pane = getPane()
    expect(pane).toHaveTextContent('$79')
    expect(pane).toHaveTextContent('79,000')
    expect(pane).toHaveTextContent('−$21,000')
    expect(pane).toHaveTextContent('−21.00%')
    expect(pane).not.toHaveTextContent('$80')

    cleanup()
    await openPages({
      holdings: [{ code: '9902', name: '測試乙', qty: 1000, cost: 100, price: null }],
      twse: [],
      routes: async (u) =>
        u.includes('/api/valuation') && u.includes('9902')
          ? {
              code: '9902',
              currentPrice: 60,
              updatedAt: '2026-06-14T07:15:00+08:00',
            }
          : undefined,
    })

    await openDrawer('9902')
    const missingPane = getPane()
    expect(missingPane).not.toHaveTextContent('$60')
    expect(missingPane).not.toHaveTextContent('60,000')
    expect(missingPane).toHaveTextContent('—')
  })

  it('P-19: keeps fair-value median anchored to valuation-date close (110) across 110, 99, 121 and hides fair value when same-day close is absent', async () => {
    const medians = []
    for (const px of [110, 99, 121]) {
      await openPages({
        holdings: STOCKS.slice(0, 1),
        twse: makeQuotes({ 9901: [px, 110] }),
      })
      await openDrawer('9901')
      const text = getPane()?.textContent || ''
      const match = text.match(/兩法中位\s*\$([0-9,]+(?:\.[0-9]+)?)/)
      expect(match).not.toBeNull()
      expect(text).not.toContain('三法中位')
      medians.push(match?.[1])
      cleanup()
    }
    expect(medians[1]).toBe(medians[0])
    expect(medians[2]).toBe(medians[0])

    __resetHolding52wRangeCacheForTests()
    await openPages({
      holdings: STOCKS.slice(0, 1),
      twse: makeQuotes({ 9901: [99, 110] }),
      over: { price: [] },
    })
    await openDrawer('9901')
    expect(getPane()?.textContent || '').not.toContain('兩法中位')
    expect(getPane()?.textContent || '').not.toContain('三法中位')
  })

  it('H-12 & H-4: propagates dated holdings to list/agate/spectrum/drawer and excludes stale quotes from stop-loss counts', async () => {
    const warrant = {
      code: '099001',
      name: '權證一',
      type: '權證',
      qty: 10000,
      cost: 2,
      price: 0.85,
    }
    await openPages({
      holdings: [...STOCKS, warrant],
      prices: {
        '099001': {
          price: 0.85,
          yesterday: 0.9,
          change: -0.05,
          changePct: -5.56,
          asOf: '2026-12-10',
          source: 'twse-close',
        },
      },
    })

    // Only 9902 (-21%) and 9903 (-19%) have today quotes; stale warrant is excluded and noted.
    expect(within(hold()).getByTestId('holdings-glance-header-summary')).toHaveTextContent(
      '2 檔從買進跌 12% 以上'
    )
    expect(within(hold()).getByTestId('holdings-glance-header-summary')).toHaveTextContent(
      '另有 1 檔用舊價，沒判'
    )
    expect(within(hold()).getByTestId('holdings-glance-spectrum-bar-099001')).toHaveTextContent(
      '（截至 12/10）'
    )

    await tap(within(hold()).getByTestId('holdings-glance-view-switcher-agate'))
    expect(within(hold()).getByTestId('holdings-glance-agate-row-099001')).toHaveTextContent(
      '（截至 12/10）'
    )

    await tap(within(hold()).getByTestId('holdings-glance-view-switcher-list'))
    expect(within(hold()).getByTestId('holding-row-099001')).toHaveTextContent('（截至 12/10）')

    await tap(within(hold()).getByTestId('holding-row-099001'), 80)
    await tap(within(hold()).getByRole('button', { name: /展開完整詳情/ }), 120)
    expect(getPane()).toHaveTextContent('（截至 12/10）')
  })

  it('H-4 (all stale) & H-20 (missing price): never counts stale or missing-price holdings as stop-loss triggered', async () => {
    await openPages({
      holdings: [
        { code: '9901', name: '測試甲', qty: 1000, cost: 100, price: 112 },
        { code: '9902', name: '測試乙', qty: 1000, cost: 100, price: null },
      ],
      twse: makeQuotes({ 9901: [112, 110] }),
    })

    expect(within(hold()).getByTestId('holdings-glance-headline')).toHaveTextContent(
      '有報價的 1 檔'
    )
    expect(within(hold()).getByTestId('holdings-glance-header-summary')).toHaveTextContent(
      '1 檔沒有價格，沒判'
    )

    cleanup()
    await openPages({
      holdings: STOCKS,
      twse: [],
      prices: {
        9902: {
          price: 79,
          yesterday: 80,
          change: -1,
          changePct: -1.25,
          asOf: '2026-12-23',
          source: 'twse-close',
        },
      },
    })
    expect(within(hold()).getByTestId('holdings-glance-header-summary')).not.toHaveTextContent(
      '從買進跌 12% 以上'
    )
    expect(within(hold()).getByTestId('holdings-glance-header-summary')).toHaveTextContent(
      '用舊價，沒判'
    )
  })

  it('D-2: does not emit personal target breach alert on dashboard when holding only has a stale price', async () => {
    await openPages({
      holdings: [
        ...STOCKS,
        {
          code: '9906',
          name: '測試己',
          qty: 1000,
          cost: 100,
          price: 130,
          targetPrice: 120,
          targetOrigin: {
            kind: 'owner-personal',
            code: '9906',
            value: 120,
            entryPoint: 'personal-target-field',
          },
        },
      ],
      prices: {
        9906: {
          price: 130,
          yesterday: 129,
          change: 1,
          asOf: '2026-12-10',
          source: 'twse-close',
        },
      },
    })

    expect(dash().textContent || '').not.toContain('已超過個人目標')
  })

  it('H-1: renders a stop-loss badge on every triggered holding in both spectrum and agate views', async () => {
    await openPages({ holdings: STOCKS })

    expect(within(hold()).getByTestId('holdings-glance-header-summary')).toHaveTextContent(
      '2 檔從買進跌 12% 以上'
    )
    const spectrumBadges = [
      ...hold().querySelectorAll('[data-testid^="holdings-glance-spectrum-bar-"]'),
    ].filter((el) => el.textContent?.includes('停損'))
    expect(spectrumBadges).toHaveLength(2)

    await tap(within(hold()).getByTestId('holdings-glance-view-switcher-agate'))
    const agateBadges = [
      ...hold().querySelectorAll('[data-testid^="holdings-glance-agate-row-"]'),
    ].filter((el) => el.textContent?.includes('停損'))
    expect(agateBadges).toHaveLength(2)
  })

  it('H-13: hides seed fallback holdings with a retry guard and renders real holdings once loaded', async () => {
    await openPages({
      noBook: true,
      routes: async (_u, action) =>
        action === 'load-holdings' ? new Response('{"error":"x"}', { status: 500 }) : undefined,
    })

    expect(hold().querySelectorAll('[data-testid^="holdings-glance-spectrum-bar-"]')).toHaveLength(
      0
    )
    expect(hold().querySelectorAll('[data-testid^="holding-row-"]')).toHaveLength(0)
    expect(within(hold()).getByTestId('holdings-seed-fallback-guard')).toHaveTextContent(
      '讀不到持倉，按重試'
    )
    expect(within(hold()).getByTestId('holdings-seed-fallback-retry')).toHaveTextContent('重試')
    expect(hold().textContent || '').not.toContain('從買進跌 12% 以上')

    cleanup()
    let resolveLoad
    await openPages({
      noBook: true,
      routes: async (_u, action) =>
        action === 'load-holdings'
          ? new Promise((resolve) => {
              resolveLoad = resolve
            })
          : undefined,
    })

    expect(within(hold()).getByTestId('holdings-seed-fallback-guard')).toHaveTextContent(
      '讀不到持倉，按重試'
    )
    expect(hold().querySelectorAll('[data-testid^="holdings-glance-spectrum-bar-"]')).toHaveLength(
      0
    )

    await act(async () => {
      resolveLoad?.(
        response({
          holdings: [{ code: '9901', name: '測試甲', qty: 1000, cost: 100, price: 112 }],
          version: 'v1',
        })
      )
    })
    await tick(80)

    expect(within(hold()).queryByTestId('holdings-seed-fallback-guard')).toBeNull()
    expect(within(hold()).getByTestId('holdings-glance-spectrum-bar-9901')).toBeInTheDocument()
  })

  it('H-13 (real route with live quotes): keeps seed fallback guard after normalize/backfill/tagDayQuotes', async () => {
    const seedQuotes = INIT_HOLDINGS.map((row) => {
      const price = Number(row.price) > 0 ? Number(row.price) : 10
      const yesterday = Math.max(0.01, Number((price * 0.99).toFixed(2)))
      return {
        c: row.code,
        n: row.name,
        d: '20261224',
        t: '13:30:00',
        z: String(price),
        o: String(yesterday),
        y: String(yesterday),
      }
    })
    await openPages({
      noBook: true,
      twse: seedQuotes,
      routes: async (_u, action) =>
        action === 'load-holdings' ? new Response('{"error":"x"}', { status: 500 }) : undefined,
    })

    expect(within(hold()).getByTestId('holdings-seed-fallback-guard')).toHaveTextContent(
      '讀不到持倉，按重試'
    )
    expect(within(hold()).getByTestId('holdings-seed-fallback-retry')).toHaveTextContent('重試')
    expect(hold().querySelectorAll('[data-testid^="holdings-glance-spectrum-bar-"]')).toHaveLength(
      0
    )
    expect(hold().querySelectorAll('[data-testid^="holding-row-"]')).toHaveLength(0)
    const bodyText = hold().textContent || ''
    for (const row of INIT_HOLDINGS) {
      expect(bodyText).not.toContain(row.name)
    }
  })

  it('W1 & P-4: fetches shareholding lazily on drawer open, renders percentage points, and caches empty responses per day', async () => {
    let shareholdingCalls = []
    await openPages({
      holdings: STOCKS.slice(0, 1),
      twse: makeQuotes({ 9901: [112, 110] }),
      routes: async (u) => {
        if (u.includes('dataset=shareholding')) shareholdingCalls.push(u)
        return undefined
      },
    })
    expect(shareholdingCalls).toHaveLength(0)

    await openDrawer('9901')
    expect(shareholdingCalls).toHaveLength(1)
    expect(getPane()).toHaveTextContent('30.00%')
    expect(getPane()).toHaveTextContent('+0.40 個百分點')

    cleanup()
    __resetHoldingShareholdingCacheForTests()
    shareholdingCalls = []
    const warrant = {
      code: '099001',
      name: '權證一',
      type: '權證',
      qty: 10000,
      cost: 2,
      price: 0.85,
    }
    const openWarrant = () =>
      openPages({
        holdings: [warrant],
        twse: [],
        prices: {
          '099001': {
            price: 0.85,
            yesterday: 0.9,
            change: -0.05,
            asOf: '2026-12-24',
            source: 'twse-close',
          },
        },
        over: { shareholding: [] },
        routes: async (u) => {
          if (u.includes('dataset=shareholding')) shareholdingCalls.push(u)
          return undefined
        },
      })

    await openWarrant()
    expect(shareholdingCalls).toHaveLength(0)
    await openDrawer('099001')
    expect(shareholdingCalls).toHaveLength(1)
    expect(getPane()).toHaveTextContent('這一檔沒有外資持股資料')

    // Close and reopen drawer — cached empty response prevents re-fetch.
    await tap(within(getPane()).getByRole('button', { name: /關閉/ }))
    await openDrawer('099001')
    expect(shareholdingCalls).toHaveLength(1)

    // Simulate leaving page and coming back (unmount/remount without resetting module cache).
    cleanup()
    await openWarrant()
    await openDrawer('099001')
    expect(shareholdingCalls).toHaveLength(1)
    expect(getPane()).toHaveTextContent('這一檔沒有外資持股資料')
  })

  it('T-1: hydrates all three thesis fields on reopen and keeps untouched fields when editing one', async () => {
    const getForm = () => document.querySelector('[data-testid^="holding-thesis-quick-form-"]')
    const getValues = () =>
      [...(getForm()?.querySelectorAll('textarea') || [])].map((el) => el.value)
    const clickEdit = () =>
      tap(
        [...getPane().querySelectorAll('button')].find((b) =>
          /去寫買進理由|編輯買進理由/.test(b.textContent || '')
        )
      )
    const clickSave = () =>
      tap(
        [...getForm().querySelectorAll('button')].find((b) => b.textContent?.includes('存為')),
        40
      )

    await openPages({ holdings: STOCKS.slice(0, 1), twse: makeQuotes({ 9901: [112, 110] }) })
    await openDrawer('9901')
    await clickEdit()

    const firstAreas = [...getForm().querySelectorAll('textarea')]
    await act(async () => {
      ;['毛利回升', '營收年增', '連兩月衰退'].forEach((val, idx) => {
        if (firstAreas[idx]) fireEvent.change(firstAreas[idx], { target: { value: val } })
      })
    })
    await clickSave()

    if (!getPane()) await openDrawer('9901')
    await clickEdit()
    expect(getValues()).toEqual(['毛利回升', '營收年增', '連兩月衰退'])

    const secondAreas = [...getForm().querySelectorAll('textarea')]
    await act(async () => {
      fireEvent.change(secondAreas[0], { target: { value: '毛利回升改' } })
    })
    await clickSave()

    if (!getPane()) await openDrawer('9901')
    await clickEdit()
    expect(getValues()).toEqual(['毛利回升改', '營收年增', '連兩月衰退'])
  })

  it('D-1: clicking 看持倉 in dashboard priority list opens that holding drawer', async () => {
    await openPages({ holdings: STOCKS })

    const actionButton = within(dash()).getByTestId('today-priority-action-0')
    const ariaLabel = actionButton.getAttribute('aria-label') || ''
    const targetName = ariaLabel.replace(/^查看\s*/, '').trim()
    expect(targetName).toBeTruthy()

    await tap(actionButton, 120)
    const pane = getPane()
    expect(pane).not.toBeNull()
    expect(pane).toHaveTextContent(targetName)
  })

  it('P-10, M-2, P-22: preserves decimals, draws sub-$1 target and 52W high, and aligns edge labels inside track', async () => {
    const warrant = {
      code: '099001',
      name: '權證一',
      type: '權證',
      qty: 10000,
      cost: 2,
      price: 0.85,
      targetPrice: 0.95,
      targetOrigin: {
        kind: 'owner-personal',
        code: '099001',
        value: 0.95,
        entryPoint: 'personal-target-field',
      },
    }
    await openPages({
      holdings: [
        { code: '9901', name: '測試甲', qty: 100, cost: 3000, price: 3200.55 },
        { code: '9903', name: '測試丙', qty: 2000, cost: 50, price: 40.5 },
        warrant,
      ],
      twse: [
        { c: '9901', d: '20261224', t: '13:30:00', z: '3200.55', o: '3100', y: '3100' },
        { c: '9903', d: '20261224', t: '13:30:00', z: '40.5', o: '40', y: '40' },
      ],
      prices: {
        '099001': {
          price: 0.85,
          yesterday: 0.9,
          change: -0.05,
          asOf: '2026-12-24',
          source: 'twse-close',
        },
      },
      routes: async (u) => {
        if (u.includes('/api/finmind') && u.includes('dataset=price') && u.includes('code=9901')) {
          return {
            success: true,
            code: '9901',
            dataset: 'price',
            data: [{ date: '2026-12-23', open: 3000, high: 3500, low: 2500, close: 3100 }],
          }
        }
        return undefined
      },
    })

    await openDrawer('9903')
    const bar9903 = within(getPane()).getByTestId('price-position-bar')
    expect(bar9903).toHaveTextContent('$40.5')
    expect(bar9903).not.toHaveTextContent('$41')
    expect(bar9903.querySelector('[data-marker="high52w"]')).toBeTruthy()
    expect(bar9903).toHaveTextContent('52W 高')
    expect(bar9903).toHaveTextContent('$130')

    await tap(within(getPane()).getByRole('button', { name: /關閉/ }))
    await openDrawer('099001')
    const barWarrant = within(getPane()).getByTestId('price-position-bar')
    expect(barWarrant).toHaveTextContent('$0.85')
    expect(barWarrant.querySelector('[data-marker="target"]')).toBeTruthy()
    expect(barWarrant).toHaveTextContent('$0.95')

    await tap(within(getPane()).getByRole('button', { name: /關閉/ }))
    await openDrawer('9901')
    const bar9901 = within(getPane()).getByTestId('price-position-bar')
    expect(bar9901).toHaveTextContent('$3,200.55')
    expect(bar9901.querySelector('[data-marker="high52w"]')).toBeTruthy()
    expect(bar9901).toHaveTextContent('$3,500')
    const lowLabel = [...bar9901.querySelectorAll('span')].find((el) =>
      el.textContent?.includes('近 1 天最低')
    )
    expect(lowLabel?.style.transform).toBe('none')
    const highLabel = [...bar9901.querySelectorAll('span')].find((el) =>
      el.textContent?.includes('近 1 天最高')
    )
    expect(highLabel?.style.transform).toBe('none')
  })

  it('D-18: prefixes the top-left header unrealized PnL amount with 帳面累積損益', async () => {
    await openPages({ holdings: STOCKS, withHeader: true })

    const headerPnl = screen.getByTestId('header-portfolio-pnl')
    expect(within(headerPnl).getByTestId('header-portfolio-pnl-label')).toHaveTextContent(
      '帳面累積損益'
    )
    expect(within(headerPnl).getByTestId('header-portfolio-pnl-money')).toBeInTheDocument()
  })
})
