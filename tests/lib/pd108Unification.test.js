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
import { fetchFinMindFallbackQuotes } from '../../src/lib/marketQuoteFallback.js'
import {
  applyOfficialClosePrimary,
  overlayOfficialClose,
} from '../../src/lib/officialCloseOverlay.js'
import { buildFixedClosingChanges } from '../../src/lib/fixedClosingReport.js'
import { buildFixedMarketNote } from '../../src/lib/fixedMarketNote.js'
import { buildMarketContextFromIndexData } from '../../src/lib/dailyAnalysisRuntime.js'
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
import { parseFormattedNumber, roundDecimal } from '../../src/lib/numericUtils.js'
import { summarizeClosedEventHitRate } from '../../src/lib/eventUtils.js'
import { buildWeeklyReportTemplate } from '../../src/lib/promptTemplateCatalog.js'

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

  it('M1 odd-lot: two 1-share rows (+0.4 pnl each) do not collapse to 0 / flat in aggregate-only', () => {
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
  })

  it('M3: cost 10.05, price 11, 1000 shares shows +9.5% in both AgateView and PricePositionBar (no double rounding)', () => {
    const normalized = normalizeHoldingMetrics({
      code: '2330',
      name: '台積電',
      type: '股票',
      qty: 1000,
      cost: 10.05,
      price: 11,
    })
    // Persisted row keeps 2dp rounded pct (A4)
    expect(normalized.pct).toBe(9.45)

    // Getter & display metric recompute unrounded ~9.452736%
    expect(getHoldingReturnPct(normalized)).toBeCloseTo(((11 - 10.05) / 10.05) * 100, 10)
    expect(getHoldingDisplayMetric(normalized).pct).toBeCloseTo(((11 - 10.05) / 10.05) * 100, 10)

    const priceBar = computePricePositionSummary({
      cost: 10.05,
      currentPrice: 11,
      targetPrice: null,
    })
    expect(priceBar.text).toBe('+9.5% 超過成本')

    const agateHtml = renderToStaticMarkup(
      createElement(HoldingsGlanceViews, {
        holdings: [normalized],
        viewMode: 'agate',
        metricMode: 'cumulative',
      })
    )
    expect(agateHtml).toContain('+9.5%')
    expect(agateHtml).not.toContain('+9.4%')
  })

  it('preserves stored value/pnl/pct fallback for aggregate-only rows without price/qty/cost', () => {
    const partnerRow = { code: 'AGG', name: '夥伴合計', value: 1000, pnl: 50, pct: 5 }
    expect(getHoldingUnrealizedPnl(partnerRow)).toBe(50)
    expect(getHoldingReturnPct(partnerRow)).toBe(5)

    const agg = computeHoldingsAggregate([partnerRow])
    expect(agg.totalValue).toBe(1000)
    expect(agg.totalPnl).toBe(50)
    expect(agg.profitableCount).toBe(1)
  })

  it('cross-outlet parity: mixed portfolio (odd-lot, 3-digit cost, zero-cost, missing price, missing cost, comma strings) produces identical totals everywhere', () => {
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

    // Independent expected values:
    // Priced values: 11*10.4 (114.4) + 17*130.2 (2213.4) + 11*10.4 (114.4) + 11*10.4 (114.4) + 1001*1050.25 (1051300.25)
    const expectedValue = 114.4 + 2213.4 + 114.4 + 114.4 + 1051300.25
    // Known P&L (excludes 2308 missing price, 2412 missing cost; includes 2454 zero-cost):
    // 11*0.4 (4.4) + 17*6.75 (114.75) + 11*10.4 (114.4) + 1001*49.75 (49799.75)
    const expectedPnl = 4.4 + 114.75 + 114.4 + 49799.75
    // Costed subset (excludes 2454 zero-cost too):
    const expectedCostedBasis = 11 * 10 + 17 * 123.45 + 1001 * 1000.5
    const expectedCostedPnl = 4.4 + 114.75 + 49799.75
    const expectedRetPct = (expectedCostedPnl / expectedCostedBasis) * 100

    // Pairwise equality across every outlet
    for (const value of [
      dayVal.totalValue,
      displayAgg.pricedValue,
      aggPanel.totalValue,
      closeSnap.aggregate.pricedValue,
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
    ]) {
      expect(pnl).toBeCloseTo(expectedPnl, 8)
    }

    for (const retPct of [
      dayVal.totalRetPct,
      displayAgg.retPct,
      aggPanel.totalReturnPct,
      closeSnap.aggregate.retPct,
    ]) {
      expect(retPct).toBeCloseTo(expectedRetPct, 8)
    }

    // Sanity check getter directly on comma-string raw row
    expect(getHoldingMarketValue(rawHoldings[5])).toBeCloseTo(1001 * 1050.25, 8)
  })
})

describe('PD-108 Group B: unified closed-event hit rate (M4)', () => {
  it('counts only closed/past events with explicit boolean correct (ignores undefined/null/non-boolean)', () => {
    const events = [
      { status: 'closed', pred: 'up', correct: true },
      { status: 'past', pred: 'down', correct: false },
      { status: 'closed', pred: 'up' }, // correct: undefined must NOT count as miss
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

    // 4. marketQuoteFallback.fetchFinMindFallbackQuotes
    const finmindFallback = await fetchFinMindFallbackQuotes({
      missingCodes: ['2330'],
      observedMarketDate: '2026-12-23',
      finmindStartDate: '2026-12-16',
      finmindEndDate: '2026-12-23',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          data: [
            { date: '2026-12-22', close: 40 },
            { date: '2026-12-23', close: 39.75 },
          ],
        }),
      }),
    })
    expect(finmindFallback.quotes['2330'].changePct).toBe(-0.625)

    // 5. officialCloseOverlay (overlayOfficialClose + applyOfficialClosePrimary Tier 1 & Tier 2)
    const overlayQuotes = { 2330: { price: 39.8, yesterday: 40, change: -0.2, changePct: -0.5 } }
    overlayOfficialClose({
      quotes: overlayQuotes,
      official: { asOf: '2026-12-23', prices: { 2330: { close: 39.75, previousClose: 40 } } },
      requestedCodes: ['2330'],
      observedMarketDate: '2026-12-23',
    })
    expect(overlayQuotes['2330'].changePct).toBe(-0.625)

    const primaryQuotes = { 2330: { price: 39.8, yesterday: 40, change: -0.2, changePct: -0.5 } }
    applyOfficialClosePrimary({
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

    // 7. dailyAnalysisRuntime.buildMarketContextFromIndexData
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

describe('PD-108 Group D: unified win/loss classification across all 4 call sites', () => {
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
        price: 150, // stale profitable quote must NOT count as a win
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
