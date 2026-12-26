// @ts-check
import { tradeDuplicateKey } from './tradeRowCheck.js'
import { filterActiveAuditEntries } from './tradeUndo.js'

/** @type {Map<string, any[]>} */
const auditTradesByPortfolio = new Map()

/** @param {any} entry */
function isReadableAuditTradeEntry(entry) {
  if (!entry || typeof entry !== 'object') return false
  const action = String(entry.action || '')
    .trim()
    .toUpperCase()
  return (
    ['BUY', 'SELL', '買進', '賣出'].includes(action) &&
    Boolean(String(entry.code || entry.name || '').trim())
  )
}

/**
 * Cache readable `appendedTradeLogEntries` returned by `/api/trade-audit` for duplicate checks
 * inside `TradeWizard` without issuing an extra network request before confirm.
 *
 * @param {string} portfolioId
 * @param {any[]} auditEntries
 */
export function recordAuditTradeEntries(portfolioId, auditEntries) {
  const pid = String(portfolioId || '').trim()
  if (!pid || !Array.isArray(auditEntries)) return
  const seenKeys = new Set()
  const trades = []
  for (const record of filterActiveAuditEntries(auditEntries)) {
    const appended = Array.isArray(record?.after?.appendedTradeLogEntries)
      ? record.after.appendedTradeLogEntries
      : []
    for (const entry of appended) {
      if (!isReadableAuditTradeEntry(entry)) continue
      const key = tradeDuplicateKey(entry)
      if (!key || seenKeys.has(key)) continue
      seenKeys.add(key)
      trades.push({
        date: entry.date ?? entry.tradeDate ?? '',
        code: entry.code ?? '',
        action: entry.action ?? '',
        qty: entry.qty,
        price: entry.price,
      })
    }
  }
  auditTradesByPortfolio.set(pid, trades)
}

/**
 * @param {string} portfolioId
 * @returns {any[]}
 */
export function getCachedAuditTradeEntries(portfolioId) {
  const pid = String(portfolioId || '').trim()
  if (!pid) return []
  return auditTradesByPortfolio.get(pid) ?? []
}

export function __resetTradeAuditCacheForTests() {
  auditTradesByPortfolio.clear()
}
