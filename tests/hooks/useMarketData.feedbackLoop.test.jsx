import { useState } from 'react'
import { mkdirSync, writeFileSync } from 'node:fs'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMarketData } from '../../src/hooks/useMarketData.js'
import { useEventLifecycleSync } from '../../src/hooks/useEventLifecycleSync.js'
import { usePostCloseSilentSync } from '../../src/hooks/usePostCloseSilentSync.js'
import { usePostCloseSelfHealSync } from '../../src/hooks/usePostCloseSelfHealSync.js'
import {
  appendPriceHistory,
  getEventStockCodes,
  normalizeNewsEvents,
  toSlashDate,
  parseSlashDate,
} from '../../src/lib/eventUtils.js'
import { getTaipeiClock } from '../../src/lib/datetime.js'
import { canRunPostClosePriceSync } from '../../src/lib/market.js'
import { MARKET_SYNC_BUDGET_KEY, marketSyncBudgetDecision } from '../../src/lib/marketSyncBudget.js'
import { APP_TOAST_MESSAGES } from '../../src/lib/appMessages.js'
import { officialFixture, mis, response } from '../fixtures/price-envelope.js'
import * as fallback from '../../src/lib/marketQuoteFallback.js'

const TODAY = '2026-10-14T15:30:00+08:00'
const holdings = [{ code: '2330', qty: 1, cost: 100, price: 100 }]
const options = () => ({
  holdings,
  portfoliosRef: { current: [{ id: 'me' }] },
  activePortfolioIdRef: { current: 'me' },
  viewModeRef: { current: 'portfolio' },
})
const event = (status = 'pending') => ({
  id: 'due',
  title: 'synthetic',
  date: '2026-10-08',
  status,
  stocks: ['2330|synthetic'],
  pred: 'up',
  trackingStart: '2026/10/08',
  priceAtEvent: status === 'tracking' ? { 2330: 100 } : null,
  priceAtEventDate: status === 'tracking' ? '2026-10-08' : undefined,
  priceHistory:
    status === 'tracking'
      ? [
          { date: '2026/10/12', prices: { 2330: 100 } },
          { date: '2026/10/13', prices: { 2330: 100 } },
        ]
      : [],
})
const fetcher = (kind = 'missing', date = '20261014') =>
  vi.fn(async (input) => {
    const url = String(input)
    if (url.includes('/api/twse')) {
      if (kind === 'http') return response({ msgArray: [] }, false)
      if (kind === 'depleted') return response({ msgArray: [], degraded: true })
      return response({
        serverToday: getTaipeiClock().marketDate,
        msgArray: kind === 'missing' ? [] : [mis('2330', date)],
      })
    }
    if (url.includes('/api/finmind'))
      return response({ status: 402, msg: 'synthetic quota depleted', data: [] }, false)
    return response(
      kind === 'complete'
        ? officialFixture({ 2330: 110 }, date.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'))
        : { status: 'unavailable', prices: {} }
    )
  })
const priceCalls = () =>
  fetch.mock.calls.filter(([url]) => /\/api\/(twse|close-price)/.test(String(url)))
function integrated(initialEvents, ritual = false) {
  const opts = options(),
    transition = { current: { isHydrating: false } }
  return renderHook(() => {
    const [events, setEvents] = useState(initialEvents)
    const market = useMarketData({ ...opts, newsEvents: events })
    useEventLifecycleSync({
      activePortfolioId: 'me',
      ready: true,
      newsEvents: events,
      setNewsEvents: setEvents,
      portfolioTransitionRef: transition,
      getMarketQuotesForCodes: market.getMarketQuotesForCodes,
      marketPriceDate: market.marketPriceCache?.marketDate,
      marketPriceVersion:
        market.getMarketQuotesForCodes.acceptedPriceVersion ||
        JSON.stringify({
          date: market.marketPriceCache?.marketDate,
          prices: market.marketPriceCache?.prices,
        }),
      normalizeNewsEvents,
      getEventStockCodes,
      parseSlashDate,
      toSlashDate,
      appendPriceHistory,
    })
    usePostCloseSilentSync({
      ready: ritual,
      viewMode: 'portfolio',
      portfolioViewMode: 'portfolio',
      activePortfolioId: 'me',
      syncPostClosePrices: market.syncPostClosePrices,
    })
    return { ...market, events }
  })
}
beforeEach(() => {
  const values = new Map()
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key) => values.get(key) ?? null),
    setItem: vi.fn((key, value) => values.set(key, value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  })
  vi.useFakeTimers()
  vi.setSystemTime(new Date(TODAY))
  vi.stubGlobal('fetch', fetcher())
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('manual subscribers to a silent in-flight each receive exactly one success/failure result', async () => {
  for (const success of [true, false]) {
    localStorage.clear()
    const normal = fetcher(success ? 'complete' : 'missing')
    let release
    const blocked = new Promise((resolve) => {
      release = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (...args) => {
        await blocked
        return normal(...args)
      })
    )
    const notifySaved = vi.fn(),
      mounted = renderHook(() => useMarketData({ ...options(), notifySaved }))
    let silent, first, second
    act(() => {
      silent = mounted.result.current.syncPostClosePrices({ silent: true })
      first = mounted.result.current.syncPostClosePrices({ silent: false, force: true })
      second = mounted.result.current.syncPostClosePrices({ silent: false, force: true })
    })
    expect(notifySaved).not.toHaveBeenCalled()
    await act(async () => {
      release()
      await Promise.all([silent, first, second])
    })
    expect(priceCalls()).toHaveLength(2)
    expect(notifySaved).toHaveBeenCalledTimes(2)
    expect(notifySaved.mock.calls[0][0]).toBe(
      success
        ? APP_TOAST_MESSAGES.priceSyncCaughtUpAll('10/14', 1)
        : APP_TOAST_MESSAGES.priceSyncFailedKeepCache
    )
    expect(notifySaved.mock.calls[1][0]).toBe(notifySaved.mock.calls[0][0])
    expect(JSON.parse(localStorage.getItem(MARKET_SYNC_BUDGET_KEY)).attempts).toBe(1)
    mounted.unmount()
  }
})

it('shared rejection delivers one manual failure and keeps its reserved attempt', async () => {
  let reject
  vi.spyOn(fallback, 'fetchMarketQuotesWithDegradedFallback').mockImplementation(
    () =>
      new Promise((_, no) => {
        reject = no
      })
  )
  const notifySaved = vi.fn(),
    { result } = renderHook(() => useMarketData({ ...options(), notifySaved }))
  let background, manual
  act(() => {
    background = result.current.syncPostClosePrices({ silent: true })
    manual = result.current.refreshPrices()
  })
  const caught = background.catch(() => {})
  await act(async () => {
    reject(new Error('synthetic HTTP rejection'))
    await Promise.all([caught, manual])
  })
  expect(notifySaved).toHaveBeenCalledTimes(1)
  expect(notifySaved).toHaveBeenCalledWith(APP_TOAST_MESSAGES.priceSyncFailedRetry)
  expect(result.current.refreshing).toBe(false)
  expect(result.current.priceRead.status).toBe('failed')
  expect(JSON.parse(localStorage.getItem(MARKET_SYNC_BUDGET_KEY)).attempts).toBe(1)
})

it('all auto callers including force share reservation/backoff across reload; the window expires', async () => {
  const opts = options(),
    first = renderHook(() => useMarketData(opts))
  await act(async () => {
    await first.result.current.syncPostClosePrices({ silent: true })
  })
  first.unmount()
  const next = renderHook(() => {
    const market = useMarketData(opts)
    usePostCloseSelfHealSync({
      ready: true,
      viewMode: 'portfolio',
      portfolioViewMode: 'portfolio',
      shouldTriggerPostCloseSelfHeal: true,
      activePortfolioId: 'me',
      todayMarketClock: getTaipeiClock(),
      priceSelfHealRef: market.priceSelfHealRef,
      syncPostClosePrices: market.syncPostClosePrices,
    })
    return market
  })
  await act(async () => {
    await next.result.current.getMarketQuotesForCodes(['2330'])
    await next.result.current.syncPostClosePrices({ silent: true, force: true })
    await next.result.current.syncPostClosePrices({ silent: true, evidenceRetry: true })
  })
  expect(priceCalls()).toHaveLength(2)
  expect(next.result.current.syncPostClosePrices.getPriceRetryDecision()).toMatchObject({
    reason: 'backoff',
    delayMs: 30000,
  })
  for (const delay of [30000, 60000, 120000]) {
    await act(async () => {
      vi.advanceTimersByTime(delay)
      await next.result.current.syncPostClosePrices({ silent: true, force: true })
    })
  }
  expect(priceCalls()).toHaveLength(8)
  await act(async () => {
    vi.advanceTimersByTime(300000)
    await next.result.current.syncPostClosePrices({ silent: true, force: true })
  })
  expect(priceCalls()).toHaveLength(8)
  await act(async () => {
    vi.advanceTimersByTime(390000)
    await next.result.current.syncPostClosePrices({ silent: true, force: true })
  })
  expect(priceCalls()).toHaveLength(10)
  expect(JSON.parse(localStorage.getItem(MARKET_SYNC_BUDGET_KEY)).attempts).toBe(1)
})

it('stable getter reads the latest accepted cache; failed metadata and new callback identities do not drive lifecycle', async () => {
  const mounted = integrated([event()]),
    reader = mounted.result.current.getMarketQuotesForCodes
  for (let n = 0; n < 4; n++)
    await act(async () => {
      await mounted.result.current.syncPostClosePrices({ force: true })
    })
  expect(mounted.result.current.getMarketQuotesForCodes).toBe(reader)
  expect(mounted.result.current.events[0].status).toBe('pending')
  expect(priceCalls()).toHaveLength(8)
  vi.stubGlobal('fetch', fetcher('complete'))
  await act(async () => {
    await mounted.result.current.syncPostClosePrices({ force: true })
  })
  expect(await reader(['2330'], { ensureSynced: false })).toMatchObject({ 2330: { price: 110 } })
  expect(mounted.result.current.events[0].status).toBe('tracking')
  expect(mounted.result.current.events[0].priceHistory).toEqual([
    { date: '2026/10/14', prices: { 2330: 110 } },
  ])
  expect(priceCalls()).toHaveLength(2)
})

it('new accepted行情 runs even if an older lifecycle read is still in flight', async () => {
  const stable = {
    activePortfolioId: 'me',
    ready: true,
    newsEvents: [event()],
    setNewsEvents: vi.fn(),
    normalizeNewsEvents,
    getEventStockCodes,
    parseSlashDate,
    toSlashDate,
    appendPriceHistory,
    portfolioTransitionRef: { current: { isHydrating: false } },
  }
  let release
  const old = vi.fn(
    () =>
      new Promise((resolve) => {
        release = resolve
      })
  )
  const { rerender } = renderHook((props) => useEventLifecycleSync({ ...stable, ...props }), {
    initialProps: {
      getMarketQuotesForCodes: old,
      marketPriceVersion: 'old',
      marketPriceDate: '20261013',
    },
  })
  const latest = vi.fn(async () => ({ 2330: { price: 110 } }))
  await act(async () => {
    rerender({
      getMarketQuotesForCodes: latest,
      marketPriceVersion: 'accepted',
      marketPriceDate: '20261014',
    })
  })
  expect(stable.setNewsEvents).toHaveBeenCalledTimes(1)
  await act(async () => {
    release({})
  })
  expect(stable.setNewsEvents).toHaveBeenCalledTimes(1)
})

const sessions = [
  ['weekday', TODAY, 'ready', '20261014'],
  ['before-close', '2026-10-14T10:00:00+08:00', 'before-close', '20261013'],
  ['Sunday', '2026-10-11T15:30:00+08:00', 'market-closed', '20261008'],
  ['holiday', '2026-10-09T15:30:00+08:00', 'market-closed', '20261008'],
]
describe.each(sessions)('%s calendar and real lifecycle', (_name, time, gate, completeDate) => {
  it('uses the one trading calendar authority', () => {
    vi.setSystemTime(new Date(time))
    expect(canRunPostClosePriceSync().reason).toBe(gate)
  })
  it.each(['pending', 'tracking', 'empty'])(
    '%s × missing/old/HTTP/last complete close stays bounded and date-honest',
    async (status) => {
      for (const kind of ['missing', 'old', 'http', 'complete']) {
        localStorage.clear()
        vi.setSystemTime(new Date(time))
        vi.stubGlobal('fetch', fetcher(kind, kind === 'old' ? '20261008' : completeDate))
        const seeded = event(status)
        seeded.priceHistory = seeded.priceHistory.filter(
          (item) => item.date.replaceAll('/', '') <= completeDate
        )
        const mounted = integrated(status === 'empty' ? [] : [seeded])
        await act(async () => {
          await mounted.result.current.syncPostClosePrices({ silent: true })
        })
        const count = priceCalls().length
        await act(async () => {
          await mounted.result.current.syncPostClosePrices({ silent: true, force: true })
          await mounted.result.current.getMarketQuotesForCodes(['2330'])
        })
        expect(priceCalls().length - count).toBeLessThanOrEqual(1) // gated serverToday ping only
        if (kind === 'missing' || kind === 'http') {
          expect(mounted.result.current.marketPriceSync.marketDate).toBe(null)
          if (status !== 'empty') expect(mounted.result.current.events[0].status).toBe(status)
        }
        if (kind === 'complete')
          expect(mounted.result.current.marketPriceCache.marketDate).toBe(completeDate)
        if (kind === 'old')
          expect(mounted.result.current.marketPriceCache.marketDate).toBe('20261008')
        if (status === 'empty') expect(mounted.result.current.events).toEqual([])
        mounted.unmount()
      }
    }
  )
})

it.each(['pending', 'tracking'])(
  'natural backoff accepts new complete data and consumes %s events without restarting a stream',
  async (status) => {
    const mounted = integrated([event(status)], true)
    await act(async () => {
      await Promise.resolve()
    })
    expect(mounted.result.current.marketPriceSync.status).toBe('failed')
    vi.stubGlobal('fetch', fetcher('complete'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000)
    })
    expect(mounted.result.current.marketPriceCache.marketDate).toBe('20261014')
    expect(mounted.result.current.events[0].priceHistory).toContainEqual({
      date: '2026/10/14',
      prices: { 2330: 110 },
    })
    if (status === 'tracking')
      expect(mounted.result.current.events[0]).toMatchObject({
        status: 'closed',
        autoReviewed: true,
        correct: true,
      })
    else expect(mounted.result.current.events[0].status).toBe('tracking')
    const count = priceCalls().length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300000)
    })
    expect(priceCalls()).toHaveLength(count)
  }
)

it('holiday cold-start recovers previous complete session after backoff without inventing today', async () => {
  vi.setSystemTime(new Date('2026-10-09T15:30:00+08:00'))
  const mounted = integrated([event()], true)
  await act(async () => {
    await Promise.resolve()
  })
  vi.stubGlobal('fetch', fetcher('complete', '20261008'))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30000)
  })
  expect(mounted.result.current.marketPriceCache.marketDate).toBe('20261008')
  expect(mounted.result.current.events[0].priceHistory).toContainEqual({
    date: '2026/10/08',
    prices: { 2330: 110 },
  })
})

it('depleted/degraded mock keeps per-code budgets and separates client/backend/upstream counters', async () => {
  const upstreamTwse = vi.fn(async () => response({ msgArray: [], degraded: true }))
  const upstreamFinmind = vi.fn(async () =>
    response({ status: 402, msg: 'synthetic depleted', data: [] }, false)
  )
  const backend = vi.fn(async (input) => {
    const url = String(input)
    if (url.includes('/api/twse')) return upstreamTwse()
    if (url.includes('/api/finmind')) return upstreamFinmind()
    return response({ status: 'unavailable', prices: {} })
  })
  vi.stubGlobal(
    'fetch',
    vi.fn((...args) => backend(...args))
  )
  const { result } = renderHook(() =>
    useMarketData({ ...options(), holdings: [{ code: '2330' }, { code: '2317' }] })
  )
  await act(async () => {
    await result.current.syncPostClosePrices({ silent: true })
    await result.current.syncPostClosePrices({ silent: true, force: true })
  })
  for (const delay of [30000, 60000, 120000, 300000]) {
    await act(async () => {
      vi.advanceTimersByTime(delay)
      await result.current.syncPostClosePrices({ silent: true, force: true })
    })
  }
  const byPath = (calls) =>
    Object.fromEntries(
      ['twse', 'finmind', 'close-price'].map((name) => [
        name,
        calls.filter(([url]) => new URL(url, 'http://127.0.0.1').pathname === '/api/' + name)
          .length,
      ])
    )
  const counters = {
    client: byPath(fetch.mock.calls),
    backendMock: byPath(backend.mock.calls),
    upstreamMock: {
      twse: upstreamTwse.mock.calls.length,
      finmind: upstreamFinmind.mock.calls.length,
    },
    realUpstreamHttp: 0,
  }
  expect(counters.client).toEqual({ twse: 4, finmind: 8, 'close-price': 4 })
  expect(counters.backendMock).toEqual(counters.client)
  expect(counters.upstreamMock).toEqual({ twse: 4, finmind: 8 })
  for (const code of ['2317', '2330'])
    expect(
      fetch.mock.calls.filter(
        ([url]) =>
          String(url).includes('/api/finmind') &&
          new URL(url, 'http://127.0.0.1').searchParams.get('code') === code
      )
    ).toHaveLength(4)
  expect(JSON.parse(localStorage.getItem(MARKET_SYNC_BUDGET_KEY)).attempts).toBe(4)
  mkdirSync('.tmp/p1-header-status-e2e', { recursive: true })
  writeFileSync(
    '.tmp/p1-header-status-e2e/degraded-mock-counters.json',
    JSON.stringify(counters, null, 2)
  )
})

it('abort during actual fetch settles, reserves its budget, and allows later recovery', async () => {
  const controller = new AbortController()
  vi.spyOn(fallback, 'fetchMarketQuotesWithDegradedFallback').mockImplementationOnce(
    (_codes, opts) =>
      new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () =>
          reject(new DOMException('synthetic abort', 'AbortError'))
        )
      })
  )
  const { result } = renderHook(() => useMarketData(options()))
  let task
  act(() => {
    task = result.current.syncPostClosePrices({ silent: true, signal: controller.signal })
  })
  const caught = task.catch((error) => error.name)
  await act(async () => {
    controller.abort()
    expect(await caught).toBe('AbortError')
  })
  expect(result.current.priceRead).toMatchObject({
    status: 'failed',
    errorCode: 'PRICE_READ_ABORTED',
  })
  expect(result.current.syncPostClosePrices.getPriceRetryDecision().reason).toBe('backoff')
  await act(async () => {
    vi.advanceTimersByTime(30000)
    await result.current.syncPostClosePrices({ silent: true })
  })
  expect(JSON.parse(localStorage.getItem(MARKET_SYNC_BUDGET_KEY)).attempts).toBe(2)
})

it('corrupt persisted budget repairs once, then all automatic callers see backoff', async () => {
  localStorage.setItem(MARKET_SYNC_BUDGET_KEY, '{')
  const { result } = renderHook(() => useMarketData(options()))
  await act(async () => {
    await result.current.syncPostClosePrices({ silent: true })
    await result.current.syncPostClosePrices({ silent: true, force: true })
  })
  expect(priceCalls()).toHaveLength(2)
  expect(JSON.parse(localStorage.getItem(MARKET_SYNC_BUDGET_KEY)).attempts).toBe(1)
  expect(
    marketSyncBudgetDecision(JSON.parse(localStorage.getItem(MARKET_SYNC_BUDGET_KEY))).reason
  ).toBe('backoff')
})

it('manual force joined to a silent serverToday-only ping performs a real repair and owns its feedback', async () => {
  localStorage.setItem(
    'pf-market-price-cache-v1',
    JSON.stringify({ marketDate: '20261014', prices: { 2330: { price: 100 } } })
  )
  localStorage.setItem(
    'pf-market-price-sync-v1',
    JSON.stringify({ marketDate: '20261014', status: 'success' })
  )
  const normal = fetcher('complete')
  let release
  const pending = new Promise((resolve) => {
    release = resolve
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (...args) => {
      if (fetch.mock.calls.length === 1) await pending
      return normal(...args)
    })
  )
  const notifySaved = vi.fn(),
    { result } = renderHook(() => useMarketData({ ...options(), notifySaved }))
  let silent, manual
  act(() => {
    silent = result.current.syncPostClosePrices({ silent: true })
    manual = result.current.syncPostClosePrices({ force: true })
  })
  await act(async () => {
    release()
    await Promise.all([silent, manual])
  })
  expect(priceCalls()).toHaveLength(3)
  expect(notifySaved).toHaveBeenCalledTimes(1)
  expect(notifySaved.mock.calls[0][0]).toBe(APP_TOAST_MESSAGES.priceSyncCaughtUpAll('10/14', 1))
  expect(JSON.parse(localStorage.getItem(MARKET_SYNC_BUDGET_KEY)).attempts).toBe(1)
})

it('storage quota blocks automation but explicit manual sync still fetches and can recover later', async () => {
  const write = localStorage.setItem.getMockImplementation()
  localStorage.setItem.mockImplementation((key, value) => {
    if (key === MARKET_SYNC_BUDGET_KEY) throw new Error('synthetic quota')
    return write(key, value)
  })
  const notifySaved = vi.fn(),
    { result } = renderHook(() => useMarketData({ ...options(), notifySaved }))
  await act(async () => {
    await result.current.syncPostClosePrices({ silent: true })
  })
  expect(priceCalls()).toHaveLength(0)
  await act(async () => {
    await result.current.refreshPrices()
  })
  expect(priceCalls()).toHaveLength(2)
  expect(notifySaved).toHaveBeenCalledTimes(1)
  localStorage.setItem.mockImplementation(write)
  vi.stubGlobal('fetch', fetcher('complete'))
  await act(async () => {
    await result.current.refreshPrices()
  })
  expect(priceCalls()).toHaveLength(2)
  expect(result.current.marketPriceSync.status).toBe('success')
})

it('self-heal alone wakes after a deferred common attempt instead of marking the day completed', async () => {
  const opts = options(),
    first = renderHook(() => useMarketData(opts))
  await act(async () => {
    await first.result.current.syncPostClosePrices({ silent: true })
  })
  first.unmount()
  vi.stubGlobal('fetch', fetcher('complete'))
  const next = renderHook(() => {
    const market = useMarketData(opts)
    usePostCloseSelfHealSync({
      ready: true,
      viewMode: 'portfolio',
      portfolioViewMode: 'portfolio',
      shouldTriggerPostCloseSelfHeal: true,
      activePortfolioId: 'me',
      todayMarketClock: getTaipeiClock(),
      priceSelfHealRef: market.priceSelfHealRef,
      syncPostClosePrices: market.syncPostClosePrices,
    })
    return market
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30000)
  })
  expect(priceCalls()).toHaveLength(2)
  expect(next.result.current.marketPriceSync.status).toBe('success')
  expect(next.result.current.priceSelfHealRef.current).toEqual({ 'me:2026-10-14': true })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300000)
  })
  expect(priceCalls()).toHaveLength(2)
})

it('manual read with failed durable persistence reports failure instead of a saved-success claim', async () => {
  vi.stubGlobal('fetch', fetcher('complete'))
  localStorage.setItem.mockImplementation(() => {
    throw new Error('synthetic storage full')
  })
  const notifySaved = vi.fn(),
    { result } = renderHook(() => useMarketData({ ...options(), notifySaved }))
  await act(async () => {
    await result.current.refreshPrices()
  })
  expect(priceCalls()).toHaveLength(2)
  expect(result.current.priceRead).toMatchObject({
    status: 'failed',
    errorCode: 'PRICE_ENVELOPE_STORAGE_FAILED',
  })
  expect(notifySaved).toHaveBeenCalledTimes(1)
  expect(notifySaved.mock.calls[0][0]).toBe(APP_TOAST_MESSAGES.priceSyncFailedKeepCache)
})

it('a newer partial legacy cache never banks an older requested quote under the newer date', async () => {
  const fixture = (date, partial = false) =>
    vi.fn(async (input) => {
      const currentCodes = partial ? ['2330'] : ['2330', '3443']
      const prices = partial ? { 2330: 120 } : { 2330: 110, 3443: date === '20261013' ? 210 : 230 }
      return response(
        String(input).includes('/api/twse')
          ? { msgArray: currentCodes.map((code) => mis(code, date, { z: String(prices[code]) })) }
          : officialFixture(prices, date.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'))
      )
    })
  vi.stubGlobal('fetch', fixture('20261013'))
  const tracked = {
    id: 'partial-dated',
    title: 'synthetic',
    date: '2026-10-13',
    trackingStart: '2026/10/13',
    status: 'tracking',
    stocks: ['3443 mock'],
    priceAtEvent: { 3443: 210 },
    priceHistory: [],
  }
  const mounted = integrated([tracked])
  await act(async () => {
    await mounted.result.current.syncPostClosePrices({ force: true })
  })
  expect(mounted.result.current.events[0].priceHistory).toContainEqual({
    date: '2026/10/13',
    prices: { 3443: 210 },
  })
  vi.stubGlobal('fetch', fixture('20261014', true))
  await act(async () => {
    await mounted.result.current.syncPostClosePrices({ force: true })
  })
  expect(mounted.result.current.marketPriceCache.marketDate).toBe('20261014')
  expect(mounted.result.current.marketPriceCache.prices['3443'].price).toBe(210)
  expect(
    mounted.result.current.events[0].priceHistory.some((row) => row.date === '2026/10/14')
  ).toBe(false)
  vi.stubGlobal('fetch', fixture('20261014'))
  await act(async () => {
    await mounted.result.current.syncPostClosePrices({ force: true })
  })
  expect(mounted.result.current.events[0].priceHistory).toContainEqual({
    date: '2026/10/14',
    prices: { 3443: 230 },
  })
})

it('review readiness cannot count a banked day newer than the accepted quote horizon', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) =>
      response(
        String(input).includes('/api/twse')
          ? { msgArray: [mis('2330', '20261013'), mis('3443', '20261013', { z: '210' })] }
          : officialFixture({ 2330: 110, 3443: 210 }, '2026-10-13')
      )
    )
  )
  const tracked = {
    id: 'horizon',
    title: 'synthetic',
    date: '2026-10-08',
    trackingStart: '2026/10/08',
    status: 'tracking',
    stocks: ['3443 mock'],
    pred: 'up',
    priceAtEvent: { 3443: 200 },
    priceHistory: [
      { date: '2026/10/12', prices: { 3443: 220 } },
      { date: '2026/10/13', prices: { 3443: 210 } },
      { date: '2026/10/14', prices: { 3443: 190 } },
    ],
  }
  const mounted = integrated([tracked])
  await act(async () => {
    await mounted.result.current.syncPostClosePrices({ force: true })
  })
  expect(mounted.result.current.events[0].status).toBe('tracking')
  expect(mounted.result.current.events[0].autoReviewed).not.toBe(true)
  expect(mounted.result.current.events[0].priceHistory).toHaveLength(3)
})

it('shipped disabled QS policy keeps dated event observations alive without valuation certification', async () => {
  const { buildCloseEvidence, readCloseEvidence } =
    await import('../../api/_lib/close-price-evidence.js')
  const prices = { 2330: 110 },
    asOf = '2026-10-14'
  const official = {
    status: 'resolved',
    asOf,
    prices: { 2330: { close: 110, ts: asOf + 'T13:30:00+08:00' } },
    evidence: { schemaVersion: 1, rows: {} },
  }
  const proof = buildCloseEvidence('2330', official.prices['2330'], asOf, {
    rawTimestampIdentity: { kind: 'string', value: official.prices['2330'].ts },
    timestampPrecision: 'second',
    normalizedTimestamp: official.prices['2330'].ts,
    requestedFrom: asOf,
    requestedTo: asOf,
    requestStartedAt: asOf + 'T15:30:00+08:00',
    requestFinishedAt: asOf + 'T15:30:01+08:00',
  })
  const eligibility = readCloseEvidence(proof, official.prices['2330'], '2330', asOf)
  expect(eligibility).toMatchObject({ status: 'unverified', reason: 'RULE_DISABLED' })
  official.evidence.rows['2330'] = { proof, eligibility }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) =>
      response(
        String(input).includes('/api/twse') ? { msgArray: [mis('2330', '20261014')] } : official
      )
    )
  )
  const mounted = integrated([event()])
  await act(async () => {
    await mounted.result.current.syncPostClosePrices({ force: true })
  })
  expect(mounted.result.current.priceEvidence.lastComplete).toBe(null)
  expect(mounted.result.current.priceEvidence.lastVerifiedCandidate).toBe(null)
  expect(mounted.result.current.events[0].status).toBe('tracking')
  expect(mounted.result.current.events[0].priceHistory).toContainEqual({
    date: '2026/10/14',
    prices,
  })
  expect(mounted.result.current.marketPriceCache.eventQuotes['2330'][0].priceKind).toBe('intraday')
})

it('each event selects its own source day when another stock remains on the prior session', async () => {
  const first = {
    ...event('tracking'),
    id: 'old-3443',
    stocks: ['3443 mock'],
    trackingStart: '2026/10/13',
    priceAtEvent: { 3443: 210 },
    priceHistory: [],
  }
  const second = {
    ...event('tracking'),
    id: 'new-2330',
    trackingStart: '2026/10/13',
    priceHistory: [],
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) =>
      response(
        String(input).includes('/api/twse')
          ? { msgArray: [mis('2330', '20261013'), mis('3443', '20261013', { z: '210' })] }
          : { status: 'unavailable' }
      )
    )
  )
  const mounted = integrated([first, second])
  await act(async () => {
    await mounted.result.current.syncPostClosePrices({ force: true })
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) =>
      response(
        String(input).includes('/api/twse')
          ? { msgArray: [mis('2330', '20261014', { z: '120' })] }
          : { status: 'unavailable' }
      )
    )
  )
  await act(async () => {
    await mounted.result.current.syncPostClosePrices({ force: true })
  })
  expect(
    mounted.result.current.events
      .find((row) => row.id === 'old-3443')
      .priceHistory.some((row) => row.date === '2026/10/14')
  ).toBe(false)
  expect(
    mounted.result.current.events.find((row) => row.id === 'new-2330').priceHistory
  ).toContainEqual({ date: '2026/10/14', prices: { 2330: 120 } })
})

it('mixed source dates in one attempt bank each event on its own date despite the global date', async () => {
  const first = {
    ...event('tracking'),
    id: 'old-3443',
    stocks: ['3443 mock'],
    trackingStart: '2026/10/13',
    priceAtEvent: { 3443: 210 },
    priceHistory: [],
  }
  const second = {
    ...event('tracking'),
    id: 'new-2330',
    trackingStart: '2026/10/13',
    priceHistory: [],
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) =>
      response(
        String(input).includes('/api/twse')
          ? {
              msgArray: [
                mis('2330', '20261014', { z: '120' }),
                mis('3443', '20261013', { z: '210' }),
              ],
            }
          : { status: 'unavailable' }
      )
    )
  )
  const mounted = integrated([first, second])
  await act(async () => {
    await mounted.result.current.syncPostClosePrices({ force: true })
  })
  expect(mounted.result.current.marketPriceCache.marketDate).toBe('20261014')
  expect(
    mounted.result.current.events.find((row) => row.id === 'old-3443').priceHistory
  ).toContainEqual({ date: '2026/10/13', prices: { 3443: 210 } })
  expect(
    mounted.result.current.events.find((row) => row.id === 'new-2330').priceHistory
  ).toContainEqual({ date: '2026/10/14', prices: { 2330: 120 } })
})

it('an intraday current-session read is never retroactively banked after the close', async () => {
  vi.setSystemTime(new Date('2026-10-14T10:00:00+08:00'))
  vi.stubGlobal('fetch', fetcher('old', '20261014'))
  const mounted = integrated([event()])
  await act(async () => {
    await mounted.result.current.syncPostClosePrices({ force: true })
  })
  expect(mounted.result.current.marketPriceCache.eventQuotes).toBeUndefined()
  vi.setSystemTime(new Date(TODAY))
  expect(
    await mounted.result.current.getMarketQuotesForCodes(['2330'], {
      ensureSynced: false,
      acceptedOnly: true,
    })
  ).toEqual({})
})

it.each(['ritual', 'self-heal', 'both'])(
  'shipped disabled policy: %s issues zero price requests for 60 minutes after successful current-day sync',
  async (mode) => {
    // Ordinary MIS observation + unavailable official endpoint: no synthetic QS approval.
    vi.stubGlobal('fetch', fetcher('old', '20261014'))
    const opts = options()
    const mounted = renderHook(() => {
      const market = useMarketData(opts)
      usePostCloseSilentSync({
        ready: mode !== 'self-heal',
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        activePortfolioId: 'me',
        syncPostClosePrices: market.syncPostClosePrices,
      })
      usePostCloseSelfHealSync({
        ready: mode !== 'ritual',
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        shouldTriggerPostCloseSelfHeal: true,
        activePortfolioId: 'me',
        todayMarketClock: getTaipeiClock(),
        priceSelfHealRef: market.priceSelfHealRef,
        syncPostClosePrices: market.syncPostClosePrices,
      })
      return market
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(mounted.result.current.marketPriceSync).toMatchObject({
      status: 'success',
      marketDate: '20261014',
    })
    expect(mounted.result.current.priceEvidence.lastComplete).toBe(null)
    expect(mounted.result.current.priceEvidence.lastVerifiedCandidate).toBe(null)
    expect(mounted.result.current.syncPostClosePrices.getPriceRetryDecision()).toMatchObject({
      allowed: false,
      reason: 'already-synced',
    })
    const before = priceCalls().length
    expect(before).toBe(2)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 60000)
    })
    expect(priceCalls().length - before).toBe(0)
    if (mode !== 'ritual')
      expect(mounted.result.current.priceSelfHealRef.current['me:2026-10-14']).toBe(true)
    mounted.unmount()
    // The stop decision survives reload and explicitly passed evidenceRetry.
    const reloaded = renderHook(() => useMarketData(opts))
    expect(reloaded.result.current.syncPostClosePrices.getPriceRetryDecision().reason).toBe(
      'already-synced'
    )
    await act(async () => {
      await reloaded.result.current.syncPostClosePrices({ silent: true, evidenceRetry: true })
    })
    // Legacy serverToday ping is separate from full quote acquisition.
    expect(
      fetch.mock.calls.filter(([url]) => String(url).includes('/api/close-price'))
    ).toHaveLength(1)
    reloaded.unmount()
  }
)

it('M9: evidenceRetry reacquires missing tracked codes after same-day partial sync under shipped policy', async () => {
  localStorage.setItem(
    'pf-market-price-cache-v1',
    JSON.stringify({ marketDate: '20261014', prices: { 2330: { price: 100 } } })
  )
  localStorage.setItem(
    'pf-market-price-sync-v1',
    JSON.stringify({
      marketDate: '20261014',
      status: 'partial',
      codes: ['2330', '3443'],
      failedCodes: ['3443'],
    })
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) =>
      response(
        String(input).includes('/api/twse')
          ? {
              serverToday: '2026-10-14',
              msgArray: [mis('2330', '20261014'), mis('3443', '20261014')],
            }
          : { status: 'unavailable', prices: {} }
      )
    )
  )
  const opts = { ...options(), holdings: [...holdings, { code: '3443', qty: 1 }] }
  const { result } = renderHook(() => {
    const market = useMarketData(opts)
    usePostCloseSilentSync({
      ready: true,
      viewMode: 'portfolio',
      portfolioViewMode: 'portfolio',
      activePortfolioId: 'me',
      syncPostClosePrices: market.syncPostClosePrices,
    })
    return market
  })
  // The first ordinary ritual is gated by partial same-day metadata; its
  // natural evidenceRetry timer must acquire the missing code without manual input.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  expect(result.current.marketPriceSync.status).toBe('success')
  expect(result.current.marketPriceCache.prices['3443'].price).toBeGreaterThan(0)
  expect(fetch.mock.calls.filter(([url]) => String(url).includes('/api/close-price'))).toHaveLength(
    1
  )
  expect(result.current.syncPostClosePrices.getPriceRetryDecision().reason).toBe('already-synced')
})

it.each(['2026-10-11T15:30:00+08:00', '2026-10-14T10:00:00+08:00'])(
  'cold start at %s retains bounded recovery: four attempts per aligned 15-minute window',
  async (time) => {
    vi.setSystemTime(new Date(time))
    const mounted = integrated([], true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    for (let step = 0; step < 119; step++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30000)
      })
    }
    expect(priceCalls()).toHaveLength(32) // 16 attempts; 1 TWSE + 1 official request each.
    expect(mounted.result.current.marketPriceSync.status).toBe('failed')
    mounted.unmount()
  }
)

it('successful self-heal mark revalidates newly added codes without resetting the shared budget', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) =>
      response(
        String(input).includes('/api/twse')
          ? {
              serverToday: getTaipeiClock().marketDate,
              msgArray: ['2330', '3443']
                .filter((code) => String(input).includes('_' + code + '.tw'))
                .map((code) => mis(code, '20261014')),
            }
          : { status: 'unavailable', prices: {} }
      )
    )
  )
  const opts = options()
  const mounted = renderHook(
    ({ rows }) => {
      const market = useMarketData({ ...opts, holdings: rows })
      usePostCloseSelfHealSync({
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        shouldTriggerPostCloseSelfHeal: true,
        activePortfolioId: 'me',
        todayMarketClock: getTaipeiClock(),
        priceSelfHealRef: market.priceSelfHealRef,
        syncPostClosePrices: market.syncPostClosePrices,
      })
      return market
    },
    { initialProps: { rows: holdings } }
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(mounted.result.current.priceSelfHealRef.current['me:2026-10-14']).toBe(true)
  mounted.rerender({ rows: [...holdings, { code: '3443', qty: 1 }] })
  expect(mounted.result.current.syncPostClosePrices.getPriceRetryDecision().reason).toBe('backoff')
  expect(JSON.parse(localStorage.getItem(MARKET_SYNC_BUDGET_KEY)).attempts).toBe(1)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30000)
  })
  expect(mounted.result.current.marketPriceCache.prices['3443'].price).toBeGreaterThan(0)
  expect(mounted.result.current.priceSelfHealRef.current['me:2026-10-14']).toBe(true)
  expect(JSON.parse(localStorage.getItem(MARKET_SYNC_BUDGET_KEY)).attempts).toBe(2)
  const afterRecovery = priceCalls().length
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300000)
  })
  expect(priceCalls()).toHaveLength(afterRecovery)
})

it('a global current date with mixed-date observations does not complete ordinary sync', async () => {
  localStorage.setItem(
    'pf-market-price-cache-v1',
    JSON.stringify({
      marketDate: '20261014',
      prices: { 2330: { price: 100 }, 3443: { price: 100 } },
      eventQuotes: {
        2330: [{ price: 100, asOf: '2026-10-14', source: 'twse-mis', priceKind: 'intraday' }],
        3443: [{ price: 100, asOf: '2026-10-13', source: 'twse-mis', priceKind: 'intraday' }],
      },
    })
  )
  localStorage.setItem(
    'pf-market-price-sync-v1',
    JSON.stringify({ marketDate: '20261014', status: 'success' })
  )
  const { result } = renderHook(() =>
    useMarketData({ ...options(), holdings: [...holdings, { code: '3443', qty: 1 }] })
  )
  expect(result.current.syncPostClosePrices.getPriceRetryDecision().allowed).toBe(true)
})

it('hydration completion consumes already cached prices without changing the quote or event version', async () => {
  const transition = { current: { isHydrating: true } }
  const reader = vi.fn(async () => ({ 2330: { price: 110, asOf: '2026-10-14' } }))
  const setNewsEvents = vi.fn()
  const props = {
    activePortfolioId: 'me',
    ready: true,
    newsEvents: [event()],
    setNewsEvents,
    portfolioTransitionRef: transition,
    getMarketQuotesForCodes: reader,
    marketPriceDate: '20261014',
    marketPriceVersion: 'unchanged-price-version',
    normalizeNewsEvents,
    getEventStockCodes,
    parseSlashDate,
    toSlashDate,
    appendPriceHistory,
    readEventClose: async () => 104,
  }
  const mounted = renderHook(() => useEventLifecycleSync(props))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(reader).not.toHaveBeenCalled()
  transition.current.isHydrating = false
  mounted.rerender()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(reader).toHaveBeenCalledTimes(1)
  expect(reader).toHaveBeenCalledWith(['2330'], { ensureSynced: false, acceptedOnly: true })
  expect(setNewsEvents).toHaveBeenCalledWith(
    expect.arrayContaining([
      // The event-day close (10/8), not the 10/14 quote that is current when the page opens.
      expect.objectContaining({ status: 'tracking', priceAtEvent: { 2330: 104 } }),
    ])
  )
  expect(priceCalls()).toHaveLength(0)
})

// MIS only lists tse_/otc_ codes it knows. 興櫃 stocks, expired warrants and
// non-TW event codes never get a row, so retrying the same session cannot
// price them. These tests use the shipped policy and production predicates.
const listedFetcher = (listed, date, { degraded = false } = {}) =>
  vi.fn(async (input) => {
    const url = String(input)
    if (url.includes('/api/twse'))
      return response({
        serverToday: getTaipeiClock().marketDate,
        ...(degraded ? { degraded: true } : {}),
        msgArray: listed
          .filter((code) => url.includes(`_${code}.tw`))
          .map((code) => mis(code, date)),
      })
    if (url.includes('/api/finmind'))
      return response({ status: 402, msg: 'synthetic quota depleted', data: [] }, false)
    return response({ status: 'unavailable', prices: {} })
  })
const closeCalls = () =>
  fetch.mock.calls.filter(([url]) => String(url).includes('/api/close-price')).length
function shippedAutoSync(codes) {
  const opts = options()
  return renderHook(
    ({ rows }) => {
      const market = useMarketData({ ...opts, holdings: rows })
      const clock = getTaipeiClock()
      usePostCloseSilentSync({
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        activePortfolioId: 'me',
        syncPostClosePrices: market.syncPostClosePrices,
      })
      usePostCloseSelfHealSync({
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        // usePortfolioDerivedData: weekday post-close with holdings.
        shouldTriggerPostCloseSelfHeal: !clock.isWeekend && clock.minutes >= 13 * 60 + 35,
        activePortfolioId: 'me',
        todayMarketClock: clock,
        priceSelfHealRef: market.priceSelfHealRef,
        syncPostClosePrices: market.syncPostClosePrices,
      })
      return market
    },
    { initialProps: { rows: codes.map((code) => ({ code, qty: 1, cost: 100, price: 100 })) } }
  )
}
async function advanceMinutes(minutes) {
  for (let minute = 0; minute < minutes; minute++)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000)
    })
}

it('a code the successful attempt requested but MIS never listed does not keep ritual or self-heal open', async () => {
  vi.stubGlobal('fetch', listedFetcher(['2330', '3443'], '20261014'))
  const mounted = shippedAutoSync(['2330', '9990'])
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000)
  })
  expect(priceCalls()).toHaveLength(2)
  await advanceMinutes(60)
  expect(priceCalls()).toHaveLength(2)
  expect(mounted.result.current.marketPriceSync).toMatchObject({
    status: 'success',
    unquotedCodes: ['9990'],
  })
  expect(mounted.result.current.syncPostClosePrices.getPriceRetryDecision().reason).toBe(
    'already-synced'
  )
  // A newly tracked code was never asked about and is revalidated once.
  mounted.rerender({
    rows: ['2330', '9990', '3443'].map((code) => ({ code, qty: 1, cost: 100, price: 100 })),
  })
  await advanceMinutes(2)
  expect(priceCalls()).toHaveLength(4)
  expect(mounted.result.current.marketPriceCache.prices['3443'].price).toBeGreaterThan(0)
  await advanceMinutes(60)
  expect(priceCalls()).toHaveLength(4)
  mounted.unmount()
})

it.each([
  ['2026-10-11T15:30:00+08:00', '20261008'],
  ['2026-10-14T10:00:00+08:00', '20261014'],
])(
  'cold start at %s stops once the session answered every code it can list',
  async (time, misDate) => {
    vi.setSystemTime(new Date(time))
    vi.stubGlobal('fetch', listedFetcher(['2330'], misDate))
    const mounted = shippedAutoSync(['2330', '9990'])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(priceCalls()).toHaveLength(2)
    expect(mounted.result.current.syncPostClosePrices.getPriceRetryDecision().reason).toBe(
      'session-gate'
    )
    await advanceMinutes(60)
    expect(priceCalls()).toHaveLength(2)
    // Getter callers share the same cold-start judgement: at most the daily
    // serverToday ping, never another price attempt.
    await act(async () => {
      await mounted.result.current.getMarketQuotesForCodes(['2330'])
      await mounted.result.current.getMarketQuotesForCodes(['2330'])
    })
    expect(closeCalls()).toBe(1)
    mounted.unmount()
  }
)

it('an unlisted code answered in an earlier session is asked again in the next cold-start session', async () => {
  vi.setSystemTime(new Date('2026-10-11T15:30:00+08:00'))
  localStorage.setItem(
    'pf-market-price-cache-v1',
    JSON.stringify({ marketDate: '20261007', prices: { 2330: { price: 100 } } })
  )
  localStorage.setItem(
    'pf-market-price-sync-v1',
    JSON.stringify({
      marketDate: '20261007',
      syncedAt: '2026-10-07T07:40:00.000Z',
      status: 'success',
      codes: ['2330', '9990'],
      failedCodes: [],
      unquotedCodes: ['9990'],
    })
  )
  vi.stubGlobal('fetch', listedFetcher(['2330'], '20261008'))
  const mounted = shippedAutoSync(['2330', '9990'])
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000)
  })
  expect(priceCalls()).toHaveLength(2)
  expect(mounted.result.current.marketPriceSync.marketDate).toBe('20261008')
  await advanceMinutes(60)
  expect(priceCalls()).toHaveLength(2)
  mounted.unmount()
})

it('a code whose price read failed is never treated as unlisted and keeps bounded recovery', async () => {
  vi.setSystemTime(new Date('2026-10-11T15:30:00+08:00'))
  // Degraded batch: 9990 falls through to FinMind, which fails -> failedCodes.
  vi.stubGlobal('fetch', listedFetcher(['2330'], '20261008', { degraded: true }))
  const mounted = shippedAutoSync(['2330', '9990'])
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000)
  })
  expect(mounted.result.current.marketPriceSync).toMatchObject({
    status: 'partial',
    failedCodes: ['9990'],
  })
  expect(mounted.result.current.marketPriceSync.unquotedCodes).toBeUndefined()
  // Four attempts fill the aligned 15:30 window; the next one waits for 15:45.
  await advanceMinutes(14)
  expect(closeCalls()).toBe(4)
  mounted.unmount()
})

it('a legacy cache without per-code history still revalidates a tracked code it never priced', () => {
  localStorage.setItem(
    'pf-market-price-cache-v1',
    JSON.stringify({ marketDate: '20261014', prices: { 2330: { price: 100 } } })
  )
  localStorage.setItem(
    'pf-market-price-sync-v1',
    JSON.stringify({
      marketDate: '20261014',
      syncedAt: '2026-10-14T07:31:00.000Z',
      status: 'success',
      codes: ['2330'],
      failedCodes: [],
    })
  )
  const { result } = renderHook(() =>
    useMarketData({ ...options(), holdings: [...holdings, { code: '3443', qty: 1 }] })
  )
  expect(result.current.syncPostClosePrices.getPriceRetryDecision()).toMatchObject({
    allowed: true,
  })
})

it('an observation persisted beyond the current horizon is never selected by the lifecycle reader', async () => {
  // A wall clock corrected backward (or a restored cache) can leave a row
  // dated after the read horizon. Pre-close it is still an intraday read.
  vi.setSystemTime(new Date('2026-10-14T10:00:00+08:00'))
  localStorage.setItem(
    'pf-market-price-cache-v1',
    JSON.stringify({
      marketDate: '20261014',
      prices: { 2330: { price: 120 } },
      eventQuotes: {
        2330: [
          { price: 120, asOf: '2026-10-14', source: 'twse-mis', priceKind: 'intraday' },
          { price: 100, asOf: '2026-10-13', source: 'twse-mis', priceKind: 'intraday' },
        ],
      },
    })
  )
  const { result } = renderHook(() => useMarketData(options()))
  await expect(
    result.current.getMarketQuotesForCodes(['2330'], { acceptedOnly: true })
  ).resolves.toEqual({ 2330: { price: 100, asOf: '2026-10-13' } })
  expect(priceCalls()).toHaveLength(0)
})

it('a tracked set reduced to codes this session already found unlisted stays complete', () => {
  localStorage.setItem(
    'pf-market-price-cache-v1',
    JSON.stringify({
      marketDate: '20261014',
      prices: { 2330: { price: 100 } },
      eventQuotes: {
        2330: [{ price: 100, asOf: '2026-10-14', source: 'twse-mis', priceKind: 'intraday' }],
      },
    })
  )
  localStorage.setItem(
    'pf-market-price-sync-v1',
    JSON.stringify({
      marketDate: '20261014',
      syncedAt: '2026-10-14T07:31:00.000Z',
      status: 'success',
      codes: ['2330', '9990'],
      failedCodes: [],
      unquotedCodes: ['9990'],
    })
  )
  const { result } = renderHook(() =>
    useMarketData({ ...options(), holdings: [{ code: '9990', qty: 1 }] })
  )
  expect(result.current.syncPostClosePrices.getPriceRetryDecision().reason).toBe('already-synced')
})

it('allows morning wake-up catchup retry before 13:35 when only yesterday intraday quote exists', () => {
  vi.setSystemTime(new Date('2026-10-15T08:47:00+08:00'))
  localStorage.setItem(
    'pf-market-price-cache-v1',
    JSON.stringify({
      marketDate: '2026-10-14',
      syncedAt: '2026-10-14T10:00:00+08:00',
      prices: {
        2330: {
          price: 100,
          yesterday: 99,
          change: 1,
          asOf: '2026-10-14',
          fetchedAt: '2026-10-14T10:00:00+08:00',
          source: 'twse',
        },
      },
    })
  )
  const { result } = renderHook(() => useMarketData(options()))
  expect(result.current.syncPostClosePrices.getPriceRetryDecision()).toMatchObject({
    allowed: true,
    reason: 'retry-ready',
  })
})
