// @ts-check

const ROC_YEAR_OFFSET = 1911

/**
 * Convert a Republic of China (ROC) year, month, and day to `YYYY-MM-DD`
 * by adding 1911 and zero-padding month and day to 2 digits.
 * Does not validate calendar existence or range.
 *
 * @param {number} rocYear
 * @param {number | string} month
 * @param {number | string} day
 * @returns {string}
 */
export function rocYmdToIso(rocYear, month, day) {
  return `${rocYear + ROC_YEAR_OFFSET}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * Convert a Gregorian year to its Republic of China (ROC) year by subtracting 1911.
 * Does not validate range.
 *
 * @param {number} gregorianYear
 * @returns {number}
 */
export function isoToRocYear(gregorianYear) {
  return gregorianYear - ROC_YEAR_OFFSET
}
