// @ts-check

/**
 * §3 focus-card builder (W1). Turns one holding's price + chips series into a
 * DivergeChart card with an HONEST narrative: every number in the headline/body
 * is a MEASURED metric carried in `metricRefs` (Codex R26 B4 / Qwen R27 AV1) —
 * never inferred from the chart's shape, never predictive.
 *
 * One chips source per card, labeled honestly (Codex R26 B5): TDCC 大戶 (weekly,
 * pp) or daily institutional cumulative (張) — never spliced into one line.
 */

import { FOCUS_DIVERGENCE_MIN_POINTS, divergenceScore, normalizeWalk } from './divergence.js'
import { assertFocusCardSchema } from './focus-series.js'

/** Min divergence to ship a card — below this it's a weak signal, show 0 not a misleading 3 (Qwen R30). */
export const MIN_FOCUS_DIVERGENCE = 0.2

const CHIP_SOURCES = {
  tdcc: { chartLabel: '大戶持股（週）', unit: 'pp', sourceId: 'tdcc' },
  institutional_daily: {
    chartLabel: '法人累計買賣超（日）',
    unit: '張',
    sourceId: 'institutional_daily',
  },
}

/** +5.0% / −3.2% (always signed; full-width minus to match the page's typography). */
function fmtPct(n) {
  if (!Number.isFinite(n)) return null
  const s = n >= 0 ? '+' : '−'
  return `${s}${Math.abs(n).toFixed(1)}%`
}

/** +1.2pp / −5,200 張 (signed, thousands-separated, unit-suffixed). */
function fmtDelta(n, unit) {
  if (!Number.isFinite(n)) return null
  const s = n >= 0 ? '+' : '−'
  const abs = Math.abs(n)
  const num = unit === 'pp' ? abs.toFixed(1) : Math.round(abs).toLocaleString('en-US')
  return `${s}${num}${unit}`
}

/**
 * Align a daily price series onto the chips series' dates (sample the price close
 * on each chips date, or the nearest prior trading day). Returns parallel
 * `close[]` / `chips[]` over the common dates, or null when too sparse.
 *
 * @param {Array<{date:string, close:number}>} priceSeries
 * @param {Array<{date:string, value:number}>} chipsSeries
 */
function alignSeries(priceSeries, chipsSeries, minPoints) {
  const price = (Array.isArray(priceSeries) ? priceSeries : [])
    .filter((p) => p && typeof p.date === 'string' && Number.isFinite(p.close))
    .sort((a, b) => a.date.localeCompare(b.date))
  const chips = (Array.isArray(chipsSeries) ? chipsSeries : [])
    .filter((c) => c && typeof c.date === 'string' && Number.isFinite(c.value))
    .sort((a, b) => a.date.localeCompare(b.date))
  if (price.length < 2 || chips.length < minPoints) return null

  const close = []
  const cval = []
  const dates = []
  for (const c of chips) {
    // nearest price close on or before the chips date
    let pick = null
    for (const p of price) {
      if (p.date <= c.date) pick = p
      else break
    }
    if (!pick) continue // chips point predates all price data → skip
    close.push(pick.close)
    cval.push(c.value)
    dates.push(c.date)
  }
  if (close.length < minPoints) return null
  return { close, chips: cval, startDate: dates[0], endDate: dates[dates.length - 1] }
}

/** tone, tag, and body conclusion from the same net-direction rule (deterministic, never predictive). */
function classify(priceNetSign, chipsNetSign) {
  if (priceNetSign > 0 && chipsNetSign > 0) {
    return {
      tone: 'good',
      tag: '籌碼健康',
      conclusion: '價與籌碼同向走高，過程節奏不同步，僅供判讀。',
    }
  }
  if (priceNetSign > 0 && chipsNetSign < 0) {
    return {
      tone: 'warn',
      tag: '出貨嫌疑',
      conclusion: '股價走高但籌碼減少，價與籌碼背離，僅供判讀。',
    }
  }
  if (priceNetSign < 0 && chipsNetSign > 0) {
    return {
      tone: 'warn',
      tag: '有人低接',
      conclusion: '股價走低但籌碼增加，價與籌碼背離，僅供判讀。',
    }
  }
  if (priceNetSign < 0 && chipsNetSign < 0) {
    return {
      tone: 'warn',
      tag: '價籌同弱',
      conclusion: '股價與籌碼同向走弱，過程節奏不同步，僅供判讀。',
    }
  }
  return {
    tone: 'warn',
    tag: '走勢不同步',
    conclusion: '價與籌碼走勢不同步，僅供判讀。',
  }
}

/**
 * Evaluate one holding. `judged` is true only when the divergence model actually
 * scored the aligned window — a card, or a measured score below the weak-signal
 * floor (a real「no divergence」for this holding). Sparse / unalignable / flat
 * series and a non-numeric price start are NOT judged (#1109 FIX2): the caller
 * must not count them toward a「沒有背離」portfolio answer.
 *
 * @param {{
 *   code: string, name?: string,
 *   priceSeries: Array<{date:string, close:number}>,
 *   chipsSeries: Array<{date:string, value:number}>,
 *   chipsSource?: 'tdcc'|'institutional_daily',
 *   asOf?: { price?: string|null, chips?: string|null },
 * }} input
 * @param {{ minPoints?: number, points?: number }} [opts]
 * @returns {{ card: object|null, judged: boolean }}
 */
export function evaluateFocusHolding(input, opts = {}) {
  const minPoints = opts.minPoints ?? FOCUS_DIVERGENCE_MIN_POINTS
  const points = opts.points ?? 10
  const src = CHIP_SOURCES[input?.chipsSource ?? 'tdcc'] || CHIP_SOURCES.tdcc
  const unjudged = { card: null, judged: false }

  const aligned = alignSeries(input?.priceSeries, input?.chipsSeries, minPoints)
  if (!aligned) return unjudged
  const metrics = divergenceScore({ price: aligned.close, chips: aligned.chips, minPoints })
  if (!metrics) return unjudged
  if (metrics.score < MIN_FOCUS_DIVERGENCE) return { card: null, judged: true }

  // Measured raw values — the ONLY things the narrative may quote.
  const priceStart = aligned.close[0]
  const priceEnd = aligned.close[aligned.close.length - 1]
  const priceDeltaPct = priceStart ? ((priceEnd - priceStart) / Math.abs(priceStart)) * 100 : null
  const chipsStart = aligned.chips[0]
  const chipsEnd = aligned.chips[aligned.chips.length - 1]
  const chipsDelta = chipsEnd - chipsStart
  const nPoints = aligned.close.length

  if (priceDeltaPct == null) return unjudged

  const { tone, tag, conclusion } = classify(metrics.priceNetSign, metrics.chipsNetSign)
  const priceText = fmtPct(priceDeltaPct)
  const chipsText = fmtDelta(chipsDelta, src.unit)

  // Template-only: interpolate measured fields, no free text, no prediction.
  const headline = `股價 ${nPoints} 期 ${priceText}，${src.chartLabel} ${chipsText}`
  // Body quotes ONLY measured values + the window dates + the matching classify() conclusion.
  const body = `視窗 ${aligned.startDate}→${aligned.endDate}：股價 ${priceText}、${src.chartLabel} ${chipsText}。${conclusion}`

  const metricRefs = [
    { id: 'windowPoints', rawPath: 'metrics.windowPoints', text: String(nPoints) },
    { id: 'price.deltaPct', rawPath: 'metrics.price.deltaPct', text: priceText },
    { id: 'chips.delta', rawPath: 'metrics.chips.delta', text: chipsText },
  ]

  const card = {
    code: String(input.code),
    name: String(input.name ?? ''),
    tone,
    tag,
    headline,
    chartLabel: src.chartLabel,
    price: normalizeWalk(aligned.close, points),
    chips: normalizeWalk(aligned.chips, points),
    body,
    metrics: {
      price: {
        source: 'finmind:TaiwanStockPrice',
        start: priceStart,
        end: priceEnd,
        deltaPct: priceDeltaPct,
        asOf: input?.asOf?.price ?? null,
      },
      chips: {
        source: src.sourceId,
        unit: src.unit,
        start: chipsStart,
        end: chipsEnd,
        delta: chipsDelta,
        asOf: input?.asOf?.chips ?? null,
      },
      divergence: {
        score: metrics.score,
        spearman: metrics.spearman,
        signMismatch: metrics.signMismatch,
        terminalGap: metrics.terminalGap,
      },
      windowPoints: nPoints,
    },
    metricRefs,
    provenance: { source: 'live', asOf: input?.asOf?.chips ?? null },
  }
  assertFocusCardSchema(card, { points })
  return { card, judged: true }
}

/**
 * Build one focus card, or null when the holding isn't a qualified divergence
 * (insufficient/sparse data, or score below the weak-signal floor).
 *
 * @param {Parameters<typeof evaluateFocusHolding>[0]} input
 * @param {{ minPoints?: number, points?: number }} [opts]
 * @returns {object|null}
 */
export function buildFocusCard(input, opts = {}) {
  return evaluateFocusHolding(input, opts).card
}

/**
 * Build the top-N focus cards for a portfolio's holdings (each pre-loaded with
 * its price + chips series). Sorts by divergence score, drops unqualified, caps
 * at topN. Also returns which inputs the model actually judged (identity set),
 * so the caller can tell「scanned, no divergence」from「could not judge」.
 *
 * @param {Array<object>} holdingsWithSeries
 * @param {{ topN?: number, minPoints?: number, points?: number }} [opts]
 * @returns {{ cards: Array<object>, judged: Set<object> }}
 */
export function assessFocusCards(holdingsWithSeries, opts = {}) {
  const topN = opts.topN ?? 3
  const cards = []
  const judged = new Set()
  for (const h of Array.isArray(holdingsWithSeries) ? holdingsWithSeries : []) {
    const result = evaluateFocusHolding(h, opts)
    if (result.judged) judged.add(h)
    if (result.card) cards.push(result.card)
  }
  cards.sort(
    (a, b) =>
      b.metrics.divergence.score - a.metrics.divergence.score || a.code.localeCompare(b.code)
  )
  return { cards: cards.slice(0, topN), judged }
}

/**
 * Cards only (see assessFocusCards).
 *
 * @param {Array<object>} holdingsWithSeries
 * @param {{ topN?: number, minPoints?: number, points?: number }} [opts]
 */
export function buildFocusCards(holdingsWithSeries, opts = {}) {
  return assessFocusCards(holdingsWithSeries, opts).cards
}
