// @ts-check
import { describe, it, expect } from 'vitest'
import {
  winsorize,
  quantileRank,
  zScore,
  scoreValue,
  scoreGrowth,
  scoreFlow,
  scoreRisk,
  scoreStock,
  buildAdjustedRiskInput,
} from '../../scripts/lib/podcast-scoring.mjs'

describe('winsorize', () => {
  it('clips extremes at 5th/95th percentile', () => {
    const w = winsorize([1, 2, 3, 4, 5, 6, 7, 8, 9, 100], 0.05, 0.95)
    expect(Math.max(...w)).toBeLessThan(100)
    expect(Math.min(...w)).toBeGreaterThanOrEqual(1)
  })
  it('returns series unchanged when < 3 finite values', () => {
    expect(winsorize([1, 2])).toEqual([1, 2])
  })
  it('filters non-finite values', () => {
    const w = winsorize([NaN, 1, 2, null, 3, 4, 5])
    expect(w.every(Number.isFinite)).toBe(true)
  })
})

describe('quantileRank', () => {
  it('returns 0 for value below all', () => {
    expect(quantileRank(0, [1, 2, 3, 4, 5])).toBe(0)
  })
  it('returns 1 for value above all', () => {
    expect(quantileRank(99, [1, 2, 3, 4, 5])).toBe(1)
  })
  it('returns ~0.5 for median value', () => {
    const r = quantileRank(3, [1, 2, 3, 4, 5])
    expect(r).toBeGreaterThan(0.3)
    expect(r).toBeLessThanOrEqual(0.6)
  })
  it('returns null when series too short', () => {
    expect(quantileRank(5, [1, 2])).toBeNull()
  })
  it('returns null for NaN input', () => {
    expect(quantileRank(NaN, [1, 2, 3, 4, 5])).toBeNull()
  })
})

describe('zScore', () => {
  it('returns 0 for mean value', () => {
    const z = zScore(3, [1, 2, 3, 4, 5])
    expect(Math.abs(z)).toBeLessThan(0.1)
  })
  it('returns positive for above-mean', () => {
    expect(zScore(10, [1, 2, 3, 4, 5])).toBeGreaterThan(0)
  })
  it('returns null when std=0', () => {
    expect(zScore(5, [5, 5, 5, 5])).toBeNull()
  })
})

describe('scoreValue', () => {
  it('cheap PER (low quantile of self 3Y) → high score', () => {
    const r = scoreValue({ latest: 10, history3y: [20, 22, 25, 28, 30, 35, 40] })
    expect(r.score).toBeGreaterThanOrEqual(75)
    expect(r.quantile).toBeLessThan(0.2)
    expect(r.rationale).toContain('self 3Y')
  })
  it('expensive PER (high quantile) → low score', () => {
    const r = scoreValue({ latest: 50, history3y: [10, 12, 15, 18, 20, 25, 30] })
    expect(r.score).toBeLessThanOrEqual(40)
  })
  it('negative PER (loss) → 30 score', () => {
    expect(scoreValue({ latest: -5, history60d: [10, 15, 20] }).score).toBe(30)
  })
  it('missing PER → 50 neutral', () => {
    expect(scoreValue({ latest: null, history60d: [] }).score).toBe(50)
  })
  it('no history fallback uses absolute heuristic', () => {
    expect(scoreValue({ latest: 10, history60d: [] }).score).toBe(75)
    expect(scoreValue({ latest: 100, history60d: [] }).score).toBe(35)
  })
  it('empty history3y falls back to history60d ([] is truthy — Codex P2#3)', () => {
    const r = scoreValue({ latest: 10, history3y: [], history60d: [20, 22, 25, 28, 30, 35, 40] })
    expect(r.quantile).toBeLessThan(0.2) // ranked vs 60D, NOT the no-history heuristic
    expect(r.rationale).toContain('60D')
  })
  it('regime-shift guard: cheap vs 3Y but not vs 60D → uses 60D (Qwen A/D)', () => {
    const r = scoreValue({
      latest: 14,
      history3y: [40, 45, 50, 55, 60, 65, 70, 80, 90, 100], // 14 ≈ bottom percentile
      history60d: [10, 11, 12, 12.5, 13, 13.5, 14, 14.5, 15, 16], // 14 ≈ mid/high
    })
    expect(r.rationale).toContain('regime-shift guard')
    expect(r.score).toBeLessThan(80) // not the ultra-cheap 3Y score
  })
})

describe('scoreGrowth', () => {
  it('clamps +500% spike to +200 ceiling', () => {
    const r = scoreGrowth({ latestYoY: 500, history12mYoY: [50, 40, 30, 20, 10, 5, 0] })
    expect(r.clampedLatest).toBe(200)
    // 6 consecutive positive months gives boost
    expect(r.score).toBeGreaterThanOrEqual(85)
  })
  it('penalty for < 6 months history', () => {
    const short = scoreGrowth({ latestYoY: 50, history12mYoY: [40, 30] })
    const long = scoreGrowth({ latestYoY: 50, history12mYoY: [40, 30, 20, 10, 5, 0] })
    expect(short.score).toBeLessThan(long.score)
  })
  it('negative YoY → low score', () => {
    expect(scoreGrowth({ latestYoY: -30, history12mYoY: [] }).score).toBeLessThan(40)
  })
  it('continuity bonus: 6+ months positive → +12', () => {
    const r = scoreGrowth({
      latestYoY: 10,
      history12mYoY: [5, 5, 5, 5, 5, 5, 5, 5],
    })
    expect(r.score).toBeGreaterThanOrEqual(35)
  })
  it('null YoY → 40 default', () => {
    expect(scoreGrowth({ latestYoY: null, history12mYoY: [] }).score).toBe(40)
  })
  it('null in history breaks the continuity streak ([pos, null, pos] ≠ run — Codex P1#2)', () => {
    const withNull = scoreGrowth({ latestYoY: 10, history12mYoY: [5, null, 5, 5, 5, 5, 5, 5] })
    const noNull = scoreGrowth({ latestYoY: 10, history12mYoY: [5, 5, 5, 5, 5, 5, 5, 5] })
    expect(withNull.score).toBeLessThan(noNull.score) // null cut the streak → less boost
    expect(withNull.rationale).toContain('1 consec+')
  })
})

describe('scoreFlow', () => {
  it('strong 5D positive accumulation with 60D context → high score', () => {
    const r = scoreFlow({
      recent5d: [5000, 8000, 3000, 4000, 6000],
      history60d: Array.from({ length: 60 }, () => Math.random() * 2000 - 1000),
    })
    expect(r.score).toBeGreaterThanOrEqual(60)
  })
  it('3 of 3 recent days positive → bonus', () => {
    const r = scoreFlow({
      recent5d: [-1000, -500, 3000, 2000, 1500],
      history60d: [],
    })
    expect(r.threeDayPositive).toBe(3)
  })
  it('all negative → low score', () => {
    const r = scoreFlow({
      recent5d: [-1000, -2000, -3000, -1500, -800],
      history60d: [],
    })
    expect(r.score).toBeLessThanOrEqual(50)
  })
  it('empty recent → 40 default', () => {
    expect(scoreFlow({ recent5d: [], history60d: [] }).score).toBe(40)
  })
  it('no chip data at all → 40 + honest rationale + null components', () => {
    const r = scoreFlow({ recent5d: [], history60d: [] })
    expect(r.score).toBe(40)
    expect(r.rationale).toBe('no chip data')
    expect(r.components).toEqual({ foreign: null, trust: null, large: null })
  })
  it('投信 net buying lifts the composite above 外資-neutral', () => {
    const base = { recent5d: [0, 0, 0, 0, 0], history60d: Array.from({ length: 60 }, () => 0) }
    const foreignOnly = scoreFlow(base)
    const withTrust = scoreFlow({
      ...base,
      trustRecent5d: [3000, 4000, 5000, 2000, 6000],
      trustHistory60d: Array.from({ length: 60 }, () => 500),
    })
    expect(withTrust.score).toBeGreaterThan(foreignOnly.score)
    expect(withTrust.components.trust).not.toBeNull()
    expect(withTrust.rationale).toContain('投信')
  })
  it('大戶 accumulation (positive WoW) raises score; distribution lowers it', () => {
    const accumulating = scoreFlow({ recent5d: [], history60d: [], largeHolderDeltaPct: 1.5 })
    const distributing = scoreFlow({ recent5d: [], history60d: [], largeHolderDeltaPct: -1.5 })
    expect(accumulating.score).toBeGreaterThan(distributing.score)
    expect(accumulating.rationale).toContain('大戶')
    expect(accumulating.components.large).not.toBeNull()
  })
  it('大戶-only data still scores when 外資/投信 absent (renormalise to present leg)', () => {
    const r = scoreFlow({ recent5d: [], history60d: [], largeHolderDeltaPct: 2.0 })
    expect(r.components.foreign).toBeNull()
    expect(r.components.trust).toBeNull()
    expect(r.components.large).toBeGreaterThan(50)
    expect(r.score).toBeCloseTo(r.components.large, 5)
  })
  it('rationale surfaces all three legs (外資/投信/大戶) when present', () => {
    const r = scoreFlow({
      recent5d: [5000, 6000, 7000, 4000, 8000],
      history60d: Array.from({ length: 60 }, () => 500),
      trustRecent5d: [1000, 2000, 3000, 1000, 2000],
      trustHistory60d: Array.from({ length: 60 }, () => 200),
      largeHolderDeltaPct: 0.42,
    })
    expect(r.rationale).toContain('外資')
    expect(r.rationale).toContain('投信')
    expect(r.rationale).toContain('大戶')
    expect(r.rationale).toContain('0.42pp')
    expect(r.components.foreign).not.toBeNull()
    expect(r.components.trust).not.toBeNull()
    expect(r.components.large).not.toBeNull()
  })
  it('外資-only is backward compatible (composite == foreign leg, rationale leads with 外資)', () => {
    const r = scoreFlow({
      recent5d: [5000, 8000, 3000, 4000, 6000],
      history60d: Array.from({ length: 60 }, () => 500),
    })
    expect(r.components.trust).toBeNull()
    expect(r.components.large).toBeNull()
    expect(r.score).toBeCloseTo(r.components.foreign, 5)
    expect(r.rationale.startsWith('外資')).toBe(true)
  })
  it('null 大戶 delta is EXCLUDED, not voted neutral 50 (honest degradation, Number(null)===0 trap)', () => {
    const withNullLarge = scoreFlow({
      recent5d: [5000, 8000, 3000, 4000, 6000],
      history60d: Array.from({ length: 60 }, () => 500),
      largeHolderDeltaPct: null,
    })
    expect(withNullLarge.components.large).toBeNull()
    expect(withNullLarge.rationale).not.toContain('大戶')
    // 大戶 must not dilute the score: composite equals the 外資-only score.
    const foreignOnly = scoreFlow({
      recent5d: [5000, 8000, 3000, 4000, 6000],
      history60d: Array.from({ length: 60 }, () => 500),
    })
    expect(withNullLarge.score).toBeCloseTo(foreignOnly.score, 5)
  })
  it('flat 60D history (std=0) never produces NaN score', () => {
    const r = scoreFlow({
      recent5d: [1000, 1000, 1000, 1000, 1000],
      history60d: Array.from({ length: 60 }, () => 1000),
    })
    expect(Number.isFinite(r.score)).toBe(true)
    expect(Number.isNaN(r.score)).toBe(false)
  })
  it('real 大戶 delta of 0 is a present neutral signal (distinct from null/absent)', () => {
    const r = scoreFlow({ recent5d: [], history60d: [], largeHolderDeltaPct: 0 })
    expect(r.components.large).toBe(50)
    expect(r.rationale).toContain('大戶 +0.00pp')
    expect(r.score).toBeCloseTo(50, 5)
  })
  it('all chip absent with explicit null 大戶 → 40 / no chip data (production cron null path)', () => {
    const r = scoreFlow({
      recent5d: [],
      history60d: [],
      trustRecent5d: [],
      trustHistory60d: [],
      largeHolderDeltaPct: null,
    })
    expect(r.score).toBe(40)
    expect(r.rationale).toBe('no chip data')
    expect(r.components).toEqual({ foreign: null, trust: null, large: null })
  })
  it('blank-string 大戶 delta is treated as missing, not Number("")===0 neutral 50', () => {
    const r = scoreFlow({ recent5d: [], history60d: [], largeHolderDeltaPct: '' })
    expect(r.components.large).toBeNull()
    expect(r.score).toBe(40)
    expect(r.rationale).toBe('no chip data')
  })
})

describe('scoreRisk', () => {
  it('moderate price + low PBR → high safety', () => {
    const r = scoreRisk({
      price: 100,
      history20d: [98, 99, 100, 101, 102],
      history60d: [90, 92, 95, 98, 100],
      pbr: 2.0,
      basis: 'adjusted',
    })
    expect(r.score).toBeGreaterThanOrEqual(60)
  })
  it('1M +50% run-up → heavy penalty', () => {
    const r = scoreRisk({
      price: 150,
      history20d: [100, 100, 100, 100, 100],
      history60d: [80, 80, 80, 80, 80],
      pbr: 3.0,
      basis: 'adjusted',
    })
    expect(r.score).toBeLessThanOrEqual(35)
  })
  it('high PBR > 8 → penalty', () => {
    const r = scoreRisk({
      price: 100,
      history20d: [100, 100, 100],
      history60d: [100, 100],
      pbr: 9.0,
      basis: 'adjusted',
    })
    expect(r.score).toBeLessThanOrEqual(55)
  })
  it('uses adjusted 1M return across ex-dividend instead of the lower raw close', () => {
    const input = buildAdjustedRiskInput({
      fields: { price: 127.4, adjusted_price: 130, pbr: 2 },
      series: {
        priceHistory20d: [100],
        priceHistory60d: [100],
        adjustedPriceHistory20d: [100],
        adjustedPriceHistory60d: [100],
        adjustedPriceBasis: 'adjusted',
      },
    })
    const r = scoreRisk(input)

    expect(input.price).toBe(130)
    expect(r.pct1m).toBe(30)
    expect(r.runUpPenalty).toBe(-25)
    expect(r.score).toBe(45)
    expect(r.basis).toBe('total-return')
  })
  it('withholds run-up returns when adjusted basis provenance is absent', () => {
    const r = scoreRisk({
      price: 130,
      history20d: [100],
      history60d: [100],
      pbr: 2,
    })
    expect(r.pct1m).toBeNull()
    expect(r.pct3m).toBeNull()
    expect(r.runUpPenalty).toBe(0)
    expect(r.basis).toBeNull()
  })
})

describe('scoreStock integration', () => {
  it('produces 4-dim score bundle for a happy case', () => {
    const r = scoreStock({
      value: { latest: 12, history3y: [20, 22, 25, 30, 35] },
      growth: { latestYoY: 25, history12mYoY: [20, 18, 15, 10, 5, 0] },
      flow: {
        recent5d: [3000, 4000, 5000, 2000, 6000],
        history60d: Array.from({ length: 60 }, () => 500),
      },
      risk: {
        price: 110,
        history20d: [105, 107, 108, 109, 110],
        history60d: [100, 102, 105, 108, 110],
        pbr: 2.5,
        basis: 'adjusted',
      },
    })
    expect(r.dimensions.value).toBeGreaterThanOrEqual(70)
    expect(r.dimensions.growth).toBeGreaterThanOrEqual(40)
    expect(r.dimensions.flow).toBeGreaterThanOrEqual(50)
    expect(r.dimensions.risk).toBeGreaterThanOrEqual(50)
    expect(r.rationales.value).toMatch(/PER 12/)
    expect(r.rationales.value).toContain('self 3Y')
  })

  it('handles all-null gracefully', () => {
    const r = scoreStock({
      value: { latest: null, history60d: [] },
      growth: { latestYoY: null, history12mYoY: [] },
      flow: { recent5d: [], history60d: [] },
      risk: { price: null, history20d: [], history60d: [], pbr: null, basis: 'adjusted' },
    })
    expect(r.dimensions.value).toBeGreaterThanOrEqual(40)
    expect(r.dimensions.value).toBeLessThanOrEqual(60)
  })

  it('differentiates strong vs weak stocks', () => {
    const strong = scoreStock({
      value: { latest: 10, history60d: [25, 30, 35, 40] },
      growth: { latestYoY: 50, history12mYoY: [40, 30, 25, 20, 15, 10, 5] },
      flow: {
        recent5d: [5000, 6000, 7000, 4000, 8000],
        history60d: Array.from({ length: 60 }, () => 1000),
      },
      risk: {
        price: 100,
        history20d: [98, 99, 100],
        history60d: [95, 98, 100],
        pbr: 2,
        basis: 'adjusted',
      },
    })
    const weak = scoreStock({
      value: { latest: 60, history60d: [25, 30, 35, 40] },
      growth: { latestYoY: -20, history12mYoY: [-15, -10, -5, 0, 5] },
      flow: {
        recent5d: [-3000, -4000, -2000, -1000, -5000],
        history60d: Array.from({ length: 60 }, () => 100),
      },
      risk: {
        price: 200,
        history20d: [120, 130, 150, 180, 200],
        history60d: [100, 110, 130, 150, 200],
        pbr: 9,
        basis: 'adjusted',
      },
    })
    const strongTotal = Object.values(strong.dimensions).reduce((s, v) => s + v, 0)
    const weakTotal = Object.values(weak.dimensions).reduce((s, v) => s + v, 0)
    expect(strongTotal).toBeGreaterThan(weakTotal + 50) // significant differentiation
  })
})
