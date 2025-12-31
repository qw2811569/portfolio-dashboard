import { toNullableNumber } from './numericUtils.js'

export const X1_RECENT_WINDOW_DAYS = 7
export const X1_TRAILING_STD_DAYS = 20
// SWEEP-13 R3 (Codex R2): clamp |z|. A near-zero baseline σ would otherwise emit an absurd magnitude
// (e.g. σ=1e-10 → z≈1e10 → the X1 formatter, in a src/lib module retired by #1098, rendered
// "10000000000.0σ"), and an exactly zero-variance baseline is the σ→0 limit. Beyond this cap the
// exact value is noise — the anomaly tier (abs>=2) is already saturated. Also used as the
// sign-preserving sentinel for the σ==0 + deviation case.
export const X1_MAX_ABS_ZSCORE = 10

function roundTo(value, digits = 4) {
  const numeric = toNullableNumber(value)
  if (numeric == null) return null
  const base = 10 ** digits
  return Math.round(numeric * base) / base
}

function standardDeviation(values = []) {
  const safeValues = (Array.isArray(values) ? values : [])
    .map((value) => toNullableNumber(value))
    .filter((value) => value != null)

  if (safeValues.length < 2) return null

  const mean = safeValues.reduce((sum, value) => sum + value, 0) / safeValues.length
  const variance =
    safeValues.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (safeValues.length - 1)

  return variance > 0 ? Math.sqrt(variance) : 0
}

// SWEEP-13 (#31): mean of finite values, same filtering as standardDeviation. Used to CENTER the
// z-score (x−μ)/σ so a stably out/under-performing portfolio (non-zero mean diff) isn't mislabeled
// an anomaly just because its level is far from zero.
function mean(values = []) {
  const safeValues = (Array.isArray(values) ? values : [])
    .map((value) => toNullableNumber(value))
    .filter((value) => value != null)
  if (safeValues.length === 0) return null
  return safeValues.reduce((sum, value) => sum + value, 0) / safeValues.length
}

export function deriveX1Interpretation(zScore) {
  const numeric = toNullableNumber(zScore)
  if (numeric == null) return 'normal'

  const abs = Math.abs(numeric)
  if (abs >= 2) return 'anomaly'
  if (numeric >= 1) return 'outperform'
  if (numeric <= -1) return 'underperform'
  return 'normal'
}

export function alignReturnSeries(portfolioDailyReturns = [], benchmarkDailyReturns = []) {
  // SWEEP-13 (#30): key on the return PERIOD (`${date}|${previousDate}`), not the end date alone.
  // Joining on date only compared a multi-day portfolio return (across a storage gap) against a 1-day
  // benchmark return when one series was missing a snapshot the other had — mismatched periods. Require
  // both endpoints to match; mismatched-period rows drop out (honest/conservative — the downstream
  // insufficient_history guard is the correct UX when too few true same-period pairs remain).
  //
  // Cost (documented per R2 Qwen): each asymmetric gap day is "2-for-1" — the gap day itself has no
  // row on the short side, AND the following day's period spans the gap on that side only, so it
  // mismatches and drops too. FinMind/cron gaps are an EXPECTED operational occurrence (snapshot-worker
  // soft-fails a day), ~1–2/month, so at LOOKBACK_DAYS=90 (~60 trading days feeding a 20-row window)
  // this trims a handful of rows — safe for a mature portfolio; a barely-seeded portfolio with a recent
  // gap may fall to insufficient_history, which is the honest answer. A future enhancement could rebuild
  // returns over the intersection date grid (compound both sides to common endpoints) to retain more
  // rows without re-introducing the mismatched-period join; deliberately out of scope for this fix.
  const benchmarkByPeriod = new Map()
  for (const row of Array.isArray(benchmarkDailyReturns) ? benchmarkDailyReturns : []) {
    const date = String(row?.date || '').trim()
    const previousDate = String(row?.previousDate || '').trim()
    const returnPct = toNullableNumber(row?.returnPct)
    if (!date || !previousDate || returnPct == null) continue
    benchmarkByPeriod.set(`${date}|${previousDate}`, returnPct)
  }

  return (Array.isArray(portfolioDailyReturns) ? portfolioDailyReturns : [])
    .map((row) => {
      const date = String(row?.date || '').trim()
      const previousDate = String(row?.previousDate || '').trim()
      const portfolioReturnPct = toNullableNumber(row?.returnPct)
      const benchmarkReturnPct = benchmarkByPeriod.get(`${date}|${previousDate}`)
      if (!date || !previousDate || portfolioReturnPct == null || benchmarkReturnPct == null)
        return null

      return {
        date,
        previousDate,
        portfolioReturnPct,
        benchmarkReturnPct,
        diffPct: roundTo(portfolioReturnPct - benchmarkReturnPct, 4),
      }
    })
    .filter(Boolean)
    .sort((left, right) => left.date.localeCompare(right.date))
}

export function calculateX1ZScore({
  portfolioDailyReturns = [],
  benchmarkDailyReturns = [],
  trailingWindow = X1_TRAILING_STD_DAYS,
  recentWindow = X1_RECENT_WINDOW_DAYS,
} = {}) {
  const alignedSeries = alignReturnSeries(portfolioDailyReturns, benchmarkDailyReturns)
  const safeTrailingWindow = Math.max(2, Number(trailingWindow) || X1_TRAILING_STD_DAYS)
  const safeRecentWindow = Math.max(1, Number(recentWindow) || X1_RECENT_WINDOW_DAYS)

  if (alignedSeries.length < safeTrailingWindow) {
    return {
      zScore: null,
      interpretation: 'normal',
      sampleSize: alignedSeries.length,
      recentSeries: alignedSeries.slice(-safeRecentWindow),
      reason: 'insufficient_history',
    }
  }

  const trailingSeries = alignedSeries.slice(-safeTrailingWindow)
  const latest = trailingSeries[trailingSeries.length - 1] || null
  // SWEEP-13 (#31 + R2 Codex #1): leave-one-out centered z-score. The metric answers "is the LATEST
  // relative move anomalous vs its recent history?", so μ and σ must describe the PRIOR distribution
  // (the baseline), NOT one that includes the point being judged. Two defects fixed together:
  //   #31  z was un-centered (x/σ): a stably out/under-performing portfolio (e.g. always +2% vs
  //        benchmark, low variance) got a huge z from its LEVEL and was falsely flagged an anomaly.
  //   #1   including `latest` in μ/σ pulls μ toward it and inflates σ, which can drag a genuine
  //        outlier back under the abs>=2 anomaly boundary (Codex repro: true leave-one-out z=-2.29
  //        → 'anomaly', self-included z=-1.98 → 'underperform').
  // Baseline = the trailing window MINUS latest; the insufficient_history gate above still requires a
  // full safeTrailingWindow of aligned rows, so the baseline holds safeTrailingWindow-1 observations.
  const baselineSeries = trailingSeries.slice(0, -1)
  const baselineDiffs = baselineSeries.map((row) => row.diffPct)
  const volatilityPct = standardDeviation(baselineDiffs)
  const baselineMean = mean(baselineDiffs) ?? 0

  if (!latest || volatilityPct == null) {
    return {
      zScore: null,
      interpretation: 'normal',
      sampleSize: trailingSeries.length,
      recentSeries: alignedSeries.slice(-safeRecentWindow),
      reason: 'insufficient_history',
    }
  }

  // Center on the baseline mean, then handle the σ→0 limit and clamp (SWEEP-13 R3, Codex R2):
  //   σ > 0            → standard z = (x−μ)/σ.
  //   σ == 0, x == μ   → latest matches a perfectly flat baseline → no deviation → z = 0 (normal).
  //   σ == 0, x != μ   → latest deviates from a CONSTANT history → a definitive outlier (z→±∞). A
  //                      bare `σ>0 ? … : 0` guard falsely returned 0/'normal' here — map to the
  //                      sign-preserving cap so it classifies as an anomaly instead.
  const centeredDiff = roundTo(latest.diffPct - baselineMean, 4)
  let rawZScore
  if (volatilityPct > 0) {
    rawZScore = centeredDiff / volatilityPct
  } else {
    rawZScore = centeredDiff === 0 ? 0 : centeredDiff > 0 ? X1_MAX_ABS_ZSCORE : -X1_MAX_ABS_ZSCORE
  }
  const zScore = roundTo(Math.max(-X1_MAX_ABS_ZSCORE, Math.min(X1_MAX_ABS_ZSCORE, rawZScore)), 4)

  return {
    zScore,
    interpretation: deriveX1Interpretation(zScore),
    latestDate: latest.date,
    latestPortfolioReturnPct: latest.portfolioReturnPct,
    latestBenchmarkReturnPct: latest.benchmarkReturnPct,
    latestDiffPct: latest.diffPct,
    volatilityPct: roundTo(volatilityPct, 4),
    sampleSize: trailingSeries.length,
    recentSeries: alignedSeries.slice(-safeRecentWindow),
    reason: null,
  }
}
