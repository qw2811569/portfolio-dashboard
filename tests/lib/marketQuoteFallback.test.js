// @ts-check

import { describe, expect, it, vi } from 'vitest'
import { fetchMarketQuotesWithDegradedFallback } from '../../src/lib/marketQuoteFallback.js'

/**
 * @param {unknown} value
 * @returns {{ ok: boolean, status: number, json: () => Promise<unknown> }}
 */
function jsonResponse(value, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => value,
  }
}

/**
 * @param {unknown} item
 * @returns {number | null}
 */
function readBestPrice(item) {
  const row = /** @type {{ z?: unknown, h?: unknown, o?: unknown, y?: unknown }} */ (item || {})
  const parsed = Number(row.z || row.h || row.o || row.y)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

/**
 * @param {unknown} item
 * @returns {number | null}
 */
function readYesterday(item) {
  const row = /** @type {{ y?: unknown }} */ (item || {})
  const parsed = Number(row.y)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function createDegradedFetch({
  finmindRows = [
    { date: '2026-06-18', close: 90 },
    { date: '2026-06-19', close: 100 },
  ],
  twseRows = [{ c: '2317', d: '20260619', z: '50', y: '49' }],
} = {}) {
  return vi.fn(async (input) => {
    const url = String(input)
    if (url.includes('/api/twse')) {
      return jsonResponse({ degraded: true, serverToday: '2026-06-19', msgArray: twseRows })
    }
    if (url.includes('/api/finmind')) {
      return jsonResponse({
        data: finmindRows,
      })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
}

describe('lib/marketQuoteFallback', () => {
  it('falls back to FinMind when TWSE is degraded and FinMind matches the observed market date', async () => {
    const fetchImpl = createDegradedFetch()

    const result = await fetchMarketQuotesWithDegradedFallback(['2330', '2317'], {
      fetchImpl,
      now: new Date('2026-06-19T08:00:00+08:00'),
      extractBestPrice: readBestPrice,
      extractYesterday: readYesterday,
    })

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(String(fetchImpl.mock.calls[1][0])).toContain('/api/finmind?dataset=price')
    expect(String(fetchImpl.mock.calls[1][0])).toContain('start_date=2026-06-05')
    expect(String(fetchImpl.mock.calls[1][0])).toContain('end_date=2026-06-19')
    expect(result).toMatchObject({
      failedCodes: [],
      marketDate: '20260619',
      serverToday: '2026-06-19',
      quotes: {
        2330: {
          price: 100,
          yesterday: 90,
          change: 10,
        },
        2317: {
          price: 50,
          yesterday: 49,
          change: 1,
        },
      },
    })
  })

  it('rejects a degraded FinMind fallback row from a different trading day without polluting marketDate', async () => {
    const fetchImpl = createDegradedFetch({
      finmindRows: [
        { date: '2026-06-17', close: 90 },
        { date: '2026-06-18', close: 100 },
      ],
    })

    const result = await fetchMarketQuotesWithDegradedFallback(['2330', '2317'], {
      fetchImpl,
      now: new Date('2026-06-19T08:00:00+08:00'),
      extractBestPrice: readBestPrice,
      extractYesterday: readYesterday,
    })

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(result.failedCodes).toEqual(['2330'])
    expect(result.marketDate).toBe('20260619')
    expect(result.quotes).not.toHaveProperty('2330')
    expect(result.quotes['2317']).toMatchObject({ price: 50, yesterday: 49, change: 1 })
  })

  it('uses TWSE quotes directly and does not call FinMind when TWSE returns a usable quote', async () => {
    const fetchImpl = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/api/twse')) {
        return jsonResponse({
          serverToday: '2026-06-19',
          msgArray: [{ c: '2330', d: '20260619', z: '101', y: '100' }],
        })
      }
      throw new Error(`unexpected fetch: ${url}`)
    })

    const result = await fetchMarketQuotesWithDegradedFallback(['2330'], {
      fetchImpl,
      now: new Date('2026-06-19T08:00:00+08:00'),
      extractBestPrice: readBestPrice,
      extractYesterday: readYesterday,
    })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(result.failedCodes).toEqual([])
    expect(result.marketDate).toBe('20260619')
    expect(result.quotes['2330']).toMatchObject({ price: 101, yesterday: 100, change: 1 })
  })

  it('returns the same quotes and marketDate for dashboard and route writer callback profiles', async () => {
    const dashboardResult = await fetchMarketQuotesWithDegradedFallback(['2330', '2317'], {
      fetchImpl: createDegradedFetch(),
      now: new Date('2026-06-19T08:00:00+08:00'),
      extractBestPrice: readBestPrice,
      extractYesterday: readYesterday,
      onBatchError: () => {},
      onFinMindFallbackError: () => {},
    })
    const routeResult = await fetchMarketQuotesWithDegradedFallback(['2330', '2317'], {
      fetchImpl: createDegradedFetch(),
      now: new Date('2026-06-19T08:00:00+08:00'),
      extractBestPrice: readBestPrice,
      extractYesterday: readYesterday,
      onBatchError: () => {},
      onFinMindFallbackError: () => {},
    })

    expect({
      quotes: dashboardResult.quotes,
      marketDate: dashboardResult.marketDate,
    }).toEqual({
      quotes: routeResult.quotes,
      marketDate: routeResult.marketDate,
    })
  })
})
