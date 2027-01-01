// @ts-check

/**
 * §3 chip-focus divergence scoring (PR-W1).
 *
 * Picks the holdings whose PRICE and CHIPS tell different stories — the「價漲
 * 籌碼鬆 / 價跌有人接」cards the §3 DivergeChart is built to show. Pure + data
 * free so it unit-tests without the VM; the endpoint/cron feeds it raw series.
 *
 * Scoring (per Round 23 consensus — NOT a single correlation, which is fragile
 * on a 10-point window):
 *   score = 0.40 · endpointSignMismatch   // did price & chips net-move opposite ways
 *         + 0.35 · (1 - spearman) / 2      // rank-correlation, inverse = divergent
 *         + 0.25 · normalizedTerminalGap   // how far apart they END
 *
 * Spearman (rank) beats Pearson here: robust to the outliers a short raw price
 * walk throws off, and it answers "do they move together in ORDER" which is the
 * divergence question. Everything the narrative quotes is a MEASURED number
 * (Δprice%, Δchips), never inferred from the chart's visual shape.
 */

/** Coerce to a finite number or null (rejects null/NaN/Infinity/strings). */
function toFiniteOrNull(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** Clean a raw series to finite numbers, preserving order. */
function cleanSeries(values) {
  if (!Array.isArray(values)) return []
  const out = []
  for (const v of values) {
    const n = toFiniteOrNull(v)
    if (n != null) out.push(n)
  }
  return out
}

/**
 * Average ranks (1-based, ties share the mean rank) of a numeric array — the
 * input to Spearman's rank correlation.
 * @param {number[]} xs
 * @returns {number[]}
 */
function averageRanks(xs) {
  const indexed = xs.map((v, i) => ({ v, i }))
  indexed.sort((a, b) => a.v - b.v)
  const ranks = new Array(xs.length)
  let k = 0
  while (k < indexed.length) {
    let j = k
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[k].v) j += 1
    // ranks k..j are tied → mean rank (1-based)
    const meanRank = (k + j) / 2 + 1
    for (let t = k; t <= j; t += 1) ranks[indexed[t].i] = meanRank
    k = j + 1
  }
  return ranks
}

/**
 * Pearson correlation of two equal-length numeric arrays, or null when either
 * has zero variance (a flat series has no defined correlation).
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number | null}
 */
function pearson(a, b) {
  const n = Math.min(a.length, b.length)
  if (n < 2) return null
  let sa = 0
  let sb = 0
  for (let i = 0; i < n; i += 1) {
    sa += a[i]
    sb += b[i]
  }
  const ma = sa / n
  const mb = sb / n
  let num = 0
  let da = 0
  let db = 0
  for (let i = 0; i < n; i += 1) {
    const xa = a[i] - ma
    const xb = b[i] - mb
    num += xa * xb
    da += xa * xa
    db += xb * xb
  }
  if (da === 0 || db === 0) return null
  return num / Math.sqrt(da * db)
}

/**
 * Spearman rank correlation in [-1, 1], or null when undefined (flat series /
 * <2 points). −1 = perfect inverse order (max divergence), +1 = same order.
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number | null}
 */
export function spearman(a, b) {
  const n = Math.min(a.length, b.length)
  if (n < 2) return null
  return pearson(averageRanks(a.slice(0, n)), averageRanks(b.slice(0, n)))
}

/**
 * Min-max normalize a raw series onto [0, 100] resampled to `points` evenly
 * spaced samples (linear interpolation) — the comparable walk the DivergeChart
 * needs so price and chips share a visual scale. A flat series maps to a
 * constant mid-line (50). Returns null when the series is too short.
 *
 * @param {number[]} raw
 * @param {number} [points]
 * @returns {number[] | null}
 */
export function normalizeWalk(raw, points = 10) {
  const xs = cleanSeries(raw)
  if (xs.length < 2) return null
  // Resample to `points` via linear interpolation over the index axis.
  const resampled = []
  const last = xs.length - 1
  for (let p = 0; p < points; p += 1) {
    const t = (p / (points - 1)) * last
    const lo = Math.floor(t)
    const hi = Math.min(lo + 1, last)
    const frac = t - lo
    resampled.push(xs[lo] + (xs[hi] - xs[lo]) * frac)
  }
  const min = Math.min(...resampled)
  const max = Math.max(...resampled)
  if (max === min) return resampled.map(() => 50)
  return resampled.map((v) => ((v - min) / (max - min)) * 100)
}

/** Net direction sign of a series end-vs-start: 1 / -1 / 0. */
function netSign(xs) {
  if (xs.length < 2) return 0
  const d = xs[xs.length - 1] - xs[0]
  return d > 0 ? 1 : d < 0 ? -1 : 0
}

/** Canonical minimum aligned trading-day points required to score focus divergence. */
export const FOCUS_DIVERGENCE_MIN_POINTS = 6

/**
 * Divergence score in [0, 1] for one holding's aligned price + chips series.
 * Higher = price and chips disagree more. Returns null when either series is
 * too short / flat to judge (the caller drops it from focus candidates rather
 * than inventing a story).
 *
 * @param {{ price: number[], chips: number[], minPoints?: number }} input
 * @returns {{ score: number, spearman: number, signMismatch: number, terminalGap: number, priceNetSign: number, chipsNetSign: number } | null}
 */
export function divergenceScore({ price, chips, minPoints = FOCUS_DIVERGENCE_MIN_POINTS }) {
  const pFull = cleanSeries(price)
  const cFull = cleanSeries(chips)
  const n = Math.min(pFull.length, cFull.length)
  if (n < minPoints) return null
  // Align ALL derivations to the SAME leading n-point window. Previously normalizeWalk
  // consumed the full series (so its terminal point came from index length-1) while
  // spearman/netSign used slice(0,n) — on unequal-length inputs the terminalGap compared
  // mismatched endpoints and could flag a co-moving price/chips pair as divergent. Dormant
  // today (buildFocusCard pushes equal-length pairs via alignSeries) but a latent correctness
  // bug (deep-scan R4). Slicing first makes every derivation share p/c[0..n-1].
  const p = pFull.slice(0, n)
  const c = cFull.slice(0, n)
  const pn = normalizeWalk(p, n)
  const cn = normalizeWalk(c, n)
  if (!pn || !cn) return null
  const rho = spearman(p, c)
  if (rho == null) return null // a flat series → no divergence story

  const priceNetSign = netSign(p)
  const chipsNetSign = netSign(c)
  // Opposite net moves (and neither flat) → the clearest divergence signal.
  const signMismatch =
    priceNetSign !== 0 && chipsNetSign !== 0 && priceNetSign !== chipsNetSign ? 1 : 0
  // Normalized walks share [0,100]; the terminal gap (0..1) shows how far the
  // two lines END apart.
  const terminalGap = Math.abs(pn[pn.length - 1] - cn[cn.length - 1]) / 100

  const score = 0.4 * signMismatch + 0.35 * ((1 - rho) / 2) + 0.25 * terminalGap
  return { score, spearman: rho, signMismatch, terminalGap, priceNetSign, chipsNetSign }
}

/**
 * Rank holdings by divergence and return the top N focus candidates. Each input
 * is `{ code, name, price[], chips[], chartLabel }`; output adds the score +
 * tone. Holdings whose series can't be judged are dropped (never padded with a
 * fabricated story). Deterministic tie-break by code so the same data always
 * yields the same focus set.
 *
 * @param {Array<{ code: string, name?: string, price: number[], chips: number[], chartLabel?: string }>} holdings
 * @param {{ topN?: number, minPoints?: number }} [opts]
 * @returns {Array<{ code: string, name: string, chartLabel: string, score: number, tone: 'warn'|'good', metrics: any, price: number[], chips: number[] }>}
 */
export function selectFocusHoldings(holdings, opts = {}) {
  const topN = opts.topN ?? 3
  const scored = []
  for (const h of Array.isArray(holdings) ? holdings : []) {
    const metrics = divergenceScore({ price: h?.price, chips: h?.chips, minPoints: opts.minPoints })
    if (!metrics) continue
    const pn = normalizeWalk(cleanSeries(h.price), 10)
    const cn = normalizeWalk(cleanSeries(h.chips), 10)
    if (!pn || !cn) continue
    // tone: price up while chips down = 出貨嫌疑 (warn); aligned up = healthy (good);
    // everything else with real divergence leans warn (a story worth a second look).
    const tone =
      metrics.priceNetSign > 0 && metrics.chipsNetSign > 0 ? 'good' : /** @type {'warn'} */ ('warn')
    scored.push({
      code: String(h?.code ?? ''),
      name: String(h?.name ?? ''),
      chartLabel: String(h?.chartLabel ?? '大戶持股'),
      score: metrics.score,
      tone,
      metrics,
      price: pn,
      chips: cn,
    })
  }
  scored.sort((a, b) => b.score - a.score || a.code.localeCompare(b.code))
  return scored.slice(0, topN)
}
