// @ts-check
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  getHoldingMarketValue,
  getHoldingReturnPct,
  getHoldingUnrealizedPnl,
  groupHoldingsByStrategy,
  normalizeHoldingMetrics,
  normalizeHoldings,
  resolveHoldingMarketValue,
  resolveHoldingPrice,
} from '../../src/lib/holdings.js'
import {
  aggregateHoldingMetrics,
  getHoldingDisplayMetric,
} from '../../src/lib/holdingDisplayMetrics.js'
import {
  calculateChangePctFromPriceAndChange,
  summarizeDayValuation,
  tagDayQuotes,
} from '../../src/lib/dayValuation.js'
import {
  extractPreviousSessionCloseFromTwsePayload,
  extractQuotesFromTwsePayload,
} from '../../src/lib/marketSyncRuntime.js'
import { fetchMarketQuotesWithDegradedFallback } from '../../src/lib/marketQuoteFallback.js'
import {
  buildOfficialCloseQuotes,
  overlayOfficialClose,
} from '../../src/lib/officialCloseOverlay.js'
import { buildFixedClosingChanges } from '../../src/lib/fixedClosingReport.js'
import { buildFixedMarketNote } from '../../src/lib/fixedMarketNote.js'
import {
  buildDailyChanges,
  buildMarketContextFromIndexData,
} from '../../src/lib/dailyAnalysisRuntime.js'
import { fetchQuotes as fetchTwsePublicQuotes } from '../../src/lib/dataAdapters/twsePublicAdapter.js'
import { valueHoldingsFromCloseSnapshot } from '../../src/lib/closeSnapshotValuation.js'
import { buildStressTestSnapshot } from '../../src/lib/stressTestRuntime.js'
import {
  HoldingsAggregateOnlyPanel,
  computeHoldingsAggregate,
} from '../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'
import {
  buildHoldingGlanceRows,
  classifyHoldingWinLoss,
  countWinsLosses,
  summarizeHoldingsGlance,
} from '../../src/lib/holdingsGlanceMetrics.js'
import { buildHoldingsFilterModel } from '../../src/lib/holdingsFilters.js'
import { HoldingsGlanceViews } from '../../src/components/holdings/HoldingsGlanceViews.jsx'
import { computePricePositionSummary } from '../../src/components/holdings/PricePositionBar.jsx'
import { useHoldingsStore } from '../../src/stores/holdingsStore.js'
import {
  parseFormattedNumber,
  roundDecimal,
  roundForSignedDisplay,
} from '../../src/lib/numericUtils.js'
import { summarizeClosedEventHitRate } from '../../src/lib/eventUtils.js'
import { buildWeeklyReportTemplate } from '../../src/lib/promptTemplateCatalog.js'
import { buildWeeklyPdfData, buildWeeklyPdfDefinition } from '../../src/lib/weeklyPdfBuilder.js'
import { buildWeeklyPdfDataFromViewModel } from '../../src/lib/weeklyExportAdapters.js'
import { formatDashboardSignedPct } from '../../src/components/overview/DashboardPanel.jsx'
import { resolveStopLossState } from '../../src/lib/stopLossState.js'
import { roundReturnPct } from '../../src/lib/holdingMath.js'
import { buildTodayActions } from '../../src/lib/holdingsActionRail.js'
import { pnlBand } from '../../src/lib/brainRuntime.js'

const FIXED_DAY = '2026-12-23'
const FIXED_FETCHED_AT = '2026-12-23T14:00:00+08:00'

describe('PD-108 Group A: unrounded holding metrics across all outlets (M1, M2, M3)', () => {
  it('M1 & M2: two 11-share rows (+4.4 pnl, 114.4 value) agree across header, aggregate-only, close snapshot, stress test, glance, strategy, and store', () => {
    const rawHoldings = [
      { code: '2330', name: '台積電', type: '股票', qty: 11, cost: 10, price: 10.4 },
      { code: '2317', name: '鴻海', type: '股票', qty: 11, cost: 10, price: 10.4 },
    ]
    const normalized = normalizeHoldings(rawHoldings)
    // A4: persisted format still rounds value/pnl to whole yuan and pct to 2dp.
    expect(normalized[0].value).toBe(114)
    expect(normalized[0].pnl).toBe(4)
    expect(normalized[0].pct).toBe(4)

    const priceMap = {
      2330: {
        price: 10.4,
        yesterday: 10,
        change: 0.4,
        asOf: FIXED_DAY,
        fetchedAt: FIXED_FETCHED_AT,
      },
      2317: {
        price: 10.4,
        yesterday: 10,
        change: 0.4,
        asOf: FIXED_DAY,
        fetchedAt: FIXED_FETCHED_AT,
      },
    }
    const tagged = tagDayQuotes(normalized, { marketDate: FIXED_DAY, prices: priceMap })
    const dayVal = summarizeDayValuation(tagged)
    const aggPanel = computeHoldingsAggregate(tagged)
    const aggPanelHtml = renderToStaticMarkup(
      createElement(HoldingsAggregateOnlyPanel, { holdings: tagged })
    )
    const closeSnap = valueHoldingsFromCloseSnapshot(normalized, {
      prices: { 2330: { close: 10.4 }, 2317: { close: 10.4 } },
    })
    const stress = buildStressTestSnapshot({
      holdings: normalized,
      priceMap,
      resolveHoldingPrice: (h) => h.price,
      getHoldingUnrealizedPnl,
      getHoldingReturnPct,
    })
    const glance = summarizeHoldingsGlance(tagged, null, 'cumulative')
    const glanceRows = buildHoldingGlanceRows({ holdings: tagged })
    const strategy = groupHoldingsByStrategy(normalized)

    useHoldingsStore.setState({ holdings: normalized })
    const storeSummary = useHoldingsStore.getState().getHoldingsSummary()

    // Unrounded totals: value = 228.8 (-> 229), pnl = 8.8 (-> +9), retPct = 4.0%
    expect(dayVal.totalValue).toBeCloseTo(228.8, 10)
    expect(aggPanel.totalValue).toBeCloseTo(228.8, 10)
    expect(closeSnap.aggregate.pricedValue).toBeCloseTo(228.8, 10)
    expect(stress.totalValue).toBe(229)
    expect(strategy.includedValue).toBeCloseTo(228.8, 10)
    expect(storeSummary.totalValue).toBeCloseTo(228.8, 10)
    expect(glanceRows.reduce((s, r) => s + (r.marketValue ?? 0), 0)).toBeCloseTo(228.8, 10)

    expect(dayVal.totalPnl).toBeCloseTo(8.8, 10)
    expect(aggPanel.totalPnl).toBeCloseTo(8.8, 10)
    expect(closeSnap.aggregate.pnl).toBeCloseTo(8.8, 10)
    expect(glance.netPnl).toBeCloseTo(8.8, 10)
    expect(storeSummary.totalPnl).toBeCloseTo(8.8, 10)

    expect(dayVal.totalRetPct).toBeCloseTo(4, 10)
    expect(aggPanel.totalReturnPct).toBeCloseTo(4, 10)
    expect(closeSnap.aggregate.retPct).toBeCloseTo(4, 10)
    expect(storeSummary.totalRetPct).toBeCloseTo(4, 10)

    expect(aggPanelHtml).toContain('$229')
    expect(aggPanelHtml).toContain('+$9')
    expect(aggPanelHtml).toContain('+4.0%')
  })

  it('M1 odd-lot & A1: two 1-share rows (+0.4 pnl each) stay profitable in aggregate-only and PDF top contributors', () => {
    const normalized = normalizeHoldings([
      { code: '2330', name: '台積電', type: '股票', qty: 1, cost: 10, price: 10.4 },
      { code: '2317', name: '鴻海', type: '股票', qty: 1, cost: 10, price: 10.4 },
    ])
    expect(normalized[0].pnl).toBe(0) // persisted rounded integer
    const tagged = tagDayQuotes(normalized, {
      marketDate: FIXED_DAY,
      prices: {
        2330: {
          price: 10.4,
          yesterday: 10,
          change: 0.4,
          asOf: FIXED_DAY,
          fetchedAt: FIXED_FETCHED_AT,
        },
        2317: {
          price: 10.4,
          yesterday: 10,
          change: 0.4,
          asOf: FIXED_DAY,
          fetchedAt: FIXED_FETCHED_AT,
        },
      },
    })
    const dayVal = summarizeDayValuation(tagged)
    const aggPanel = computeHoldingsAggregate(tagged)
    expect(dayVal.totalPnl).toBeCloseTo(0.8, 10)
    expect(aggPanel.totalPnl).toBeCloseTo(0.8, 10)
    expect(aggPanel.totalReturnPct).toBeCloseTo(4, 10)
    expect(aggPanel.profitableCount).toBe(2)
    expect(aggPanel.flatCount).toBe(0)

    // A1: PDF top contributors uses unrounded pnl so both 1-share winners appear (never '無')
    const pdfData = buildWeeklyPdfData({
      holdings: normalized,
      generatedAt: '2026-12-23T15:00:00+08:00',
    })
    expect(pdfData.topContributors).toHaveLength(2)
    expect(pdfData.topContributors.map((r) => r.code)).toEqual(['2330', '2317'])
  })

  it('A2: negative half-yuan (-1.5) rounds consistently to -1 via roundDecimal across aggregate-only and PDF', () => {
    const row = normalizeHoldingMetrics({
      code: '2330',
      name: '台積電',
      type: '股票',
      qty: 1,
      cost: 11.5,
      price: 10,
    })
    const aggHtml = renderToStaticMarkup(
      createElement(HoldingsAggregateOnlyPanel, { holdings: [row] })
    )
    expect(aggHtml).toContain('−$1')

    const pdfData = buildWeeklyPdfData({
      holdings: [row],
      totalVal: 10,
      totalPnl: -1.5,
      generatedAt: '2026-12-23T15:00:00+08:00',
    })
    expect(pdfData.topDrags).toHaveLength(1)
    expect(pdfData.topDrags[0].pnl).toBeCloseTo(-1.5, 10)
    const pdfDef = buildWeeklyPdfDefinition(pdfData)
    expect(JSON.stringify(pdfDef.content)).toContain('-1')
    expect(JSON.stringify(pdfDef.content)).not.toContain('-1.5')
    expect(JSON.stringify(pdfDef.content)).not.toContain('-2')
    // M1: roundForSignedDisplay delegates to roundDecimal so half-yuan boundaries agree everywhere.
    expect([-1.5, -0.5, 0.5, 1.5, 2.5].map((v) => roundForSignedDisplay(v, 0))).toEqual([
      -1, 0, 1, 2, 3,
    ])
    expect([-1.5, -0.5, 0.5, 1.5, 2.5].map((v) => roundDecimal(v, 0))).toEqual([-1, 0, 1, 2, 3])
  })

  it('M2: roundDecimal and roundForSignedDisplay snap IEEE-754 division tails within 1e-9 of half-step', () => {
    const row20 = normalizeHoldingMetrics({
      code: '2330',
      name: '台積電',
      type: '股票',
      qty: 7,
      cost: 20,
      price: 20.15,
    })
    const row10368 = normalizeHoldingMetrics({
      code: '2317',
      name: '鴻海',
      type: '股票',
      qty: 7,
      cost: 10.368,
      price: 16.2,
    })
    expect(roundForSignedDisplay(getHoldingReturnPct(row20), 1)).toBe(0.8)
    expect(roundForSignedDisplay(getHoldingReturnPct(row10368), 1)).toBe(56.3)
    expect(
      computePricePositionSummary({ cost: 20, currentPrice: 20.15, targetPrice: null }).text
    ).toBe('+0.8% 超過成本')
    expect(
      computePricePositionSummary({ cost: 10.368, currentPrice: 16.2, targetPrice: null }).text
    ).toBe('+56.3% 超過成本')

    // fix-2b: 7 shares, cost 12.8, price 10 => -21.875% rounds via roundDecimal to -21.87% across PDF detail, KPI, and dashboard.
    const negHalfRow = normalizeHoldingMetrics({
      code: '2330',
      name: '台積電',
      type: '股票',
      qty: 7,
      cost: 12.8,
      price: 10,
    })
    const negHalfSnapshot = {
      asOf: FIXED_DAY,
      prices: { 2330: { close: 10 } },
    }
    const negHalfVal = valueHoldingsFromCloseSnapshot([negHalfRow], negHalfSnapshot)
    const negHalfPdfDef = buildWeeklyPdfDataFromViewModel({
      portfolioName: '持倉看板',
      complianceMode: 'retail',
      closePrice: { state: 'certified', snapshot: negHalfSnapshot },
      holdingValuationNeed: 'needed',
      valuationUnavailable: false,
      partial: false,
      degraded: false,
      valuation: negHalfVal,
      watchlist: [],
      watchlistRows: [],
      tradeLog: [],
      newsEvents: [],
    })
    const pdfText = JSON.stringify(negHalfPdfDef.content)
    expect(pdfText).toContain('-21.87%')
    expect(pdfText).not.toContain('-21.88%')
    expect(formatDashboardSignedPct(getHoldingReturnPct(negHalfRow))).toBe('-21.87%')
  })

  it('M3 & A3: cost 10.05/price 11 (1000 shares) and cost 20/price 20.05 (7 shares) agree across AgateView and PricePositionBar', () => {
    const m3Row = normalizeHoldingMetrics({
      code: '2330',
      name: '台積電',
      type: '股票',
      qty: 1000,
      cost: 10.05,
      price: 11,
    })
    expect(m3Row.pct).toBe(9.45) // persisted 2dp unchanged
    expect(getHoldingReturnPct(m3Row)).toBeCloseTo(((11 - 10.05) / 10.05) * 100, 10)
    expect(getHoldingDisplayMetric(m3Row).pct).toBeCloseTo(((11 - 10.05) / 10.05) * 100, 10)
    expect(
      computePricePositionSummary({ cost: 10.05, currentPrice: 11, targetPrice: null }).text
    ).toBe('+9.5% 超過成本')
    const m3Agate = renderToStaticMarkup(
      createElement(HoldingsGlanceViews, {
        holdings: [m3Row],
        viewMode: 'agate',
        metricMode: 'cumulative',
      })
    )
    expect(m3Agate).toContain('+9.5%')
    expect(m3Agate).not.toContain('+9.4%')

    // A3: qty=7 vs qty=1 must yield identical qty-independent return % (+0.3% on both surfaces)
    const a3Row = normalizeHoldingMetrics({
      code: '2317',
      name: '鴻海',
      type: '股票',
      qty: 7,
      cost: 20,
      price: 20.05,
    })
    const a3Bar = computePricePositionSummary({ cost: 20, currentPrice: 20.05, targetPrice: null })
    expect(getHoldingReturnPct(a3Row)).toBe(a3Bar.gainPct)
    expect(a3Bar.text).toBe('+0.3% 超過成本')
    const a3Agate = renderToStaticMarkup(
      createElement(HoldingsGlanceViews, {
        holdings: [a3Row],
        viewMode: 'agate',
        metricMode: 'cumulative',
      })
    )
    expect(a3Agate).toContain('+0.3%')
    expect(a3Agate).not.toContain('+0.2%')
  })

  it('A4: preserves numeric and formatted-string stored value/pnl/pct for aggregate-only rows without price/qty/cost', () => {
    const numericPartner = { code: 'AGG', name: '夥伴合計', value: 1000, pnl: 50, pct: 5 }
    expect(resolveHoldingMarketValue(numericPartner)).toBe(1000)
    expect(getHoldingUnrealizedPnl(numericPartner)).toBe(50)
    expect(getHoldingReturnPct(numericPartner)).toBe(5)
    expect(computeHoldingsAggregate([numericPartner])).toMatchObject({
      totalValue: 1000,
      totalPnl: 50,
      profitableCount: 1,
      flatCount: 0,
    })

    const stringPartner = { value: '1,200', pnl: '1,000', pct: '5' }
    expect(resolveHoldingMarketValue(stringPartner)).toBe(1200)
    expect(getHoldingUnrealizedPnl(stringPartner)).toBe(1000)
    expect(getHoldingReturnPct(stringPartner)).toBe(5)
    expect(computeHoldingsAggregate([stringPartner])).toMatchObject({
      totalValue: 1200,
      totalPnl: 1000,
      profitableCount: 1,
      flatCount: 0,
    })

    const negStringPartner = { value: '1,200', pnl: '-50' }
    expect(computeHoldingsAggregate([negStringPartner])).toMatchObject({
      totalValue: 1200,
      totalPnl: -50,
      losingCount: 1,
      flatCount: 0,
    })

    // Invalid stored values (boolean / null / blank) remain rejected
    expect(getHoldingUnrealizedPnl({ value: '1,200', pnl: true })).toBe(0)
    expect(getHoldingUnrealizedPnl({ value: '1,200', pnl: null })).toBe(0)
    expect(getHoldingUnrealizedPnl({ value: '1,200', pnl: '   ' })).toBe(0)
  })

  it('A5: partial missing quote in buildDailyChanges keeps persisted whole-yuan totalPnl and 2dp totalPct', () => {
    const changes = buildDailyChanges({
      holdings: [
        { code: '2330', name: '台積電', type: '股票', qty: 10, cost: 100, price: 105 },
        {
          code: '2317',
          name: '鴻海',
          type: '股票',
          qty: 11,
          cost: 10.05,
          price: 11,
          asOf: '2026-12-22',
        },
      ],
      priceMap: {
        2330: { price: 106, yesterday: 105, change: 1, changePct: 0.95238, asOf: FIXED_DAY },
      },
      resolveHoldingPrice,
      getHoldingUnrealizedPnl,
      getHoldingReturnPct,
    })
    const fallbackRow = changes.find((c) => c.code === '2317')
    expect(fallbackRow?.totalPnl).toBe(10)
    expect(fallbackRow?.totalPct).toBe(9.45)
  })

  it('A8 & m2: all-invalid-qty yields pricedCount=0 / pnl=null, and store excludes missing-price rows', () => {
    const invalidAgg = aggregateHoldingMetrics([
      { code: '2330', name: '台積電', type: '股票', qty: 'N/A', cost: 10, price: 10.4 },
    ])
    expect(invalidAgg.pricedCount).toBe(0)
    expect(invalidAgg.invalidQtyCount).toBe(1)
    expect(invalidAgg.pnl).toBeNull()

    useHoldingsStore.setState({
      holdings: [{ code: '2308', name: '台達電', qty: 100, cost: 300, price: null }],
    })
    expect(useHoldingsStore.getState().getHoldingsSummary()).toMatchObject({
      totalValue: 0,
      totalCost: 0,
      totalPnl: null,
      totalRetPct: null,
    })
  })

  it('cross-outlet parity: mixed portfolio (odd-lot, 3-digit cost, zero-cost, missing price, missing cost, comma strings) produces identical totals everywhere including store', () => {
    const rawHoldings = [
      { code: '2330', name: '台積電', type: '股票', qty: 11, cost: 10, price: 10.4 },
      { code: '2317', name: '鴻海', type: '股票', qty: 17, cost: 123.45, price: 130.2 },
      { code: '2454', name: '聯發科', type: '股票', qty: 11, cost: 0, price: 10.4 },
      { code: '2308', name: '台達電', type: '股票', qty: 100, cost: 300, price: null },
      { code: '2412', name: '中華電', type: '股票', qty: 11, cost: null, price: 10.4 },
      {
        code: '2303',
        name: '聯電',
        type: '股票',
        qty: '1,001',
        cost: '1,000.5',
        price: '1,050.25',
      },
    ]
    const normalized = normalizeHoldings(rawHoldings)
    const priceMap = {
      2330: {
        price: 10.4,
        yesterday: 10,
        change: 0.4,
        asOf: FIXED_DAY,
        fetchedAt: FIXED_FETCHED_AT,
      },
      2317: {
        price: 130.2,
        yesterday: 125,
        change: 5.2,
        asOf: FIXED_DAY,
        fetchedAt: FIXED_FETCHED_AT,
      },
      2454: {
        price: 10.4,
        yesterday: 10,
        change: 0.4,
        asOf: FIXED_DAY,
        fetchedAt: FIXED_FETCHED_AT,
      },
      2412: {
        price: 10.4,
        yesterday: 10,
        change: 0.4,
        asOf: FIXED_DAY,
        fetchedAt: FIXED_FETCHED_AT,
      },
      2303: {
        price: 1050.25,
        yesterday: 1000,
        change: 50.25,
        asOf: FIXED_DAY,
        fetchedAt: FIXED_FETCHED_AT,
      },
    }
    const tagged = tagDayQuotes(normalized, { marketDate: FIXED_DAY, prices: priceMap })

    const dayVal = summarizeDayValuation(tagged)
    const displayAgg = aggregateHoldingMetrics(normalized)
    const aggPanel = computeHoldingsAggregate(tagged)
    const closeSnap = valueHoldingsFromCloseSnapshot(rawHoldings, {
      prices: {
        2330: { close: 10.4 },
        2317: { close: 130.2 },
        2454: { close: 10.4 },
        2412: { close: 10.4 },
        2303: { close: 1050.25 },
      },
    })
    const glance = summarizeHoldingsGlance(tagged, null, 'cumulative')
    const stress = buildStressTestSnapshot({
      holdings: normalized,
      priceMap,
      resolveHoldingPrice: (h) => (h.code === '2308' ? 0 : h.price),
      getHoldingUnrealizedPnl,
      getHoldingReturnPct,
    })
    useHoldingsStore.setState({ holdings: normalized })
    const storeSummary = useHoldingsStore.getState().getHoldingsSummary()

    const expectedValue = 114.4 + 2213.4 + 114.4 + 114.4 + 1051300.25
    const expectedPnl = 4.4 + 114.75 + 114.4 + 49799.75
    const expectedCostedBasis = 11 * 10 + 17 * 123.45 + 1001 * 1000.5
    const expectedCostedPnl = 4.4 + 114.75 + 49799.75
    const expectedRetPct = (expectedCostedPnl / expectedCostedBasis) * 100

    for (const value of [
      dayVal.totalValue,
      displayAgg.pricedValue,
      aggPanel.totalValue,
      closeSnap.aggregate.pricedValue,
      storeSummary.totalValue,
    ]) {
      expect(value).toBeCloseTo(expectedValue, 8)
    }
    expect(stress.totalValue).toBe(roundDecimal(expectedValue, 0))

    for (const pnl of [
      dayVal.totalPnl,
      displayAgg.pnl,
      aggPanel.totalPnl,
      closeSnap.aggregate.pnl,
      glance.netPnl,
      storeSummary.totalPnl,
    ]) {
      expect(pnl).toBeCloseTo(expectedPnl, 8)
    }

    for (const retPct of [
      dayVal.totalRetPct,
      displayAgg.retPct,
      aggPanel.totalReturnPct,
      closeSnap.aggregate.retPct,
      storeSummary.totalRetPct,
    ]) {
      expect(retPct).toBeCloseTo(expectedRetPct, 8)
    }

    expect(getHoldingMarketValue(rawHoldings[5])).toBeCloseTo(1001 * 1050.25, 8)
  })
})

describe('PD-108 Group B: unified closed-event hit rate (M4)', () => {
  it('counts only closed/past events with explicit boolean correct (ignores undefined/null/non-boolean)', () => {
    const events = [
      { status: 'closed', pred: 'up', correct: true },
      { status: 'past', pred: 'down', correct: false },
      { status: 'closed', pred: 'up' },
      { status: 'closed', pred: 'down', correct: null },
      { status: 'closed', pred: 'up', correct: 'true' },
      { status: 'tracking', pred: 'up', correct: true },
      { status: 'pending', pred: 'down', correct: false },
    ]
    expect(summarizeClosedEventHitRate(events)).toEqual({ hits: 1, total: 2 })

    const weekly = buildWeeklyReportTemplate({
      portfolioName: '主組合',
      today: '2026/12/23',
      newsEvents: events,
    })
    expect(weekly).toContain('事件預測命中率：50%（1/2）')
  })
})

describe('PD-108 Group C: unified daily changePct (price - prevClose) / prevClose * 100', () => {
  it('returns exact -0.625 (not -0.6249999999999978) for prevClose=40, price=39.75 across all quote paths', async () => {
    // 1. dayValuation.calculateChangePctFromPriceAndChange
    expect(calculateChangePctFromPriceAndChange(39.75, -0.25)).toBe(-0.625)

    // 2. marketSyncRuntime.extractQuotesFromTwsePayload
    const liveExtracted = extractQuotesFromTwsePayload(
      {
        msgArray: [{ c: '2330', n: '台積電', z: '39.75', y: '40', d: '20261223' }],
      },
      {
        extractBestPrice: (item) => parseFormattedNumber(item?.z),
        extractYesterday: (item) => parseFormattedNumber(item?.y),
      }
    )
    expect(liveExtracted.quotes['2330'].changePct).toBe(-0.625)

    // 3. marketSyncRuntime.extractPreviousSessionCloseFromTwsePayload
    const prevExtracted = extractPreviousSessionCloseFromTwsePayload(
      {
        msgArray: [{ c: '2330', n: '台積電', z: '39.75', y: '40', d: '20261223' }],
      },
      { codes: ['2330'], targetSession: '2026-12-23' }
    )
    expect(prevExtracted['2330'].changePct).toBe(-0.625)

    // 4. marketQuoteFallback.fetchMarketQuotesWithDegradedFallback
    const finmindFallback = await fetchMarketQuotesWithDegradedFallback(['2330', '2317'], {
      now: new Date('2026-12-23T14:00:00+08:00'),
      extractBestPrice: (item) => parseFormattedNumber(item?.z),
      extractYesterday: (item) => parseFormattedNumber(item?.y),
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.includes('/api/twse')) {
          return {
            ok: true,
            json: async () => ({
              degraded: true,
              serverToday: '2026-12-23',
              msgArray: [{ c: '2317', d: '20261223', z: '39.75', y: '40' }],
            }),
          }
        }
        return {
          ok: true,
          json: async () => ({
            data: [
              { date: '2026-12-22', close: 40 },
              { date: '2026-12-23', close: 39.75 },
            ],
          }),
        }
      },
    })
    expect(finmindFallback.quotes['2330'].changePct).toBe(-0.625)
    expect(finmindFallback.quotes['2317'].changePct).toBe(-0.625)

    // 5. officialCloseOverlay (overlayOfficialClose + buildOfficialCloseQuotes Tier 1 & Tier 2)
    const overlayQuotes = { 2330: { price: 39.8, yesterday: 40, change: -0.2, changePct: -0.5 } }
    overlayOfficialClose({
      quotes: overlayQuotes,
      official: { asOf: '2026-12-23', prices: { 2330: { close: 39.75, previousClose: 40 } } },
      requestedCodes: ['2330'],
      observedMarketDate: '2026-12-23',
    })
    expect(overlayQuotes['2330'].changePct).toBe(-0.625)

    const primaryQuotes = { 2330: { price: 39.8, yesterday: 40, change: -0.2, changePct: -0.5 } }
    buildOfficialCloseQuotes({
      quotes: primaryQuotes,
      official: {
        asOf: '2026-12-23',
        prices: {
          2330: { close: 39.75, previousClose: 40 },
          2317: { close: 39.75, previousClose: 40 },
        },
      },
      requestedCodes: ['2330', '2317'],
      observedMarketDate: '2026-12-23',
      failedCodes: ['2317'],
    })
    expect(primaryQuotes['2330'].changePct).toBe(-0.625)
    expect(primaryQuotes['2317'].changePct).toBe(-0.625)

    // 6. fixedClosingReport & fixedMarketNote
    const fixedClosing = buildFixedClosingChanges(
      [{ code: '2330', name: '台積電', qty: 1000, cost: 35, type: '股票' }],
      { 2330: { close: 39.75, previousClose: 40, asOf: '2026-12-23' } },
      '2026-12-23'
    )
    expect(fixedClosing.changes[0].changePct).toBe(-0.625)

    const fixedNote = buildFixedMarketNote({
      kind: 'closing',
      dataDate: '2026-12-23',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 35, type: '股票' }],
      closePrices: { 2330: { close: 39.75, previousClose: 40, asOf: '2026-12-23' } },
    })
    const topMover = fixedNote.blocks.find((b) => b.id === 'top-movers')?.rows?.[0]
    expect(topMover?.[2]).toBe('-0.6%')

    // 7. dailyAnalysisRuntime.buildMarketContextFromIndexData (-0.625 rounded to 2dp via roundDecimal is -0.62%)
    const indexText = buildMarketContextFromIndexData({
      msgArray: [{ n: '加權指數', z: '39.75', y: '40' }],
    })
    expect(indexText).toContain('-0.62%')

    // 8. dataAdapters/twsePublicAdapter.fetchQuotes
    const origFetch = globalThis.fetch
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        msgArray: [{ c: '2330', z: '39.75', y: '40', v: '100' }],
      }),
    })
    try {
      const twsePublic = await fetchTwsePublicQuotes(['2330'])
      expect(twsePublic['2330'].changePct).toBe(-0.625)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

describe('PD-108 Group D: unified win/loss classification', () => {
  it('excludes stale-quote profitable rows identically in countWinsLosses, summarizeHoldingsGlance, holdingsFilters, and HoldingsAggregateOnlyPanel', () => {
    const holdings = [
      {
        code: '2330',
        name: '台積電',
        type: '股票',
        qty: 100,
        cost: 100,
        price: 120,
        dayQuote: { day: FIXED_DAY, current: true, price: 120, change: 2 },
      },
      {
        code: '2317',
        name: '鴻海',
        type: '股票',
        qty: 100,
        cost: 120,
        price: 100,
        dayQuote: { day: FIXED_DAY, current: true, price: 100, change: -2 },
      },
      {
        code: '2454',
        name: '聯發科',
        type: '股票',
        qty: 100,
        cost: 100,
        price: 150,
        dayQuote: { day: FIXED_DAY, current: false, price: null, change: null },
      },
      {
        code: '2308',
        name: '台達電',
        type: '股票',
        qty: 100,
        cost: 100,
        price: 100,
        dayQuote: { day: FIXED_DAY, current: true, price: 100, change: 0 },
      },
    ]

    expect(classifyHoldingWinLoss(holdings[0])).toBe('win')
    expect(classifyHoldingWinLoss(holdings[1])).toBe('loss')
    expect(classifyHoldingWinLoss(holdings[2])).toBe('uncomputed')
    expect(classifyHoldingWinLoss(holdings[3])).toBe('flat')

    const fallbackCounts = countWinsLosses(holdings, 'cumulative')
    const glance = summarizeHoldingsGlance(holdings, null, 'cumulative')
    const filterState = buildHoldingsFilterModel({ holdings, metricMode: 'cumulative' })
    const aggPanel = computeHoldingsAggregate(holdings, { metricMode: 'cumulative' })

    expect(fallbackCounts).toEqual({ wins: 1, losses: 1 })
    expect({ wins: glance.wins, losses: glance.losses }).toEqual({ wins: 1, losses: 1 })
    expect(filterState.rows.filter((r) => r.pnlKey === 'positive')).toHaveLength(1)
    expect(filterState.rows.filter((r) => r.pnlKey === 'negative')).toHaveLength(1)
    expect({ wins: aggPanel.profitableCount, losses: aggPanel.losingCount }).toEqual({
      wins: 1,
      losses: 1,
    })
  })
})

describe('PD-108 fix-1b: threshold return-pct rounding parity (no missed stop-loss)', () => {
  it('returns null on overflow and preserves normal half-step rounding', () => {
    expect(roundReturnPct(1e308, 100)).toBeNull()
    expect(roundReturnPct(100, 1e308)).toBeNull()
    expect(roundReturnPct(1e304, 0.0001)).toBeNull()
    expect(roundReturnPct(2050, 8000)).toBe(25.63)
    expect(roundReturnPct(-2050, 8000)).toBe(-25.62)
  })

  it('repro: exact -12% drawdowns (18.5->16.28, 36.75->32.34, 37->32.56, 73.5->64.68) always trigger stop-loss', () => {
    const cases = [
      { cost: 18.5, price: 16.28 },
      { cost: 36.75, price: 32.34 },
      { cost: 37, price: 32.56 },
      { cost: 73.5, price: 64.68 },
    ]
    for (const { cost, price } of cases) {
      const row = normalizeHoldingMetrics({
        code: '2330',
        name: '台積電',
        type: '股票',
        qty: 1000,
        cost,
        price,
      })
      const metric = getHoldingDisplayMetric(row)
      expect(metric.thresholdPct).toBe(-12)
      expect(resolveStopLossState(row).level).toBe('triggered')
    }
  })

  it('cost 10..300 sweep: every exact 0.88x triggers stop-loss and every exact 0.90x is near stop-loss', () => {
    let checked88 = 0
    let checked90 = 0
    for (let costCents = 1000; costCents <= 30000; costCents += 1) {
      const cost = costCents / 100
      if ((costCents * 88) % 100 === 0) {
        checked88 += 1
        const price = (costCents * 88) / 10000
        const row = normalizeHoldingMetrics({
          code: '2330',
          name: '台積電',
          type: '股票',
          qty: 100,
          cost,
          price,
        })
        expect(resolveStopLossState(row).level).toBe('triggered')
      }
      if ((costCents * 90) % 100 === 0) {
        checked90 += 1
        const price = (costCents * 90) / 10000
        const row = normalizeHoldingMetrics({
          code: '2330',
          name: '台積電',
          type: '股票',
          qty: 100,
          cost,
          price,
        })
        expect(resolveStopLossState(row).level).toBe('near')
      }
    }
    expect(checked88).toBe(1161)
    expect(checked90).toBe(2901)
  })

  it('matches persisted 2dp threshold classification across stopLossState, actionRail, holdingsFilters, and pnlBand', () => {
    const sampleCosts = [10, 18.5, 29, 36.75, 37, 49.75, 50.25, 73.5, 100.25, 123.45, 250]
    const mults = [0.85, 0.88, 0.9, 0.94, 0.95, 1.0, 1.05, 1.1, 1.12, 1.15]
    for (const cost of sampleCosts) {
      for (const mult of mults) {
        const price = Math.round(cost * mult * 100) / 100
        const row = normalizeHoldingMetrics({
          code: '2330',
          name: '台積電',
          type: '股票',
          qty: 100,
          cost,
          price,
        })
        const metric = getHoldingDisplayMetric(row)
        // thresholdPct must match persisted normalizeHoldingMetrics.pct exactly.
        expect(metric.thresholdPct).toBe(row.pct)
        // resolveStopLossState with computed row matches explicit persisted pct.
        expect(resolveStopLossState(row).level).toBe(
          resolveStopLossState(row, { pct: row.pct }).level
        )
        // pnlBand on unrounded pct matches pnlBand on persisted 2dp pct.
        expect(pnlBand(metric.pct)).toBe(pnlBand(row.pct))
        // actionRail risk/dont triggers match persisted 2dp pct thresholds (±10).
        const actions = buildTodayActions({ holdings: [row] })
        expect(actions.dontItems.some((item) => item.body.includes('剛漲多'))).toBe(row.pct >= 10)
        expect(actions.riskItems.some((item) => item.body.includes('回撤'))).toBe(row.pct <= -10)
      }
    }
  })
})
