// @ts-check
import { isCashHolding } from './dayValuation.js'
import { toNullableNumber } from './numericUtils.js'

/**
 * Tri-state aggregate for today's holding P&L rows.
 *
 * - priced rows, including a genuine 0, are summed;
 * - missing rows are counted and excluded from the subtotal;
 * - cash holdings are skipped (they do not have market quotes);
 * - an all-missing non-empty set returns null, never a fabricated 0;
 * - an empty set keeps the ordinary empty aggregate at 0.
 *
 * @param {unknown} changes
 * @returns {{
 *   totalTodayPnl: number | null,
 *   pricedTodayPnlCount: number,
 *   missingTodayPnlCount: number,
 * }}
 */
export function summarizeTodayPnlCoverage(changes = []) {
  const rows = Array.isArray(changes) ? changes : []
  let subtotal = 0
  let pricedTodayPnlCount = 0
  let missingTodayPnlCount = 0

  for (const change of rows) {
    if (isCashHolding(change)) continue
    const todayPnl = toNullableNumber(change?.todayPnl)
    if (todayPnl == null) {
      missingTodayPnlCount += 1
      continue
    }
    subtotal += todayPnl
    pricedTodayPnlCount += 1
  }

  return {
    totalTodayPnl: pricedTodayPnlCount > 0 ? subtotal : missingTodayPnlCount > 0 ? null : 0,
    pricedTodayPnlCount,
    missingTodayPnlCount,
  }
}
