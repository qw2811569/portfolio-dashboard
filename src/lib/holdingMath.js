// @ts-check
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'

/**
 * @typedef {object} HoldingLike
 * @property {string | null} [code]
 * @property {string | null} [name]
 * @property {number | string | null} [qty]
 * @property {number | string | null} [cost]
 * @property {number | string | null} [price]
 * @property {number | string | null} [value]
 * @property {number | null} [pnl]
 * @property {number | null} [pct]
 */

/**
 * @typedef {{ [code: string]: number | undefined }} PriceMap
 */

/**
 * Audit Phase 3A (Codex Phase 3 finding 1) — pre-fix `Number(true) === 1`
 * and `Number(null) === 0` silently created 1-share / 0-cost positions
 * from malformed backups, cloud snapshots, or trade parser bugs. The
 * central holding math now rejects booleans + null + empty + 'N/A' /
 * 'NaN' / 'Infinity' via the canonical helper. Falsy-but-finite values
 * (real 0) still survive. Calling sites that need "0 for missing"
 * defaulting can `?? 0` at the boundary.
 *
 * @param {unknown} cost
 * @param {unknown} qty
 * @returns {number | null}
 */
export function calculateHoldingCostBasis(cost, qty) {
  const parsedQty = parseFormattedNumber(qty)
  if (parsedQty == null) return null
  if (parsedQty <= 0) return 0
  const parsedCost = parseFormattedNumber(cost)
  if (parsedCost == null) return null
  const result = parsedCost * parsedQty
  return result === 0 ? 0 : result
}

/**
 * @param {unknown} price
 * @param {unknown} qty
 * @returns {number}
 */
export function calculateHoldingMarketValue(price, qty) {
  return (parseFormattedNumber(price) ?? 0) * (parseFormattedNumber(qty) ?? 0)
}

/**
 * Compute unrealized P&L from an already-resolved market value and cost basis (`marketValue - costBasis`).
 * Numeric inputs (including `Infinity` / `-Infinity` from overflowed positions, excluding `NaN`)
 * subtract verbatim so downstream aggregates detect non-finite money instead of treating it as `null`/0.
 * String inputs are parsed via `parseFormattedNumber`. Returns `null` for `NaN`, booleans, `null`,
 * or unreadable inputs. Does not round.
 *
 * @param {unknown} marketValue
 * @param {unknown} costBasis
 * @returns {number | null}
 */
export function calculateUnrealizedPnlFromValueAndCost(marketValue, costBasis) {
  const read = (/** @type {unknown} */ value) =>
    typeof value === 'number' && !Number.isNaN(value) ? value : parseFormattedNumber(value)
  const parsedValue = read(marketValue)
  const parsedCostBasis = read(costBasis)
  if (parsedValue == null || parsedCostBasis == null) return null
  const pnl = parsedValue - parsedCostBasis
  return pnl === 0 ? 0 : pnl
}

/**
 * Compute single-holding return % from an already-resolved unrealized P&L and cost basis.
 * Returns `null` when inputs are unreadable or `costBasis <= 0`. Does not round.
 *
 * @param {unknown} pnl
 * @param {unknown} costBasis
 * @returns {number | null}
 */
export function calculateReturnPctFromPnlAndCost(pnl, costBasis) {
  const parsedPnl = parseFormattedNumber(pnl)
  const parsedCostBasis = parseFormattedNumber(costBasis)
  if (parsedPnl == null || parsedCostBasis == null || !(parsedCostBasis > 0)) return null
  const pct = (parsedPnl / parsedCostBasis) * 100
  return pct === 0 ? 0 : pct
}

/**
 * @param {unknown} price
 * @param {unknown} qty
 * @param {unknown} cost
 * @returns {number | null}
 */
export function calculateHoldingUnrealizedPnl(price, qty, cost) {
  const normalizedQty = parseFormattedNumber(qty) ?? 0
  // A held position without a cost basis has an unknown dollar P&L. This must stay distinct from
  // an explicit zero-cost gift/stock dividend, whose P&L really is the full market value.
  if (normalizedQty > 0 && parseFormattedNumber(cost) == null) return null
  return calculateUnrealizedPnlFromValueAndCost(
    calculateHoldingMarketValue(price, qty),
    calculateHoldingCostBasis(cost, normalizedQty)
  )
}

/**
 * Compute single-holding return % using the qty-independent per-share formula
 * `((price - cost) / cost) * 100` so every surface (whether passing real qty or qty=1)
 * produces the exact same floating-point value. Preserves zero-qty (0) and
 * zero/missing-cost (null) boundaries.
 *
 * @param {unknown} price
 * @param {unknown} qty
 * @param {unknown} cost
 * @returns {number | null}
 */
export function calculateHoldingReturnPct(price, qty, cost) {
  const parsedQty = parseFormattedNumber(qty) ?? 0
  if (!(parsedQty > 0)) return 0
  const parsedCost = parseFormattedNumber(cost)
  if (parsedCost == null || !(parsedCost > 0)) {
    // SWEEP-44 (zero/missing cost-basis boundary): a HELD position (qty>0) with a non-positive
    // or absent cost basis — gifted/stock-dividend shares (cost 0), missing cost data, or negative-cost
    // corruption — has an UNDEFINED return (gain ÷ 0), NOT a 0% breakeven. Return null so the
    // display/AI layer renders honestly with distinct zero-cost / missing-cost copy instead of a
    // fabricated +0.00% that reads as "flat" for what is actually pure profit. An EMPTY position
    // (qty<=0, e.g. fully sold) keeps a legitimate 0. Missing PRICE is guarded upstream in the
    // getter chain before this is reached, so a zero-cost here still has a usable price.
    return null
  }
  const parsedPrice = parseFormattedNumber(price)
  if (parsedPrice == null) return null
  return calculateReturnPctFromPnlAndCost(parsedPrice - parsedCost, parsedCost)
}

/**
 * Integer (`BigInt`) 2-decimal rounding for single-holding return % (`(pnl / costBasis) * 100`).
 *
 * Scales `pnl` and `costBasis` by `10,000` and divides in `BigInt` with half-toward-+Infinity
 * rounding (matching JS `Math.round`: `25.625 -> 25.63`, `-25.625 -> -25.62`), then divides by
 * 100 and normalizes `-0` to `0`.
 * Note: values whose scaled magnitude exceeds `2^53` (約 9,000 億元) can lose precision when
 * multiplying before `BigInt`; even below `2^53`, upstream floating-point multiplication or
 * subtraction in `pnl` / `costBasis` can already carry rounding noise before reaching this helper.
 * Returns `null` for unreadable inputs, non-positive cost, or overflow during scaling.
 *
 * @param {unknown} pnl
 * @param {unknown} costBasis
 * @returns {number | null}
 */
export function roundReturnPct(pnl, costBasis) {
  const parsedPnl = parseFormattedNumber(pnl)
  const parsedCostBasis = parseFormattedNumber(costBasis)
  if (parsedPnl == null || parsedCostBasis == null || !(parsedCostBasis > 0)) return null
  const costUnits = Math.round(parsedCostBasis * 10000)
  const pnlUnits = Math.round(parsedPnl * 10000)
  if (!Number.isFinite(costUnits) || !Number.isFinite(pnlUnits) || costUnits <= 0) return null
  const costScaled = BigInt(costUnits)
  const numerator = BigInt(pnlUnits) * 10000n
  let quotient = numerator / costScaled
  let remainder = numerator % costScaled
  if (remainder < 0n) {
    quotient -= 1n
    remainder += costScaled
  }
  const roundedBps = remainder * 2n >= costScaled ? quotient + 1n : quotient
  const bps = toNullableNumber(roundedBps.toString())
  if (bps == null) return null
  const result = bps / 100
  return result === 0 ? 0 : result
}

/**
 * Round a holding return percentage to the canonical 2-decimal threshold precision using
 * `roundReturnPct` so threshold comparisons (stop-loss, action rail, bands, filters)
 * match persisted 2dp precision without IEEE-754 tail drift (e.g. -11.99999999999999 → -12).
 *
 * When `price` and `cost` are both readable (`cost > 0`), computes `roundReturnPct(price - cost, cost)`
 * directly to avoid intermediate float rounding before BigInt scaling. Otherwise falls back to
 * `roundReturnPct(pct, 100)`.
 *
 * @param {unknown} pct
 * @param {{ price?: unknown, cost?: unknown } | null} [inputs]
 * @returns {number | null}
 */
export function roundReturnPctForThreshold(pct, inputs = null) {
  if (inputs && typeof inputs === 'object') {
    const parsedPrice = parseFormattedNumber(inputs.price)
    const parsedCost = parseFormattedNumber(inputs.cost)
    if (parsedPrice != null && parsedPrice > 0 && parsedCost != null && parsedCost > 0) {
      return roundReturnPct(parsedPrice - parsedCost, parsedCost)
    }
  }
  const parsedPct = parseFormattedNumber(pct)
  if (parsedPct == null) return null
  return Math.abs(parsedPct) <= 1e7
    ? roundReturnPct(parsedPct * 10000, 1000000)
    : roundReturnPct(parsedPct, 100)
}
