import { describe, it, expect, vi } from 'vitest'

import {
  withUpstreamTimeout,
  raceDeadline,
  UPSTREAM_FETCH_TIMEOUT_MS,
} from '../../api/_lib/upstream-timeout.js'

describe('withUpstreamTimeout', () => {
  it('adds an AbortSignal deadline while preserving the other init fields', () => {
    const init = withUpstreamTimeout({ headers: { a: '1' }, method: 'POST', body: 'x' })
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(init.headers).toEqual({ a: '1' })
    expect(init.method).toBe('POST')
    expect(init.body).toBe('x')
  })

  it('returns a bounded signal even with no init argument', () => {
    const init = withUpstreamTimeout()
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('does not mutate the caller-supplied init', () => {
    const original = { headers: {} }
    const out = withUpstreamTimeout(original)
    expect(original.signal).toBeUndefined()
    expect(out).not.toBe(original)
  })

  it('the deadline aborts once the timeout elapses (TimeoutError)', async () => {
    const init = withUpstreamTimeout({}, 5)
    expect(init.signal.aborted).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(init.signal.aborted).toBe(true)
    expect(init.signal.reason?.name).toBe('TimeoutError')
  })

  it('honors a caller signal AND the timeout (AbortSignal.any) — caller abort propagates', () => {
    const controller = new AbortController()
    const init = withUpstreamTimeout({ signal: controller.signal }, 30_000)
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(init.signal.aborted).toBe(false)
    controller.abort(new Error('caller cancelled'))
    expect(init.signal.aborted).toBe(true)
  })

  it('the combined signal still fires on timeout when the caller never aborts', async () => {
    const controller = new AbortController()
    const init = withUpstreamTimeout({ signal: controller.signal }, 5)
    expect(init.signal.aborted).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(init.signal.aborted).toBe(true)
    expect(controller.signal.aborted).toBe(false)
  })

  it('exposes a sane default timeout constant', () => {
    expect(UPSTREAM_FETCH_TIMEOUT_MS).toBeGreaterThanOrEqual(5_000)
    expect(UPSTREAM_FETCH_TIMEOUT_MS).toBeLessThanOrEqual(60_000)
  })

  describe('raceDeadline (end-to-end bound for SDK calls that ignore/retry an AbortSignal)', () => {
    it('abandons (rejects) a promise that outruns its budget', async () => {
      const setTimeoutFn = (cb) => {
        queueMicrotask(cb)
        return 1
      }
      const clearTimeoutFn = vi.fn()
      await expect(
        raceDeadline(new Promise(() => {}), 50, 'stalled list', { setTimeoutFn, clearTimeoutFn })
      ).rejects.toThrow(/deadline/)
      expect(clearTimeoutFn).toHaveBeenCalled()
    })

    it('resolves with the value when the promise beats the budget', async () => {
      const setTimeoutFn = (cb) => setTimeout(cb, 10_000) // long enough never to fire in-test
      await expect(
        raceDeadline(Promise.resolve({ blobs: [] }), 10_000, 'list', {
          setTimeoutFn,
          clearTimeoutFn: clearTimeout,
        })
      ).resolves.toEqual({ blobs: [] })
    })
  })

  it('falls back gracefully when AbortSignal.any is unavailable (guarded)', () => {
    const originalAny = AbortSignal.any
    // Simulate a Node build without AbortSignal.any (below the Node-20 floor).
    // @ts-expect-error deliberately removing the method for the guard path
    AbortSignal.any = undefined
    try {
      const controller = new AbortController()
      const withCaller = withUpstreamTimeout({ signal: controller.signal }, 30_000)
      expect(withCaller.signal).toBe(controller.signal) // keeps the caller signal, no throw
      const noCaller = withUpstreamTimeout({}, 30_000)
      expect(noCaller.signal).toBeInstanceOf(AbortSignal) // still bounded by the timeout
    } finally {
      AbortSignal.any = originalAny
    }
  })
})
