// @ts-check
/**
 * Phase 6.4 R5/R6 (Codex R4 + Qwen R3 F3 punt rejection): shared number-selection
 * helpers so the drawer (`HoldingDetailPane`) and the inline expanded row
 * (`HoldingsTable`) resolve target prices through the same priority logic and
 * the same zero-sentinel semantics.
 *
 * R6 (Codex R5 P2 fix): delegates the unknown→finite coercion to the
 * canonical `toNullableNumber` from `src/lib/numericUtils.js` instead of
 * calling `Number()` directly. That guards against the documented
 * `Number(true) === 1` trap, the empty-string / dash / N/A markers, and
 * the NaN/Infinity cases — all centralized once.
 */

import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'

/**
 * Walk a priority array and return the first finite value (including `0`, supporting formatted
 * thousand-separator strings such as `"1,080"`). Use for fields where zero is a legitimate display
 * value (cost, current price, quantity, etc).
 *
 * @param {Array<unknown>} values
 * @returns {number | null}
 */
export function firstFiniteNumber(values) {
  for (const value of values) {
    const number = parseFormattedNumber(value)
    if (number != null) return number
  }
  return null
}

/**
 * Walk the same priority array as `firstFiniteNumber` but skip zero/negative
 * sentinels (typically "no analyst coverage" markers from upstream feeds).
 * Returns the first STRICTLY POSITIVE finite value, not the first finite value.
 *
 * Use for fields where zero means "absent from this source" — broker target
 * prices, dividend yields, etc. Lets a higher-priority `0` sentinel fall
 * through to a lower-priority positive fallback instead of suppressing the
 * value entirely.
 *
 * @param {Array<unknown>} values
 * @returns {number | null}
 */
export function firstPositiveNumber(values) {
  for (const value of values) {
    const number = toNullableNumber(value)
    if (number != null && number > 0) return number
  }
  return null
}

/**
 * Sanitize a target price for surfaces (like `PricePositionBar`) that render
 * the target's label via `Math.round(value)` — sub-1 targets would otherwise
 * appear as `$0` (e.g. 0.4 → `Math.round(0.4)` = 0 → `$0`) or as a misleading
 * `$1` (e.g. 0.5-0.99 all round to 1, but the actual value is sub-1).
 *
 * Returns the value only when it's strictly `>= 1`, otherwise `null` so the
 * caller can suppress the rendering entirely. The valuation cell uses
 * `formatDrawerPrice` which has 2-decimal precision for `|value| < 10`, so
 * small targets can still surface there with correct precision.
 *
 * Phase 6.4 R7 (Codex R6 P2 fix): tightened from `Math.round(value) >= 1`
 * which admitted 0.5-0.99 and rendered them as `$1`.
 *
 * Phase 6.4 R8/R9: the function's declared `unknown` input boundary must be
 * total (no throws, no fabricated numbers). The canonical parser owns the
 * scalar-only rejection; this selector adds only the display threshold.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function sanitizeTargetForRoundedBar(value) {
  // Phase 6.4 R9: the canonical scalar boundary protects the whole resolver chain.
  // This function just adds the `>= 1` rounding-display guard on top.
  const number = toNullableNumber(value)
  if (number == null) return null
  return number >= 1 ? number : null
}
