// @ts-check
import { tradeDuplicateKey } from './tradeRowCheck.js'

/** @param {unknown} auditEntries @returns {Set<string>} */
export function collectUndoneBatchLoggedAts(auditEntries) {
  /** @type {Set<string>} */
  const undone = new Set()
  if (!Array.isArray(auditEntries)) return undone
  for (const r of auditEntries) {
    if (r?.action !== 'trade.undo') continue
    const target = String(r?.after?.targetBatchLoggedAt || '').trim()
    if (target) undone.add(target)
  }
  return undone
}

/** @param {unknown} auditEntries @returns {any[]} */
export function filterActiveAuditEntries(auditEntries) {
  if (!Array.isArray(auditEntries)) return []
  const undone = collectUndoneBatchLoggedAts(auditEntries)
  return auditEntries.filter((r) => {
    if (!r || typeof r !== 'object' || r.action === 'trade.undo') return false
    const appended = r?.after?.appendedTradeLogEntries
    if (undone.size === 0 || r.action !== 'trade.confirm' || !Array.isArray(appended)) return true
    return !appended.some((e) => undone.has(String(e?.loggedAt || '').trim()))
  })
}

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
  const activeRecords = filterActiveAuditEntries(auditEntries)
  const seenKeys = new Set()
  const trades = []
  for (const record of activeRecords) {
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
        loggedAt: typeof entry.loggedAt === 'string' ? entry.loggedAt.trim() : '',
      })
    }
  }
  auditTradesByPortfolio.set(pid, trades)
}

/** Evict an undone batch before `/api/trade-audit` refetches (M06). */
export function removeCachedAuditBatch(portfolioId, batchLoggedAt) {
  const pid = String(portfolioId || '').trim()
  const stamp = String(batchLoggedAt || '').trim()
  const existing = pid && stamp ? auditTradesByPortfolio.get(pid) : null
  if (Array.isArray(existing) && existing.length > 0) {
    auditTradesByPortfolio.set(
      pid,
      existing.filter((entry) => String(entry?.loggedAt || '').trim() !== stamp)
    )
  }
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
