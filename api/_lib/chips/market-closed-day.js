// @ts-check
import { classifyMarketDate } from '../../../src/lib/twse-holidays.js'

/** Shared by the collector and its correctness gate (#1386). */
export const MARKET_CLOSED_DAY_REASON = 'market_closed_day'

/**
 * The calendar's positive evidence that `day` had no equity session, or null. An
 * uncovered year is `unknown`, never closed: a missing annual table must not stop a
 * whole year of writes, so `!isTradingDay` is not a substitute.
 *
 * @param {unknown} day YYYY-MM-DD
 * @returns {'closed' | 'settlement-only' | null}
 */
export function provenClosedMarketStatus(day) {
  const { status } = classifyMarketDate(day)
  return status === 'closed' || status === 'settlement-only' ? status : null
}
