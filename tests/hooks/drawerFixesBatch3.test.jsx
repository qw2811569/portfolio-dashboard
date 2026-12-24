// @vitest-environment jsdom
import { createElement as h } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppRuntime } from '../../src/hooks/useAppRuntime.js'
import { __resetHolding52wRangeCacheForTests } from '../../src/hooks/useHolding52wRange.js'
import { __resetHoldingFinancialsCacheForTests } from '../../src/hooks/useHoldingFinancials.js'
import { __resetHoldingShareholdingCacheForTests } from '../../src/hooks/useHoldingShareholding.js'
import HoldingsPanelChunk from '../../src/components/holdings/HoldingsPanelChunk.jsx'
import { TargetReferenceRows } from '../../src/components/holdings/HoldingDrillPane.jsx'
import { HoldingsTable } from '../../src/components/holdings/HoldingsTable.jsx'
import ValuationNumberLine from '../../src/components/holdings/ValuationNumberLine.jsx'
import {
  MARKET_PRICE_CACHE_KEY,
  MARKET_PRICE_SYNC_KEY,
  PORTFOLIO_STORAGE_FIELDS,
} from '../../src/constants.js'
import { response } from '../fixtures/price-envelope.js'

const realSetTimeout = globalThis.setTimeout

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

let activeStore = new Map()

function createMemoryLocalStorage(store) {
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    key: (i) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
    clear: () => store.clear(),
  }
}

afterEach(() => {
  __resetHolding52wRangeCacheForTests()
  __resetHoldingFinancialsCacheForTests()
  __resetHoldingShareholdingCacheForTests()
  cleanup()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  activeStore = new Map()
})

function HoldingsHarness() {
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

const day = (n, base = '2026-12-23') => {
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

const monthlyValuationRows = (months = 26) => {
  const rows = []
  for (let i = 0; i < months; i += 1) {
    for (const dayOfMonth of [23, 13, 3]) {
      const d = new Date(Date.UTC(2026, 11 - i, dayOfMonth))
      const date = d.toISOString().slice(0, 10)
      rows.push({
        date,
        per: 14 + ((i * 3 + dayOfMonth) % 7),
        pbr: 1.2 + ((i * 3 + dayOfMonth) % 10) * 0.08,
        dividendYield: 3 + ((i * 3 + dayOfMonth) % 8) * 0.25,
      })
    }
  }
  return rows
}

const quarterlyFinancialRows = [
  { date: '2026-09-30', EPS: 2, Revenue: 1000 },
  { date: '2026-06-30', EPS: 2, Revenue: 980 },
  { date: '2026-03-31', EPS: 2, Revenue: 950 },
  { date: '2025-12-31', EPS: 2, Revenue: 920 },
]

const STOCKS = [{ code: '2330', name: '台積電', qty: 1000, cost: 100, price: 110 }]
const D240 = weekdays(240, '2026-12-23')

async function openHoldings({
  store = new Map(),
  holdings = STOCKS,
  priceRows = D240.map((date) => ({
    date,
    open: 100,
    high: 130,
    low: 70,
    close: 110,
    max: 130,
    min: 70,
  })),
  valuationRows = monthlyValuationRows(26),
  financialRows = [],
  analysisHistory = [],
  seedExtra = null,
  cloudHoldings = null,
  cloudVersion = 'v1',
  onSaveHoldings = null,
} = {}) {
  window.history.replaceState(null, '', '/')
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-24T22:30:00+08:00'))
  activeStore = store
  const ls = createMemoryLocalStorage(store)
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
  if (store.size === 0) {
    for (const field of PORTFOLIO_STORAGE_FIELDS) {
      ls.setItem(`pf-me-${field.suffix}`, JSON.stringify(field.emptyFallback()))
    }
    ls.setItem('pf-me-holdings-v2', JSON.stringify(holdings))
    if (analysisHistory.length > 0) {
      ls.setItem('pf-me-analysis-history-v2', JSON.stringify(analysisHistory))
    }
    ls.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({
        marketDate: '2026-12-23',
        syncedAt: '2026-12-23T14:00:00+08:00',
        prices: {},
      })
    )
    ls.setItem(
      MARKET_PRICE_SYNC_KEY,
      JSON.stringify({ marketDate: '2026-12-23', status: 'success' })
    )
    if (seedExtra) seedExtra(ls)
  }

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options) => {
      const u = String(url)
      let action = ''
      let body = null
      try {
        body = JSON.parse(options?.body || '{}')
        action = body?.action || ''
      } catch {
        action = ''
      }
      if (action === 'save-holdings' && onSaveHoldings) {
        onSaveHoldings(body)
        return response({ ok: true, version: cloudVersion })
      }
      if (action === 'load-holdings' && Array.isArray(cloudHoldings)) {
        return response({ holdings: cloudHoldings, version: cloudVersion })
      }
      if (u.includes('/api/twse')) {
        return response({
          serverToday: '2026-12-24',
          msgArray: [{ c: '2330', d: '20261224', t: '13:30:00', z: '110', o: '109', y: '109' }],
        })
      }
      if (u.includes('/api/close-price')) return response({ status: 'unavailable' })
      if (u.includes('/api/valuation')) return new Response(null, { status: 304 })
      if (u.includes('/api/finmind')) {
        const q = new URL(u, 'http://localhost').searchParams
        const dataset = q.get('dataset')
        const code = q.get('code')
        const map = {
          price: priceRows,
          valuation: valuationRows,
          financials: financialRows,
          institutional: D240.slice(0, 10).map((date) => ({
            date,
            foreign: 100000,
            investment: 0,
            dealer: 0,
          })),
          revenue: [{ date: '2026-12-10', revenueMonth: '2026-11', revenueYoY: 10, revenue: 1e9 }],
          shareholding: D240.slice(0, 10).map((date) => ({
            date,
            foreignShareRatio: 30,
            foreignUpperLimitRatio: 100,
          })),
        }
        return response({ success: true, code, dataset, data: map[dataset] || [] })
      }
      return response({ brain: null, ok: true, version: 'v2', data: [] })
    })
  )

  render(h(HoldingsHarness))
  await tick(80)
  for (let i = 0; i < 40 && !screen.queryByTestId('p-hold'); i += 1) {
    await act(async () => {
      await new Promise((resolve) => realSetTimeout(resolve, 25))
    })
    await tick(40)
  }
}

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

describe('PD-77 Commit 2: drawer fixes (P-6, P-11, P-20, P-21)', () => {
  it('P-6: labels drawer mention section 最近幾次收盤提及 even for reports older than 7 days', async () => {
    await openHoldings({
      analysisHistory: [
        { date: '2026/11/26', summary: '2330 台積電量縮整理' },
        { date: '2026/11/25', summary: '2330 台積電站穩均線' },
        { date: '2026/11/24', summary: '2330 台積電法說前觀望' },
      ],
    })
    await openDrawer('2330')
    const paneText = getPane()?.textContent || ''
    expect(paneText).toContain('最近幾次收盤提及')
    expect(paneText).not.toContain('近 7 日收盤提及')
  })

  it('P-6: uses 最近幾次收盤分析還沒提到這檔 in empty mention copy', async () => {
    await openHoldings({ analysisHistory: [] })
    await openDrawer('2330')
    expect(within(getPane()).getByTestId('holding-drawer-recent-empty')).toHaveTextContent(
      '最近幾次收盤分析還沒提到這檔'
    )
  })

  it('P-11: renders 近 22 天最低 / 近 22 天最高 when only 22 price rows exist, and 52W 低/高 for 240 rows', async () => {
    const shortPrices = D240.slice(0, 22).map((date) => ({
      date,
      open: 100,
      high: 130,
      low: 70,
      close: 110,
      max: 130,
      min: 70,
    }))
    await openHoldings({ priceRows: shortPrices })
    await openDrawer('2330')
    const shortBar = within(getPane()).getByTestId('price-position-bar')
    expect(shortBar).toHaveTextContent('近 22 天最低')
    expect(shortBar).toHaveTextContent('近 22 天最高')
    expect(shortBar).not.toHaveTextContent('52W 低')
    expect(shortBar).not.toHaveTextContent('52W 高')

    cleanup()
    __resetHolding52wRangeCacheForTests()
    await openHoldings({
      priceRows: D240.map((date) => ({
        date,
        open: 100,
        high: 130,
        low: 70,
        close: 110,
        max: 130,
        min: 70,
      })),
    })
    await openDrawer('2330')
    const fullBar = within(getPane()).getByTestId('price-position-bar')
    expect(fullBar).toHaveTextContent('52W 低')
    expect(fullBar).toHaveTextContent('52W 高')
  })

  it('P-20: renders 兩法中位 for 2 bands and 三法中位 for 3 bands', () => {
    const pbrBand = { lowerBound: 90, midPoint: 100, upperBound: 110 }
    const yieldBand = { lowerBound: 95, midPoint: 105, upperBound: 120 }
    const perBand = { lowerBound: 89, midPoint: 108, upperBound: 121 }

    const { rerender } = render(
      h(ValuationNumberLine, {
        perBand: null,
        pbrBand,
        yieldBand,
        currentPrice: 110,
      })
    )
    expect(screen.getByTestId('valuation-numberline')).toHaveTextContent('估值 · 2 法')
    expect(screen.getByTestId('valuation-numberline-summary')).toHaveTextContent('兩法中位')
    expect(screen.getByTestId('valuation-numberline-summary')).not.toHaveTextContent('三法中位')

    rerender(
      h(ValuationNumberLine, {
        perBand,
        pbrBand,
        yieldBand,
        currentPrice: 110,
      })
    )
    expect(screen.getByTestId('valuation-numberline')).toHaveTextContent('估值 · 三法疊圖')
    expect(screen.getByTestId('valuation-numberline-summary')).toHaveTextContent('三法中位')
  })

  it('P-21: lazily loads financials to show PER band and hides synthetic 歷史PE rows in TargetReferenceRows', async () => {
    await openHoldings({ financialRows: quarterlyFinancialRows })
    await openDrawer('2330')
    const pane = getPane()
    expect(within(pane).getByTestId('valuation-band-per')).toBeInTheDocument()
    expect(within(pane).getByTestId('valuation-numberline-summary')).toHaveTextContent('三法中位')
    expect(pane?.textContent || '').not.toContain('歷史PE低標')
    expect(pane?.textContent || '').not.toContain('歷史PE均值')
    expect(pane?.textContent || '').not.toContain('歷史PE高標')

    cleanup()
    render(
      h(TargetReferenceRows, {
        holding: { code: '2330', name: '台積電', price: 110 },
        dossier: {
          code: '2330',
          targetSource: 'finmind-per-band',
          targets: [
            { firm: '歷史PE低標', target: 90, date: '2026/12/24' },
            { firm: '歷史PE均值', target: 110, date: '2026/12/24' },
            { firm: '歷史PE高標', target: 130, date: '2026/12/24' },
            { firm: '元大投顧', target: 140, date: '2026/12/20' },
          ],
        },
      })
    )
    expect(screen.queryByText(/歷史PE低標/)).not.toBeInTheDocument()
    expect(screen.queryByText(/歷史PE均值/)).not.toBeInTheDocument()
    expect(screen.queryByText(/歷史PE高標/)).not.toBeInTheDocument()
    expect(screen.getByText(/元大投顧/)).toBeInTheDocument()
  })

  it('P-18: confirms unconfirmed personal target origin in one click and persists across remount via real localStorage', async () => {
    const store = new Map()
    await openHoldings({
      store,
      holdings: [
        { code: '2330', name: '台積電', qty: 1000, cost: 100, price: 110, targetPrice: 120 },
      ],
    })

    // Confirm drawer shows 來源未確認 + 這是我設的 button
    await openDrawer('2330')
    const pane = getPane()
    expect(within(pane).getByTestId('holding-personal-target-reference')).toHaveTextContent(
      '來源未確認'
    )
    const confirmBtn = within(pane).getByTestId('holding-confirm-personal-target-btn')
    expect(confirmBtn).toHaveTextContent('這是我設的')

    // Click 這是我設的 and verify 來源未確認 disappears & distance shows
    await tap(confirmBtn, 60)
    expect(within(getPane()).queryByTestId('holding-personal-target-reference')).toBeNull()
    expect(within(getPane()).getByTestId('holding-target-distance')).toBeInTheDocument()

    // Unmount and remount from the SAME Map-backed localStorage
    const savedRaw = activeStore.get('pf-me-holdings-v2')
    expect(savedRaw).toBeTruthy()
    const savedHoldings = JSON.parse(savedRaw)
    expect(savedHoldings[0].targetPrice).toBe(120)
    expect(savedHoldings[0].targetOrigin).toMatchObject({
      kind: 'owner-personal',
      code: '2330',
      value: 120,
    })

    vi.useRealTimers()
    cleanup()
    await openHoldings({ store })
    await openDrawer('2330')
    expect(within(getPane()).queryByTestId('holding-personal-target-reference')).toBeNull()
    expect(within(getPane()).getByTestId('holding-target-distance')).toBeInTheDocument()

    // Row expanded panel also shows 這是我設的 when targetOrigin is absent
    cleanup()
    const onUpdateTarget = vi.fn()
    render(
      h(HoldingsTable, {
        holdings: [
          { code: '2330', name: '台積電', qty: 1000, cost: 100, price: 110, targetPrice: 120 },
        ],
        totalHoldingsCount: 1,
        dossierByCode: new Map([
          ['2330', { code: '2330', name: '台積電', thesis: { text: '', pillars: [] } }],
        ]),
        expandedStock: '2330',
        setExpandedStock: () => {},
        onOpenDetail: () => {},
        onUpdateTarget,
        thesisWriteEnabled: true,
        onOpenDirectThesisEditor: () => {},
        detailStockCode: null,
        registerDetailTriggerRef: () => () => {},
        filters: null,
        sort: null,
        onApplyFilter: () => {},
        onSetSort: () => {},
      })
    )
    const rowConfirmBtn = screen.getByTestId('holding-confirm-personal-target-2330')
    expect(rowConfirmBtn).toHaveTextContent('這是我設的')
    fireEvent.click(rowConfirmBtn)
    expect(onUpdateTarget).toHaveBeenCalledWith('2330', 120, { confirmOrigin: true })
  })

  it('P-18 (F2-fix-1): preserves confirmed targetOrigin when host sends newer qty, drops it when host changes targetPrice, without extra save-holdings or conflict', async () => {
    const store = new Map()
    const saveCalls = []
    await openHoldings({
      store,
      holdings: [
        { code: '2330', name: '台積電', qty: 1000, cost: 100, price: 110, targetPrice: 120 },
      ],
      cloudHoldings: [
        { code: '2330', name: '台積電', qty: 1000, cost: 100, price: 110, targetPrice: 120 },
      ],
      cloudVersion: 'v1',
      onSaveHoldings: (body) => saveCalls.push(body),
    })
    await openDrawer('2330')
    const savesBeforeConfirm = saveCalls.length
    await tap(within(getPane()).getByTestId('holding-confirm-personal-target-btn'), 60)
    expect(saveCalls.length).toBe(savesBeforeConfirm)
    expect(within(getPane()).queryByTestId('holding-personal-target-reference')).toBeNull()

    // Host receives another edit (qty: 2000), same targetPrice: 120, NO targetOrigin
    vi.useRealTimers()
    cleanup()
    await openHoldings({
      store,
      cloudHoldings: [
        { code: '2330', name: '台積電', qty: 2000, cost: 100, price: 110, targetPrice: 120 },
      ],
      cloudVersion: 'v2',
      onSaveHoldings: (body) => saveCalls.push(body),
    })
    expect(saveCalls.length).toBe(savesBeforeConfirm)
    const afterAdopt = JSON.parse(store.get('pf-me-holdings-v2') || '[]')
    expect(afterAdopt[0].qty).toBe(2000)
    expect(afterAdopt[0].targetOrigin).toMatchObject({
      kind: 'owner-personal',
      code: '2330',
      value: 120,
    })
    await openDrawer('2330')
    expect(within(getPane()).queryByTestId('holding-personal-target-reference')).toBeNull()

    // Host receives changed targetPrice: 135 without origin -> must ask again
    vi.useRealTimers()
    cleanup()
    await openHoldings({
      store,
      cloudHoldings: [
        { code: '2330', name: '台積電', qty: 2000, cost: 100, price: 110, targetPrice: 135 },
      ],
      cloudVersion: 'v3',
      onSaveHoldings: (body) => saveCalls.push(body),
    })
    const afterTargetChange = JSON.parse(store.get('pf-me-holdings-v2') || '[]')
    expect(afterTargetChange[0].targetPrice).toBe(135)
    expect(afterTargetChange[0].targetOrigin).toBeUndefined()
    await openDrawer('2330')
    expect(within(getPane()).getByTestId('holding-personal-target-reference')).toHaveTextContent(
      '來源未確認'
    )
    expect(within(getPane()).getByTestId('holding-confirm-personal-target-btn')).toBeInTheDocument()
  })

  it('P-21 (F2-fix-1): rejects stale quarterly EPS older than recency bound when computing live PER band', async () => {
    const staleFinancialRows = [
      { date: '2025-06-30', EPS: 2, Revenue: 1000 },
      { date: '2025-03-31', EPS: 2, Revenue: 980 },
      { date: '2024-12-31', EPS: 2, Revenue: 950 },
      { date: '2024-09-30', EPS: 2, Revenue: 920 },
    ]
    await openHoldings({ financialRows: staleFinancialRows })
    await openDrawer('2330')
    expect(within(getPane()).queryByTestId('valuation-band-per')).toBeNull()
  })
})
