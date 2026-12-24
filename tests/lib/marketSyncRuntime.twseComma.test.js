// @ts-check
import { describe, expect, it } from 'vitest'
import { extractBestPrice, extractYesterday } from '../../src/lib/market.js'
import {
  extractPreviousSessionCloseFromTwsePayload,
  extractQuotesFromTwsePayload,
} from '../../src/lib/marketSyncRuntime.js'
import { summarizeDayValuation, tagDayQuotes } from '../../src/lib/dayValuation.js'
import { buildMarketContextFromIndexData } from '../../src/lib/dailyAnalysisRuntime.js'

describe('PD-70 item #10 · TWSE MIS comma-formatted prices & yesterday close', () => {
  it('parses comma-formatted z and y values without truncating at the comma', () => {
    expect(extractBestPrice({ z: '1,000.0000', y: '980.0000' })).toBe(1000)
    expect(extractYesterday({ y: '1,000.0000' })).toBe(1000)

    const extracted = extractQuotesFromTwsePayload(
      {
        msgArray: [
          { c: '9901', n: '測試甲', d: '20261223', z: '1,000.0000', y: '980.0000' },
          { c: '9902', n: '測試乙', d: '20261223', z: '990.0000', y: '1,000.0000' },
          { c: '9903', n: '測試丙', d: '20261223', z: '-', y: '1,000.0000' },
        ],
      },
      { extractBestPrice, extractYesterday, includeEvidence: true }
    )

    expect(extracted.quotes['9901']).toMatchObject({ price: 1000, yesterday: 980, change: 20 })
    expect(extracted.quotes['9902']).toMatchObject({ price: 990, yesterday: 1000, change: -10 })
    expect(extracted.quotes['9903']).toMatchObject({ price: 1000, yesterday: 1000, change: null })
    expect(extracted.priceRows?.['9901']).toMatchObject({ price: 1000, priceKind: 'intraday' })
    expect(extracted.priceRows?.['9903']).toMatchObject({ price: 1000, priceKind: 'reference' })

    const valuation = summarizeDayValuation(
      tagDayQuotes(
        [
          { code: '9901', name: '測試甲', qty: 1000, cost: 900 },
          { code: '9902', name: '測試乙', qty: 1000, cost: 1000 },
        ],
        {
          marketDate: '2026-12-23',
          syncedAt: '2026-12-23T06:00:00.000Z',
          prices: {
            9901: {
              ...extracted.quotes['9901'],
              asOf: '2026-12-23',
              fetchedAt: '2026-12-23T06:00:00.000Z',
            },
            9902: {
              ...extracted.quotes['9902'],
              asOf: '2026-12-23',
              fetchedAt: '2026-12-23T06:00:00.000Z',
            },
          },
        }
      )
    )
    expect(valuation.totalPnl).toBe(90000)
    expect(valuation.today.todayTotalPnl).toBe(10000)
  })

  it('parses comma-formatted prices in extractPreviousSessionCloseFromTwsePayload and index context', () => {
    const prev = extractPreviousSessionCloseFromTwsePayload(
      {
        msgArray: [
          { c: '9901', n: '測試甲', d: '20261223', z: '1,000.0000', y: '980.0000' },
          { c: '9902', n: '測試乙', d: '20261224', z: '1,010.0000', y: '1,000.0000' },
        ],
      },
      { codes: ['9901', '9902'], targetSession: '2026-12-23' }
    )
    expect(prev['9901']).toMatchObject({ price: 1000, yesterday: 980, change: 20 })
    expect(prev['9902']).toMatchObject({ price: 1000, yesterday: null, change: null })

    const indexText = buildMarketContextFromIndexData({
      msgArray: [{ n: '發行量加權股價指數', z: '22,000.00', y: '21,800.00' }],
    })
    expect(indexText).toContain('22000.00')
    expect(indexText).toContain('+0.92%')
  })
})
