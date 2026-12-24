// @ts-check
import { describe, expect, it } from 'vitest'
import { normalizeMarketPriceCache } from '../../src/lib/market.js'
import {
  formatQuoteCoverage,
  summarizeDayValuation,
  tagDayQuotes,
} from '../../src/lib/dayValuation.js'

describe('PD-70 item #9 · empty-string cached change is missing, not zero', () => {
  it('treats empty-string change and changePct as null while keeping numeric 0 and formatted prices', () => {
    const rawCache = {
      marketDate: '2026-12-23',
      syncedAt: '2026-12-23T06:00:00.000Z',
      prices: {
        9901: {
          price: '1,000',
          yesterday: '995',
          change: 5,
          changePct: 0.5,
          asOf: '2026-12-23',
          fetchedAt: '2026-12-23T06:00:00.000Z',
        },
        9902: {
          price: 200,
          yesterday: 198,
          change: 2,
          changePct: 1.01,
          asOf: '2026-12-23',
          fetchedAt: '2026-12-23T06:00:00.000Z',
        },
        9903: {
          price: 300,
          yesterday: 301,
          change: -1,
          changePct: -0.33,
          asOf: '2026-12-23',
          fetchedAt: '2026-12-23T06:00:00.000Z',
        },
        9904: {
          price: 400,
          yesterday: 400,
          change: 0,
          changePct: 0,
          asOf: '2026-12-23',
          fetchedAt: '2026-12-23T06:00:00.000Z',
        },
        9905: {
          price: 500,
          yesterday: 495,
          change: '',
          changePct: '',
          asOf: '2026-12-23',
          fetchedAt: '2026-12-23T06:00:00.000Z',
        },
      },
    }

    const normalized = normalizeMarketPriceCache(rawCache)
    expect(normalized?.prices['9901'].price).toBe(1000)
    expect(normalized?.prices['9904']).toMatchObject({ change: 0, changePct: 0 })
    expect(normalized?.prices['9905']).toMatchObject({ change: null, changePct: null })

    const holdings = ['9901', '9902', '9903', '9904', '9905'].map((code, idx) => ({
      code,
      name: `測試${idx + 1}`,
      qty: 100,
      cost: 90,
    }))
    const valuation = summarizeDayValuation(tagDayQuotes(holdings, normalized))
    expect(valuation.today.coveredCount).toBe(4)
    expect(valuation.today.expectedCount).toBe(5)
    expect(formatQuoteCoverage(valuation.today.coveredCount, valuation.today.expectedCount)).toBe(
      '4/5 檔有報價'
    )
    expect(valuation.today.todayTotalPnl).toBe(600)
  })
})
