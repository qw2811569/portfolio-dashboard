// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import handler, { TWSE_QUOTE_TIMEOUT_MS } from '../../api/twse.js'

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {},
  }
}

describe('api/twse serverToday', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-13T16:30:00.000Z'))
    global.fetch = vi.fn()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    global.fetch = originalFetch
  })

  it('adds serverToday using the Asia/Taipei server calendar date', async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        msgArray: [{ c: '2330', d: '20260614', z: '1000', y: '990' }],
      }),
    })

    const res = createMockResponse()
    await handler({ method: 'GET', query: { ex_ch: 'tse_2330.tw' } }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      serverToday: '2026-06-14',
      msgArray: [{ c: '2330', d: '20260614', z: '1000', y: '990' }],
    })
  })

  it('adds serverToday to degraded quote responses too', async () => {
    global.fetch.mockRejectedValueOnce(new Error('ECONNRESET'))

    const res = createMockResponse()
    await handler({ method: 'GET', query: { ex_ch: 'tse_2330.tw' } }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      degraded: true,
      serverToday: '2026-06-14',
    })
  })

  it('RC1: bounds the upstream TWSE call with an AbortSignal timeout', async () => {
    // Fail-on-old: the raw fetch had no signal and could hang the serverless function indefinitely.
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ msgArray: [] }),
    })
    const res = createMockResponse()
    await handler({ method: 'GET', query: { ex_ch: 'tse_2330.tw' } }, res)

    expect(global.fetch).toHaveBeenCalledTimes(1)
    const init = global.fetch.mock.calls[0][1]
    expect(init?.signal).toBeInstanceOf(AbortSignal)
  })

  it('RC1: the server quote deadline stays below the client deadline so the degraded-200 can arrive first', () => {
    // Fail-on-old: v3 used 8000ms == the client's fetchPostCloseQuotes(8000) deadline, so the browser aborted
    // first (→ failedCodes, no fallback) and never saw the degraded 200. The server must be clearly below it.
    expect(TWSE_QUOTE_TIMEOUT_MS).toBeLessThan(8000)
    expect(8000 - TWSE_QUOTE_TIMEOUT_MS).toBeGreaterThanOrEqual(1500) // real cold-start/routing headroom
  })

  it('RC1: a TimeoutError (abort) degrades gracefully, does not hang', async () => {
    const timeoutErr = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    })
    global.fetch.mockRejectedValueOnce(timeoutErr)
    const res = createMockResponse()
    await handler({ method: 'GET', query: { ex_ch: 'tse_2330.tw' } }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({ degraded: true })
    // The raw DOMException message must NOT leak into the degraded detail; it collapses to a stable string.
    expect(JSON.stringify(res.payload)).not.toContain('The operation was aborted')
  })
})
