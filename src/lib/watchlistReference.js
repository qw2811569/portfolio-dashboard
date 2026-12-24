// @ts-check

export const WATCHLIST_REFERENCE_UNAVAILABLE = '報價未取得'

const DECIMAL_NUMBER_STRING = /^-?\d+(?:\.\d+)?$/

/** @typedef {'market' | 'intraday' | 'manual' | 'missing'} WatchlistPriceSource */

/** @type {Readonly<Record<WatchlistPriceSource, string>>} */
const WATCHLIST_PRICE_SOURCE_LABELS = Object.freeze({
  market: '收盤價',
  intraday: '盤中價',
  manual: '手動參考價',
  missing: WATCHLIST_REFERENCE_UNAVAILABLE,
})

/**
 * @param {unknown} value
 * @returns {number}
 */
function toPositiveNumber(value) {
  let number
  if (typeof value === 'number') {
    number = value
  } else if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!DECIMAL_NUMBER_STRING.test(trimmed)) return 0
    number = Number(trimmed)
  } else {
    return 0
  }

  return Number.isFinite(number) && number > 0 ? number : 0
}

/**
 * Resolve watchlist price provenance from the same strict price rules used by
 * every reference-price formatter. A source flag without a usable price is
 * always `missing`; a positive persisted value without a live-market marker is
 * a manual snapshot.
 *
 * @param {{
 *   currentPrice?: unknown,
 *   priceSource?: unknown,
 *   isIntraday?: unknown,
 * } | null | undefined} canonicalRow
 * @returns {WatchlistPriceSource}
 */
export function resolveWatchlistPriceSource(canonicalRow) {
  if (toPositiveNumber(canonicalRow?.currentPrice) <= 0) return 'missing'
  if (canonicalRow?.priceSource === 'intraday') return 'intraday'
  if (canonicalRow?.priceSource === 'market') {
    return canonicalRow?.isIntraday === true ? 'intraday' : 'market'
  }
  return 'manual'
}

/**
 * Return the canonical rendered label for a resolved watchlist price source.
 * Unknown inputs fail closed to the honest missing-quote label.
 *
 * @param {unknown} priceSource
 * @returns {string}
 */
export function getWatchlistPriceSourceLabel(priceSource) {
  if (priceSource === 'market' || priceSource === 'intraday' || priceSource === 'manual') {
    return WATCHLIST_PRICE_SOURCE_LABELS[priceSource]
  }
  return WATCHLIST_PRICE_SOURCE_LABELS.missing
}

/**
 * Format the provenance-bearing reference-price copy shared by every watchlist
 * text surface. Rows without `priceSource` are persisted/manual snapshots.
 *
 * @param {{
 *   currentPrice?: unknown,
 *   asOf?: unknown,
 *   priceSource?: unknown,
 *   isIntraday?: unknown,
 * } | null | undefined} canonicalRow
 * @returns {string}
 */
export function formatWatchlistReferenceSegment(canonicalRow) {
  const currentPrice = toPositiveNumber(canonicalRow?.currentPrice)
  const priceSource = resolveWatchlistPriceSource(canonicalRow)
  const priceLabel = getWatchlistPriceSourceLabel(priceSource)
  const asOf =
    typeof canonicalRow?.asOf === 'string' && canonicalRow.asOf.trim()
      ? canonicalRow.asOf.trim()
      : '日期未記錄'

  // A market-sourced row without a usable price is an unavailable quote, not a
  // 收盤價0 claim: the source flag alone must never assert a price we lack.
  if (priceSource === 'market' || priceSource === 'intraday') {
    return `${priceLabel}${currentPrice}（截至 ${asOf}）`
  }
  if (priceSource === 'manual') {
    return `${priceLabel}${currentPrice}（截至 ${asOf}，偏舊）`
  }
  return priceLabel
}
