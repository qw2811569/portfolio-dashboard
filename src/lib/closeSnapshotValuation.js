// @ts-check
import { normalizeHoldings } from './holdings.js'
import { aggregateHoldingMetrics, isInvalidQtyLike } from './holdingDisplayMetrics.js'
import { isSkippedClosePriceInstrument } from './instrumentTypes.js'
import { toNullableNumber } from './numericUtils.js'

/**
 * Revalue a stored holding list against a close snapshot. /api/report consumes this helper; the
 * weekly export is meant to use it in a later #1103 PR, so both price the same list the same way.
 * The caller must validate the snapshot first: this function only reads `snapshot.prices`.
 *
 * Every client-baked metric (price, value, pnl, pct) is cleared first: otherwise the missing-price
 * boundary in normalizeHoldings would resurrect a stale value through value/qty for a code the
 * snapshot does not cover. Then the rows are normalized (unpriced ones tagged, invalid ones
 * dropped) and aggregated, so totals, per-row cells and rankings all go through the integrity-aware
 * layer. `coverage` and `excluded` count the rows before normalization.
 *
 * Each row also carries its own `closeCoverage` ('priced' | 'no-close' | 'not-covered'), so a
 * consumer labels a row from that row, not by looking its code up in `excluded`: two rows can share
 * a code, and a lookup by code would give one row the other's classification.
 *
 * `snapshot` is null only for a list with no close-eligible rows: every row lands in `excluded`.
 *
 * @param {any[]} rawHoldings
 * @param {{ prices?: Record<string, { close?: unknown }> } | null} snapshot
 * @returns {{
 *   rows: any[],
 *   aggregate: ReturnType<typeof aggregateHoldingMetrics>,
 *   excluded: Array<{ code: string, name: unknown, reason: 'not-covered' | 'no-close' | 'invalid-qty' }>,
 *   coverage: { eligible: number, priced: number },
 * }}
 */
export function valueHoldingsFromCloseSnapshot(rawHoldings, snapshot) {
  const prices = snapshot?.prices && typeof snapshot.prices === 'object' ? snapshot.prices : {}
  const excluded = []
  let eligible = 0
  let priced = 0
  const repriced = rawHoldings.map((item) => {
    const base = { ...item, price: null, value: null, pnl: null, pct: null }
    const code = String(item?.code || '').trim()
    if (isSkippedClosePriceInstrument(item)) {
      excluded.push({ code, name: item?.name, reason: 'not-covered' })
      return { ...base, closeCoverage: 'not-covered' }
    }
    eligible += 1
    const close = toNullableNumber(prices[code]?.close)
    if (isInvalidQtyLike(item)) {
      excluded.push({ code, name: item?.name, reason: 'invalid-qty' })
      return {
        ...base,
        price: close != null && close > 0 ? close : null,
        closeCoverage: 'invalid-qty',
      }
    }
    if (close != null && close > 0) {
      priced += 1
      return { ...base, price: close, closeCoverage: 'priced' }
    }
    excluded.push({ code, name: item?.name, reason: 'no-close' })
    return { ...base, closeCoverage: 'no-close' }
  })
  const rows = normalizeHoldings(repriced)
  return {
    rows,
    aggregate: aggregateHoldingMetrics(rows),
    excluded,
    coverage: { eligible, priced },
  }
}
