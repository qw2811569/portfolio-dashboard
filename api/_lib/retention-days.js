// @ts-check
import { toNullableNumber } from '../../src/lib/numericUtils.js'

/**
 * Parse a retention duration from an env var or option value.
 * Blank strings, whitespace-only strings, non-numeric values, and negative numbers
 * fall back to `defaultValue`. Explicit `0` / `'0'` is preserved unless `allowZero: false`.
 *
 * @param {unknown} rawValue
 * @param {number} defaultValue
 * @param {{ allowZero?: boolean, integer?: boolean }} [options]
 * @returns {number}
 */
export function parseRetentionDays(
  rawValue,
  defaultValue,
  { allowZero = true, integer = false } = {}
) {
  const parsed = toNullableNumber(rawValue)
  if (parsed == null) return defaultValue
  if (allowZero ? parsed < 0 : parsed <= 0) return defaultValue
  const normalized = parsed === 0 ? 0 : parsed
  return integer ? Math.floor(normalized) : normalized
}
