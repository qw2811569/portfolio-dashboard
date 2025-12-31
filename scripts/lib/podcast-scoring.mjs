// @ts-check
/**
 * podcast-scoring.mjs
 *
 * Real 4-dimension scoring for podcast cron. Replaces the has-field heuristic
 * from R1-R2 (every stock scored 69).
 *
 * Per Codex 5.5 R3 push-backs (2026-05-30):
 *   - PER:    winsorized quantile rank vs self-3Y (matches valuation table)
 *   - Rev YoY: clamp + missing-month penalty + continuity weighting
 *   - Flow:   5D foreign net accumulation z-score vs 60D
 *   - Risk:   1M/3M return quantile + PBR ceiling
 *
 * All scoring functions are pure (no I/O) and accept time-series input.
 * Higher score (0-100) = better for that dimension.
 *
 * Per memory feedback_codex_forgets_tscheck_directive: @ts-check at top.
 * Per memory feedback_number_null_zero_trap: Number.isFinite guards on every input.
 */
import {
  FINANCIAL_SERIES_BASES,
  computeBasisMatchedReturn,
  createFinancialPricePoint,
} from './total-return-calc.mjs'

/* ───────── statistical helpers ───────── */

/**
 * Winsorize: clip extremes at given percentiles to reduce outlier impact.
 * @param {number[]} values
 * @param {number} pLow (0-1, e.g. 0.05)
 * @param {number} pHigh
 */
export function winsorize(values, pLow = 0.05, pHigh = 0.95) {
  const finite = values.filter((v) => Number.isFinite(v))
  if (finite.length < 3) return finite.slice()
  const sorted = [...finite].sort((a, b) => a - b)
  // Ensure at least one element on each tail gets clipped when extreme outliers exist.
  const loIdx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * pLow)))
  const hiIdx = Math.max(0, Math.min(sorted.length - 2, Math.floor(sorted.length * pHigh)))
  const lo = sorted[loIdx]
  const hi = sorted[hiIdx]
  return finite.map((v) => Math.max(lo, Math.min(hi, v)))
}

/**
 * Quantile rank: where does `target` sit in `series` (0=lowest, 1=highest)?
 * Returns null if series has < 3 finite values.
 * @param {number} target
 * @param {number[]} series
 */
export function quantileRank(target, series) {
  if (!Number.isFinite(target)) return null
  const finite = series.filter((v) => Number.isFinite(v))
  if (finite.length < 3) return null
  const w = winsorize(finite)
  const sorted = [...w].sort((a, b) => a - b)
  let below = 0
  for (const v of sorted) {
    if (v < target) below += 1
    else break
  }
  return below / sorted.length
}

/**
 * Z-score of latest value vs trailing-N series.
 * Returns null if series std=0 or < 3 finite values.
 * @param {number} target
 * @param {number[]} series
 */
export function zScore(target, series) {
  if (!Number.isFinite(target)) return null
  const finite = series.filter((v) => Number.isFinite(v))
  if (finite.length < 3) return null
  const mean = finite.reduce((s, v) => s + v, 0) / finite.length
  const variance = finite.reduce((s, v) => s + (v - mean) ** 2, 0) / finite.length
  const std = Math.sqrt(variance)
  if (std === 0) return null
  return (target - mean) / std
}

function clamp01to100(x) {
  if (!Number.isFinite(x)) return 50
  return Math.max(0, Math.min(100, x))
}

/* ───────── dimension scorers ───────── */

/**
 * Value score (估值):lower PER vs self-3Y history → higher score.
 * Lower quantile = relatively cheap = good.
 *
 * @param {{ latest:number|null, history3y?:number[], history60d?:number[] }} input
 * @returns {{ score:number, rationale:string, quantile:number|null }}
 */
export function scoreValue(input) {
  if (input.latest == null) {
    return { score: 50, rationale: 'PER missing — neutral baseline', quantile: null }
  }
  const latest = Number(input.latest)
  if (!Number.isFinite(latest)) {
    return { score: 50, rationale: 'PER non-numeric — neutral baseline', quantile: null }
  }
  if (latest < 0) {
    // Negative PER = loss-making; treat as risk, not opportunity.
    return { score: 30, rationale: `PER ${latest} <0 (loss-making)`, quantile: null }
  }
  // Empty arrays are truthy — length-check so history3y:[] does NOT block a valid
  // history60d fallback (Codex P2#3).
  const hist3y = Array.isArray(input.history3y) && input.history3y.length ? input.history3y : []
  const hist60d = Array.isArray(input.history60d) && input.history60d.length ? input.history60d : []
  const history = hist3y.length ? hist3y : hist60d
  const q = quantileRank(latest, history)
  if (q == null) {
    // Insufficient history (< 3 days); use absolute heuristic.
    if (latest < 15) return { score: 75, rationale: `PER ${latest} <15 (absolute cheap, no history)`, quantile: null }
    if (latest < 25) return { score: 60, rationale: `PER ${latest} 15-25 (no history)`, quantile: null }
    if (latest < 50) return { score: 50, rationale: `PER ${latest} 25-50 (no history)`, quantile: null }
    return { score: 35, rationale: `PER ${latest} >50 (no history, expensive)`, quantile: null }
  }
  // Regime-shift guard (Qwen A/D): if the 3Y window says "very cheap" but recent
  // 60D says "not cheap", the 3Y quantile is pricing a stale regime (e.g. post-boom
  // semis). Fall back to the less-cheap 60D quantile so a transitioned stock can't
  // look 5th-percentile-cheap on outdated history and trigger over-allocation.
  const q60d = hist60d.length ? quantileRank(latest, hist60d) : null
  let effectiveQ = q
  let basis = hist3y.length ? 'self 3Y' : 'self 60D'
  if (hist3y.length && q != null && q60d != null && q < 0.1 && q60d > 0.4) {
    effectiveQ = q60d
    basis = `self 60D (regime-shift guard: 3Y ${(q * 100).toFixed(0)}% ≪ 60D ${(q60d * 100).toFixed(0)}%)`
  }
  // Lower quantile = cheaper relative to self. Map [0,1] → [85, 30] descending.
  const score = clamp01to100(85 - effectiveQ * 55)
  return {
    score,
    rationale: `PER ${latest.toFixed(1)} at ${(effectiveQ * 100).toFixed(0)}th-percentile of ${basis}`,
    quantile: effectiveQ,
  }
}

/**
 * Growth score (成長):Rev YoY with clamp + missing-month penalty + continuity boost.
 * Per Codex push-back: don't let single +600% month spike give full marks.
 *
 * @param {{ latestYoY:number|null, history12mYoY:(number|null)[] }} input
 * @returns {{ score:number, rationale:string, clampedLatest:number|null }}
 */
export function scoreGrowth(input) {
  if (input.latestYoY == null) {
    return { score: 40, rationale: 'Rev YoY missing', clampedLatest: null }
  }
  const latest = Number(input.latestYoY)
  if (!Number.isFinite(latest)) {
    return { score: 40, rationale: 'Rev YoY non-numeric', clampedLatest: null }
  }
  // Clamp to prevent single-month +600% spike from dominating.
  const clamped = Math.max(-50, Math.min(200, latest))
  // Base score: linear map [-50, 200] → [10, 90].
  const base = ((clamped + 50) / 250) * 80 + 10

  // Continuity: count consecutive positive months from the latest WITHOUT filtering
  // nulls first — a null (unreported / missing month) breaks the streak rather than
  // being skipped, so [pos, null, pos] is NOT a 2-month run (Codex P1#2).
  const histRaw = input.history12mYoY || []
  let consecutivePositive = 0
  for (const yoy of histRaw) {
    const n = Number(yoy)
    if (yoy != null && Number.isFinite(n) && n >= 0) consecutivePositive += 1
    else break
  }
  // Boost up to +12 if 6+ consecutive positive months.
  const continuityBoost = Math.min(12, consecutivePositive * 2)

  // Penalty: if < 6 months of REAL (non-null) YoY samples (新 IPO / missing months),
  // subtract 8. A 24m lookback ≠ 12 real samples when months are missing (Codex P1#2).
  const realSamples = histRaw.filter((v) => v != null).length
  const monthPenalty = realSamples < 6 ? -8 : 0

  const score = clamp01to100(base + continuityBoost + monthPenalty)
  return {
    score,
    rationale: `Rev YoY ${latest.toFixed(1)}%${
      clamped !== latest ? ` (clamped ${clamped.toFixed(0)})` : ''
    }, ${consecutivePositive} consec+ months`,
    clampedLatest: clamped,
  }
}

/** Format a number with an explicit + / − sign (used in 籌碼 rationale). */
function signedNum(n, dp = 1) {
  return `${n >= 0 ? '+' : ''}${n.toFixed(dp)}`
}

/**
 * Sub-score for one institutional net-flow series (外資 or 投信).
 * Same z-score-vs-60D method for both legals. Returns null when no data so the
 * composite can renormalise over whichever signals are actually present.
 *
 * @param {number[]|undefined} recent5d net (張) for last 5 trading days
 * @param {number[]|undefined} history60d net (張) for trailing 60 trading days
 * @returns {{ score:number, accumulated:number, threeDayPositive:number, z:number|null }|null}
 */
function flowNetSubScore(recent5d, history60d) {
  const recent = (recent5d || []).filter((v) => Number.isFinite(v))
  if (recent.length === 0) return null
  const history = (history60d || []).filter((v) => Number.isFinite(v))

  const accumulated = recent.reduce((s, v) => s + v, 0)
  const threeDayPositive = recent.slice(-3).filter((v) => v > 0).length

  // Base: where does accumulated 5d sit in the 60d distribution?
  const z = zScore(accumulated, history)
  let base = 50
  if (z != null) base = clamp01to100(50 + z * 14) // z [-2,+2] → [22,78]
  else if (accumulated > 0) base = 65
  else if (accumulated < 0) base = 40

  // Concentration bonus: ≥2 of last 3 days net-positive (持續性 > 單日爆量).
  const concentrationBonus = threeDayPositive >= 2 ? 8 : 0
  return { score: clamp01to100(base + concentrationBonus), accumulated, threeDayPositive, z }
}

/**
 * 大戶 sub-score from TDCC level-15 (1,000,001+ 股) holding-share week-over-week
 * change. Rising share = 大戶 accumulating (偏多); falling = distributing (偏空).
 * Each +1 pct point ≈ +18 around a neutral 50. Null when no TDCC delta.
 *
 * @param {number|null|undefined} deltaPct week-over-week pct-point change
 * @returns {{ score:number, deltaPct:number }|null}
 */
function largeHolderSubScore(deltaPct) {
  // Honest degradation: only a real finite NUMBER is a present 大戶 signal. null /
  // undefined / '' / bool all mean "missing" → EXCLUDED from the composite, never
  // voted as a neutral 50. A typeof guard is required because `Number(null) === 0`
  // and `Number('') === 0` are both finite and would fabricate a phantom 大戶 signal
  // (memory: number_null_zero_trap). TDCC is frequently absent (Sponsor-gated).
  if (typeof deltaPct !== 'number' || !Number.isFinite(deltaPct)) return null
  return { score: clamp01to100(50 + deltaPct * 18), deltaPct }
}

/** Human-readable 籌碼 rationale showing whichever of 外資/投信/大戶 are present. */
function buildFlowRationale(foreign, trust, large) {
  const parts = []
  if (foreign) {
    parts.push(`外資 ${signedNum(foreign.accumulated / 1000)}k張${foreign.z != null ? `(z=${foreign.z.toFixed(2)})` : ''}`)
  }
  if (trust) parts.push(`投信 ${signedNum(trust.accumulated / 1000)}k張`)
  if (large) parts.push(`大戶 ${signedNum(large.deltaPct, 2)}pp`)
  return parts.length ? parts.join(' · ') : 'no chip data'
}

/**
 * Flow score (籌碼):composite of three independent chip signals, weighted by
 * signal quality and renormalised over whichever are present (honest degradation
 * — a missing 投信/大戶 falls back to the available legs, never penalises):
 *   - 外資 (foreign,   weight 0.5):daily net,最強/最具流動性的訊號
 *   - 投信 (trust,     weight 0.3):daily net,追勢的「聰明錢」
 *   - 大戶 (TDCC large, weight 0.2):週度大額持股 WoW 變動
 *
 * @param {{ recent5d:number[], history60d:number[],
 *           trustRecent5d?:number[], trustHistory60d?:number[],
 *           largeHolderDeltaPct?:number|null }} input
 *   *Recent5d/*History60d = net (張) last 5 / trailing 60 trading days.
 *   largeHolderDeltaPct   = 大戶 holding share week-over-week change (pct points).
 * @returns {{ score:number, rationale:string, accumulated5d:number,
 *             threeDayPositive:number, components:{foreign:number|null,trust:number|null,large:number|null} }}
 */
export function scoreFlow(input) {
  const foreign = flowNetSubScore(input.recent5d, input.history60d)
  const trust = flowNetSubScore(input.trustRecent5d, input.trustHistory60d)
  const large = largeHolderSubScore(input.largeHolderDeltaPct)

  // Weighted composite over the signals that exist (renormalise on presence).
  const parts = [
    { s: foreign?.score, w: 0.5 },
    { s: trust?.score, w: 0.3 },
    { s: large?.score, w: 0.2 },
  ].filter((p) => p.s != null)

  if (parts.length === 0) {
    return {
      score: 40,
      rationale: 'no chip data',
      accumulated5d: 0,
      threeDayPositive: 0,
      components: { foreign: null, trust: null, large: null },
    }
  }

  const totalW = parts.reduce((acc, p) => acc + p.w, 0)
  const score = clamp01to100(parts.reduce((acc, p) => acc + p.s * p.w, 0) / totalW)

  return {
    score,
    rationale: buildFlowRationale(foreign, trust, large),
    accumulated5d: foreign?.accumulated ?? 0,
    threeDayPositive: foreign?.threeDayPositive ?? 0,
    components: {
      foreign: foreign?.score ?? null,
      trust: trust?.score ?? null,
      large: large?.score ?? null,
    },
  }
}

/**
 * Risk score (風控):high recent run-up + high PBR = lower risk score (= more risky).
 * Higher score = safer.
 *
 * @param {{ price:number|null, history20d:number[], history60d:number[], pbr:number|null, basis?:string|null }} input
 * @returns {{ score:number, rationale:string, pct1m:number|null, pct3m:number|null }}
 */
export function scoreRisk(input) {
  const price = Number(input.price)
  const h20 = (input.history20d || []).filter((v) => Number.isFinite(v))
  const h60 = (input.history60d || []).filter((v) => Number.isFinite(v))

  let pct1m = null
  let pct3m = null
  const basisOk = input.basis === FINANCIAL_SERIES_BASES.ADJUSTED
  const adjustedReturn = (reference) =>
    computeBasisMatchedReturn({
      startPoint: createFinancialPricePoint({
        value: reference,
        basis: FINANCIAL_SERIES_BASES.ADJUSTED,
      }),
      endPoint: createFinancialPricePoint({
        value: price,
        basis: FINANCIAL_SERIES_BASES.ADJUSTED,
      }),
      resultBasis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
    })
  if (basisOk && Number.isFinite(price) && h20.length > 0) {
    const computed = adjustedReturn(h20[0])
    pct1m = computed.status === 'ok' ? computed.return_pct : null
  }
  if (basisOk && Number.isFinite(price) && h60.length > 0) {
    const computed = adjustedReturn(h60[0])
    pct3m = computed.status === 'ok' ? computed.return_pct : null
  }

  // 1M return penalty: > 30% = -25 (overheated), > 50% = -40.
  let runUpPenalty = 0
  if (pct1m != null) {
    if (pct1m >= 50) runUpPenalty = -40
    else if (pct1m >= 30) runUpPenalty = -25
    else if (pct1m >= 15) runUpPenalty = -10
    else if (pct1m < -15) runUpPenalty = -5 // also dangerous: falling
  }

  // PBR penalty: > 8 = -20, > 5 = -10.
  const pbr = Number(input.pbr)
  let pbrPenalty = 0
  if (Number.isFinite(pbr)) {
    if (pbr > 8) pbrPenalty = -20
    else if (pbr > 5) pbrPenalty = -10
  }

  // Base 70, subtract penalties.
  const score = clamp01to100(70 + runUpPenalty + pbrPenalty)
  return {
    score,
    rationale: `1M ${pct1m != null ? pct1m.toFixed(1) + '%' : 'n/a'}, 3M ${pct3m != null ? pct3m.toFixed(1) + '%' : 'n/a'}, PBR ${Number.isFinite(pbr) ? pbr.toFixed(2) : 'n/a'} · basis ${basisOk ? 'adjusted→total-return' : 'unavailable'}`,
    pct1m,
    pct3m,
    // Expose the raw penalty + inputs so a chip-aware caller can post-hoc refund the
    // run-up penalty for 吸籌 (momentum re-rating, per L2 D1 — Qwen Q3) and gate the
    // 追高 extreme guard (1M>50% && PBR>8, per L2 D3) WITHOUT re-running scoreRisk.
    // scoreRisk's own logic is untouched: the refund happens downstream, behind a flag.
    runUpPenalty,
    pbrPenalty,
    pbr: Number.isFinite(pbr) ? pbr : null,
    basis: basisOk ? FINANCIAL_SERIES_BASES.TOTAL_RETURN : null,
  }
}

/**
 * Select the only price series allowed to drive run-up penalties.
 */
export function buildAdjustedRiskInput(snapshot = {}) {
  return {
    price: snapshot?.fields?.adjusted_price ?? null,
    history20d: snapshot?.series?.adjustedPriceHistory20d || [],
    history60d: snapshot?.series?.adjustedPriceHistory60d || [],
    pbr: snapshot?.fields?.pbr ?? null,
    basis: snapshot?.series?.adjustedPriceBasis ?? null,
  }
}

/**
 * Build full 4-dim score bundle from a stock snapshot.
 *
 * @param {object} input
 * @param {{ latest:number|null, history3y?:number[], history60d?:number[] }} input.value
 * @param {{ latestYoY:number|null, history12mYoY:(number|null)[] }} input.growth
 * @param {{ recent5d:number[], history60d:number[], trustRecent5d?:number[], trustHistory60d?:number[], largeHolderDeltaPct?:number|null }} input.flow
 * @param {{ price:number|null, history20d:number[], history60d:number[], pbr:number|null, basis?:string|null }} input.risk
 * @returns {{ dimensions:{value:number,growth:number,flow:number,risk:number}, rationales:{value:string,growth:string,flow:string,risk:string} }}
 */
export function scoreStock(input) {
  const v = scoreValue(input.value || { latest: null, history60d: [] })
  const g = scoreGrowth(input.growth || { latestYoY: null, history12mYoY: [] })
  const f = scoreFlow(input.flow || { recent5d: [], history60d: [] })
  const r = scoreRisk(input.risk || { price: null, history20d: [], history60d: [], pbr: null })
  return {
    dimensions: { value: v.score, growth: g.score, flow: f.score, risk: r.score },
    rationales: {
      value: v.rationale,
      growth: g.rationale,
      flow: f.rationale,
      risk: r.rationale,
    },
    // Risk meta for chip-aware momentum re-rating downstream (L2 D1/D3): the run-up
    // penalty to refund when 吸籌, and pct1m/pbr to gate the 追高 extreme cap.
    riskMeta: {
      runUpPenalty: r.runUpPenalty ?? 0,
      pbrPenalty: r.pbrPenalty ?? 0,
      pct1m: r.pct1m ?? null,
      pbr: r.pbr ?? null,
      basis: r.basis ?? null,
    },
  }
}
