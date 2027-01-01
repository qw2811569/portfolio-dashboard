// @ts-check
import { describe, expect, it } from 'vitest'
import { summarizeTodayPnlCoverage } from '../../src/lib/dailyPnlAggregate.js'
import {
  buildIndustryAllocation,
  normalizeDailyPrintPayload,
  sumHoldingsMarketValue,
} from '../../src/lib/dailyPrintPayload.js'
import { buildStressTestSnapshot } from '../../src/lib/stressTestRuntime.js'

const INVALID_NUMERIC_INPUTS = ['—', '', true]

describe('formatted-number read guards across public entry points (Fix-10 Part C)', () => {
  it('dailyPrintPayload.sumHoldingsMarketValue reads comma-formatted holding.value', () => {
    const formatted = [{ code: '2330', value: '108,000' }]
    const plain = [{ code: '2330', value: 108000 }]

    expect(sumHoldingsMarketValue(formatted)).toBe(108000)
    expect(sumHoldingsMarketValue(formatted)).toBe(sumHoldingsMarketValue(plain))

    for (const bad of INVALID_NUMERIC_INPUTS) {
      expect(sumHoldingsMarketValue([{ code: '2330', value: bad }])).toBe(0)
    }
  })

  it('dailyPrintPayload.sumHoldingsMarketValue reads comma-formatted holding.price', () => {
    const formatted = [{ code: '2330', price: '1,080', qty: 100 }]
    const plain = [{ code: '2330', price: 1080, qty: 100 }]

    expect(sumHoldingsMarketValue(formatted)).toBe(108000)
    expect(sumHoldingsMarketValue(formatted)).toBe(sumHoldingsMarketValue(plain))

    for (const bad of INVALID_NUMERIC_INPUTS) {
      expect(sumHoldingsMarketValue([{ code: '2330', price: bad, qty: 100 }])).toBe(0)
    }
  })

  it('dailyPrintPayload.sumHoldingsMarketValue reads comma-formatted holding.qty', () => {
    const formatted = [{ code: '2330', price: 100, qty: '1,080' }]
    const plain = [{ code: '2330', price: 100, qty: 1080 }]

    expect(sumHoldingsMarketValue(formatted)).toBe(108000)
    expect(sumHoldingsMarketValue(formatted)).toBe(sumHoldingsMarketValue(plain))

    for (const bad of INVALID_NUMERIC_INPUTS) {
      expect(sumHoldingsMarketValue([{ code: '2330', price: 100, qty: bad }])).toBe(0)
    }
  })

  it('dailyPrintPayload.holdingMarketValue reads comma-formatted holding.value via buildIndustryAllocation and normalizeDailyPrintPayload', () => {
    const makeHoldings = (value) => [
      { code: '2330', name: '台積電', industry: '半導體', value, price: 100, qty: 1 },
    ]
    const formattedAlloc = buildIndustryAllocation(makeHoldings('108,000'), [], 108000)
    const plainAlloc = buildIndustryAllocation(makeHoldings(108000), [], 108000)

    expect(formattedAlloc[0]?.value).toBe(108000)
    expect(formattedAlloc).toEqual(plainAlloc)

    const formattedPayload = normalizeDailyPrintPayload({
      dailyReport: { id: 'fmt-val', date: '2026/05/08', changes: [] },
      holdings: makeHoldings('108,000'),
      totalVal: 108000,
    })
    const plainPayload = normalizeDailyPrintPayload({
      dailyReport: { id: 'fmt-val', date: '2026/05/08', changes: [] },
      holdings: makeHoldings(108000),
      totalVal: 108000,
    })
    expect(formattedPayload.industryAllocation[0]?.value).toBe(108000)
    expect(formattedPayload.industryAllocation).toEqual(plainPayload.industryAllocation)

    for (const bad of INVALID_NUMERIC_INPUTS) {
      const invalidAlloc = buildIndustryAllocation(
        [{ code: '2330', name: '台積電', industry: '半導體', value: bad, price: 0, qty: 0 }],
        [],
        108000
      )
      expect(invalidAlloc[0]?.value).toBeNull()
      expect(invalidAlloc[0]?.pricedCount).toBe(0)
    }
  })

  it('dailyPrintPayload.holdingMarketValue reads comma-formatted holding.price via buildIndustryAllocation and normalizeDailyPrintPayload', () => {
    const makeHoldings = (price) => [
      { code: '2330', name: '台積電', industry: '半導體', price, qty: 100 },
    ]
    const formattedAlloc = buildIndustryAllocation(makeHoldings('1,080'), [], 108000)
    const plainAlloc = buildIndustryAllocation(makeHoldings(1080), [], 108000)

    expect(formattedAlloc[0]?.value).toBe(108000)
    expect(formattedAlloc).toEqual(plainAlloc)

    const formattedPayload = normalizeDailyPrintPayload({
      dailyReport: { id: 'fmt-price', date: '2026/05/08', changes: [] },
      holdings: makeHoldings('1,080'),
      totalVal: 108000,
    })
    const plainPayload = normalizeDailyPrintPayload({
      dailyReport: { id: 'fmt-price', date: '2026/05/08', changes: [] },
      holdings: makeHoldings(1080),
      totalVal: 108000,
    })
    expect(formattedPayload.industryAllocation[0]?.value).toBe(108000)
    expect(formattedPayload.industryAllocation).toEqual(plainPayload.industryAllocation)

    for (const bad of INVALID_NUMERIC_INPUTS) {
      const invalidAlloc = buildIndustryAllocation(makeHoldings(bad), [], 108000)
      expect(invalidAlloc[0]?.value).toBeNull()
      expect(invalidAlloc[0]?.pricedCount).toBe(0)
    }
  })

  it('dailyPrintPayload.holdingMarketValue reads comma-formatted holding.qty via buildIndustryAllocation and normalizeDailyPrintPayload', () => {
    const makeHoldings = (qty) => [
      { code: '2330', name: '台積電', industry: '半導體', price: 100, qty },
    ]
    const formattedAlloc = buildIndustryAllocation(makeHoldings('1,080'), [], 108000)
    const plainAlloc = buildIndustryAllocation(makeHoldings(1080), [], 108000)

    expect(formattedAlloc[0]?.value).toBe(108000)
    expect(formattedAlloc).toEqual(plainAlloc)

    const formattedPayload = normalizeDailyPrintPayload({
      dailyReport: { id: 'fmt-qty', date: '2026/05/08', changes: [] },
      holdings: makeHoldings('1,080'),
      totalVal: 108000,
    })
    const plainPayload = normalizeDailyPrintPayload({
      dailyReport: { id: 'fmt-qty', date: '2026/05/08', changes: [] },
      holdings: makeHoldings(1080),
      totalVal: 108000,
    })
    expect(formattedPayload.industryAllocation[0]?.value).toBe(108000)
    expect(formattedPayload.industryAllocation).toEqual(plainPayload.industryAllocation)

    for (const bad of INVALID_NUMERIC_INPUTS) {
      const invalidAlloc = buildIndustryAllocation(makeHoldings(bad), [], 108000)
      expect(invalidAlloc[0]?.value).toBeNull()
      expect(invalidAlloc[0]?.pricedCount).toBe(0)
    }
  })

  it('dailyPnlAggregate.resolveRowExactTodayPnl reads comma-formatted rec.todayPnl via summarizeTodayPnlCoverage', () => {
    const formatted = summarizeTodayPnlCoverage([{ code: '2330', todayPnl: '1,080' }])
    const plain = summarizeTodayPnlCoverage([{ code: '2330', todayPnl: 1080 }])

    expect(formatted).toEqual({
      totalTodayPnl: 1080,
      pricedTodayPnlCount: 1,
      missingTodayPnlCount: 0,
    })
    expect(formatted).toEqual(plain)

    for (const bad of INVALID_NUMERIC_INPUTS) {
      expect(summarizeTodayPnlCoverage([{ code: '2330', todayPnl: bad }])).toEqual({
        totalTodayPnl: null,
        pricedTodayPnlCount: 0,
        missingTodayPnlCount: 1,
      })
    }
  })

  it('stressTestRuntime.buildStressTestSnapshot reads comma-formatted change.qty', () => {
    const runSnapshot = (qty) =>
      buildStressTestSnapshot({
        holdings: [{ code: '2330', name: '台積電', cost: 100, qty, price: 100, type: '股票' }],
        priceMap: { 2330: { price: 100, yesterday: 100, change: 0, changePct: 0 } },
        resolveHoldingPrice: (holding) => holding.price,
      })

    const formatted = runSnapshot('1,080')
    const plain = runSnapshot(1080)

    expect(formatted.totalValue).toBe(108000)
    expect(formatted.missingPriceCount).toBe(0)
    expect(formatted.totalValue).toBe(plain.totalValue)

    for (const bad of INVALID_NUMERIC_INPUTS) {
      const invalid = runSnapshot(bad)
      expect(invalid.totalValue).toBeNull()
      expect(invalid.missingPriceCount).toBe(0)
    }
  })
})
