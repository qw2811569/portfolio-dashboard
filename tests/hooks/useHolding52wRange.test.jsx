// @vitest-environment jsdom
// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { useHolding52wRange } from '../../src/hooks/useHolding52wRange.js'

function mockFetchOk(rows) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
    Promise.resolve(
      /** @type {Response} */ ({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ data: rows }),
      })
    )
  )
}

describe('useHolding52wRange', () => {
  beforeEach(() => {
    // Each test starts with a clean module cache so the in-memory rangeCache
    // does not bleed state between assertions.
    vi.resetModules()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns idle when code is empty', async () => {
    const { useHolding52wRange: hookFn } = await import('../../src/hooks/useHolding52wRange.js')
    const { result } = renderHook(() => hookFn(''))
    expect(result.current.status).toBe('idle')
    expect(result.current.range).toBeNull()
  })

  it('fetches price history with normalized high/low, returns ready (Codex R1 field-name fix)', async () => {
    const { useHolding52wRange: hookFn } = await import('../../src/hooks/useHolding52wRange.js')
    mockFetchOk([
      { date: '2025-08-01', close: 1000, low: 990, high: 1010 },
      { date: '2026-01-15', close: 1200, low: 1180, high: 1210 },
      { date: '2026-05-01', close: 1500, low: 1495, high: 1520 },
    ])
    const { result } = renderHook(() => hookFn('2308'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.range?.low).toBe(990)
    expect(result.current.range?.high).toBe(1520)
    expect(result.current.range?.sampleCount).toBe(3)
    expect(result.current.range?.fromDate).toBe('2025-08-01')
    expect(result.current.range?.toDate).toBe('2026-05-01')
  })

  it('falls back to legacy max/min field names when adapter omits high/low', async () => {
    const { useHolding52wRange: hookFn } = await import('../../src/hooks/useHolding52wRange.js')
    mockFetchOk([{ date: '2026-05-01', close: 1500, min: 1495, max: 1520 }])
    const { result } = renderHook(() => hookFn('2330'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.range?.low).toBe(1495)
    expect(result.current.range?.high).toBe(1520)
  })

  it('ignores null, boolean, and whitespace price rows instead of fabricating 0/1 samples', async () => {
    const { useHolding52wRange: hookFn } = await import('../../src/hooks/useHolding52wRange.js')
    mockFetchOk([
      { date: '2026-01-01', close: null, low: null, high: null },
      { date: '2026-01-02', close: false, low: false, high: true },
      { date: '2026-01-03', close: '   ', low: ' ', high: '   ' },
      { date: '2026-01-04', close: '110', low: '100', high: '120' },
    ])
    const { result } = renderHook(() => hookFn('2317'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.range?.sampleCount).toBe(1)
    expect(result.current.range?.low).toBe(100)
    expect(result.current.range?.high).toBe(120)
  })

  it('returns null range when API returns empty rows', async () => {
    const { useHolding52wRange: hookFn } = await import('../../src/hooks/useHolding52wRange.js')
    mockFetchOk([])
    const { result } = renderHook(() => hookFn('9999'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.range).toBeNull()
  })

  it('returns error when API call fails', async () => {
    const { useHolding52wRange: hookFn } = await import('../../src/hooks/useHolding52wRange.js')
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(/** @type {Response} */ ({ ok: false, status: 500 }))
    )
    const { result } = renderHook(() => hookFn('2308'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error).toBeInstanceOf(Error)
  })

  it('caches result so second hook call for same code skips fetch', async () => {
    const { useHolding52wRange: hookFn } = await import('../../src/hooks/useHolding52wRange.js')
    const fetchSpy = mockFetchOk([{ date: '2026-05-01', close: 1500, low: 1495, high: 1520 }])
    const first = renderHook(() => hookFn('1101'))
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    const second = renderHook(() => hookFn('1101'))
    expect(second.result.current.status).toBe('ready')
    expect(second.result.current.range?.low).toBe(1495)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('handles 304 Not Modified without throwing (Codex R2 fix)', async () => {
    const { useHolding52wRange: hookFn } = await import('../../src/hooks/useHolding52wRange.js')
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(
        /** @type {Response} */ ({
          ok: false,
          status: 304,
          json: () => Promise.reject(new Error('304 has no body')),
        })
      )
    )
    const { result } = renderHook(() => hookFn('2308'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.range).toBeNull()
    expect(result.current.error).toBeNull()
  })

  it('clears in-flight map after timeout so future mounts can re-fetch (Codex R2 fix)', async () => {
    vi.useFakeTimers()
    const { useHolding52wRange: hookFn } = await import('../../src/hooks/useHolding52wRange.js')
    let abortedFirst = false
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, options) => {
      const signal = /** @type {AbortSignal | undefined} */ (
        /** @type {{ signal?: AbortSignal }} */ (options || {}).signal
      )
      return new Promise((_resolve, reject) => {
        if (signal) {
          signal.addEventListener('abort', () => {
            abortedFirst = true
            reject(new DOMException('aborted', 'AbortError'))
          })
        }
      })
    })
    const first = renderHook(() => hookFn('1101'))
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    // advance past REQUEST_TIMEOUT_MS = 15s → abort fires
    await vi.advanceTimersByTimeAsync(16_000)
    expect(abortedFirst).toBe(true)
    // First hook ends up in error state (AbortError) because nothing
    // settles it; that's fine — the key invariant is the map is now empty.
    first.unmount()
    // New mount for same code must fire a NEW fetch (entry was cleaned up)
    const second = renderHook(() => hookFn('1101'))
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    second.unmount()
    vi.useRealTimers()
  })

  it('dedupes concurrent fetches for the same code (Qwen R1 fix)', async () => {
    const { useHolding52wRange: hookFn } = await import('../../src/hooks/useHolding52wRange.js')
    let resolveFetch
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = () =>
            resolve(
              /** @type {Response} */ ({
                ok: true,
                status: 200,
                json: () => Promise.resolve({ data: [{ date: '2026-05-01', close: 100 }] }),
              })
            )
        })
    )
    // Two hook instances mount concurrently for the same code.
    const a = renderHook(() => hookFn('1234'))
    const b = renderHook(() => hookFn('1234'))
    // Only ONE fetch should fire even though two hooks asked.
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    resolveFetch()
    await waitFor(() => expect(a.result.current.status).toBe('ready'))
    await waitFor(() => expect(b.result.current.status).toBe('ready'))
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('sends dataset=price + explicit start_date/end_date + cache_ok=1 to hit Wave 6.1 day-cache (Codex R1 fix)', async () => {
    const { useHolding52wRange: hookFn } = await import('../../src/hooks/useHolding52wRange.js')
    const fetchSpy = mockFetchOk([{ date: '2026-05-01', close: 100 }])
    renderHook(() => hookFn('2454'))
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
    const calledUrl = String(fetchSpy.mock.calls[0]?.[0] || '')
    expect(calledUrl).toContain('dataset=price')
    expect(calledUrl).toContain('code=2454')
    expect(calledUrl).toMatch(/start_date=\d{4}-\d{2}-\d{2}/)
    expect(calledUrl).toMatch(/end_date=\d{4}-\d{2}-\d{2}/)
    expect(calledUrl).toContain('cache_ok=1')
    // start_date should be ~365 calendar days before end_date
    const startMatch = calledUrl.match(/start_date=(\d{4}-\d{2}-\d{2})/)
    const endMatch = calledUrl.match(/end_date=(\d{4}-\d{2}-\d{2})/)
    expect(startMatch && endMatch).toBeTruthy()
    if (startMatch && endMatch) {
      const start = new Date(`${startMatch[1]}T00:00:00Z`).getTime()
      const end = new Date(`${endMatch[1]}T00:00:00Z`).getTime()
      const gapDays = Math.round((end - start) / (24 * 60 * 60 * 1000))
      expect(gapDays).toBe(365)
    }
  })
})
