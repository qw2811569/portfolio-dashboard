// @ts-check
/**
 * Helpers extracted from src/components/watchlist/WatchlistPanel.jsx
 * Phase 0.5 R1 · god-file decomposition
 *
 * Pure helpers: form factory, search/sort/filter, date parsing.
 */

import { CANONICAL_TONE_KEYS, normalizeToneKey } from './toneResolver.js'
import { normalizeWatchlistType } from './watchlistUtils.js'

export const WATCHLIST_TONE_OPTIONS = Object.freeze(CANONICAL_TONE_KEYS)

export const WATCHLIST_SORT_OPTIONS = [
  { value: 'entry-distance', label: '距進場價' },
  { value: 'added-time', label: '加入時間' },
  { value: 'catalyst', label: '催化劑' },
]

/**
 * @param {any} [item]
 */
export function createWatchlistForm(item = null) {
  return {
    code: item?.code || '',
    name: item?.name || '',
    type: normalizeWatchlistType(item?.type),
    currentPrice:
      (item?.manualCurrentPrice ?? item?.currentPrice) > 0
        ? String(item.manualCurrentPrice ?? item.currentPrice)
        : '',
    entryPrice: item?.entryPrice > 0 ? String(item.entryPrice) : '',
    asOf: item?.manualAsOf || item?.asOf || null,
    status: item?.status || '',
    catalyst: item?.catalyst || '',
    scKey: normalizeToneKey(item?.scKey, 'info'),
    note: item?.note || '',
  }
}

/**
 * @param {unknown} value
 */
export function normalizeSearchText(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
}

/**
 * @param {unknown} value
 */
export function parseDateMs(value) {
  const date = new Date(/** @type {any} */ (value))
  const time = date.getTime()
  return Number.isFinite(time) ? time : 0
}

/**
 * @param {{ item?: { currentPrice?: number, entryPrice?: number } }} [row]
 */
export function getEntryDistance(row = {}) {
  const item = row?.item || {}
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const currentPrice = Number(item.currentPrice) || 0
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const entryPrice = Number(item.entryPrice) || 0
  if (currentPrice <= 0 || entryPrice <= 0) return Number.POSITIVE_INFINITY
  return Math.abs(entryPrice - currentPrice) / entryPrice
}

/**
 * @param {any} [row]
 */
export function getWatchlistSearchText(row = {}) {
  const item = row?.item || {}
  return normalizeSearchText(
    [
      item.code,
      item.name,
      item.status,
      item.catalyst,
      item.note,
      row.summary,
      row.action,
      row.primaryEvent?.title,
    ].join(' ')
  )
}

/**
 * @param {any[]} [rows]
 * @param {string} [query]
 */
export function filterWatchlistRows(rows = [], query = '') {
  const needle = normalizeSearchText(query)
  if (!needle) return Array.isArray(rows) ? rows : []
  return (Array.isArray(rows) ? rows : []).filter((row) =>
    getWatchlistSearchText(row).includes(needle)
  )
}

/**
 * @param {any[]} [rows]
 * @param {string} [sortBy]
 */
export function sortWatchlistRows(rows = [], sortBy = 'entry-distance') {
  return [...(Array.isArray(rows) ? rows : [])].sort((left, right) => {
    if (sortBy === 'added-time') {
      const rightTime = parseDateMs(right?.item?.createdAt || right?.item?.updatedAt)
      const leftTime = parseDateMs(left?.item?.createdAt || left?.item?.updatedAt)
      return rightTime - leftTime || (right.index ?? 0) - (left.index ?? 0)
    }

    if (sortBy === 'catalyst') {
      const leftCatalyst = normalizeSearchText(left?.item?.catalyst)
      const rightCatalyst = normalizeSearchText(right?.item?.catalyst)
      if (leftCatalyst && !rightCatalyst) return -1
      if (!leftCatalyst && rightCatalyst) return 1
      return leftCatalyst.localeCompare(rightCatalyst) || (left.index ?? 0) - (right.index ?? 0)
    }

    return (
      getEntryDistance(left) - getEntryDistance(right) ||
      (right.upside ?? -999) - (left.upside ?? -999) ||
      (left.index ?? 0) - (right.index ?? 0)
    )
  })
}
