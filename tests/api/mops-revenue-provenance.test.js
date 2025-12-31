// @ts-check
// SWEEP-40 regression locks: a degraded FinMind fallback must NOT masquerade as fresh
// official MOPS data in the canonical `value` object, top-level freshness, or the AI
// daily-analysis prompt; and it must not pin a mislabelled backup for 30 days.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { recordSilentDrop } = vi.hoisted(() => ({
  recordSilentDrop: vi.fn(async () => ({ skipped: false })),
}))
vi.mock('../../api/_lib/silentDropLog.js', () => ({ recordSilentDrop }))

const { setCachedResponseSpy } = vi.hoisted(() => ({ setCachedResponseSpy: vi.fn() }))
vi.mock('../../api/_lib/cache.js', async (importOriginal) => {
  const actual = /** @type {any} */ (await importOriginal())
  return {
    ...actual,
    setCachedResponse: (key, value, ttl) => {
      setCachedResponseSpy(key, value, ttl)
      return actual.setCachedResponse(key, value, ttl)
    },
  }
})

import { clearCache } from '../../api/_lib/cache.js'
import handler, { withMopsRevenueProvenance } from '../../api/mops-revenue.js'

function createMockResponse() {
  return {
    statusCode: 200,
    payload: /** @type {any} */ (null),
    headers: /** @type {Record<string, any>} */ ({}),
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
  return { ok: status >= 200 && status < 300, status, text: async () => html }
}

function finmindRevenueResponse(data = []) {
  return { ok: true, json: async () => ({ status: 200, msg: 'success', data }) }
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

const SIX_HOURS = 6 * 60 * 60
const THIRTY_DAYS = 30 * 24 * 60 * 60

async function runFinMindFallback(query = { stockId: '2330', year: '2026', month: '4' }) {
  global.fetch = /** @type {any} */ (
    vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('mops.twse.com.tw')) throw new Error('MOPS socket reset')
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
  )
  const res = createMockResponse()
  await handler({ method: 'GET', query }, res)
  return res
}

describe('api/mops-revenue · SWEEP-40 provenance honesty', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    clearCache()
    recordSilentDrop.mockClear()
    setCachedResponseSpy.mockClear()
  })
  afterEach(() => {
    clearCache()
    vi.useRealTimers()
    vi.restoreAllMocks()
    global.fetch = originalFetch
  })

  it('FinMind fallback labels the canonical value + top-level freshness honestly (not mops/fresh)', async () => {
    const res = await runFinMindFallback()

    expect(res.statusCode).toBe(200)
    // top-level freshness is the field twsePublicAdapter reads; must not be 'fresh'.
    expect(res.payload.freshness).toBe('fallback')
    // canonical value object (read by daily-analysis normalizeCanonicalRevenue).
    expect(res.payload.value).toMatchObject({
      revenue: 180817000,
      source: 'finmind',
      freshness: 'fallback',
    })
    // value source/freshness must specifically NOT be the old hardcoded mops/fresh.
    expect(res.payload.value.source).not.toBe('mops')
    expect(res.payload.value.freshness).not.toBe('fresh')
    // provenance already-correct path stays honest.
    expect(res.payload.provenance).toMatchObject({ source: 'fallback', freshness: 'fallback' })
  })

  it('caches a degraded fallback for 6h (retry MOPS soon), not 30 days', async () => {
    await runFinMindFallback()
    const revenueCall = setCachedResponseSpy.mock.calls.find(([key]) =>
      String(key).startsWith('mops-revenue-')
    )
    expect(revenueCall).toBeTruthy()
    expect(revenueCall?.[2]).toBe(SIX_HOURS)
    expect(revenueCall?.[2]).not.toBe(THIRTY_DAYS)
  })

  it('a genuine MOPS success stays mops/fresh with the 30-day TTL (control)', async () => {
    global.fetch = /** @type {any} */ (
      vi.fn().mockResolvedValueOnce(mopsResponse(200, successRevenueHtml()))
    )
    const res = createMockResponse()
    await handler({ method: 'GET', query: { stockId: '2330', year: '2026', month: '4' } }, res)

    expect(res.payload.degraded).toBe(false)
    expect(res.payload.freshness).toBe('fresh')
    expect(res.payload.value).toMatchObject({ source: 'mops', freshness: 'fresh' })
    const revenueCall = setCachedResponseSpy.mock.calls.find(([key]) =>
      String(key).startsWith('mops-revenue-')
    )
    expect(revenueCall?.[2]).toBe(THIRTY_DAYS)
  })

  it('cache re-hit of a degraded fallback stays honest (finmind/fallback, no re-fetch)', async () => {
    const res1 = await runFinMindFallback()
    expect(res1.payload.value).toMatchObject({ source: 'finmind', freshness: 'fallback' })
    const callsAfterFirst = /** @type {any} */ (global.fetch).mock.calls.length

    // Second same-key request within the 6h window → served from cache (no new fetch).
    const res2 = createMockResponse()
    await handler({ method: 'GET', query: { stockId: '2330', year: '2026', month: '4' } }, res2)

    expect(/** @type {any} */ (global.fetch).mock.calls.length).toBe(callsAfterFirst)
    // The cached value object must remain the honest FinMind fallback, never mops/fresh.
    expect(res2.payload.value).toMatchObject({ source: 'finmind', freshness: 'fallback' })
    expect(res2.payload.value.source).not.toBe('mops')
    expect(res2.payload.provenance).toMatchObject({
      source: 'fallback',
      fallbackReason: 'mops-failed',
    })
  })

  it('withMopsRevenueProvenance keeps the old provenance semantics for a degraded non-finmind source', () => {
    // Codex review #3 edge: degraded, but source text matches neither finmind nor
    // fallback|degraded and reason is not mops-failed → provenance.source stays 'mops'
    // (unchanged legacy semantics), while a canonical value would still be honest.
    const out = withMopsRevenueProvenance({
      degraded: true,
      source: 'unexpected-provider',
      revenue: 1,
      value: { revenue: 1, source: 'unexpected-provider', freshness: 'fallback' },
      fetchedAt: '2026-05-07T00:00:00.000Z',
    })
    expect(out.provenance.source).toBe('mops')
  })
})
