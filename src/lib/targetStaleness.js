// @ts-check
export const TARGET_PRICE_STALE_DAYS = 90

/** @param {unknown} ageDays */
export function isTargetPriceStale(ageDays) {
  return (
    typeof ageDays === 'number' && Number.isFinite(ageDays) && ageDays > TARGET_PRICE_STALE_DAYS
  )
}

/** @param {unknown} ageDays */
export function formatTargetPriceStaleLabel(ageDays) {
  return isTargetPriceStale(ageDays) ? `已過 ${TARGET_PRICE_STALE_DAYS} 天，只供參考` : ''
}
