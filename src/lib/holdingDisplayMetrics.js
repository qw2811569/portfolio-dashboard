// @ts-check
/**
 * ROOT (missing-price boundary · PART B) — the integrity-aware display/aggregation layer.
 *
 * PART A (`normalizeHoldingMetrics` in holdings.js) emits `value/pnl/pct=null` for a held
 * position whose price the feed never resolved (`integrityIssue==='missing-price'`). But the
 * legacy getters (`getHoldingUnrealizedPnl` / `getHoldingReturnPct`) fall through their
 * `typeof item.pnl === 'number'` guard when the field is null and RE-FABRICATE −cost / −100%
 * from price=0. So a consumer that reads `holding.pnl` directly OR calls a getter on a
 * missing-price holding still gets a confident lie (the −100% "total wipeout").
 *
 * This module is the single safe entry point: it checks integrity FIRST and never delegates
 * for a missing-price holding, so the fabricated wipeout cannot be reconstructed. The
 * `no-raw-holding-metric-reads` ESLint rule forces display/aggregation/prompt/export modules
 * to route through here instead of reading raw metric fields or calling the getters.
 *
 * This file is part of the metric-producer/resolver implementation zone (alongside
 * holdings.js + holdingMath.js) and is allowlisted by the rule — it legitimately calls the
 * getters because it has already proven the holding is priced.
 */
// CIRCULAR-OK: holdings.js imports isMissingPriceLike back from this module (bidirectional ESM
// cycle). Safe because these getters are called at runtime, never at module-eval time. Keep
// isMissingPriceLike free of any holdings.js dependency so the cycle stays load-time inert.
import {
  getHoldingCostBasis,
  getHoldingReturnPct,
  getHoldingUnrealizedPnl,
  resolveHoldingMarketValue,
} from './holdings.js'
import { roundReturnPctForDisplay, roundReturnPctForThreshold } from './holdingMath.js'
import { parseFormattedNumber, toNullableNumber, roundForSignedDisplay } from './numericUtils.js'

/** The honest sentinel a UI surface renders when a metric is unknown (never `$0` / `-100%`). */
export const MISSING_METRIC_LABEL = '—'
/** Prompt/export-context sentinel — spelled out so the AI never reads a number-shaped gap. */
export const MISSING_METRIC_TEXT = '資料缺失'
/** Structural-guard note for a whole holding snapshot in an AI prompt / export. */
export const MISSING_PRICE_PROMPT_NOTE = '【此持股無收盤價·損益無法計算】'

/** Missing cost means both dollar P&L and return % are unknown. */
export const MISSING_COST_PROMPT_NOTE = '【此持股缺少成本資料·損益與報酬率無法計算】'

/** Unreadable qty means market value, dollar P&L, and return % are all unknown. */
export const INVALID_QTY_PROMPT_NOTE = '【此持股股數無法判讀·市值與損益無法計算】'

/**
 * Distinguish an unreadable `qty` field (e.g. `'—'`, `'12%'`, `''`, `null`, booleans, or a
 * `missing-price` row whose `qty` property is absent) from a legitimate `0`, negative number,
 * or absent `qty` property on a legacy cleared row (which keeps the legacy 0 default).
 *
 * @param {unknown} obj a holding or dossier position
 * @returns {boolean}
 */
export function isInvalidQtyLike(obj) {
  if (!obj || typeof obj !== 'object') return false
  const row = /** @type {{ integrityIssue?: string, qty?: unknown }} */ (obj)
  if (row.integrityIssue === 'invalid-qty') return true
  if (!Object.prototype.hasOwnProperty.call(row, 'qty') || row.qty === undefined) {
    return row.integrityIssue === 'missing-price'
  }
  return parseFormattedNumber(row.qty) == null
}

/**
 * Count distinct holdings in `rows` by normalized stock code (`trim().toUpperCase()`),
 * so a single stock split across multiple storage rows is counted as 1 stock instead of 2.
 * Matching rows without a non-empty code still count individually so malformed rows are not dropped.
 *
 * @param {ReadonlyArray<unknown> | null | undefined} rows
 * @param {((row: any) => boolean) | null} [predicate]
 * @returns {number}
 */
export function countDistinctHoldingCodes(rows, predicate = null) {
  if (!Array.isArray(rows) || rows.length === 0) return 0
  const seenCodes = new Set()
  let anonymousCount = 0
  for (const row of rows) {
    if (typeof predicate === 'function' && !predicate(row)) continue
    const code = String(/** @type {any} */ (row)?.code ?? '')
      .trim()
      .toUpperCase()
    if (code) {
      seenCodes.add(code)
    } else {
      anonymousCount += 1
    }
  }
  return seenCodes.size + anonymousCount
}

/**
 * SWEEP-44: note for a zero/missing cost-basis holding (gifted/stock-dividend shares) in an AI
 * prompt / export. Market value + P&L are known; the RETURN % is undefined (gain ÷ 0), so we say
 * so rather than emit a fabricated +0.00% breakeven. Distinct from MISSING_PRICE (data gap).
 */
export const ZERO_COST_PROMPT_NOTE = '【此持股成本基準為零·報酬率無法計算】'

/**
 * Structural missing-price detection for prompt/projection objects that may have LOST the
 * `integrityIssue` tag (dossier positions rebuilt from a research projection, export rows).
 * A held position (qty>0) with no resolvable price (price<=0 / null / NaN) is missing-price.
 * Reads only `.qty`/`.price`/`.integrityIssue` (not the fabricated metric fields), so it is the
 * safe way for a prompt/export builder to decide whether to emit the structural guard note
 * instead of interpolating value/pnl/pct.
 *
 * @param {unknown} obj a holding or dossier position
 * @returns {boolean}
 */
export function isMissingPriceLike(obj) {
  if (!obj || typeof obj !== 'object') return false
  if (isInvalidQtyLike(obj)) return false
  if (/** @type {{integrityIssue?: string}} */ (obj).integrityIssue === 'missing-price') return true
  // Strict coercion (rejects boolean/null/'N/A') so a corrupt `{qty:true}` backup — where
  // Number(true)===1 — is NOT mis-flagged as missing-price. Matches the getters' contract.
  const qty = parseFormattedNumber(/** @type {{qty?: unknown}} */ (obj).qty)
  const price = parseFormattedNumber(/** @type {{price?: unknown}} */ (obj).price)
  return qty != null && qty > 0 && !(price != null && price > 0)
}

/**
 * Whether a held position has no cost, independently of its price state. Prompt and row-label
 * consumers need both axes: 「缺價」must not hide that the cost is also unavailable.
 * @param {unknown} obj a holding or dossier position
 * @returns {boolean}
 */
export function hasMissingHoldingCost(obj) {
  if (!obj || typeof obj !== 'object') return false
  if (isInvalidQtyLike(obj)) return false
  const row = /** @type {{integrityIssue?: string, qty?: unknown, cost?: unknown}} */ (obj)
  if (row.integrityIssue === 'missing-cost') return true
  const qty = parseFormattedNumber(row.qty)
  return qty != null && qty > 0 && parseFormattedNumber(row.cost) == null
}

/**
 * A held, priced position whose cost is absent. Its market value is known, but both dollar P&L
 * and return % are unknown. Missing price takes precedence for derived-metric classification;
 * use hasMissingHoldingCost when a consumer must describe the cost field itself.
 * @param {unknown} obj a holding or dossier position
 * @returns {boolean}
 */
export function isMissingCostLike(obj) {
  if (isMissingPriceLike(obj)) return false
  return hasMissingHoldingCost(obj)
}

/**
 * SWEEP-44 (zero-cost-basis boundary): a HELD position (qty>0) that HAS a usable
 * price/value and an explicit non-positive cost basis (gifted/stock-dividend shares with cost 0,
 * or negative-cost corruption). Its market value and P&L are known, but its return %
 * is UNDEFINED (gain ÷ 0) — consumers must render N/A / 「報酬率無法計算」, never a fabricated 0%.
 * Missing PRICE takes precedence (isMissingPriceLike): a holding with no price is a data gap, not
 * a zero-cost gift — call isMissingPriceLike first and only fall through to this.
 * @param {unknown} obj a holding or dossier position
 * @returns {boolean}
 */
export function isZeroCostHolding(obj) {
  if (!obj || typeof obj !== 'object') return false
  // Missing PRICE takes precedence and is self-guarded here (not left to caller ordering): a
  // holding with no resolvable price is a data gap, not a zero-cost gift. Codex/Qwen R2 flagged
  // that a value-only holding ({price:null, value>0, cost:0}) would otherwise classify as
  // zero-cost if a caller forgot to check missing-price first.
  if (isInvalidQtyLike(obj)) return false
  if (isMissingPriceLike(obj)) return false
  if (isMissingCostLike(obj)) return false
  const qty = parseFormattedNumber(/** @type {{qty?: unknown}} */ (obj).qty)
  if (!(qty != null && qty > 0)) return false
  // must have a usable price OR value — otherwise it is the missing-price case (that guard wins)
  const price = parseFormattedNumber(/** @type {{price?: unknown}} */ (obj).price)
  const value = parseFormattedNumber(/** @type {{value?: unknown}} */ (obj).value)
  if (!((price != null && price > 0) || (value != null && value > 0))) return false
  const cost = parseFormattedNumber(/** @type {{cost?: unknown}} */ (obj).cost)
  return cost != null && cost * qty <= 0
}

/**
 * @typedef {object} HoldingDisplayMetric
 * @property {boolean} hasMissingPrice  true when the holding has no resolvable price
 * @property {boolean} hasMissingCost   true when a held, priced position has no cost
 * @property {boolean} hasData          true when real metrics are available (i.e. priced)
 * @property {number | null} value      market value, or null when missing-price
 * @property {number | null} marketValue alias of value (some surfaces use this name)
 * @property {number | null} pnl        unrealized P&L, or null when missing-price
 * @property {number | null} pct        unrounded return % (for display/aggregation), or null when missing-price
 * @property {number | null} thresholdPct 2dp displayed return % for threshold comparisons, or null when unknown
 */

const MISSING_METRIC = Object.freeze({
  hasMissingPrice: true,
  hasMissingCost: false,
  hasZeroCostBasis: false,
  hasData: false,
  value: null,
  marketValue: null,
  pnl: null,
  pct: null,
  thresholdPct: null,
})

/**
 * The single integrity-aware resolver. Display/aggregation/prompt/export consumers call this
 * instead of reading `holding.pnl/.pct/.value` or the getters directly.
 *
 * @param {unknown} holding a normalized holding row (must carry `integrityIssue`)
 * @param {{ overridePrice?: number | null }} [options]
 * @returns {HoldingDisplayMetric}
 */
export function getHoldingDisplayMetric(holding, options = {}) {
  if (!holding || typeof holding !== 'object') {
    return { ...MISSING_METRIC, hasMissingPrice: false }
  }
  if (isInvalidQtyLike(holding)) {
    return {
      ...MISSING_METRIC,
      hasMissingPrice: false,
      hasInvalidQty: true,
    }
  }
  if (isMissingPriceLike(holding)) {
    return { ...MISSING_METRIC, hasMissingCost: hasMissingHoldingCost(holding) }
  }

  const overridePrice = options?.overridePrice ?? null
  const marketValue = resolveHoldingMarketValue(holding, { overridePrice })
  if (isMissingCostLike(holding)) {
    return {
      hasMissingPrice: false,
      hasMissingCost: true,
      hasZeroCostBasis: false,
      hasData: true,
      value: marketValue,
      marketValue,
      pnl: null,
      pct: null,
      thresholdPct: null,
    }
  }
  const pnl = getHoldingUnrealizedPnl(holding, overridePrice)
  const pct = getHoldingReturnPct(holding, overridePrice)
  const thresholdPct = roundReturnPctForThreshold(pct)

  return {
    hasMissingPrice: false,
    hasMissingCost: false,
    // SWEEP-44: value/pnl are known but the return % is undefined (zero/missing cost basis). pct
    // is already null (getHoldingReturnPct → calculateHoldingReturnPct); the flag lets a consumer
    // render an N/A / 「報酬率無法計算」 for the pct cell specifically, distinct from a missing-price —.
    hasZeroCostBasis: isZeroCostHolding(holding),
    hasData: true,
    value: marketValue,
    marketValue,
    pnl,
    pct,
    thresholdPct,
  }
}

/**
 * Format a unit cost for plain-text prompts, reports, and exports so low-priced
 * warrants (< 10) retain up to 4 decimals while regular prices (>= 10) stay at
 * most 2 decimals, without trailing zeros.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function formatUnitCostForText(value) {
  const num = parseFormattedNumber(value)
  if (num == null) return MISSING_METRIC_TEXT
  const factor = Math.abs(num) > 0 && Math.abs(num) < 10 ? 10000 : 100
  const rounded = Math.round(num * factor) / factor
  return String(rounded === 0 ? 0 : rounded)
}

/**
 * Render a metric value through `formatter`, but emit the honest missing sentinel for
 * null / non-finite so a UI never prints `$0` / `0%` / `-100%` for unknown data. A legit
 * finite 0 still formats normally.
 *
 * @param {number | null | undefined} value
 * @param {(value: number) => string} formatter
 * @param {string} [missingLabel]
 * @returns {string}
 */
export function formatHoldingDisplayValue(value, formatter, missingLabel = MISSING_METRIC_LABEL) {
  if (value == null || !Number.isFinite(value)) return missingLabel
  return formatter(value)
}

/**
 * Honest portfolio return-% for a summary chip. The aggregate retPct is null when it is unknown —
 * every holding unpriced (SWEEP-41), or no costed cost basis / all-zero-cost (SWEEP-44). A naive
 * render (`?? 0`) would show a fabricated `+0.0%`; this returns '—' for both unknown cases and the
 * signed percent otherwise. (Partial-missing keeps the priced-subset return, and partial-zero-cost
 * keeps the costed-subset return, which are honest; the excluded counts are surfaced separately.)
 *
 * @param {{ retPct?: unknown, totalValue?: unknown, missingPriceCount?: unknown } | null} portfolio
 * @returns {string}
 */
export function formatPortfolioReturnPct(portfolio) {
  const missing = toNullableNumber(portfolio?.missingPriceCount) ?? 0
  // SWEEP-6 (#15): both producers pass totalValue = aggregate.knownMarketValue (Σ market value of the
  // PRICED holdings). The old `missing >= holdingCount` used the RAW row count (incl. qty<=0 / sold
  // rows), so a portfolio with any non-held row escaped the guard and rendered a fabricated +0.0%.
  // Gate on priced value: no priced contribution (<=0) with >=1 missing price means every held
  // position is unpriced → honest '—'. Partial-missing (pricedValue>0) keeps the subset return.
  const pricedValue = toNullableNumber(portfolio?.totalValue)
  if (missing > 0 && !(pricedValue != null && pricedValue > 0)) return MISSING_METRIC_LABEL
  // Round before choosing the sign so a fractionally-negative return that rounds to 0.0 renders "+0.0%",
  // not a misleading "-0.0%" (SCAN-R4 signed-zero root cause).
  // SWEEP-44: retPct is null when there is no COSTED basis (all-zero-cost / empty portfolio). The
  // old `?? 0` rendered a fabricated +0.0% for a return that is genuinely undefined → render '—'.
  const ret = roundForSignedDisplay(roundReturnPctForDisplay(portfolio?.retPct, 1), 1)
  if (ret == null) return MISSING_METRIC_LABEL
  return `${ret >= 0 ? '+' : ''}${ret.toFixed(1)}%`
}

/**
 * @typedef {object} HoldingMetricsAggregate
 * @property {number} pricedCount        how many holdings were valued into pricedValue
 * @property {number} pricedValue        Σ market value of holdings that HAVE a price
 * @property {number} costBasis          Σ cost basis of the priced holdings
 * @property {number | null} knownMarketValue Display total, null if no held position could be valued
 * @property {number | null} knownCostBasis Display cost of the priced subset, null if unknown
 * @property {number | null} pnl         Σ known unrealized P&L (null when every priced held row is missing-cost)
 * @property {number} costedPnl          Σ unrealized P&L of the COSTED subset (matches costBasis)
 * @property {number | null} retPct      portfolio return % of priced holdings, null if no cost basis
 * @property {number} missingPriceCount  how many holdings were excluded for missing price
 * @property {Array<object>} unpricedHoldings  the excluded holdings (for honest disclosure)
 * @property {number} zeroCostCount      how many priced holdings had a zero/undefined cost basis
 * @property {Array<object>} zeroCostHoldings  the zero-cost holdings excluded from the return basis
 * @property {boolean} hasIncompleteMetrics    true when ≥1 holding was excluded for missing price
 * @property {boolean} hasIncompleteReturnBasis true when retPct excludes ≥1 zero-cost holding
 * @property {number} missingCostCount   how many held rows have no cost (including dual missing price+cost)
 * @property {Array<object>} missingCostHoldings the missing-cost rows
 * @property {number} invalidQtyCount    how many rows have an unreadable qty field
 * @property {Array<object>} invalidQtyHoldings the unreadable-qty rows
 * @property {boolean} hasInvalidQty     true when ≥1 row has an unreadable qty field
 * @property {boolean} hasIncompletePnl  true when P&L excludes ≥1 missing-cost or invalid-qty row
 */

/**
 * Integrity-aware portfolio aggregation. Missing-price holdings are EXCLUDED from priced
 * totals (so they can't drag the total to a fabricated wipeout) and counted/surfaced
 * separately so the UI can disclose "N holdings unpriced" instead of silently undercounting.
 * Never returns NaN; `retPct` is null (not 0 / -100) when there is no priced cost basis.
 *
 * @param {unknown} holdings
 * @returns {HoldingMetricsAggregate}
 */
export function aggregateHoldingMetrics(holdings) {
  const rows = Array.isArray(holdings) ? holdings : []
  let pricedCount = 0
  let pricedValue = 0
  let costBasis = 0
  let hasKnownHeldCost = false
  let pnl = 0
  let knownPnlCount = 0
  // SWEEP-44: the return-% numerator must cover the SAME set as its denominator (costBasis). A
  // zero-cost (gifted/配股) holding adds market value + full $P&L but ZERO cost, so folding its
  // P&L into `pnl / costBasis` inflates the portfolio return (e.g. a costed +20% book with one
  // gifted holding reads +1020%). Track the costed-subset P&L separately for retPct; keep `pnl`
  // as the honest total $ figure. Same denominator-scope discipline SWEEP-43 applied to missing.
  let costedPnl = 0
  let missingPriceCount = 0
  let zeroCostCount = 0
  let missingCostCount = 0
  let invalidQtyCount = 0
  const unpricedHoldings = []
  const zeroCostHoldings = []
  const missingCostHoldings = []
  const invalidQtyHoldings = []

  for (const holding of rows) {
    if (!holding || typeof holding !== 'object') continue
    if (isInvalidQtyLike(holding)) {
      invalidQtyCount += 1
      invalidQtyHoldings.push(holding)
      continue
    }
    const missingCost = hasMissingHoldingCost(holding)
    if (isMissingPriceLike(holding)) {
      missingPriceCount += 1
      unpricedHoldings.push(holding)
      if (missingCost) {
        missingCostCount += 1
        missingCostHoldings.push(holding)
      }
      continue
    }
    // Market value remains known for missing-cost rows, but P&L and return basis do not.
    const rowValue = resolveHoldingMarketValue(holding)
    if (rowValue != null) {
      pricedValue += rowValue
      pricedCount += 1
    }
    if (missingCost) {
      missingCostCount += 1
      missingCostHoldings.push(holding)
      continue
    }
    if (parseFormattedNumber(holding.qty) > 0) hasKnownHeldCost = true
    const holdingPnl = getHoldingUnrealizedPnl(holding)
    pnl += holdingPnl
    knownPnlCount += 1
    if (isZeroCostHolding(holding)) {
      zeroCostCount += 1
      zeroCostHoldings.push(holding)
      continue
    }
    costBasis += getHoldingCostBasis(holding)
    costedPnl += holdingPnl
  }

  // Return on INVESTED capital: costed subset only. null when no costed cost basis (all-zero-cost
  // or empty) — never a fabricated 0 that reads as breakeven.
  const retPct = costBasis > 0 ? (costedPnl / costBasis) * 100 : null
  // Empty rows (including sold positions) must not hide an unpriced holding.
  const knownMarketValue =
    (missingPriceCount > 0 || invalidQtyCount > 0) && !(pricedValue > 0) ? null : pricedValue
  const knownCostBasis =
    knownMarketValue == null || (missingCostCount > 0 && !hasKnownHeldCost) ? null : costBasis

  return {
    pricedCount,
    pricedValue,
    costBasis,
    knownMarketValue,
    knownCostBasis,
    pnl: knownPnlCount > 0 || (missingCostCount === 0 && invalidQtyCount === 0) ? pnl : null,
    // costedPnl matches the costBasis denominator (excludes zero-cost) — exposed so cross-portfolio
    // overview return can be aggregated with the SAME scope instead of re-deriving from total pnl.
    costedPnl,
    retPct,
    missingPriceCount,
    unpricedHoldings,
    zeroCostCount,
    zeroCostHoldings,
    missingCostCount,
    missingCostHoldings,
    invalidQtyCount,
    invalidQtyHoldings,
    hasInvalidQty: invalidQtyCount > 0,
    hasIncompletePnl: missingCostCount > 0 || invalidQtyCount > 0,
    hasIncompleteMetrics: missingPriceCount > 0 || invalidQtyCount > 0,
    // retPct excludes ≥1 zero-cost holding whose $P&L IS still in `pnl` → the % and the $ cover
    // different sets; consumers can disclose "報酬率不含 N 檔零成本持股".
    hasIncompleteReturnBasis: zeroCostCount > 0 || missingCostCount > 0 || invalidQtyCount > 0,
  }
}

/**
 * SWEEP-41 (missing-price boundary): true when an aggregate has unpriced holdings AND no
 * priced value survives — market value / P&L / return are UNKNOWN, not zero. Consumers must
 * render an honest missing state (—／「N 檔皆無收盤價，無法計算」), never a fabricated
 * `0 / +0.00%` flat portfolio. This is the same predicate weeklyPdfBuilder.js already uses
 * (`missingPriceCount > 0 && !(totalVal > 0)`, SWEEP-19); centralised so every surface agrees.
 * NOTE: an EMPTY portfolio (missingPriceCount === 0) and a REAL flat portfolio (priced,
 * retPct === 0) are both `false` here — those are genuine zeros, not unknowns.
 * @param {{ missingPriceCount?: number|null, pricedValue?: number|null, totalValue?: number|null }} aggregate
 * @returns {boolean}
 */
export function isUnpricedAggregate(aggregate) {
  if (!aggregate || typeof aggregate !== 'object') return false
  const missing = toNullableNumber(aggregate.missingPriceCount) ?? 0
  const pricedValue = toNullableNumber(aggregate.pricedValue ?? aggregate.totalValue) ?? 0
  return missing > 0 && !(pricedValue > 0)
}
