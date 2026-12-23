// @ts-check
/**
 * ROOT (missing-price boundary · PART B). The single integrity-aware entry point that
 * display / aggregation / prompt consumers must route through. It exists to STRUCTURALLY
 * close the getter bypass: after PART A a missing-price holding carries pnl/pct/value=null,
 * but `getHoldingUnrealizedPnl` / `getHoldingReturnPct` fall through their
 * `typeof item.pnl === 'number'` guard and re-fabricate −cost / −100% from price=0. Anyone
 * who reads `holding.pnl` directly OR calls the getters on a missing-price holding gets a
 * lie. `getHoldingDisplayMetric` checks integrity FIRST and never delegates for a
 * missing-price holding, so the fabricated wipeout cannot be reconstructed downstream.
 */
import { describe, expect, it } from 'vitest'

import { normalizeHoldingRow } from '../../src/lib/holdings.js'
import {
  MISSING_METRIC_LABEL,
  aggregateHoldingMetrics,
  formatHoldingDisplayValue,
  formatPortfolioReturnPct,
  formatUnitCostForText,
  getHoldingDisplayMetric,
} from '../../src/lib/holdingDisplayMetrics.js'

// A held position (qty>0) whose price the feed never resolved → integrityIssue='missing-price',
// price=0, and (post PART A) value/pnl/pct=null. If it went through the getters it would
// re-fabricate pnl=-cost (-1000) and pct=-100.
const missingHolding = normalizeHoldingRow({ code: '2330', name: '台積電', qty: 10, cost: 100 })
// A normal priced position. price 120, qty 10, cost 100 → value 1200, pnl 200, pct 20.
const pricedHolding = normalizeHoldingRow({
  code: '2317',
  name: '鴻海',
  qty: 10,
  cost: 100,
  price: 120,
})
const missingCostHolding = normalizeHoldingRow({
  code: '2454',
  name: '聯發科',
  qty: 1,
  cost: null,
  price: 1200,
})
const zeroCostHolding = normalizeHoldingRow({
  code: '2882',
  name: '國泰金',
  qty: 1,
  cost: 0,
  price: 60,
})

describe('getHoldingDisplayMetric · integrity-first resolver', () => {
  it('emits null metrics + hasMissingPrice for a missing-price holding (never the getter wipeout)', () => {
    const metric = getHoldingDisplayMetric(missingHolding)
    expect(metric.hasMissingPrice).toBe(true)
    expect(metric.hasData).toBe(false)
    expect(metric.value).toBeNull()
    expect(metric.marketValue).toBeNull()
    expect(metric.pnl).toBeNull()
    expect(metric.pct).toBeNull()
    // The bypass guard: it must NOT be the re-fabricated -100% / -cost.
    expect(metric.pnl).not.toBe(-1000)
    expect(metric.pct).not.toBe(-100)
  })

  it('delegates to real metrics for a priced holding', () => {
    const metric = getHoldingDisplayMetric(pricedHolding)
    expect(metric.hasMissingPrice).toBe(false)
    expect(metric.hasData).toBe(true)
    expect(metric.value).toBe(1200)
    expect(metric.marketValue).toBe(1200)
    expect(metric.pnl).toBe(200)
    expect(metric.pct).toBe(20)
  })

  it('keeps missing cost distinct from explicit zero cost', () => {
    expect(getHoldingDisplayMetric(missingCostHolding)).toMatchObject({
      hasMissingPrice: false,
      hasMissingCost: true,
      hasZeroCostBasis: false,
      hasData: true,
      value: 1200,
      pnl: null,
      pct: null,
    })
    expect(getHoldingDisplayMetric(zeroCostHolding)).toMatchObject({
      hasMissingPrice: false,
      hasMissingCost: false,
      hasZeroCostBasis: true,
      hasData: true,
      value: 60,
      pnl: 60,
      pct: null,
    })
  })

  it('preserves both missing axes when price and cost are unavailable', () => {
    const metric = getHoldingDisplayMetric(
      normalizeHoldingRow({ code: '2308', qty: 10, cost: null, price: null })
    )

    expect(metric).toMatchObject({
      hasMissingPrice: true,
      hasMissingCost: true,
      hasData: false,
      value: null,
      pnl: null,
      pct: null,
    })
  })

  it('is null-safe on garbage input', () => {
    expect(getHoldingDisplayMetric(null).hasData).toBe(false)
    expect(getHoldingDisplayMetric(undefined).value).toBeNull()
    expect(getHoldingDisplayMetric({}).hasMissingPrice).toBe(false)
  })
})

describe('formatHoldingDisplayValue · honest missing sentinel', () => {
  it('returns the missing label for null / non-finite, never $0', () => {
    expect(formatHoldingDisplayValue(null, (v) => `$${v}`)).toBe(MISSING_METRIC_LABEL)
    expect(formatHoldingDisplayValue(undefined, (v) => `$${v}`)).toBe(MISSING_METRIC_LABEL)
    expect(formatHoldingDisplayValue(NaN, (v) => `$${v}`)).toBe(MISSING_METRIC_LABEL)
    expect(MISSING_METRIC_LABEL).toBe('—')
  })

  it('applies the formatter for finite values (incl legit 0)', () => {
    expect(formatHoldingDisplayValue(1200, (v) => `$${v}`)).toBe('$1200')
    expect(formatHoldingDisplayValue(0, (v) => `$${v}`)).toBe('$0')
  })
})

describe('aggregateHoldingMetrics · integrity-aware totals (never NaN)', () => {
  it('excludes missing-price holdings from priced totals + counts them', () => {
    const agg = aggregateHoldingMetrics([pricedHolding, missingHolding])
    expect(agg.pricedValue).toBe(1200) // only the priced one
    expect(agg.costBasis).toBe(1000)
    expect(agg.pnl).toBe(200)
    expect(agg.retPct).toBe(20)
    expect(agg.missingPriceCount).toBe(1)
    expect(agg.unpricedHoldings).toHaveLength(1)
    expect(agg.unpricedHoldings[0].code).toBe('2330')
    expect(agg.hasIncompleteMetrics).toBe(true)
    expect(Number.isNaN(agg.pnl)).toBe(false)
    expect(Number.isNaN(agg.retPct)).toBe(false)
  })

  it('counts price and cost independently when both are missing', () => {
    const dualMissing = normalizeHoldingRow({ code: '2308', qty: 10, cost: null, price: null })
    const agg = aggregateHoldingMetrics([dualMissing])

    expect(agg.missingPriceCount).toBe(1)
    expect(agg.missingCostCount).toBe(1)
    expect(agg.unpricedHoldings).toHaveLength(1)
    expect(agg.missingCostHoldings).toHaveLength(1)
    expect(agg.hasIncompleteMetrics).toBe(true)
    expect(agg.hasIncompletePnl).toBe(true)
  })

  it('all-priced → no incompleteness, retPct computed', () => {
    const agg = aggregateHoldingMetrics([pricedHolding])
    expect(agg.missingPriceCount).toBe(0)
    expect(agg.hasIncompleteMetrics).toBe(false)
    expect(agg.retPct).toBe(20)
  })

  it('excludes missing-cost P&L while keeping explicit-zero P&L', () => {
    const partial = aggregateHoldingMetrics([pricedHolding, missingCostHolding, zeroCostHolding])
    expect(partial.pricedValue).toBe(2460)
    expect(partial.pnl).toBe(260)
    expect(partial.missingCostCount).toBe(1)
    expect(partial.zeroCostCount).toBe(1)
    expect(partial.hasIncompletePnl).toBe(true)

    const allMissingCost = aggregateHoldingMetrics([missingCostHolding])
    expect(allMissingCost.pricedValue).toBe(1200)
    expect(allMissingCost.pnl).toBeNull()
    expect(allMissingCost.missingCostCount).toBe(1)
    expect(allMissingCost.hasIncompletePnl).toBe(true)
  })

  it('all-missing → zero priced totals, null retPct, never NaN, never a fake -100%', () => {
    const agg = aggregateHoldingMetrics([missingHolding])
    expect(agg.pricedValue).toBe(0)
    expect(agg.costBasis).toBe(0)
    expect(agg.pnl).toBe(0)
    expect(agg.retPct).toBeNull()
    expect(agg.missingPriceCount).toBe(1)
    expect(agg.hasIncompleteMetrics).toBe(true)
  })

  it('empty / non-array → zeros, null retPct, no throw', () => {
    const agg = aggregateHoldingMetrics([])
    expect(agg.pricedValue).toBe(0)
    expect(agg.retPct).toBeNull()
    expect(agg.missingPriceCount).toBe(0)
    expect(aggregateHoldingMetrics(null).pricedValue).toBe(0)
  })
})

describe('formatPortfolioReturnPct — no fabricated +0.0% for all-unpriced (#15)', () => {
  it("returns '—' when every held position is unpriced (pricedValue<=0 + missing>0), even with a sold row", () => {
    // Raw holdingCount would be 3 (2 held-but-unpriced + 1 sold qty=0), missingPriceCount 2 → the old
    // `missing >= holdingCount` (2>=3) escaped the guard and rendered a fabricated +0.0%.
    expect(formatPortfolioReturnPct({ totalValue: 0, missingPriceCount: 2, retPct: 0 })).toBe(
      MISSING_METRIC_LABEL
    )
  })

  it('keeps the signed priced-subset return for partial-missing (pricedValue>0)', () => {
    expect(formatPortfolioReturnPct({ totalValue: 9500, missingPriceCount: 1, retPct: 5.6 })).toBe(
      '+5.6%'
    )
  })

  it('returns the signed return when all priced (no missing)', () => {
    expect(
      formatPortfolioReturnPct({ totalValue: 10000, missingPriceCount: 0, retPct: -2.3 })
    ).toBe('-2.3%')
  })

  it('SCAN-R4: a fractionally-negative return that rounds to 0.0 renders "+0.0%", not "-0.0%"', () => {
    // Σpnl = -50 on a 200,000 basis → retPct ≈ -0.025 → rounds to 0.0. Choosing the sign from the raw
    // value gave a misleading "-0.0%"; rounding first makes it the non-negative "+0.0%".
    expect(
      formatPortfolioReturnPct({ totalValue: 200000, missingPriceCount: 0, retPct: -0.025 })
    ).toBe('+0.0%')
    // A genuine (roundable) negative keeps its sign.
    expect(
      formatPortfolioReturnPct({ totalValue: 200000, missingPriceCount: 0, retPct: -0.08 })
    ).toBe('-0.1%')
  })
})

describe('formatUnitCostForText — A-3 prompt/export cost precision', () => {
  it('keeps up to 4 decimals for prices below 10 and 2 decimals for 10 and above', () => {
    expect(formatUnitCostForText(0.335)).toBe('0.335')
    expect(formatUnitCostForText(0.3325)).toBe('0.3325')
    expect(formatUnitCostForText(106.6667)).toBe('106.67')
    expect(formatUnitCostForText(106.67)).toBe('106.67')
    expect(formatUnitCostForText(500)).toBe('500')
    expect(formatUnitCostForText(null)).toBe('資料缺失')
  })
})
