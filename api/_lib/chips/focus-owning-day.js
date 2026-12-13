// @ts-check
import { isTradingDay } from '../../../src/lib/market.js'
import { isServableFocusSeries } from '../../../src/lib/chipsFocusCoverage.js'

/**
 * The only reader of `snapshot.focusSeriesByPortfolio` (#1386): the day printed as a
 * focus card's as-of is the key it was read from, so that key must be a trading day.
 * Same calendar authority as `resolveLastTradingDayKey`. `check:chips-focus-owning-day`
 * rejects a second access path.
 *
 * @param {unknown} day YYYY-MM-DD
 */
export function isFocusOwningDay(day) {
  return isTradingDay(day)
}

/**
 * Servable focus regardless of its key: evidence that history exists, never an answer.
 * @param {any} payload
 * @param {string} portfolioId
 */
export function hasServableFocus(payload, portfolioId) {
  return isServableFocusSeries(payload?.focusSeriesByPortfolio?.[portfolioId])
}

/**
 * @param {any} payload
 * @param {unknown} owningDay
 * @param {string} portfolioId
 * @returns {any | null}
 */
export function selectFocusForOwningDay(payload, owningDay, portfolioId) {
  return isFocusOwningDay(owningDay) && hasServableFocus(payload, portfolioId)
    ? payload.focusSeriesByPortfolio[portfolioId]
    : null
}

/**
 * Retain the previous section only when a staged backfill has no replacement.
 * Called on the fresh CAS candidate on every retry, never across dates.
 * @param {any} next
 * @param {any} previous
 */
export function preserveFocusForBackfill(next, previous) {
  if (
    next.focusSeriesByPortfolio == null &&
    previous?.focusSeriesByPortfolio != null &&
    previous.date === next.date &&
    isFocusOwningDay(next.date)
  ) {
    next.focusSeriesByPortfolio = previous.focusSeriesByPortfolio
  }
}
