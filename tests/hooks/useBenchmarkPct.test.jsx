// @vitest-environment jsdom
// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'

/**
 * P5 #4 — generic benchmark pct hook. Asserts:
 *  - empty/null code → returns idle EMPTY_STATE
 *  - non-empty code → fetches /api/finmind with start_date+end_date+cache_ok=1
 *  - returns latestDate/previousDate from sorted rows
 *  - code-keyed cache (different codes don't collide)
 */

function capture(url, payload) {
  return Promise.resolve(
    /** @type {Response} */ ({
      ok: true,
      status: 200,
      json: () => Promise.resolve(payload),
      __url: String(url || ''),
    })
  )
}

describe('useBenchmarkPct', () => {
  beforeEach(() => {
    vi.resetModules()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns idle EMPTY_STATE for null code (no fetch)', async () => {
    const { useBenchmarkPct } = await import('../../src/hooks/useBenchmarkPct.js')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('should not fetch for null code')
    })
    const { result } = renderHook(() => useBenchmarkPct(null))
    expect(result.current.status).toBe('idle')
    expect(result.current.code).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('returns idle EMPTY_STATE for empty string code', async () => {
    const { useBenchmarkPct } = await import('../../src/hooks/useBenchmarkPct.js')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('should not fetch')
    })
    const { result } = renderHook(() => useBenchmarkPct(''))
    expect(result.current.status).toBe('idle')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('fetches with start_date + end_date + cache_ok=1 for a real code (0052)', async () => {
    const { useBenchmarkPct } = await import('../../src/hooks/useBenchmarkPct.js')
    const seen = []
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      seen.push(String(url || ''))
      return capture(url, {
        data: [
          { date: '2026-05-25', close: 142.5 },
          { date: '2026-05-24', close: 141.4 },
        ],
      })
    })
    const { result } = renderHook(() => useBenchmarkPct('0052'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.pct).toBeCloseTo(((142.5 - 141.4) / 141.4) * 100, 5)
    expect(result.current.latestDate).toBe('2026-05-25')
    expect(result.current.previousDate).toBe('2026-05-24')
    expect(result.current.code).toBe('0052')
    expect(seen[0]).toMatch(/code=0052/)
    expect(seen[0]).toMatch(/start_date=/)
    expect(seen[0]).toMatch(/end_date=/)
    expect(seen[0]).toMatch(/cache_ok=1/)
  })

  it('returns error state when fewer than 2 trading days returned', async () => {
    const { useBenchmarkPct } = await import('../../src/hooks/useBenchmarkPct.js')
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) =>
      capture(url, { data: [{ date: '2026-05-25', close: 142.5 }] })
    )
    const { result } = renderHook(() => useBenchmarkPct('0052'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error).toBeInstanceOf(Error)
    expect(result.current.pct).toBeNull()
  })

  it('returns error state when HTTP response is not ok', async () => {
    const { useBenchmarkPct } = await import('../../src/hooks/useBenchmarkPct.js')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      /** @type {Response} */ ({
        ok: false,
        status: 500,
        json: () => Promise.resolve({}),
      })
    )
    const { result } = renderHook(() => useBenchmarkPct('0052'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.pct).toBeNull()
  })

  // R2 (Codex UX P1 #2): fetch must be bounded by AbortSignal.timeout
  // so a hung response cannot leave consumers stuck forever.
  it('R2: fetch is called with an AbortSignal (bounded timeout)', async () => {
    const { useBenchmarkPct } = await import('../../src/hooks/useBenchmarkPct.js')
    let capturedInit = null
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      capturedInit = init
      return capture(url, {
        data: [
          { date: '2026-05-25', close: 100 },
          { date: '2026-05-24', close: 99 },
        ],
      })
    })
    const { result } = renderHook(() => useBenchmarkPct('0052'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    // signal exists (AbortSignal.timeout available in modern runtimes).
    expect(capturedInit?.signal).toBeTruthy()
  })

  // R3 (Codex R2 sweep P2): `api/finmind.js` converts quota / timeout
  // / upstream-fail into HTTP 200 degraded payload `{data: []}`. The
  // hook hits the "fewer than 2 trading days" logical-error path. R2
  // failed to cache those, so remount within 60s re-burned. R3 routes
  // every error state through `rememberCache`.
  it('R3: logical error (HTTP 200 with empty data) is cached so remount does not re-fetch', async () => {
    const { useBenchmarkPct } = await import('../../src/hooks/useBenchmarkPct.js')
    let fetchCount = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      fetchCount += 1
      // Simulate api/finmind degraded-quota response: ok=true, empty rows.
      return capture(url, { data: [] })
    })
    // First render: fetch fires, returns error state.
    const first = renderHook(() => useBenchmarkPct('0050'))
    await waitFor(() => expect(first.result.current.status).toBe('error'))
    expect(fetchCount).toBe(1)
    // Unmount and remount IMMEDIATELY (within 60s error TTL).
    first.unmount()
    const second = renderHook(() => useBenchmarkPct('0050'))
    // Should return the cached error WITHOUT a new fetch.
    expect(second.result.current.status).toBe('error')
    expect(fetchCount).toBe(1)
  })

  // R2 (Codex engineer P2): code switch must NOT surface prior code's
  // ready state during the new code's fetch.
  it('R2: switching from one non-empty code to another returns loading state (not stale)', async () => {
    const { useBenchmarkPct } = await import('../../src/hooks/useBenchmarkPct.js')
    let firstFetchResolved = false
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      const u = String(url)
      const code = /code=(\d+)/.exec(u)?.[1] || ''
      if (code === '0052') firstFetchResolved = true
      return capture(url, {
        data: [
          { date: '2026-05-25', close: code === '0052' ? 142.5 : 100.5 },
          { date: '2026-05-24', close: code === '0052' ? 141.4 : 100.0 },
        ],
      })
    })
    const { result, rerender } = renderHook(({ code }) => useBenchmarkPct(code), {
      initialProps: { code: '0052' },
    })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(firstFetchResolved).toBe(true)
    rerender({ code: '0050' })
    // Immediately after rerender, before new fetch resolves, must NOT
    // report `code: '0052'` ready state.
    expect(result.current.code).toBe('0050')
    expect(['loading', 'idle']).toContain(result.current.status)
    expect(result.current.pct).toBeNull()
  })
  // #1429: consecutive-error exponential backoff (60s,120s,240s,480s, cap 15min).
  describe('#1429 error backoff', () => {
    const GOOD = {
      data: [
        { date: '2026-05-25', close: 101 },
        { date: '2026-05-24', close: 100 },
      ],
    }
    const codeOf = (url) => /code=(\d+)/.exec(String(url))?.[1] || ''

    /** @param {(code: string, n: number) => Promise<Response>} impl */
    function installFetch(impl) {
      /** @type {Record<string, number[]>} */
      const calls = {}
      vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
        const code = codeOf(url)
        const times = (calls[code] ||= [])
        times.push(Date.now())
        return impl(code, times.length)
      })
      return calls
    }
    const okResp = (payload) => capture('', payload)
    const emptyResp = () => okResp({ data: [] })
    const http500 = () =>
      Promise.resolve(/** @type {Response} */ ({ ok: false, status: 500, json: async () => ({}) }))
    const rejected = () => Promise.reject(new Error('network error'))
    const badPrev = () =>
      okResp({
        data: [
          { date: '2026-05-25', close: 101 },
          { date: '2026-05-24', close: 0 },
        ],
      })

    async function mount(codes) {
      const { useBenchmarkPct } = await import('../../src/hooks/useBenchmarkPct.js')
      return renderHook(() => codes.map((c) => useBenchmarkPct(c)))
    }
    // one App-level 60s re-render tick
    async function tick(hook, ms = 60_000) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })
      hook.rerender()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
    }
    async function runMinutes(hook, minutes) {
      for (let i = 0; i < minutes; i += 1) await tick(hook)
    }
    const offsets = (times) => times.map((t) => (t - times[0]) / 1000)

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      vi.setSystemTime(new Date('2026-05-25T02:00:00Z'))
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    // t=0,60,180,420,900,1800,2700,3600 -> 8 fetches (pre-fix: 61)
    const EXPECTED_OFFSETS = [0, 60, 180, 420, 900, 1800, 2700, 3600]

    it.each([
      ['200 + empty data', emptyResp],
      ['HTTP 500', http500],
      ['fetch rejects immediately (not a real 10s timeout)', rejected],
      ['previous close <= 0', badPrev],
    ])('persistent %s: exact backoff schedule over 60 min', async (_name, resp) => {
      const calls = installFetch(() => resp())
      const hook = await mount(['0050'])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      await runMinutes(hook, 60)
      expect(calls['0050']).toHaveLength(8)
      expect(offsets(calls['0050'])).toEqual(EXPECTED_OFFSETS)
    })

    it('transient: no refetch within 60s of first error, refetch after', async () => {
      const calls = installFetch((_c, n) => (n === 1 ? emptyResp() : okResp(GOOD)))
      const hook = await mount(['0050'])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(calls['0050']).toHaveLength(1)
      await tick(hook, 59_000)
      expect(calls['0050']).toHaveLength(1)
      await tick(hook, 1_000)
      expect(calls['0050']).toHaveLength(2)
      expect(hook.result.current[0].status).toBe('ready')
    })

    it('recovery: success resets the streak so the next error retries at 60s', async () => {
      const { useBenchmarkPct } = await import('../../src/hooks/useBenchmarkPct.js')
      // fetch 1-3 error, 4 ok, 5+ error
      const calls = installFetch((_c, n) => (n === 4 ? okResp(GOOD) : emptyResp()))
      const hook = await mount(['0050'])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      // fetches at 0, 60, 180, 420(=#4 ok)
      await runMinutes(hook, 7)
      expect(offsets(calls['0050'])).toEqual([0, 60, 180, 420])
      expect(hook.result.current[0].status).toBe('ready')
      // ready TTL 15 min -> next fetch at 420+900=1320 (#5 errors)
      await runMinutes(hook, 15)
      expect(offsets(calls['0050'])).toEqual([0, 60, 180, 420, 1320])
      // streak was reset: next retry 60s after the error, not 120s
      await tick(hook)
      expect(offsets(calls['0050'])).toEqual([0, 60, 180, 420, 1320, 1380])
    })

    it('ready: no refetch within 15 min, refetch after', async () => {
      const calls = installFetch(() => okResp(GOOD))
      const hook = await mount(['0050'])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      await runMinutes(hook, 14)
      expect(calls['0050']).toHaveLength(1)
      await runMinutes(hook, 1)
      expect(calls['0050']).toHaveLength(2)
    })

    it('two codes are independent (0050 always errors, 0052 healthy)', async () => {
      const calls = installFetch((code) => (code === '0050' ? emptyResp() : okResp(GOOD)))
      const hook = await mount(['0050', '0052'])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      await runMinutes(hook, 60)
      expect(offsets(calls['0050'])).toEqual(EXPECTED_OFFSETS)
      // ready every 15 min: 0,900,1800,2700,3600
      expect(offsets(calls['0052'])).toEqual([0, 900, 1800, 2700, 3600])
    })

    it('two codes are independent (0052 always errors, 0050 healthy)', async () => {
      const calls = installFetch((code) => (code === '0052' ? emptyResp() : okResp(GOOD)))
      const hook = await mount(['0050', '0052'])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      await runMinutes(hook, 60)
      expect(offsets(calls['0052'])).toEqual(EXPECTED_OFFSETS)
      expect(offsets(calls['0050'])).toEqual([0, 900, 1800, 2700, 3600])
    })

    it('remount does not bypass the backoff window', async () => {
      const calls = installFetch(() => emptyResp())
      const first = await mount(['0050'])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      await tick(first) // t=60 -> 2nd error, next retry at 180
      expect(calls['0050']).toHaveLength(2)
      first.unmount()
      const second = await mount(['0050'])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(calls['0050']).toHaveLength(2)
      await tick(second, 60_000) // t=120, still inside 120s window
      expect(calls['0050']).toHaveLength(2)
    })
  })
})
