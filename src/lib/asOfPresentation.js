// @ts-check
import { toNullableNumber } from './numericUtils.js'
// ROOT-C: the single source of truth for the walked-back-close suffix. Any surface
// that labels a fallback as-of date must use THIS (not re-type the string), so the
// marker can never drift between AsOfLabel and hand-built kickers (e.g. WatchlistFocus).
export const AS_OF_FALLBACK_SUFFIX = ' · 停在前一交易日'

/**
 * The as-of suffix for a walked-back close date. G3 (dogfood F3/F8): a genuinely stale snapshot
 * (lag>=2 trading days, e.g. a long holiday or a cron outage) reads「資料停在 N 個交易日前」instead
 * of the misleading single-step「停在前一交易日」. lag 0/1/undefined keeps the canonical suffix
 * byte-for-byte, so existing callers (no fallbackLag) are unchanged.
 * @param {number | null | undefined} fallbackLag
 * @returns {string}
 */
export function formatFallbackSuffix(fallbackLag) {
  const lag = toNullableNumber(fallbackLag)
  if (lag !== null && lag >= 2) return ` · 資料停在 ${lag} 個交易日前`
  return AS_OF_FALLBACK_SUFFIX
}

/**
 * @param {number} year
 * @returns {boolean}
 */
function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
}

/**
 * @param {number} year
 * @param {number} month
 * @returns {number}
 */
function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28
  if ([4, 6, 9, 11].includes(month)) return 30
  return 31
}

/**
 * @param {unknown} value
 * @returns {{ month: number, day: number } | null}
 */
export function parseAsOfMonthDay(value) {
  const raw = String(value || '').trim()
  if (!raw) return null

  const dashed = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/)
  const compact = raw.match(/^(\d{4})(\d{2})(\d{2})$/)
  const match = dashed || compact
  if (!match) return null

  const year = toNullableNumber(match[1])
  const month = toNullableNumber(match[2])
  const day = toNullableNumber(match[3])
  if (
    year === null ||
    month === null ||
    day === null ||
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day)
  )
    return null
  if (year < 1900 || month < 1 || month > 12) return null
  if (day < 1 || day > daysInMonth(year, month)) return null
  return { month, day }
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
export function formatAsOfMonthDay(value) {
  const parsed = parseAsOfMonthDay(value)
  return parsed ? `${parsed.month}/${parsed.day}` : null
}

/**
 * Format the suffix for a stale (non-current-day) holding price.
 * Uses `（截至 M/D）` when the date is known and `（日期不明）` when missing.
 *
 * @param {unknown} asOf
 * @returns {string}
 */
export function formatStalePriceSuffix(asOf) {
  const monthDay = formatAsOfMonthDay(asOf)
  return monthDay ? `（截至 ${monthDay}）` : '（日期不明）'
}
