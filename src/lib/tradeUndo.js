// @ts-check
/**
 * Client-side last-batch trade undo mirroring `persistTradeApply`.
 * Validation + localStorage + state commit run synchronously before any await.
 */
import { API_ENDPOINTS } from './apiEndpoints.js'
import { isInvalidQtyLike } from './holdingDisplayMetrics.js'
import { calculateHoldingReturnPct, calculateHoldingUnrealizedPnl } from './holdingMath.js'
import { readHoldingsSyncMeta, requestImmediateHoldingsCloudSave } from './holdingsSync.js'
import { parseFormattedNumber } from './numericUtils.js'
import { isHostSyncedPortfolio } from './portfolioListsLocal.js'
import { isUndoneTradeRow, nextStamp } from './portfolioListsMerge.js'
import { requestPortfolioListsSync } from './portfolioListsSync.js'
import {
  persistTradeApplyStorage,
  stripSeedFallbackFlag,
  TRADE_AUDIT_TIMEOUT_MS,
} from './tradeApply.js'
import {
  collectUndoneBatchLoggedAts,
  filterActiveAuditEntries,
  removeCachedAuditBatch,
} from './tradeAuditCache.js'

export { collectUndoneBatchLoggedAts, filterActiveAuditEntries }
export const UNDO_AUDIT_READ_ERROR = '讀不到這批的紀錄，先不能復原，等一下再試'

const codeKey = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
const stampOf = (v) => (typeof v === 'string' ? v.trim() : '')
const epochOf = (v) => (stampOf(v) ? Date.parse(stampOf(v)) : NaN)
const numOf = (v) => {
  const n = v == null || v === '' ? null : parseFormattedNumber(v)
  return n != null && Number.isFinite(n) ? n : null
}
const isRowArr = (v) => Array.isArray(v) && v.every((r) => r && typeof r === 'object')
const appendedOf = (rec) =>
  Array.isArray(rec?.after?.appendedTradeLogEntries) ? rec.after.appendedTradeLogEntries : []
const undoError = (message, code, status = 409) =>
  Object.assign(new Error(message), { status, code, publicMessage: message, applied: false })
const makeChange = (row, fallbackCode, beforeQty, afterQty, beforeCost, afterCost) => ({
  code: String(row?.code || fallbackCode),
  name: String(row?.name || row?.code || fallbackCode),
  beforeQty,
  afterQty,
  beforeCost,
  afterCost,
})

/** Rule 三: latest non-undone batch grouped by valid ISO `loggedAt`. */
export function findLatestUndoableBatch(tradeLog) {
  if (!Array.isArray(tradeLog)) return null
  let best = ''
  let bestEp = -Infinity
  for (const r of tradeLog) {
    if (!r || typeof r !== 'object' || isUndoneTradeRow(r)) continue
    const s = stampOf(r.loggedAt)
    const ep = epochOf(s)
    if (!Number.isNaN(ep) && (ep > bestEp || (ep === bestEp && s > best))) [bestEp, best] = [ep, s]
  }
  if (!best) return null
  const entries = tradeLog.filter(
    (r) => r && typeof r === 'object' && !isUndoneTradeRow(r) && stampOf(r.loggedAt) === best
  )
  return {
    batchLoggedAt: best,
    batchDate: String(entries[0]?.date || entries[0]?.tradeDate || '').trim(),
    entries,
  }
}

/** Rule 四 / B04: touched codes must appear at most once per snapshot; 0-share rows count. */
export function findDuplicateTouchedCode(
  touchedCodes,
  currentHoldings,
  beforeHoldings,
  afterHoldings
) {
  for (const code of touchedCodes) {
    for (const rows of [currentHoldings, beforeHoldings, afterHoldings]) {
      let count = 0
      for (const row of rows) if (codeKey(row?.code) === code && ++count > 1) return code
    }
  }
  return null
}

function exactQtyCost(row) {
  if (!row || isInvalidQtyLike(row)) return null
  const qty = numOf(row.qty)
  if (qty == null || qty < 0) return null
  if (row.cost === undefined || row.cost === null || row.cost === '') return { qty, cost: null }
  const cost = numOf(row.cost)
  return cost == null ? null : { qty, cost }
}

/** Rule 四: exact qty & cost match for touched codes only; untouched codes untouched. */
export function doesTouchedHoldingsMatchAuditAfter(touchedCodes, currentHoldings, afterHoldings) {
  for (const code of touchedCodes) {
    const curRow = currentHoldings.find((r) => codeKey(r?.code) === code) || null
    const afterRow = afterHoldings.find((r) => codeKey(r?.code) === code) || null
    if (!curRow && !afterRow) continue
    const cur = exactQtyCost(curRow)
    const after = exactQtyCost(afterRow)
    if (!cur || !after || cur.qty !== after.qty || cur.cost !== after.cost) return false
  }
  return true
}

function restoreTouchedHoldings(touchedCodes, currentHoldings, beforeHoldings) {
  const touched = new Set(touchedCodes)
  const beforeMap = new Map(
    beforeHoldings.filter((r) => touched.has(codeKey(r?.code))).map((r) => [codeKey(r.code), r])
  )
  const nextHoldings = []
  const seen = new Set()
  const changes = []
  for (const row of currentHoldings) {
    const k = codeKey(row?.code)
    if (!touched.has(k)) {
      nextHoldings.push(row)
      continue
    }
    seen.add(k)
    const prev = beforeMap.get(k) || null
    if (!prev) {
      changes.push(makeChange(row, k, numOf(row.qty) ?? 0, 0, numOf(row.cost), null))
      continue
    }
    const qty = numOf(prev.qty) ?? 0
    const cost = numOf(prev.cost)
    const price = numOf(row.price) ?? numOf(prev.price)
    const value = qty > 0 && price != null ? qty * price : qty === 0 ? 0 : row.value
    const pnl =
      price != null && cost != null ? calculateHoldingUnrealizedPnl(price, qty, cost) : null
    const pct =
      price != null && cost != null && cost > 0 ? calculateHoldingReturnPct(price, qty, cost) : null
    nextHoldings.push({ ...row, qty, cost, value, pnl, pct })
    changes.push(makeChange(row, k, numOf(row.qty) ?? 0, qty, numOf(row.cost), cost))
  }
  for (const code of touchedCodes) {
    const prev = !seen.has(code) ? beforeMap.get(code) : null
    if (!prev) continue
    nextHoldings.push(
      typeof structuredClone === 'function'
        ? structuredClone(prev)
        : JSON.parse(JSON.stringify(prev))
    )
    changes.push(makeChange(prev, code, 0, numOf(prev.qty) ?? 0, null, numOf(prev.cost)))
  }
  return { nextHoldings, changes }
}

/** Rule 七: keep every row and original field intact; only add `undoneAt` + `updatedAt`. */
export function markTradeBatchUndone(tradeLog, batchLoggedAt, undoneAt) {
  const target = stampOf(batchLoggedAt)
  return (Array.isArray(tradeLog) ? tradeLog : []).map((r) =>
    !r || typeof r !== 'object' || isUndoneTradeRow(r) || stampOf(r.loggedAt) !== target
      ? r
      : { ...r, undoneAt, updatedAt: nextStamp(epochOf(undoneAt), r.updatedAt, undoneAt) }
  )
}

export function evaluateTradeBatchUndo({
  portfolioId = '',
  holdings = [],
  tradeLog = [],
  auditEntries = [],
  syncMeta,
} = {}) {
  const fail = (code, reason) => ({ ok: false, code, reason })
  const meta =
    syncMeta !== undefined ? syncMeta : portfolioId ? readHoldingsSyncMeta(portfolioId) : null
  if (meta?.conflict)
    return fail('holdings_sync_conflict', '持股目前正在兩邊不一樣的狀態，請先解決同步衝突再復原')
  const batch = findLatestUndoableBatch(tradeLog)
  if (!batch) return fail('no_batch', '目前沒有可以復原的成交批次')
  const active = filterActiveAuditEntries(auditEntries).filter((r) => r?.action === 'trade.confirm')
  const ep0 = epochOf(batch.batchLoggedAt)
  if (active.some((r) => appendedOf(r).some((e) => epochOf(e?.loggedAt) > ep0)))
    return fail('newer_batch_exists', '後面已經記過別批成交，不能跳過復原這一批')
  const rec =
    active.find(
      (r) =>
        isRowArr(r?.before?.holdings) &&
        isRowArr(r?.after?.holdings) &&
        appendedOf(r).some((e) => stampOf(e?.loggedAt) === batch.batchLoggedAt)
    ) || null
  if (!rec) return fail('missing_audit', '稽核紀錄找不到這一批成交的快照，無法復原')
  const cur = Array.isArray(holdings) ? holdings : []
  const { holdings: before } = rec.before
  const { holdings: after } = rec.after
  const codes = [...new Set(batch.entries.map((e) => codeKey(e?.code)).filter(Boolean))].sort()
  const dup = findDuplicateTouchedCode(codes, cur, before, after)
  if (dup) return fail('duplicate_holding_code', `${dup} 有多列持股（含 0 股列），沒辦法自動復原`)
  if (!doesTouchedHoldingsMatchAuditAfter(codes, cur, after))
    return fail('holdings_mismatch', '這批碰到的持股股數或成本跟當時記完不一樣，不能復原')
  return {
    ok: true,
    ...batch,
    touchedCodes: codes,
    auditRecord: rec,
    ...restoreTouchedHoldings(codes, cur, before),
  }
}

export async function fetchTradeAuditForUndo({ portfolioId, fetchImpl = fetch, limit = 240 }) {
  if (typeof fetchImpl !== 'function') return { ok: false, message: UNDO_AUDIT_READ_ERROR }
  try {
    const res = await fetchImpl(
      `${API_ENDPOINTS.TRADE_AUDIT}?portfolioId=${encodeURIComponent(portfolioId)}&limit=${encodeURIComponent(String(limit))}`
    )
    const payload = res?.ok ? await res.json().catch(() => null) : null
    return Array.isArray(payload?.entries)
      ? { ok: true, entries: payload.entries }
      : { ok: false, message: UNDO_AUDIT_READ_ERROR }
  } catch {
    return { ok: false, message: UNDO_AUDIT_READ_ERROR }
  }
}

async function postUndoAudit(body, fetchImpl, timeoutMs) {
  if (typeof fetchImpl !== 'function') return { auditSaved: false, auditTimedOut: false }
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null
  let timer = null,
    auditTimedOut = false
  try {
    const req = fetchImpl(API_ENDPOINTS.TRADE_AUDIT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      ...(ctrl ? { signal: ctrl.signal } : {}),
      body: JSON.stringify(body),
    })
    const cap = new Promise((_, rej) => {
      timer = setTimeout(() => {
        auditTimedOut = true
        ctrl?.abort()
        rej(new Error('timeout'))
      }, timeoutMs)
    })
    return { auditSaved: (await Promise.race([req, cap]))?.ok === true, auditTimedOut }
  } catch {
    return { auditSaved: false, auditTimedOut }
  } finally {
    if (timer != null) clearTimeout(timer)
  }
}

export async function persistTradeUndo({
  portfolioId,
  holdings,
  tradeLog,
  auditEntries,
  expectedBatchLoggedAt = '',
  setHoldings,
  setTradeLog,
  disclaimerAckedAt = '',
  now = new Date(),
  syncMeta,
  fetchImpl = fetch,
  auditTimeoutMs = TRADE_AUDIT_TIMEOUT_MS,
}) {
  const pid = String(portfolioId || '').trim()
  if (!pid) throw undoError('不知道要復原哪個組合', 'trade_portfolio_id_required', 400)
  const ev = evaluateTradeBatchUndo({
    portfolioId: pid,
    holdings,
    tradeLog,
    auditEntries,
    syncMeta,
  })
  if (!ev.ok) throw undoError(ev.reason, ev.code)
  if (expectedBatchLoggedAt && ev.batchLoggedAt !== stampOf(expectedBatchLoggedAt))
    throw undoError('最新批次已變動，請重新開啟復原預覽', 'batch_changed')

  // Synchronous commit block (zero `await` before storage + state updates).
  const parsedNow = now instanceof Date ? now : new Date(now || Date.now())
  const undoneAt = Number.isNaN(parsedNow.getTime())
    ? new Date().toISOString()
    : parsedNow.toISOString()
  const beforeHoldings = Array.isArray(holdings) ? holdings : []
  const beforeTradeLog = Array.isArray(tradeLog) ? tradeLog : []
  const nextHoldings = stripSeedFallbackFlag(ev.nextHoldings)
  const nextTradeLog = markTradeBatchUndone(beforeTradeLog, ev.batchLoggedAt, undoneAt)
  const persistedTradeLog = persistTradeApplyStorage({
    portfolioId: pid,
    holdings: nextHoldings,
    tradeLog: nextTradeLog,
  })
  requestImmediateHoldingsCloudSave(pid)
  if (isHostSyncedPortfolio(pid)) requestPortfolioListsSync({ immediate: true })
  removeCachedAuditBatch(pid, ev.batchLoggedAt)
  setHoldings?.(nextHoldings)
  setTradeLog?.(persistedTradeLog)

  const ack = !Number.isNaN(epochOf(disclaimerAckedAt))
    ? disclaimerAckedAt
    : !Number.isNaN(epochOf(ev.auditRecord?.disclaimerAckedAt))
      ? ev.auditRecord.disclaimerAckedAt
      : undoneAt
  const { auditSaved, auditTimedOut } = await postUndoAudit(
    {
      portfolioId: pid,
      action: 'trade.undo',
      ts: undoneAt,
      disclaimerAckedAt: ack,
      before: { holdings: beforeHoldings, tradeLogCount: beforeTradeLog.length },
      after: {
        holdings: nextHoldings,
        tradeLogCount: persistedTradeLog.length,
        targetBatchLoggedAt: ev.batchLoggedAt,
        undoneTradeIds: ev.entries.map((e) => e?.id).filter(Boolean),
      },
    },
    fetchImpl,
    auditTimeoutMs
  )
  return {
    applied: true,
    batchLoggedAt: ev.batchLoggedAt,
    undoneCount: ev.entries.length,
    after: nextHoldings,
    nextTradeLog: persistedTradeLog,
    undoneAt,
    auditSaved,
    auditTimedOut,
  }
}
