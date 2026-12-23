// @vitest-environment jsdom
// Authority: docs/design-handoff/2026-06-09設計交接檔/project/v2/NAV-HEADER-DESIGN-LOCK.md · 契約 10
import { createElement as h } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppRuntime } from '../../src/hooks/useAppRuntime.js'
import Header from '../../src/components/Header.jsx'
import {
  PORTFOLIO_STORAGE_FIELDS,
  MARKET_PRICE_CACHE_KEY,
  MARKET_PRICE_SYNC_KEY,
} from '../../src/constants.js'
import { createPriceAttempt, reconcilePriceEnvelope } from '../../src/lib/priceEnvelope.js'
import { buildOfficialPriceRows } from '../../src/lib/officialCloseOverlay.js'
import { PRICE_ENVELOPE_STORAGE_KEY } from '../../src/lib/priceEnvelopeStorage.js'
import { officialFixture, response, mis } from '../fixtures/price-envelope.js'

// The tested chain is entirely real: useAppRuntime → CoreLifecycle → useMarketData
// → runtime/header props/composer → Header. Only unrelated bootstrap/remote IO is isolated.
vi.mock('../../src/hooks/useAutoEventCalendar.js', () => ({
  useAutoEventCalendar: () => ({ fetchAutoEvents: () => {} }),
}))
vi.mock('../../src/hooks/useDeferredAutoEventsFetch.js', () => ({
  useDeferredAutoEventsFetch: () => {},
}))
vi.mock('../../src/hooks/useTrackedStocksSync.js', () => ({ useTrackedStocksSync: () => {} }))
vi.mock('../../src/hooks/useWatchlistStorageSync.js', () => ({ useWatchlistStorageSync: () => {} }))
vi.mock('../../src/hooks/useEventLifecycleSync.js', () => ({ useEventLifecycleSync: () => {} }))
vi.mock('../../src/lib/reportRefreshRuntime.js', () => ({ buildReportRefreshCandidates: () => [] }))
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
let runtime
function AppHeader() {
  runtime = useAppRuntime()
  return h(Header, runtime.headerProps)
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-12T10:00:00+08:00'))
  const values = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query) => ({
      matches: true,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }),
  })
  for (const field of PORTFOLIO_STORAGE_FIELDS)
    localStorage.setItem(`pf-me-${field.suffix}`, JSON.stringify(field.emptyFallback()))
  localStorage.setItem(
    'pf-me-holdings-v2',
    JSON.stringify([{ code: '2330', name: '合成持股', qty: 1, cost: 90, price: 100 }])
  )
  localStorage.setItem(
    MARKET_PRICE_CACHE_KEY,
    JSON.stringify({ marketDate: '2026-10-08', prices: { 2330: { price: 100, yesterday: 99 } } })
  )
  localStorage.setItem(
    MARKET_PRICE_SYNC_KEY,
    JSON.stringify({
      marketDate: '2026-10-08',
      status: 'success',
      syncedAt: '2026-10-11T10:00:00+08:00',
    })
  )
  const identity = { requestId: 'old', generation: 'old' },
    attempt = createPriceAttempt({
      ...identity,
      requestedCodes: ['2330'],
      rows: buildOfficialPriceRows(officialFixture({ 2330: 100 }, '2026-10-08'), ['2330']),
      settledAt: '2026-10-11T10:00:00+08:00',
    })
  localStorage.setItem(
    PRICE_ENVELOPE_STORAGE_KEY,
    JSON.stringify(reconcilePriceEnvelope(null, attempt, identity))
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options) => {
      if (String(url).includes('/api/twse'))
        return response({ msgArray: [mis('2330', '20261008')], serverToday: '2026-10-12' })
      if (String(url).includes('/api/close-price'))
        return response(officialFixture({ 2330: 110 }, '2026-10-08'))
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
it('natural runtime forwards settled date and actual silent-read loading through every production hop', async () => {
  render(h(AppHeader))
  await act(async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve()
  })
  expect(runtime.ready).toBe(true)
  fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))
  expect(screen.getByTestId('header-price-sync-meta').textContent).toBe(
    '已同步 10/11 10:00 · 收盤價截至 10/8'
  )
  // Simulate a cached close lagging one trading day behind 10/8 so pre-close catchup fetches /api/close-price.
  localStorage.setItem(
    MARKET_PRICE_CACHE_KEY,
    JSON.stringify({ marketDate: '2026-10-07', prices: { 2330: { price: 100, yesterday: 99 } } })
  )
  localStorage.setItem(
    MARKET_PRICE_SYNC_KEY,
    JSON.stringify({
      marketDate: '2026-10-07',
      status: 'success',
      syncedAt: '2026-10-11T10:00:00+08:00',
    })
  )
  let release
  const hold = new Promise((resolve) => {
      release = resolve
    }),
    normal = fetch.getMockImplementation()
  fetch.mockImplementation(async (...args) => {
    if (String(args[0]).includes('/api/close-price')) {
      await hold
      const fixture = officialFixture({ 2330: 110 }, '2026-10-08')
      fixture.prices['2330'].previousClose = 100
      return response(fixture)
    }
    return normal(...args)
  })
  // Use the natural Header action; the operation sets refreshing independently of the read lifecycle.
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: '同步收盤價' }))
  })
  expect(screen.getByTestId('header-price-sync-status').textContent).toBe('同步中…')
  expect(screen.getByTestId('header-price-sync-meta').textContent).toBe(
    '已同步 10/11 10:00 · 收盤價截至 10/8'
  )
  await act(async () => {
    release()
    for (let i = 0; i < 60; i++) await Promise.resolve()
  })
  expect(screen.getByTestId('header-price-sync-status').textContent).toBe(
    '已同步 10/12 10:00 · 收盤價截至 10/8'
  )
  expect(screen.getByTestId('header-price-sync-meta').textContent).toBe(
    '已同步 10/12 10:00 · 收盤價截至 10/8'
  )
  expect(screen.getByTestId('header-saved-status').textContent).toBe(
    '✅ 已更新到 10/8 收盤（1 檔）'
  )
})
it('natural silent ritual keeps refreshing false while real price-read loading reaches Header', async () => {
  vi.setSystemTime(new Date('2026-10-12T14:00:00+08:00'))
  let release
  const hold = new Promise((resolve) => {
      release = resolve
    }),
    normal = fetch.getMockImplementation()
  fetch.mockImplementation(async (...args) => {
    if (String(args[0]).includes('/api/twse')) await hold
    return normal(...args)
  })
  render(h(AppHeader))
  await act(async () => {
    for (let i = 0; i < 80; i++) await Promise.resolve()
  })
  expect(runtime.ready).toBe(true)
  fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))
  expect(runtime.headerProps.refreshing).toBe(false)
  expect(screen.getByTestId('header-price-sync-status').textContent).toBe('同步中…')
  expect(screen.getByTestId('header-price-sync-meta').textContent).toBe(
    '已同步 10/11 10:00 · 收盤價截至 10/8 · 停在前一交易日'
  )
  await act(async () => {
    release()
    for (let i = 0; i < 80; i++) await Promise.resolve()
  })
  expect(runtime.headerProps.refreshing).toBe(false)
  expect(screen.getByTestId('header-price-sync-status').textContent).toBe(
    '已同步 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日'
  )
  expect(screen.getByTestId('header-saved-status').textContent).toBe('')
})
