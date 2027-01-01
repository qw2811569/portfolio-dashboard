import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const { recordSilentDrop } = vi.hoisted(() => ({
  recordSilentDrop: vi.fn(async () => ({ skipped: false })),
}))

vi.mock('../../api/_lib/silentDropLog.js', () => ({
  recordSilentDrop,
}))

import { clearCache } from '../../api/_lib/cache.js'
import handler, { parseMopsRevenueHtml } from '../../api/mops-revenue.js'

const MOPS_8227_2026_03_HTML = readFileSync(
  resolve(process.cwd(), 'tests/fixtures/mops/monthly-revenue-8227-2026-03.html'),
  'utf8'
)
const MOPS_8227_2026_04_HTML = readFileSync(
  resolve(process.cwd(), 'tests/fixtures/mops/monthly-revenue-8227-2026-04.html'),
  'utf8'
)
const MOPS_8227_2026_05_HTML = readFileSync(
  resolve(process.cwd(), 'tests/fixtures/mops/monthly-revenue-8227-2026-05.html'),
  'utf8'
)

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

function finmindRevenueResponse(data = []) {
  return {
    ok: true,
    json: async () => ({
      status: 200,
      msg: 'success',
      data,
    }),
  }
}

function successRevenueHtml() {
  return `<table>
    <tr>
      <td>2330</td><td>台積電</td><td>180,817,000</td><td>170,000,000</td>
      <td>160,000,000</td><td>3.2</td><td>12.5</td><td>288,217,000</td>
      <td>260,000,000</td><td>8.5</td>
    </tr>
  </table>`
}

function countMopsFetches(mockFetch) {
  return mockFetch.mock.calls.filter(([input]) => String(input).includes('mops.twse.com.tw')).length
}

describe('api/mops-revenue', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    clearCache()
    recordSilentDrop.mockClear()
  })

  afterEach(() => {
    clearCache()
    vi.useRealTimers()
    vi.restoreAllMocks()
    global.fetch = originalFetch
  })

  it('MOPS revenue fetch failure -> fallbackReason=mops-failed', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('mops.twse.com.tw')) {
        throw new Error('MOPS socket reset')
      }
      if (url.includes('api.finmindtrade.com')) {
        return finmindRevenueResponse([
          {
            revenue_year: 2026,
            revenue_month: 4,
            revenue: 180817000,
            revenue_year_growth_rate: 12.5,
            revenue_month_growth_rate: 3.2,
            accumulated_revenue: 288217000,
            accumulated_revenue_growth_rate: 8.5,
          },
        ])
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { stockId: '2330', year: '2026', month: '4' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      available: true,
      revenue: 180817000,
      degraded: true,
      fallbackReason: 'mops-failed',
      provenance: {
        source: 'fallback',
        freshness: 'fallback',
        fallbackReason: 'mops-failed',
      },
    })
    expect(recordSilentDrop).toHaveBeenCalledWith(
      expect.objectContaining({
        context: 'mops-revenue.fetchMopsRevenueHtml',
        source: 'mops',
        reason: 'mops-network',
        code: '2330',
        dataset: 'mops-revenue',
      }),
      { quiet: true }
    )
  })

  it('parses raw MOPS detail HTML fixture into concrete 8227 revenue and YoY', () => {
    const parsed = parseMopsRevenueHtml(MOPS_8227_2026_04_HTML, {
      code: '8227',
      year: 2026,
      month: 4,
    })

    expect(parsed).toMatchObject({
      available: true,
      code: '8227',
      name: '巨有科技',
      period: '2026-04',
      revenue: 272_523_000,
      revenueYoY: 207.02,
      revenueMoM: null,
      cumulativeRevenue: 642_102_000,
      cumulativeYoY: 125.35,
      reason: 'insufficient-history',
    })
  })

  it('handler parses raw MOPS fixture and calculates MoM from previous-month detail HTML', async () => {
    global.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      const body = String(init?.body || '')
      if (!url.includes('mops')) throw new Error(`unexpected fetch ${url}`)
      if (body.includes('month=04')) return mopsResponse(200, MOPS_8227_2026_04_HTML)
      if (body.includes('month=03')) return mopsResponse(200, MOPS_8227_2026_03_HTML)
      throw new Error(`unexpected MOPS body ${body}`)
    })

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { stockId: '8227', year: '2026', month: '4' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      stockId: '8227',
      period: '2026-04',
      revenue: 272_523_000,
      revenueYoY: 207.02,
      revenueMoM: 79.74,
      freshness: 'fresh',
      source: 'MOPS',
      value: {
        revenue: 272_523_000,
        revenueYoY: 207.02,
        revenueMoM: 79.74,
        period: '2026-04',
      },
    })
    expect(res.payload.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(countMopsFetches(global.fetch)).toBe(2)
    const mopsBody = new URLSearchParams(global.fetch.mock.calls[0][1].body)
    expect(mopsBody.get('year')).toBe('115')
  })

  it('returns unpublished contract before the monthly publish window closes', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-07T04:00:00.000Z'))
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('mops')) return mopsResponse(200, MOPS_8227_2026_05_HTML)
      throw new Error(`unexpected fetch ${url}`)
    })

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { stockId: '8227', year: '2026', month: '5' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      stockId: '8227',
      period: '2026-05',
      value: null,
      revenue: null,
      revenueYoY: null,
      revenueMoM: null,
      freshness: 'unpublished',
      reason: 'before-publish-window',
      provenance: {
        source: 'mops',
        freshness: 'unpublished',
        fallbackReason: 'before-publish-window',
      },
    })
    expect(
      global.fetch.mock.calls.some(([input]) => String(input).includes('api.finmindtrade.com'))
    ).toBe(false)
    vi.useRealTimers()
  })

  it('classifies repeated MOPS HTML throttle pages and keeps public mops-failed fallback', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('mops.twse.com.tw')) {
        return mopsResponse(200, '<html><body>查詢過於頻繁，請稍後再試</body></html>')
      }
      if (url.includes('api.finmindtrade.com')) {
        return finmindRevenueResponse([
          {
            revenue_year: 2026,
            revenue_month: 4,
            revenue: 180817000,
            revenue_year_growth_rate: 12.5,
            revenue_month_growth_rate: 3.2,
            accumulated_revenue: 288217000,
            accumulated_revenue_growth_rate: 8.5,
          },
        ])
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { stockId: '2330', year: '2026', month: '4' },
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
        context: 'mops-revenue.fetchMopsRevenueHtml',
        source: 'mops',
        reason: 'mops-html-throttle',
        status: 200,
        attempts: 2,
        timeoutMs: 8000,
        dataset: 'mops-revenue',
      }),
      { quiet: true }
    )
  })

  it('retries MOPS 5xx twice before using a successful response', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(mopsResponse(500))
      .mockResolvedValueOnce(mopsResponse(503))
      .mockResolvedValueOnce(mopsResponse(200, successRevenueHtml()))

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { stockId: '2330', year: '2026', month: '4' },
      },
      res
    )

    expect(countMopsFetches(global.fetch)).toBe(3)
    expect(res.payload).toMatchObject({
      available: true,
      revenue: 180817000,
      degraded: false,
      source: 'MOPS',
      provenance: { source: 'mops', freshness: 'live' },
    })
    expect(recordSilentDrop).not.toHaveBeenCalled()
  })

  it('classifies repeated MOPS timeouts after one retry', async () => {
    const timeoutError = () => Object.assign(new Error('operation aborted'), { name: 'AbortError' })
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('mops.twse.com.tw')) throw timeoutError()
      if (url.includes('api.finmindtrade.com')) {
        return finmindRevenueResponse([
          {
            revenue_year: 2026,
            revenue_month: 4,
            revenue: 180817000,
            accumulated_revenue: 288217000,
          },
        ])
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { stockId: '2330', year: '2026', month: '4' },
      },
      res
    )

    expect(countMopsFetches(global.fetch)).toBe(2)
    expect(res.payload).toMatchObject({
      available: true,
      degraded: true,
      fallbackReason: 'mops-failed',
    })
    expect(recordSilentDrop).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'mops-timeout',
        attempts: 2,
        timeoutMs: 8000,
      }),
      { quiet: true }
    )
  })

  it('does not retry non-429 MOPS 4xx responses', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('mops.twse.com.tw')) return mopsResponse(404)
      if (url.includes('api.finmindtrade.com')) {
        return finmindRevenueResponse([
          {
            revenue_year: 2026,
            revenue_month: 4,
            revenue: 180817000,
            accumulated_revenue: 288217000,
          },
        ])
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { stockId: '2330', year: '2026', month: '4' },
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

  it('MOPS empty revenue result emits fallback provenance instead of MOPS provenance', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('mops.twse.com.tw')) {
        return mopsResponse(200, '<table><tr><th>公司代號</th><th>公司名稱</th></tr></table>')
      }
      if (url.includes('api.finmindtrade.com')) {
        return finmindRevenueResponse([])
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: { stockId: '2330', year: '2026', month: '4' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      available: false,
      source: 'fallback',
      degraded: true,
      fallbackReason: 'mops-empty',
      provenance: {
        source: 'fallback',
        freshness: 'fallback',
        fallbackReason: 'mops-empty',
      },
    })
  })
})
