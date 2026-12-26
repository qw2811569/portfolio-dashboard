// @ts-check
/**
 * Last-batch trade undo logic, active-log filtering, and CAS execution.
 *
 * Design invariants:
 * - Never deletes any row from `tradeLog` (avoids host `assertNoUnexpectedDataLoss` rejection).
 * - Never mutates any of the 7 `tradeKey` identity fields (`id`, `date`, `time`, `action`, `code`, `qty`, `price`).
 * - Marks undone rows with `undoneAt` and monotonic `updatedAt` via `nextStamp` so LWW merge keeps the mark.
 * - Compares holdings strictly on `{ code, qty, cost }` so market-price updates do not block undo.
 * - Restores only `qty` and `cost` on continuing holdings (preserving stop-loss alert, targetPrice, type, price),
 *   re-inserts sold-out holdings from `audit.before.holdings`, and drops positions newly opened by the batch.
 * - Writes `action: 'trade.undo'` to trade-audit instead of appending a pseudo-trade row to `tradeLog`.
 */
import { PORTFOLIO_ALIAS_TO_SUFFIX } from '../constants.js'
import { API_ENDPOINTS } from './apiEndpoints.js'
import { isInvalidQtyLike } from './holdingDisplayMetrics.js'
import { calculateHoldingReturnPct, calculateHoldingUnrealizedPnl } from './holdingMath.js'
import {
  fetchCloudHoldingsSnapshot,
  readHoldingsSyncMeta,
  saveVersionedHoldings,
} from './holdingsSync.js'
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'
import { isHostSyncedPortfolio, readMeLists } from './portfolioListsLocal.js'
import { EMPTY_PORTFOLIO_LISTS, mergeLists, nextStamp } from './portfolioListsMerge.js'
import { requestPortfolioListsSync, syncMePortfolioListsOnce } from './portfolioListsSync.js'
import { pfKey } from './portfolioUtils.js'
import { normalizeTradeAction } from './tradeParseUtils.js'

const UNDO_AUDIT_TIMEOUT_MS = 10_000

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function round4(value) {
  const num = parseFormattedNumber(value)
  if (num == null || !Number.isFinite(num)) return null
  return Math.round(num * 10000) / 10000
}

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
function isValidIsoTimestamp(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  return !Number.isNaN(Date.parse(trimmed))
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
 * Shared filter for every consumer that reads `tradeLog` for calculations, duplicate checks,
 * annualized return, weekly reports, stock identity collection, or last-upload summaries.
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
 * Holdings signature matching ONLY `{ code, qty, cost }` (ignoring market price, value, pnl,
 * alert, targetPrice, type). Returns `null` if input is not an array or contains invalid qty rows
 * so callers fail closed.
 * @param {unknown} rows
 * @returns {string | null}
 */
export function computeHoldingsUndoSignature(rows) {
  if (!Array.isArray(rows)) return null
  const normalized = []
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    if (isInvalidQtyLike(row)) return null
    const code = normalizeCodeKey(row.code)
    if (!code) continue
    const qty = parseFormattedNumber(row.qty)
    if (qty == null || !Number.isFinite(qty)) return null
    if (qty <= 0) continue
    const cost = round4(row.cost)
    normalized.push({ code, qty: round4(qty) ?? qty, cost })
  }
  normalized.sort((a, b) => {
    if (a.code !== b.code) return a.code.localeCompare(b.code)
    if (a.qty !== b.qty) return a.qty - b.qty
    return (a.cost ?? -Infinity) - (b.cost ?? -Infinity)
  })
  return JSON.stringify(normalized)
}

/**
 * Compare current holdings against `audit.after.holdings` strictly on `{ code, qty, cost }`.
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
 * @param {unknown} tradeLog
 * @returns {{ loggedAt: string, entries: any[], alreadyUndone: boolean } | null}
 */
export function findLatestTradeBatch(tradeLog) {
  if (!Array.isArray(tradeLog)) return null
  let topLoggedAt = ''
  for (const entry of tradeLog) {
    const stamp = entry?.loggedAt
    if (isValidIsoTimestamp(stamp) && stamp > topLoggedAt) {
      topLoggedAt = stamp.trim()
    }
  }
  if (!topLoggedAt) return null
  const entries = tradeLog.filter((entry) => String(entry?.loggedAt || '').trim() === topLoggedAt)
  if (entries.length === 0) return null
  const alreadyUndone = entries.every(isUndoneTradeEntry)
  return { loggedAt: topLoggedAt, entries, alreadyUndone }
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
  const qty = parseFormattedNumber(entry?.qty) ?? ''
  const price = parseFormattedNumber(entry?.price) ?? ''
  return `${code}|${action}|${qty}|${price}`
}

/**
 * Match a batch's `loggedAt` against `after.appendedTradeLogEntries` in audit records
 * (because `normalizeAuditPayload` strips top-level `appliedAt`).
 * @param {unknown} auditEntries
 * @param {string} batchLoggedAt
 * @param {any[]} batchEntries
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
 * Restore ONLY `qty` and `cost` from `audit.before.holdings` on continuing holdings so
 * post-trade edits to `alert`, `targetPrice`, `targetOrigin`, `type`, `expire`, and latest
 * market `price` are preserved. Rows sold out completely are restored from `before.holdings`;
 * rows newly opened by this batch are removed.
 * @param {any[]} currentHoldings
 * @param {any[]} auditBeforeHoldings
 * @returns {any[]}
 */
export function restoreHoldingsFromAuditBefore(currentHoldings, auditBeforeHoldings) {
  const currentList = Array.isArray(currentHoldings) ? currentHoldings : []
  const beforeList = Array.isArray(auditBeforeHoldings) ? auditBeforeHoldings : []

  /** @type {Map<string, any>} */
  const beforeByCode = new Map()
  for (const row of beforeList) {
    if (!row || typeof row !== 'object') continue
    const code = normalizeCodeKey(row.code)
    const qty = parseFormattedNumber(row.qty)
    if (!code || qty == null || qty <= 0) continue
    if (!beforeByCode.has(code)) beforeByCode.set(code, row)
  }

  /** @type {Set<string>} */
  const seenCurrentCodes = new Set()
  const restored = []

  for (const row of currentList) {
    if (!row || typeof row !== 'object') continue
    const code = normalizeCodeKey(row.code)
    if (!code) continue
    const beforeRow = beforeByCode.get(code)
    if (!beforeRow) {
      // Newly opened by this batch: drop it on undo.
      continue
    }
    seenCurrentCodes.add(code)
    const restoredQty = parseFormattedNumber(beforeRow.qty) ?? 0
    const restoredCost = round4(beforeRow.cost)
    const nextRow = {
      ...row,
      qty: restoredQty,
      cost: restoredCost,
    }
    const price = parseFormattedNumber(row.price)
    if (price != null && price > 0) {
      nextRow.value = Math.round(price * restoredQty * 100) / 100
      if (restoredCost != null) {
        nextRow.pnl = calculateHoldingUnrealizedPnl(price, restoredQty, restoredCost)
        nextRow.pct = calculateHoldingReturnPct(price, restoredCost)
      } else {
        nextRow.pnl = null
        nextRow.pct = null
      }
    }
    restored.push(nextRow)
  }

  // Sold-out positions missing from currentHoldings: restore the saved `before` row.
  for (const [code, beforeRow] of beforeByCode.entries()) {
    if (seenCurrentCodes.has(code)) continue
    restored.push({ ...beforeRow })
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
 * @returns {any[]}
 */
export function markTradeBatchUndone(tradeLog, batchLoggedAt, now = new Date()) {
  const targetStamp = String(batchLoggedAt || '').trim()
  const nowDate = now instanceof Date ? now : new Date(now)
  const nowMs = Number.isNaN(nowDate.getTime()) ? Date.now() : nowDate.getTime()
  const undoneAt = new Date(nowMs).toISOString()

  return (Array.isArray(tradeLog) ? tradeLog : []).map((entry) => {
    if (!entry || typeof entry !== 'object') return entry
    if (String(entry.loggedAt || '').trim() !== targetStamp) return entry
    return {
      ...entry,
      undoneAt,
      updatedAt: nextStamp(nowMs, entry.updatedAt, entry.loggedAt),
    }
  })
}

/**
 * @param {any[]} entries
 * @returns {number}
 */
function sumKnownRealizedPnl(entries) {
  let total = 0
  for (const entry of entries) {
    if (!entry || isUndoneTradeEntry(entry)) continue
    const action =
      normalizeTradeAction(entry.action) ||
      String(entry.action || '')
        .trim()
        .toUpperCase()
    if (action !== '賣出' && action !== 'SELL') continue
    const realized = toNullableNumber(entry.realized)
    if (realized != null) total += realized
  }
  return Math.round(total * 100) / 100
}

/**
 * Build before/after stock change rows for the undo confirmation panel.
 * @param {any[]} currentHoldings
 * @param {any[]} restoredHoldings
 * @returns {Array<{ code: string, name: string, beforeQty: number, afterQty: number, beforeCost: number | null, afterCost: number | null }>}
 */
function buildUndoHoldingChanges(currentHoldings, restoredHoldings) {
  /** @type {Map<string, any>} */
  const curByCode = new Map()
  for (const row of Array.isArray(currentHoldings) ? currentHoldings : []) {
    const code = normalizeCodeKey(row?.code)
    if (code && !curByCode.has(code)) curByCode.set(code, row)
  }
  /** @type {Map<string, any>} */
  const nextByCode = new Map()
  for (const row of Array.isArray(restoredHoldings) ? restoredHoldings : []) {
    const code = normalizeCodeKey(row?.code)
    if (code && !nextByCode.has(code)) nextByCode.set(code, row)
  }
  const codes = Array.from(new Set([...curByCode.keys(), ...nextByCode.keys()])).sort()
  const changes = []
  for (const code of codes) {
    const cur = curByCode.get(code)
    const next = nextByCode.get(code)
    const beforeQty = parseFormattedNumber(cur?.qty) ?? 0
    const afterQty = parseFormattedNumber(next?.qty) ?? 0
    const beforeCost = cur ? round4(cur.cost) : null
    const afterCost = next ? round4(next.cost) : null
    if (beforeQty === afterQty && beforeCost === afterCost) continue
    changes.push({
      code: next?.code || cur?.code || code,
      name: String(next?.name || cur?.name || code).trim(),
      beforeQty,
      afterQty,
      beforeCost,
      afterCost,
    })
  }
  return changes
}

/**
 * Evaluate whether the latest batch in `tradeLog` can be undone right now.
 * @param {{
 *   tradeLog?: any[],
 *   holdings?: any[],
 *   auditEntries?: any[],
 *   auditStatus?: string,
 *   syncMeta?: any,
 *   aggregateOnly?: boolean,
 * }} [params]
 */
export function evaluateLatestBatchUndo({
  tradeLog = [],
  holdings = [],
  auditEntries = [],
  auditStatus = 'ready',
  syncMeta = null,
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
      reason: '這一批已經復原過了',
      matchedAudit: audit,
      restoredHoldings: null,
      preview: null,
    }
  }

  if (auditStatus === 'loading') {
    return {
      hasBatch: true,
      batch,
      canUndo: false,
      alreadyUndone: false,
      reason: '正在核對後台稽核紀錄…',
      matchedAudit: null,
      restoredHoldings: null,
      preview: null,
    }
  }

  if (auditStatus === 'error') {
    return {
      hasBatch: true,
      batch,
      canUndo: false,
      alreadyUndone: false,
      reason: '後台稽核讀不到，沒辦法核對套用前的持股',
      matchedAudit: null,
      restoredHoldings: null,
      preview: null,
    }
  }

  if (syncMeta?.conflict) {
    return {
      hasBatch: true,
      batch,
      canUndo: false,
      alreadyUndone: false,
      reason: '目前有另一台的持股還沒合併完，先處理完同步再復原',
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
      reason: '這一批沒有存到套用前的持股',
      matchedAudit: null,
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
      reason:
        '現在的持股和這批套用後不一樣（可能中間改過成本、記過別批，或另一台寫過），不能直接復原',
      matchedAudit: audit,
      restoredHoldings: null,
      preview: null,
    }
  }

  const restoredHoldings = restoreHoldingsFromAuditBefore(holdings, audit.before.holdings)
  const currentRealizedPnl = sumKnownRealizedPnl(safeTradeLog)
  const markedPreviewLog = markTradeBatchUndone(safeTradeLog, batch.loggedAt)
  const restoredRealizedPnl = sumKnownRealizedPnl(markedPreviewLog)
  const realizedDelta = Math.round((restoredRealizedPnl - currentRealizedPnl) * 100) / 100

  return {
    hasBatch: true,
    batch,
    canUndo: true,
    alreadyUndone: false,
    reason: '',
    matchedAudit: audit,
    restoredHoldings,
    preview: {
      batchTradeCount: batch.entries.length,
      batchLoggedAt: batch.loggedAt,
      batchDate: String(batch.entries[0]?.date || ''),
      currentRealizedPnl,
      restoredRealizedPnl,
      realizedDelta,
      changes: aggregateOnly ? [] : buildUndoHoldingChanges(holdings, restoredHoldings),
    },
  }
}

/**
 * @param {string} portfolioId
 * @param {any[]} holdings
 * @param {any[]} tradeLog
 * @param {Storage | null} [storage]
 * @returns {any[]}
 */
function persistUndoLocally(portfolioId, holdings, tradeLog, storage = null) {
  const target = storage || (typeof window !== 'undefined' ? window.localStorage : null)
  if (!target) return tradeLog
  const holdingsKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
  const tradeLogKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog)
  const nextTradeLog = isHostSyncedPortfolio(portfolioId)
    ? mergeLists(readMeLists(), { ...EMPTY_PORTFOLIO_LISTS, tradeLog }).tradeLog
    : tradeLog
  target.setItem(holdingsKey, JSON.stringify(holdings))
  target.setItem(tradeLogKey, JSON.stringify(nextTradeLog))
  return nextTradeLog
}

/**
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   portfolioId: string,
 *   disclaimerAckedAt: string,
 *   beforeHoldings: any[],
 *   afterHoldings: any[],
 *   beforeTradeLogCount: number,
 *   afterTradeLogCount: number,
 *   targetLoggedAt: string,
 *   undoneEntryIds: any[],
 *   timeoutMs?: number,
 * }} params
 */
async function postUndoAuditEntry({
  fetchImpl,
  portfolioId,
  disclaimerAckedAt,
  beforeHoldings,
  afterHoldings,
  beforeTradeLogCount,
  afterTradeLogCount,
  targetLoggedAt,
  undoneEntryIds,
  timeoutMs = UNDO_AUDIT_TIMEOUT_MS,
}) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 0 }
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timeoutId = null
  try {
    const fetchPromise = fetchImpl(API_ENDPOINTS.TRADE_AUDIT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      ...(controller ? { signal: controller.signal } : {}),
      body: JSON.stringify({
        portfolioId,
        action: 'trade.undo',
        disclaimerAckedAt,
        before: {
          holdings: beforeHoldings,
          tradeLogCount: beforeTradeLogCount,
          targetLoggedAt,
        },
        after: {
          holdings: afterHoldings,
          tradeLogCount: afterTradeLogCount,
          undoneLoggedAt: targetLoggedAt,
          undoneEntryIds,
        },
      }),
    })
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        controller?.abort()
        reject(new Error('trade undo audit timeout'))
      }, timeoutMs)
    })
    const response = /** @type {Response} */ (await Promise.race([fetchPromise, timeoutPromise]))
    return { ok: response?.ok === true, status: response?.status ?? 0 }
  } catch {
    return { ok: false, status: 0 }
  } finally {
    if (timeoutId != null) clearTimeout(timeoutId)
  }
}

/**
 * Lazy audit fetch helper for aggregate-only views so LogPanel avoids component-level try/catch.
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ ok: boolean, entries: any[] }>}
 */
export async function fetchAggregateUndoAuditEntries(url, fetchImpl = globalThis.fetch) {
  if (!url || typeof fetchImpl !== 'function') return { ok: false, entries: [] }
  try {
    const response = await fetchImpl(url)
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) return { ok: false, entries: [] }
    return {
      ok: true,
      entries: Array.isArray(payload?.entries) ? payload.entries : [],
    }
  } catch {
    return { ok: false, entries: [] }
  }
}

/**
 * Execute undo of the latest trade batch through the existing CAS write path
 * (`saveVersionedHoldings` -> `/api/brain` `save-holdings` with `expectedVersion`).
 *
 * Host failure / 409 conflict leaves local holdings and `tradeLog` completely untouched
 * and returns `{ ok: false, ... }` so the UI never claims success.
 *
 * @param {{
 *   portfolioId?: string,
 *   holdings?: any[],
 *   tradeLog?: any[],
 *   auditEntries?: any[],
 *   setHoldings?: ((next: any[]) => void) | null,
 *   setTradeLog?: ((next: any[]) => void) | null,
 *   disclaimerAckedAt?: string,
 *   aggregateOnly?: boolean,
 *   now?: Date,
 *   fetchImpl?: typeof fetch,
 *   storage?: Storage | null,
 * }} [params]
 */
export async function executeTradeBatchUndo({
  portfolioId = '',
  holdings = [],
  tradeLog = [],
  auditEntries = [],
  setHoldings = null,
  setTradeLog = null,
  disclaimerAckedAt = '',
  aggregateOnly = false,
  now = new Date(),
  fetchImpl = globalThis.fetch,
  storage = null,
} = {}) {
  const normalizedPortfolioId = String(portfolioId || '').trim()
  if (!normalizedPortfolioId) {
    return { ok: false, code: 'missing_portfolio', message: '不知道要復原哪個組合' }
  }

  const syncMeta = readHoldingsSyncMeta(normalizedPortfolioId, storage)
  const evaluation = evaluateLatestBatchUndo({
    tradeLog,
    holdings,
    auditEntries,
    auditStatus: 'ready',
    syncMeta,
    aggregateOnly,
  })
  if (
    !evaluation.canUndo ||
    !evaluation.batch ||
    !evaluation.matchedAudit ||
    !evaluation.restoredHoldings
  ) {
    return {
      ok: false,
      code: evaluation.alreadyUndone ? 'already_undone' : 'not_eligible',
      message: evaluation.reason || '目前不能復原這一批',
    }
  }

  const nowDate = now instanceof Date ? now : new Date(now)
  const nowIso = Number.isNaN(nowDate.getTime()) ? new Date().toISOString() : nowDate.toISOString()
  const resolvedDisclaimerAckedAt = isValidIsoTimestamp(disclaimerAckedAt)
    ? new Date(disclaimerAckedAt).toISOString()
    : isValidIsoTimestamp(evaluation.matchedAudit.disclaimerAckedAt)
      ? new Date(evaluation.matchedAudit.disclaimerAckedAt).toISOString()
      : nowIso

  const restoredHoldings = evaluation.restoredHoldings
  const nextTradeLog = markTradeBatchUndone(tradeLog, evaluation.batch.loggedAt, nowDate)
  const undoneEntryIds = evaluation.batch.entries
    .map((entry) => entry?.id)
    .filter((id) => id != null)

  if (isHostSyncedPortfolio(normalizedPortfolioId)) {
    let expectedVersion = syncMeta?.baseVersion ?? null
    if (expectedVersion == null) {
      let cloud
      try {
        cloud = await fetchCloudHoldingsSnapshot({ fetchImpl })
      } catch {
        return {
          ok: false,
          code: 'host_unavailable',
          message: '連不到主機，這一批沒有復原，請稍後再試。',
        }
      }
      if (!doesHoldingsMatchAuditAfter(cloud.holdings, evaluation.matchedAudit.after.holdings)) {
        return {
          ok: false,
          code: 'version_conflict',
          message: '主機上的持股已經變更，這一批沒有復原，請重新整理後再確認。',
        }
      }
      expectedVersion = cloud.version
    }

    const saveResult = await saveVersionedHoldings({
      portfolioId: normalizedPortfolioId,
      holdings: restoredHoldings,
      fetchImpl,
      storage,
      expectedVersionOverride: expectedVersion,
      confirmOverwrite:
        restoredHoldings.length === 0 ||
        (holdings.length > 0 && restoredHoldings.length < holdings.length / 2),
      confirmEmpty: holdings.length === 0,
      rejectOnVersionConflict: true,
      now: nowIso,
    })

    if (saveResult.status === 'version-conflict') {
      return {
        ok: false,
        code: 'version_conflict',
        message: '主機上的持股版本已經變更（可能另一台剛寫過），這一批沒有復原，請重新整理後再試。',
      }
    }
    if (saveResult.status !== 'saved') {
      return {
        ok: false,
        code: 'host_unavailable',
        message: '主機沒有收下復原結果，這一批沒有復原，請確認連線後再試。',
      }
    }

    const persistedTradeLog = persistUndoLocally(
      normalizedPortfolioId,
      restoredHoldings,
      nextTradeLog,
      storage
    )
    setHoldings?.(restoredHoldings)
    setTradeLog?.(persistedTradeLog)

    const auditResult = await postUndoAuditEntry({
      fetchImpl,
      portfolioId: normalizedPortfolioId,
      disclaimerAckedAt: resolvedDisclaimerAckedAt,
      beforeHoldings: holdings,
      afterHoldings: restoredHoldings,
      beforeTradeLogCount: tradeLog.length,
      afterTradeLogCount: persistedTradeLog.length,
      targetLoggedAt: evaluation.batch.loggedAt,
      undoneEntryIds,
    })

    let listsSynced = false
    try {
      const syncResult = await syncMePortfolioListsOnce({ fetchImpl })
      listsSynced = syncResult?.ok === true
    } catch {
      listsSynced = false
    }
    if (!listsSynced) {
      requestPortfolioListsSync({ immediate: true })
    }

    return {
      ok: true,
      restoredHoldings,
      nextTradeLog: persistedTradeLog,
      version: saveResult.meta?.baseVersion ?? null,
      auditSaved: auditResult.ok,
      listsSynced,
      undoneLoggedAt: evaluation.batch.loggedAt,
    }
  }

  // Non-owner portfolio: holdings live locally, audit lives on host.
  const auditResult = await postUndoAuditEntry({
    fetchImpl,
    portfolioId: normalizedPortfolioId,
    disclaimerAckedAt: resolvedDisclaimerAckedAt,
    beforeHoldings: holdings,
    afterHoldings: restoredHoldings,
    beforeTradeLogCount: tradeLog.length,
    afterTradeLogCount: nextTradeLog.length,
    targetLoggedAt: evaluation.batch.loggedAt,
    undoneEntryIds,
  })
  if (!auditResult.ok) {
    return {
      ok: false,
      code: auditResult.status === 409 ? 'version_conflict' : 'host_unavailable',
      message: '主機沒有收下復原紀錄，這一批沒有復原，請稍後再試。',
    }
  }

  const persistedTradeLog = persistUndoLocally(
    normalizedPortfolioId,
    restoredHoldings,
    nextTradeLog,
    storage
  )
  setHoldings?.(restoredHoldings)
  setTradeLog?.(persistedTradeLog)

  return {
    ok: true,
    restoredHoldings,
    nextTradeLog: persistedTradeLog,
    version: null,
    auditSaved: true,
    listsSynced: false,
    undoneLoggedAt: evaluation.batch.loggedAt,
  }
}
