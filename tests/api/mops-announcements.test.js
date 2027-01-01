import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { recordSilentDrop } = vi.hoisted(() => ({
  recordSilentDrop: vi.fn(async () => ({ skipped: false })),
}))

vi.mock('../../api/_lib/silentDropLog.js', () => ({
  recordSilentDrop,
}))

import { clearCache } from '../../api/_lib/cache.js'
import handler from '../../api/mops-announcements.js'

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

function mopsResponse(status, html = '') {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => html,
  }
}

function finmindAnnouncementResponse(data = []) {
  return {
    ok: true,
    json: async () => ({
      status: 200,
      msg: 'success',
      data,
    }),
  }
}

function successAnnouncementHtml() {
  return `<table>
    <tr>
      <td>15:30:00</td><td>2330</td><td>台積電</td><td>公告台積電法人說明會資訊</td>
    </tr>
  </table>`
}

function countMopsFetches(mockFetch) {
  return mockFetch.mock.calls.filter(([input]) => String(input).includes('mops.twse.com.tw')).length
}

describe('api/mops-announcements', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    clearCache()
    recordSilentDrop.mockClear()
  })

  afterEach(() => {
    clearCache()
    vi.restoreAllMocks()
    global.fetch = originalFetch
  })

  it('MOPS announcements fetch failure -> fallbackReason=mops-failed', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('mops.twse.com.tw')) {
        throw new Error('MOPS upstream reset')
      }
      if (url.includes('api.finmindtrade.com')) {
        return finmindAnnouncementResponse([
          {
            date: '2026-05-17',
            stock_id: '2330',
            stock_name: '台積電',
            title: '台積電法人說明會將於下週舉行',
            link: 'https://example.com/finmind-news',
          },
        ])
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { date: '2026-05-17', codes: '2330' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      available: true,
      degraded: true,
      fallbackReason: 'mops-failed',
      announcements: [
        expect.objectContaining({
          code: '2330',
          source: 'finmind-fallback',
        }),
      ],
      provenance: {
        source: 'fallback',
        freshness: 'fallback',
        fallbackReason: 'mops-failed',
      },
    })
    expect(recordSilentDrop).toHaveBeenCalledWith(
      expect.objectContaining({
        context: 'mops-announcements.fetchMopsAnnouncementsHtml',
        source: 'mops',
        reason: 'mops-network',
        code: '2330',
        dataset: 'mops-announcements',
      }),
      { quiet: true }
    )
  })

  it('classifies repeated MOPS HTML throttle pages and keeps public mops-failed fallback', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('mops.twse.com.tw')) {
        return mopsResponse(200, '<html><body>系統忙碌，請稍候再查詢</body></html>')
      }
      if (url.includes('api.finmindtrade.com')) {
        return finmindAnnouncementResponse([
          {
            date: '2026-05-17',
            stock_id: '2330',
            stock_name: '台積電',
            title: '台積電法人說明會將於下週舉行',
            link: 'https://example.com/finmind-news',
          },
        ])
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { date: '2026-05-17', codes: '2330' },
      },
      res
    )

    expect(countMopsFetches(global.fetch)).toBe(2)
    expect(res.payload).toMatchObject({
      available: true,
      degraded: true,
      fallbackReason: 'mops-failed',
      provenance: { fallbackReason: 'mops-failed' },
    })
    expect(recordSilentDrop).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'mops-html-throttle',
        status: 200,
        attempts: 2,
        timeoutMs: 8000,
        dataset: 'mops-announcements',
      }),
      { quiet: true }
    )
  })

  it('retries MOPS 5xx twice before using a successful announcements response', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(mopsResponse(500))
      .mockResolvedValueOnce(mopsResponse(503))
      .mockResolvedValueOnce(mopsResponse(200, successAnnouncementHtml()))

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { date: '2026-05-17', codes: '2330' },
      },
      res
    )

    expect(countMopsFetches(global.fetch)).toBe(3)
    expect(res.payload).toMatchObject({
      available: true,
      degraded: false,
      source: 'mops',
      announcements: [
        expect.objectContaining({
          code: '2330',
          source: 'mops',
          type: 'conference',
        }),
      ],
    })
    const mopsBody = new URLSearchParams(global.fetch.mock.calls[0][1].body)
    expect(mopsBody.get('date1')).toBe('115/05/17')
    expect(mopsBody.get('date2')).toBe('115/05/17')
    expect(recordSilentDrop).not.toHaveBeenCalled()
  })

  it('classifies repeated MOPS announcement timeouts after one retry', async () => {
    const timeoutError = () => Object.assign(new Error('operation aborted'), { name: 'AbortError' })
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('mops.twse.com.tw')) throw timeoutError()
      if (url.includes('api.finmindtrade.com')) {
        return finmindAnnouncementResponse([
          {
            date: '2026-05-17',
            stock_id: '2330',
            stock_name: '台積電',
            title: '台積電法人說明會將於下週舉行',
            link: 'https://example.com/finmind-news',
          },
        ])
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { date: '2026-05-17', codes: '2330' },
      },
      res
    )

    expect(countMopsFetches(global.fetch)).toBe(2)
    expect(res.payload.fallbackReason).toBe('mops-failed')
    expect(recordSilentDrop).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'mops-timeout',
        attempts: 2,
        timeoutMs: 8000,
      }),
      { quiet: true }
    )
  })

  it('does not retry non-429 MOPS announcement 4xx responses', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('mops.twse.com.tw')) return mopsResponse(404)
      if (url.includes('api.finmindtrade.com')) {
        return finmindAnnouncementResponse([
          {
            date: '2026-05-17',
            stock_id: '2330',
            stock_name: '台積電',
            title: '台積電法人說明會將於下週舉行',
            link: 'https://example.com/finmind-news',
          },
        ])
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { date: '2026-05-17', codes: '2330' },
      },
      res
    )

    expect(countMopsFetches(global.fetch)).toBe(1)
    expect(res.payload.fallbackReason).toBe('mops-failed')
    expect(recordSilentDrop).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'mops-4xx',
        status: 404,
        attempts: 1,
      }),
      { quiet: true }
    )
  })

  it('MOPS empty announcements result emits fallback provenance instead of MOPS provenance', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('mops.twse.com.tw')) {
        return mopsResponse(200, '<table><tr><th>公司代號</th><th>主旨</th></tr></table>')
      }
      if (url.includes('api.finmindtrade.com')) {
        return finmindAnnouncementResponse([])
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { date: '2026-05-17', codes: '2330' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      available: false,
      source: 'fallback',
      degraded: true,
      fallbackReason: 'mops-empty',
      announcements: [],
      provenance: {
        source: 'fallback',
        freshness: 'fallback',
        fallbackReason: 'mops-empty',
      },
    })
  })
})
