// @ts-check
/**
 * PD-108 wiring canaries: mutate each canonical helper in memory and prove every external outlet follows.
 * Same-module internal calls cannot be intercepted by module mocks; their outputs are asserted directly
 * in `tests/lib/pd108Unification.test.js`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.resetModules()
  vi.doUnmock('../../src/lib/holdingMath.js')
  vi.doUnmock('../../src/lib/holdings.js')
  vi.doUnmock('../../src/lib/eventUtils.js')
  vi.doUnmock('../../src/lib/dayValuation.js')
  vi.doUnmock('../../src/lib/holdingsGlanceMetrics.js')
})

describe('PD-108 wiring canary: Group A unrounded holding getters & A9 resolveHoldingMarketValue', () => {
  it('routes normalized rows (with stale rounded stored value/pnl/pct) through canonical holdingMath across all outlets', async () => {
    const MV_SENTINEL = 55555
    const PNL_SENTINEL = 4444
    const PCT_SENTINEL = 33.33
    vi.resetModules()
    vi.doMock('../../src/lib/holdingMath.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        calculateHoldingMarketValue: vi.fn(() => MV_SENTINEL),
        calculateHoldingUnrealizedPnl: vi.fn(() => PNL_SENTINEL),
        calculateHoldingReturnPct: vi.fn(() => PCT_SENTINEL),
      }
    })

    const [
      {
        getHoldingMarketValue,
        getHoldingUnrealizedPnl,
        getHoldingReturnPct,
        groupHoldingsByStrategy,
      },
      { aggregateHoldingMetrics, getHoldingDisplayMetric },
      { computeHoldingsAggregate },
      { valueHoldingsFromCloseSnapshot },
      { summarizeDayValuation },
      { summarizeHoldingsGlance },
      { useHoldingsStore },
    ] = await Promise.all([
      import('../../src/lib/holdings.js'),
      import('../../src/lib/holdingDisplayMetrics.js'),
      import('../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'),
      import('../../src/lib/closeSnapshotValuation.js'),
      import('../../src/lib/dayValuation.js'),
      import('../../src/lib/holdingsGlanceMetrics.js'),
      import('../../src/stores/holdingsStore.js'),
    ])

    const row = {
      code: '2330',
      name: '台積電',
      type: '股票',
      qty: 11,
      cost: 10,
      price: 10.4,
      value: 114,
      pnl: 4,
      pct: 4,
      dayQuote: { day: '2026-12-23', current: true, price: 10.4, change: 0.4 },
    }

    expect(getHoldingMarketValue(row)).toBe(MV_SENTINEL)
    expect(getHoldingUnrealizedPnl(row)).toBe(PNL_SENTINEL)
    expect(getHoldingReturnPct(row)).toBe(PCT_SENTINEL)
    expect(getHoldingDisplayMetric(row)).toMatchObject({
      value: MV_SENTINEL,
      pnl: PNL_SENTINEL,
      pct: PCT_SENTINEL,
    })
    expect(aggregateHoldingMetrics([row])).toMatchObject({
      pricedValue: MV_SENTINEL,
      pnl: PNL_SENTINEL,
    })
    expect(summarizeDayValuation([row])).toMatchObject({
      totalValue: MV_SENTINEL,
      totalPnl: PNL_SENTINEL,
    })
    expect(computeHoldingsAggregate([row])).toMatchObject({
      totalValue: MV_SENTINEL,
      totalPnl: PNL_SENTINEL,
    })
    expect(
      valueHoldingsFromCloseSnapshot([row], { prices: { 2330: { close: 10.4 } } }).aggregate
    ).toMatchObject({
      pricedValue: MV_SENTINEL,
      pnl: PNL_SENTINEL,
    })
    expect(summarizeHoldingsGlance([row], null, 'cumulative').netPnl).toBe(PNL_SENTINEL)
    expect(groupHoldingsByStrategy([row]).includedValue).toBe(MV_SENTINEL)

    useHoldingsStore.setState({ holdings: [row] })
    expect(useHoldingsStore.getState().getHoldingsSummary().totalValue).toBe(MV_SENTINEL)
  })

  it('A9 single-point mutation: stubbing resolveHoldingMarketValue moves concentration, portfolioMetrics, aggregateHoldingMetrics, glance rows, and store together', async () => {
    const SENTINEL_BIG = 99000
    const SENTINEL_SMALL = 1000
    vi.resetModules()
    vi.doMock('../../src/lib/holdings.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        resolveHoldingMarketValue: vi.fn((item) =>
          item?.code === '2330' ? SENTINEL_BIG : SENTINEL_SMALL
        ),
      }
    })

    const [
      { calculateConcentration },
      { calculateAnnualizedReturnFromHoldings },
      { aggregateHoldingMetrics },
      { buildHoldingGlanceRows },
      { useHoldingsStore },
    ] = await Promise.all([
      import('../../src/lib/concentrationMetrics.js'),
      import('../../src/lib/portfolioMetrics.js'),
      import('../../src/lib/holdingDisplayMetrics.js'),
      import('../../src/lib/holdingsGlanceMetrics.js'),
      import('../../src/stores/holdingsStore.js'),
    ])

    const rows = [
      { code: '2330', name: '台積電', qty: 11, cost: 10, price: 10.4, value: 114 },
      { code: '2317', name: '鴻海', qty: 11, cost: 10, price: 10.4, value: 114 },
    ]

    // 1. concentrationMetrics
    const conc = calculateConcentration(rows)
    expect(conc.top1Weight).toBeCloseTo(SENTINEL_BIG / (SENTINEL_BIG + SENTINEL_SMALL), 8)

    // 2. portfolioMetrics (terminal cashFlow amount reflects mocked resolveHoldingMarketValue)
    const ann = calculateAnnualizedReturnFromHoldings([rows[0]], {
      now: '2026-12-23',
      tradeLog: [
        {
          code: '2330',
          action: '買進',
          qty: 11,
          price: 10,
          amount: 110,
          fee: 0,
          tax: 0,
          date: '2026-01-02',
        },
      ],
    })
    expect(ann.status).toBe('ok')
    expect(ann.cashFlows.at(-1)?.amount).toBe(SENTINEL_BIG)

    // 3. holdingDisplayMetrics.aggregateHoldingMetrics
    expect(aggregateHoldingMetrics(rows).pricedValue).toBe(SENTINEL_BIG + SENTINEL_SMALL)

    // 4. holdingsGlanceMetrics.buildHoldingGlanceRows (both marketValue and weightPct denominator)
    const glanceRows = buildHoldingGlanceRows({ holdings: rows, metricMode: 'cumulative' })
    expect(glanceRows.find((r) => r.code === '2330')?.marketValue).toBe(SENTINEL_BIG)
    expect(glanceRows.find((r) => r.code === '2330')?.weightPct).toBeCloseTo(
      (SENTINEL_BIG / (SENTINEL_BIG + SENTINEL_SMALL)) * 100,
      6
    )

    // 5. holdingsStore.getHoldingsSummary
    useHoldingsStore.setState({ holdings: rows })
    expect(useHoldingsStore.getState().getHoldingsSummary().totalValue).toBe(
      SENTINEL_BIG + SENTINEL_SMALL
    )
  })

  it('A9: portfolio value sums resolved market values including a value-only row', async () => {
    const { getPortfolioValue, resolveHoldingMarketValue } =
      await import('../../src/lib/holdings.js')
    const rows = [
      { code: '2330', qty: 11, price: 10.4, value: 114 },
      { code: '2317', value: 200 },
    ]
    const values = rows.map((row) => resolveHoldingMarketValue(row))
    expect(values).toEqual([114.4, 200])
    expect(getPortfolioValue(rows)).toBe(values.reduce((sum, value) => sum + value, 0))
  })
})

describe('PD-108 wiring canary: Group B summarizeClosedEventHitRate', () => {
  it('routes promptTemplateCatalog through summarizeClosedEventHitRate', async () => {
    vi.resetModules()
    vi.doMock('../../src/lib/eventUtils.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        summarizeClosedEventHitRate: vi.fn(() => ({ hits: 7, total: 9 })),
      }
    })

    const { buildWeeklyReportTemplate } = await import('../../src/lib/promptTemplateCatalog.js')
    const md = buildWeeklyReportTemplate({
      portfolioName: '主組合',
      today: '2026/12/23',
      newsEvents: [{ status: 'closed', pred: 'up', correct: true }],
    })
    expect(md).toContain('78%（7/9）')
  })
})

describe('PD-108 wiring canary: Group C calculateChangePctFromPriceAndPrevClose', () => {
  it('routes external daily changePct callers through calculateChangePctFromPriceAndPrevClose', async () => {
    const CHG_SENTINEL = -7.75
    vi.resetModules()
    vi.doMock('../../src/lib/dayValuation.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        calculateChangePctFromPriceAndPrevClose: vi.fn(() => CHG_SENTINEL),
      }
    })

    const [
      { extractQuotesFromTwsePayload, extractPreviousSessionCloseFromTwsePayload },
      { fetchMarketQuotesWithDegradedFallback },
      { overlayOfficialClose, buildOfficialCloseQuotes },
      { buildMarketContextFromIndexData },
      { fetchQuotes },
    ] = await Promise.all([
      import('../../src/lib/marketSyncRuntime.js'),
      import('../../src/lib/marketQuoteFallback.js'),
      import('../../src/lib/officialCloseOverlay.js'),
      import('../../src/lib/dailyAnalysisRuntime.js'),
      import('../../src/lib/dataAdapters/twsePublicAdapter.js'),
    ])

    expect(
      extractQuotesFromTwsePayload(
        { msgArray: [{ c: '2330', n: '台積電', z: '39.75', y: '40', d: '20261223' }] },
        { extractBestPrice: () => 39.75, extractYesterday: () => 40 }
      ).quotes['2330'].changePct
    ).toBe(CHG_SENTINEL)

    expect(
      extractPreviousSessionCloseFromTwsePayload(
        { msgArray: [{ c: '2330', n: '台積電', z: '39.75', y: '40', d: '20261223' }] },
        { codes: ['2330'], targetSession: '2026-12-23' }
      )['2330'].changePct
    ).toBe(CHG_SENTINEL)

    const fb = await fetchMarketQuotesWithDegradedFallback(['2330', '2317'], {
      now: new Date('2026-12-23T14:00:00+08:00'),
      extractBestPrice: () => 39.75,
      extractYesterday: () => 40,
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
    expect(fb.quotes['2330'].changePct).toBe(CHG_SENTINEL)
    expect(fb.quotes['2317'].changePct).toBe(CHG_SENTINEL)

    const q1 = { 2330: { price: 39.8, yesterday: 40, change: -0.2, changePct: -0.5 } }
    overlayOfficialClose({
      quotes: q1,
      official: { asOf: '2026-12-23', prices: { 2330: { close: 39.75, previousClose: 40 } } },
      requestedCodes: ['2330'],
      observedMarketDate: '2026-12-23',
    })
    expect(q1['2330'].changePct).toBe(CHG_SENTINEL)

    const q2 = { 2330: { price: 39.8, yesterday: 40, change: -0.2, changePct: -0.5 } }
    buildOfficialCloseQuotes({
      quotes: q2,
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
    expect(q2['2330'].changePct).toBe(CHG_SENTINEL)
    expect(q2['2317'].changePct).toBe(CHG_SENTINEL)

    expect(
      buildMarketContextFromIndexData({
        msgArray: [{ n: '加權指數', z: '39.75', y: '40' }],
      })
    ).toContain('-7.75%')

    const origFetch = globalThis.fetch
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        msgArray: [{ c: '2330', z: '39.75', y: '40', v: '100' }],
      }),
    })
    try {
      const twsePublic = await fetchQuotes(['2330'])
      expect(twsePublic['2330'].changePct).toBe(CHG_SENTINEL)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

describe('PD-108 wiring canary: Group D classifyHoldingWinLoss', () => {
  it('routes holdingsFilters and HoldingsAggregateOnlyPanel through classifyHoldingWinLoss', async () => {
    vi.resetModules()
    vi.doMock('../../src/lib/holdingsGlanceMetrics.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        classifyHoldingWinLoss: vi.fn(() => 'loss'),
      }
    })

    const [{ buildHoldingsFilterModel }, { computeHoldingsAggregate }] = await Promise.all([
      import('../../src/lib/holdingsFilters.js'),
      import('../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'),
    ])

    const row = {
      code: '2330',
      name: '台積電',
      type: '股票',
      qty: 100,
      cost: 100,
      price: 150,
      dayQuote: { day: '2026-12-23', current: true, price: 150, change: 5 },
    }
    const filterState = buildHoldingsFilterModel({ holdings: [row], metricMode: 'cumulative' })
    const aggPanel = computeHoldingsAggregate([row], { metricMode: 'cumulative' })

    expect(filterState.rows[0]?.pnlKey).toBe('negative')
    expect(aggPanel.profitableCount).toBe(0)
    expect(aggPanel.losingCount).toBe(1)
  })
})
