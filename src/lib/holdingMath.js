// @ts-check
import { parseFormattedNumber } from './numericUtils.js'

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
 * @returns {number}
 */
export function calculateHoldingCostBasis(cost, qty) {
  return (parseFormattedNumber(cost) ?? 0) * (parseFormattedNumber(qty) ?? 0)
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
  return calculateHoldingMarketValue(price, qty) - calculateHoldingCostBasis(cost, qty)
}

/**
 * @param {unknown} price
 * @param {unknown} qty
 * @param {unknown} cost
 * @returns {number | null}
 */
export function calculateHoldingReturnPct(price, qty, cost) {
  const costBasis = calculateHoldingCostBasis(cost, qty)
  if (costBasis <= 0) {
    // SWEEP-44 (zero/missing cost-basis boundary): a HELD position (qty>0) with a non-positive
    // or absent cost basis — gifted/stock-dividend shares (cost 0), missing cost data, or negative-cost
    // corruption — has an UNDEFINED return (gain ÷ 0), NOT a 0% breakeven. Return null so the
    // display/AI layer renders honestly with distinct zero-cost / missing-cost copy instead of a
    // fabricated +0.00% that reads as "flat" for what is actually pure profit. An EMPTY position
    // (qty<=0, e.g. fully sold) keeps a legitimate 0. Missing PRICE is guarded upstream in the
    // getter chain before this is reached, so a zero-cost here still has a usable price.
    return (parseFormattedNumber(qty) ?? 0) > 0 ? null : 0
  }
  const pnl = calculateHoldingUnrealizedPnl(price, qty, cost)
  return pnl == null ? null : (pnl / costBasis) * 100
}
