// @ts-check
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  computeAdjustedSeriesReturn,
  computeBasisMatchedReturn,
  computeFactorChainReturn,
  createFinancialPricePoint,
  normalizeCorporateActions,
  reconcileTotalReturns,
  formatAsOfLabel,
  isValidCalendarDate,
  num,
  round2,
  CROSSCHECK_WARN_PP,
  FINANCIAL_SERIES_BASES,
} from '../../scripts/lib/total-return-calc.mjs'

// vitest runs with cwd = project root; matches the repo's cwd-relative fixture pattern.
const fx = JSON.parse(
  readFileSync(path.join(process.cwd(), 'tests/fixtures/total-return/finmind-real-2024-07.json'), 'utf8')
)
const { join: JOIN, asOf: ASOF } = fx._meta.window

const ALL_OK = Object.freeze({
  dividendResult: 'ok',
  split: 'ok',
  capitalReduction: 'ok',
  parValueChange: 'ok',
})

/** Build A + B1 + reconcile for a fixture stock. */
function run(code, { sourceStatus, requestedAsOf = ASOF } = {}) {
  const s = fx.stocks[code]
  const adjRows = [s.adj.start, s.adj.effective]
  const rawRows = [s.raw.start, s.raw.effective]
  const A = computeAdjustedSeriesReturn({ adjRows, joinDate: JOIN, asOfDate: ASOF })
  // A successfully-fetched run queries all four event sources (some return empty);
  // default to all-ok so coverage is complete unless a test overrides it.
  const norm = normalizeCorporateActions({
    dividendResultRows: s.events.dividendResult || [],
    splitRows: s.events.split || [],
    capitalReductionRows: s.events.capitalReduction || [],
    sourceStatus: sourceStatus || ALL_OK,
  })
  const B1 = computeFactorChainReturn({
    rawRows,
    joinDate: JOIN,
    asOfDate: ASOF,
    events: norm.events,
    coverage: norm.coverage,
  })
  const rec = reconcileTotalReturns({ adjusted: A, factorChain: B1, requestedAsOf })
  return { A, B1, norm, rec }
}

// Real FinMind values (Claude+Codex live probe, decision doc 2026-07-22). These
// assert the WRITTEN-OUT return, not merely that a function was called — a
// fabricated adjustment or a mis-summed factor chain would move these numbers.
const EXPECTED = {
  '0056': { A: -3.36, B1: -3.36, events: 4, warn: null }, // 純除息×4
  '2412': { A: 10.53, B1: 10.53, events: 2, warn: null }, // 純除息×2
  '0050': { A: 12.42, B1: 12.42, events: 3, warn: null }, // 拆分 2025-06-18 (2 div + 1 split)
  '6161': { A: -39.07, B1: -38.65, events: 2, warn: null }, // 現金減資 2024-10-21 (Δ0.42pp < warn)
  '2892': { A: 12.23, B1: 12.23, events: 1, warn: null }, // 股票股利 (recon matches)
  '2330': { A: 21.38, B1: 21.39, events: 4, warn: null }, // sanity
  // 2884 玉山金: FinMind adj missed the 2024-07-25 除權 as a series step → A and
  // the independent reconstruction diverge 7.74pp. The cross-check MUST flag it.
  '2884': { A: 22.59, B1: 30.33, events: 1, warn: 'adj-vs-reconstruct-divergence' },
}

describe('total-return-calc · real corporate-action fixtures (frozen, no live hit)', () => {
  for (const [code, exp] of Object.entries(EXPECTED)) {
    it(`${code}: A=${exp.A}% B1=${exp.B1}% events=${exp.events} warn=${exp.warn}`, () => {
      const { A, B1, rec } = run(code)
      expect(A.total_return_pct).toBe(exp.A)
      expect(B1.total_return_pct).toBe(exp.B1)
      expect(B1.event_count).toBe(exp.events)
      expect(rec.total_return_pct).toBe(exp.A) // headline = A
      expect(rec.confidence).toBe('algo-crosschecked')
      expect(rec.crosscheck_independence).toBe('same-vendor')
      expect(rec.warning).toBe(exp.warn)
      // Cross-check delta consistency.
      expect(rec.crosscheck_delta_pp).toBe(Math.round(Math.abs(exp.A - exp.B1) * 100) / 100)
      if (exp.warn === 'adj-vs-reconstruct-divergence') {
        expect(rec.crosscheck_delta_pp).toBeGreaterThan(CROSSCHECK_WARN_PP)
      } else {
        expect(rec.crosscheck_delta_pp).toBeLessThanOrEqual(CROSSCHECK_WARN_PP)
      }
    })
  }

  it('raw-only price return proves adjusted is NOT raw (0056: raw −14.05% vs total −3.36%)', () => {
    const { B1 } = run('0056')
    // price_return is the naive raw endpoint return — the systematically-wrong
    // number this PR replaces. It must be exposed as a SEPARATE labeled field.
    expect(B1.price_return_pct).toBe(-14.05)
    expect(B1.total_return_pct).toBe(-3.36)
  })
})

describe('total-return-calc · financial-series basis contract', () => {
  it('cash dividend 2: total-return is 0% while the same raw window is -2%', () => {
    // Raw market path: 100 before ex-dividend, cash dividend 2, then 98 after
    // ex-dividend. The adjusted vendor series back-adjusts the start to 98.
    const rawRows = [
      { date: '2025-01-02', open: 100, close: 100 },
      { date: '2025-01-03', open: 98, close: 98 },
    ]
    const adjusted = computeAdjustedSeriesReturn({
      adjRows: [
        { date: '2025-01-02', open: 98, close: 98 },
        { date: '2025-01-03', open: 98, close: 98 },
      ],
      joinDate: '2025-01-01',
      asOfDate: '2025-01-03',
    })
    const actions = normalizeCorporateActions({
      dividendResultRows: [
        {
          date: '2025-01-03',
          before_price: 100,
          after_price: 98,
          stock_or_cache_dividend: '息',
        },
      ],
      splitRows: [],
      capitalReductionRows: [],
      parValueChangeRows: [],
      sourceStatus: ALL_OK,
    })
    const reconstructed = computeFactorChainReturn({
      rawRows,
      joinDate: '2025-01-01',
      asOfDate: '2025-01-03',
      events: actions.events,
      coverage: actions.coverage,
    })
    const reconciled = reconcileTotalReturns({
      adjusted,
      factorChain: reconstructed,
      requestedAsOf: '2025-01-03',
    })

    expect(reconstructed.price_return_pct).toBe(-2)
    expect(reconstructed.total_return_pct).toBe(0)
    expect(adjusted.total_return_pct).toBe(0)
    expect(adjusted).toMatchObject({
      basis: 'total-return',
      input_basis: 'adjusted',
      start_point: { date: '2025-01-02', value: 98, basis: 'adjusted', field: 'open' },
      effective_point: { date: '2025-01-03', value: 98, basis: 'adjusted', field: 'close' },
    })
    expect(reconciled).toMatchObject({
      total_return_pct: 0,
      price_return_pct: -2,
      basis: 'total-return',
      price_basis: 'raw',
      confidence: 'algo-crosschecked',
    })
  })

  it('refuses to compare raw and adjusted price points', () => {
    const result = computeBasisMatchedReturn({
      startPoint: createFinancialPricePoint({
        date: '2025-01-02',
        value: 100,
        basis: FINANCIAL_SERIES_BASES.RAW,
        field: 'open',
      }),
      endPoint: createFinancialPricePoint({
        date: '2025-01-03',
        value: 98,
        basis: FINANCIAL_SERIES_BASES.ADJUSTED,
        field: 'close',
      }),
      resultBasis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
    })

    expect(result).toEqual({
      status: 'incomparable',
      basis: null,
      input_basis: null,
      return_pct: null,
      reason: 'basis-mismatch',
    })
  })

  it('does not cross-check two return values with different declared bases', () => {
    const adjusted = computeAdjustedSeriesReturn({
      adjRows: [
        { date: '2025-01-02', open: 100, close: 100 },
        { date: '2025-01-03', open: 110, close: 110 },
      ],
      joinDate: '2025-01-01',
      asOfDate: '2025-01-03',
    })
    const reconstructed = {
      ...computeFactorChainReturn({
        rawRows: [
          { date: '2025-01-02', open: 100, close: 100 },
          { date: '2025-01-03', open: 110, close: 110 },
        ],
        joinDate: '2025-01-01',
        asOfDate: '2025-01-03',
        events: [],
        coverage: 'complete',
      }),
      basis: FINANCIAL_SERIES_BASES.RAW,
    }

    expect(
      reconcileTotalReturns({
        adjusted,
        factorChain: reconstructed,
        requestedAsOf: '2025-01-03',
      })
    ).toMatchObject({
      total_return_pct: 10,
      basis: 'total-return',
      confidence: 'single-source-adjusted',
      crosscheck_delta_pp: null,
      warning: 'crosscheck-basis-mismatch',
    })
  })
})

describe('total-return-calc · scale-invariance property (Codex acceptance)', () => {
  it('multiplying all adjusted OHLC by k leaves the return identical', () => {
    const s = fx.stocks['0056']
    const base = computeAdjustedSeriesReturn({
      adjRows: [s.adj.start, s.adj.effective],
      joinDate: JOIN,
      asOfDate: ASOF,
    })
    for (const k of [0.001, 3.7, 1000]) {
      const scaled = [s.adj.start, s.adj.effective].map((r) => ({
        date: r.date,
        open: r.open * k,
        close: r.close * k,
      }))
      const got = computeAdjustedSeriesReturn({ adjRows: scaled, joinDate: JOIN, asOfDate: ASOF })
      expect(got.total_return_pct).toBe(base.total_return_pct)
    }
  })

  it('a start/end vintage scale-mix (end ×k only) is NOT invariant — proves the guard matters', () => {
    const s = fx.stocks['0056']
    const mixed = [
      { date: s.adj.start.date, open: s.adj.start.open, close: s.adj.start.close },
      { date: s.adj.effective.date, open: s.adj.effective.open, close: s.adj.effective.close * 1.5 },
    ]
    const got = computeAdjustedSeriesReturn({ adjRows: mixed, joinDate: JOIN, asOfDate: ASOF })
    const base = computeAdjustedSeriesReturn({
      adjRows: [s.adj.start, s.adj.effective],
      joinDate: JOIN,
      asOfDate: ASOF,
    })
    expect(got.total_return_pct).not.toBe(base.total_return_pct)
  })
})

describe('total-return-calc · cross-dataset dedup (Codex B1 regression)', () => {
  it('a par-value action reported by BOTH split and parValueChange collapses to ONE factor', () => {
    // 6763 2024-09-09 491→49.1 appears in TaiwanStockSplitPrice (type 面額變更) AND
    // the whole-market TaiwanStockParValueChange. date+kind dedup kept both →
    // factor 0.1 multiplied twice (0.01) → B1 +900%. Economic-identity dedup fixes it.
    const norm = normalizeCorporateActions({
      splitRows: [{ date: '2024-09-09', type: '面額變更', before_price: 491, after_price: 49.1 }],
      parValueChangeRows: [{ date: '2024-09-09', before_price: 491, after_price: 49.1 }],
    })
    expect(norm.events).toHaveLength(1)
    const fc = computeFactorChainReturn({
      rawRows: [
        { date: '2024-09-01', open: 491, close: 491 },
        { date: '2024-12-31', open: 49.1, close: 49.1 },
      ],
      joinDate: '2024-08-31',
      asOfDate: '2024-12-31',
      events: norm.events,
    })
    expect(fc.event_count).toBe(1)
    // raw 491→49.1 (−90%) but the par-value factor is 0.1: adjStartEquiv 491×0.1=49.1
    // → total return 0%. A double-counted factor would give ≈ +900%.
    expect(fc.total_return_pct).toBe(0)
  })

  it('genuinely distinct same-day events (different before/after) are NOT collapsed', () => {
    const norm = normalizeCorporateActions({
      dividendResultRows: [{ date: '2025-01-02', before_price: 100, after_price: 98, stock_or_cache_dividend: '息' }],
      splitRows: [{ date: '2025-01-02', type: '分割', before_price: 98, after_price: 49 }],
    })
    expect(norm.events).toHaveLength(2)
  })
})

describe('total-return-calc · A/B1 endpoint alignment (Codex B2 regression)', () => {
  it('B1 clamped to A effective_date → no false divergence from a later raw T0 row', () => {
    // A (adjusted) ends T-1 2025-07-17 at 110 from start 100 → +10%.
    const adjusted = computeAdjustedSeriesReturn({
      adjRows: [
        { date: '2025-01-02', open: 100, close: 100 },
        { date: '2025-07-17', open: 110, close: 110 },
      ],
      joinDate: '2025-01-01',
      asOfDate: '2025-07-18',
    })
    expect(adjusted.effective_date).toBe('2025-07-17')
    // raw published earlier has an extra T0 row 2025-07-18 at 113.
    const rawRows = [
      { date: '2025-01-02', open: 100, close: 100 },
      { date: '2025-07-17', open: 110, close: 110 },
      { date: '2025-07-18', open: 113, close: 113 },
    ]
    // Clamped to A's effective → both end 2025-07-17 → aligned, real cross-check.
    const clamped = computeFactorChainReturn({
      rawRows,
      joinDate: '2025-01-01',
      asOfDate: adjusted.effective_date,
      events: [],
    })
    expect(clamped.effective_date).toBe('2025-07-17')
    const rec = reconcileTotalReturns({ adjusted, factorChain: clamped, requestedAsOf: '2025-07-18' })
    expect(rec.confidence).toBe('algo-crosschecked')
    expect(rec.crosscheck_delta_pp).toBe(0)

    // Contrast: an UNCLAMPED B1 ends at its own last row (T0 113) → endpoints
    // mismatch → the cross-check is refused rather than reporting a fabricated 3pp.
    const unclamped = computeFactorChainReturn({
      rawRows,
      joinDate: '2025-01-01',
      asOfDate: '2025-07-18',
      events: [],
    })
    expect(unclamped.effective_date).toBe('2025-07-18')
    const recBad = reconcileTotalReturns({ adjusted, factorChain: unclamped, requestedAsOf: '2025-07-18' })
    expect(recBad.confidence).toBe('single-source-adjusted')
    expect(recBad.warning).toBe('crosscheck-endpoint-misalignment')
  })
})

describe('total-return-calc · coverage completeness invariant (Codex N1/N2 regression)', () => {
  it('N1: a partial sourceStatus (only dividendResult ok, others missing) → coverage incomplete → not algo-crosschecked', () => {
    // A split/reduction/par-value source that was never confirmed 'ok' must not be
    // read as "zero events" — coverage is incomplete and the cross-check is withheld.
    const { rec, norm } = run('0056', { sourceStatus: { dividendResult: 'ok' } })
    expect(norm.coverage).toBe('incomplete')
    expect(rec.confidence).toBe('single-source-adjusted')
    expect(rec.warning).toBe('algorithm_check_unavailable')
  })

  it('N2: valid A but empty raw window (B1 cannot compute) with complete coverage → algorithm_check_unavailable', () => {
    const adjusted = computeAdjustedSeriesReturn({
      adjRows: [
        { date: '2025-01-02', open: 100, close: 100 },
        { date: '2025-07-18', open: 110, close: 110 },
      ],
      joinDate: '2025-01-01',
      asOfDate: '2025-07-20',
    })
    const norm = normalizeCorporateActions({ sourceStatus: ALL_OK }) // complete, zero events
    const b1 = computeFactorChainReturn({
      rawRows: [],
      joinDate: '2025-01-01',
      asOfDate: adjusted.effective_date,
      events: norm.events,
      coverage: norm.coverage,
    })
    expect(norm.coverage).toBe('complete')
    expect(b1.incomplete).toBe(true) // raw window empty → B1 price-incomplete
    const rec = reconcileTotalReturns({ adjusted, factorChain: b1, requestedAsOf: '2025-07-20' })
    expect(rec.confidence).toBe('single-source-adjusted')
    expect(rec.warning).toBe('algorithm_check_unavailable') // NOT null
  })
})

describe('total-return-calc · non-positive endpoints fail closed (Codex N7)', () => {
  it('negative adjusted endpoints do NOT become a positive return', () => {
    const A = computeAdjustedSeriesReturn({
      adjRows: [
        { date: '2025-01-02', open: -100, close: -100 },
        { date: '2025-07-18', open: -110, close: -110 },
      ],
      joinDate: '2025-01-01',
      asOfDate: '2025-07-20',
    })
    expect(A.total_return_pct).toBeNull() // NOT +10%
    expect(A.incomplete).toBe(true)
  })

  it('a zero effective close is NOT a −100% return', () => {
    const A = computeAdjustedSeriesReturn({
      adjRows: [
        { date: '2025-01-02', open: 100, close: 100 },
        { date: '2025-07-18', open: 0, close: 0 },
      ],
      joinDate: '2025-01-01',
      asOfDate: '2025-07-20',
    })
    expect(A.total_return_pct).toBeNull()
    expect(A.incomplete).toBe(true)
  })

  it('A and B1 both reject a bad endpoint → never mutually "algo-crosschecked" on corruption', () => {
    const bad = [
      { date: '2025-01-02', open: -100, close: -100 },
      { date: '2025-07-18', open: -110, close: -110 },
    ]
    const adjusted = computeAdjustedSeriesReturn({ adjRows: bad, joinDate: '2025-01-01', asOfDate: '2025-07-20' })
    const b1 = computeFactorChainReturn({
      rawRows: bad,
      joinDate: '2025-01-01',
      asOfDate: '2025-07-18',
      events: [],
      coverage: 'complete',
    })
    expect(b1.total_return_pct).toBeNull()
    const rec = reconcileTotalReturns({ adjusted, factorChain: b1, requestedAsOf: '2025-07-20' })
    expect(rec.confidence).not.toBe('algo-crosschecked')
    expect(rec.total_return_pct).toBeNull()
    expect(rec.return_basis).toBe('pending')
  })
})

describe('total-return-calc · malformed event row degrades coverage (Codex U1)', () => {
  it('a DividendResult row with an unparseable price → source incomplete, NOT zero-events-complete', () => {
    const norm = normalizeCorporateActions({
      dividendResultRows: [
        { date: '2025-06-01', before_price: 'schema-drift', after_price: 99.5, stock_or_cache_dividend: '息' },
      ],
      sourceStatus: ALL_OK,
    })
    expect(norm.events).toHaveLength(0)
    expect(norm.coverage).toBe('incomplete') // a real event that failed to parse ≠ "no events"
    expect(norm.failed_sources).toContain('dividendResult')
  })

  it('a row with NO date (but other fields) → source incomplete, not silently dropped (Codex round-5 U1 hole)', () => {
    const norm = normalizeCorporateActions({
      dividendResultRows: [{ before_price: 100, after_price: 99.5, stock_or_cache_dividend: '息' }],
      sourceStatus: ALL_OK,
    })
    expect(norm.events).toHaveLength(0)
    expect(norm.coverage).toBe('incomplete') // date-less malformed row must not read as "zero events"
    expect(norm.failed_sources).toContain('dividendResult')
  })

  it('a null element in a source array → source incomplete', () => {
    const norm = normalizeCorporateActions({ splitRows: [null], sourceStatus: ALL_OK })
    expect(norm.coverage).toBe('incomplete')
    expect(norm.failed_sources).toContain('split')
  })

  it('a genuinely empty result (no rows) stays complete', () => {
    const norm = normalizeCorporateActions({ dividendResultRows: [], splitRows: [], sourceStatus: ALL_OK })
    expect(norm.coverage).toBe('complete')
  })
})

describe('total-return-calc · non-finite arithmetic fails closed (Codex round-5 N7 hole)', () => {
  it('a subnormal (>0) start_open that overflows the division → pending, never Infinity%', () => {
    const A = computeAdjustedSeriesReturn({
      adjRows: [
        { date: '2025-01-02', open: 5e-324, close: 5e-324 },
        { date: '2025-07-18', open: 1, close: 1 },
      ],
      joinDate: '2025-01-01',
      asOfDate: '2025-07-20',
    })
    expect(A.total_return_pct).toBeNull()
    expect(A.incomplete).toBe(true)
  })

  it('a factor-product overflow → B1 pending, factor_product nulled', () => {
    const b1 = computeFactorChainReturn({
      rawRows: [
        { date: '2025-01-02', open: 100, close: 100 },
        { date: '2025-12-31', open: 100, close: 100 },
      ],
      joinDate: '2025-01-01',
      asOfDate: '2025-12-31',
      events: [
        { date: '2025-06-01', factor: 1e200 },
        { date: '2025-06-02', factor: 1e200 },
      ],
      coverage: 'complete',
    })
    expect(b1.total_return_pct).toBeNull()
    expect(b1.incomplete).toBe(true)
    expect(b1.factor_product).toBeNull()
  })

  it('a subnormal start_open whose division overflows to Infinity → A/B1 null → not algo-crosschecked', () => {
    // 5e-324 is > 0 but 1/5e-324 overflows to Infinity, so the return itself is non-
    // finite and both calculators fail closed (so aOk/bOk are false).
    const bad = [
      { date: '2025-01-02', open: 5e-324, close: 5e-324 },
      { date: '2025-07-18', open: 1, close: 1 },
    ]
    const adjusted = computeAdjustedSeriesReturn({ adjRows: bad, joinDate: '2025-01-01', asOfDate: '2025-07-20' })
    const b1 = computeFactorChainReturn({
      rawRows: bad,
      joinDate: '2025-01-01',
      asOfDate: '2025-07-18',
      events: [],
      coverage: 'complete',
    })
    expect(adjusted.total_return_pct).toBeNull()
    expect(b1.total_return_pct).toBeNull()
    const rec = reconcileTotalReturns({ adjusted, factorChain: b1, requestedAsOf: '2025-07-20' })
    expect(rec.confidence).not.toBe('algo-crosschecked')
    expect(rec.total_return_pct).toBeNull()
  })
})

describe('total-return-calc · typed-row / overflow-safe primitives (Codex round-6 U1/N7 holes)', () => {
  it('num() rejects boolean / array / object (no Number() coercion of schema drift)', () => {
    expect(num(true)).toBeNull()
    expect(num(false)).toBeNull()
    expect(num([1000])).toBeNull()
    expect(num({ v: 1 })).toBeNull()
    expect(num(100)).toBe(100) // real number still parses
    expect(num('99.5')).toBe(99.5) // numeric string still parses
  })

  it('a boolean-coerced price field → source incomplete, never a fake factor', () => {
    const norm = normalizeCorporateActions({
      splitRows: [{ date: '2025-02-01', before_price: true, after_price: 0.5 }],
      sourceStatus: ALL_OK,
    })
    expect(norm.events).toHaveLength(0)
    expect(norm.coverage).toBe('incomplete')
    expect(norm.failed_sources).toContain('split')
  })

  it('an array-coerced price field ([1000]) → source incomplete', () => {
    const norm = normalizeCorporateActions({
      splitRows: [{ date: '2025-02-01', before_price: [1000], after_price: [999] }],
      sourceStatus: ALL_OK,
    })
    expect(norm.coverage).toBe('incomplete')
  })

  it('isValidCalendarDate rejects a shape-valid but non-existent date; malformed date → source incomplete', () => {
    expect(isValidCalendarDate('2025-02-28')).toBe(true)
    expect(isValidCalendarDate('2025-02-31')).toBe(false) // no Feb 31
    expect(isValidCalendarDate('2025-13-01')).toBe(false) // no month 13
    expect(isValidCalendarDate('bad')).toBe(false)
    const norm = normalizeCorporateActions({
      dividendResultRows: [{ date: '2025-02-31', before_price: 100, after_price: 99.5 }],
      sourceStatus: ALL_OK,
    })
    expect(norm.events).toHaveLength(0)
    expect(norm.coverage).toBe('incomplete')
  })

  it('round2 is overflow-safe: a finite huge value is kept, not fabricated into Infinity', () => {
    expect(round2(1.2345)).toBe(1.23)
    expect(round2(1e307)).toBe(1e307) // Math.round(1e307*100) would be Infinity
    expect(Number.isFinite(round2(1e308))).toBe(true)
    expect(round2(Infinity)).toBe(Infinity) // non-finite passes through untouched
  })

  it('a huge-but-finite A vs a flat B is algo-crosschecked WITH a divergence warning (not silent)', () => {
    // start 1 → end 1e305 is an absurd (but finite) +1e307% adjusted return.
    const adjusted = computeAdjustedSeriesReturn({
      adjRows: [
        { date: '2025-01-02', open: 1, close: 1 },
        { date: '2025-07-18', open: 1e305, close: 1e305 },
      ],
      joinDate: '2025-01-01',
      asOfDate: '2025-07-18',
    })
    const b1 = computeFactorChainReturn({
      rawRows: [
        { date: '2025-01-02', open: 1, close: 1 },
        { date: '2025-07-18', open: 1, close: 1 },
      ],
      joinDate: '2025-01-01',
      asOfDate: '2025-07-18',
      events: [],
      coverage: 'complete',
    })
    expect(Number.isFinite(adjusted.total_return_pct)).toBe(true) // finite, not nulled
    const rec = reconcileTotalReturns({ adjusted, factorChain: b1, requestedAsOf: '2025-07-18' })
    // Both finite → the cross-check completes and the huge gap is flagged, never hidden.
    expect(Number.isFinite(rec.crosscheck_delta_pp)).toBe(true)
    expect(rec.warning).toBe('adj-vs-reconstruct-divergence')
  })

  it('factor-product underflow to 0 → total null AND factor_product null (>0 invariant)', () => {
    const b1 = computeFactorChainReturn({
      rawRows: [
        { date: '2025-01-02', open: 100, close: 100 },
        { date: '2025-12-31', open: 100, close: 100 },
      ],
      joinDate: '2025-01-01',
      asOfDate: '2025-12-31',
      events: [
        { date: '2025-06-01', factor: 1e-200 },
        { date: '2025-06-02', factor: 1e-200 },
      ],
      coverage: 'complete',
    })
    expect(b1.total_return_pct).toBeNull()
    expect(b1.factor_product).toBeNull() // 0 is not a valid product
  })
})

describe('total-return-calc · coverage / fallback honesty', () => {
  it('a failed corporate-action source → coverage incomplete → algorithm_check_unavailable (never assume 0 events)', () => {
    const { rec } = run('0050', { sourceStatus: { split: 'failed' } })
    // Split fetch failed on a name that HAS a split → we must not silently treat
    // the window as event-free. B1 is disqualified; A stands alone, flagged.
    expect(rec.confidence).toBe('single-source-adjusted')
    expect(rec.warning).toBe('algorithm_check_unavailable')
    expect(rec.total_return_pct).toBe(12.42) // A headline still shown
  })

  it('A absent → pending, headline withheld, raw price_return exposed separately (never raw-as-total)', () => {
    const s = fx.stocks['0056']
    const A = computeAdjustedSeriesReturn({ adjRows: [], joinDate: JOIN, asOfDate: ASOF })
    const norm = normalizeCorporateActions({ dividendResultRows: s.events.dividendResult })
    const B1 = computeFactorChainReturn({
      rawRows: [s.raw.start, s.raw.effective],
      joinDate: JOIN,
      asOfDate: ASOF,
      events: norm.events,
      coverage: norm.coverage,
    })
    const rec = reconcileTotalReturns({ adjusted: A, factorChain: B1, requestedAsOf: ASOF })
    expect(rec.total_return_pct).toBeNull()
    expect(rec.return_basis).toBe('pending')
    expect(rec.confidence).toBeNull()
    expect(rec.freshness).toBe('pending')
    expect(rec.price_return_pct).toBe(-14.05) // raw exposed but NOT as total return
  })
})

describe('total-return-calc · event window + freshness edges', () => {
  it('an event on the start_date itself is excluded (open already ex-adjusted)', () => {
    const rawRows = [
      { date: '2024-07-01', open: 100, close: 100 },
      { date: '2024-12-31', open: 110, close: 110 },
    ]
    // ex-event ON the start date must NOT be applied.
    const onStart = computeFactorChainReturn({
      rawRows,
      joinDate: JOIN,
      asOfDate: '2024-12-31',
      events: [{ date: '2024-07-01', factor: 0.9 }],
    })
    expect(onStart.event_count).toBe(0)
    expect(onStart.total_return_pct).toBe(10) // pure price return, no factor applied
    // ex-event AFTER the start date IS applied.
    const afterStart = computeFactorChainReturn({
      rawRows,
      joinDate: JOIN,
      asOfDate: '2024-12-31',
      events: [{ date: '2024-08-01', factor: 0.9 }],
    })
    expect(afterStart.event_count).toBe(1)
    expect(afterStart.total_return_pct).toBe(round2Local((110 / (100 * 0.9) - 1) * 100)) // ≈22.22
  })

  it('freshness is current when effective_date === requestedAsOf, else stale', () => {
    const current = run('0056', { requestedAsOf: '2025-07-18' })
    expect(current.rec.freshness).toBe('current')
    const stale = run('0056', { requestedAsOf: '2025-07-20' })
    expect(stale.rec.freshness).toBe('stale')
  })

  it('formatAsOfLabel renders full year + weekday, null on malformed', () => {
    expect(formatAsOfLabel('2025-07-18')).toBe('2025-07-18(週五)')
    expect(formatAsOfLabel('2026-07-22')).toBe('2026-07-22(週三)')
    expect(formatAsOfLabel('bad')).toBeNull()
    expect(formatAsOfLabel(null)).toBeNull()
  })
})

function round2Local(n) {
  return Math.round(n * 100) / 100
}
