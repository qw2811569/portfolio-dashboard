// @vitest-environment node

import { describe, expect, it } from 'vitest'
import {
  spearman,
  normalizeWalk,
  divergenceScore,
  selectFocusHoldings,
} from '../../../../api/_lib/chips/divergence.js'

describe('spearman · rank correlation', () => {
  it('returns +1 for perfectly co-ranked series', () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1, 5)
    // monotonic but non-linear still +1 (rank-based, unlike Pearson)
    expect(spearman([1, 2, 3, 4], [1, 4, 9, 16])).toBeCloseTo(1, 5)
  })

  it('returns -1 for perfectly inverse-ranked series', () => {
    expect(spearman([1, 2, 3, 4], [40, 30, 20, 10])).toBeCloseTo(-1, 5)
  })

  it('returns null when a series is flat (no variance) or too short', () => {
    expect(spearman([5, 5, 5], [1, 2, 3])).toBeNull()
    expect(spearman([1], [2])).toBeNull()
  })
})

describe('normalizeWalk · [0,100] resampled walk for DivergeChart', () => {
  it('min-max scales onto [0,100] with the endpoints pinned', () => {
    const w = normalizeWalk([10, 20, 30, 40, 50], 10)
    expect(w).toHaveLength(10)
    expect(w[0]).toBeCloseTo(0, 5)
    expect(w[w.length - 1]).toBeCloseTo(100, 5)
    // monotonic rising input stays monotonic
    for (let i = 1; i < w.length; i += 1) expect(w[i]).toBeGreaterThanOrEqual(w[i - 1])
  })

  it('resamples to the requested point count', () => {
    expect(normalizeWalk([0, 100], 10)).toHaveLength(10)
    expect(normalizeWalk([0, 1, 2, 3, 4, 5, 6, 7], 5)).toHaveLength(5)
  })

  it('maps a flat series to a constant mid-line (50)', () => {
    expect(normalizeWalk([7, 7, 7, 7], 4)).toEqual([50, 50, 50, 50])
  })

  it('returns null for a series shorter than 2 finite points', () => {
    expect(normalizeWalk([5], 10)).toBeNull()
    expect(normalizeWalk([], 10)).toBeNull()
    expect(normalizeWalk(['x', null], 10)).toBeNull()
  })
})

describe('divergenceScore', () => {
  it('scores price-up/chips-down (出貨) high with signMismatch=1', () => {
    const r = divergenceScore({
      price: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
      chips: [100, 90, 80, 70, 60, 50, 40, 30, 20, 10],
    })
    expect(r).not.toBeNull()
    expect(r.signMismatch).toBe(1)
    expect(r.spearman).toBeCloseTo(-1, 5)
    expect(r.score).toBeGreaterThan(0.7) // strong divergence
  })

  it('scores aligned price+chips (price up, chips up) low', () => {
    const r = divergenceScore({
      price: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
      chips: [12, 20, 26, 32, 40, 46, 54, 62, 70, 80],
    })
    expect(r.signMismatch).toBe(0)
    expect(r.spearman).toBeGreaterThan(0.9)
    expect(r.score).toBeLessThan(0.15)
  })

  it('aligns all derivations to the leading n-window: trailing-beyond-n points do not change the score (deep-scan R4)', () => {
    // n = min(len). Before the fix, normalizeWalk consumed the FULL price series so its terminal
    // came from index length-1 while spearman/netSign used slice(0,n). Now every derivation shares
    // p/c[0..n-1], so an equal-length input and a longer one whose extra trailing points sit beyond
    // n produce the SAME result.
    //
    // NOTE (Qwen R4): the price window MUST be NON-MONOTONIC for this to have teeth. On a
    // monotonic-rising series min-max normalization always pins the terminal to 100 regardless of
    // trailing values, so old and new both give terminalGap=0 and the test can't tell them apart.
    // Here the n-window terminal (40) is the window MIN (→0), and the trailing 200 is a new max — so
    // the OLD code's full-series normalizeWalk would map the terminal to ~100 and diverge from the
    // sliced baseline, while the NEW code (slice-first) stays equal.
    const baseline = divergenceScore({
      price: [50, 55, 42, 58, 45, 40],
      chips: [55, 50, 48, 52, 46, 42],
    })
    const withTrailing = divergenceScore({
      price: [50, 55, 42, 58, 45, 40, 200, -30, 180],
      chips: [55, 50, 48, 52, 46, 42],
    })
    expect(baseline).not.toBeNull()
    expect(withTrailing).toEqual(baseline)
  })

  it('returns null when a series is too short (< minPoints)', () => {
    expect(divergenceScore({ price: [1, 2, 3], chips: [3, 2, 1] })).toBeNull()
  })

  it('returns null when a series is flat (no divergence story)', () => {
    expect(
      divergenceScore({
        price: [50, 50, 50, 50, 50, 50],
        chips: [10, 20, 30, 40, 50, 60],
      })
    ).toBeNull()
  })
})

describe('selectFocusHoldings', () => {
  const rising = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
  const falling = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10]
  const risingChips = [12, 20, 26, 32, 40, 46, 54, 62, 70, 80]

  it('ranks the most divergent holdings first and caps at topN', () => {
    const picked = selectFocusHoldings(
      [
        { code: 'ALIGN', price: rising, chips: risingChips }, // low divergence
        { code: 'DIVERGE', price: rising, chips: falling }, // high divergence
        { code: 'MID', price: rising, chips: [50, 55, 52, 58, 54, 60, 57, 62, 59, 65] },
      ],
      { topN: 2 }
    )
    expect(picked).toHaveLength(2)
    expect(picked[0].code).toBe('DIVERGE')
  })

  it('drops holdings whose series cannot be judged (short / flat), never pads', () => {
    const picked = selectFocusHoldings([
      { code: 'GOOD', price: rising, chips: falling },
      { code: 'SHORT', price: [1, 2, 3], chips: [3, 2, 1] }, // < minPoints
      { code: 'FLAT', price: [5, 5, 5, 5, 5, 5], chips: rising }, // flat → null
    ])
    expect(picked.map((p) => p.code)).toEqual(['GOOD'])
  })

  it('classifies tone: price up + chips up = good, price up + chips down = warn', () => {
    const picked = selectFocusHoldings(
      [
        { code: 'HEALTHY', price: rising, chips: risingChips },
        { code: 'DISTRIB', price: rising, chips: falling },
      ],
      { topN: 5 }
    )
    expect(picked.find((p) => p.code === 'HEALTHY').tone).toBe('good')
    expect(picked.find((p) => p.code === 'DISTRIB').tone).toBe('warn')
  })

  it('emits normalized 10-point walks ready for DivergeChart', () => {
    const [card] = selectFocusHoldings([{ code: 'X', price: rising, chips: falling }])
    expect(card.price).toHaveLength(10)
    expect(card.chips).toHaveLength(10)
    expect(Math.min(...card.price)).toBeCloseTo(0, 5)
    expect(Math.max(...card.price)).toBeCloseTo(100, 5)
  })

  it('is deterministic: same data → same focus set (tie-break by code)', () => {
    const holdings = [
      { code: 'BBB', price: rising, chips: falling },
      { code: 'AAA', price: rising, chips: falling }, // identical score → AAA first
    ]
    const a = selectFocusHoldings(holdings, { topN: 1 })
    const b = selectFocusHoldings(holdings, { topN: 1 })
    expect(a[0].code).toBe('AAA')
    expect(a).toEqual(b)
  })
})
