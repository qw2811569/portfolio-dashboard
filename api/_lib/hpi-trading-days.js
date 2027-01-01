// @ts-check
// Shared HPI trading-day calendar walks used by both `api/_lib/hpi-runner/runner.js`
// and `api/_lib/holdings-price-index-reader.js`. Kept isolated from `hpi-runner/` so
// read paths never load the scheduled runner graph.

import { isTradingDay } from '../../src/lib/market.js'

export const CALENDAR_BOUND_DAYS = 45

export class TradingDayBoundError extends Error {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(message)
    this.name = 'TradingDayBoundError'
  }
}

/**
 * Add `days` UTC calendar days to a `YYYY-MM-DD` key.
 * @param {string} date
 * @param {number} days
 * @returns {string}
 */
export function addUtcDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

/**
 * The next trading day strictly after `date` (bounded: the calendar never has 45 closed days in a row).
 * @param {string} date
 * @param {(date: string) => boolean} [calendar]
 * @param {{ createBoundError?: (message: string) => Error }} [options]
 * @returns {string}
 */
export function nextTradingDay(date, calendar = isTradingDay, options = {}) {
  for (let i = 1; i <= CALENDAR_BOUND_DAYS; i += 1) {
    const candidate = addUtcDays(date, i)
    if (calendar(candidate)) return candidate
  }
  const message = `no trading day within ${CALENDAR_BOUND_DAYS} days after ${date}`
  throw options.createBoundError
    ? options.createBoundError(message)
    : new TradingDayBoundError(message)
}

/**
 * The previous trading day strictly before `date`.
 * @param {string} date
 * @param {(date: string) => boolean} [calendar]
 * @param {{ createBoundError?: (message: string) => Error }} [options]
 * @returns {string}
 */
export function previousTradingDay(date, calendar = isTradingDay, options = {}) {
  for (let i = 1; i <= CALENDAR_BOUND_DAYS; i += 1) {
    const candidate = addUtcDays(date, -i)
    if (calendar(candidate)) return candidate
  }
  const message = `no trading day within ${CALENDAR_BOUND_DAYS} days before ${date}`
  throw options.createBoundError
    ? options.createBoundError(message)
    : new TradingDayBoundError(message)
}

/**
 * The economic dates of a generation: trading days in `[start, end]`, inclusive.
 * @param {string} start
 * @param {string} end
 * @param {(date: string) => boolean} [calendar]
 * @param {{ createBoundError?: (message: string) => Error }} [options]
 * @returns {string[]}
 */
export function tradingDaysBetween(start, end, calendar = isTradingDay, options = {}) {
  const out = []
  if (!(start <= end)) return out
  let day = calendar(start) ? start : nextTradingDay(start, calendar, options)
  while (day <= end) {
    out.push(day)
    day = nextTradingDay(day, calendar, options)
  }
  return out
}
