// @ts-check
// SWEEP-44 regression locks: explicit zero cost has known dollar P&L but undefined return; missing
// cost has neither knowable P&L nor return. The two states must never collapse into one another.
import { describe, expect, it } from 'vitest'
import {
  calculateHoldingReturnPct,
  calculateHoldingUnrealizedPnl,
} from '../../src/lib/holdingMath.js'
import {
  getHoldingReturnPct,
  getHoldingUnrealizedPnl,
  normalizeHoldingMetrics,
  resolveHoldingPrice,
  sortHoldingsByReturn,
} from '../../src/lib/holdings.js'
import {
  aggregateHoldingMetrics,
  formatPortfolioReturnPct,
  isMissingCostLike,
  isZeroCostHolding,
  MISSING_COST_PROMPT_NOTE,
  ZERO_COST_PROMPT_NOTE,
} from '../../src/lib/holdingDisplayMetrics.js'
import { buildWeeklyReportTemplate } from '../../src/lib/promptTemplateCatalog.js'
import { normalizeResearchRequestInput } from '../../src/lib/researchRequestRuntime.js'
import { computeHoldingsAggregate } from '../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'
import { buildWeeklyPdfData, buildWeeklyPdfDefinition } from '../../src/lib/weeklyPdfBuilder.js'

describe('calculateHoldingReturnPct · zero/missing cost-basis boundary', () => {
  it('held position with cost 0 → null (undefined return, not 0% breakeven)', () => {
    expect(calculateHoldingReturnPct(1500, 100, 0)).toBeNull()
  })
  it('empty position (qty 0) with cost 0 → 0 (legitimate, not undefined)', () => {
    expect(calculateHoldingReturnPct(1500, 0, 0)).toBe(0)
  })
  it('negative-cost corruption on a held position → null', () => {
    expect(calculateHoldingReturnPct(1500, 100, -5)).toBeNull()
  })
  it('a normal priced position still computes the real return', () => {
    expect(calculateHoldingReturnPct(120, 100, 100)).toBeCloseTo(20, 5)
  })
  it('missing cost makes dollar P&L unknown; explicit zero cost keeps market-value P&L', () => {
    expect(calculateHoldingUnrealizedPnl(1500, 100, null)).toBeNull()
    expect(calculateHoldingUnrealizedPnl(1500, 100, 0)).toBe(150000)
  })
})

describe('getHoldingReturnPct / normalizeHoldingMetrics preserve the null', () => {
  it('getHoldingReturnPct on a gifted holding → null (not silently 0)', () => {
    expect(getHoldingReturnPct({ qty: 100, price: 1500, cost: 0 })).toBeNull()
  })
  it('normalizeHoldingMetrics keeps pct null (Math.round(null*100) must not coerce it to 0)', () => {
    const m = normalizeHoldingMetrics({ qty: 100, price: 1500, cost: 0 })
    expect(m.pct).toBeNull()
    // value + pnl are still known — only the ratio is undefined.
    expect(m.value).toBe(150000)
    expect(m.pnl).toBe(150000)
  })
})

describe('isZeroCostHolding predicate', () => {
  it('true for a held, priced, zero-cost holding', () => {
    expect(isZeroCostHolding({ qty: 100, price: 1500, cost: 0 })).toBe(true)
  })
  it('false when cost is missing (null); that is a distinct class', () => {
    const holding = { qty: 100, price: 1500, cost: null }
    expect(isZeroCostHolding(holding)).toBe(false)
    expect(isMissingCostLike(holding)).toBe(true)
  })
  it('false for a normal priced position (cost > 0)', () => {
    expect(isZeroCostHolding({ qty: 100, price: 1500, cost: 100 })).toBe(false)
  })
  it('false for a missing-price holding (that guard wins) even if cost is 0', () => {
    expect(isZeroCostHolding({ qty: 100, price: 0, cost: 0 })).toBe(false)
  })
  it('false for an empty position (qty 0)', () => {
    expect(isZeroCostHolding({ qty: 0, price: 1500, cost: 0 })).toBe(false)
  })
})

describe('buildWeeklyReportTemplate · zero-cost holding line (週報素材 → AI)', () => {
  it('a gifted holding line gets the honest note, not a fabricated pct', () => {
    // buildWeeklyReportTemplate injects the price/pnl/pct getters (default () => 0), so a real
    // integration run must hand it the live holdings helpers or every holding reads as unpriced.
    const md = buildWeeklyReportTemplate({
      portfolioName: '測試組合',
      today: '2026-07-09',
      holdings: [
        {
          code: '2330',
          name: '台積電',
          type: '成長股',
          qty: 100,
          cost: 0,
          price: 1500,
          value: 150000,
        },
      ],
      watchlist: [],
      analysisHistory: [],
      newsEvents: [],
      totalCost: 0,
      totalVal: 150000,
      totalPnl: 150000,
      retPct: null,
      resolveHoldingPrice,
      getHoldingUnrealizedPnl,
      getHoldingReturnPct,
    })
    // Isolate the holding line (the aggregate header for an all-zero-cost portfolio is a separate,
    // deferred edge — the producer coerces retPct to 0 upstream of this template).
    const line = md.split('\n').find((l) => l.includes('台積電(2330)')) || ''
    expect(line).toContain(ZERO_COST_PROMPT_NOTE)
    // No fabricated return paren like (+0%) / (0.00%) on a holding whose ratio is undefined.
    expect(line).not.toMatch(/\(\+?-?[\d.]+%\)/)
    // The known pieces (price, pnl) are still shown honestly.
    expect(line).toContain('現價1500')
  })

  it('an all-zero-cost / null-return portfolio header shows an honest note, not （+0.00%）', () => {
    const md = buildWeeklyReportTemplate({
      portfolioName: '測試組合',
      today: '2026-07-09',
      holdings: [
        {
          code: '2330',
          name: '台積電',
          type: '成長股',
          qty: 100,
          cost: 0,
          price: 1500,
          value: 150000,
        },
      ],
      watchlist: [],
      analysisHistory: [],
      newsEvents: [],
      totalCost: 0,
      totalVal: 150000,
      totalPnl: 150000,
      retPct: null,
      resolveHoldingPrice,
      getHoldingUnrealizedPnl,
      getHoldingReturnPct,
    })
    const totalsLine = md.split('\n').find((l) => l.includes('持股市值')) || ''
    expect(totalsLine).toContain('報酬率無法計算')
    expect(totalsLine).not.toContain('0.00%')
  })

  it('an all-missing-cost portfolio never narrates a flat week or dollar P&L', () => {
    const md = buildWeeklyReportTemplate({
      portfolioName: '測試組合',
      today: '2026-08-05',
      holdings: [{ code: '2454', name: '聯發科', qty: 1, cost: null, price: 1200 }],
      watchlist: [],
      analysisHistory: [],
      newsEvents: [],
      totalCost: 0,
      totalVal: 1200,
      totalPnl: null,
      retPct: null,
      resolveHoldingPrice,
      getHoldingUnrealizedPnl,
      getHoldingReturnPct,
    })
    expect(md).toContain('未實現損益／報酬率無法計算（1 檔缺成本）')
    expect(md).toContain(MISSING_COST_PROMPT_NOTE)
    expect(md).not.toContain('大致持平')
  })
})

describe('aggregateHoldingMetrics · zero-cost excluded from the return basis (E2)', () => {
  it('a gifted holding no longer inflates the portfolio return', () => {
    // A: cost 100 → price 120 (real +20%). B: cost 0 → price 1000 (gifted, undefined return).
    const agg = aggregateHoldingMetrics([
      { code: 'A', qty: 1, cost: 100, price: 120, value: 120 },
      { code: 'B', qty: 1, cost: 0, price: 1000, value: 1000 },
    ])
    // return % is the return on INVESTED capital (costed subset): 20/100 = 20%, NOT (20+1000)/100.
    expect(agg.retPct).toBeCloseTo(20, 5)
    expect(agg.zeroCostCount).toBe(1)
    expect(agg.hasIncompleteReturnBasis).toBe(true)
    // the $ figures still include the gifted holding honestly.
    expect(agg.pricedValue).toBe(1120)
    expect(agg.pnl).toBe(1020)
  })

  it('an all-zero-cost portfolio has a null (undefined) return, not 0', () => {
    const agg = aggregateHoldingMetrics([{ code: 'B', qty: 1, cost: 0, price: 1000, value: 1000 }])
    expect(agg.retPct).toBeNull()
    expect(agg.zeroCostCount).toBe(1)
  })

  it('a normal (fully costed) portfolio is unchanged — no zero-cost, retPct as before', () => {
    const agg = aggregateHoldingMetrics([
      { code: 'A', qty: 1, cost: 100, price: 120, value: 120 },
      { code: 'C', qty: 1, cost: 200, price: 180, value: 180 },
    ])
    // (20 + -20) / 300 = 0%
    expect(agg.retPct).toBeCloseTo(0, 5)
    expect(agg.zeroCostCount).toBe(0)
    expect(agg.hasIncompleteReturnBasis).toBe(false)
  })

  it('missing-cost is excluded from dollar P&L; explicit zero-cost remains included', () => {
    const agg = aggregateHoldingMetrics([
      { code: 'M', qty: 1, cost: null, price: 1200, value: 1200 },
      { code: 'Z', qty: 1, cost: 0, price: 60, value: 60 },
    ])
    expect(agg).toMatchObject({
      pricedValue: 1260,
      pnl: 60,
      missingCostCount: 1,
      zeroCostCount: 1,
      hasIncompletePnl: true,
    })
  })
})

describe('aggregateHoldingMetrics · negative-cost corruption excluded from return basis', () => {
  it('a negative-cost row does not shrink the denominator or inflate the return', () => {
    const agg = aggregateHoldingMetrics([
      { code: 'A', qty: 1, cost: 100, price: 120, value: 120 },
      { code: 'X', qty: 1, cost: -5, price: 105, value: 105 },
    ])
    // negative cost is treated as zero-cost (undefined return) → costed subset is only A: 20/100.
    expect(agg.retPct).toBeCloseTo(20, 5)
    expect(agg.zeroCostCount).toBe(1)
  })
})

describe('computeHoldingsAggregate (aggregate-only panel) · zero/negative-cost costed return', () => {
  it('cumulative: a gifted holding does not inflate totalReturnPct', () => {
    const agg = computeHoldingsAggregate([
      { qty: 1, cost: 100, price: 120, value: 120, pnl: 20 },
      { qty: 1, cost: 0, price: 1000, value: 1000, pnl: 1000 },
    ])
    expect(agg.totalReturnPct).toBeCloseTo(20, 5)
    expect(agg.zeroCostCount).toBe(1)
    // dollar totals still include the gifted holding honestly
    expect(agg.totalValue).toBe(1120)
  })

  it('cumulative: a NEGATIVE-cost row does not shrink the denominator (R3 finding)', () => {
    const agg = computeHoldingsAggregate([
      { qty: 1, cost: 100, price: 120, value: 120, pnl: 20 },
      { qty: 1, cost: -5, price: 105, value: 105, pnl: 105 },
    ])
    // costed subset is only the +20% holding; the -5 cost must not enter totalCost.
    expect(agg.totalReturnPct).toBeCloseTo(20, 5)
    expect(agg.zeroCostCount).toBe(1)
  })
})

describe('buildWeeklyPdfData · null return renders honestly (regression from null default)', () => {
  it('null retPct → 報酬率無法計算, not a fabricated +0.00% in the PDF narrative', () => {
    const data = buildWeeklyPdfData({
      holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 0, price: 1500, value: 150000 }],
      totalVal: 150000,
      totalPnl: 150000,
      retPct: null,
      missingPriceCount: 0,
    })
    const blob = JSON.stringify(data)
    expect(blob).toContain('報酬率無法計算')
    expect(blob).not.toContain('+0.00%')
  })

  it('the PDF doc DEFINITION return column also shows —, not +0.00% (R4 finding)', () => {
    const data = buildWeeklyPdfData({
      holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 0, price: 1500, value: 150000 }],
      totalVal: 150000,
      totalPnl: 150000,
      retPct: null,
      missingPriceCount: 0,
    })
    const defBlob = JSON.stringify(buildWeeklyPdfDefinition(data))
    // buildWeeklyPdfDefinition is a SEPARATE function from buildWeeklyPdfData — its KPI column
    // rendered `報酬 ${pct(null)}` = 報酬 +0.00% until returnUnknown was carried through.
    expect(defBlob).toContain('未實現報酬率 —')
    expect(defBlob).not.toContain('+0.00%')
  })

  it('missing cost makes PDF P&L unknown and excludes the row from contributor rankings', () => {
    const data = buildWeeklyPdfData({
      holdings: [{ code: '2454', name: '聯發科', qty: 1, cost: null, price: 1200, value: 1200 }],
      totalVal: 1200,
      totalPnl: null,
      retPct: null,
    })
    expect(data.pnl).toMatchObject({ pnlUnknown: true, missingCostCount: 1 })
    expect(data.narrative).toContain('未實現損益／未實現報酬率無法計算')
    expect(data.narrative).toContain('1 檔缺成本')
    expect(data.topContributors).toEqual([])
    expect(data.topDrags).toEqual([])
    expect(JSON.stringify(buildWeeklyPdfDefinition(data))).toContain('未實現損益 無法計算')
    expect(MISSING_COST_PROMPT_NOTE).toContain('缺少成本資料')
  })
})

describe('formatPortfolioReturnPct · null return renders honestly', () => {
  it('null retPct → «—», not a fabricated +0.0%', () => {
    expect(
      formatPortfolioReturnPct({ retPct: null, totalValue: 150000, missingPriceCount: 0 })
    ).toBe('—')
  })
  it('a genuine flat 0% still renders +0.0%', () => {
    expect(formatPortfolioReturnPct({ retPct: 0, totalValue: 150000, missingPriceCount: 0 })).toBe(
      '+0.0%'
    )
  })
})

describe('sortHoldingsByReturn · null pct is non-rankable (sorts last, not 0)', () => {
  const book = [
    { code: 'UP', pct: 30 },
    { code: 'GIFT', pct: null },
    { code: 'DOWN', pct: -20 },
  ]
  it('desc: the gifted (null) holding never ranks as a top gainer above a real loser', () => {
    const sorted = sortHoldingsByReturn(book, 'desc').map((h) => h.code)
    expect(sorted).toEqual(['UP', 'DOWN', 'GIFT'])
  })
  it('asc: the gifted (null) holding is not treated as a 0% and pushed above a real loss', () => {
    const sorted = sortHoldingsByReturn(book, 'asc').map((h) => h.code)
    expect(sorted).toEqual(['DOWN', 'UP', 'GIFT'])
  })
})

describe('normalizeResearchRequestInput · priced null pct preserved (B1)', () => {
  it('a zero-cost holding entering the research boundary keeps pct null (not re-fabricated 0)', () => {
    const { stocks } = normalizeResearchRequestInput({
      stocks: [{ code: '2330', name: '台積電', qty: 100, price: 1500, cost: 0, pct: null }],
    })
    expect(stocks[0].pct).toBeNull()
  })
  it('a genuine numeric pct still normalizes', () => {
    const { stocks } = normalizeResearchRequestInput({
      stocks: [{ code: '2454', name: '聯發科', qty: 100, price: 1200, cost: 1000, pct: 20 }],
    })
    expect(stocks[0].pct).toBe(20)
  })
  it('a priced missing-cost holding preserves cost/pnl/pct as null', () => {
    const { stocks } = normalizeResearchRequestInput({
      stocks: [{ code: '2454', name: '聯發科', qty: 1, price: 1200, cost: null, pnl: 1200 }],
    })
    expect(stocks[0]).toMatchObject({ cost: null, value: 1200, pnl: null, pct: null })
  })
})
