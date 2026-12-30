// @ts-check
/** Client-side last-batch trade undo mirroring `persistTradeApply` (sync commit before await). */
import { API_ENDPOINTS } from './apiEndpoints.js'
import { isInvalidQtyLike } from './holdingDisplayMetrics.js'
import { normalizeHoldingRow } from './holdings.js'
import { readHoldingsSyncMeta, requestImmediateHoldingsCloudSave } from './holdingsSync.js'
import { parseFormattedNumber } from './numericUtils.js'
import { isHostSyncedPortfolio } from './portfolioListsLocal.js'
import { isUndoneTradeRow, nextStamp, tradeKey } from './portfolioListsMerge.js'
import { requestPortfolioListsSync } from './portfolioListsSync.js'
import { isSeedFallbackReference, isUnverifiedBuiltInHoldings } from './portfolioUtils.js'
import {
  persistTradeApplyStorage,
  postTradeAudit,
  stripSeedFallbackFlag,
  TRADE_AUDIT_TIMEOUT_MS,
} from './tradeApply.js'
import { filterActiveAuditEntries, removeCachedAuditBatch } from './tradeAuditCache.js'

export const UNDO_AUDIT_READ_ERROR = '讀不到這批的紀錄，先不能復原，等一下再試'
const codeKey = (v) => `${v ?? ''}`.toUpperCase().trim()
const stampOf = (v) => (typeof v === 'string' ? v.trim() : '')
const epochOf = (v) => (stampOf(v) ? Date.parse(stampOf(v)) : NaN)
const numOf = (v) =>
  v == null || v === '' ? null : ((n) => (Number.isFinite(n) ? n : null))(parseFormattedNumber(v))
const isRowObj = (v) => Boolean(v && typeof v === 'object')
const isRowArr = (v) => Array.isArray(v) && v.every(isRowObj)
const appendedOf = (r) =>
  Array.isArray(r?.after?.appendedTradeLogEntries) ? r.after.appendedTradeLogEntries : []
const batchSig = (list) => list.map(tradeKey).sort().join('\n')
const undoErr = (msg, code, status = 409) =>
  Object.assign(new Error(msg), { status, code, publicMessage: msg, applied: false })
const chg = (r, c, bq, aq, bc, ac) => {
  const code = String(r?.code || c)
  return {
    code,
    name: String(r?.name || code),
    beforeQty: bq,
    afterQty: aq,
    beforeCost: bc,
    afterCost: ac,
  }
}

export function findLatestUndoableBatch(tradeLog) {
  let best = '',
    bestEp = -Infinity,
    entries = []
  for (const r of Array.isArray(tradeLog) ? tradeLog : []) {
    if (!r || typeof r !== 'object' || isUndoneTradeRow(r)) continue
    const s = stampOf(r.loggedAt),
      ep = epochOf(s)
    if (ep > bestEp || (ep === bestEp && s > best)) [bestEp, best, entries] = [ep, s, [r]]
    else if (s && s === best) entries.push(r)
  }
  const batchDate = stampOf(entries[0]?.date || entries[0]?.tradeDate)
  return best ? { batchLoggedAt: best, batchDate, entries } : null
}

/** Rule 四 / B04: touched codes must appear at most once per snapshot; 0-share rows count. */
export const findDuplicateTouchedCode = (codes, ...lists) =>
  codes.find((c) => lists.some((rows) => rows.filter((r) => codeKey(r?.code) === c).length > 1)) ||
  null

function exactQtyCost(row) {
  if (!row || isInvalidQtyLike(row)) return null
  const qty = numOf(row.qty)
  if (qty == null || qty < 0) return null
  if (row.cost === undefined || row.cost === null || row.cost === '') return { qty, cost: null }
  const cost = numOf(row.cost)
  return cost == null ? null : { qty, cost }
}

/** Rule 四: exact qty & cost match for touched codes only; untouched codes untouched. */
export function doesTouchedHoldingsMatchAuditAfter(codes, curRows, afterRows) {
  for (const code of codes) {
    const cr = curRows.find((r) => codeKey(r?.code) === code) || null
    const ar = afterRows.find((r) => codeKey(r?.code) === code) || null
    if (!cr && !ar) continue
    const cur = exactQtyCost(cr),
      after = exactQtyCost(ar)
    if (!cur || !after || cur.qty !== after.qty || cur.cost !== after.cost) return false
  }
  return true
}

function restoreTouchedHoldings(codes, curRows, beforeRows, afterRows) {
  const touched = new Set(codes)
  const mapOf = (rows) =>
    new Map(rows.filter((r) => touched.has(codeKey(r?.code))).map((r) => [codeKey(r.code), r]))
  const beforeMap = mapOf(beforeRows),
    afterMap = mapOf(afterRows)
  const nextHoldings = [],
    seen = new Set(),
    changes = []
  for (const row of curRows) {
    const k = codeKey(row?.code)
    if (!touched.has(k)) {
      nextHoldings.push(row)
      continue
    }
    seen.add(k)
    const prev = beforeMap.get(k) || null
    if (!prev) {
      changes.push(chg(row, k, numOf(row.qty) ?? 0, 0, numOf(row.cost), null))
      continue
    }
    const qty = numOf(prev.qty) ?? 0,
      cost = numOf(prev.cost)
    const curP = numOf(row.price),
      afterP = numOf(afterMap.get(k)?.price),
      prevP = numOf(prev.price)
    const price =
      curP != null && afterP != null && curP === afterP ? (prevP ?? null) : (curP ?? prevP ?? null)
    nextHoldings.push(
      normalizeHoldingRow({ ...row, qty, cost, price }, price) || { ...row, qty, cost, price }
    )
    changes.push(chg(row, k, numOf(row.qty) ?? 0, qty, numOf(row.cost), cost))
  }
  for (const code of codes) {
    const prev = !seen.has(code) ? beforeMap.get(code) : null
    if (!prev) continue
    const cloned = structuredClone(prev)
    nextHoldings.push(normalizeHoldingRow(cloned, numOf(prev.price)) || cloned)
    changes.push(chg(prev, code, 0, numOf(prev.qty) ?? 0, null, numOf(prev.cost)))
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

export function evaluateTradeBatchUndo(opts = {}) {
  const {
    portfolioId = '',
    holdings = [],
    holdingsConfirmed,
    tradeLog = [],
    auditEntries = [],
  } = opts
  const fail = (code, reason) => ({ ok: false, code, reason })
  const meta =
    opts.syncMeta !== undefined
      ? opts.syncMeta
      : portfolioId
        ? readHoldingsSyncMeta(portfolioId)
        : null
  if (
    holdingsConfirmed === false ||
    isSeedFallbackReference(holdings) ||
    isUnverifiedBuiltInHoldings(portfolioId, holdings, meta)
  )
    return fail('holdings_not_ready', '持股還沒讀到，先不能復原')
  if (meta?.conflict)
    return fail('holdings_sync_conflict', '持股目前正在兩邊不一樣的狀態，請先解決同步衝突再復原')
  const batch = findLatestUndoableBatch(tradeLog)
  if (!batch) return fail('no_batch', '目前沒有可以復原的成交批次')
  const active = filterActiveAuditEntries(auditEntries).filter((r) => r?.action === 'trade.confirm')
  const undoneInLog = new Set(
    (Array.isArray(tradeLog) ? tradeLog : [])
      .filter((r) => isUndoneTradeRow(r) && stampOf(r?.loggedAt))
      .map((r) => stampOf(r.loggedAt))
  )
  const ep0 = epochOf(batch.batchLoggedAt)
  if (
    active.some((r) =>
      appendedOf(r).some(
        (e) => epochOf(e?.loggedAt) > ep0 && !undoneInLog.has(stampOf(e?.loggedAt))
      )
    )
  )
    return fail('newer_batch_exists', '後面已經記過別批成交，不能跳過復原這一批')
  const rec =
    active.find(
      (r) =>
        isRowArr(r?.before?.holdings) &&
        isRowArr(r?.after?.holdings) &&
        appendedOf(r).some((e) => stampOf(e?.loggedAt) === batch.batchLoggedAt)
    ) || null
  if (!rec) return fail('missing_audit', '稽核紀錄找不到這一批成交的快照，無法復原')
  const recEntries = appendedOf(rec).filter((e) => stampOf(e?.loggedAt) === batch.batchLoggedAt)
  if (
    recEntries.length !== batch.entries.length ||
    batchSig(recEntries) !== batchSig(batch.entries)
  )
    return fail('incomplete_batch', '這一批的紀錄不完整，不能復原')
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
    ...restoreTouchedHoldings(codes, cur, before, after),
  }
}

export async function fetchTradeAuditForUndo({ portfolioId, fetchImpl = fetch, limit = 240 }) {
  if (typeof fetchImpl !== 'function') return { ok: false, message: UNDO_AUDIT_READ_ERROR }
  try {
    const q = `portfolioId=${encodeURIComponent(portfolioId)}&limit=${encodeURIComponent(limit)}`
    const res = await fetchImpl(`${API_ENDPOINTS.TRADE_AUDIT}?${q}`)
    const payload = res?.ok ? await res.json().catch(() => null) : null
    return Array.isArray(payload?.entries)
      ? { ok: true, entries: payload.entries }
      : { ok: false, message: UNDO_AUDIT_READ_ERROR }
  } catch {
    return { ok: false, message: UNDO_AUDIT_READ_ERROR }
  }
}

export async function persistTradeUndo(opts = {}) {
  const pid = String(opts.portfolioId || '').trim()
  if (!pid) throw undoErr('不知道要復原哪個組合', 'trade_portfolio_id_required', 400)
  const ev = evaluateTradeBatchUndo({ ...opts, portfolioId: pid })
  if (!ev.ok) throw undoErr(ev.reason, ev.code)
  if (opts.expectedBatchLoggedAt && ev.batchLoggedAt !== stampOf(opts.expectedBatchLoggedAt))
    throw undoErr('最新批次已變動，請重新開啟復原預覽', 'batch_changed')

  // Synchronous commit block (zero `await` before storage + state updates).
  const parsedNow = opts.now instanceof Date ? opts.now : new Date(opts.now || Date.now())
  const undoneAt = Number.isNaN(parsedNow.getTime())
    ? new Date().toISOString()
    : parsedNow.toISOString()
  const beforeH = Array.isArray(opts.holdings) ? opts.holdings : []
  const beforeL = Array.isArray(opts.tradeLog) ? opts.tradeLog : []
  const nextHoldings = stripSeedFallbackFlag(ev.nextHoldings)
  const persistedTradeLog = persistTradeApplyStorage({
    portfolioId: pid,
    holdings: nextHoldings,
    tradeLog: markTradeBatchUndone(beforeL, ev.batchLoggedAt, undoneAt),
  })
  requestImmediateHoldingsCloudSave(pid)
  if (isHostSyncedPortfolio(pid)) requestPortfolioListsSync({ immediate: true })
  removeCachedAuditBatch(pid, ev.batchLoggedAt)
  opts.setHoldings?.(nextHoldings)
  opts.setTradeLog?.(persistedTradeLog)
  const rawAck = !Number.isNaN(epochOf(opts.disclaimerAckedAt))
    ? opts.disclaimerAckedAt
    : ev.auditRecord?.disclaimerAckedAt
  const payload = {
    portfolioId: pid,
    action: 'trade.undo',
    ts: undoneAt,
    disclaimerAckedAt: !Number.isNaN(epochOf(rawAck)) ? rawAck : '',
    before: { holdings: beforeH, tradeLogCount: beforeL.length },
    after: {
      holdings: nextHoldings,
      tradeLogCount: persistedTradeLog.length,
      targetBatchLoggedAt: ev.batchLoggedAt,
      undoneTradeIds: ev.entries.map((e) => e?.id).filter(Boolean),
    },
  }
  const { auditSaved, auditTimedOut } = await postTradeAudit(payload, {
    fetchImpl: opts.fetchImpl ?? fetch,
    timeoutMs: opts.auditTimeoutMs ?? TRADE_AUDIT_TIMEOUT_MS,
  })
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
