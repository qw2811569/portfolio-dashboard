import { describe, expect, it } from 'vitest'
import {
  formatLeftOutNote,
  formatQuoteCoverage,
  hydrateLegacyPriceCache,
  isQuoteProvenClose,
  quoteDayWord,
  readDayValuation,
  readHoldingPriceDays,
  stampQuoteDays,
} from '../../src/lib/dayValuation.js'

const DAY = '2026-12-22'
const EARLIER = '2026-12-19'

// Twenty made-up rows: 17 stocks quoted today, 3 warrants without a quote for the day.
const stocks = Array.from({ length: 17 }, (_, index) => ({
  code: String(1101 + index),
  name: `測試股${index + 1}`,
  qty: 100,
  cost: 10,
  price: 12,
}))
const warrants = ['030001', '030002', '030003'].map((code) => ({
  code,
  name: `測試權證${code}`,
  type: '權證',
  qty: 1000,
  cost: 2,
  price: 5,
}))
const holdings = [...stocks, ...warrants]
const freshQuotes = (asOf) =>
  Object.fromEntries(
    stocks.map((row) => [
      row.code,
      { price: 12, yesterday: 11, change: 1, changePct: 9.09, ...(asOf ? { asOf } : {}) },
    ])
  )

describe('readDayValuation', () => {
  it('totals only the holdings quoted for the day and counts the three left out', () => {
    const result = readDayValuation(holdings, { marketDate: DAY, prices: freshQuotes(DAY) })

    expect(result).toMatchObject({
      day: DAY,
      quotableCount: 20,
      quotedCount: 17,
      leftOutCount: 3,
      missingPriceCount: 3,
      // 17 x 100 shares x 12, not the extra 15,000 from the stored warrant prices
      totalValue: 20400,
      totalPnl: 3400,
    })
    expect(result.costBasis).toBe(17000)
    expect(result.totalRetPct).toBeCloseTo(20, 5)
    expect(result.leftOut.map((row) => row.code)).toEqual(['030001', '030002', '030003'])
    expect(result.today).toMatchObject({
      expectedCount: 20,
      coveredCount: 17,
      isFullyCovered: false,
      todayTotalPnl: 1700,
    })
    expect(result.today.todayRetPct).toBeCloseTo(9.0909, 3)
  })

  it('leaves out a quote carried over from an earlier session under the new package date', () => {
    const carried = Object.fromEntries(
      warrants.map((row) => [row.code, { price: 5, yesterday: 4, change: 1, asOf: EARLIER }])
    )
    const result = readDayValuation(holdings, {
      marketDate: DAY,
      prices: { ...carried, ...freshQuotes(DAY) },
    })
    expect(result).toMatchObject({ quotedCount: 17, leftOutCount: 3, totalValue: 20400 })
    expect(result.today.todayTotalPnl).toBe(1700)
  })

  it('treats an undated quote as carried over once the package carries days', () => {
    const undated = { [warrants[0].code]: { price: 5, yesterday: 4, change: 1 } }
    const result = readDayValuation(holdings, {
      marketDate: DAY,
      prices: { ...undated, ...freshQuotes(DAY) },
    })
    expect(result.leftOutCount).toBe(3)
  })

  it('reads packages saved before quotes carried a day', () => {
    const quotes = Object.fromEntries(
      holdings.map((row) => [row.code, { price: row.price, yesterday: 4, change: 1 }])
    )
    const cache = {
      marketDate: DAY,
      prices: quotes,
      eventQuotes: { [warrants[0].code]: [{ price: 5, asOf: EARLIER }] },
    }
    const sync = { status: 'partial', failedCodes: ['030002'], unquotedCodes: ['030003'] }
    expect(readDayValuation(holdings, cache, sync).leftOut.map((row) => row.code)).toEqual([
      '030001',
      '030002',
      '030003',
    ])
    // A whole failed sync says nothing new about the package that was kept.
    const failed = { status: 'failed', failedCodes: holdings.map((row) => row.code) }
    expect(readDayValuation(stocks, cache, failed).leftOutCount).toBe(0)
  })

  it("does not take yesterday's reference price of an untraded warrant as today's quote", () => {
    const reference = { price: 5, yesterday: 5, change: null, changePct: null, asOf: DAY }
    const result = readDayValuation(holdings, {
      marketDate: DAY,
      prices: { ...freshQuotes(DAY), [warrants[0].code]: reference },
    })
    expect(result).toMatchObject({ quotedCount: 17, leftOutCount: 3, totalValue: 20400 })
  })

  it('counts a day quote without a previous close in the value but not in the day P&L', () => {
    const prices = {
      ...freshQuotes(DAY),
      [warrants[0].code]: { price: 5, yesterday: null, change: null, asOf: DAY },
    }
    const result = readDayValuation(holdings, { marketDate: DAY, prices })
    expect(result).toMatchObject({ quotedCount: 18, leftOutCount: 2, totalValue: 25400 })
    expect(result.today).toMatchObject({ coveredCount: 17, todayTotalPnl: 1700 })
  })

  it('returns unknown totals, not zero and not stored prices, when nothing is quoted', () => {
    const result = readDayValuation(holdings, null)
    expect(result).toMatchObject({
      quotedCount: 0,
      leftOutCount: 20,
      totalValue: null,
      totalPnl: null,
      totalRetPct: null,
    })
    expect(result.today).toMatchObject({ todayTotalPnl: null, todayRetPct: null, isStale: true })
  })

  it('keeps cash in the value and out of the quote count, and ignores closed rows', () => {
    const cash = { code: 'CASH', name: '現金', type: '現金', qty: 1, cost: 5000, price: 5000 }
    const closed = { code: '1201', qty: 0, cost: 10, price: 12 }
    const result = readDayValuation([...stocks, cash, closed], {
      marketDate: DAY,
      prices: freshQuotes(DAY),
    })
    expect(result).toMatchObject({ quotableCount: 17, quotedCount: 17, totalValue: 25400 })
    expect(result.today.isFullyCovered).toBe(true)
  })

  it('does not turn cash into a 0 P&L when no other holding has a quote', () => {
    const cash = { code: 'CASH', name: '現金', type: '現金', qty: 1, cost: 5000, price: 5000 }
    expect(readDayValuation([stocks[0], cash], null)).toMatchObject({
      quotedCount: 0,
      leftOutCount: 1,
      totalValue: 5000,
      totalPnl: null,
      totalRetPct: null,
    })
    // Cash alone leaves nothing out: its P&L really is 0.
    expect(readDayValuation([cash], null)).toMatchObject({ leftOutCount: 0, totalPnl: 0 })
  })

  it('returns an honest empty result for an empty portfolio', () => {
    const result = readDayValuation([], { marketDate: DAY, prices: freshQuotes(DAY) })
    expect(result).toMatchObject({ quotableCount: 0, totalValue: 0, totalRetPct: null })
    expect(result.today).toMatchObject({ todayTotalPnl: null, isStale: false })
  })
})

describe('stampQuoteDays', () => {
  it('writes the day of the row that supplied the price', () => {
    const quotes = { 2330: { price: 100 }, 2317: { price: 50 }, 2454: { price: 70 } }
    expect(
      stampQuoteDays(
        quotes,
        [{ 2330: { price: 100, asOf: DAY }, 2454: { price: 70, asOf: null } }, {}],
        EARLIER
      )
    ).toEqual({
      2330: { price: 100, asOf: DAY },
      2317: { price: 50, asOf: EARLIER },
      2454: { price: 70 },
    })
  })

  it('does not stamp a session day onto a y-only reference quote', () => {
    const quotes = {
      2330: { price: 100, yesterday: 95, change: 5 },
      2317: { price: 50, yesterday: 50, change: null },
      2454: { price: 70, yesterday: 70, change: null },
    }
    expect(
      stampQuoteDays(
        quotes,
        [
          {
            2330: { price: 100, asOf: DAY, priceKind: 'intraday' },
            2317: { price: 50, asOf: DAY, priceKind: 'reference' },
          },
        ],
        DAY
      )
    ).toEqual({
      2330: { price: 100, yesterday: 95, change: 5, asOf: DAY },
      2317: { price: 50, yesterday: 50, change: null },
      2454: { price: 70, yesterday: 70, change: null },
    })
  })
})

describe('readHoldingPriceDays', () => {
  it('gives a stale row its own day and never the package day', () => {
    const cache = {
      marketDate: DAY,
      prices: {
        1101: { price: 12, asOf: DAY },
        '030001': { price: 5, asOf: EARLIER },
        1102: { price: 99, asOf: DAY },
      },
    }
    const days = readHoldingPriceDays(holdings, cache)
    expect(days.get('1101')).toBe(DAY)
    expect(days.get('030001')).toBe(EARLIER)
    expect(days.get('1102')).toBe(null)
  })
})

describe('copy', () => {
  it('states coverage and the left-out count, or nothing', () => {
    expect(formatQuoteCoverage(17, 20)).toBe('17/20 檔有報價')
    expect(formatQuoteCoverage(0, 0)).toBe('')
    expect(formatLeftOutNote(3)).toBe('3 檔沒有當天報價，沒算在裡面')
    expect(formatLeftOutNote(0)).toBe('')
  })
})

describe('hydrateLegacyPriceCache', () => {
  it('is idempotent even when called a second time without sync', () => {
    const cache = {
      marketDate: '20261224',
      syncedAt: '2026-12-24T05:41:30.000Z',
      prices: {
        9901: { price: 960, yesterday: 950, change: 10 },
        '099901': { price: 1.8, yesterday: 1.8, change: null },
      },
      eventQuotes: {
        9901: [{ code: '9901', price: 960, asOf: '2026-12-24' }],
        '099901': [{ code: '099901', price: 1.8, asOf: '2026-12-23' }],
      },
    }
    const sync = { status: 'success', failedCodes: [] }
    const once = hydrateLegacyPriceCache(cache, sync)
    expect(once.prices['9901']).toMatchObject({
      asOf: '2026-12-24',
      fetchedAt: '2026-12-24T05:41:30.000Z',
    })
    expect(once.prices['099901'].asOf).toBe('2026-12-23')
    expect(once.prices['099901'].fetchedAt).toBeUndefined()
    expect(hydrateLegacyPriceCache(once, sync)).toEqual(once)
    expect(hydrateLegacyPriceCache(once, null)).toEqual(once)
  })

  it('marks failed legacy quotes unconfirmed without asOf or fetchedAt (big-deg shape)', () => {
    const cache = {
      marketDate: '20261224',
      syncedAt: '2026-12-24T05:40:00.000Z',
      prices: {
        9901: { price: 960, yesterday: 950, change: 10 },
        '099901': { price: 1.89, yesterday: 1.8, change: 0.09 },
      },
      eventQuotes: { 9901: [{ code: '9901', price: 960, asOf: '2026-12-24' }] },
    }
    const sync = { status: 'partial', failedCodes: ['099901'] }
    const hydrated = hydrateLegacyPriceCache(cache, sync)
    expect(hydrated.prices['099901'].unconfirmed).toBe(true)
    expect(hydrated.prices['099901'].asOf).toBeUndefined()
    expect(hydrated.prices['099901'].fetchedAt).toBeUndefined()
    expect(isQuoteProvenClose(hydrated.prices['099901'], '2026-12-24', hydrated)).toBe(false)
  })

  it('marks orphan quotes unconfirmed after a failed whole-batch sync (st-g2 shape)', () => {
    const cache = {
      marketDate: '20261224',
      syncedAt: '2026-12-24T05:40:00.000Z',
      prices: {
        9901: { price: 960, yesterday: 950, change: 10 },
        9902: { price: 207.9, yesterday: 198, change: 9.9 },
      },
      eventQuotes: { 9901: [{ code: '9901', price: 960, asOf: '2026-12-24' }] },
    }
    const sync = { status: 'failed', failedCodes: ['9901', '9902'] }
    const hydrated = hydrateLegacyPriceCache(cache, sync)
    expect(hydrated.prices['9901'].asOf).toBe('2026-12-24')
    expect(hydrated.prices['9902'].unconfirmed).toBe(true)
    expect(hydrated.prices['9902'].asOf).toBeUndefined()
  })

  it('leaves completely undated and untimestamped caches untouched', () => {
    const cache = { prices: { 2330: { price: 600 }, 2382: { price: 1500 } } }
    expect(hydrateLegacyPriceCache(cache, null)).toBe(cache)
  })

  it('leaves undated reference-only quotes undated when eventQuotes has no matching price', () => {
    const cases = [
      { eventQuotes: { '030001': [{ code: '030001', price: 0.85, asOf: '2026-12-24' }] } },
      { eventQuotes: {} },
    ]
    for (const extra of cases) {
      const cache = {
        marketDate: '2026-12-28',
        syncedAt: '2026-12-28T06:00:00.000Z',
        prices: { '030001': { price: 0.9, yesterday: 0.9, change: null } },
        ...extra,
      }
      const hydrated = hydrateLegacyPriceCache(cache, { status: 'success', failedCodes: [] })
      expect(hydrated.prices['030001'].asOf).toBeUndefined()
      expect(
        readHoldingPriceDays([{ code: '030001', price: 0.9, qty: 1000 }], cache, {
          status: 'success',
          failedCodes: [],
        }).get('030001')
      ).toBeNull()
    }
  })
})

describe('isQuoteProvenClose', () => {
  it('accepts official/twse-close sources and post-close reads, rejects intraday reads', () => {
    expect(isQuoteProvenClose({ price: 2, source: 'official' }, DAY)).toBe(true)
    expect(isQuoteProvenClose({ price: 2, source: 'twse-close' }, DAY)).toBe(true)
    expect(
      isQuoteProvenClose({ price: 2, source: 'twse', fetchedAt: `${DAY}T13:35:00+08:00` }, DAY)
    ).toBe(true)
    expect(
      isQuoteProvenClose({ price: 2, source: 'twse', fetchedAt: `${DAY}T10:00:00+08:00` }, DAY)
    ).toBe(false)
    expect(isQuoteProvenClose({ price: 2 }, DAY, { syncedAt: `${DAY}T10:00:00+08:00` })).toBe(false)
    expect(isQuoteProvenClose({ price: 2 }, DAY, { syncedAt: `${DAY}T13:35:00+08:00` })).toBe(true)
  })

  it('uses explicit 13:35 cutoff across 13:29:59, 13:30:00, 13:34:59, and 13:35:00 (D4)', () => {
    expect(
      isQuoteProvenClose({ price: 2, source: 'twse', fetchedAt: `${DAY}T13:29:59+08:00` }, DAY)
    ).toBe(false)
    expect(
      isQuoteProvenClose({ price: 2, source: 'twse', fetchedAt: `${DAY}T13:30:00+08:00` }, DAY)
    ).toBe(false)
    expect(
      isQuoteProvenClose({ price: 2, source: 'twse', fetchedAt: `${DAY}T13:34:59+08:00` }, DAY)
    ).toBe(false)
    expect(
      isQuoteProvenClose({ price: 2, source: 'twse', fetchedAt: `${DAY}T13:35:00+08:00` }, DAY)
    ).toBe(true)
  })

  it('uses explicit market clock to mark intraday before 13:35 and expire it after close or next day', () => {
    const cache = {
      marketDate: '2026-12-28',
      syncedAt: '2026-12-28T10:00:00+08:00',
      prices: {
        2330: {
          price: 980,
          yesterday: 960,
          change: 20,
          asOf: '2026-12-28',
          fetchedAt: '2026-12-28T10:00:00+08:00',
          source: 'twse',
        },
      },
    }
    const row = [{ code: '2330', qty: 1000, cost: 500, price: 980 }]
    expect(
      readDayValuation(row, cache, null, { marketDate: '2026-12-28', minutes: 600 })
    ).toMatchObject({ day: '2026-12-28', quotedCount: 1, isIntraday: true, totalValue: 980000 })
    expect(
      readDayValuation(row, cache, null, { marketDate: '2026-12-28', minutes: 814 })
    ).toMatchObject({ day: '2026-12-28', quotedCount: 1, isIntraday: true, totalValue: 980000 })
    expect(
      readDayValuation(row, cache, null, { marketDate: '2026-12-28', minutes: 815 })
    ).toMatchObject({ day: '2026-12-28', quotedCount: 0, isIntraday: false, totalValue: null })
    expect(
      readDayValuation(row, cache, null, { marketDate: '2026-12-29', minutes: 527 })
    ).toMatchObject({ day: '2026-12-28', quotedCount: 0, isIntraday: false, totalValue: null })
  })
})

describe('quoteDayWord', () => {
  it('uses the today word only for quotes from today', () => {
    expect(quoteDayWord('2026-12-25', '今天', '2026-12-25')).toBe('今天')
    expect(quoteDayWord('2026/12/25', '本日', '2026-12-25')).toBe('本日')
    expect(quoteDayWord('2026-12-24', '今天', '2026-12-25')).toBe('12/24 ')
    expect(quoteDayWord(null, '今天', '2026-12-25')).toBe('當天')
  })
})
