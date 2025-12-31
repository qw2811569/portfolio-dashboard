// @vitest-environment jsdom
// @ts-check

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetHoldingValuationCacheForTests,
  readValuationCache,
  useHoldingValuation,
} from '../../src/hooks/useHoldingValuation.js'

const VALUATION_CACHE_TTL_MS = 5 * 60 * 1000
const originalFetch = globalThis.fetch

function okResponse(payload) {
  return {
    status: 200,
    ok: true,
    json: vi.fn(async () => payload),
  }
}

function createDeferred() {
  /** @type {(value: unknown) => void} */
  let resolve = () => {}
  /** @type {(reason?: unknown) => void} */
  let reject = () => {}
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

async function settleValuationHook() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('useHoldingValuation', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    __resetHoldingValuationCacheForTests()
    globalThis.fetch = vi.fn()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    __resetHoldingValuationCacheForTests()
    globalThis.fetch = originalFetch
  })

  it('(a) fetches on initial mount and resolves valuation data', async () => {
    const payload = { code: '2330', currentPrice: 950, marker: 'initial-2330' }
    globalThis.fetch = vi.fn(async () => okResponse(payload))

    const { result } = renderHook(() => useHoldingValuation('2330'))

    expect(result.current).toEqual({ status: 'loading', data: null, error: null })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.data).toEqual(payload)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(String(globalThis.fetch.mock.calls[0][0])).toBe('/api/valuation?code=2330')
  })

  it('(b) reuses a same-code cache hit within TTL without a second fetch', async () => {
    const payload = { code: '2330', currentPrice: 951, marker: 'cached-2330' }
    globalThis.fetch = vi.fn(async () => okResponse(payload))

    const first = renderHook(() => useHoldingValuation('2330'))
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    first.unmount()

    const second = renderHook(() => useHoldingValuation('2330'))

    expect(second.result.current).toEqual({ status: 'ready', data: payload, error: null })
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('(c) treats an expired cache entry as a miss and refetches a fresh payload', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const firstPayload = { code: '2330', marker: 'first' }
    const secondPayload = { code: '2330', marker: 'fresh-after-expiry' }
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(okResponse(firstPayload))
      .mockResolvedValueOnce(okResponse(secondPayload))

    const first = renderHook(() => useHoldingValuation('2330'))
    await settleValuationHook()
    expect(first.result.current.data).toEqual(firstPayload)
    first.unmount()

    vi.setSystemTime(1_000 + VALUATION_CACHE_TTL_MS + 1)
    const second = renderHook(() => useHoldingValuation('2330'))
    expect(second.result.current.status).toBe('loading')
    await settleValuationHook()

    expect(second.result.current).toEqual({ status: 'ready', data: secondPayload, error: null })
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
  })

  it('(d) keeps a late stock A response from poisoning stock B and refetches A on reopen', async () => {
    const requests = []
    globalThis.fetch = vi.fn((url) => {
      const deferred = createDeferred()
      requests.push({
        code: new URL(String(url), 'http://localhost').searchParams.get('code'),
        deferred,
      })
      return deferred.promise
    })

    const { result, rerender } = renderHook(({ code }) => useHoldingValuation(code), {
      initialProps: { code: '2330' },
    })
    await waitFor(() => expect(requests).toHaveLength(1))

    rerender({ code: '2454' })
    await waitFor(() => expect(requests).toHaveLength(2))

    requests[1].deferred.resolve(okResponse({ code: '2454', marker: 'B-wins' }))
    await settleValuationHook()
    expect(result.current.data).toEqual({ code: '2454', marker: 'B-wins' })

    requests[0].deferred.resolve(okResponse({ code: '2330', marker: 'late-A' }))
    await settleValuationHook()
    expect(result.current.data).toEqual({ code: '2454', marker: 'B-wins' })
    expect(readValuationCache('2330')).toBeNull()

    rerender({ code: '2330' })
    await waitFor(() => expect(requests).toHaveLength(3))
    expect(requests[2].code).toBe('2330')

    requests[2].deferred.resolve(okResponse({ code: '2330', marker: 'fresh-A-reopen' }))
    await settleValuationHook()
    expect(result.current.data).toEqual({ code: '2330', marker: 'fresh-A-reopen' })
  })

  it('(e) aborts cleanup without writing cache when unmounted mid-fetch', async () => {
    const deferred = createDeferred()
    globalThis.fetch = vi.fn(() => deferred.promise)

    const { unmount } = renderHook(() => useHoldingValuation('2330'))
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1))
    const signal = globalThis.fetch.mock.calls[0][1]?.signal

    unmount()
    expect(signal?.aborted).toBe(true)

    deferred.resolve(okResponse({ code: '2330', marker: 'late-after-unmount' }))
    await settleValuationHook()
    expect(readValuationCache('2330')).toBeNull()
  })

  it('(f) ignores null and empty stock codes', () => {
    const { result, rerender } = renderHook(({ code }) => useHoldingValuation(code), {
      initialProps: { code: null },
    })

    expect(result.current).toEqual({ status: 'idle', data: null, error: null })
    rerender({ code: '' })
    expect(result.current).toEqual({ status: 'idle', data: null, error: null })
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('Probe A · honors TTL minus 1ms as hit, exactly TTL as miss, and beyond TTL as miss', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const payload1 = { code: '2330', marker: 'ttl-first' }
    const payload2 = { code: '2330', marker: 'ttl-boundary-refetch' }
    const payload3 = { code: '2330', marker: 'ttl-beyond-refetch' }
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(okResponse(payload1))
      .mockResolvedValueOnce(okResponse(payload2))
      .mockResolvedValueOnce(okResponse(payload3))

    const first = renderHook(() => useHoldingValuation('2330'))
    await settleValuationHook()
    expect(first.result.current.data).toEqual(payload1)
    first.unmount()

    vi.setSystemTime(10_000 + VALUATION_CACHE_TTL_MS - 1)
    const ttlMinusOne = renderHook(() => useHoldingValuation('2330'))
    expect(ttlMinusOne.result.current).toEqual({ status: 'ready', data: payload1, error: null })
    ttlMinusOne.unmount()
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)

    vi.setSystemTime(10_000 + VALUATION_CACHE_TTL_MS)
    const ttlBoundary = renderHook(() => useHoldingValuation('2330'))
    expect(ttlBoundary.result.current.status).toBe('loading')
    await settleValuationHook()
    expect(ttlBoundary.result.current.data).toEqual(payload2)
    ttlBoundary.unmount()
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)

    vi.setSystemTime(10_000 + VALUATION_CACHE_TTL_MS * 2 + 1)
    const beyondTtl = renderHook(() => useHoldingValuation('2330'))
    expect(beyondTtl.result.current.status).toBe('loading')
    await settleValuationHook()
    expect(beyondTtl.result.current.data).toEqual(payload3)
    expect(globalThis.fetch).toHaveBeenCalledTimes(3)
  })

  it('Probe B · deferred A to B flow proves cache write stays behind the active guard', async () => {
    const requests = []
    globalThis.fetch = vi.fn((url) => {
      const deferred = createDeferred()
      requests.push({
        code: new URL(String(url), 'http://localhost').searchParams.get('code'),
        deferred,
      })
      return deferred.promise
    })

    const { result, rerender } = renderHook(({ code }) => useHoldingValuation(code), {
      initialProps: { code: '2330' },
    })
    await waitFor(() => expect(requests).toHaveLength(1))
    rerender({ code: '2454' })
    await waitFor(() => expect(requests).toHaveLength(2))

    requests[1].deferred.resolve(okResponse({ code: '2454', marker: 'B' }))
    await settleValuationHook()
    requests[0].deferred.resolve(okResponse({ code: '2330', marker: 'late-A-would-poison-cache' }))
    await settleValuationHook()

    expect(result.current.data).toEqual({ code: '2454', marker: 'B' })
    expect(readValuationCache('2330')).toBeNull()

    rerender({ code: '2330' })
    await waitFor(() => expect(requests).toHaveLength(3))
    expect(requests[2].code).toBe('2330')
  })
})
