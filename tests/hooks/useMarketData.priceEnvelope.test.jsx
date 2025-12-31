import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useMarketData } from '../../src/hooks/useMarketData.js'
import * as fallbackRuntime from '../../src/lib/marketQuoteFallback.js'
import { usePostCloseSilentSync } from '../../src/hooks/usePostCloseSilentSync.js'
import { officialFixture, mis, response } from '../fixtures/price-envelope.js'
import { PRICE_ENVELOPE_STORAGE_KEY } from '../../src/lib/priceEnvelopeStorage.js'
import { selectCompletePrices } from '../../src/lib/priceEnvelope.js'
import { MARKET_PRICE_CACHE_KEY, MARKET_PRICE_SYNC_KEY } from '../../src/constants.js'

// Only storage IO is stubbed: real producer, gate, extractor, fallback, overlay,
// state and silent ritual are under test. No external market requests.
vi.mock('../../src/lib/portfolioUtils.js', () => ({
  pfKey: (pid, suffix) => `pf-${pid}-${suffix}`,
  readStorageValue: (key) => JSON.parse(localStorage.getItem(key)),
  save: async (key, value) => {
    localStorage.setItem(key, JSON.stringify(value))
  },
}))
const args = (extra = {}) => ({
  holdings: [{ code: '2330', qty: 1, price: 100 }],
  portfoliosRef: { current: [{ id: 'me' }] },
  activePortfolioIdRef: { current: 'me' },
  viewModeRef: { current: 'portfolio' },
  ...extra,
})
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
function quotesFetch(official = officialFixture()) {
  return vi.fn(async (url) =>
    response(
      url.includes('/api/twse') ? { msgArray: [mis()], serverToday: '2026-10-07' } : official
    )
  )
}
beforeEach(() => {
  const values = new Map()
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key) => values.get(key) ?? null),
    setItem: vi.fn((key, value) => values.set(key, value)),
    clear: () => values.clear(),
  })
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-07T22:01:00+08:00'))
  vi.stubGlobal('fetch', quotesFetch())
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('QP producer real hook lifecycle', () => {
  it('silent actual fetch renders loading; verified success settles and reloads without touching legacy proof', async () => {
    const gate = deferred()
    fetch.mockImplementationOnce(() => gate.promise)
    const setHoldings = vi.fn()
    const { result, unmount } = renderHook(() => useMarketData(args({ setHoldings })))
    let task
    act(() => {
      task = result.current.syncPostClosePrices({ silent: true })
    })
    expect(result.current.priceRead).toMatchObject({ status: 'loading', requestedCodes: ['2330'] })
    expect(result.current.priceRead.requestId).toEqual(expect.any(String))
    await act(async () => {
      gate.resolve(response({ msgArray: [mis()] }))
      await task
    })
    expect(result.current.priceRead.status).toBe('success')
    expect(result.current.priceEvidence.lastComplete).toMatchObject({
      asOf: '2026-10-07',
      valuationComplete: true,
    })
    expect(JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY)).prices['2330'].price).toBe(110)
    expect(
      JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY)).prices['2330'].evidence
    ).toBeUndefined()
    expect(setHoldings).toHaveBeenCalled()
    const stored = result.current.priceEvidence
    unmount()
    const reloaded = renderHook(() => useMarketData(args()))
    expect(reloaded.result.current.priceEvidence).toEqual(stored)
  })
  it('missing request difference settles partial; empty quotes settles failed', async () => {
    const { result } = renderHook(() =>
      useMarketData(args({ holdings: [{ code: '2330' }, { code: '2317' }] }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })
    expect(result.current.priceRead.status).toBe('partial')
    expect(result.current.priceEvidence.latestAttempt.missingCodes).toEqual(['2317'])
    expect(result.current.priceEvidence.lastComplete).toBe(null)
    fetch.mockImplementation(async () => response({ msgArray: [] }))
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: false, force: true })
    })
    expect(result.current.priceRead.status).toBe('failed')
  })
  it('one verified holding candidate survives watchlist partial, later failure and v2 reload; no false LKG', async () => {
    const options = args({ watchlist: [{ code: '9999' }] })
    const { result, unmount } = renderHook(() => useMarketData(options))
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })
    expect(result.current.priceRead.status).toBe('partial')
    expect(result.current.priceEvidence.lastComplete).toBe(null)
    expect(result.current.priceEvidence.lastVerifiedCandidate.requestedCodes).toEqual(['2330'])
    fetch.mockImplementation(async () => response({ msgArray: [] }))
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: false, force: true })
    })
    expect(result.current.priceRead.status).toBe('failed')
    expect(result.current.priceEvidence.lastComplete).toBe(null)
    expect(selectCompletePrices(result.current.priceEvidence, ['2330'])).toMatchObject({
      asOf: '2026-10-07',
      rows: { 2330: { price: 111 } },
    })
    unmount()
    const loaded = renderHook(() => useMarketData(options))
    expect(loaded.result.current.priceEvidence.latestAttempt.status).toBe('failed')
    expect(loaded.result.current.priceEvidence.lastComplete).toBe(null)
    expect(
      selectCompletePrices(loaded.result.current.priceEvidence, ['2330']).rows['2330'].price
    ).toBe(111)
    expect(selectCompletePrices(loaded.result.current.priceEvidence, ['2330', '9999'])).toBe(null)
  })
  it.each(['empty-memory', 'older-memory'])(
    'a stale writer (%s) keeps the persisted complete package and budget from another hook',
    async (mode) => {
      const stale = renderHook(() => useMarketData(args()))
      if (mode === 'older-memory') {
        await act(async () => {
          await stale.result.current.syncPostClosePrices({ silent: true })
        })
        vi.setSystemTime(new Date('2026-10-08T22:01:00+08:00'))
        vi.stubGlobal('fetch', quotesFetch(officialFixture({ 2330: 112 }, '2026-10-08')))
      }
      const current = renderHook(() => useMarketData(args()))
      await act(async () => {
        await current.result.current.syncPostClosePrices({ silent: false, force: true })
      })
      const durable = JSON.parse(localStorage.getItem(PRICE_ENVELOPE_STORAGE_KEY))
      fetch.mockImplementation(async () => response({ msgArray: [] }))
      await act(async () => {
        await stale.result.current.syncPostClosePrices({ silent: false, force: true })
      })
      expect(stale.result.current.priceRead.status).toBe('failed')
      const loaded = renderHook(() => useMarketData(args()))
      expect(loaded.result.current.priceEvidence.lastComplete).toEqual(durable.lastComplete)
      expect(loaded.result.current.priceEvidence.lastVerifiedCandidate).toEqual(
        durable.lastVerifiedCandidate
      )
      expect(loaded.result.current.priceEvidence.retry.attempts).toBe(durable.retry.attempts + 1)
      expect(selectCompletePrices(loaded.result.current.priceEvidence, ['2330']).asOf).toBe(
        durable.lastComplete.asOf
      )
    }
  )
  it('QS disabled actual payload remains unverified although legacy success', async () => {
    const official = officialFixture()
    official.evidence.rows['2330'].eligibility = { status: 'unverified', reason: 'RULE_DISABLED' }
    official.evidence.rows['2330'].proof.certification.status = 'unverified'
    vi.stubGlobal('fetch', quotesFetch(official))
    const { result } = renderHook(() => useMarketData(args()))
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })
    expect(result.current.marketPriceSync.status).toBe('success')
    expect(result.current.priceRead.status).toBe('success')
    expect(result.current.priceEvidence.latestAttempt.valuationComplete).toBe(false)
    expect(result.current.priceEvidence.lastComplete).toBe(null)
  })
  it('gate skip/serverToday ping/no codes are never loading', async () => {
    localStorage.setItem(
      MARKET_PRICE_SYNC_KEY,
      JSON.stringify({ marketDate: '2026-10-07', status: 'success' })
    )
    localStorage.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({ marketDate: '2026-10-07', prices: { 2330: { price: 110 } } })
    )
    const ping = deferred()
    fetch.mockImplementationOnce(() => ping.promise)
    const { result } = renderHook(() => useMarketData(args()))
    let task
    act(() => {
      task = result.current.syncPostClosePrices({ silent: true })
    })
    expect(result.current.priceRead.status).toBe('idle')
    await act(async () => {
      ping.resolve(response({ serverToday: '2026-10-07' }))
      await task
    })
    expect(result.current.priceRead.status).toBe('idle')
    expect(localStorage.getItem(PRICE_ENVELOPE_STORAGE_KEY)).toBe(null)
    const empty = renderHook(() => useMarketData(args({ holdings: [] })))
    await act(async () => {
      await empty.result.current.syncPostClosePrices({ silent: true })
    })
    expect(empty.result.current.priceRead.status).toBe('idle')
  })
  it('reject and abort settle; a later forced manual attempt is reachable', async () => {
    const { result } = renderHook(() => useMarketData(args()))
    const controller = new AbortController()
    const gate = deferred()
    fetch.mockImplementationOnce((_url, init) => {
      init.signal.addEventListener('abort', () =>
        gate.reject(new DOMException('abort', 'AbortError'))
      )
      return gate.promise
    })
    let task
    act(() => {
      task = result.current.syncPostClosePrices({ silent: true, signal: controller.signal })
    })
    expect(result.current.priceRead.status).toBe('loading')
    await act(async () => {
      controller.abort()
      await expect(task).rejects.toMatchObject({ name: 'AbortError' })
    })
    expect(result.current.priceRead).toMatchObject({
      status: 'failed',
      errorCode: 'PRICE_READ_ABORTED',
    })
    fetch.mockImplementation(async () => {
      throw new Error('synthetic fetch failure')
    })
    await act(async () => {
      await result.current.syncPostClosePrices({ force: true, silent: false })
    })
    expect(result.current.priceRead.status).toBe('failed')
    fetch.mockImplementation(quotesFetch())
    await act(async () => {
      await result.current.syncPostClosePrices({ force: true, silent: false })
    })
    expect(result.current.priceRead.status).toBe('success')
  })
  it('actual producer rejection settles failed then next force settles success', async () => {
    const spy = vi
      .spyOn(fallbackRuntime, 'fetchMarketQuotesWithDegradedFallback')
      .mockRejectedValueOnce(new Error('synthetic producer rejection'))
    const { result } = renderHook(() => useMarketData(args()))
    await act(async () => {
      await expect(result.current.syncPostClosePrices({ silent: true })).rejects.toThrow(
        'synthetic producer rejection'
      )
    })
    expect(result.current.priceRead).toMatchObject({
      status: 'failed',
      errorCode: 'PRICE_READ_REJECTED',
    })
    spy.mockRestore()
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: false, force: true })
    })
    expect(result.current.priceRead.status).toBe('success')
  })
  it('rejected persistence in legacy task cannot leave shadow loading', async () => {
    const { result } = renderHook(() => useMarketData(args()))
    // Invalid data throws at JSON parsing before fetch, so no new loading.
    localStorage.setItem(MARKET_PRICE_SYNC_KEY, '{')
    await act(async () => {
      await expect(result.current.syncPostClosePrices({ force: true })).rejects.toThrow()
    })
    expect(result.current.priceRead.status).toBe('idle')
  })
  it('reject before fetch blocks automatic zero-delay retry, then force recovery remains possible', async () => {
    const policy = { enabled: true }
    const { result } = renderHook(() => useMarketData(args({ priceRetryPolicy: policy })))
    localStorage.setItem(MARKET_PRICE_SYNC_KEY, '{')
    await act(async () => {
      await expect(result.current.syncPostClosePrices({ silent: true })).rejects.toThrow()
    })
    expect(result.current.priceRead.status).toBe('idle')
    expect(result.current.syncPostClosePrices.getPriceRetryDecision()).toMatchObject({
      allowed: false,
      reason: 'task-rejected-before-fetch',
    })
    expect(fetch).not.toHaveBeenCalled()
    localStorage.setItem(MARKET_PRICE_SYNC_KEY, 'null')
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: false, force: true })
    })
    expect(result.current.priceRead.status).toBe('success')
  })
  it('storage failure settles failed and retains in-memory complete evidence', async () => {
    const policy = { enabled: true }
    const { result } = renderHook(() => useMarketData(args({ priceRetryPolicy: policy })))
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })
    const previous = result.current.priceEvidence
    const original = localStorage.setItem.getMockImplementation()
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(function (key, value) {
      if (key === PRICE_ENVELOPE_STORAGE_KEY) throw new Error('quota')
      original(key, value)
    })
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: false, force: true })
    })
    expect(result.current.priceRead).toMatchObject({
      status: 'failed',
      errorCode: 'PRICE_ENVELOPE_STORAGE_FAILED',
    })
    expect(result.current.priceEvidence).toBe(previous)
    expect(result.current.syncPostClosePrices.getPriceRetryDecision().reason).toBe('storage-failed')
    spy.mockRestore()
  })
  it('enabled natural ritual really reacquires late evidence after legacy success; default adds no requests', async () => {
    const official = officialFixture()
    official.evidence.rows['2330'].eligibility.status = 'unverified'
    let officialCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) =>
        response(
          url.includes('/api/twse')
            ? { msgArray: [mis()] }
            : ++officialCalls === 1
              ? official
              : officialFixture()
        )
      )
    )
    const policy = { enabled: true, maxAttempts: 3, backoffMs: 60000 }
    const { result } = renderHook(() => {
      const market = useMarketData(args({ priceRetryPolicy: policy }))
      usePostCloseSilentSync({
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        activePortfolioId: 'me',
        syncPostClosePrices: market.syncPostClosePrices,
      })
      return market
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current.priceEvidence.lastComplete).toBe(null)
    expect(officialCalls).toBe(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000)
    })
    expect(officialCalls).toBe(2)
    expect(result.current.priceEvidence.lastComplete.asOf).toBe('2026-10-07')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600000)
    })
    expect(officialCalls).toBe(2)
  })
  it('official-stage abort settles failed instead of accepting earlier MIS rows', async () => {
    const officialPending = deferred()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        if (url.includes('/api/twse')) return response({ msgArray: [mis()] })
        init.signal.addEventListener('abort', () =>
          officialPending.reject(new DOMException('abort', 'AbortError'))
        )
        return officialPending.promise
      })
    )
    const controller = new AbortController()
    const { result } = renderHook(() => useMarketData(args()))
    let task
    await act(async () => {
      task = result.current.syncPostClosePrices({ silent: true, signal: controller.signal })
      await Promise.resolve()
    })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(result.current.priceRead.status).toBe('loading')
    await act(async () => {
      controller.abort()
      await expect(task).rejects.toMatchObject({ name: 'AbortError' })
    })
    expect(result.current.priceRead).toMatchObject({
      status: 'failed',
      errorCode: 'PRICE_READ_ABORTED',
    })
  })
  it('next Taipei day resets actual attempt count', async () => {
    const { result } = renderHook(() => useMarketData(args()))
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: false, force: true })
    })
    expect(result.current.priceEvidence.retry.attempts).toBe(1)
    vi.setSystemTime(new Date('2026-10-08T22:01:00+08:00'))
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: false, force: true })
    })
    expect(result.current.priceEvidence.retry).toMatchObject({ day: '2026-10-08', attempts: 1 })
  })
  it.each(['22:00:00', '22:09:35'])(
    'reserves one bounded attempt after afternoon/reload for evidence ready at %s, including the configured collector window',
    async (readyTime) => {
      vi.setSystemTime(new Date('2026-10-07T14:00:00+08:00'))
      let officialCalls = 0
      const readyAt = Date.parse(`2026-10-07T${readyTime}+08:00`)
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          if (url.includes('/api/twse')) return response({ msgArray: [mis()] })
          officialCalls++
          const official = officialFixture()
          if (Date.now() < readyAt) official.evidence.rows['2330'].eligibility.status = 'unverified'
          return response(official)
        })
      )
      const policy = { enabled: true, maxAttempts: 3, backoffMs: 60000 }
      const mount = () =>
        renderHook(() => {
          const market = useMarketData(args({ priceRetryPolicy: policy }))
          usePostCloseSilentSync({
            ready: true,
            viewMode: 'portfolio',
            portfolioViewMode: 'portfolio',
            activePortfolioId: 'me',
            syncPostClosePrices: market.syncPostClosePrices,
          })
          return market
        })
      const first = mount()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60000)
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60000)
      })
      expect(officialCalls).toBe(2)
      expect(first.result.current.priceEvidence.retry.attempts).toBe(2)
      first.unmount()
      vi.setSystemTime(new Date('2026-10-07T22:14:00+08:00'))
      const second = mount()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(officialCalls).toBe(2)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60000)
      })
      expect(officialCalls).toBe(3)
      expect(second.result.current.priceEvidence.lastComplete.asOf).toBe('2026-10-07')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600000)
      })
      expect(officialCalls).toBe(3)
    }
  )
  it.each([5000, 50])(
    'clock step-back of %sms re-arms an early backoff wake without losing its attempt',
    async (skewMs) => {
      vi.setSystemTime(new Date('2026-10-07T14:00:00+08:00'))
      const unverified = officialFixture()
      unverified.evidence.rows['2330'].eligibility.status = 'unverified'
      vi.stubGlobal('fetch', quotesFetch(unverified))
      const policy = { enabled: true, maxAttempts: 3, backoffMs: 60000 }
      const mounted = renderHook(() => {
        const market = useMarketData(args({ priceRetryPolicy: policy }))
        usePostCloseSilentSync({
          ready: true,
          viewMode: 'portfolio',
          portfolioViewMode: 'portfolio',
          activePortfolioId: 'me',
          syncPostClosePrices: market.syncPostClosePrices,
        })
        return market
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(fetch.mock.calls.filter(([url]) => url.includes('/api/close-price'))).toHaveLength(1)
      if (skewMs === 50) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(60000)
        })
        expect(mounted.result.current.priceEvidence.retry.attempts).toBe(2)
      }
      vi.setSystemTime(new Date(Date.now() - skewMs))
      const wait = skewMs === 50 ? 9 * 60 * 60000 : 10 * 60000
      for (let elapsed = 0; elapsed < wait; elapsed += 60000) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(60000)
        })
      }
      expect(mounted.result.current.priceEvidence.retry.attempts).toBe(skewMs === 50 ? 3 : 2)
      expect(mounted.result.current.syncPostClosePrices.getPriceRetryDecision().reason).toBe(
        skewMs === 50 ? 'budget-exhausted' : 'backoff'
      )
    }
  )
  it.each(['budget-exhausted', 'complete'])(
    'a stale gate reads the durable %s decision and issues no official retry',
    async (kind) => {
      const policy = { enabled: true, maxAttempts: 2, backoffMs: 0, lateAttemptMinutes: null }
      const official = officialFixture()
      if (kind === 'budget-exhausted')
        official.evidence.rows['2330'].eligibility.status = 'unverified'
      vi.stubGlobal('fetch', quotesFetch(official))
      const stale = renderHook(() => useMarketData(args({ priceRetryPolicy: policy })))
      const current = renderHook(() => useMarketData(args({ priceRetryPolicy: policy })))
      await act(async () => {
        await current.result.current.syncPostClosePrices({ silent: true, evidenceRetry: true })
        if (kind === 'budget-exhausted') {
          await vi.advanceTimersByTimeAsync(30000)
          await current.result.current.syncPostClosePrices({ silent: true, evidenceRetry: true })
        }
      })
      expect(stale.result.current.syncPostClosePrices.getPriceRetryDecision()).toMatchObject({
        allowed: false,
        reason: kind,
      })
      const reads = fetch.mock.calls.filter(([url]) => url.includes('/api/close-price')).length
      await act(async () => {
        await stale.result.current.syncPostClosePrices({ silent: true, evidenceRetry: true })
      })
      expect(fetch.mock.calls.filter(([url]) => url.includes('/api/close-price'))).toHaveLength(
        reads
      )
      expect(stale.result.current.priceRead.status).toBe('idle')
    }
  )
  it('three premarket manual reads do not spend the post-close budget or block the first legacy ritual', async () => {
    const policy = { enabled: true, maxAttempts: 3, backoffMs: 60000 }
    let premarket = true
    const unverified = officialFixture()
    unverified.evidence.rows['2330'].eligibility.status = 'unverified'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) =>
        response(
          url.includes('/api/twse')
            ? { msgArray: [mis('2330', premarket ? '20261006' : '20261007')] }
            : unverified
        )
      )
    )
    const first = renderHook(() => useMarketData(args({ priceRetryPolicy: policy })))
    for (const time of ['07:00:00', '07:30:00', '08:00:00']) {
      vi.setSystemTime(new Date(`2026-10-07T${time}+08:00`))
      await act(async () => {
        await first.result.current.syncPostClosePrices({ silent: false, force: true })
      })
    }
    expect(first.result.current.priceEvidence.retry).toBeUndefined()
    expect(first.result.current.priceRead.status).toBe('success')
    first.unmount()
    premarket = false
    vi.setSystemTime(new Date('2026-10-07T14:00:00+08:00'))
    const afternoon = renderHook(() => {
      const market = useMarketData(args({ priceRetryPolicy: policy }))
      usePostCloseSilentSync({
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        activePortfolioId: 'me',
        syncPostClosePrices: market.syncPostClosePrices,
      })
      return market
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(fetch.mock.calls.filter(([url]) => url.includes('/api/close-price'))).toHaveLength(4)
    expect(afternoon.result.current.priceEvidence.retry).toMatchObject({
      day: '2026-10-07',
      attempts: 1,
    })
    expect(afternoon.result.current.marketPriceSync.marketDate).toBe('20261007') // legacy MIS projection stays raw
  })
  it('before-close/weekend reads preserve an existing session budget without spending or resetting it', async () => {
    const policy = { enabled: true, maxAttempts: 3 }
    const mounted = renderHook(() => useMarketData(args({ priceRetryPolicy: policy })))
    await act(async () => {
      await mounted.result.current.syncPostClosePrices({ silent: false, force: true })
    })
    const budget = mounted.result.current.priceEvidence.retry
    for (const time of ['2026-10-08T07:00:00+08:00', '2026-10-10T14:00:00+08:00']) {
      vi.setSystemTime(new Date(time))
      await act(async () => {
        await mounted.result.current.syncPostClosePrices({ silent: false, force: true })
      })
      expect(mounted.result.current.priceEvidence.retry).toEqual(budget)
    }
  })
  it.each([
    ['2026-10-07T23:59:59+08:00', '2026-10-08T00:00:01+08:00', '2026-10-07', '2026-10-08'],
    ['2026-10-07T13:34:59+08:00', '2026-10-07T13:35:01+08:00', null, '2026-10-07'],
  ])(
    'a read starting %s and settling %s leaves the next eligible session its full budget',
    async (started, settled, chargedDay, eligibleDay) => {
      const policy = { enabled: true, maxAttempts: 3, backoffMs: 0, lateAttemptMinutes: null }
      const unverified = officialFixture()
      unverified.evidence.rows['2330'].eligibility.status = 'unverified'
      vi.stubGlobal('fetch', quotesFetch(unverified))
      const gate = deferred()
      fetch.mockImplementationOnce(() => gate.promise)
      vi.setSystemTime(new Date(started))
      const mounted = renderHook(() => useMarketData(args({ priceRetryPolicy: policy })))
      let task
      act(() => {
        task = mounted.result.current.syncPostClosePrices({ silent: false, force: true })
      })
      expect(mounted.result.current.priceRead.status).toBe('loading')
      vi.setSystemTime(new Date(settled))
      await act(async () => {
        gate.resolve(response({ msgArray: [mis()] }))
        await task
      })
      if (chargedDay) {
        expect(mounted.result.current.priceEvidence.retry).toMatchObject({
          day: chargedDay,
          attempts: 1,
        })
      } else expect(mounted.result.current.priceEvidence.retry).toBeUndefined()
      mounted.unmount()
      vi.setSystemTime(new Date(`${eligibleDay}T14:00:00+08:00`))
      const reloaded = renderHook(() => useMarketData(args({ priceRetryPolicy: policy })))
      for (let attempt = 1; attempt <= 3; attempt++) {
        if (attempt > 1)
          await act(async () => {
            await vi.advanceTimersByTimeAsync(attempt === 2 ? 30000 : 60000)
          })
        expect(reloaded.result.current.syncPostClosePrices.getPriceRetryDecision().allowed).toBe(
          true
        )
        await act(async () => {
          await reloaded.result.current.syncPostClosePrices({ silent: true, evidenceRetry: true })
        })
        expect(reloaded.result.current.priceEvidence.retry).toMatchObject({
          day: eligibleDay,
          attempts: attempt,
        })
      }
      expect(fetch.mock.calls.filter(([url]) => url.includes('/api/close-price'))).toHaveLength(4)
      expect(reloaded.result.current.syncPostClosePrices.getPriceRetryDecision()).toMatchObject({
        allowed: false,
        reason: 'budget-exhausted',
      })
    }
  )
  it('backoff does not spin decision wakes before its due time while keeping actual reads bounded', async () => {
    let attempts = 0,
      last = 0,
      decisions = 0
    const sync = vi.fn(async () => {
      attempts++
      last = Date.now()
    })
    sync.getPriceRetryDecision = () => {
      decisions++
      if (attempts >= 2) return { allowed: false, reason: 'budget-exhausted' }
      const delayMs = attempts ? Math.max(0, 60000 - (Date.now() - last)) : 0
      return { allowed: delayMs === 0, reason: delayMs ? 'backoff' : 'retry-ready', delayMs }
    }
    renderHook(() =>
      usePostCloseSilentSync({
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        activePortfolioId: 'me',
        syncPostClosePrices: sync,
      })
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(sync).toHaveBeenCalledTimes(1)
    const initialDecisions = decisions
    for (let tick = 0; tick < 20; tick++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
    }
    expect(decisions - initialDecisions).toBeLessThanOrEqual(1)
    expect(sync).toHaveBeenCalledTimes(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000)
    })
    expect(sync).toHaveBeenCalledTimes(2)
  })
  it.each([50, 5000])(
    'an early wake after a %sms wall-clock step re-arms without busy-loop decisions',
    async (skewMs) => {
      let attempts = 0,
        last = 0,
        decisions = 0
      const sync = vi.fn(async () => {
        attempts++
        last = Date.now()
      })
      sync.getPriceRetryDecision = () => {
        decisions++
        if (attempts >= 2) return { allowed: false, reason: 'budget-exhausted' }
        const delayMs = attempts ? Math.max(0, 60000 - (Date.now() - last)) : 0
        return { allowed: delayMs === 0, reason: delayMs ? 'backoff' : 'retry-ready', delayMs }
      }
      renderHook(() =>
        usePostCloseSilentSync({
          ready: true,
          viewMode: 'portfolio',
          portfolioViewMode: 'portfolio',
          activePortfolioId: 'me',
          syncPostClosePrices: sync,
        })
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      vi.setSystemTime(new Date(Date.now() - skewMs))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60000)
      })
      expect(sync).toHaveBeenCalledTimes(1)
      const afterEarlyWake = decisions
      for (let tick = 0; tick < 20; tick++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1)
        })
      }
      expect(decisions - afterEarlyWake).toBeLessThanOrEqual(1)
      expect(sync).toHaveBeenCalledTimes(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(skewMs)
      })
      expect(sync).toHaveBeenCalledTimes(2)
    }
  )
  it('stable silent callback re-arms retry chain without depending on unrelated legacy rerenders', async () => {
    let attempts = 0
    let last = 0
    const sync = vi.fn(async () => {
      attempts++
      last = Date.now()
    })
    sync.getPriceRetryDecision = () => {
      if (attempts >= 3) return { allowed: false, reason: 'budget-exhausted' }
      const delayMs = Math.max(0, 60000 - (Date.now() - last))
      return { allowed: delayMs === 0, reason: delayMs ? 'backoff' : 'retry-ready', delayMs }
    }
    renderHook(() =>
      usePostCloseSilentSync({
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        activePortfolioId: 'me',
        syncPostClosePrices: sync,
      })
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000)
    })
    expect(sync).toHaveBeenCalledTimes(3)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600000)
    })
    expect(sync).toHaveBeenCalledTimes(3)
  })
  it('hidden page waits for visibility recovery before its due retry', async () => {
    let attempts = 0
    let last = 0
    const sync = vi.fn(async () => {
      attempts++
      last = Date.now()
    })
    sync.getPriceRetryDecision = () => {
      if (attempts >= 2) return { allowed: false, reason: 'complete' }
      const delayMs = Math.max(0, 60000 - (Date.now() - last))
      return { allowed: delayMs === 0, reason: delayMs ? 'backoff' : 'retry-ready', delayMs }
    }
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    renderHook(() =>
      usePostCloseSilentSync({
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        activePortfolioId: 'me',
        syncPostClosePrices: sync,
      })
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000)
    })
    expect(sync).toHaveBeenCalledTimes(1)
    visibility.mockReturnValue('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
    expect(sync).toHaveBeenCalledTimes(2)
  })
  it('enabled budget blocks reload after total failure even when the legacy gate would be ready', async () => {
    let officialCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (!url.includes('/api/twse')) officialCalls++
        return response({ msgArray: [] })
      })
    )
    const policy = { enabled: true, maxAttempts: 1, backoffMs: 60000 }
    const mount = () =>
      renderHook(() => {
        const market = useMarketData(args({ priceRetryPolicy: policy }))
        usePostCloseSilentSync({
          ready: true,
          viewMode: 'portfolio',
          portfolioViewMode: 'portfolio',
          activePortfolioId: 'me',
          syncPostClosePrices: market.syncPostClosePrices,
        })
        return market
      })
    const first = mount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(first.result.current.marketPriceSync.marketDate).toBe(null)
    expect(first.result.current.priceEvidence.retry.attempts).toBe(1)
    first.unmount()
    const second = mount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120000)
    })
    expect(officialCalls).toBe(1)
    expect(second.result.current.priceEvidence.retry.attempts).toBe(1)
  })
  it('retry target revalidates a newly added code despite a same-day LKG', async () => {
    vi.stubGlobal('fetch', quotesFetch(officialFixture({ 2330: 111, 2317: 112 })))
    const policy = { enabled: true }
    const initial = args({ priceRetryPolicy: policy })
    const { result, rerender } = renderHook((props) => useMarketData(props), {
      initialProps: initial,
    })
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })
    expect(result.current.priceEvidence.lastComplete.requestedCodes).toEqual(['2330'])
    rerender({ ...initial, holdings: [{ code: '2330' }, { code: '2317' }] })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000)
    })
    expect(result.current.syncPostClosePrices.getPriceRetryDecision().allowed).toBe(true)
    const before = fetch.mock.calls.length
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true, evidenceRetry: true })
    })
    expect(fetch.mock.calls.length).toBe(before + 2)
    expect(result.current.priceEvidence.lastComplete.requestedCodes).toEqual(['2317', '2330'])
  })
  it('a missing-cache cold start remains eligible before-close and on weekends without doing a read in the decision', () => {
    const policy = { enabled: true }
    vi.setSystemTime(new Date('2026-10-07T12:00:00+08:00'))
    const { result } = renderHook(() => useMarketData(args({ priceRetryPolicy: policy })))
    expect(result.current.syncPostClosePrices.getPriceRetryDecision()).toMatchObject({
      allowed: true,
      reason: 'retry-ready',
    })
    vi.setSystemTime(new Date('2026-10-10T22:00:00+08:00'))
    expect(result.current.syncPostClosePrices.getPriceRetryDecision()).toMatchObject({
      allowed: true,
      reason: 'retry-ready',
    })
    expect(fetch).not.toHaveBeenCalled()
  })
  it('default silent path stays once-only; enabled exhausted budget survives reload', async () => {
    const unverified = officialFixture()
    unverified.evidence.rows['2330'].eligibility.status = 'unverified'
    vi.stubGlobal('fetch', quotesFetch(unverified))
    const mount = (policy) =>
      renderHook(() => {
        const market = useMarketData(args(policy ? { priceRetryPolicy: policy } : {}))
        usePostCloseSilentSync({
          ready: true,
          viewMode: 'portfolio',
          portfolioViewMode: 'portfolio',
          activePortfolioId: 'me',
          syncPostClosePrices: market.syncPostClosePrices,
        })
        return market
      })
    const first = mount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600000)
    })
    expect(fetch).toHaveBeenCalledTimes(2)
    first.unmount()
    const policy = { enabled: true, maxAttempts: 3, backoffMs: 60000 }
    const second = mount(policy)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180000)
    })
    expect(second.result.current.priceEvidence.retry.attempts).toBe(3)
    second.unmount()
    const third = mount(policy)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600000)
    })
    expect(third.result.current.priceEvidence.retry.attempts).toBe(3)
  })
})
