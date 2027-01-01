import { T86_FIELDS } from '../../fixtures/twse-t86.js'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  _resetTpexInstiCacheForTest,
  fetchInstitutionalFromOfficial,
  fetchInstitutionalWithFallback,
} from '../../../src/lib/dataAdapters/twseInstitutionalAdapter.js'
import {
  aggregateInstitutionalBreakdown,
  aggregateInstitutionalNet,
} from '../../../api/_lib/chips/aggregate.js'

const originalFetch = global.fetch

function mockJsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
  }
}

describe('twseInstitutionalAdapter', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    global.fetch = originalFetch
  })

  it('TWSE listed stock returns institutional data with source=twse', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'OK',
        date: '20260511',
        fields: T86_FIELDS,
        data: [
          [
            '2330',
            '台積電',
            '1,000',
            '900',
            '100',
            '40',
            '10',
            '30',
            '50',
            '70',
            '-20',
            '30',
            '20',
            '5',
            '15',
            '25',
            '10',
            '15',
            '110',
          ],
        ],
      })
    )

    const rows = await fetchInstitutionalFromOfficial('2330', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'listed',
    })

    expect(String(global.fetch.mock.calls[0][0])).toContain('/rwd/zh/fund/T86?')
    expect(rows).toEqual([
      expect.objectContaining({
        date: '2026-05-11',
        code: '2330',
        stock_id: '2330',
        stockName: '台積電',
        foreign: 130,
        investment: -20,
        dealer: 30,
      }),
    ])
    expect(rows.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
  })

  it('#1054 R3: a listed range spanning a weekend stays live — closed days answer the official no-data sentinel, not a shape mismatch', async () => {
    const t86Row = [
      '2330',
      '台積電',
      '1,000',
      '900',
      '100',
      '40',
      '10',
      '30',
      '50',
      '70',
      '-20',
      '30',
      '20',
      '5',
      '15',
      '25',
      '10',
      '15',
      '110',
    ]
    // exact date → payload map; an unexpected request date is a test failure,
    // not a silent sentinel
    const payloadByDate = {
      20260612: { stat: 'OK', date: '20260612', fields: T86_FIELDS, data: [t86Row] },
      20260613: { stat: '很抱歉，沒有符合條件的資料!', total: 0 },
      20260614: { stat: '很抱歉，沒有符合條件的資料!', total: 0 },
    }
    const requestedDates = []
    global.fetch = vi.fn(async (url) => {
      const date = new URL(String(url)).searchParams.get('date')
      requestedDates.push(date)
      const payload = payloadByDate[date]
      if (!payload) throw new Error(`unexpected T86 request date ${date}`)
      return mockJsonResponse(payload)
    })

    const rows = await fetchInstitutionalFromOfficial('2330', {
      startDate: '2026-06-12',
      endDate: '2026-06-14',
      market: 'listed',
    })

    expect([...requestedDates].sort()).toEqual(['20260612', '20260613', '20260614'])
    expect(rows.map((row) => row.date)).toEqual(['2026-06-12'])
    expect(rows.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
    expect(rows.provenance.isPartial).not.toBe(true)
    expect(rows.provenance.errors ?? []).toEqual([])
  })

  it('TPEx OTC stock returns institutional data with source=tpex', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'ok',
        tables: [
          {
            date: '115/05/11',
            data: [
              [
                '6488',
                '環球晶',
                '100',
                '80',
                '20',
                '40',
                '30',
                '10',
                '140',
                '110',
                '30',
                '70',
                '100',
                '-30',
                '20',
                '5',
                '15',
                '25',
                '10',
                '15',
                '45',
                '15',
                '30',
                '30',
              ],
            ],
          },
        ],
      })
    )

    const rows = await fetchInstitutionalFromOfficial('6488', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'otc',
    })

    expect(String(global.fetch.mock.calls[0][0])).toContain('/www/zh-tw/insti/dailyTrade')
    expect(rows).toEqual([
      expect.objectContaining({
        date: '2026-05-11',
        code: '6488',
        stock_id: '6488',
        foreign: 30,
        investment: -30,
        dealer: 30,
      }),
    ])
    expect(rows.provenance).toMatchObject({ source: 'tpex', freshness: 'live' })
  })

  it('fallback to FinMind when TWSE returns empty', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'OK',
        date: '20260511',
        fields: T86_FIELDS,
        data: [],
      })
    )

    const rows = await fetchInstitutionalWithFallback('2330', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'listed',
      fallbackFetcher: async () => [{ date: '2026-05-10', foreign: 10, investment: -2, dealer: 1 }],
    })

    expect(rows).toEqual([{ date: '2026-05-10', foreign: 10, investment: -2, dealer: 1 }])
    expect(rows.provenance).toMatchObject({
      source: 'finmind',
      fallbackReason: 'twse-failed',
    })
  })

  it('TWSE T86 foreign field includes foreign dealer self', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'OK',
        date: '20260511',
        fields: T86_FIELDS,
        data: [
          [
            '2330',
            '台積電',
            '0',
            '0',
            '100',
            '0',
            '0',
            '50',
            '0',
            '0',
            '0',
            '0',
            '0',
            '0',
            '0',
            '0',
            '0',
            '0',
            '150',
          ],
        ],
      })
    )

    const rows = await fetchInstitutionalFromOfficial('2330', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'listed',
    })

    expect(rows[0].foreign).toBe(150)
  })

  it('G1: TPEx OTC institutional preserves null for missing/blank/dash fields, parses "1,080" as 1080, keeps genuine 0, and propagates null to aggregators', async () => {
    const missingTokens = [undefined, null, '', '—', '--']
    for (const token of missingTokens) {
      _resetTpexInstiCacheForTest()
      const raw = [
        '6488',
        '環球晶',
        '0',
        '0',
        token,
        '0',
        '0',
        '0',
        token,
        '0',
        token,
        '1,080',
        '0',
        '1,080',
        '0',
        '0',
        '0',
        '0',
        '0',
        '0',
        '0',
        '0',
        '0',
        token,
      ]
      global.fetch = vi.fn().mockResolvedValue(
        mockJsonResponse({
          stat: 'ok',
          tables: [{ date: '115/06/12', data: [raw] }],
        })
      )
      const rows = await fetchInstitutionalFromOfficial('6488', {
        startDate: '2026-06-12',
        endDate: '2026-06-12',
        market: 'otc',
      })
      expect(rows[0], `token=${String(token)}`).toMatchObject({
        foreign: null,
        foreignBuy: null,
        foreignSell: 0,
        foreignExDealerNet: null,
        investment: 1080,
        investmentBuy: 1080,
        dealer: 0,
        total: null,
      })
      expect(aggregateInstitutionalNet(rows, 1), `token=${String(token)}`).toBeNull()
      expect(aggregateInstitutionalBreakdown(rows, 1), `token=${String(token)}`).toEqual({
        foreign: null,
        investment: 1.08,
        dealer: 0,
        total: null,
      })
    }

    // Genuine 0 stays 0 end-to-end
    _resetTpexInstiCacheForTest()
    const zeroRow = ['6488', '環球晶', ...Array(22).fill('0')]
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'ok',
        tables: [{ date: '115/06/12', data: [zeroRow] }],
      })
    )
    const zeroRows = await fetchInstitutionalFromOfficial('6488', {
      startDate: '2026-06-12',
      endDate: '2026-06-12',
      market: 'otc',
    })
    expect(zeroRows[0]).toMatchObject({ foreign: 0, investment: 0, dealer: 0, total: 0 })
    expect(aggregateInstitutionalNet(zeroRows, 1)).toBe(0)
  })
})
