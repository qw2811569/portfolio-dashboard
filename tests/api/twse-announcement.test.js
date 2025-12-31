import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import handler, { TWSE_ANNOUNCEMENT_TIMEOUT_MS } from '../../api/twse-announcement.js'
import { DEFAULT_OFFICIAL_TIMEOUT_MS } from '../../src/lib/dataAdapters/twseOfficialUtils.js'

/**
 * B-032 (full-sweep 2026-05-25): the `/api/twse-announcement` proxy
 * wraps TWSE / TPEx announcement endpoints so the browser can reach
 * them without CORS. Tests lock the supported source/type combos
 * and the failure-mode contract (4xx for bad input, 502 for parse
 * failure, mirror upstream status when not ok).
 */

function jsonHeaders(contentType = 'application/json; charset=utf-8') {
  return {
    get(key) {
      if (String(key || '').toLowerCase() === 'content-type') return contentType
      return null
    },
  }
}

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

describe('api/twse-announcement · B-032', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    global.fetch = vi.fn()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    global.fetch = originalFetch
  })

  it('GET twse/warning forwards to openapi.twse.com.tw/announcement/notice', async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: jsonHeaders(),
      json: async () => [{ Code: '2330', Name: '台積電' }],
    })

    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'twse', type: 'warning' } }, res)

    expect(global.fetch).toHaveBeenCalledTimes(1)
    const calledUrl = String(global.fetch.mock.calls[0][0])
    expect(calledUrl).toBe('https://openapi.twse.com.tw/v1/announcement/notice')
    // RC1: the upstream call is bounded by an AbortSignal timeout (fail-on-old: the raw fetch had no signal).
    expect(global.fetch.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)
    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual([{ Code: '2330', Name: '台積電' }])
  })

  it('GET twse/disposition forwards to /announcement/punish', async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: jsonHeaders(),
      json: async () => [],
    })

    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'twse', type: 'disposition' } }, res)

    expect(String(global.fetch.mock.calls[0][0])).toBe(
      'https://openapi.twse.com.tw/v1/announcement/punish'
    )
    expect(res.statusCode).toBe(200)
  })

  it('GET twse/measures forwards to /announcement/measures', async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: jsonHeaders(),
      json: async () => [],
    })

    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'twse', type: 'measures' } }, res)

    expect(String(global.fetch.mock.calls[0][0])).toBe(
      'https://openapi.twse.com.tw/v1/announcement/measures'
    )
  })

  it('GET tpex/warning forwards to tpex.org.tw warning info endpoint', async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: jsonHeaders(),
      json: async () => [],
    })

    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'tpex', type: 'warning' } }, res)

    expect(String(global.fetch.mock.calls[0][0])).toContain('tpex_trading_warning_information')
  })

  it('GET tpex/disposition forwards to tpex disposal endpoint', async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: jsonHeaders(),
      json: async () => [],
    })

    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'tpex', type: 'disposition' } }, res)

    expect(String(global.fetch.mock.calls[0][0])).toContain('tpex_disposal_information')
  })

  it('GET tpex/measures forwards to tpex_cmode endpoint', async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: jsonHeaders(),
      json: async () => [],
    })

    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'tpex', type: 'measures' } }, res)

    expect(String(global.fetch.mock.calls[0][0])).toContain('tpex_cmode')
  })

  it('rejects POST with 405 (only GET allowed)', async () => {
    const res = createMockResponse()
    await handler({ method: 'POST', query: { source: 'twse', type: 'warning' } }, res)

    expect(res.statusCode).toBe(405)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('rejects invalid source with 400', async () => {
    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'nyse', type: 'warning' } }, res)

    expect(res.statusCode).toBe(400)
    expect(res.payload.error).toBe('invalid source')
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('rejects invalid type with 400', async () => {
    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'twse', type: 'eclipse' } }, res)

    expect(res.statusCode).toBe(400)
    expect(res.payload.error).toBe('invalid type')
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('mirrors upstream non-2xx status (e.g. 503) so adapter triggers fallback', async () => {
    global.fetch.mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => null,
    })

    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'twse', type: 'warning' } }, res)

    expect(res.statusCode).toBe(503)
    expect(res.payload.error).toContain('upstream twse/warning 503')
  })

  it('returns 200 degraded when upstream JSON parses to null', async () => {
    // 2026-06-02 VM dogfood: prior 502 made the browser log a console
    // resource error on every dashboard load. Degrade to 200 + flagged
    // empty body so the UI never resembles a crash.
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: jsonHeaders(),
      json: async () => null,
    })

    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'twse', type: 'warning' } }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({ data: [], degraded: true, reason: 'upstream-non-json' })
  })

  it('returns 200 degraded when upstream returns HTML maintenance page', async () => {
    // 2026-06-02 VM dogfood proof: openapi.twse.com.tw returned
    // 200 text/html for /announcement/measures, which the previous
    // version blew up into a 502. Degrade gracefully instead.
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: jsonHeaders('text/html; charset=utf-8'),
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON at position 0')
      },
    })

    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'twse', type: 'measures' } }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({ data: [], degraded: true, reason: 'upstream-non-json' })
  })

  it('returns 200 degraded when upstream fetch throws (network failure)', async () => {
    global.fetch.mockRejectedValueOnce(new Error('ECONNRESET'))

    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'twse', type: 'warning' } }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.degraded).toBe(true)
    expect(res.payload.reason).toBe('upstream-fetch-failed')
    expect(res.payload.detail).toContain('ECONNRESET')
  })

  it('case-insensitive source/type matching', async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: jsonHeaders(),
      json: async () => [],
    })

    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'TWSE', type: 'Warning' } }, res)

    expect(res.statusCode).toBe(200)
    expect(String(global.fetch.mock.calls[0][0])).toContain('/announcement/notice')
  })

  it('sets no-cache headers (adapter handles its own caching)', async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: jsonHeaders(),
      json: async () => [],
    })

    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'twse', type: 'warning' } }, res)

    expect(res.headers['Cache-Control']).toBe('no-cache, no-store')
  })

  it('RC1: the server deadline stays below the official/risk client deadline so the degraded-200 arrives first', () => {
    // Fail-on-old: v3/v4 used 8000ms, LONGER than the client (DEFAULT_OFFICIAL_TIMEOUT_MS = 6000ms), so the
    // client aborted first and never saw the degraded reason. The server must be clearly below the client.
    expect(TWSE_ANNOUNCEMENT_TIMEOUT_MS).toBeLessThan(DEFAULT_OFFICIAL_TIMEOUT_MS)
  })

  it('RC1: a body-read timeout degrades as upstream-fetch-failed, not misclassified as non-json', async () => {
    const timeoutErr = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    })
    // 200 + application/json headers, but the body read is aborted by the request signal.
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: jsonHeaders('application/json; charset=utf-8'),
      json: async () => {
        throw timeoutErr
      },
    })

    const res = createMockResponse()
    await handler({ method: 'GET', query: { source: 'twse', type: 'warning' } }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({ degraded: true, reason: 'upstream-fetch-failed' })
    // Fail-on-old: `.json().catch(() => null)` swallowed the timeout → reason 'upstream-non-json',
    // mislabeling a transport timeout as a content-format error in outage telemetry.
    expect(res.payload.reason).not.toBe('upstream-non-json')
  })
})
