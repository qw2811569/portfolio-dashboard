// @ts-check

const ROC_YEAR_OFFSET = 1911
const STRICT_DIGITS_RE = /^\d+$/
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const FOUR_DIGIT_YEAR_RE = /^(\d{4})$/

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function toStrictNonNegativeInt(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 ? value : null
  }
  if (typeof value === 'string' && STRICT_DIGITS_RE.test(value)) {
    return Number.parseInt(value, 10)
  }
  return null
}

/**
 * @param {number} year
 * @param {number} month
 * @param {number} day
 * @returns {boolean}
 */
function isRealCalendarDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const probe = new Date(Date.UTC(year, month - 1, day))
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  )
}

/**
 * Convert a Republic of China (ROC) calendar date to ISO `YYYY-MM-DD`.
 * Returns `null` if `rocYear` is not an integer in 1..999 or if the date does not exist.
 *
 * @param {number | string} rocYear
 * @param {number | string} month
 * @param {number | string} day
 * @returns {string | null}
 */
export function rocYmdToIso(rocYear, month, day) {
  const y = toStrictNonNegativeInt(rocYear)
  const m = toStrictNonNegativeInt(month)
  const d = toStrictNonNegativeInt(day)
  if (y == null || m == null || d == null) return null
  if (y < 1 || y > 999) return null

  const year = y + ROC_YEAR_OFFSET
  if (!isRealCalendarDate(year, m, d)) return null

  return `${String(year).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/**
 * Convert a Gregorian year (e.g. `2026` / `'2026'`) or strict ISO date (`'2026-01-05'`)
 * to its integer ROC year (`1..999`). Returns `null` for invalid inputs or out-of-range years.
 *
 * @param {number | string} value
 * @returns {number | null}
 */
export function isoToRocYear(value) {
  let year = null
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) return null
    year = value
  } else if (typeof value === 'string') {
    const isoMatch = ISO_DATE_RE.exec(value)
    if (isoMatch) {
      const y = Number.parseInt(isoMatch[1], 10)
      const m = Number.parseInt(isoMatch[2], 10)
      const d = Number.parseInt(isoMatch[3], 10)
      if (!isRealCalendarDate(y, m, d)) return null
      year = y
    } else if (FOUR_DIGIT_YEAR_RE.test(value)) {
      year = Number.parseInt(value, 10)
    } else {
      return null
    }
  } else {
    return null
  }

  const rocYear = year - ROC_YEAR_OFFSET
  return rocYear >= 1 && rocYear <= 999 ? rocYear : null
}
