// @ts-check

/**
 * Shared "is this snapshot trustworthy for a value-series metric?" predicate.
 *
 * A snapshot's `totalValue` is only comparable across days when every held
 * position was priced. `buildPortfolioSnapshot` zeroes any holding whose quote
 * is missing, so a partially-priced day persists a *collapsed* total alongside
 * honest metadata (`missingPriceCount>0`, `pricing.degraded`); the 32 legacy
 * snapshots written before the 2026-06 fix (2026-06-15..07-16) carry no
 * `pricing` block at all and a stale-price flat total (93,926).
 *
 * Feeding either kind into a return series or a peak/trough search fabricates
 * moves that never happened — e.g. MDD picks a stale-price peak (93,926) against
 * a real trough and reports ~36.9% when the priced book only fell ~19%. Strict
 * on purpose: an absent/non-numeric `missingPriceCount` is unproven, not zero.
 *
 * Lives in its own module (rather than inside a heavily-mocked store module) so
 * the z-score and MDD consumers share ONE definition without every test that
 * mocks the store having to re-export it.
 *
 * @param {{ pricing?: unknown, missingPriceCount?: unknown } | null | undefined} snapshot
 * @returns {boolean}
 */
export function isFullyPricedSnapshot(snapshot) {
  const pricing = snapshot?.pricing
  if (!pricing || typeof pricing !== 'object') return false
  if (!(/** @type {{ asOf?: unknown, degraded?: unknown }} */ (pricing).asOf)) return false
  if (/** @type {{ degraded?: unknown }} */ (pricing).degraded === true) return false
  return snapshot?.missingPriceCount === 0
}
