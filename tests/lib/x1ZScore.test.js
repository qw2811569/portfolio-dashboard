import { describe, expect, it } from 'vitest'
import {
  X1_MAX_ABS_ZSCORE,
  alignReturnSeries,
  calculateX1ZScore,
  deriveX1Interpretation,
} from '../../src/lib/x1ZScore.js'

function buildDate(index) {
  return `2026-04-${String(index).padStart(2, '0')}`
}

// Test-local return-series fixture. The production value-series builder was deleted with the
// performance-basis class closure (a holdings value series is not performance —
// docs/decisions/2026-09-08-performance-basis-class-closure.md); these tests exercise the z-score
// MATH on already-certified daily returns, so they build consecutive-day returns directly.
function returnsFromValues(snapshots, key) {
  const sorted = [...snapshots].sort((a, b) => a.date.localeCompare(b.date))
  const series = []
  for (let i = 1; i < sorted.length; i += 1) {
    const previous = sorted[i - 1]
    const current = sorted[i]
    series.push({
      date: current.date,
      previousDate: previous.date,
      returnPct: Math.round((current[key] / previous[key] - 1) * 100 * 10000) / 10000,
    })
  }
  return series
}

describe('lib/x1ZScore', () => {
  // Export-surface fence (Codex R3 M-A4): re-adding the raw value-series builder is behaviour-neutral
  // for every endpoint witness as long as nothing calls it, so the module surface itself is pinned.
  it('does not export a value-series builder — the z-score consumes certified returns only', async () => {
    const mod = await import('../../src/lib/x1ZScore.js')
    expect(Object.keys(mod).sort()).toEqual([
      'X1_MAX_ABS_ZSCORE',
      'X1_RECENT_WINDOW_DAYS',
      'X1_TRAILING_STD_DAYS',
      'alignReturnSeries',
      'calculateX1ZScore',
      'deriveX1Interpretation',
    ])
  })

  it('computes a positive anomaly when the latest relative move is much larger than recent history', () => {
    const portfolioDailyReturns = []
    const benchmarkDailyReturns = []
    const diffs = [
      0.2, -0.2, 0.1, -0.1, 0.15, -0.15, 0.2, -0.2, 0.1, -0.1, 0.15, -0.15, 0.2, -0.2, 0.1, -0.1,
      0.15, -0.15, 0.2, 1.8,
    ]

    diffs.forEach((diff, index) => {
      const date = buildDate(index + 1)
      // SWEEP-13 (#30): real rows (certified daily-return records) carry previousDate — the
      // period the return spans. alignReturnSeries now joins on ${date}|${previousDate}, so fixtures
      // must include it (matching the production shape) or every row drops out.
      const previousDate = buildDate(index)
      portfolioDailyReturns.push({ date, previousDate, returnPct: 1 + diff })
      benchmarkDailyReturns.push({ date, previousDate, returnPct: 1 })
    })

    const result = calculateX1ZScore({
      portfolioDailyReturns,
      benchmarkDailyReturns,
      trailingWindow: 20,
      recentWindow: 7,
    })

    expect(result.zScore).toBeGreaterThan(2)
    expect(result.interpretation).toBe('anomaly')
    expect(result.latestDate).toBe('2026-04-20')
    expect(result.sampleSize).toBe(20)
    expect(result.recentSeries).toHaveLength(7)
  })

  it('returns an unavailable result when aligned history is too short', () => {
    const result = calculateX1ZScore({
      portfolioDailyReturns: [{ date: '2026-04-01', returnPct: 1.2 }],
      benchmarkDailyReturns: [{ date: '2026-04-01', returnPct: 0.8 }],
      trailingWindow: 20,
    })

    expect(result.zScore).toBeNull()
    expect(result.reason).toBe('insufficient_history')
  })

  it('maps interpretation thresholds predictably', () => {
    expect(deriveX1Interpretation(0.4)).toBe('normal')
    expect(deriveX1Interpretation(1.1)).toBe('outperform')
    expect(deriveX1Interpretation(-1.1)).toBe('underperform')
    expect(deriveX1Interpretation(2.1)).toBe('anomaly')
  })

  it('SWEEP-13 (#30): excludes a mismatched return period (asymmetric gap), never joins it', () => {
    // Same end date 04-04, but portfolio spans 2 days (gap at 04-03) while benchmark spans 1 day.
    // Different period → must NOT align (comparing a 2-day move to a 1-day move is apples-to-oranges).
    const portfolioDailyReturns = [
      { date: '2026-04-02', previousDate: '2026-04-01', returnPct: 1.5 },
      { date: '2026-04-04', previousDate: '2026-04-02', returnPct: 3.0 },
    ]
    const benchmarkDailyReturns = [
      { date: '2026-04-02', previousDate: '2026-04-01', returnPct: 1.0 },
      { date: '2026-04-04', previousDate: '2026-04-03', returnPct: 1.0 },
    ]
    const aligned = alignReturnSeries(portfolioDailyReturns, benchmarkDailyReturns)
    // Only the 04-02 period matches on both endpoints; the 04-04 row has mismatched periods → dropped.
    expect(aligned.map((row) => row.date)).toEqual(['2026-04-02'])
  })

  it('SWEEP-13 (#31): a stably out-performing portfolio (non-zero mean, low variance) is NOT an anomaly', () => {
    const portfolioDailyReturns = []
    const benchmarkDailyReturns = []
    // Baseline: 19 days oscillating around +2% relative (mean ≈ 2.0, σ ≈ 0.1). Latest day sits AT the
    // +2% norm — high LEVEL but representative of its own baseline. Leave-one-out z ≈ 0.
    const diffs = Array.from({ length: 20 }, (_, i) => (i === 19 ? 2.0 : i % 2 === 0 ? 2.1 : 1.9))
    diffs.forEach((diff, index) => {
      const date = buildDate(index + 1)
      const previousDate = buildDate(index)
      portfolioDailyReturns.push({ date, previousDate, returnPct: 1 + diff })
      benchmarkDailyReturns.push({ date, previousDate, returnPct: 1 })
    })
    const result = calculateX1ZScore({
      portfolioDailyReturns,
      benchmarkDailyReturns,
      trailingWindow: 20,
      recentWindow: 7,
    })
    // Old un-centered x/σ = 2.0/0.1 → huge false anomaly. Centered leave-one-out (x−μ)/σ ≈ 0 → normal.
    expect(Math.abs(result.zScore)).toBeLessThan(1)
    expect(result.interpretation).toBe('normal')
  })

  it('SWEEP-13 R2 (#1): a latest outlier is NOT masked by including it in its own baseline (leave-one-out)', () => {
    // 19 calm baseline days alternating ±0.1% diff, then a latest −0.23% move. Self-included μ/σ drag
    // the point toward its own mean/σ → z ≈ −1.98 ('underperform', masked). Leave-one-out excludes
    // latest from the baseline → z ≈ −2.29, correctly crossing the abs>=2 anomaly boundary.
    const portfolioDailyReturns = []
    const benchmarkDailyReturns = []
    const diffs = []
    for (let i = 0; i < 19; i += 1) diffs.push(i % 2 === 0 ? 0.1 : -0.1)
    diffs.push(-0.23)
    diffs.forEach((diff, index) => {
      const date = buildDate(index + 1)
      const previousDate = buildDate(index)
      portfolioDailyReturns.push({ date, previousDate, returnPct: 1 + diff })
      benchmarkDailyReturns.push({ date, previousDate, returnPct: 1 })
    })
    const result = calculateX1ZScore({
      portfolioDailyReturns,
      benchmarkDailyReturns,
      trailingWindow: 20,
      recentWindow: 7,
    })
    expect(result.zScore).toBeLessThan(-2)
    expect(result.interpretation).toBe('anomaly')
  })

  it('SWEEP-13 R2 (#4): a null/blank returnPct is dropped, never coerced to a 0% diff', () => {
    // Number(null)===0 / Number('')===0 — a missing return must be DROPPED, not become a real 0 obs.
    const aligned = alignReturnSeries(
      [
        { date: '2026-04-02', previousDate: '2026-04-01', returnPct: 1.5 },
        { date: '2026-04-03', previousDate: '2026-04-02', returnPct: null },
        { date: '2026-04-04', previousDate: '2026-04-03', returnPct: '' },
        { date: '2026-04-05', previousDate: '2026-04-04', returnPct: Number.NaN },
        { date: '2026-04-06', previousDate: '2026-04-05', returnPct: Number.POSITIVE_INFINITY },
        { date: '2026-04-07', previousDate: '2026-04-06', returnPct: 2.0 },
      ],
      [
        { date: '2026-04-02', previousDate: '2026-04-01', returnPct: 1.0 },
        { date: '2026-04-03', previousDate: '2026-04-02', returnPct: 1.0 },
        { date: '2026-04-04', previousDate: '2026-04-03', returnPct: 1.0 },
        { date: '2026-04-05', previousDate: '2026-04-04', returnPct: 1.0 },
        { date: '2026-04-06', previousDate: '2026-04-05', returnPct: 1.0 },
        { date: '2026-04-07', previousDate: '2026-04-06', returnPct: 1.0 },
      ]
    )
    // Only the two finite-return periods survive; null/''/NaN/Infinity all drop (not coerced to 0).
    expect(aligned.map((row) => row.date)).toEqual(['2026-04-02', '2026-04-07'])
    expect(aligned.every((row) => Number.isFinite(row.diffPct))).toBe(true)
  })

  it('SWEEP-13 R2 (#2 cascade): an asymmetric snapshot gap drops the gap day AND the mismatched next-day period (2-for-1), honestly degrading to insufficient_history', () => {
    const days = Array.from({ length: 21 }, (_, i) => `2026-04-${String(i + 1).padStart(2, '0')}`)
    // Benchmark: complete history. Portfolio: same window but MISSING one mid-window day (a real
    // FinMind/cron gap — snapshot-worker soft-fails a day). The gap day has no portfolio row, and the
    // next day's period spans the gap (04-10→04-12) vs benchmark's 1-day period (04-11→04-12) — a
    // mismatch that must NOT join. Net aligned rows fall below the window → honest insufficient_history.
    const benchmarkSnapshots = days.map((date, i) => ({ date, close: 100 + i }))
    const portfolioSnapshots = days
      .filter((date) => date !== '2026-04-11')
      .map((date, i) => ({ date, totalValue: 1000 + i * 10 }))
    const portfolioDailyReturns = returnsFromValues(portfolioSnapshots, 'totalValue')
    const benchmarkDailyReturns = returnsFromValues(benchmarkSnapshots, 'close')
    const result = calculateX1ZScore({
      portfolioDailyReturns,
      benchmarkDailyReturns,
      trailingWindow: 20,
      recentWindow: 7,
    })
    expect(result.reason).toBe('insufficient_history')
    expect(result.sampleSize).toBeLessThan(20)
  })

  it('SWEEP-13 R2 (integration): a stable high-level outperformer is NOT an anomaly through the real builder pipeline', () => {
    // 19 baseline days oscillating ~+2% relative, then a latest day AT the +2% norm — built as VALUE
    // snapshots so the consecutive-day fixture builder re-derives the returns.
    const diffs = Array.from({ length: 20 }, (_, i) => (i === 19 ? 2.0 : i % 2 === 0 ? 2.1 : 1.9))
    const benchmarkSnapshots = [{ date: '2026-04-01', close: 100 }]
    const portfolioSnapshots = [{ date: '2026-04-01', totalValue: 1000 }]
    let value = 1000
    diffs.forEach((diff, i) => {
      const date = `2026-04-${String(i + 2).padStart(2, '0')}`
      value *= 1 + diff / 100 // benchmark flat (0% daily) → portfolio's daily return IS the relative diff
      portfolioSnapshots.push({ date, totalValue: value })
      benchmarkSnapshots.push({ date, close: 100 })
    })
    const portfolioDailyReturns = returnsFromValues(portfolioSnapshots, 'totalValue')
    const benchmarkDailyReturns = returnsFromValues(benchmarkSnapshots, 'close')
    const result = calculateX1ZScore({
      portfolioDailyReturns,
      benchmarkDailyReturns,
      trailingWindow: 20,
      recentWindow: 7,
    })
    // Old un-centered x/σ = 2.0/0.1 ≈ 20 → false anomaly. Centered leave-one-out → ~0 → normal.
    expect(result.reason).toBeNull()
    expect(result.sampleSize).toBe(20)
    expect(Math.abs(result.zScore)).toBeLessThan(1)
    expect(result.interpretation).toBe('normal')
  })

  it('SWEEP-13 R3 (#σ0): a deviation off a zero-variance baseline is an anomaly, not a false normal', () => {
    // 19 baseline days at EXACTLY 0% relative (σ=0), then a latest +1% move. A bare `σ>0 ? … : 0`
    // guard returned z=0/'normal' — but a spike off a perfectly constant history is a definitive outlier.
    const portfolioDailyReturns = []
    const benchmarkDailyReturns = []
    for (let i = 0; i < 19; i += 1) {
      const date = buildDate(i + 1)
      const previousDate = buildDate(i)
      portfolioDailyReturns.push({ date, previousDate, returnPct: 1 })
      benchmarkDailyReturns.push({ date, previousDate, returnPct: 1 })
    }
    portfolioDailyReturns.push({ date: '2026-04-20', previousDate: '2026-04-19', returnPct: 2 })
    benchmarkDailyReturns.push({ date: '2026-04-20', previousDate: '2026-04-19', returnPct: 1 })
    const result = calculateX1ZScore({
      portfolioDailyReturns,
      benchmarkDailyReturns,
      trailingWindow: 20,
      recentWindow: 7,
    })
    expect(result.zScore).toBe(X1_MAX_ABS_ZSCORE) // sign-preserving cap for the σ→0 limit
    expect(result.interpretation).toBe('anomaly')
  })

  it('SWEEP-13 R3 (#σ0): latest that MATCHES a zero-variance baseline is genuinely normal (z=0)', () => {
    const portfolioDailyReturns = []
    const benchmarkDailyReturns = []
    for (let i = 0; i < 20; i += 1) {
      const date = buildDate(i + 1)
      const previousDate = buildDate(i)
      portfolioDailyReturns.push({ date, previousDate, returnPct: 1.5 })
      benchmarkDailyReturns.push({ date, previousDate, returnPct: 1 })
    }
    const result = calculateX1ZScore({
      portfolioDailyReturns,
      benchmarkDailyReturns,
      trailingWindow: 20,
      recentWindow: 7,
    })
    // Flat +0.5% diff every day incl. latest → no deviation from the baseline → z=0, normal.
    expect(result.zScore).toBe(0)
    expect(result.interpretation).toBe('normal')
  })

  it('SWEEP-13 R3 (clamp): a near-zero baseline σ is clamped, never an absurd magnitude', () => {
    // Baseline diffs microscopically apart (σ ≈ 1e-4) then a +5% latest → raw z would be ~5e4.
    const portfolioDailyReturns = []
    const benchmarkDailyReturns = []
    for (let i = 0; i < 19; i += 1) {
      const date = buildDate(i + 1)
      const previousDate = buildDate(i)
      portfolioDailyReturns.push({
        date,
        previousDate,
        returnPct: 1 + (i % 2 === 0 ? 0.0001 : -0.0001),
      })
      benchmarkDailyReturns.push({ date, previousDate, returnPct: 1 })
    }
    portfolioDailyReturns.push({ date: '2026-04-20', previousDate: '2026-04-19', returnPct: 6 })
    benchmarkDailyReturns.push({ date: '2026-04-20', previousDate: '2026-04-19', returnPct: 1 })
    const result = calculateX1ZScore({
      portfolioDailyReturns,
      benchmarkDailyReturns,
      trailingWindow: 20,
      recentWindow: 7,
    })
    expect(Math.abs(result.zScore)).toBeLessThanOrEqual(X1_MAX_ABS_ZSCORE)
    expect(result.zScore).toBe(X1_MAX_ABS_ZSCORE)
    expect(result.interpretation).toBe('anomaly')
  })

  it('SWEEP-13 R3 (#σ0 builder-path): a spike off a flat relative history is an anomaly through the real builder', () => {
    // Portfolio value tracks benchmark EXACTLY for the baseline (0% relative diff, σ=0), then jumps.
    const benchmarkSnapshots = [{ date: '2026-04-01', close: 100 }]
    const portfolioSnapshots = [{ date: '2026-04-01', totalValue: 1000 }]
    for (let i = 0; i < 19; i += 1) {
      const date = `2026-04-${String(i + 2).padStart(2, '0')}`
      benchmarkSnapshots.push({ date, close: 100 }) // flat benchmark
      portfolioSnapshots.push({ date, totalValue: 1000 }) // flat portfolio → 0% relative diff
    }
    // Latest day: portfolio jumps +3% while benchmark stays flat.
    benchmarkSnapshots.push({ date: '2026-04-21', close: 100 })
    portfolioSnapshots.push({ date: '2026-04-21', totalValue: 1030 })
    const portfolioDailyReturns = returnsFromValues(portfolioSnapshots, 'totalValue')
    const benchmarkDailyReturns = returnsFromValues(benchmarkSnapshots, 'close')
    const result = calculateX1ZScore({
      portfolioDailyReturns,
      benchmarkDailyReturns,
      trailingWindow: 20,
      recentWindow: 7,
    })
    expect(result.interpretation).toBe('anomaly')
    expect(result.zScore).toBe(X1_MAX_ABS_ZSCORE)
  })
})
