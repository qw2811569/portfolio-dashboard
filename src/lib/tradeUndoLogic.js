// @ts-check
/**
 * Pure, shared domain logic for last-batch trade undo.
 * Shared verbatim by both host API (`api/_lib/`) and browser (`src/`).
 * Zero DOM or Node dependencies.
 */
import { isInvalidQtyLike } from './holdingDisplayMetrics.js'
import { calculateHoldingReturnPct, calculateHoldingUnrealizedPnl } from './holdingMath.js'
import { parseFormattedNumber } from './numericUtils.js'
import { nextStamp } from './portfolioListsMerge.js'
import { normalizeTradeAction } from './tradeParseUtils.js'

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeCodeKey(value) {
  return String(value ?? '')
    .trim()
    .toUpperCase()
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidIsoTimestamp(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  return !Number.isNaN(Date.parse(trimmed))
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function parseIsoEpoch(value) {
  if (typeof value !== 'string') return NaN
  const trimmed = value.trim()
  if (!trimmed) return NaN
  return Date.parse(trimmed)
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function parseOptionalFinite(value) {
  if (value == null || value === '') return null
  const num = parseFormattedNumber(value)
  return num != null && Number.isFinite(num) ? num : null
}

/**
 * True when a `tradeLog` row has been marked undone (`undoneAt` is a non-empty string).
 * @param {any} entry
 * @returns {boolean}
 */
export function isUndoneTradeEntry(entry) {
  return Boolean(
    entry &&
    typeof entry === 'object' &&
    typeof entry.undoneAt === 'string' &&
    entry.undoneAt.trim().length > 0
  )
}

/**
 * Shared filter for consumers that compute metrics, duplicate checks, or summaries.
 * NEVER use this for privacy stock-identity collection (`collectPortfolioStockIdentities`).
 * @param {unknown} tradeLog
 * @returns {any[]}
 */
export function filterActiveTradeLog(tradeLog) {
  if (!Array.isArray(tradeLog)) return []
  return tradeLog.filter((entry) => entry && !isUndoneTradeEntry(entry))
}

/**
 * Collect the `loggedAt` batch stamps targeted by `action === 'trade.undo'` audit entries.
 * @param {unknown} auditEntries
 * @returns {Set<string>}
 */
export function collectUndoneBatchLoggedAts(auditEntries) {
  /** @type {Set<string>} */
  const undone = new Set()
  if (!Array.isArray(auditEntries)) return undone
  for (const record of auditEntries) {
    if (!record || typeof record !== 'object') continue
    if (String(record.action || '').trim() !== 'trade.undo') continue
    const target = String(
      record?.after?.undoneLoggedAt || record?.before?.targetLoggedAt || ''
    ).trim()
    if (target) undone.add(target)
  }
  return undone
}

/**
 * Filter out `trade.undo` audit records and any `trade.confirm` audit record whose batch
 * `loggedAt` has been undone by a `trade.undo` entry.
 * @param {unknown} auditEntries
 * @returns {any[]}
 */
export function filterActiveAuditEntries(auditEntries) {
  if (!Array.isArray(auditEntries)) return []
  const undoneLoggedAts = collectUndoneBatchLoggedAts(auditEntries)
  return auditEntries.filter((record) => {
    if (!record || typeof record !== 'object') return false
    const action = String(record.action || '').trim()
    if (action === 'trade.undo') return false
    const appended = Array.isArray(record?.after?.appendedTradeLogEntries)
      ? record.after.appendedTradeLogEntries
      : []
    if (
      undoneLoggedAts.size > 0 &&
      appended.some((entry) => {
        const stamp = String(entry?.loggedAt || '').trim()
        return Boolean(stamp && undoneLoggedAts.has(stamp))
      })
    ) {
      return false
    }
    return true
  })
}

/**
 * Detect active holding rows (`qty > 0`) that share the same normalized stock code.
 * Returns deduplicated list of duplicate codes in uppercase.
 * @param {unknown} rows
 * @returns {string[]}
 */
export function hasDuplicateActiveHoldingCodes(rows) {
  if (!Array.isArray(rows)) return []
  /** @type {Map<string, number>} */
  const counts = new Map()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const code = normalizeCodeKey(row.code)
    if (!code) continue
    const qty = parseOptionalFinite(row.qty)
    if (qty == null || qty <= 0) continue
    counts.set(code, (counts.get(code) ?? 0) + 1)
  }
  const duplicates = []
  for (const [code, count] of counts.entries()) {
    if (count > 1) duplicates.push(code)
  }
  return duplicates.sort()
}

/**
 * Validate a holdings snapshot array before matching or restoring.
 * Fails closed on non-arrays, non-object rows, invalid qty, negative/non-finite cost,
 * or duplicate active stock codes.
 * @param {unknown} rows
 * @returns {{ ok: boolean, reason: string, code: string }}
 */
export function validateHoldingsSnapshotRows(rows) {
  if (!Array.isArray(rows)) {
    return { ok: false, code: 'invalid_holdings_snapshot', reason: '持股快照格式不完整' }
  }
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      return { ok: false, code: 'invalid_holdings_snapshot', reason: '持股快照有損壞的列' }
    }
    if (isInvalidQtyLike(row)) {
      return { ok: false, code: 'invalid_holdings_snapshot', reason: '持股快照有無法判讀的股數' }
    }
    const code = normalizeCodeKey(row.code)
    const qty = parseOptionalFinite(row.qty)
    if (qty == null) {
      return { ok: false, code: 'invalid_holdings_snapshot', reason: '持股快照有缺少股數的列' }
    }
    if (qty > 0 && !code) {
      return { ok: false, code: 'invalid_holdings_snapshot', reason: '持股快照有缺少代號的部位' }
    }
    if (row.cost != null && row.cost !== '') {
      const cost = parseOptionalFinite(row.cost)
      if (cost == null || cost < 0) {
        return { ok: false, code: 'invalid_holdings_snapshot', reason: '持股快照有無法判讀的成本' }
      }
    }
  }
  const dupCodes = hasDuplicateActiveHoldingCodes(rows)
  if (dupCodes.length > 0) {
    return {
      ok: false,
      code: 'duplicate_holding_code',
      reason: '這一檔有兩列，沒辦法自動復原',
    }
  }
  return { ok: true, code: '', reason: '' }
}

/**
 * Exact holdings signature on `{ code, qty, cost }` with NO lossy rounding
 * so even sub-cent cost edits cannot slip past undo verification.
 * Market price, value, pnl, alert, targetPrice, type, and expire are ignored.
 * @param {unknown} rows
 * @returns {string | null}
 */
export function computeHoldingsUndoSignature(rows) {
  if (!Array.isArray(rows)) return null
  const normalized = []
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null
    if (isInvalidQtyLike(row)) return null
    const code = normalizeCodeKey(row.code)
    const qty = parseOptionalFinite(row.qty)
    if (qty == null) return null
    if (qty <= 0) continue
    if (!code) return null
    let cost = null
    if (row.cost != null && row.cost !== '') {
      cost = parseOptionalFinite(row.cost)
      if (cost == null || cost < 0) return null
    }
    normalized.push({ code, qty, cost })
  }
  normalized.sort((a, b) => {
    if (a.code !== b.code) return a.code.localeCompare(b.code)
    if (a.qty !== b.qty) return a.qty - b.qty
    return (a.cost ?? -Infinity) - (b.cost ?? -Infinity)
  })
  return JSON.stringify(normalized)
}

/**
 * Compare current holdings against `audit.after.holdings` strictly on exact `{ code, qty, cost }`.
 * @param {unknown} currentHoldings
 * @param {unknown} auditAfterHoldings
 * @returns {boolean}
 */
export function doesHoldingsMatchAuditAfter(currentHoldings, auditAfterHoldings) {
  const currentSig = computeHoldingsUndoSignature(currentHoldings)
  const afterSig = computeHoldingsUndoSignature(auditAfterHoldings)
  return currentSig !== null && afterSig !== null && currentSig === afterSig
}

/**
 * Find the latest batch by max valid ISO `loggedAt` across ALL entries in `tradeLog`
 * (including already-undone entries, so undoing batch N never unlocks batch N-1).
 * Uses `Date.parse` first, then lexicographic tie-break for equal instants.
 * @param {unknown} tradeLog
 * @returns {{ loggedAt: string, epochMs: number, entries: any[], alreadyUndone: boolean } | null}
 */
export function findLatestTradeBatch(tradeLog) {
  if (!Array.isArray(tradeLog)) return null
  let topLoggedAt = ''
  let topEpochMs = -Infinity
  for (const entry of tradeLog) {
    const rawStamp = typeof entry?.loggedAt === 'string' ? entry.loggedAt.trim() : ''
    const epochMs = parseIsoEpoch(rawStamp)
    if (!Number.isFinite(epochMs)) continue
    if (epochMs > topEpochMs || (epochMs === topEpochMs && rawStamp > topLoggedAt)) {
      topEpochMs = epochMs
      topLoggedAt = rawStamp
    }
  }
  if (!topLoggedAt) return null
  const entries = tradeLog.filter((entry) => String(entry?.loggedAt || '').trim() === topLoggedAt)
  if (entries.length === 0) return null
  const alreadyUndone = entries.every(isUndoneTradeEntry)
  return { loggedAt: topLoggedAt, epochMs: topEpochMs, entries, alreadyUndone }
}

/**
 * Find the newest valid `loggedAt` across active `trade.confirm` audit records.
 * Used to detect when another device wrote a newer trade batch that this tradeLog doesn't have yet.
 * @param {unknown} auditEntries
 * @returns {{ loggedAt: string, epochMs: number } | null}
 */
export function findNewestAuditBatchLoggedAt(auditEntries) {
  const activeRecords = filterActiveAuditEntries(auditEntries)
  let topLoggedAt = ''
  let topEpochMs = -Infinity
  for (const record of activeRecords) {
    if (String(record?.action || '').trim() !== 'trade.confirm') continue
    const appended = Array.isArray(record?.after?.appendedTradeLogEntries)
      ? record.after.appendedTradeLogEntries
      : []
    for (const entry of appended) {
      const rawStamp = typeof entry?.loggedAt === 'string' ? entry.loggedAt.trim() : ''
      const epochMs = parseIsoEpoch(rawStamp)
      if (!Number.isFinite(epochMs)) continue
      if (epochMs > topEpochMs || (epochMs === topEpochMs && rawStamp > topLoggedAt)) {
        topEpochMs = epochMs
        topLoggedAt = rawStamp
      }
    }
  }
  if (!topLoggedAt) return null
  return { loggedAt: topLoggedAt, epochMs: topEpochMs }
}

/**
 * @param {any} entry
 * @returns {string}
 */
function batchRowMatchKey(entry) {
  const code = normalizeCodeKey(entry?.code)
  const action =
    normalizeTradeAction(entry?.action) ||
    String(entry?.action || '')
      .trim()
      .toUpperCase()
  const qty = parseOptionalFinite(entry?.qty) ?? ''
  const price = parseOptionalFinite(entry?.price) ?? ''
  return `${code}|${action}|${qty}|${price}`
}

/**
 * Match a batch's `loggedAt` against `after.appendedTradeLogEntries` in audit records.
 * @param {unknown} auditEntries
 * @param {string} batchLoggedAt
 * @param {any[]} [batchEntries]
 * @returns {{ audit: any | null, alreadyUndoneInAudit: boolean }}
 */
export function findAuditRecordForBatch(auditEntries, batchLoggedAt, batchEntries = []) {
  const targetStamp = String(batchLoggedAt || '').trim()
  if (!targetStamp || !Array.isArray(auditEntries)) {
    return { audit: null, alreadyUndoneInAudit: false }
  }
  const undoneLoggedAts = collectUndoneBatchLoggedAts(auditEntries)
  const alreadyUndoneInAudit = undoneLoggedAts.has(targetStamp)
  const expectedKeys = batchEntries.map(batchRowMatchKey).sort().join('||')

  for (const record of auditEntries) {
    if (!record || typeof record !== 'object') continue
    if (String(record.action || '').trim() === 'trade.undo') continue
    const appended = Array.isArray(record?.after?.appendedTradeLogEntries)
      ? record.after.appendedTradeLogEntries
      : []
    if (appended.length === 0) continue
    const hasMatchingLoggedAt = appended.every(
      (entry) => String(entry?.loggedAt || '').trim() === targetStamp
    )
    if (!hasMatchingLoggedAt) continue
    if (batchEntries.length > 0) {
      if (appended.length !== batchEntries.length) continue
      const actualKeys = appended.map(batchRowMatchKey).sort().join('||')
      if (actualKeys !== expectedKeys) continue
    }
    return { audit: record, alreadyUndoneInAudit }
  }

  return { audit: null, alreadyUndoneInAudit }
}

/**
 * Recompute `value`, `pnl`, and 3-arg `pct` for a restored holding row using its current price.
 * @param {any} row
 * @param {number} restoredQty
 * @param {number | null} restoredCost
 * @returns {any}
 */
function withRecomputedHoldingMetrics(row, restoredQty, restoredCost) {
  const nextRow = {
    ...row,
    qty: restoredQty,
    cost: restoredCost,
  }
  const price = parseOptionalFinite(row?.price)
  if (price != null && price > 0) {
    nextRow.value = Math.round(price * restoredQty * 100) / 100
    if (restoredCost != null) {
      nextRow.pnl = calculateHoldingUnrealizedPnl(price, restoredQty, restoredCost)
      nextRow.pct = calculateHoldingReturnPct(price, restoredQty, restoredCost)
    } else {
      nextRow.pnl = null
      nextRow.pct = null
    }
  }
  return nextRow
}

/**
 * Restore ONLY `qty` and `cost` from `audit.before.holdings` on continuing holdings so
 * post-trade edits to `alert`, `targetPrice`, `targetOrigin`, `type`, `expire`, and latest
 * market `price` are preserved. Sold-out holdings are restored from `before.holdings`;
 * newly opened holdings are dropped. Exact cost precision is preserved (no rounding).
 * Throws when either snapshot contains duplicate active stock codes or invalid rows.
 * @param {any[]} currentHoldings
 * @param {any[]} auditBeforeHoldings
 * @returns {any[]}
 */
export function restoreHoldingsFromAuditBefore(currentHoldings, auditBeforeHoldings) {
  const currentCheck = validateHoldingsSnapshotRows(currentHoldings)
  if (!currentCheck.ok) {
    const error = new Error(currentCheck.reason)
    // @ts-expect-error attach code
    error.code = currentCheck.code
    throw error
  }
  const beforeCheck = validateHoldingsSnapshotRows(auditBeforeHoldings)
  if (!beforeCheck.ok) {
    const error = new Error(beforeCheck.reason)
    // @ts-expect-error attach code
    error.code = beforeCheck.code
    throw error
  }

  /** @type {Map<string, any>} */
  const beforeByCode = new Map()
  for (const row of auditBeforeHoldings) {
    const code = normalizeCodeKey(row.code)
    const qty = parseOptionalFinite(row.qty)
    if (!code || qty == null || qty <= 0) continue
    beforeByCode.set(code, row)
  }

  /** @type {Set<string>} */
  const seenCurrentCodes = new Set()
  const restored = []

  for (const row of currentHoldings) {
    const code = normalizeCodeKey(row.code)
    if (!code) continue
    const beforeRow = beforeByCode.get(code)
    if (!beforeRow) {
      continue
    }
    seenCurrentCodes.add(code)
    const restoredQty = parseOptionalFinite(beforeRow.qty) ?? 0
    const restoredCost =
      beforeRow.cost != null && beforeRow.cost !== '' ? parseOptionalFinite(beforeRow.cost) : null
    restored.push(withRecomputedHoldingMetrics(row, restoredQty, restoredCost))
  }

  for (const [code, beforeRow] of beforeByCode.entries()) {
    if (seenCurrentCodes.has(code)) continue
    const restoredQty = parseOptionalFinite(beforeRow.qty) ?? 0
    const restoredCost =
      beforeRow.cost != null && beforeRow.cost !== '' ? parseOptionalFinite(beforeRow.cost) : null
    restored.push(withRecomputedHoldingMetrics(beforeRow, restoredQty, restoredCost))
  }

  return restored
}

/**
 * Mark every entry in the target batch as undone WITHOUT deleting any row or touching
 * any of the 7 `tradeKey` identity fields. Advances `updatedAt` via `nextStamp` so
 * LWW merge across devices keeps the undone marker.
 * @param {any[]} tradeLog
 * @param {string} batchLoggedAt
 * @param {Date | number | string} [now]
 * @param {string} [operationId]
 * @returns {any[]}
 */
export function markTradeBatchUndone(tradeLog, batchLoggedAt, now = new Date(), operationId = '') {
  const targetStamp = String(batchLoggedAt || '').trim()
  const nowDate = now instanceof Date ? now : new Date(now)
  const nowMs = Number.isNaN(nowDate.getTime()) ? Date.now() : nowDate.getTime()
  const undoneAt = new Date(nowMs).toISOString()
  const opId = String(operationId || '').trim()

  return (Array.isArray(tradeLog) ? tradeLog : []).map((entry) => {
    if (!entry || typeof entry !== 'object') return entry
    if (String(entry.loggedAt || '').trim() !== targetStamp) return entry
    return {
      ...entry,
      undoneAt,
      ...(opId ? { undoneOpId: opId } : {}),
      updatedAt: nextStamp(nowMs, entry.updatedAt, entry.loggedAt),
    }
  })
}

/**
 * Summarize realized PnL before and after undoing `batchLoggedAt`, tracking missing/unknown
 * realized sales explicitly so unknown PnL is never silently treated as 0 (M02).
 * @param {any[]} tradeLog
 * @param {string} batchLoggedAt
 */
export function summarizeRealizedPnlForUndo(tradeLog, batchLoggedAt) {
  const targetStamp = String(batchLoggedAt || '').trim()
  const active = filterActiveTradeLog(tradeLog)
  let currentSalesCount = 0
  let currentKnownCount = 0
  let currentKnownSum = 0
  let batchSalesCount = 0
  let batchKnownCount = 0
  let batchKnownSum = 0

  for (const entry of active) {
    const action = String(entry?.action || '')
      .trim()
      .toUpperCase()
    const isSell = action === 'SELL' || action === '賣出' || action === '賣'
    if (!isSell) continue
    const realized = parseOptionalFinite(entry?.realized)
    const inBatch = targetStamp && String(entry?.loggedAt || '').trim() === targetStamp
    currentSalesCount += 1
    if (inBatch) batchSalesCount += 1
    if (realized != null) {
      currentKnownCount += 1
      currentKnownSum += realized
      if (inBatch) {
        batchKnownCount += 1
        batchKnownSum += realized
      }
    }
  }

  const currentMissingCount = currentSalesCount - currentKnownCount
  const batchMissingCount = batchSalesCount - batchKnownCount
  const restoredSalesCount = currentSalesCount - batchSalesCount
  const restoredKnownCount = currentKnownCount - batchKnownCount
  const restoredMissingCount = currentMissingCount - batchMissingCount
  const restoredKnownSum = currentKnownSum - batchKnownSum

  const round2 = (value) => Math.round(value * 100) / 100
  const currentKnownTotal = currentKnownCount > 0 ? round2(currentKnownSum) : null
  const restoredKnownTotal = restoredKnownCount > 0 ? round2(restoredKnownSum) : null
  const realizedDelta =
    batchKnownCount > 0
      ? round2(restoredKnownSum - currentKnownSum)
      : batchSalesCount > 0
        ? null
        : 0

  return {
    currentKnownTotal,
    restoredKnownTotal,
    realizedDelta,
    currentSalesCount,
    currentKnownCount,
    currentMissingCount,
    batchSalesCount,
    batchKnownCount,
    batchMissingCount,
    restoredSalesCount,
    restoredKnownCount,
    restoredMissingCount,
  }
}

/**
 * Compute per-stock changes between current holdings and restored holdings for preview.
 * @param {any[]} currentHoldings
 * @param {any[]} restoredHoldings
 */
export function buildUndoHoldingChanges(currentHoldings, restoredHoldings) {
  /** @type {Map<string, any>} */
  const currentMap = new Map()
  for (const row of Array.isArray(currentHoldings) ? currentHoldings : []) {
    const code = normalizeCodeKey(row?.code)
    if (!code) continue
    currentMap.set(code, row)
  }
  /** @type {Map<string, any>} */
  const restoredMap = new Map()
  for (const row of Array.isArray(restoredHoldings) ? restoredHoldings : []) {
    const code = normalizeCodeKey(row?.code)
    if (!code) continue
    restoredMap.set(code, row)
  }

  const codes = Array.from(new Set([...currentMap.keys(), ...restoredMap.keys()])).sort()
  const changes = []
  for (const code of codes) {
    const cur = currentMap.get(code)
    const next = restoredMap.get(code)
    const beforeQty = parseOptionalFinite(cur?.qty) ?? 0
    const afterQty = parseOptionalFinite(next?.qty) ?? 0
    const beforeCost = cur ? parseOptionalFinite(cur.cost) : null
    const afterCost = next ? parseOptionalFinite(next.cost) : null
    if (beforeQty === afterQty && beforeCost === afterCost) continue
    changes.push({
      code,
      name: String(next?.name || cur?.name || code).trim() || code,
      beforeQty,
      afterQty,
      beforeCost,
      afterCost,
    })
  }
  return changes
}

/**
 * Allowlist-only preview sanitizer for aggregate-only (`insider-compressed`) portfolios.
 * Guarantees zero per-stock codes, names, quantities, or costs leave the host.
 * @param {any} preview
 */
export function sanitizeUndoPreviewForAggregateOnly(preview) {
  if (!preview || typeof preview !== 'object') return null
  return {
    batchTradeCount: parseOptionalFinite(preview.batchTradeCount) ?? 0,
    batchLoggedAt: String(preview.batchLoggedAt || ''),
    batchDate: String(preview.batchDate || ''),
    currentRealizedPnl: parseOptionalFinite(preview.currentRealizedPnl),
    restoredRealizedPnl: parseOptionalFinite(preview.restoredRealizedPnl),
    realizedDelta: parseOptionalFinite(preview.realizedDelta),
    currentSalesCount: parseOptionalFinite(preview.currentSalesCount) ?? 0,
    currentKnownCount: parseOptionalFinite(preview.currentKnownCount) ?? 0,
    currentMissingCount: parseOptionalFinite(preview.currentMissingCount) ?? 0,
    batchSalesCount: parseOptionalFinite(preview.batchSalesCount) ?? 0,
    batchKnownCount: parseOptionalFinite(preview.batchKnownCount) ?? 0,
    batchMissingCount: parseOptionalFinite(preview.batchMissingCount) ?? 0,
    restoredSalesCount: parseOptionalFinite(preview.restoredSalesCount) ?? 0,
    restoredKnownCount: parseOptionalFinite(preview.restoredKnownCount) ?? 0,
    restoredMissingCount: parseOptionalFinite(preview.restoredMissingCount) ?? 0,
  }
}

/**
 * Allowlist-only response redactor for aggregate-only (`insider-compressed`) portfolios.
 * Strips `holdings`, `lists`, `changes`, and any per-stock fields unconditionally.
 * @param {Record<string, any>} payload
 */
export function redactUndoPayloadForAggregateOnly(payload) {
  if (!payload || typeof payload !== 'object') return payload
  /** @type {Record<string, any>} */
  const safe = {
    ok: payload.ok === true,
    aggregateOnly: true,
  }
  for (const key of [
    'status',
    'portfolioId',
    'operationId',
    'replayed',
    'hasBatch',
    'canUndo',
    'alreadyUndone',
    'code',
    'reason',
    'message',
    'batchLoggedAt',
    'undoneLoggedAt',
    'undoneAt',
    'holdingsVersion',
    'listsVersion',
  ]) {
    if (Object.prototype.hasOwnProperty.call(payload, key) && payload[key] !== undefined) {
      safe[key] = payload[key]
    }
  }
  if (payload.preview && typeof payload.preview === 'object') {
    safe.preview = sanitizeUndoPreviewForAggregateOnly(payload.preview)
  }
  if (payload.summary && typeof payload.summary === 'object') {
    safe.summary = sanitizeUndoPreviewForAggregateOnly(payload.summary)
  }
  return safe
}

/**
 * Pure evaluation of whether the latest batch in `tradeLog` can be undone right now.
 * @param {{
 *   tradeLog?: any[],
 *   holdings?: any[],
 *   auditEntries?: any[],
 *   aggregateOnly?: boolean,
 * }} [params]
 */
export function evaluateLatestBatchUndo({
  tradeLog = [],
  holdings = [],
  auditEntries = [],
  aggregateOnly = false,
} = {}) {
  const safeTradeLog = Array.isArray(tradeLog) ? tradeLog : []
  const batch = findLatestTradeBatch(safeTradeLog)
  if (!batch) {
    return {
      hasBatch: false,
      batch: null,
      canUndo: false,
      alreadyUndone: false,
      code: 'no_batch',
      reason: '目前沒有可復原的批次紀錄',
      matchedAudit: null,
      restoredHoldings: null,
      preview: null,
    }
  }

  const { audit, alreadyUndoneInAudit } = findAuditRecordForBatch(
    auditEntries,
    batch.loggedAt,
    batch.entries
  )
  const alreadyUndone = batch.alreadyUndone || alreadyUndoneInAudit

  if (alreadyUndone) {
    return {
      hasBatch: true,
      batch,
      canUndo: false,
      alreadyUndone: true,
      code: 'already_undone',
      reason: '這一批已經復原過了',
      matchedAudit: audit,
      restoredHoldings: null,
      preview: null,
    }
  }

  const newestAudit = findNewestAuditBatchLoggedAt(auditEntries)
  if (newestAudit && newestAudit.epochMs > batch.epochMs) {
    return {
      hasBatch: true,
      batch,
      canUndo: false,
      alreadyUndone: false,
      code: 'newer_batch_in_audit',
      reason: '後台已經有更新的一批成交，請先重新同步日誌再確認',
      matchedAudit: audit,
      restoredHoldings: null,
      preview: null,
    }
  }

  if (!audit || !Array.isArray(audit?.before?.holdings) || !Array.isArray(audit?.after?.holdings)) {
    return {
      hasBatch: true,
      batch,
      canUndo: false,
      alreadyUndone: false,
      code: 'missing_audit',
      reason: '這一批沒有存到套用前的持股',
      matchedAudit: null,
      restoredHoldings: null,
      preview: null,
    }
  }

  const currentCheck = validateHoldingsSnapshotRows(holdings)
  if (!currentCheck.ok) {
    return {
      hasBatch: true,
      batch,
      canUndo: false,
      alreadyUndone: false,
      code: currentCheck.code,
      reason: currentCheck.reason,
      matchedAudit: audit,
      restoredHoldings: null,
      preview: null,
    }
  }

  const beforeCheck = validateHoldingsSnapshotRows(audit.before.holdings)
  if (!beforeCheck.ok) {
    return {
      hasBatch: true,
      batch,
      canUndo: false,
      alreadyUndone: false,
      code: beforeCheck.code,
      reason: beforeCheck.reason,
      matchedAudit: audit,
      restoredHoldings: null,
      preview: null,
    }
  }

  const afterCheck = validateHoldingsSnapshotRows(audit.after.holdings)
  if (!afterCheck.ok) {
    return {
      hasBatch: true,
      batch,
      canUndo: false,
      alreadyUndone: false,
      code: afterCheck.code,
      reason: afterCheck.reason,
      matchedAudit: audit,
      restoredHoldings: null,
      preview: null,
    }
  }

  if (!doesHoldingsMatchAuditAfter(holdings, audit.after.holdings)) {
    return {
      hasBatch: true,
      batch,
      canUndo: false,
      alreadyUndone: false,
      code: 'holdings_mismatch',
      reason:
        '現在的持股和這批套用後不一樣（可能中間改過成本、記過別批，或另一台寫過），不能直接復原',
      matchedAudit: audit,
      restoredHoldings: null,
      preview: null,
    }
  }

  const restoredHoldings = restoreHoldingsFromAuditBefore(holdings, audit.before.holdings)
  const realized = summarizeRealizedPnlForUndo(safeTradeLog, batch.loggedAt)
  const basePreview = {
    batchTradeCount: batch.entries.length,
    batchLoggedAt: batch.loggedAt,
    batchDate: String(batch.entries[0]?.date || ''),
    currentRealizedPnl: realized.currentKnownTotal,
    restoredRealizedPnl: realized.restoredKnownTotal,
    realizedDelta: realized.realizedDelta,
    currentSalesCount: realized.currentSalesCount,
    currentKnownCount: realized.currentKnownCount,
    currentMissingCount: realized.currentMissingCount,
    batchSalesCount: realized.batchSalesCount,
    batchKnownCount: realized.batchKnownCount,
    batchMissingCount: realized.batchMissingCount,
    restoredSalesCount: realized.restoredSalesCount,
    restoredKnownCount: realized.restoredKnownCount,
    restoredMissingCount: realized.restoredMissingCount,
  }

  return {
    hasBatch: true,
    batch,
    canUndo: true,
    alreadyUndone: false,
    code: '',
    reason: '',
    matchedAudit: audit,
    restoredHoldings,
    preview: aggregateOnly
      ? sanitizeUndoPreviewForAggregateOnly(basePreview)
      : {
          ...basePreview,
          changes: buildUndoHoldingChanges(holdings, restoredHoldings),
        },
  }
}
