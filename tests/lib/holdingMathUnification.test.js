// @ts-check
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  calculateHoldingCostBasis,
  calculateHoldingMarketValue,
  calculateHoldingReturnPct,
  calculateHoldingUnrealizedPnl,
  calculateReturnPctFromPnlAndCost,
  calculateUnrealizedPnlFromValueAndCost,
  roundReturnPct,
} from '../../src/lib/holdingMath.js'
import { aggregateHoldingMetrics } from '../../src/lib/holdingDisplayMetrics.js'
import { computePricePositionSummary } from '../../src/components/holdings/PricePositionBar.jsx'
import { resolveDrawerPositionMetrics } from '../../src/components/holdings/HoldingDetailPane.jsx'
import { mergeDailyQuoteIntoHolding } from '../../src/hooks/useDailyAnalysisWorkflow.js'
import {
  buildAnalysisDossiers,
  buildConcentrationRiskContext,
  buildDailyChanges,
} from '../../src/lib/dailyAnalysisRuntime.js'
import { buildStressTestSnapshot } from '../../src/lib/stressTestRuntime.js'
import {
  HoldingsAggregateOnlyPanel,
  computeHoldingsAggregate,
} from '../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'
import {
  buildIndustryAllocation,
  buildRollCallGroupTotals,
  buildRollCallRows,
  buildThemeSections,
  normalizeDailyPrintPayload,
  pickTopHolding,
  sumHoldingsMarketValue,
} from '../../src/lib/dailyPrintPayload.js'
import {
  buildQuoteDayReport,
  calculateChangePctFromPriceAndChange,
  calculateHoldingDayPnl,
  summarizeDayValuation,
  tagDayQuotes,
} from '../../src/lib/dayValuation.js'
import {
  pairDailyChanges,
  readReportTodayPnl,
  resolveRowExactTodayPnl,
  summarizeTodayPnlCoverage,
  withTodayPnlCoverage,
} from '../../src/lib/dailyPnlAggregate.js'
import {
  buildFixedClosingChanges,
  buildFixedClosingContentFingerprint,
  buildFixedClosingReport,
  compareFixedClosingReports,
} from '../../src/lib/fixedClosingReport.js'
import { buildFixedMarketNote } from '../../src/lib/fixedMarketNote.js'
import { confirmDailyReports } from '../../api/cron/confirm-daily-report.js'
import {
  applyTradeEntryToHoldings,
  calculateBuyWeightedAverageCost,
  normalizeHoldingMetrics,
} from '../../src/lib/holdings.js'
import {
  buildHoldingGlanceRows,
  formatSignedMoney,
  summarizeHoldingsGlance,
} from '../../src/lib/holdingsGlanceMetrics.js'
import { firstFiniteNumber } from '../../src/lib/numberSelection.js'
import { roundDecimal } from '../../src/lib/numericUtils.js'
import { buildResearchDossiers, buildResearchStocks } from '../../src/lib/researchRuntime.js'
import { previewTradeApply } from '../../src/lib/tradeApply.js'
import { rankTodayPriority } from '../../src/lib/todayPriorityRanking.js'
import { useHoldingsStore } from '../../src/stores/holdingsStore.js'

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

    // HoldingsAggregateOnlyPanel recomputes unrounded value when price & qty are readable,
    // and preserves explicit value for aggregate-only rows without price.
    const agg = computeHoldingsAggregate([
      { code: '2330', qty: 1, cost: 0, price: 10.4 },
      { code: '2317', qty: '1,080', cost: null, price: 10 },
      { code: '2454', qty: 10, cost: 100, price: 200, value: 0, pnl: -1000 },
      { code: 'W001', type: '權證', qty: 500, cost: 0.3, price: 0.4 },
      { code: 'AGG', value: 0, pnl: 0 },
    ])
    expect(agg.totalValue).toBeCloseTo(10.4 + 10800 + 2000 + 200 + 0, 10)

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

    const payload = normalizeDailyPrintPayload({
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
    // totalVal = 22464 so weight = 11232 / 22464 = 0.5 (below cap 1, so mutations cannot be masked by Math.min)
    const ranked = rankTodayPriority({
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
      totalVal: 22464,
      todayDay: '2026-12-23',
    })
    expect(ranked.items[0]?.weight).toBeCloseTo(0.5, 5)
  })

  it('Major 1 remaining callers: HoldingDetailPane, buildAnalysisDossiers, buildConcentrationRiskContext, researchRuntime, holdingsStore handle "1,080" and warrants', () => {
    // HoldingDetailPane parses "1,080" for position inputs while global firstFiniteNumber stays on toNullableNumber
    expect(firstFiniteNumber(['1e3', 200])).toBe(1000)
    expect(firstFiniteNumber(['1,080', 200])).toBe(200)
    const drawer = resolveDrawerPositionMetrics(
      {
        position: {
          code: '2330',
          qty: '1,080',
          cost: '1,000',
          price: '1,200',
          dayQuote: { current: true, price: '1,200' },
        },
      },
      '2,592,000'
    )
    expect(drawer.marketValue).toBe(1296000)
    expect(drawer.pnl).toBe(216000)
    expect(drawer.pnlPct).toBeCloseTo(20, 6)
    expect(drawer.weightPct).toBeCloseTo(50, 6)

    // buildAnalysisDossiers + buildConcentrationRiskContext accept "1,080" and never multiply warrants by 1000
    const dossiers = buildAnalysisDossiers({
      changes: [
        {
          code: '2330',
          name: '台積電',
          qty: '1,080',
          cost: 10,
          price: 10,
          totalPnl: 0,
          totalPct: 0,
        },
      ],
      dossierByCode: new Map([['2330', { code: '2330', name: '台積電', position: {} }]]),
    })
    expect(dossiers[0]?.position?.value).toBe(10800)

    const conc = buildConcentrationRiskContext({
      holdings: [
        { code: '2330', name: '台積電', industry: '半導體', qty: '1,080', price: 10 }, // 10,800
        { code: 'W001', name: '合成權證', type: '權證', industry: '權證', qty: 1080, price: 10 }, // 10,800 (no *1000 distortion)
      ],
    })
    expect(conc).toContain('半導體 50%')
    expect(conc).toContain('權證 50%')

    // researchRuntime parses "1,080" instead of NaN
    const rStocks = buildResearchStocks({
      mode: 'portfolio',
      holdings: [{ code: '2330', name: '台積電', qty: '1,080', cost: 10, price: 10, type: '股票' }],
      resolveHoldingPrice: (h) => h.price,
    })
    expect(rStocks[0]?.value).toBe(10800)
    const rDossiers = buildResearchDossiers({
      stocks: [
        { code: '2330', name: '台積電', qty: '1,080', cost: 10, price: 10, value: undefined },
      ],
      dossierByCode: new Map([['2330', { code: '2330', name: '台積電', position: {} }]]),
    })
    expect(rDossiers[0]?.position?.value).toBe(10800)

    // holdingMath direct helpers
    expect(calculateUnrealizedPnlFromValueAndCost('1,080', '1,000')).toBe(80)
    expect(calculateReturnPctFromPnlAndCost(200, '1,000')).toBe(20)

    // holdingsStore.getHoldingsSummary delegates cost/pnl/retPct cleanly
    useHoldingsStore.setState({
      holdings: [
        { code: '2330', qty: '1,080', cost: '10', value: 12960 },
        { code: '2317', qty: 10, cost: 0, value: 1000 },
      ],
    })
    const summary = useHoldingsStore.getState().getHoldingsSummary()
    expect(summary.totalCost).toBe(10800)
    expect(summary.totalPnl).toBe(3160)
    expect(summary.totalRetPct).toBeCloseTo(20, 6)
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
        { code: 'W001', name: '合成權證', qty: 500, cost: 0.4, price: 0.4, type: '權證' },
      ],
      priceMap: {
        2330: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4 },
        2317: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4 },
        2454: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4 },
        W001: { price: 0.45, yesterday: 0.4, change: 0.05, changePct: 12.5 },
      },
    })
    expect(changes.find((c) => c.code === '2330')?.totalPnl).toBe(0)
    expect(changes.find((c) => c.code === '2317')?.totalPnl).toBe(10)
    expect(changes.find((c) => c.code === '2454')?.totalPnl).toBeNull()
    expect(changes.find((c) => c.code === 'W001')?.totalPnl).toBe(25)

    const commaChanges = buildDailyChanges({
      holdings: [
        { code: '2330', name: '台積電', qty: '1,080', cost: '1,000', price: 1000, type: '股票' },
      ],
      priceMap: { 2330: { price: 1080, yesterday: 1000, change: 80, changePct: 8 } },
    })
    expect(commaChanges[0]?.totalPnl).toBe(86400)

    // HoldingsAggregateOnlyPanel sums unrounded unrealized P&L
    const agg = computeHoldingsAggregate([
      { code: '2330', qty: 1, cost: 10, price: 10.4 },
      { code: '2317', qty: 1, cost: 10, price: 10.4 },
      { code: '2454', qty: 1, cost: 10, price: 10.4 },
    ])
    expect(agg.totalPnl).toBeCloseTo(1.2, 10)

    // todayPriorityRanking stop-loss sortValue uses canonical unrealized P&L
    const ranked = rankTodayPriority({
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
    const merged = mergeDailyQuoteIntoHolding(
      { code: '2330', qty: 1, cost: 3, price: 3 },
      { price: 4 }
    )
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
        { code: 'W001', name: '合成權證', qty: 500, cost: 0.4, price: 0.4, type: '權證' },
      ],
      priceMap: {
        2330: { price: 4, yesterday: 3.6, change: 0.4, changePct: 11.11 },
        2317: { price: 4, yesterday: 3.6, change: 0.4, changePct: 11.11 },
        2454: { price: 4, yesterday: 3.6, change: 0.4, changePct: 11.11 },
        W001: { price: 0.45, yesterday: 0.4, change: 0.05, changePct: 12.5 },
      },
    })
    expect(changes.find((c) => c.code === '2330')?.totalPct).toBe(33.33)
    expect(changes.find((c) => c.code === '2317')?.totalPct).toBeNull()
    expect(changes.find((c) => c.code === '2454')?.totalPct).toBeNull()
    expect(changes.find((c) => c.code === 'W001')?.totalPct).toBe(12.5)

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
    expect(
      computePricePositionSummary({ cost: 0, currentPrice: 4, targetPrice: null }).gainPct
    ).toBeNull()
  })
})

describe('PD-98 Rule 4: holding cost basis canonicalization', () => {
  // 原本就對、不能弄壞（接線證明見 holdingMathWiring.test.js）
  it('routes HoldingsAggregateOnlyPanel cost basis through calculateHoldingCostBasis across boundaries', () => {
    expect(calculateHoldingCostBasis(10.4, 1)).toBeCloseTo(10.4, 10)
    expect(calculateHoldingCostBasis(0, 1000)).toBe(0)
    expect(calculateHoldingCostBasis(null, 1000)).toBeNull()
    expect(calculateHoldingCostBasis(100, null)).toBeNull()
    expect(calculateHoldingCostBasis('1,080', '1,000')).toBe(1080000)
    expect(calculateHoldingCostBasis(0.4, 500)).toBeCloseTo(200, 10)

    const agg = computeHoldingsAggregate([
      { code: '2330', qty: 1, cost: 10.4, price: 11 },
      { code: '2317', qty: '1,080', cost: '1,000', price: 1050 },
      { code: '2454', qty: 100, cost: 0, price: 10 }, // zero-cost excluded from return denominator
      { code: 'W001', type: '權證', qty: 500, cost: 0.4, price: 0.5 },
    ])
    expect(agg.totalCost).toBeCloseTo(10.4 + 1080000 + 200, 10)
    // Missing-cost row is excluded from totalCost
    expect(
      computeHoldingsAggregate([
        { code: '2330', qty: 100, cost: null, price: 10 },
        { code: '2317', qty: 10, cost: 100, price: 110 },
      ]).totalCost
    ).toBe(1000)
  })
})

describe('PD-98 Rule 5: portfolio return pct canonicalization', () => {
  // 原本就對、不能弄壞（接線證明見 holdingMathWiring.test.js）
  it('routes HoldingsAggregateOnlyPanel cumulative return pct through aggregateHoldingMetrics across boundaries', () => {
    const rows = [
      { code: '2330', qty: 1, cost: 10, price: 10.4 },
      { code: '2317', qty: '1,080', cost: '1,000', price: '1,080' },
      { code: '2454', qty: 100, cost: 0, price: 50 }, // zero-cost excluded from return basis
      { code: 'W001', type: '權證', qty: 500, cost: 0.4, price: 0.5 },
    ]
    // Independent hand-calculated expected return (never derived from canonical under test):
    // costed subset = 2330 (cost 10, pnl +0.4) + 2317 (cost 1,080,000, pnl +86,400) + warrant (cost 200, pnl +50)
    // total costed basis = 1,080,210; total costed pnl = 86,450.4 => 8.003110506290444%
    const expectedRetPct = (86450.4 / 1080210) * 100
    const canonical = aggregateHoldingMetrics(rows)
    const panelAgg = computeHoldingsAggregate(rows)
    expect(canonical.retPct).toBeCloseTo(expectedRetPct, 8)
    expect(panelAgg.totalReturnPct).toBeCloseTo(expectedRetPct, 8)
    // Missing-cost row excluded from return basis
    const withMissingCost = [
      { code: '2330', qty: 10, cost: 100, price: 120 },
      { code: '2317', qty: 100, cost: null, price: 50 },
    ]
    expect(computeHoldingsAggregate(withMissingCost).totalReturnPct).toBeCloseTo(20, 8)

    // Missing qty / all-zero-cost / empty stay null
    expect(
      computeHoldingsAggregate([{ code: '2330', qty: null, cost: 10, price: 12 }]).totalReturnPct
    ).toBeNull()
    expect(
      computeHoldingsAggregate([{ code: '2330', qty: 10, cost: 0, price: 12 }]).totalReturnPct
    ).toBeNull()
  })
})

describe('PD-98 Rule 6: holding day P&L canonicalization & unrounded-sum consistency', () => {
  it('computes unrounded day P&L via calculateHoldingDayPnl across all callers and boundaries', () => {
    expect(calculateHoldingDayPnl(0.4, 1)).toBeCloseTo(0.4, 10)
    expect(calculateHoldingDayPnl(0, 1000)).toBe(0)
    expect(calculateHoldingDayPnl(null, 1000)).toBeNull()
    expect(calculateHoldingDayPnl(10, null)).toBeNull()
    expect(calculateHoldingDayPnl('10', '1,080')).toBe(10800)
    expect(calculateHoldingDayPnl(0.05, 500)).toBeCloseTo(25, 10) // warrant

    const fractionalHoldings = [
      { code: '2330', name: '台積電', qty: 1, cost: 10, price: 10.4, type: '股票' },
      { code: '2317', name: '鴻海', qty: 1, cost: 10, price: 10.4, type: '股票' },
      { code: '2454', name: '聯發科', qty: 1, cost: 10, price: 10.4, type: '股票' },
    ]
    const fractionalPriceMap = {
      2330: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4, asOf: '2026-12-23' },
      2317: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4, asOf: '2026-12-23' },
      2454: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4, asOf: '2026-12-23' },
    }

    // dayValuation: summarizeDayValuation + buildQuoteDayReport
    const tagged = tagDayQuotes(fractionalHoldings, {
      marketDate: '2026-12-23',
      prices: fractionalPriceMap,
    })
    const valuation = summarizeDayValuation(tagged)
    expect(valuation.today.todayTotalPnl).toBe(1) // Math.round(0.4 * 3) = 1
    const quoteReport = buildQuoteDayReport(tagged)
    expect(quoteReport?.changes.map((c) => c.todayPnl)).toEqual([0.4, 0.4, 0.4])

    // dailyAnalysisRuntime + dailyPnlAggregate: saved row is integer 0, totalTodayPnl is rounded unrounded sum 1
    const changes = buildDailyChanges({
      holdings: fractionalHoldings,
      priceMap: fractionalPriceMap,
    })
    expect(changes.map((c) => c.todayPnl)).toEqual([0, 0, 0])
    const coverage = summarizeTodayPnlCoverage(changes)
    expect(coverage.totalTodayPnl).toBe(1)
    expect(coverage.pricedTodayPnlCount).toBe(3)

    // fixedClosingReport: saved row is integer 0, totalTodayPnl is 1
    const closePrices = {
      2330: { close: 10.4, previousClose: 10, change: 0.4, asOf: '2026-12-23' },
      2317: { close: 10.4, previousClose: 10, change: 0.4, asOf: '2026-12-23' },
      2454: { close: 10.4, previousClose: 10, change: 0.4, asOf: '2026-12-23' },
    }
    const fixedChanges = buildFixedClosingChanges(fractionalHoldings, closePrices, '2026-12-23')
    expect(fixedChanges.changes.map((c) => c.todayPnl)).toEqual([0, 0, 0])
    expect(fixedChanges.totalTodayPnl).toBe(1)

    // fixedMarketNote top-movers sorts and formats from canonical dayPnl
    const note = buildFixedMarketNote({
      kind: 'closing',
      dataDate: '2026-12-23',
      holdings: [
        { code: '2330', name: '台積電', qty: '1,080', cost: 10, price: 11, type: '股票' },
        { code: '2317', name: '鴻海', qty: 1, cost: 10, price: 10.4, type: '股票' },
      ],
      closePrices: {
        2330: { close: 11, previousClose: 10, change: 1, asOf: '2026-12-23' },
        2317: { close: 10.4, previousClose: 10, change: 0.4, asOf: '2026-12-23' },
      },
    })
    const topMovers = note.blocks.find((b) => b.id === 'top-movers')
    expect(topMovers?.rows?.[0]?.[0]).toBe('台積電')
    expect(topMovers?.rows?.[0]?.[3]).toBe('+1,080')
  })

  // 原本就對、不能弄壞（AI 合計差 1 元回歸見下方 Major 2；接線證明見 holdingMathWiring.test.js）
  it('Rule 2 consistency: row-sum (0) differing from unrounded-sum totalTodayPnl (1) passes fingerprint, confirm-daily-report, readReportTodayPnl, and print payload', async () => {
    const holdings = [
      { code: '2330', name: '台積電', qty: 1, cost: 10, type: '股票' },
      { code: '2317', name: '鴻海', qty: 1, cost: 10, type: '股票' },
      { code: '2454', name: '聯發科', qty: 1, cost: 10, type: '股票' },
    ]
    const closePrices = {
      2330: { close: 10.4, previousClose: 10, change: 0.4, asOf: '2026-12-23' },
      2317: { close: 10.4, previousClose: 10, change: 0.4, asOf: '2026-12-23' },
      2454: { close: 10.4, previousClose: 10, change: 0.4, asOf: '2026-12-23' },
    }
    const prelim = buildFixedClosingReport({
      dataDate: '2026-12-23',
      holdings,
      closePrices,
      chips: null,
      chipsDate: null,
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      id: 1001,
    })
    const prelimAgain = buildFixedClosingReport({
      dataDate: '2026-12-23',
      holdings,
      closePrices,
      chips: null,
      chipsDate: null,
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      id: 1002,
    })

    // Row sum is 0, totalTodayPnl is 1 (differs by 1 NTD due to unrounded summation)
    expect(prelim.changes.reduce((s, r) => s + (r.todayPnl ?? 0), 0)).toBe(0)
    expect(prelim.totalTodayPnl).toBe(1)

    // Fingerprint is deterministic and treats rerun as 'same'
    expect(buildFixedClosingContentFingerprint(prelim)).toBe(
      buildFixedClosingContentFingerprint(prelimAgain)
    )
    expect(compareFixedClosingReports(prelim, prelimAgain)).toBe('same')

    // readReportTodayPnl & withTodayPnlCoverage preserve totalTodayPnl = 1 without re-summing rows
    expect(readReportTodayPnl(prelim).totalTodayPnl).toBe(1)
    expect(withTodayPnlCoverage(prelim).totalTodayPnl).toBe(1)

    // dailyPrintPayload preserves totalTodayPnl = 1
    const printPayload = normalizeDailyPrintPayload({ dailyReport: prelim, holdings: [] })
    expect(printPayload.totalTodayPnl).toBe(1)

    // confirmDailyReports upgrades t0 -> t1 cleanly when chips arrive
    const written = []
    const chips = {
      2330: { verdict: '外資買超', reason: '買超', status: 'ok' },
      2317: { verdict: '投信買超', reason: '買超', status: 'ok' },
      2454: { verdict: '中性', reason: '觀望', status: 'ok' },
    }
    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: new Date('2026-12-23T22:55:00+08:00'),
      loadDailyReport: async () => prelim,
      loadFixedData: async () => ({
        ok: true,
        dataDate: '2026-12-23',
        closeDate: '2026-12-23',
        closeIsStale: false,
        complianceMode: 'retail',
        holdings,
        holdingsSource: 'test',
        closePrices,
        chips,
        chipsDate: '2026-12-23',
      }),
      writeDailyReport: async (_pid, nextReport) => {
        written.push(nextReport)
      },
      logger: { info() {}, warn() {}, error() {} },
    })
    expect(summary.upgraded).toBe(1)
    expect(written).toHaveLength(1)
    expect(written[0].analysisStage).toBe('t1-confirmed')
    expect(written[0].totalTodayPnl).toBe(1)
    expect(written[0].changes.reduce((s, r) => s + (r.todayPnl ?? 0), 0)).toBe(0)
  })

  it('Major 2: three 1-share +0.4 rows produce +1 consistently across cover, theme group, industry, print renderer, and holdings page', () => {
    const holdings = [
      {
        code: '2330',
        name: '台積電',
        industry: '半導體',
        qty: 1,
        cost: 10,
        price: 10.4,
        type: '股票',
      },
      {
        code: '2317',
        name: '鴻海',
        industry: '半導體',
        qty: 1,
        cost: 10,
        price: 10.4,
        type: '股票',
      },
      {
        code: '2454',
        name: '聯發科',
        industry: '半導體',
        qty: 1,
        cost: 10,
        price: 10.4,
        type: '股票',
      },
    ]
    const priceMap = {
      2330: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4 },
      2317: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4 },
      2454: { price: 10.4, yesterday: 10, change: 0.4, changePct: 4 },
    }
    const changes = buildDailyChanges({ holdings, priceMap })
    const summary = summarizeTodayPnlCoverage(changes)
    // Persisted rows are integer 0, total is +1
    expect(changes.map((c) => c.todayPnl)).toEqual([0, 0, 0])
    expect(summary.totalTodayPnl).toBe(1)

    // resolveRowExactTodayPnl restores 0.4 per row while keeping missing null
    expect(resolveRowExactTodayPnl(changes[0])).toBeCloseTo(0.4, 10)
    expect(
      resolveRowExactTodayPnl({ code: '2330', change: 0.4, qty: 1, todayPnl: null })
    ).toBeNull()

    const aiReport = {
      id: 'ai-m2',
      date: '2026/12/23',
      marketDate: '2026-12-23',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      aiInsight: '摘要',
      totalTodayPnl: summary.totalTodayPnl,
      pricedTodayPnlCount: summary.pricedTodayPnlCount,
      missingTodayPnlCount: summary.missingTodayPnlCount,
      changes,
    }

    // PDF payload: cover, theme section, industry allocation, and roll-call group totals are all +1
    const payload = normalizeDailyPrintPayload({ dailyReport: aiReport, holdings })
    expect(payload.totalTodayPnl).toBe(1)
    expect(payload.themeSections[0]?.groupContribution).toBe(1)
    expect(payload.industryAllocation[0]?.todayPnl).toBe(1)
    expect(payload.rollCallGroupTotals?.ai_semi).toBe(1)

    // Direct helper calls also produce +1 (and extra legacy 3rd arg to buildThemeSections is ignored)
    expect(buildThemeSections(payload.rollCallRows, aiReport)[0]?.groupContribution).toBe(1)
    expect(buildThemeSections(payload.rollCallRows, aiReport, holdings)[0]?.groupContribution).toBe(
      1
    )
    expect(buildIndustryAllocation(holdings, changes, 31.2)[0]?.todayPnl).toBe(1)
    expect(
      buildIndustryAllocation(
        holdings,
        { rollCallRows: payload.rollCallRows, unmatchedChanges: [] },
        31.2
      )[0]?.todayPnl
    ).toBe(1)
    expect(buildRollCallGroupTotals(payload.rollCallRows).ai_semi).toBe(1)

    // Holdings page (standard glance + insider aggregate-only) both show +$1 when reading saved report
    const glance = summarizeHoldingsGlance(holdings, aiReport, 'today')
    expect(glance.netPnl).toBeCloseTo(1.2, 10)
    expect(formatSignedMoney(glance.netPnl)).toBe('+$1')

    const agg = computeHoldingsAggregate(holdings, { dailyReport: aiReport, metricMode: 'today' })
    expect(agg.totalPnl).toBeCloseTo(1.2, 10)
    expect(agg.totalReturnPct).toBeCloseTo(4, 6)

    // Verify public/daily-print-render.js consumes payload.rollCallGroupTotals (and falls back for legacy payloads)
    const renderPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../public/daily-print-render.js'
    )
    const renderSrc = readFileSync(renderPath, 'utf8')
    expect(renderSrc).toContain('payload && payload.rollCallGroupTotals')
    expect(renderSrc).toContain('hasPrecomputed')
  })

  it('Fix-2 Major 1: duplicate-code rows (1 & 2 shares, +0.6 each) produce +2 everywhere and legacy missing-qty report (+1 stored, current qty 2) stays +1 everywhere', () => {
    // Case A: duplicate code with 1 share and 2 shares, each +0.6 -> exact 0.6 + 1.2 = 1.8 -> +2
    const dupHoldings = [
      {
        code: '2330',
        name: '台積電',
        industry: '半導體',
        qty: 1,
        cost: 10,
        price: 10.6,
        type: '股票',
      },
      {
        code: '2330',
        name: '台積電',
        industry: '半導體',
        qty: 2,
        cost: 10,
        price: 10.6,
        type: '股票',
      },
    ]
    const dupChanges = [
      {
        code: '2330',
        name: '台積電',
        qty: 1,
        price: 10.6,
        change: 0.6,
        changePct: 6,
        todayPnl: 1,
      },
      {
        code: '2330',
        name: '台積電',
        qty: 2,
        price: 10.6,
        change: 0.6,
        changePct: 6,
        todayPnl: 1,
      },
    ]
    const dupCoverage = summarizeTodayPnlCoverage(dupChanges)
    expect(dupCoverage.totalTodayPnl).toBe(2)

    const dupReport = {
      id: 'dup-code-report',
      date: '2026/12/23',
      marketDate: '2026-12-23',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      aiInsight: '摘要',
      totalTodayPnl: dupCoverage.totalTodayPnl,
      pricedTodayPnlCount: dupCoverage.pricedTodayPnlCount,
      missingTodayPnlCount: dupCoverage.missingTodayPnlCount,
      changes: dupChanges,
    }
    const dupPayload = normalizeDailyPrintPayload({ dailyReport: dupReport, holdings: dupHoldings })
    expect(dupPayload.totalTodayPnl).toBe(2)
    expect(dupPayload.industryAllocation[0]?.todayPnl).toBe(2)
    expect(dupPayload.themeSections[0]?.groupContribution).toBe(2)
    expect(dupPayload.rollCallGroupTotals?.ai_semi).toBe(2)

    const dupGlance = summarizeHoldingsGlance(dupHoldings, dupReport, 'today')
    expect(dupGlance.netPnl).toBeCloseTo(1.8, 10)
    expect(formatSignedMoney(dupGlance.netPnl)).toBe('+$2')

    const dupAgg = computeHoldingsAggregate(dupHoldings, {
      dailyReport: dupReport,
      metricMode: 'today',
    })
    expect(dupAgg.totalPnl).toBeCloseTo(1.8, 10)

    // Case B: legacy report missing qty on change row (stored todayPnl: +1, change: +1),
    // while current holding has qty: 2 -> MUST keep stored +1 everywhere, never backfill qty=2 (+2)
    const legacyHoldings = [
      {
        code: '2330',
        name: '台積電',
        industry: '半導體',
        qty: 2,
        cost: 10,
        price: 11,
        type: '股票',
      },
    ]
    const legacyChanges = [
      { code: '2330', name: '台積電', price: 11, change: 1, changePct: 10, todayPnl: 1 },
    ]
    const legacyCoverage = summarizeTodayPnlCoverage(legacyChanges)
    expect(legacyCoverage.totalTodayPnl).toBe(1)

    const legacyReport = {
      id: 'legacy-no-qty',
      date: '2026/12/23',
      marketDate: '2026-12-23',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      aiInsight: '摘要',
      totalTodayPnl: legacyCoverage.totalTodayPnl,
      pricedTodayPnlCount: legacyCoverage.pricedTodayPnlCount,
      missingTodayPnlCount: legacyCoverage.missingTodayPnlCount,
      changes: legacyChanges,
    }
    const legacyPayload = normalizeDailyPrintPayload({
      dailyReport: legacyReport,
      holdings: legacyHoldings,
    })
    expect(legacyPayload.totalTodayPnl).toBe(1)
    expect(legacyPayload.industryAllocation[0]?.todayPnl).toBe(1)
    expect(legacyPayload.themeSections[0]?.groupContribution).toBe(1)
    expect(legacyPayload.rollCallGroupTotals?.ai_semi).toBe(1)

    const legacyGlance = summarizeHoldingsGlance(legacyHoldings, legacyReport, 'today')
    expect(legacyGlance.netPnl).toBe(1)
    expect(formatSignedMoney(legacyGlance.netPnl)).toBe('+$1')

    const legacyAgg = computeHoldingsAggregate(legacyHoldings, {
      dailyReport: legacyReport,
      metricMode: 'today',
    })
    expect(legacyAgg.totalPnl).toBe(1)

    // Case C (Fix-3): reversed-order duplicate-code rows MUST pair by qty first across BOTH
    // PDF (buildRollCallRows / buildIndustryAllocation) and holdings page (buildHoldingGlanceRows)
    const revHoldings = [
      {
        code: ' 2330 ',
        name: '台積電',
        industry: '半導體',
        qty: 1,
        cost: 10,
        price: 11,
        type: '股票',
      },
      {
        code: '2330',
        name: '台積電',
        industry: '半導體',
        qty: 2,
        cost: 10,
        price: 11,
        type: '股票',
      },
    ]
    const revChanges = [
      { code: '2330', name: '台積電', qty: 2, price: 11, change: 1, changePct: 10, todayPnl: 2 },
      { code: ' 2330 ', name: '台積電', qty: 1, price: 11, change: 1, changePct: 10, todayPnl: 1 },
    ]
    const revRollCall = buildRollCallRows(revHoldings, revChanges)
    expect(revRollCall.map((r) => r.exactTodayPnl)).toEqual([1, 2])
    expect(revRollCall.map((r) => r.todayPnl)).toEqual([1, 2])

    const revGlanceRows = buildHoldingGlanceRows({
      holdings: revHoldings,
      dailyReport: { changes: revChanges },
      metricMode: 'today',
    })
    const rowQty1 = revGlanceRows.find((r) => r.holding.qty === 1)
    const rowQty2 = revGlanceRows.find((r) => r.holding.qty === 2)
    expect(rowQty1?.metric.pnl).toBe(1)
    expect(rowQty2?.metric.pnl).toBe(2)
  })

  it('Fix-4/Fix-5 Major 3 & Minor 2: pairDailyChanges resolves exact-qty matches order-independently and pairs non-matching rows FIFO in holding order', () => {
    const mkH = (qty) => ({
      code: '2330',
      name: '台積電',
      industry: '半導體',
      qty,
      cost: 10,
      price: 11,
      type: '股票',
    })
    const mkC = (qty) => ({
      code: '2330',
      name: '台積電',
      qty,
      price: 11,
      change: 1,
      changePct: 10,
      todayPnl: qty,
    })

    // Full report-M-3.md Section 4 / report-M-4.md Section 3 table on [1, 2] and reversed [2, 1]
    const forwardHoldings = [mkH(1), mkH(2)]
    const reversedHoldings = [mkH(2), mkH(1)]
    const byQty = (paired) =>
      Object.fromEntries(
        paired.map(({ holding, change }) => [holding.qty, change?.todayPnl ?? null])
      )

    const cases = [
      {
        label: '[2, 1]',
        changes: [mkC(2), mkC(1)],
        expectedForward: { 1: 1, 2: 2 },
        expectedReversed: { 1: 1, 2: 2 },
        unmatched: [],
      },
      {
        label: '[3, 4]',
        changes: [mkC(3), mkC(4)],
        // No exact qty match -> FIFO follows holding order: [1,2] gets [3,4], [2,1] gets [3,4] => {2:3, 1:4}
        expectedForward: { 1: 3, 2: 4 },
        expectedReversed: { 1: 4, 2: 3 },
        unmatched: [],
      },
      {
        label: '[2, 3]',
        changes: [mkC(2), mkC(3)],
        expectedForward: { 1: 3, 2: 2 },
        expectedReversed: { 1: 3, 2: 2 },
        unmatched: [],
      },
      {
        label: '[2]',
        changes: [mkC(2)],
        expectedForward: { 1: null, 2: 2 },
        expectedReversed: { 1: null, 2: 2 },
        unmatched: [],
      },
      {
        label: '[2, 3, 1]',
        changes: [mkC(2), mkC(3), mkC(1)],
        expectedForward: { 1: 1, 2: 2 },
        expectedReversed: { 1: 1, 2: 2 },
        unmatched: [3],
      },
    ]

    for (const tc of cases) {
      const fwd = pairDailyChanges(forwardHoldings, tc.changes)
      expect(byQty(fwd.paired), `${tc.label} forward`).toEqual(tc.expectedForward)
      expect(
        fwd.unmatchedChanges.map((c) => c.todayPnl),
        `${tc.label} forward unmatched`
      ).toEqual(tc.unmatched)

      const rev = pairDailyChanges(reversedHoldings, tc.changes)
      expect(byQty(rev.paired), `${tc.label} reversed`).toEqual(tc.expectedReversed)
      expect(
        rev.unmatchedChanges.map((c) => c.todayPnl),
        `${tc.label} reversed unmatched`
      ).toEqual(tc.unmatched)

      // End-to-end PDF + holdings page parity for BOTH orders
      const rcFwd = buildRollCallRows(forwardHoldings, tc.changes)
      const rcRev = buildRollCallRows(reversedHoldings, tc.changes)
      expect(rcFwd[0]?.todayPnl, `${tc.label} rcFwd[0]`).toBe(tc.expectedForward[1])
      expect(rcFwd[1]?.todayPnl, `${tc.label} rcFwd[1]`).toBe(tc.expectedForward[2])
      expect(rcRev[0]?.todayPnl, `${tc.label} rcRev[0]`).toBe(tc.expectedReversed[2])
      expect(rcRev[1]?.todayPnl, `${tc.label} rcRev[1]`).toBe(tc.expectedReversed[1])

      const glFwd = buildHoldingGlanceRows({
        holdings: forwardHoldings,
        dailyReport: { changes: tc.changes },
        metricMode: 'today',
      })
      const glRev = buildHoldingGlanceRows({
        holdings: reversedHoldings,
        dailyReport: { changes: tc.changes },
        metricMode: 'today',
      })
      expect(glFwd.find((r) => r.holding.qty === 1)?.metric.pnl ?? null).toBe(tc.expectedForward[1])
      expect(glFwd.find((r) => r.holding.qty === 2)?.metric.pnl ?? null).toBe(tc.expectedForward[2])
      expect(glRev.find((r) => r.holding.qty === 1)?.metric.pnl ?? null).toBe(
        tc.expectedReversed[1]
      )
      expect(glRev.find((r) => r.holding.qty === 2)?.metric.pnl ?? null).toBe(
        tc.expectedReversed[2]
      )
    }
  })

  it('Fix-4 Major 2: legacy reports with row-rounded stored totalTodayPnl reconcile PDF inner pages with cover while new reports keep unrounded sums', () => {
    const mkHoldings = (price) => [
      { code: '2330', name: '台積電', industry: '半導體', qty: 1, cost: 10, price, type: '股票' },
      { code: '2317', name: '鴻海', industry: '半導體', qty: 1, cost: 10, price, type: '股票' },
      { code: '2454', name: '聯發科', industry: '半導體', qty: 1, cost: 10, price, type: '股票' },
    ]
    const mkChanges = (price, change) => [
      { code: '2330', name: '台積電', qty: 1, price, change, changePct: change * 10, todayPnl: 0 },
      { code: '2317', name: '鴻海', qty: 1, price, change, changePct: change * 10, todayPnl: 0 },
      { code: '2454', name: '聯發科', qty: 1, price, change, changePct: change * 10, todayPnl: 0 },
    ]

    // Legacy report A: 3 rows +0.4, each saved todayPnl: 0, saved totalTodayPnl: 0 -> all 4 PDF areas = 0
    const legacyPos = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'legacy-pos-0',
        date: '2026/05/07',
        marketDate: '2026-05-07',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        totalTodayPnl: 0,
        pricedTodayPnlCount: 3,
        missingTodayPnlCount: 0,
        changes: mkChanges(10.4, 0.4),
      },
      holdings: mkHoldings(10.4),
    })
    expect(legacyPos.totalTodayPnl).toBe(0)
    expect(legacyPos.industryAllocation[0]?.todayPnl).toBe(0)
    expect(legacyPos.themeSections[0]?.groupContribution).toBe(0)
    expect(legacyPos.rollCallGroupTotals?.ai_semi).toBe(0)

    // Legacy report B: 3 rows -0.5, each saved todayPnl: 0, saved totalTodayPnl: 0 -> all 4 PDF areas = 0
    const legacyNeg = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'legacy-neg-0',
        date: '2026/05/07',
        marketDate: '2026-05-07',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        totalTodayPnl: 0,
        pricedTodayPnlCount: 3,
        missingTodayPnlCount: 0,
        changes: mkChanges(9.5, -0.5),
      },
      holdings: mkHoldings(9.5),
    })
    expect(legacyNeg.totalTodayPnl).toBe(0)
    expect(legacyNeg.industryAllocation[0]?.todayPnl).toBe(0)
    expect(legacyNeg.themeSections[0]?.groupContribution).toBe(0)
    expect(legacyNeg.rollCallGroupTotals?.ai_semi).toBe(0)

    // Legacy report C: 1 missing-quote holding + 2 priced +0.4 rows (saved totalTodayPnl: 0) -> all 4 PDF areas = 0, missing stays null
    const partialLegacyHoldings = [
      {
        code: '2330',
        name: '台積電',
        industry: '半導體',
        qty: 1,
        cost: 10,
        price: 10.4,
        type: '股票',
      },
      {
        code: '2317',
        name: '鴻海',
        industry: '半導體',
        qty: 1,
        cost: 10,
        price: 10.4,
        type: '股票',
      },
      {
        code: '2454',
        name: '聯發科',
        industry: '半導體',
        qty: 1,
        cost: 10,
        price: null,
        type: '股票',
      },
    ]
    const partialLegacy = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'legacy-partial-0',
        date: '2026/05/07',
        marketDate: '2026-05-07',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        totalTodayPnl: 0,
        pricedTodayPnlCount: 2,
        missingTodayPnlCount: 1,
        changes: [
          {
            code: '2330',
            name: '台積電',
            qty: 1,
            price: 10.4,
            change: 0.4,
            changePct: 4,
            todayPnl: 0,
          },
          {
            code: '2317',
            name: '鴻海',
            qty: 1,
            price: 10.4,
            change: 0.4,
            changePct: 4,
            todayPnl: 0,
          },
          {
            code: '2454',
            name: '聯發科',
            qty: 1,
            price: null,
            change: null,
            changePct: null,
            todayPnl: null,
          },
        ],
      },
      holdings: partialLegacyHoldings,
    })
    expect(partialLegacy.totalTodayPnl).toBe(0)
    expect(partialLegacy.industryAllocation[0]?.todayPnl).toBe(0)
    expect(partialLegacy.themeSections[0]?.groupContribution).toBe(0)
    expect(partialLegacy.rollCallGroupTotals?.ai_semi).toBe(0)
    expect(partialLegacy.rollCallRows.find((r) => r.code === '2454')?.exactTodayPnl).toBeNull()
    expect(partialLegacy.missingPriceCount).toBe(1)

    // Legacy report D (Fix-5 Minor 1 / report-M-4.md §2 cross-group case):
    // Group 1 (半導體): +0.4, +0.4 (stored 0, 0); Group 2 (金融): -0.4 (stored 0); cover stored 0.
    // Both grand totals equal 0, yet unrounded per-group totals would sum to +1 + 0 = +1 != 0.
    // Single condition (storedRowsTotal === totalTodayPnl) uses stored row integers so all inner sums = 0.
    const crossGroupLegacy = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'legacy-cross-group-0',
        date: '2026/05/07',
        marketDate: '2026-05-07',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        totalTodayPnl: 0,
        pricedTodayPnlCount: 3,
        missingTodayPnlCount: 0,
        changes: [
          {
            code: '2330',
            name: '台積電',
            qty: 1,
            price: 10.4,
            change: 0.4,
            changePct: 4,
            todayPnl: 0,
          },
          {
            code: '2317',
            name: '鴻海',
            qty: 1,
            price: 10.4,
            change: 0.4,
            changePct: 4,
            todayPnl: 0,
          },
          {
            code: '2454',
            name: '聯發科',
            qty: 1,
            price: 9.6,
            change: -0.4,
            changePct: -4,
            todayPnl: 0,
          },
        ],
      },
      holdings: [
        {
          code: '2330',
          name: '台積電',
          industry: '半導體',
          qty: 1,
          cost: 10,
          price: 10.4,
          type: '股票',
        },
        {
          code: '2317',
          name: '鴻海',
          industry: '半導體',
          qty: 1,
          cost: 10,
          price: 10.4,
          type: '股票',
        },
        {
          code: '2454',
          name: '聯發科',
          industry: '金融',
          qty: 1,
          cost: 10,
          price: 9.6,
          type: '股票',
        },
      ],
    })
    expect(crossGroupLegacy.totalTodayPnl).toBe(0)
    expect(crossGroupLegacy.industryAllocation.reduce((sum, r) => sum + (r.todayPnl ?? 0), 0)).toBe(
      0
    )
    expect(
      crossGroupLegacy.themeSections.reduce((sum, s) => sum + (s.groupContribution ?? 0), 0)
    ).toBe(0)
    expect(
      Object.values(crossGroupLegacy.rollCallGroupTotals || {}).reduce(
        (sum, v) => sum + (typeof v === 'number' ? v : 0),
        0
      )
    ).toBe(0)

    // New reports with unrounded cover (+1 / -1) stay +1 / -1 across all 4 PDF areas
    const newPos = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'new-pos-1',
        date: '2026/12/23',
        marketDate: '2026-12-23',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        totalTodayPnl: 1,
        pricedTodayPnlCount: 3,
        missingTodayPnlCount: 0,
        changes: mkChanges(10.4, 0.4),
      },
      holdings: mkHoldings(10.4),
    })
    expect(newPos.totalTodayPnl).toBe(1)
    expect(newPos.industryAllocation[0]?.todayPnl).toBe(1)
    expect(newPos.themeSections[0]?.groupContribution).toBe(1)
    expect(newPos.rollCallGroupTotals?.ai_semi).toBe(1)

    const newNeg = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'new-neg-1',
        date: '2026/12/23',
        marketDate: '2026-12-23',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        totalTodayPnl: -1,
        pricedTodayPnlCount: 3,
        missingTodayPnlCount: 0,
        changes: mkChanges(9.5, -0.5),
      },
      holdings: mkHoldings(9.5),
    })
    expect(newNeg.totalTodayPnl).toBe(-1)
    expect(newNeg.industryAllocation[0]?.todayPnl).toBe(-1)
    expect(newNeg.themeSections[0]?.groupContribution).toBe(-1)
    expect(newNeg.rollCallGroupTotals?.ai_semi).toBe(-1)
  })

  it('Fix-2 Major 2: three 1-share -0.5 rows (-1.5 total) display -1 consistently across PDF, holdings page, and aggregate-only panel while keeping sub-1-yuan 2dp format', () => {
    const negHoldings = [
      {
        code: '2330',
        name: '台積電',
        industry: '半導體',
        qty: 1,
        cost: 10,
        price: 9.5,
        type: '股票',
      },
      {
        code: '2317',
        name: '鴻海',
        industry: '半導體',
        qty: 1,
        cost: 10,
        price: 9.5,
        type: '股票',
      },
      {
        code: '2454',
        name: '聯發科',
        industry: '半導體',
        qty: 1,
        cost: 10,
        price: 9.5,
        type: '股票',
      },
    ]
    const negPriceMap = {
      2330: { price: 9.5, yesterday: 10, change: -0.5, changePct: -5 },
      2317: { price: 9.5, yesterday: 10, change: -0.5, changePct: -5 },
      2454: { price: 9.5, yesterday: 10, change: -0.5, changePct: -5 },
    }
    const negChanges = buildDailyChanges({ holdings: negHoldings, priceMap: negPriceMap })
    const negCoverage = summarizeTodayPnlCoverage(negChanges)
    expect(negCoverage.totalTodayPnl).toBe(-1)

    const negReport = {
      id: 'neg-half-report',
      date: '2026/12/23',
      marketDate: '2026-12-23',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      aiInsight: '摘要',
      totalTodayPnl: negCoverage.totalTodayPnl,
      pricedTodayPnlCount: negCoverage.pricedTodayPnlCount,
      missingTodayPnlCount: negCoverage.missingTodayPnlCount,
      changes: negChanges,
    }

    // PDF: cover, industry, theme group, roll-call group totals all -1
    const negPayload = normalizeDailyPrintPayload({ dailyReport: negReport, holdings: negHoldings })
    expect(negPayload.totalTodayPnl).toBe(-1)
    expect(negPayload.industryAllocation[0]?.todayPnl).toBe(-1)
    expect(negPayload.themeSections[0]?.groupContribution).toBe(-1)
    expect(negPayload.rollCallGroupTotals?.ai_semi).toBe(-1)

    // Standard holdings page header: -$1 (not -$2); sub-1-yuan row keeps 2dp (-$0.50)
    const negGlance = summarizeHoldingsGlance(negHoldings, negReport, 'today')
    expect(negGlance.netPnl).toBeCloseTo(-1.5, 10)
    expect(formatSignedMoney(negGlance.netPnl)).toBe('-$1')
    expect(formatSignedMoney(-0.5)).toBe('-$0.50')

    // Aggregate-only panel renders −$1
    const markup = renderToStaticMarkup(
      createElement(HoldingsAggregateOnlyPanel, {
        holdings: negHoldings,
        dailyReport: negReport,
        metricMode: 'today',
      })
    )
    expect(markup).toContain('data-testid="aggregate-total-pnl"')
    expect(markup).toContain('−$1')
    expect(markup).not.toContain('−$2')
  })
})

describe('PD-98 Major 3 & 4: decimal rounding boundary noise stripping (positive and negative)', () => {
  it('handles exact half-unit boundaries for P&L, return %, and realized P&L on both sides', () => {
    // 1. P&L: 3 shares, cost 8.2, price 10.7 => exact 7.5 -> 8; negative cost 10.7, price 8.2 => -7.5 -> -7
    expect(roundDecimal(10.7 * 3 - 8.2 * 3, 0)).toBe(8)
    expect(roundDecimal(8.2 * 3 - 10.7 * 3, 0)).toBe(-7)

    const posChanges = buildDailyChanges({
      holdings: [{ code: '2330', name: '台積電', qty: 3, cost: 8.2, price: 8.2, type: '股票' }],
      priceMap: { 2330: { price: 10.7, yesterday: 10, change: 0.7, changePct: 7 } },
    })
    expect(posChanges[0]?.totalPnl).toBe(8)
    expect(
      mergeDailyQuoteIntoHolding({ code: '2330', qty: 3, cost: 8.2 }, { price: 10.7 }).pnl
    ).toBe(8)
    expect(normalizeHoldingMetrics({ code: '2330', qty: 3, cost: 8.2, price: 10.7 }).pnl).toBe(8)

    const negChanges = buildDailyChanges({
      holdings: [{ code: '2330', name: '台積電', qty: 3, cost: 10.7, price: 10.7, type: '股票' }],
      priceMap: { 2330: { price: 8.2, yesterday: 10, change: -1.8, changePct: -18 } },
    })
    expect(negChanges[0]?.totalPnl).toBe(-7)
    expect(
      mergeDailyQuoteIntoHolding({ code: '2330', qty: 3, cost: 10.7 }, { price: 8.2 }).pnl
    ).toBe(-7)
    expect(normalizeHoldingMetrics({ code: '2330', qty: 3, cost: 10.7, price: 8.2 }).pnl).toBe(-7)

    // 2. Return % (Fix-5 Major 1: exact BigInt roundReturnPct across all 3 persisted entry points):
    // 1,000 shares, cost 8, price 10.05 => exact 25.625% -> 25.63%; price 5.95 => -25.625% -> -25.62%
    const posPctChanges = buildDailyChanges({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 8, price: 8, type: '股票' }],
      priceMap: { 2330: { price: 10.05, yesterday: 10, change: 0.05, changePct: 0.5 } },
    })
    expect(posPctChanges[0]?.totalPct).toBe(25.63)
    expect(
      mergeDailyQuoteIntoHolding({ code: '2330', qty: 1000, cost: 8 }, { price: 10.05 }).pct
    ).toBe(25.63)
    expect(normalizeHoldingMetrics({ code: '2330', qty: 1000, cost: 8, price: 10.05 }).pct).toBe(
      25.63
    )
    expect(roundReturnPct(2050, 8000)).toBe(25.63)
    expect(roundReturnPct(-2050, 8000)).toBe(-25.62)
    expect(Object.is(roundReturnPct(-0.0001, 1000), 0)).toBe(true)
    expect(roundReturnPct(10, 0)).toBeNull()
    expect(roundReturnPct(10, -100)).toBeNull()
    expect(roundReturnPct(10, null)).toBeNull()
    expect(roundReturnPct(null, 100)).toBeNull()
    expect(roundDecimal(25.625, 2)).toBe(25.63)
    expect(roundDecimal(-25.625, 2)).toBe(-25.62)
    expect(Object.is(roundDecimal(-0.00001, 2), 0)).toBe(true)

    // Report-M-3 Major 1 counterexamples:
    // (1) 1,000 shares, cost 99.9491, price 108 -> exact 8.054999994997...% -> 8.05% (not 8.06%)
    expect(
      roundReturnPct(
        calculateHoldingUnrealizedPnl(108, 1000, 99.9491),
        calculateHoldingCostBasis(99.9491, 1000)
      )
    ).toBe(8.05)
    expect(
      normalizeHoldingMetrics({ code: '2330', qty: 1000, cost: 99.9491, price: 108 }).pct
    ).toBe(8.05)
    expect(
      mergeDailyQuoteIntoHolding({ code: '2330', qty: 1000, cost: 99.9491 }, { price: 108 }).pct
    ).toBe(8.05)
    expect(
      buildDailyChanges({
        holdings: [
          { code: '2330', name: '台積電', qty: 1000, cost: 99.9491, price: 99.9491, type: '股票' },
        ],
        priceMap: { 2330: { price: 108, yesterday: 100, change: 8, changePct: 8 } },
      })[0]?.totalPct
    ).toBe(8.05)

    // (2) 9,487 shares @ 98.5173 + buy 1,000 @ 100 fee 60, sell 101 @ 100 -> exact 134.89499999... -> 134.89
    const m3Counterexample2 = previewTradeApply({
      holdings: [
        { code: '2330', name: '台積電', qty: 9487, cost: 98.5173, price: 100, type: '股票' },
      ],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 100,
          fee: 60,
          tax: 0,
          date: '2026-12-23',
          time: '09:05',
        },
        {
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 101,
          price: 100,
          fee: 0,
          tax: 0,
          date: '2026-12-23',
          time: '10:05',
        },
      ],
    })
    expect(m3Counterexample2.realizedPnl).toBe(134.89)

    // Report Major 3 counterexamples (must NOT lose 13th significant digit via toPrecision(12)):
    // (a) 25,283 shares, cost 1000.4947, price 5000 -> exact 101,119,492.4999 -> 101,119,492
    expect(roundDecimal(calculateHoldingUnrealizedPnl(5000, 25283, 1000.4947), 0)).toBe(101119492)
    expect(
      mergeDailyQuoteIntoHolding({ code: '2330', qty: 25283, cost: 1000.4947 }, { price: 5000 }).pnl
    ).toBe(101119492)
    expect(
      normalizeHoldingMetrics({ code: '2330', qty: 25283, cost: 1000.4947, price: 5000 }).pnl
    ).toBe(101119492)

    // (b) 3,114 shares @ 1278.5927 + buy 9,707 @ 1450 fee 35 -> exact 1408.370849996... -> 1408.3708
    expect(
      roundDecimal(
        calculateBuyWeightedAverageCost({
          existingQty: 3114,
          existingCost: 1278.5927,
          buyQty: 9707,
          buyPrice: 1450,
          fee: 35,
          tax: 0,
        }),
        4
      )
    ).toBe(1408.3708)

    // (c) 7,854 shares @ 617.6124 + buy 470 @ 1925 fee 905, sell 6,010 @ 1915 -> realized 7,352,991.83
    const counterexample3 = previewTradeApply({
      holdings: [
        { code: '2330', name: '台積電', qty: 7854, cost: 617.6124, price: 1915, type: '股票' },
      ],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 470,
          price: 1925,
          fee: 905,
          tax: 0,
          date: '2026-12-23',
          time: '09:05',
        },
        {
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 6010,
          price: 1915,
          fee: 0,
          tax: 0,
          date: '2026-12-23',
          time: '10:05',
        },
      ],
    })
    expect(counterexample3.realizedPnl).toBe(7352991.83)

    // (d) 1,250 shares, cost 49.9956, price 50 -> exact 5.5 -> 6
    expect(roundDecimal(calculateHoldingUnrealizedPnl(50, 1250, 49.9956), 0)).toBe(6)
    expect(
      mergeDailyQuoteIntoHolding({ code: '2330', qty: 1250, cost: 49.9956 }, { price: 50 }).pnl
    ).toBe(6)

    const negPctChanges = buildDailyChanges({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 8, price: 8, type: '股票' }],
      priceMap: { 2330: { price: 5.95, yesterday: 6, change: -0.05, changePct: -0.83 } },
    })
    expect(negPctChanges[0]?.totalPct).toBe(-25.62)
    expect(
      mergeDailyQuoteIntoHolding({ code: '2330', qty: 1000, cost: 8 }, { price: 5.95 }).pct
    ).toBe(-25.62)
    expect(normalizeHoldingMetrics({ code: '2330', qty: 1000, cost: 8, price: 5.95 }).pct).toBe(
      -25.62
    )

    // 3. Same-batch buy + sell realized P&L:
    //    existing 1 @ 10.05, buy 1 @ 15.10 + fee 1 => avg 13.075
    //    sell 1 @ 15.15 => +2.075 -> +2.08; sell 1 @ 11.00 => -2.0749999999999993 -> -2.07
    const posBatch = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 10.05, price: 10.05, type: '股票' }],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1,
          price: 15.1,
          fee: 1,
          tax: 0,
          date: '2026-12-23',
          time: '09:05',
        },
        {
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 1,
          price: 15.15,
          fee: 0,
          tax: 0,
          date: '2026-12-23',
          time: '10:05',
        },
      ],
    })
    expect(posBatch.after[0]?.cost).toBe(13.075)
    expect(posBatch.realizedPnl).toBe(2.08)

    const negBatch = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 10.05, price: 10.05, type: '股票' }],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1,
          price: 15.1,
          fee: 1,
          tax: 0,
          date: '2026-12-23',
          time: '09:05',
        },
        {
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 1,
          price: 11.0,
          fee: 0,
          tax: 0,
          date: '2026-12-23',
          time: '10:05',
        },
      ],
    })
    expect(negBatch.after[0]?.cost).toBe(13.075)
    expect(negBatch.realizedPnl).toBe(-2.07)
  })

  it('matches exact BigInt decimal rounding across 3,000 fixed-seed randomized P&L cases including exact half-yuan boundaries', () => {
    // Exact half-toward-+Infinity for rational num / den (den > 0n)
    const roundHalfUpBigInt = (num, den) => {
      let q = num / den
      let r = num % den
      if (r < 0n) {
        q -= 1n
        r += den
      }
      return r * 2n >= den ? q + 1n : q
    }

    let seed = 0x20270102
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed
    }

    let mismatches = 0
    for (let i = 0; i < 3000; i += 1) {
      let qty
      let priceScaled // price * 100 (2dp)
      let costScaled // cost * 10000 (4dp)
      if (i % 3 === 0) {
        // Construct exact half-yuan P&L: e.g. odd qty * (0.5 + integer) or 1250 * 0.0044 etc.
        qty = (nextRand() % 500000) * 2 + 1
        const baseCent = (nextRand() % 400000) + 100
        const sign = i % 2 === 0 ? 1 : -1
        priceScaled = baseCent
        costScaled = baseCent * 100 - sign * 5000 // diff = +/-0.5 exactly
        if (costScaled <= 0) costScaled = 5000
      } else if (i % 3 === 1) {
        // Near half-yuan (4dp cost +/- 0.0001) on large quantities up to 999,999
        qty = (nextRand() % 999999) + 1
        const baseCent = (nextRand() % 500000) + 100
        priceScaled = baseCent
        costScaled = baseCent * 100 + ((nextRand() % 20001) - 10000)
        if (costScaled <= 0) costScaled = 1
      } else {
        // General wide range
        qty = (nextRand() % 999999) + 1
        priceScaled = (nextRand() % 500000) + 1
        costScaled = (nextRand() % 50000000) + 1
      }

      const price = priceScaled / 100
      const cost = costScaled / 10000
      const actual = roundDecimal(calculateHoldingUnrealizedPnl(price, qty, cost), 0)
      const exactNum = BigInt(qty) * (BigInt(priceScaled) * 100n - BigInt(costScaled))
      const expected = roundHalfUpBigInt(exactNum, 10000n)
      if (actual == null || BigInt(actual) !== expected) {
        mismatches += 1
      }
    }
    expect(mismatches).toBe(0)
  })

  it('Fix-5/Fix-6: exact BigInt roundReturnPct matches independent BigInt fraction across 200,000 cases (0 diffs); realized P&L matches 46475f14 across 200,000 cases (0 diffs)', () => {
    // Independent exact BigInt fraction from integer (priceScaled2dp, costScaled4dp):
    // returnPct = ((price - cost) / cost) * 100 = ((priceScaled * 100 - costScaled) * 10000) / costScaled / 100
    const exactReturnPctFromScaled = (priceScaled, costScaled) => {
      const num = (BigInt(priceScaled) * 100n - BigInt(costScaled)) * 10000n
      const den = BigInt(costScaled)
      let q = num / den
      let r = num % den
      if (r < 0n) {
        q -= 1n
        r += den
      }
      const bps = r * 2n >= den ? q + 1n : q
      const val = parseInt(bps.toString(), 10) / 100
      return val === 0 ? 0 : val
    }

    // 鎖住 digits !== 0 已實現損益與 46475f14 相同，不是第二份規則
    const legacyRound2 = (x) => {
      const r = Math.round(x * 100) / 100
      return r === 0 ? 0 : r
    }

    let seed = 0x20270103
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed
    }

    let exactDiffs = 0
    for (let i = 0; i < 200000; i += 1) {
      const qty = (nextRand() % 50000) + 1
      const costScaled =
        i % 2 === 0
          ? ((nextRand() % 5000) + 1) * 100 // 0.01 .. 50.00 (2dp)
          : (nextRand() % 5000000) + 100 // 0.0100 .. 500.0099 (4dp)
      const priceScaled = (nextRand() % 50000) + 10 // 0.10 .. 500.09 (2dp)
      const cost = costScaled / 10000
      const price = priceScaled / 100

      const pnl = calculateHoldingUnrealizedPnl(price, qty, cost)
      const cb = calculateHoldingCostBasis(cost, qty)
      const actual = roundReturnPct(pnl, cb)
      const exact = exactReturnPctFromScaled(priceScaled, costScaled)
      if (!Object.is(actual, exact)) exactDiffs += 1
    }
    expect(exactDiffs).toBe(0)

    let realizedDiffs = 0
    for (let i = 0; i < 200000; i += 1) {
      const existingQty = (nextRand() % 20000) + 1
      const existingCost = ((nextRand() % 5000000) + 100) / 10000
      const buyQty = (nextRand() % 5000) + 1
      const buyPrice = ((nextRand() % 50000) + 10) / 100
      const fee = nextRand() % 500
      const avg = calculateBuyWeightedAverageCost({
        existingQty,
        existingCost,
        buyQty,
        buyPrice,
        fee,
        tax: 0,
      })
      const sellQty = (nextRand() % (existingQty + buyQty)) + 1
      const sellPrice = ((nextRand() % 50000) + 10) / 100
      const rawRealized = sellQty * (sellPrice - (avg ?? 0))
      const actual = roundDecimal(rawRealized, 2)
      const expected = legacyRound2(rawRealized)
      if (!Object.is(actual, expected)) realizedDiffs += 1
    }
    expect(realizedDiffs).toBe(0)
  })
})

describe('PD-98 Rule 7: reverse-previous-close change pct canonicalization', () => {
  // 原本就對、不能弄壞（接線證明見 holdingMathWiring.test.js）
  it('routes buildQuoteDayReport, fixedClosingReport, fixedMarketNote, and todayPriorityRanking through calculateChangePctFromPriceAndChange', () => {
    expect(calculateChangePctFromPriceAndChange(10.4, 0.4)).toBeCloseTo(4, 10)
    expect(calculateChangePctFromPriceAndChange('1,080', '80')).toBeCloseTo(8, 10)
    expect(calculateChangePctFromPriceAndChange(0.5, 0.05)).toBeCloseTo(11.1111111, 5)
    expect(calculateChangePctFromPriceAndChange(10, 10)).toBeNull() // prevClose = 0
    expect(calculateChangePctFromPriceAndChange(10, 15)).toBeNull() // prevClose < 0
    expect(calculateChangePctFromPriceAndChange(null, 0.4)).toBeNull()
    expect(calculateChangePctFromPriceAndChange(10, null)).toBeNull()

    const holdings = [{ code: '2330', name: '台積電', qty: 1, cost: 10, type: '股票' }]
    const tagged = tagDayQuotes(holdings, {
      marketDate: '2026-12-23',
      prices: { 2330: { price: 10.4, change: 0.4, asOf: '2026-12-23' } },
    })
    expect(buildQuoteDayReport(tagged)?.changes[0]?.changePct).toBeCloseTo(4, 10)

    const fixed = buildFixedClosingChanges(
      holdings,
      { 2330: { close: 10.4, change: 0.4, asOf: '2026-12-23' } },
      '2026-12-23'
    )
    expect(fixed.changes[0]?.changePct).toBeCloseTo(4, 10)

    const note = buildFixedMarketNote({
      kind: 'closing',
      dataDate: '2026-12-23',
      holdings,
      closePrices: { 2330: { close: 10.4, change: 0.4, asOf: '2026-12-23' } },
    })
    const topMovers = note.blocks.find((b) => b.id === 'top-movers')
    expect(topMovers?.rows?.[0]?.[2]).toBe('+4.0%')

    // todayPriorityRanking derives dailyPct via calculateChangePctFromPriceAndChange and verifies sortValue day P&L
    const ranked = rankTodayPriority({
      holdings: [
        {
          code: '2330',
          name: '台積電',
          qty: 1000,
          cost: 100,
          price: 106,
          dayQuote: { day: '2026-12-23', current: true, price: 106, change: 6 },
        },
      ],
      totalVal: 212000,
      todayDay: '2026-12-23',
    })
    expect(ranked.items[0]?.kind).toBe('daily-move')
    expect(ranked.items[0]?.evidence).toContain('6.00%')
    expect(ranked.items[0]?.sortValue).toBe(6000)
  })
})

describe('PD-98 Rule 8: buy weighted-average cost canonicalization', () => {
  it('computes unrounded weighted average cost, keeps persisted 4dp parity, and shares formula with previewTradeApply', () => {
    // 3 shares costing 100 total -> unrounded 33.333333..., persisted 33.3333
    expect(
      calculateBuyWeightedAverageCost({
        existingQty: 0,
        existingCost: null,
        buyQty: 3,
        buyPrice: 33.33,
        fee: 0.01,
        tax: 0,
      })
    ).toBeCloseTo(100 / 3, 10)

    // Boundaries: 1 share + 0.4 price, cost 0, missing cost, missing qty, "1,080", warrant
    expect(
      calculateBuyWeightedAverageCost({
        existingQty: 0,
        existingCost: null,
        buyQty: 1,
        buyPrice: 0.4,
      })
    ).toBeCloseTo(0.4, 10)
    expect(
      calculateBuyWeightedAverageCost({
        existingQty: 100,
        existingCost: 0,
        buyQty: 100,
        buyPrice: 10,
      })
    ).toBe(5)
    expect(
      calculateBuyWeightedAverageCost({
        existingQty: 100,
        existingCost: null,
        buyQty: 100,
        buyPrice: 10,
      })
    ).toBeNull()
    expect(
      calculateBuyWeightedAverageCost({
        existingQty: 0,
        existingCost: null,
        buyQty: null,
        buyPrice: 10,
      })
    ).toBeNull()
    expect(
      calculateBuyWeightedAverageCost({
        existingQty: '1,080',
        existingCost: '1,000',
        buyQty: '1,080',
        buyPrice: '1,080',
        fee: '1,080',
      })
    ).toBeCloseTo((1080 * 1000 + 1080 * 1080 + 1080) / 2160, 10)
    expect(
      calculateBuyWeightedAverageCost({
        existingQty: 500,
        existingCost: 0.4,
        buyQty: 500,
        buyPrice: 0.6,
        fee: 20,
      })
    ).toBeCloseTo(0.52, 10)

    // Rule 4 parity: identical trade batch produces exact same stored 4dp average cost
    const initialHoldings = [
      { code: '2330', name: '台積電', qty: 1, cost: 33.3333, price: 40, type: '股票' },
    ]
    const trades = [
      {
        code: '2330',
        name: '台積電',
        action: '買進',
        qty: 2,
        price: 33.33,
        fee: 0.01,
        tax: 0,
        date: '2026-12-23',
      },
      {
        code: '2317',
        name: '鴻海',
        action: '買進',
        qty: 3,
        price: 33.33,
        fee: 0.01,
        tax: 0,
        date: '2026-12-23',
      },
    ]
    const applied = trades.reduce(
      (rows, trade) => applyTradeEntryToHoldings(rows, trade),
      initialHoldings
    )
    expect(applied.find((h) => h.code === '2330')?.cost).toBe(
      Math.round(((33.3333 * 1 + (33.33 * 2 + 0.01)) / 3) * 10000) / 10000
    )
    expect(applied.find((h) => h.code === '2317')?.cost).toBe(33.3333)

    // previewTradeApply uses unrounded intermediate cost (10000/300 = 33.333333...) vs 4dp (33.3333):
    // Selling 300 @ 40 => unrounded gives 300*(40 - 100/3) = 2000.00, while 4dp rounded 33.3333 gives 2000.01!
    const preview = previewTradeApply({
      holdings: [],
      trades: [
        {
          code: '2317',
          name: '鴻海',
          action: '買進',
          qty: 300,
          price: 33.33,
          fee: 1,
          tax: 0,
          date: '2026-12-23',
          time: '09:05',
        },
        {
          code: '2317',
          name: '鴻海',
          action: '賣出',
          qty: 300,
          price: 40,
          fee: 0,
          tax: 0,
          date: '2026-12-23',
          time: '10:05',
        },
      ],
    })
    expect(preview.realizedPnl).toBe(2000)
  })

  it('Rule 4 persisted 4dp average-cost parity: matches legacy Math.round(x * 10000) / 10000 on report examples and 3,000 fixed-seed trades', () => {
    // Report Major 4 counterexamples: must persist 10.0087 and 100.0501 verbatim
    const ex1 = applyTradeEntryToHoldings([], {
      code: '2330',
      name: '台積電',
      action: '買進',
      qty: 800,
      price: 10,
      fee: 7,
      tax: 0,
      date: '2026-12-23',
    })
    expect(ex1[0]?.cost).toBe(10.0087)

    const ex2 = applyTradeEntryToHoldings(
      [{ code: '2330', name: '台積電', qty: 1000, cost: 100.0003, price: 100, type: '股票' }],
      {
        code: '2330',
        name: '台積電',
        action: '買進',
        qty: 1000,
        price: 100,
        fee: 100,
        tax: 0,
        date: '2026-12-23',
      }
    )
    expect(ex2[0]?.cost).toBe(100.0501)

    // Fix-8: 精確值 7.90415，正式版 46475f14 因為浮點誤差得 7.9041，這是刻意接受的差異
    const ex3Step1 = applyTradeEntryToHoldings([], {
      code: '2330',
      name: '台積電',
      action: '買進',
      qty: 64,
      price: 7.84,
      fee: 1,
      tax: 0,
      date: '2026-12-23',
    })
    const ex3Step2 = applyTradeEntryToHoldings(ex3Step1, {
      code: '2330',
      name: '台積電',
      action: '買進',
      qty: 32,
      price: 7.97,
      fee: 1,
      tax: 0,
      date: '2026-12-23',
    })
    expect(ex3Step2[0]?.cost).toBe(7.9042)

    const ex2Preview = previewTradeApply({
      holdings: [
        { code: '2330', name: '台積電', qty: 1000, cost: 100.0003, price: 100, type: '股票' },
      ],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 100,
          fee: 100,
          tax: 0,
          date: '2026-12-23',
          time: '09:05',
        },
        {
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 500,
          price: 105,
          fee: 0,
          tax: 0,
          date: '2026-12-23',
          time: '10:05',
        },
      ],
    })
    expect(ex2Preview.after[0]?.cost).toBe(100.0501)
    expect(ex2Preview.trades[1]?.realizedCost).toBe(100.0501)

    // 鎖住存檔相容，不是第二份規則
    const legacyRoundMoney = (value) => Math.round(value * 10000) / 10000
    const legacyApplyTrade = (currentQty, currentCost, trade) => {
      if (trade.action === '買進') {
        const nextQty = currentQty + trade.qty
        const totalCost = currentQty * currentCost + (trade.qty * trade.price + trade.fee)
        return { qty: nextQty, cost: legacyRoundMoney(totalCost / nextQty) }
      }
      const nextQty = Math.max(0, currentQty - trade.qty)
      return { qty: nextQty, cost: nextQty > 0 ? currentCost : 0 }
    }

    let seed = 0x51a7c0de
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed
    }

    let holdings = []
    let legacyQty = 0
    let legacyCost = 0
    let diffs = 0
    for (let i = 0; i < 3000; i += 1) {
      const canSell = legacyQty > 0 && nextRand() % 3 === 0
      const qty = canSell ? (nextRand() % legacyQty) + 1 : (nextRand() % 5000) + 1
      const price = ((nextRand() % 200000) + 10) / 100
      const fee = nextRand() % 500
      const trade = {
        code: '2330',
        name: '台積電',
        action: canSell ? '賣出' : '買進',
        qty,
        price,
        fee,
        tax: 0,
        date: '2026-12-23',
      }
      holdings = applyTradeEntryToHoldings(holdings, trade)
      const legacyNext = legacyApplyTrade(legacyQty, legacyCost, trade)
      legacyQty = legacyNext.qty
      legacyCost = legacyNext.cost
      const actualRow = holdings.find((h) => h.code === '2330')
      const actualCost = actualRow ? actualRow.cost : 0
      const actualQty = actualRow ? actualRow.qty : 0
      if (actualQty !== legacyQty || actualCost !== legacyCost) {
        diffs += 1
      }
    }
    expect(diffs).toBe(0)
  })
})

describe('Fix-CI-1: non-finite unrealized P&L preservation', () => {
  it('preserves Infinity when subtracting cost from an infinite market value while keeping NaN/boolean/null/unreadable as null', () => {
    expect(calculateUnrealizedPnlFromValueAndCost(Infinity, 0)).toBe(Infinity)
    expect(calculateUnrealizedPnlFromValueAndCost(Infinity, 100)).toBe(Infinity)
    expect(calculateUnrealizedPnlFromValueAndCost(-Infinity, 100)).toBe(-Infinity)
    expect(calculateHoldingUnrealizedPnl(100, 1e308, 0)).toBe(Infinity)
    expect(Object.is(calculateUnrealizedPnlFromValueAndCost(-0, 0), 0)).toBe(true)
    expect(calculateUnrealizedPnlFromValueAndCost('1,080', '1,000')).toBe(80)
    expect(calculateUnrealizedPnlFromValueAndCost(NaN, 100)).toBeNull()
    expect(calculateUnrealizedPnlFromValueAndCost(true, 100)).toBeNull()
    expect(calculateUnrealizedPnlFromValueAndCost(null, 100)).toBeNull()
    expect(calculateUnrealizedPnlFromValueAndCost('', 100)).toBeNull()
  })

  it('aggregateHoldingMetrics does not produce a finite pnl when one holding overflows to Infinity', () => {
    const aggregate = aggregateHoldingMetrics([
      { code: '2330', qty: 2, cost: 100, price: 110, type: '股票' },
      { code: '2317', qty: 1e308, cost: 0, price: 100, type: '股票' },
    ])
    expect(Number.isFinite(aggregate.pnl)).toBe(false)
  })
})
