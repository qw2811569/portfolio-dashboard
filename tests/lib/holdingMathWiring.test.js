// @ts-check
/**
 * PD-98 Major 5: Sentinel / canary wiring proofs.
 *
 * Replaces each canonical math function with a stub returning an unmistakable sentinel number and
 * asserts that every single caller's output changes to reflect that sentinel. If any caller ever
 * reverts to a hand-written formula, the corresponding assertion line fails immediately.
 *
 * Uses only common.md-allowed codes (2330, 2317, 2454) and synthetic warrant code W001.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.resetModules()
  vi.doUnmock('../../src/lib/holdingMath.js')
  vi.doUnmock('../../src/lib/holdingDisplayMetrics.js')
  vi.doUnmock('../../src/lib/dayValuation.js')
  vi.doUnmock('../../src/lib/holdings.js')
})

describe('PD-98 wiring canary: Rule 1 calculateHoldingMarketValue', () => {
  it('routes all 14 market-value call sites through calculateHoldingMarketValue', async () => {
    const SENTINEL = 77777
    vi.resetModules()
    vi.doMock('../../src/lib/holdingMath.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        calculateHoldingMarketValue: vi.fn((price, qty) => {
          if (price === 200) return 20000
          return SENTINEL
        }),
      }
    })

    const [
      { mergeDailyQuoteIntoHolding },
      { buildStressTestSnapshot },
      { computeHoldingsAggregate },
      {
        buildIndustryAllocation,
        normalizeDailyPrintPayload,
        pickTopHolding,
        sumHoldingsMarketValue,
      },
      { resolveDrawerPositionMetrics },
      { buildAnalysisDossiers, buildConcentrationRiskContext },
      { buildResearchDossiers, buildResearchStocks },
      { summarizeDayValuation },
      { rankTodayPriority },
    ] = await Promise.all([
      import('../../src/hooks/useDailyAnalysisWorkflow.js'),
      import('../../src/lib/stressTestRuntime.js'),
      import('../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'),
      import('../../src/lib/dailyPrintPayload.js'),
      import('../../src/components/holdings/HoldingDetailPane.jsx'),
      import('../../src/lib/dailyAnalysisRuntime.js'),
      import('../../src/lib/researchRuntime.js'),
      import('../../src/lib/dayValuation.js'),
      import('../../src/lib/todayPriorityRanking.js'),
    ])

    // 1. useDailyAnalysisWorkflow.mergeDailyQuoteIntoHolding
    expect(
      mergeDailyQuoteIntoHolding({ code: '2330', qty: 1, cost: 10 }, { price: 11 }).value
    ).toBe(SENTINEL)

    // 2. stressTestRuntime.buildStressTestSnapshot
    expect(
      buildStressTestSnapshot({
        holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 10, price: 11, type: '股票' }],
        priceMap: { 2330: { price: 11, yesterday: 10, change: 1, changePct: 10 } },
        resolveHoldingPrice: (h) => h.price,
      }).totalValue
    ).toBe(SENTINEL)

    // 3. HoldingsAggregateOnlyPanel.computeHoldingsAggregate
    expect(
      computeHoldingsAggregate([{ code: '2330', qty: 1, cost: 10, price: 11 }]).totalValue
    ).toBe(SENTINEL)

    // 4. dailyPrintPayload.sumHoldingsMarketValue
    expect(sumHoldingsMarketValue([{ code: '2330', qty: 1, price: 11 }])).toBe(SENTINEL)

    // 5. dailyPrintPayload.pickTopHolding (dayQuote branch & fallback holdingMarketValue branch)
    expect(
      pickTopHolding(
        [
          {
            code: '2330',
            name: '台積電',
            qty: 1,
            price: 11,
            dayQuote: { current: true, price: 11 },
          },
        ],
        200000
      )?.value
    ).toBe(SENTINEL)
    expect(
      pickTopHolding([{ code: '2330', name: '台積電', qty: 1, price: 11 }], 200000)?.value
    ).toBe(SENTINEL)

    // 6. dailyPrintPayload.buildIndustryAllocation
    expect(
      buildIndustryAllocation(
        [{ code: '2330', industry: '半導體', qty: 1, price: 11 }],
        [],
        200000
      )[0]?.value
    ).toBe(SENTINEL)

    // 7. dailyPrintPayload.normalizeDailyPrintPayload (reportOnlyHoldings)
    const printPayload = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'r-mv',
        date: '2026/12/23',
        marketDate: '2026-12-23',
        reportFormat: 'fixed',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        totalTodayPnl: 1,
        pricedTodayPnlCount: 1,
        missingTodayPnlCount: 0,
        changes: [{ code: '2330', name: '台積電', qty: 1, price: 11, change: 1, todayPnl: 1 }],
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
                { key: 'dayPnl', value: '+1', rawValue: 1, rawPct: 10 },
                { key: 'marketValue', value: '77,777', rawValue: 200000 },
              ],
            },
          ],
        },
      },
      holdings: [],
    })
    expect(printPayload.topHolding?.value).toBe(SENTINEL)

    // 8. HoldingDetailPane.resolveDrawerPositionMetrics (computedMarketValue + weightMarketValue)
    const drawerMetrics = resolveDrawerPositionMetrics(
      {
        position: {
          code: '2330',
          qty: 1,
          cost: 10,
          price: 11,
          dayQuote: { current: true, price: 11 },
        },
      },
      200000
    )
    expect(drawerMetrics.marketValue).toBe(SENTINEL)
    expect(drawerMetrics.weightPct).toBeCloseTo((SENTINEL / 200000) * 100, 6)

    // 9. dailyAnalysisRuntime.buildAnalysisDossiers
    const dossiers = buildAnalysisDossiers({
      changes: [
        { code: '2330', name: '台積電', qty: 1, cost: 10, price: 11, totalPnl: 1, totalPct: 10 },
      ],
      dossierByCode: new Map([['2330', { code: '2330', name: '台積電', position: {} }]]),
    })
    expect(dossiers[0]?.position?.value).toBe(SENTINEL)

    // 10. dailyAnalysisRuntime.buildConcentrationRiskContext (77777 vs 20000 => ~80% vs ~20%)
    const concentration = buildConcentrationRiskContext({
      holdings: [
        { code: '2330', name: '台積電', industry: '半導體', qty: 1, price: 11 },
        { code: '2317', name: '鴻海', industry: '組裝', qty: 100, price: 200 },
      ],
    })
    expect(concentration).toContain('半導體 80%')

    // 11. researchRuntime.buildResearchStocks
    const researchStocks = buildResearchStocks({
      mode: 'portfolio',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 10, price: 11, type: '股票' }],
      resolveHoldingPrice: (h) => h.price,
    })
    expect(researchStocks[0]?.value).toBe(SENTINEL)

    // 12. researchRuntime.buildResearchDossiers
    const researchDossiers = buildResearchDossiers({
      stocks: [{ code: '2330', name: '台積電', qty: 1, cost: 10, price: 11, value: undefined }],
      dossierByCode: new Map([['2330', { code: '2330', name: '台積電', position: {} }]]),
    })
    expect(researchDossiers[0]?.position?.value).toBe(SENTINEL)

    // 13. dayValuation.summarizeDayValuation (priorCloseValue uses calculateHoldingMarketValue)
    const dayVal = summarizeDayValuation([
      {
        code: '2330',
        name: '台積電',
        qty: 1,
        cost: 10,
        dayQuote: { day: '2026-12-23', current: true, price: 11, change: 1 },
      },
    ])
    expect(dayVal.today.todayRetPct).toBeCloseTo((1 / (SENTINEL - 1)) * 100, 6)

    // 14. todayPriorityRanking.rankTodayPriority (positionWeight + daily-move fallback impact)
    const ranked = rankTodayPriority({
      holdings: [
        {
          code: '2330',
          name: '台積電',
          qty: 1,
          cost: 10,
          price: 11,
          dayQuote: { day: '2026-12-23', current: true, price: 11, change: null, changePct: 10 },
        },
      ],
      totalVal: 200000,
      todayDay: '2026-12-23',
    })
    expect(ranked.items[0]?.weight).toBeCloseTo(SENTINEL / 200000, 6)
    expect(ranked.items[0]?.sortValue).toBeCloseTo(SENTINEL * (10 / 110), 4)
  })
})

describe('PD-98 wiring canary: Rule 2 unrealized P&L', () => {
  it('routes all 6 unrealized-P&L call sites through holdingMath canonical helpers', async () => {
    const PNL_SENTINEL = 8888
    const VALUE_COST_PNL_SENTINEL = 8877
    vi.resetModules()
    vi.doMock('../../src/lib/holdingMath.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        calculateHoldingUnrealizedPnl: vi.fn(() => PNL_SENTINEL),
        calculateUnrealizedPnlFromValueAndCost: vi.fn(() => VALUE_COST_PNL_SENTINEL),
      }
    })

    const [
      { mergeDailyQuoteIntoHolding },
      { buildDailyChanges },
      { computeHoldingsAggregate },
      { resolveDrawerPositionMetrics },
      { useHoldingsStore },
    ] = await Promise.all([
      import('../../src/hooks/useDailyAnalysisWorkflow.js'),
      import('../../src/lib/dailyAnalysisRuntime.js'),
      import('../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'),
      import('../../src/components/holdings/HoldingDetailPane.jsx'),
      import('../../src/stores/holdingsStore.js'),
    ])

    // 1. useDailyAnalysisWorkflow.mergeDailyQuoteIntoHolding
    expect(mergeDailyQuoteIntoHolding({ code: '2330', qty: 1, cost: 10 }, { price: 11 }).pnl).toBe(
      PNL_SENTINEL
    )

    // 2. dailyAnalysisRuntime.buildDailyChanges
    const changes = buildDailyChanges({
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 10, price: 10, type: '股票' }],
      priceMap: { 2330: { price: 11, yesterday: 10, change: 1, changePct: 10 } },
    })
    expect(changes[0]?.totalPnl).toBe(PNL_SENTINEL)

    // 3. HoldingsAggregateOnlyPanel (priced row recomputes via calculateHoldingUnrealizedPnl;
    // value-only row without price falls back to calculateUnrealizedPnlFromValueAndCost)
    expect(computeHoldingsAggregate([{ code: '2330', qty: 1, cost: 10, price: 11 }]).totalPnl).toBe(
      PNL_SENTINEL
    )
    expect(
      computeHoldingsAggregate([{ code: '2330', qty: 1, cost: 10, price: 11, value: 11 }]).totalPnl
    ).toBe(PNL_SENTINEL)
    expect(computeHoldingsAggregate([{ code: '2330', value: 11 }]).totalPnl).toBe(
      VALUE_COST_PNL_SENTINEL
    )

    // 4. HoldingDetailPane.resolveDrawerPositionMetrics
    expect(
      resolveDrawerPositionMetrics({ position: { code: '2330', qty: 1, cost: 10, price: 11 } }, 100)
        .pnl
    ).toBe(VALUE_COST_PNL_SENTINEL)

    // 5. holdingsStore.getHoldingsSummary
    useHoldingsStore.setState({ holdings: [{ code: '2330', qty: 1, cost: 10, value: 11 }] })
    expect(useHoldingsStore.getState().getHoldingsSummary().totalPnl).toBe(VALUE_COST_PNL_SENTINEL)

    // 6. todayPriorityRanking.rankTodayPriority (stop-loss sortValue uses negative sentinel)
    vi.resetModules()
    vi.doMock('../../src/lib/holdingMath.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        calculateHoldingUnrealizedPnl: vi.fn(() => -PNL_SENTINEL),
      }
    })
    const { rankTodayPriority } = await import('../../src/lib/todayPriorityRanking.js')
    const ranked = rankTodayPriority({
      holdings: [
        {
          code: '2330',
          name: '台積電',
          qty: 10,
          cost: 100,
          price: 80,
          dayQuote: { day: '2026-12-23', current: true, price: 80, change: -1 },
        },
      ],
      totalVal: 2000,
      todayDay: '2026-12-23',
    })
    expect(ranked.items[0]?.sortValue).toBe(PNL_SENTINEL)
  })
})

describe('PD-98 wiring canary: Rule 3 single-holding return pct', () => {
  it('routes all 5 return-pct call sites through holdingMath canonical helpers', async () => {
    const PCT_SENTINEL = 42.42
    const PNL_COST_PCT_SENTINEL = 43.43
    const ROUNDED_PCT_SENTINEL = 44.44
    vi.resetModules()
    vi.doMock('../../src/lib/holdingMath.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        calculateHoldingReturnPct: vi.fn(() => PCT_SENTINEL),
        calculateReturnPctFromPnlAndCost: vi.fn(() => PNL_COST_PCT_SENTINEL),
        roundReturnPct: vi.fn(() => ROUNDED_PCT_SENTINEL),
      }
    })

    const [
      { normalizeHoldingMetrics },
      { mergeDailyQuoteIntoHolding },
      { buildDailyChanges },
      { computePricePositionSummary },
      { resolveDrawerPositionMetrics },
    ] = await Promise.all([
      import('../../src/lib/holdings.js'),
      import('../../src/hooks/useDailyAnalysisWorkflow.js'),
      import('../../src/lib/dailyAnalysisRuntime.js'),
      import('../../src/components/holdings/PricePositionBar.jsx'),
      import('../../src/components/holdings/HoldingDetailPane.jsx'),
    ])

    // 1. holdings.normalizeHoldingMetrics (persisted 2dp exact BigInt roundReturnPct)
    expect(normalizeHoldingMetrics({ code: '2330', qty: 1, cost: 10, price: 11 }).pct).toBe(
      ROUNDED_PCT_SENTINEL
    )

    // 2. useDailyAnalysisWorkflow.mergeDailyQuoteIntoHolding
    expect(mergeDailyQuoteIntoHolding({ code: '2330', qty: 1, cost: 10 }, { price: 11 }).pct).toBe(
      ROUNDED_PCT_SENTINEL
    )

    // 3. dailyAnalysisRuntime.buildDailyChanges
    const changes = buildDailyChanges({
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 10, price: 10, type: '股票' }],
      priceMap: { 2330: { price: 11, yesterday: 10, change: 1, changePct: 10 } },
    })
    expect(changes[0]?.totalPct).toBe(ROUNDED_PCT_SENTINEL)

    // 4. PricePositionBar.computePricePositionSummary
    expect(
      computePricePositionSummary({ cost: 10, currentPrice: 11, targetPrice: null }).gainPct
    ).toBe(PCT_SENTINEL)

    // 5. HoldingDetailPane.resolveDrawerPositionMetrics
    expect(
      resolveDrawerPositionMetrics({ position: { code: '2330', qty: 1, cost: 10, price: 11 } }, 100)
        .pnlPct
    ).toBe(PNL_COST_PCT_SENTINEL)
  })
})

describe('PD-98 wiring canary: Rule 4 holding cost basis', () => {
  it('routes HoldingsAggregateOnlyPanel, HoldingDetailPane, and holdingsStore through calculateHoldingCostBasis', async () => {
    const COST_SENTINEL = 6666
    vi.resetModules()
    vi.doMock('../../src/lib/holdingMath.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        calculateHoldingCostBasis: vi.fn(() => COST_SENTINEL),
      }
    })

    const [{ computeHoldingsAggregate }, { resolveDrawerPositionMetrics }, { useHoldingsStore }] =
      await Promise.all([
        import('../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'),
        import('../../src/components/holdings/HoldingDetailPane.jsx'),
        import('../../src/stores/holdingsStore.js'),
      ])

    // 1. HoldingsAggregateOnlyPanel
    expect(
      computeHoldingsAggregate([{ code: '2330', qty: 1, cost: 10, price: 11 }]).totalCost
    ).toBe(COST_SENTINEL)

    // 2. HoldingDetailPane (pnl = value - costBasis => 11 - 6666 = -6655)
    expect(
      resolveDrawerPositionMetrics({ position: { code: '2330', qty: 1, cost: 10, price: 11 } }, 100)
        .pnl
    ).toBe(11 - COST_SENTINEL)

    // 3. holdingsStore.getHoldingsSummary
    useHoldingsStore.setState({ holdings: [{ code: '2330', qty: 1, cost: 10, value: 11 }] })
    expect(useHoldingsStore.getState().getHoldingsSummary().totalCost).toBe(COST_SENTINEL)
  })
})

describe('PD-98 wiring canary: Rule 5 portfolio return pct', () => {
  it('routes HoldingsAggregateOnlyPanel and holdingsStore through aggregateHoldingMetrics', async () => {
    const RET_SENTINEL = 55.55
    vi.resetModules()
    vi.doMock('../../src/lib/holdingDisplayMetrics.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        aggregateHoldingMetrics: vi.fn(() => ({
          pricedValue: 100,
          costBasis: 100,
          knownMarketValue: 100,
          knownCostBasis: 100,
          pnl: 55.55,
          costedPnl: 55.55,
          retPct: RET_SENTINEL,
          missingPriceCount: 0,
          unpricedHoldings: [],
          zeroCostCount: 0,
          zeroCostHoldings: [],
          missingCostCount: 0,
          missingCostHoldings: [],
          invalidQtyCount: 0,
          invalidQtyHoldings: [],
          hasInvalidQty: false,
          hasIncompletePnl: false,
          hasIncompleteMetrics: false,
          hasIncompleteReturnBasis: false,
        })),
      }
    })

    const [{ computeHoldingsAggregate }, { useHoldingsStore }] = await Promise.all([
      import('../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'),
      import('../../src/stores/holdingsStore.js'),
    ])

    expect(
      computeHoldingsAggregate([{ code: '2330', qty: 1, cost: 10, price: 11 }]).totalReturnPct
    ).toBe(RET_SENTINEL)

    useHoldingsStore.setState({ holdings: [{ code: '2330', qty: 1, cost: 10, value: 11 }] })
    expect(useHoldingsStore.getState().getHoldingsSummary().totalRetPct).toBe(RET_SENTINEL)
  })
})

describe('PD-98 wiring canary: Rule 6 holding day P&L & Rule 7 reverse-prev-close change pct', () => {
  it('routes all day-P&L and reverse-prev-close callers through dayValuation canonical helpers', async () => {
    const DAY_PNL_SENTINEL = 3333
    const CHG_PCT_SENTINEL = 19.25
    vi.resetModules()
    vi.doMock('../../src/lib/dayValuation.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        calculateHoldingDayPnl: vi.fn(() => DAY_PNL_SENTINEL),
        calculateChangePctFromPriceAndChange: vi.fn(() => CHG_PCT_SENTINEL),
      }
    })

    const [
      { buildDailyChanges },
      { resolveRowExactTodayPnl, summarizeTodayPnlCoverage },
      { buildFixedClosingChanges },
      { buildFixedMarketNote },
      { buildIndustryAllocation, buildRollCallGroupTotals, buildRollCallRows, buildThemeSections },
      { resolveHoldingGlanceMetric, summarizeHoldingsGlance },
      { rankTodayPriority },
    ] = await Promise.all([
      import('../../src/lib/dailyAnalysisRuntime.js'),
      import('../../src/lib/dailyPnlAggregate.js'),
      import('../../src/lib/fixedClosingReport.js'),
      import('../../src/lib/fixedMarketNote.js'),
      import('../../src/lib/dailyPrintPayload.js'),
      import('../../src/lib/holdingsGlanceMetrics.js'),
      import('../../src/lib/todayPriorityRanking.js'),
    ])

    // Rule 6 callers:
    // 1. dailyAnalysisRuntime.buildDailyChanges
    const dc = buildDailyChanges({
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 10, price: 11, type: '股票' }],
      priceMap: { 2330: { price: 11, yesterday: 10, change: 1, changePct: 10 } },
    })
    expect(dc[0]?.todayPnl).toBe(DAY_PNL_SENTINEL)

    // 2. dailyPnlAggregate.resolveRowExactTodayPnl & summarizeTodayPnlCoverage
    const row = { code: '2330', name: '台積電', qty: 1, change: 1, todayPnl: 0 }
    expect(resolveRowExactTodayPnl(row)).toBe(DAY_PNL_SENTINEL)
    expect(summarizeTodayPnlCoverage([row]).totalTodayPnl).toBe(DAY_PNL_SENTINEL)

    // 3. fixedClosingReport.buildFixedClosingChanges (Rule 6 row + Rule 7 changePct)
    // (totalTodayPnl delegates to dayValuation.summarizeDayValuation; verified below + in-body in .tmp/mutate-canon.mjs)
    const fc = buildFixedClosingChanges(
      [{ code: '2330', name: '台積電', qty: 1, cost: 10, type: '股票' }],
      { 2330: { close: 11, change: 1, asOf: '2026-12-23' } },
      '2026-12-23'
    )
    expect(fc.changes[0]?.todayPnl).toBe(DAY_PNL_SENTINEL)
    expect(fc.changes[0]?.changePct).toBe(CHG_PCT_SENTINEL)

    // 4. fixedMarketNote.buildFixedMarketNote (Rule 6 + Rule 7)
    const note = buildFixedMarketNote({
      kind: 'closing',
      dataDate: '2026-12-23',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 10, type: '股票' }],
      closePrices: { 2330: { close: 11, change: 1, asOf: '2026-12-23' } },
    })
    const topMoverRow = note.blocks.find((b) => b.id === 'top-movers')?.rows?.[0]
    expect(topMoverRow?.[3]).toBe('+3,333')
    expect(topMoverRow?.[2]).toBe('+19.3%')

    // 5. dailyPrintPayload (buildRollCallRows -> buildThemeSections, buildIndustryAllocation [pre-paired + 3-arg + unmatched], buildRollCallGroupTotals)
    const printHolding = { code: '2330', name: '台積電', industry: '半導體', qty: 1, price: 11 }
    const reportStub = { changes: [row] }
    const builtRows = buildRollCallRows([printHolding], [row])
    expect(buildThemeSections(builtRows, reportStub)[0]?.groupContribution).toBe(DAY_PNL_SENTINEL)
    // Pre-paired path (used by normalizeDailyPrintPayload): reads exactTodayPnl directly from rollCallRows
    expect(
      buildIndustryAllocation(
        [printHolding],
        { rollCallRows: builtRows, unmatchedChanges: [] },
        11
      )[0]?.todayPnl
    ).toBe(DAY_PNL_SENTINEL)
    // 3-arg path: delegates once through buildRollCallRowsWithUnmatched -> same single loop
    expect(buildIndustryAllocation([printHolding], [row], 11)[0]?.todayPnl).toBe(DAY_PNL_SENTINEL)
    // Unmatched change routed to 其他 via resolveRowExactTodayPnl -> calculateHoldingDayPnl
    expect(
      buildIndustryAllocation([], { rollCallRows: [], unmatchedChanges: [row] }, 11)[0]?.todayPnl
    ).toBe(DAY_PNL_SENTINEL)
    expect(buildRollCallGroupTotals(builtRows).ai_semi).toBe(DAY_PNL_SENTINEL)

    // 6. holdingsGlanceMetrics (resolveHoldingGlanceMetric + summarizeHoldingsGlance)
    const h = { code: '2330', name: '台積電', qty: 1, cost: 10, price: 11, type: '股票' }
    expect(resolveHoldingGlanceMetric(h, reportStub, 'today').pnl).toBe(DAY_PNL_SENTINEL)
    expect(summarizeHoldingsGlance([h], reportStub, 'today').netPnl).toBe(DAY_PNL_SENTINEL)

    // 7. todayPriorityRanking.rankTodayPriority (Rule 6 sortValue + Rule 7 evidence)
    const ranked = rankTodayPriority({
      holdings: [
        {
          code: '2330',
          name: '台積電',
          qty: 1,
          cost: 10,
          price: 11,
          dayQuote: { day: '2026-12-23', current: true, price: 11, change: 1 },
        },
      ],
      totalVal: 200,
      todayDay: '2026-12-23',
    })
    expect(ranked.items[0]?.kind).toBe('daily-move')
    expect(ranked.items[0]?.evidence).toContain('19.25%')
    expect(ranked.items[0]?.sortValue).toBe(DAY_PNL_SENTINEL)

    // 8. fixedClosingReport.buildFixedClosingChanges().totalTodayPnl delegates to dayValuation.summarizeDayValuation
    vi.resetModules()
    vi.doMock('../../src/lib/dayValuation.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        summarizeDayValuation: vi.fn((rows) => {
          const base = actual.summarizeDayValuation(rows)
          return { ...base, today: { ...base.today, todayTotalPnl: DAY_PNL_SENTINEL } }
        }),
      }
    })
    const { buildFixedClosingChanges: buildFixedClosingChangesMocked } =
      await import('../../src/lib/fixedClosingReport.js')
    const fcTotal = buildFixedClosingChangesMocked(
      [{ code: '2330', name: '台積電', qty: 1, cost: 10, type: '股票' }],
      { 2330: { close: 11, change: 1, asOf: '2026-12-23' } },
      '2026-12-23'
    )
    expect(fcTotal.totalTodayPnl).toBe(DAY_PNL_SENTINEL)
  })
})

describe('PD-98 wiring canary: Rule 8 buy weighted-average cost', () => {
  it('routes previewTradeApply through calculateBuyWeightedAverageCost', async () => {
    const AVG_SENTINEL = 123.45678
    vi.resetModules()
    vi.doMock('../../src/lib/holdings.js', async (importOriginal) => {
      const actual = /** @type {Record<string, any>} */ (await importOriginal())
      return {
        ...actual,
        calculateBuyWeightedAverageCost: vi.fn(() => AVG_SENTINEL),
      }
    })

    const { previewTradeApply } = await import('../../src/lib/tradeApply.js')
    const preview = previewTradeApply({
      holdings: [],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 10,
          price: 100,
          fee: 20,
          tax: 0,
          date: '2026-12-23',
          time: '09:05',
        },
        {
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 10,
          price: 200,
          fee: 0,
          tax: 0,
          date: '2026-12-23',
          time: '10:05',
        },
      ],
    })
    // Unrounded sentinel 123.45678 => 10 * (200 - 123.45678) = 765.4322 -> 765.43
    expect(preview.realizedPnl).toBe(765.43)
  })
})
