// @ts-check
import { describe, expect, it } from 'vitest'
import { calculateHoldingMarketValue } from '../../src/lib/holdingMath.js'
import { mergeDailyQuoteIntoHolding } from '../../src/hooks/useDailyAnalysisWorkflow.js'
import { buildStressTestSnapshot } from '../../src/lib/stressTestRuntime.js'
import { computeHoldingsAggregate } from '../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'
import {
  buildDailyPrintPayload,
  buildIndustryAllocation,
  pickTopHolding,
  sumHoldingsMarketValue,
} from '../../src/lib/dailyPrintPayload.js'
import { rankTodayPriorities } from '../../src/lib/todayPriorityRanking.js'

describe('PD-98 Rule 1: holding market value canonicalization', () => {
  it('sums unrounded leg values in stressTestRuntime before rounding totalValue', () => {
    // 3 legs of 1 share at 10.4 -> old code rounded each to 10 (sum 30); unrounded sum is 31.2 -> 31
    const snapshot = buildStressTestSnapshot({
      holdings: [
        { code: '2330', name: '台積電', qty: 1, cost: 10, price: 10.4, type: '股票' },
        { code: '2317', name: '鴻海', qty: 1, cost: 10, price: 10.4, type: '股票' },
        { code: '2454', name: '聯發科', qty: 1, cost: 10, price: 10.4, type: '股票' },
      ],
      priceMap: {
        2330: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4 },
        2317: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4 },
        2454: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4 },
      },
      resolveHoldingPrice: (h) => h.price,
      getHoldingUnrealizedPnl: () => 0.4,
      getHoldingReturnPct: () => 4,
    })
    expect(snapshot.totalValue).toBe(31)
  })

  it('handles boundaries: 1 share, 0.4 price, cost 0, missing qty/cost, "1,080", warrant across callers', () => {
    // Canonical unrounded
    expect(calculateHoldingMarketValue(10.4, 1)).toBeCloseTo(10.4, 10)
    expect(calculateHoldingMarketValue('1,080', '1,000')).toBe(1080000)
    expect(calculateHoldingMarketValue(0.4, 500)).toBeCloseTo(200, 10) // warrant non-1000 qty
    expect(calculateHoldingMarketValue(100, null)).toBe(0)

    // mergeDailyQuoteIntoHolding (persisted holding rounds at write boundary)
    const mergedOne = mergeDailyQuoteIntoHolding(
      { code: '2330', qty: 1, cost: 0, price: 10 },
      { price: 10.4 }
    )
    expect(mergedOne.value).toBe(10)
    const mergedComma = mergeDailyQuoteIntoHolding(
      { code: '2330', qty: '1,080', cost: null, price: 10 },
      { price: '1,080' }
    )
    expect(mergedComma.value).toBe(1166400)
    expect(mergedComma.pnl).toBeNull()

    // HoldingsAggregateOnlyPanel preserves explicit value and sums unrounded derived value
    const agg = computeHoldingsAggregate([
      { code: '2330', qty: 1, cost: 0, price: 10.4 },
      { code: '2317', qty: '1,080', cost: null, price: 10 },
      { code: '2454', qty: 10, cost: 100, price: 200, value: 0, pnl: -1000 },
      { code: '030001', type: '權證', qty: 500, cost: 0.3, price: 0.4 },
    ])
    expect(agg.totalValue).toBeCloseTo(10.4 + 10800 + 0 + 200, 10)

    // dailyPrintPayload: sumHoldingsMarketValue, pickTopHolding, buildIndustryAllocation, reportOnlyHoldings
    expect(
      sumHoldingsMarketValue([
        { code: '2330', qty: 1, price: 10.4 },
        { code: '2317', qty: '1,080', price: 10 },
        { code: '2454', qty: 5, price: 100, value: 999 }, // explicit value wins
      ])
    ).toBeCloseTo(10.4 + 10800 + 999, 10)

    const top = pickTopHolding(
      [
        {
          code: '2330',
          name: '台積電',
          qty: '1,080',
          price: 10,
          dayQuote: { current: true, price: 10.4 },
        },
        { code: '2317', name: '鴻海', qty: 1, price: 10.4 },
      ],
      11242.4
    )
    expect(top?.code).toBe('2330')
    expect(top?.value).toBeCloseTo(11232, 10)

    const alloc = buildIndustryAllocation(
      [{ code: '2330', industry: '半導體', qty: 1, price: 10.4 }],
      [],
      10.4
    )
    expect(alloc[0]?.value).toBeCloseTo(10.4, 10)

    const payload = buildDailyPrintPayload({
      dailyReport: {
        id: 'r1',
        date: '2026/12/23',
        marketDate: '2026-12-23',
        reportFormat: 'fixed',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        totalTodayPnl: 1,
        pricedTodayPnlCount: 1,
        missingTodayPnlCount: 0,
        changes: [{ code: '2330', name: '台積電', qty: 1, price: 10.4, change: 0.4, todayPnl: 0 }],
        fixedMarketNote: {
          schemaVersion: 1,
          kind: 'closing',
          dataDate: '2026-12-23',
          complianceMode: 'retail',
          blocks: [
            {
              id: 'stats',
              type: 'stats',
              items: [
                { key: 'dayPnl', value: '+1', rawValue: 1, rawPct: 4 },
                { key: 'marketValue', value: '10', rawValue: 10.4 },
              ],
            },
          ],
        },
      },
      holdings: [],
    })
    expect(payload.topHolding?.value).toBeCloseTo(10.4, 10)

    // todayPriorityRanking position weight uses canonical calculateHoldingMarketValue
    const ranked = rankTodayPriorities({
      holdings: [
        {
          code: '2330',
          name: '台積電',
          qty: '1,080',
          cost: 100,
          price: 10.4,
          dayQuote: { day: '2026-12-23', current: true, price: 10.4, change: -1 },
        },
      ],
      totalVal: 11232,
      todayDay: '2026-12-23',
    })
    expect(ranked.items[0]?.weight).toBeCloseTo(1, 5)
  })
})
