import { describe, expect, it, vi } from 'vitest'
import {
  classifyIo,
  createSingleFlightChain,
  IoTimeoutError,
  withDeadline,
} from '../../../../api/_lib/hpi-runner/io.js'

describe('hpi-runner · io', () => {
  it('withDeadline aborts the composite signal at the deadline, rejects ETIMEDOUT, and clears its timer when the call settles', async () => {
    vi.useFakeTimers()
    try {
      let seen = null
      const pending = withDeadline(
        (signal) =>
          new Promise((_resolve, reject) => {
            seen = signal
            signal.addEventListener('abort', () => reject(signal.reason))
          }),
        { ms: 1000, label: 'probe' }
      )
      const expectation = expect(pending).rejects.toMatchObject({
        name: 'IoTimeoutError',
        code: 'ETIMEDOUT',
      }) // attached before the clock moves: no unhandled window
      await vi.advanceTimersByTimeAsync(999)
      expect(seen.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await expectation
      expect(seen.aborted).toBe(true)
      // a settled call leaves no timer behind
      const quick = await withDeadline(async () => 'ok', { ms: 1000 })
      expect(quick).toBe('ok')
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('withDeadline propagates the parent abort (the chain poison) into the composite signal', async () => {
    const parent = new AbortController()
    const pending = withDeadline(
      (signal) =>
        new Promise((_r, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
      { ms: 60_000, signal: parent.signal }
    )
    parent.abort(new Error('poisoned'))
    await expect(pending).rejects.toThrow('poisoned')
  })

  it('classifyIo: transient → storage_unavailable, token conflict → cas_conflict, a bug → null', () => {
    expect(classifyIo(new IoTimeoutError('x', 1))).toBe('storage_unavailable')
    expect(classifyIo(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe(
      'storage_unavailable'
    )
    expect(classifyIo(Object.assign(new Error('x'), { code: 503 }))).toBe('storage_unavailable')
    expect(classifyIo(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe(
      'storage_unavailable'
    )
    expect(classifyIo(Object.assign(new Error('x'), { code: 'VERSION_CONFLICT' }))).toBe(
      'cas_conflict'
    )
    expect(classifyIo(new TypeError('x'))).toBe(null)
  })

  it('single-flight chain runs jobs strictly one after another; a poison rejects every later job with the first failure and aborts the shared signal', async () => {
    const chain = createSingleFlightChain()
    const order = []
    const a = chain.run(async () => {
      order.push('a-start')
      await new Promise((r) => setTimeout(r, 20))
      order.push('a-end')
      return 'a'
    })
    const b = chain.run(async () => {
      order.push('b-start')
      return 'b'
    })
    expect(await Promise.all([a, b])).toEqual(['a', 'b'])
    expect(order).toEqual(['a-start', 'a-end', 'b-start'])
    const first = new Error('first')
    chain.poison(first)
    chain.poison(new Error('second'))
    expect(chain.poisoned).toBe(first)
    expect(chain.signal.aborted).toBe(true)
    await expect(chain.run(async () => 'never')).rejects.toBe(first)
  })
})
