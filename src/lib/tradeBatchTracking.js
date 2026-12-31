// @ts-check

import { toNullableNumber } from './numericUtils.js'
import { isUndoneTradeRow } from './portfolioListsMerge.js'

/** @param {unknown} value @returns {string} */
export function readTradeBatchStamp(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** @param {unknown} values @returns {string[]} */
export function collectUniqueTradeBatchStamps(values) {
  if (!Array.isArray(values)) return []
  /** @type {Set<string>} */
  const seen = new Set()
  for (const value of values) {
    const stamp = readTradeBatchStamp(value)
    if (stamp) seen.add(stamp)
  }
  return [...seen]
}

/** @param {unknown} tradeLog @returns {string[]} */
export function collectTradeBatchStamps(tradeLog) {
  if (!Array.isArray(tradeLog)) return []
  return collectUniqueTradeBatchStamps(tradeLog.map((row) => row?.loggedAt))
}

/** @param {unknown} action @returns {string} */
export function normalizeTradeActionLabel(action) {
  const raw = String(action ?? '').trim()
  const upper = raw.toUpperCase()
  if (upper === 'BUY' || raw === '買進') return '買進'
  if (upper === 'SELL' || raw === '賣出') return '賣出'
  return raw
}

/**
 * Find trade log entries whose batch stamp (`loggedAt`) is absent from both `ownBatchStamps`
 * and `knownBatchStamps`. Matches strictly by set membership — never compares timestamps.
 * @param {unknown} tradeLog
 * @param {{ ownBatchStamps?: unknown[], knownBatchStamps?: unknown[], activeOnly?: boolean }} [options]
 * @returns {any[]}
 */
export function findUnseenTradeBatchEntries(
  tradeLog,
  { ownBatchStamps = [], knownBatchStamps = [], activeOnly = false } = {}
) {
  if (!Array.isArray(tradeLog)) return []
  const ownSet = new Set(collectUniqueTradeBatchStamps(ownBatchStamps))
  const knownSet = new Set(collectUniqueTradeBatchStamps(knownBatchStamps))
  /** @type {any[]} */
  const unseen = []
  for (const row of tradeLog) {
    if (!row || typeof row !== 'object') continue
    if (activeOnly && isUndoneTradeRow(row)) continue
    const stamp = readTradeBatchStamp(row.loggedAt)
    if (!stamp) continue
    if (!ownSet.has(stamp) && !knownSet.has(stamp)) {
      unseen.push(row)
    }
  }
  return unseen
}

/**
 * Collect trade log entries whose batch stamp (`loggedAt`) belongs to `batchStamps`.
 * @param {unknown} tradeLog
 * @param {unknown[]} batchStamps
 * @param {{ activeOnly?: boolean }} [options]
 * @returns {any[]}
 */
export function collectTradeBatchEntriesByStamps(tradeLog, batchStamps, { activeOnly = false } = {}) {
  if (!Array.isArray(tradeLog)) return []
  const stampSet = new Set(collectUniqueTradeBatchStamps(batchStamps))
  if (stampSet.size === 0) return []
  /** @type {any[]} */
  const matched = []
  for (const row of tradeLog) {
    if (!row || typeof row !== 'object') continue
    if (activeOnly && isUndoneTradeRow(row)) continue
    const stamp = readTradeBatchStamp(row.loggedAt)
    if (stamp && stampSet.has(stamp)) {
      matched.push(row)
    }
  }
  return matched
}

/**
 * Normalize trade rows into a compact conflict-banner display list capped at `limit`.
 * @param {unknown} entries
 * @param {{ limit?: number }} [options]
 * @returns {{
 *   items: Array<{ date: string, code: string, name: string, action: string, qty: number | null, loggedAt?: string }>,
 *   more: number,
 * }}
 */
export function buildTradeBatchSnapshot(entries, { limit = 20 } = {}) {
  const cap = Number.isInteger(limit) && limit > 0 ? limit : 20
  const normalized = (Array.isArray(entries) ? entries : [])
    .filter((row) => Boolean(row && typeof row === 'object' && !Array.isArray(row)))
    .map((row) => {
      const code = String(row.code || '').trim()
      const name = String(row.name || code).trim() || code
      const date = String(row.date || row.tradeDate || '').trim()
      const action = normalizeTradeActionLabel(row.action)
      const qty = toNullableNumber(row.qty)
      const loggedAt = readTradeBatchStamp(row.loggedAt)
      return {
        date,
        code,
        name,
        action,
        qty,
        ...(loggedAt ? { loggedAt } : {}),
      }
    })
  return {
    items: normalized.slice(0, cap),
    more: Math.max(0, normalized.length - cap),
  }
}
