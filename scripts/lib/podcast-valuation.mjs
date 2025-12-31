// @ts-check
/**
 * podcast-valuation.mjs
 *
 * 股性對位估值引擎 (stock-personality valuation engine). Per stock: pick the right
 * valuation 尺 (P/E clean earnings, P/S cyclical/earnings-distorted, P/B fallback),
 * band the target price, and flag where the CURRENT valuation sits in the stock's own
 * 3-year distribution (紅綠燈 by percentile).
 *
 *   低標 (low)  = revert to own 3Y p25 multiple (cheap end of its range)
 *   高標 (high) = revert to own 3Y p75 multiple (expensive end; NOT max — max is a
 *                 transient hype peak, per Qwen review of 臻鼎)
 *   紅綠燈      = percentile of current multiple in own 3Y: ≤25 cheap / 25-75 fair / ≥75 expensive
 *                 (band & light are exactly consistent: price<低標 ⟺ percentile<25)
 *   第二參考    = the other metrics' percentiles, so divergence is visible (臻鼎 lesson:
 *                 P/E said one thing, P/B another)
 *
 * Pure: no I/O. Design/regression: .tmp/zhending/valuation.md (臻鼎 + 10-stock paired
 * Claude×Qwen analysis, 2026-06).
 *
 * P/S note: FinMind has no PSR dataset, so we self-derive proxy = price ÷ rolling-12m-TTM
 * revenue. Shares cancel in target = price × (target_proxy / current_proxy), so the
 * absolute proxy need not equal real P/S — the band is correct PROVIDED shares are ~constant
 * over the window. KNOWN LIMITATION (Qwen Finding 3): a 現增/配股/減資 within the 3Y window
 * shifts shares_t and biases the band by ~the share-change %; FinMind 股本 was unavailable
 * to guard this. Acceptable for mature large-caps; revisit if a tracked name does a big raise.
 */

/** @param {number[]} sorted @param {number} p */
function percentile(sorted, p) {
  return sorted.length ? sorted[Math.floor((sorted.length - 1) * p)] : null
}

/** @param {unknown[]} arr → finite positive numbers, sorted asc */
function positives(arr) {
  return (arr || [])
    .map((x) => Number(x))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b)
}

/** "YYYY-MM" → absolute month index (for consecutiveness checks). */
function monthIndex(key) {
  const [y, m] = String(key).split('-').map(Number)
  return y * 12 + (m - 1)
}

/**
 * Percentile rank (0-100) of `value` within `history` (= % of history ≤ value).
 * @param {number} value @param {number[]} history
 * @returns {number|null}
 */
export function percentileRank(value, history) {
  const arr = positives(history)
  const v = Number(value)
  if (!arr.length || !Number.isFinite(v)) return null
  const countLE = arr.filter((x) => x <= v).length
  return Math.round((countLE / arr.length) * 100)
}

/**
 * Robust "current" multiple = the latest value, UNLESS it's a clear glitch (deviates
 * wildly from the prior few days), in which case use the prior-window median.
 *
 * v2 (precise glitch-detection, replaces blanket median-of-5): keep the genuine latest
 * — so a real recent move (緯創 earnings re-rating to a cheap P/E) is preserved — and
 * only reject a single bad upstream point (FinMind 2026-06-08 returned 欣興 PBR 0.63 vs
 * a real ~13; 英業達 PER 12.7 vs ~30). "Glitch" = latest is >2× or <½ the median of the
 * prior ≤4 values. Too-short history (<4) → trust the latest.
 * @param {number[]} history (oldest→newest)
 * @returns {number|null}
 */
export function robustLatest(history) {
  // CHRONOLOGICAL filter (do NOT use positives() — it sorts by value).
  const arr = (history || []).map(Number).filter((n) => Number.isFinite(n) && n > 0)
  if (arr.length === 0) return null
  const latest = arr[arr.length - 1]
  if (arr.length < 4) return latest
  const prior = arr.slice(-5, -1) // up to 4 values immediately before the latest
  const sortedPrior = prior.slice().sort((a, b) => a - b)
  const medPrior = sortedPrior[Math.floor((sortedPrior.length - 1) * 0.5)]
  if (medPrior > 0 && (latest > medPrior * 2 || latest < medPrior * 0.5)) return medPrior
  return latest
}

/**
 * 紅綠燈 from a percentile: ≤25 cheap / 25-75 fair / ≥75 expensive.
 * @param {number|null} pct
 * @returns {'cheap'|'fair'|'expensive'|'unknown'}
 */
export function positionFromPercentile(pct) {
  const p = Number(pct)
  if (pct == null || !Number.isFinite(p)) return 'unknown'
  if (p <= 25) return 'cheap'
  if (p >= 75) return 'expensive'
  return 'fair'
}

/**
 * Pick the valuation metric by 股性 (data-driven). P/E only when earnings are clean
 * AND the current P/E is a meaningful reading (within [0.4, 2.5]× own median, so the
 * denominator isn't trough-depressed/hyper-rerated). Else P/S (revenue) or P/B (book).
 *
 * "Clean earnings" (Qwen Finding 1a — scale with history, not absolute): zero negative
 * quarters, OR a single negative quarter only when there are ≥8 quarters of history
 * (so one loss is a small fraction, not 25% of a short record).
 *
 * @param {{ perCurrent:number, perHistory:number[], epsHistory:number[], hasRevenue:boolean }} input
 * @returns {'PE'|'PS'|'PB'}
 */
export function classifyValuationMetric({ perCurrent, perHistory = [], epsHistory = [], hasRevenue = false }) {
  const finiteEps = (epsHistory || []).map(Number).filter((n) => Number.isFinite(n))
  const negEPS = finiteEps.filter((e) => e < 0).length
  const epsClean = negEPS === 0 || (negEPS === 1 && finiteEps.length >= 8)
  const peMed = percentile(positives(perHistory), 0.5)
  const cur = Number(perCurrent)
  const peUsable =
    epsClean &&
    peMed != null &&
    peMed > 0 &&
    Number.isFinite(cur) &&
    cur > 0 &&
    cur / peMed >= 0.4 &&
    cur / peMed <= 2.5
  if (peUsable) return 'PE'
  return hasRevenue ? 'PS' : 'PB'
}

/**
 * Band a target price from a multiple: target = price × (target_mult / current_mult).
 * @param {{ price:number, currentMultiple:number, lowMultiple:number, highMultiple:number }} input
 * @returns {{ low: number|null, high: number|null }}
 */
export function computeBand({ price, currentMultiple, lowMultiple, highMultiple }) {
  const cur = Number(currentMultiple)
  const p = Number(price)
  if (!Number.isFinite(cur) || cur <= 0 || !Number.isFinite(p)) return { low: null, high: null }
  const low = p * (Number(lowMultiple) / cur)
  const high = p * (Number(highMultiple) / cur)
  return {
    low: Number.isFinite(low) ? low : null,
    high: Number.isFinite(high) ? high : null,
  }
}

/**
 * 紅綠燈 from where the current price sits vs the band (kept for direct band callers;
 * equivalent to positionFromPercentile for a [p25,p75] band).
 * @param {{ price:number, low:number|null, high:number|null }} input
 * @returns {'cheap'|'fair'|'expensive'|'unknown'}
 */
export function classifyPosition({ price, low, high }) {
  const p = Number(price)
  if (low == null || high == null || !Number.isFinite(p)) return 'unknown'
  if (p < low) return 'cheap'
  if (p > high) return 'expensive'
  return 'fair'
}

/**
 * Self-derived P/S 河流圖 proxy = price ÷ rolling-12m-TTM-revenue.
 * Only windows of 12 CONSECUTIVE calendar months with ALL revenue values present count
 * (Qwen Finding 5b: a missing month must NOT be summed as 0 — that under-counts TTM and
 * inflates the proxy). Returns current / p25 / median / p75 + percentile of current.
 *
 * @param {{ months:string[], revenueByMonth:Record<string,number>, priceByMonth:Record<string,number>, currentPrice:number }} input
 * @returns {{ current:number|null, p25:number|null, median:number|null, p75:number|null, percentile:number|null }}
 */
export function computePsProxy({ months = [], revenueByMonth = {}, priceByMonth = {}, currentPrice }) {
  const sorted = months.slice().sort()
  const proxies = []
  for (let i = 11; i < sorted.length; i += 1) {
    const win = sorted.slice(i - 11, i + 1)
    if (monthIndex(win[11]) - monthIndex(win[0]) !== 11) continue // not 12 consecutive months
    const vals = win.map((k) => Number(revenueByMonth[k]))
    if (vals.some((v) => !Number.isFinite(v))) continue
    const ttm = vals.reduce((s, v) => s + v, 0)
    const pr = Number(priceByMonth[win[11]])
    if (!Number.isFinite(pr) || !(ttm > 0)) continue
    proxies.push(pr / ttm)
  }
  if (proxies.length === 0) return { current: null, p25: null, median: null, p75: null, percentile: null }
  // current: latest 12 consecutive months + current price
  let current = null
  const last12 = sorted.slice(-12)
  if (last12.length === 12 && monthIndex(last12[11]) - monthIndex(last12[0]) === 11) {
    const vals = last12.map((k) => Number(revenueByMonth[k]))
    const cp = Number(currentPrice)
    if (vals.every((v) => Number.isFinite(v)) && Number.isFinite(cp)) {
      const ttm = vals.reduce((s, v) => s + v, 0)
      if (ttm > 0) current = cp / ttm
    }
  }
  const s = proxies.slice().sort((a, b) => a - b)
  return {
    current,
    p25: percentile(s, 0.25),
    median: percentile(s, 0.5),
    p75: percentile(s, 0.75),
    percentile: current == null ? null : percentileRank(current, proxies),
  }
}

const METRIC_LABEL = { PE: 'P/E', PS: 'P/S(自推河流圖)', PB: 'P/B' }

/** @returns {{ current:number|null, p25:number|null, median:number|null, p75:number|null, percentile:number|null }} */
function multipleStats(current, history) {
  const arr = positives(history) // sorted asc — for p25/median/p75 only
  // Robust current: median of the last ≤5 of the CHRONOLOGICAL history (pass raw history,
  // NOT the sorted `arr` — else "last 5" = 5 biggest). One bad upstream point can't invert
  // the call. Fall back to the passed `current` only if history is empty.
  const robust = robustLatest(history)
  const cur = robust != null ? robust : Number(current)
  return {
    current: Number.isFinite(cur) && cur > 0 ? cur : null,
    p25: percentile(arr, 0.25),
    median: percentile(arr, 0.5),
    p75: percentile(arr, 0.75),
    percentile: percentileRank(cur, arr),
  }
}

/**
 * Orchestrate: auto-pick 尺 by 股性 → band [p25,p75] → 紅綠燈 by percentile → 第二參考.
 *
 * @param {{
 *   code?: string, price: number,
 *   perCurrent?: number, perHistory?: number[],
 *   pbrCurrent?: number, pbrHistory?: number[],
 *   epsHistory?: number[],
 *   months?: string[], revenueByMonth?: Record<string,number>, priceByMonth?: Record<string,number>,
 * }} input
 */
export function valuateStock(input) {
  const {
    code,
    price,
    perCurrent,
    perHistory = [],
    pbrCurrent,
    pbrHistory = [],
    epsHistory = [],
    months,
    revenueByMonth = {},
    priceByMonth = {},
  } = input
  const hasRevenue = Array.isArray(months) && months.length >= 12

  // Stats for every metric we can compute (used for primary band + 第二參考 cross-check).
  const psInput = { months: months || [], revenueByMonth, priceByMonth, currentPrice: Number(price) }
  const stats = {
    PE: multipleStats(perCurrent, perHistory),
    PB: multipleStats(pbrCurrent, pbrHistory),
    PS: hasRevenue ? computePsProxy(psInput) : { current: null, p25: null, median: null, p75: null, percentile: null },
  }

  const metric = classifyValuationMetric({ perCurrent: Number(perCurrent), perHistory, epsHistory, hasRevenue })
  const s = stats[metric]
  const band = computeBand({ price: Number(price), currentMultiple: s.current, lowMultiple: s.p25, highMultiple: s.p75 })
  const percentile = s.percentile
  const position = positionFromPercentile(percentile)

  const references = /** @type {Array<{metric:string,percentile:number,position:string}>} */ ([])
  for (const m of ['PE', 'PS', 'PB']) {
    if (m === metric) continue
    const st = stats[m]
    if (st && st.percentile != null) {
      references.push({ metric: m, percentile: st.percentile, position: positionFromPercentile(st.percentile) })
    }
  }

  const posLabel = { cheap: '🟢 便宜', fair: '🟡 合理', expensive: '🔴 偏貴', unknown: '⚪ 資料不足' }[position]
  const rationale =
    band.low == null
      ? `${METRIC_LABEL[metric]} 尺,但估值資料不足無法定價`
      : `${METRIC_LABEL[metric]} 尺:低標 ${Math.round(band.low)} / 高標 ${Math.round(band.high)} · 現估值居自身 3Y 第 ${percentile} 百分位 · ${posLabel}`

  return {
    code,
    metric,
    low: band.low,
    high: band.high,
    percentile,
    position,
    references,
    rationale,
    currentMultiple: s.current,
    p25Multiple: s.p25,
    medianMultiple: s.median,
    p75Multiple: s.p75,
  }
}
