import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  fetchValuationFromOfficial,
  fetchValuationWithFallback,
} from '../../../src/lib/dataAdapters/twseValuationAdapter.js'

const originalFetch = global.fetch

function mockJsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
  }
}

describe('twseValuationAdapter', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    global.fetch = originalFetch
  })

  it('TWSE listed stock returns valuation data with source=twse', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse([
        {
          Date: '20260511',
          Code: '2330',
          Name: '台積電',
          PEratio: '25.7',
          PBratio: '6.4',
          DividendYield: '2.1',
        },
      ])
    )

    const rows = await fetchValuationFromOfficial('2330', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'listed',
    })

    expect(String(global.fetch.mock.calls[0][0])).toContain('/exchangeReport/BWIBBU_ALL')
    expect(rows).toEqual([
      {
        date: '2026-05-11',
        asOf: '2026-05-11',
        isFallback: false,
        code: '2330',
        stock_id: '2330',
        stockName: '台積電',
        per: 25.7,
        pbr: 6.4,
        dividendYield: 2.1,
      },
    ])
    expect(rows.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
  })

  it('keeps a listed weekend query on the walked-back official row instead of FinMind', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse([
        {
          Date: '20260717',
          Code: '2330',
          Name: '台積電',
          PEratio: '24.8',
          PBratio: '6.2',
          DividendYield: '1.9',
        },
      ])
    )

    const rows = await fetchValuationFromOfficial('2330', {
      startDate: '2026-07-18',
      endDate: '2026-07-18',
      market: 'listed',
    })

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      date: '2026-07-17',
      asOf: '2026-07-17',
      isFallback: true,
      code: '2330',
    })
    expect(rows.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
  })

  it('TPEx OTC stock returns valuation data with source=tpex (GET + YYYY/MM/DD per PR #165 R1)', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'ok',
        tables: [
          {
            date: '115/05/11',
            data: [['6488', '環球晶', '18.2', '4.5', '114', '3.1', '2.2', '114Q4']],
          },
        ],
      })
    )

    const rows = await fetchValuationFromOfficial('6488', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'otc',
    })

    const calledUrl = String(global.fetch.mock.calls[0][0])
    expect(calledUrl).toContain('/www/zh-tw/afterTrading/peQryDate')
    // PR #165 R1 P1.2: TPEx requires GET with `date=YYYY/MM/DD` (URLSearchParams
    // encodes `/` as `%2F`; both forms are accepted by TPEx). Verify the
    // helper sent the slashed form, not the broken compact `YYYYMMDD`.
    expect(calledUrl).toMatch(/[?&]date=2026(?:\/|%2F)05(?:\/|%2F)11/)
    // PR #165 R2 P3 hardening: GET requests must not include `body`.
    const fetchInit = global.fetch.mock.calls[0][1]
    expect(fetchInit?.method).toBe('GET')
    expect(fetchInit?.body).toBeUndefined()
    expect(rows).toEqual([
      {
        date: '2026-05-11',
        asOf: '2026-05-11',
        isFallback: false,
        code: '6488',
        stock_id: '6488',
        stockName: '環球晶',
        per: 18.2,
        pbr: 2.2,
        dividendYield: 3.1,
      },
    ])
    expect(rows.provenance).toMatchObject({ source: 'tpex', freshness: 'live' })
  })

  it('fallback to FinMind when TWSE returns empty', async () => {
    global.fetch = vi.fn().mockResolvedValue(mockJsonResponse([]))

    const rows = await fetchValuationWithFallback('2330', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'listed',
      fallbackFetcher: async () => [{ date: '2026-05-10', per: 24.8, pbr: 6.1, dividendYield: 2 }],
    })

    expect(rows).toEqual([{ date: '2026-05-10', per: 24.8, pbr: 6.1, dividendYield: 2 }])
    expect(rows.provenance).toMatchObject({
      source: 'finmind',
      fallbackReason: 'twse-failed',
    })
  })
})
