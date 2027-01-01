import { marginFields, marginGroups, marginPayload } from '../../fixtures/twse-margin.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  fetchMarginFromOfficial,
  fetchMarginWithFallback,
} from '../../../src/lib/dataAdapters/twseMarginAdapter.js'
import { aggregateMarginChangePct } from '../../../api/_lib/chips/aggregate.js'
import { _resetMarginCacheForTest } from '../../../api/_lib/twse-market-data.js'
import { _resetRetrySpacingForTest } from '../../../api/_lib/retry-with-backoff.js'

const originalFetch = global.fetch

function mockJsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
  }
}

async function flushMicrotasks(times = 8) {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve()
  }
}

describe('twseMarginAdapter', () => {
  beforeEach(() => {
    // The adapter now routes through fetchMarginTradingBalancesDeduped, whose
    // module-level 60s TTL cache would otherwise leak a date across tests.
    _resetMarginCacheForTest()
    _resetRetrySpacingForTest()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    global.fetch = originalFetch
    _resetMarginCacheForTest()
    _resetRetrySpacingForTest()
  })

  it('TWSE listed stock returns margin data with source=twse', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'OK',
        date: '20260511',
        tables: [
          { data: [['summary', 'ignored']] },
          {
            fields: marginFields,
            groups: marginGroups,
            data: [
              [
                '2330',
                '台積電',
                '1,000',
                '800',
                '50',
                '12,000',
                '12,150',
                '20,000',
                '300',
                '100',
                '10',
                '2,000',
                '2,190',
                '5,000',
                '200',
                '',
              ],
            ],
          },
        ],
      })
    )

    const rows = await fetchMarginFromOfficial('2330', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'listed',
    })

    expect(String(global.fetch.mock.calls[0][0])).toContain('/exchangeReport/MI_MARGN?')
    expect(rows).toEqual([
      expect.objectContaining({
        date: '2026-05-11',
        code: '2330',
        stock_id: '2330',
        stockName: '台積電',
        marginBuy: 1000,
        marginSell: 800,
        marginBalance: 12150,
        marginPrevBalance: 12000,
        shortBuy: 300,
        shortSell: 100,
        shortBalance: 2190,
        shortPrevBalance: 2000,
      }),
    ])
    expect(rows.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
  })

  it('TPEx OTC stock returns margin data with source=tpex', async () => {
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
                '8,000',
                '600',
                '400',
                '50',
                '8,150',
                '1,000,000',
                '12.3',
                '20,000',
                '900',
                '100',
                '300',
                '20',
                '1,080',
                '200,000',
                '8.8',
                '5,000',
                '200',
                '',
              ],
            ],
          },
        ],
      })
    )

    const rows = await fetchMarginFromOfficial('6488', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'otc',
    })

    expect(String(global.fetch.mock.calls[0][0])).toContain('/www/zh-tw/margin/balance')
    expect(rows).toEqual([
      expect.objectContaining({
        date: '2026-05-11',
        code: '6488',
        stock_id: '6488',
        marginBuy: 600,
        marginSell: 400,
        marginBalance: 8150,
        marginPrevBalance: 8000,
        shortBuy: 300,
        shortSell: 100,
        shortBalance: 1080,
        shortPrevBalance: 900,
      }),
    ])
    expect(rows.provenance).toMatchObject({ source: 'tpex', freshness: 'live' })
  })

  it('fallback to FinMind when TWSE returns empty', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'OK',
        date: '20260511',
        tables: [marginPayload('20260511', []).tables[0]],
      })
    )

    const rows = await fetchMarginWithFallback('2330', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'listed',
      fallbackFetcher: async () => [
        { date: '2026-05-10', marginBuy: 10, marginSell: 2, marginBalance: 100 },
      ],
    })

    expect(rows).toEqual([{ date: '2026-05-10', marginBuy: 10, marginSell: 2, marginBalance: 100 }])
    expect(rows.provenance).toMatchObject({
      source: 'finmind',
      fallbackReason: 'twse-failed',
    })
  })

  it('R34 regression: N stocks over the SAME date range fetch MI_MARGN once PER DATE, not per stock per date', async () => {
    // The exact root cause of the 2026-06-12 collect-chips 500: before dedup,
    // 3 stocks × 3 dates = 9 all-stock fetches; with singleflight + 60s TTL,
    // each date is fetched ONCE (3 total) and shared across stocks. At 29 stocks
    // this fan-out exhausted the 240s budget → margin timeouts → no snapshot.
    const fetchesByDate = {}
    const row = (code) => [
      code,
      `名${code}`,
      '1000',
      '800',
      '50',
      '12000',
      '12150',
      '20000',
      '300',
      '100',
      '10',
      '2000',
      '2190',
      '5000',
      '200',
      '',
    ]
    global.fetch = vi.fn(async (input) => {
      const date = String(input).match(/date=(\d{8})/)?.[1] || 'x'
      fetchesByDate[date] = (fetchesByDate[date] || 0) + 1
      return mockJsonResponse({
        ...marginPayload(date, [row('2330'), row('2454'), row('2317')]),
      })
    })

    const range = { startDate: '2026-05-11', endDate: '2026-05-13', market: 'listed' }
    // 3 different stocks asking for the same trailing range (sequential → TTL
    // cache shares each date's fetch; concurrent → singleflight does).
    for (const code of ['2330', '2454', '2317']) {
      await fetchMarginFromOfficial(code, range)
    }

    const dates = Object.keys(fetchesByDate)
    expect(dates.length).toBeGreaterThan(0)
    // Each calendar date fetched exactly ONCE total despite 3 stocks asking.
    for (const d of dates) expect(fetchesByDate[d]).toBe(1)
    // Total == number of dates, NOT dates × stocks (which would be 3×).
    const total = Object.values(fetchesByDate).reduce((a, b) => a + b, 0)
    expect(total).toBe(dates.length)
  })

  it('Round 5: listed range fan-out starts multiple MI_MARGN days before the first resolves', async () => {
    let releaseFetches
    const gate = new Promise((resolve) => {
      releaseFetches = resolve
    })
    const startedDates = []
    const row = [
      '2330',
      '台積電',
      '1000',
      '800',
      '50',
      '12000',
      '12150',
      '20000',
      '300',
      '100',
      '10',
      '2000',
      '2190',
      '5000',
      '200',
      '',
    ]
    global.fetch = vi.fn(async (input) => {
      const date = String(input).match(/date=(\d{8})/)?.[1] || ''
      startedDates.push(date)
      await gate
      return mockJsonResponse({
        ...marginPayload(date, [row]),
      })
    })

    const pending = fetchMarginFromOfficial('2330', {
      startDate: '2026-05-11',
      endDate: '2026-05-14',
      market: 'listed',
      retryProfile: 'range',
    })

    await flushMicrotasks()

    expect(startedDates).toHaveLength(4)

    releaseFetches()
    const rows = await pending
    expect(rows).toHaveLength(4)
    expect(rows.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
  })

  it('G1: TWSE and TPEx margin adapters preserve null for missing/blank/dash fields, parse "1,080" as 1080, and keep genuine 0', async () => {
    // TWSE listed: blank/'--' in buy/sell/repayment/offset stay null instead of turning into 0
    const twseRow = [
      '2330',
      '台積電',
      '--',
      '',
      '0',
      '1,000',
      '1,080',
      '--',
      '--',
      '0',
      '',
      '0',
      '0',
      '--',
      '--',
      '',
    ]
    global.fetch = vi.fn().mockResolvedValue(mockJsonResponse(marginPayload('20260612', [twseRow])))
    const listedRows = await fetchMarginFromOfficial('2330', {
      startDate: '2026-06-12',
      endDate: '2026-06-12',
      market: 'listed',
    })
    expect(listedRows[0]).toMatchObject({
      marginBuy: null,
      marginSell: null,
      marginCashRepayment: 0,
      marginPrevBalance: 1000,
      marginBalance: 1080,
      marginLimit: null,
      shortBuy: null,
      shortSell: 0,
      shortStockRepayment: null,
      shortBalance: 0,
      shortLimit: null,
      offset: null,
    })

    // TPEx OTC: undefined, null, '', '—', '--' all become null; '1,080' -> 1080; '0' -> 0
    for (const token of [undefined, null, '', '—', '--']) {
      const tpexRow = [
        '6488',
        '環球晶',
        '1,000',
        token,
        '0',
        token,
        token,
        token,
        token,
        '1,080',
        '0',
        token,
        '1,080',
        token,
        '0',
        token,
        token,
        token,
        token,
        '',
      ]
      global.fetch = vi.fn().mockResolvedValue(
        mockJsonResponse({
          stat: 'ok',
          tables: [{ date: '115/06/12', data: [tpexRow] }],
        })
      )
      const otcRows = await fetchMarginFromOfficial('6488', {
        startDate: '2026-06-12',
        endDate: '2026-06-12',
        market: 'otc',
      })
      expect(otcRows[0], `token=${String(token)}`).toMatchObject({
        marginPrevBalance: 1000,
        marginBuy: null,
        marginSell: 0,
        marginCashRepayment: null,
        marginBalance: null,
        marginLimit: 1080,
        shortPrevBalance: 0,
        shortSell: null,
        shortBuy: 1080,
        shortBalance: 0,
        offset: null,
      })
      expect(
        aggregateMarginChangePct(
          [otcRows[0], { date: '2026-06-11', marginBalance: 1000 }],
          2
        ),
        `token=${String(token)}`
      ).toBeNull()
    }
  })
})
