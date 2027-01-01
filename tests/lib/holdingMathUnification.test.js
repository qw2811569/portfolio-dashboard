// @ts-check
import { describe, expect, it } from 'vitest'
import {
  calculateHoldingCostBasis,
  calculateHoldingMarketValue,
  calculateHoldingReturnPct,
  calculateHoldingUnrealizedPnl,
} from '../../src/lib/holdingMath.js'
import { aggregateHoldingMetrics } from '../../src/lib/holdingDisplayMetrics.js'
import { computePricePositionSummary } from '../../src/components/holdings/PricePositionBar.jsx'
import { mergeDailyQuoteIntoHolding } from '../../src/hooks/useDailyAnalysisWorkflow.js'
import { buildDailyChanges } from '../../src/lib/dailyAnalysisRuntime.js'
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

describe('PD-98 Rule 2: holding unrealized P&L canonicalization', () => {
  it('routes mergeDailyQuoteIntoHolding, buildDailyChanges, HoldingsAggregateOnlyPanel, and todayPriorityRanking through calculateHoldingUnrealizedPnl', () => {
    // Canonical unrounded
    expect(calculateHoldingUnrealizedPnl(10.4, 1, 10)).toBeCloseTo(0.4, 10)
    expect(calculateHoldingUnrealizedPnl(10.4, 1, 0)).toBeCloseTo(10.4, 10)
    expect(calculateHoldingUnrealizedPnl(10.4, 1, null)).toBeNull()
    expect(calculateHoldingUnrealizedPnl(10.4, null, 10)).toBe(0)
    expect(calculateHoldingUnrealizedPnl('1,080', '1,000', '1,000')).toBe(80000)
    expect(calculateHoldingUnrealizedPnl(0.45, 500, 0.4)).toBeCloseTo(25, 10)

    // mergeDailyQuoteIntoHolding
    const mergedZeroCost = mergeDailyQuoteIntoHolding(
      { code: '2330', qty: 1, cost: 0, price: 10 },
      { price: 10.4 }
    )
    expect(mergedZeroCost.pnl).toBe(10)
    const mergedMissingCost = mergeDailyQuoteIntoHolding(
      { code: '2330', qty: 1, cost: null, price: 10 },
      { price: 10.4 }
    )
    expect(mergedMissingCost.pnl).toBeNull()
    const mergedComma = mergeDailyQuoteIntoHolding(
      { code: '2330', qty: '1,080', cost: '1,000', price: 1000 },
      { price: '1,080' }
    )
    expect(mergedComma.pnl).toBe(86400)

    // buildDailyChanges
    const changes = buildDailyChanges({
      holdings: [
        { code: '2330', name: '台積電', qty: 1, cost: 10, price: 10, type: '股票' },
        { code: '2317', name: '鴻海', qty: 1, cost: 0, price: 10, type: '股票' },
        { code: '2454', name: '聯發科', qty: 1, cost: null, price: 10, type: '股票' },
        { code: '030001', name: '權證', qty: 500, cost: 0.4, price: 0.4, type: '權證' },
        { code: '2308', name: '台達電', qty: '1,080', cost: '1,000', price: 1000, type: '股票' },
      ],
      priceMap: {
        2330: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4 },
        2317: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4 },
        2454: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4 },
        '030001': { price: 0.45, yesterday: 0.4, change: 0.05, changePct: 12.5 },
        2308: { price: 1080, yesterday: 1000, change: 80, changePct: 8 },
      },
    })
    expect(changes.find((c) => c.code === '2330')?.totalPnl).toBe(0)
    expect(changes.find((c) => c.code === '2317')?.totalPnl).toBe(10)
    expect(changes.find((c) => c.code === '2454')?.totalPnl).toBeNull()
    expect(changes.find((c) => c.code === '030001')?.totalPnl).toBe(25)
    expect(changes.find((c) => c.code === '2308')?.totalPnl).toBe(86400)

    // HoldingsAggregateOnlyPanel sums unrounded unrealized P&L
    const agg = computeHoldingsAggregate([
      { code: '2330', qty: 1, cost: 10, price: 10.4 },
      { code: '2317', qty: 1, cost: 10, price: 10.4 },
      { code: '2454', qty: 1, cost: 10, price: 10.4 },
    ])
    expect(agg.totalPnl).toBeCloseTo(1.2, 10)

    // todayPriorityRanking stop-loss sortValue uses canonical unrealized P&L
    const ranked = rankTodayPriorities({
      holdings: [
        {
          code: '2330',
          name: '台積電',
          qty: '1,080',
          cost: 100,
          price: 80,
          dayQuote: { day: '2026-12-23', current: true, price: 80, change: -1 },
        },
      ],
      totalVal: 86400,
      todayDay: '2026-12-23',
    })
    expect(ranked.items[0]?.sortValue).toBe(21600)
  })
})

describe('PD-98 Rule 3: single-holding return pct canonicalization', () => {
  it('routes mergeDailyQuoteIntoHolding, buildDailyChanges, and PricePositionBar through calculateHoldingReturnPct', () => {
    // Canonical unrounded
    expect(calculateHoldingReturnPct(4, 1, 3)).toBeCloseTo(33.3333333333, 6)
    expect(calculateHoldingReturnPct(10.4, 1, 10)).toBeCloseTo(4, 10)
    expect(calculateHoldingReturnPct(10, 1, 0)).toBeNull()
    expect(calculateHoldingReturnPct(10, 1, null)).toBeNull()
    expect(calculateHoldingReturnPct(10, null, 10)).toBe(0)
    expect(calculateHoldingReturnPct('1,080', '1,000', '1,000')).toBeCloseTo(8, 10)
    expect(calculateHoldingReturnPct(0.45, 500, 0.4)).toBeCloseTo(12.5, 10)

    // mergeDailyQuoteIntoHolding rounds at write boundary to 2dp
    const merged = mergeDailyQuoteIntoHolding({ code: '2330', qty: 1, cost: 3, price: 3 }, { price: 4 })
    expect(merged.pct).toBe(33.33)
    expect(
      mergeDailyQuoteIntoHolding({ code: '2330', qty: 1, cost: 0, price: 3 }, { price: 4 }).pct
    ).toBeNull()
    expect(
      mergeDailyQuoteIntoHolding(
        { code: '2330', qty: '1,080', cost: '1,000', price: 1000 },
        { price: '1,080' }
      ).pct
    ).toBe(8)

    // buildDailyChanges rounds at saved-row boundary to 2dp
    const changes = buildDailyChanges({
      holdings: [
        { code: '2330', name: '台積電', qty: 1, cost: 3, price: 3, type: '股票' },
        { code: '2317', name: '鴻海', qty: 1, cost: 0, price: 3, type: '股票' },
        { code: '2454', name: '聯發科', qty: 1, cost: null, price: 3, type: '股票' },
        { code: '030001', name: '權證', qty: 500, cost: 0.4, price: 0.4, type: '權證' },
      ],
      priceMap: {
        2330: { price: 4, yesterday: 3.6, change: 0.4, changePct: 11.11 },
        2317: { price: 4, yesterday: 3.6, change: 0.4, changePct: 11.11 },
        2454: { price: 4, yesterday: 3.6, change: 0.4, changePct: 11.11 },
        '030001': { price: 0.45, yesterday: 0.4, change: 0.05, changePct: 12.5 },
      },
    })
    expect(changes.find((c) => c.code === '2330')?.totalPct).toBe(33.33)
    expect(changes.find((c) => c.code === '2317')?.totalPct).toBeNull()
    expect(changes.find((c) => c.code === '2454')?.totalPct).toBeNull()
    expect(changes.find((c) => c.code === '030001')?.totalPct).toBe(12.5)

    // PricePositionBar keeps unrounded gainPct and rounds only display copy
    const summary = computePricePositionSummary({ cost: 3, currentPrice: 4, targetPrice: null })
    expect(summary.gainPct).toBeCloseTo(33.3333333333, 6)
    expect(summary.text).toBe('+33.3% 超過成本')
    const commaSummary = computePricePositionSummary({
      cost: '1,000',
      currentPrice: '1,080',
      targetPrice: null,
    })
    expect(commaSummary.gainPct).toBeCloseTo(8, 10)
    expect(computePricePositionSummary({ cost: 0, currentPrice: 4, targetPrice: null }).gainPct).toBeNull()
  })
})

describe('PD-98 Rule 4: holding cost basis canonicalization', () => {
  it('routes HoldingsAggregateOnlyPanel cost basis through calculateHoldingCostBasis across boundaries', () => {
    expect(calculateHoldingCostBasis(10.4, 1)).toBeCloseTo(10.4, 10)
    expect(calculateHoldingCostBasis(0, 1000)).toBe(0)
    expect(calculateHoldingCostBasis(null, 1000)).toBe(0)
    expect(calculateHoldingCostBasis(100, null)).toBe(0)
    expect(calculateHoldingCostBasis('1,080', '1,000')).toBe(1080000)
    expect(calculateHoldingCostBasis(0.4, 500)).toBeCloseTo(200, 10)

    const agg = computeHoldingsAggregate([
      { code: '2330', qty: 1, cost: 10.4, price: 11 },
      { code: '2317', qty: '1,080', cost: '1,000', price: 1050 },
      { code: '2454', qty: 100, cost: 0, price: 10 }, // zero-cost excluded from return denominator
      { code: '2308', qty: 100, cost: null, price: 10 }, // missing-cost excluded
      { code: '030001', type: '權證', qty: 500, cost: 0.4, price: 0.5 },
    ])
    expect(agg.totalCost).toBeCloseTo(10.4 + 1080000 + 200, 10)
  })
})

describe('PD-98 Rule 5: portfolio return pct canonicalization', () => {
  it('routes HoldingsAggregateOnlyPanel cumulative return pct through aggregateHoldingMetrics across boundaries', () => {
    const rows = [
      { code: '2330', qty: 1, cost: 10, price: 10.4 },
      { code: '2317', qty: '1,080', cost: '1,000', price: '1,080' },
      { code: '2454', qty: 100, cost: 0, price: 50 }, // zero-cost excluded from return basis
      { code: '2308', qty: 100, cost: null, price: 50 }, // missing-cost excluded
      { code: '030001', type: '權證', qty: 500, cost: 0.4, price: 0.5 },
    ]
    const canonical = aggregateHoldingMetrics(rows)
    const panelAgg = computeHoldingsAggregate(rows)
    expect(panelAgg.totalReturnPct).toBeCloseTo(canonical.retPct ?? 0, 10)

    // Missing qty / all-zero-cost / empty stay null
    expect(computeHoldingsAggregate([{ code: '2330', qty: null, cost: 10, price: 12 }]).totalReturnPct).toBeNull()
    expect(computeHoldingsAggregate([{ code: '2330', qty: 10, cost: 0, price: 12 }]).totalReturnPct).toBeNull()
  })
})
