// @ts-check
/**
 * Client-side last-batch trade undo mirroring `persistTradeApply`.
 * Validation, localStorage writes, and state updates run synchronously before any await.
 */
import { API_ENDPOINTS } from './apiEndpoints.js'
import { isInvalidQtyLike } from './holdingDisplayMetrics.js'
import { normalizeHoldingRow } from './holdings.js'
import {
  fetchCloudHoldingsSnapshot,
  readHoldingsSyncMeta,
  removeUnsavedHoldingsTradeBatch,
  requestImmediateHoldingsCloudSave,
} from './holdingsSync.js'
import { parseFormattedNumber } from './numericUtils.js'
import { isHostSyncedPortfolio } from './portfolioListsLocal.js'
import { isUndoneTradeRow, nextStamp, tradeKey } from './portfolioListsMerge.js'
import { requestPortfolioListsSync } from './portfolioListsSync.js'
import { isSeedFallbackReference, isUnverifiedBuiltInHoldings } from './portfolioUtils.js'
import {
  clearLastSessionTradeBatch,
  getLastSessionTradeBatch,
  persistTradeApplyStorage,
  postTradeAudit,
  stripSeedFallbackFlag,
  TRADE_AUDIT_TIMEOUT_MS,
} from './tradeApply.js'
import { filterActiveAuditEntries, removeCachedAuditBatch } from './tradeAuditCache.js'

export const UNDO_AUDIT_READ_ERROR = '讀不到這批的紀錄，先不能復原，等一下再試'
export const UNDO_CLOUD_CHANGED_ERROR = '持股版本還沒對上，等存檔完成後再試'
export const UNDO_SESSION_ONLY_NOTICE =
  '只能復原這次打開看板後、在這台剛記的那一批。重新整理過，或之後又記了別批，就不能復原。'
export const UNDO_OFFLINE_LIMITATION_NOTE =
  '如果你在另一台斷線時也記過成交，先讓那台連上網、同步完，再復原。'

/**
 * Clear the in-memory session undo record for `portfolioId` only if it still matches `batchLoggedAt`.
 * Used by the UI when a permanent rejection (`unseen_batch_in_audit`) proves this batch can never
 * become undoable again, so the undo button is hidden without wiping any newer batch.
 *
 * @param {string} portfolioId
 * @param {string} batchLoggedAt
 */
export function clearSessionUndoBatchIfMatches(portfolioId, batchLoggedAt) {
  const current = getLastSessionTradeBatch(portfolioId)
  if (current && current.batchLoggedAt === batchLoggedAt) {
    clearLastSessionTradeBatch(portfolioId)
  }
}

function normalizeCodeKey(value) {
  return String(value ?? '')
    .trim()
    .toUpperCase()
}

function readStamp(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function parseStampEpoch(value) {
  const stamp = readStamp(value)
  return stamp ? Date.parse(stamp) : NaN
}

function parseOptionalNumber(value) {
  if (value == null || value === '') return null
  const parsed = parseFormattedNumber(value)
  return parsed != null && Number.isFinite(parsed) ? parsed : null
}

function isObjectRowArray(value) {
  return Array.isArray(value) && value.every((row) => Boolean(row && typeof row === 'object'))
}

function getAppendedEntries(auditRecord) {
  return Array.isArray(auditRecord?.after?.appendedTradeLogEntries)
    ? auditRecord.after.appendedTradeLogEntries
    : []
}

function buildBatchSignature(entries) {
  return entries.map(tradeKey).sort().join('\n')
}

function createUndoError(message, code, status = 409) {
  return Object.assign(new Error(message), {
    status,
    code,
    publicMessage: message,
    applied: false,
  })
}

function createHoldingChange({ row, fallbackCode, beforeQty, afterQty, beforeCost, afterCost }) {
  const code = String(row?.code || fallbackCode)
  return {
    code,
    name: String(row?.name || code),
    beforeQty,
    afterQty,
    beforeCost,
    afterCost,
  }
}

/**
 * Single source of truth for whether a batch can be undone in this page session.
 * Matches by exact `loggedAt` membership against the in-memory record written by
 * `persistTradeApply` — never compares timestamps across devices.
 */
export function resolveSessionUndoBatch(portfolioId, tradeLog) {
  const sessionBatch = getLastSessionTradeBatch(portfolioId)
  if (!sessionBatch) {
    return { ok: false, code: 'no_session_batch', reason: UNDO_SESSION_ONLY_NOTICE }
  }
  const knownPrior = new Set(sessionBatch.priorBatchLoggedAts)
  const batchEntries = []

  for (const row of Array.isArray(tradeLog) ? tradeLog : []) {
    if (!row || typeof row !== 'object') continue
    const stamp = readStamp(row.loggedAt)
    if (!stamp) continue
    if (stamp === sessionBatch.batchLoggedAt) {
      if (!isUndoneTradeRow(row)) batchEntries.push(row)
    } else if (!knownPrior.has(stamp)) {
      return { ok: false, code: 'unseen_batch_in_log', reason: UNDO_SESSION_ONLY_NOTICE }
    }
  }

  if (batchEntries.length === 0) {
    return { ok: false, code: 'session_batch_unavailable', reason: UNDO_SESSION_ONLY_NOTICE }
  }
  const batchDate = readStamp(batchEntries[0]?.date || batchEntries[0]?.tradeDate)
  return {
    ok: true,
    batchLoggedAt: sessionBatch.batchLoggedAt,
    priorBatchLoggedAts: sessionBatch.priorBatchLoggedAts,
    batchDate,
    entries: batchEntries,
  }
}

/** Rule 四 / B04: touched codes must appear at most once per snapshot; 0-share rows count. */
export function findDuplicateTouchedCode(touchedCodes, ...holdingSnapshots) {
  for (const code of touchedCodes) {
    for (const snapshot of holdingSnapshots) {
      const count = snapshot.filter((row) => normalizeCodeKey(row?.code) === code).length
      if (count > 1) return code
    }
  }
  return null
}

function readExactQty(row) {
  if (!row || isInvalidQtyLike(row)) return null
  const qty = parseOptionalNumber(row.qty)
  return qty != null && qty >= 0 ? qty : null
}

function readExactQtyAndCost(row) {
  const qty = readExactQty(row)
  if (qty == null) return null
  if (row.cost === undefined || row.cost === null || row.cost === '') {
    return { qty, cost: null }
  }
  const cost = parseOptionalNumber(row.cost)
  return cost == null ? null : { qty, cost }
}

/**
 * Validate every touched row present in `beforeHoldings` once and return its parsed qty map
 * so `restoreTouchedHoldings` consumes the already-validated numbers directly.
 *
 * @param {string[]} touchedCodes
 * @param {Array<Record<string, any>>} beforeHoldings
 * @returns {{ ok: true, beforeQtyByCode: Map<string, number> } | { ok: false, invalidCode: string }}
 */
function readValidatedBeforeQtyByCode(touchedCodes, beforeHoldings) {
  const beforeByCode = indexTouchedRowsByCode(beforeHoldings, new Set(touchedCodes))
  /** @type {Map<string, number>} */
  const beforeQtyByCode = new Map()
  for (const code of touchedCodes) {
    const beforeRow = beforeByCode.get(code)
    if (!beforeRow) continue
    const qty = readExactQty(beforeRow)
    if (qty == null) return { ok: false, invalidCode: code }
    beforeQtyByCode.set(code, qty)
  }
  return { ok: true, beforeQtyByCode }
}

/** Rule 四: exact qty & cost match for touched codes only; untouched codes stay untouched. */
export function doesTouchedHoldingsMatchAuditAfter(touchedCodes, currentHoldings, afterHoldings) {
  for (const code of touchedCodes) {
    const currentRow = currentHoldings.find((row) => normalizeCodeKey(row?.code) === code) || null
    const afterRow = afterHoldings.find((row) => normalizeCodeKey(row?.code) === code) || null
    if (!currentRow && !afterRow) continue
    const currentQtyCost = readExactQtyAndCost(currentRow)
    const afterQtyCost = readExactQtyAndCost(afterRow)
    if (
      !currentQtyCost ||
      !afterQtyCost ||
      currentQtyCost.qty !== afterQtyCost.qty ||
      currentQtyCost.cost !== afterQtyCost.cost
    ) {
      return false
    }
  }
  return true
}

function indexTouchedRowsByCode(rows, touchedCodeSet) {
  const map = new Map()
  for (const row of rows) {
    const code = normalizeCodeKey(row?.code)
    if (touchedCodeSet.has(code)) {
      map.set(code, row)
    }
  }
  return map
}

function restoreTouchedHoldings(
  touchedCodes,
  currentHoldings,
  beforeHoldings,
  afterHoldings,
  beforeQtyByCode
) {
  const touchedCodeSet = new Set(touchedCodes)
  const beforeByCode = indexTouchedRowsByCode(beforeHoldings, touchedCodeSet)
  const afterByCode = indexTouchedRowsByCode(afterHoldings, touchedCodeSet)
  const nextHoldings = []
  const seenCodes = new Set()
  const changes = []

  for (const row of currentHoldings) {
    const code = normalizeCodeKey(row?.code)
    if (!touchedCodeSet.has(code)) {
      nextHoldings.push(row)
      continue
    }
    seenCodes.add(code)
    const beforeRow = beforeByCode.get(code) || null
    if (!beforeRow) {
      changes.push(
        createHoldingChange({
          row,
          fallbackCode: code,
          beforeQty: parseOptionalNumber(row.qty) ?? 0,
          afterQty: 0,
          beforeCost: parseOptionalNumber(row.cost),
          afterCost: null,
        })
      )
      continue
    }

    const restoredQty = /** @type {number} */ (beforeQtyByCode.get(code))
    const restoredCost = parseOptionalNumber(beforeRow.cost)
    const currentPrice = parseOptionalNumber(row.price)
    const afterPrice = parseOptionalNumber(afterByCode.get(code)?.price)
    const beforePrice = parseOptionalNumber(beforeRow.price)
    const priceMatchesWrongFill =
      currentPrice != null && afterPrice != null && currentPrice === afterPrice
    const nextPrice = priceMatchesWrongFill
      ? (beforePrice ?? null)
      : (currentPrice ?? beforePrice ?? null)

    // M02: clear stale derived value/pnl/pct before normalizeHoldingRow so missing-price rows
    // never derive a fake price from the pre-undo market value.
    const clearedRow = {
      ...row,
      qty: restoredQty,
      cost: restoredCost,
      price: nextPrice,
      value: null,
      pnl: null,
      pct: null,
    }
    nextHoldings.push(normalizeHoldingRow(clearedRow, nextPrice) || clearedRow)
    changes.push(
      createHoldingChange({
        row,
        fallbackCode: code,
        beforeQty: parseOptionalNumber(row.qty) ?? 0,
        afterQty: restoredQty,
        beforeCost: parseOptionalNumber(row.cost),
        afterCost: restoredCost,
      })
    )
  }

  for (const code of touchedCodes) {
    if (seenCodes.has(code)) continue
    const beforeRow = beforeByCode.get(code)
    if (!beforeRow) continue
    const restoredQty = /** @type {number} */ (beforeQtyByCode.get(code))
    const beforePrice = parseOptionalNumber(beforeRow.price)
    const clonedRow = {
      ...structuredClone(beforeRow),
      qty: restoredQty,
      value: null,
      pnl: null,
      pct: null,
    }
    nextHoldings.push(normalizeHoldingRow(clonedRow, beforePrice) || clonedRow)
    changes.push(
      createHoldingChange({
        row: beforeRow,
        fallbackCode: code,
        beforeQty: 0,
        afterQty: restoredQty,
        beforeCost: null,
        afterCost: parseOptionalNumber(beforeRow.cost),
      })
    )
  }

  return { nextHoldings, changes }
}

/** Rule 七: keep every row and original field intact; only add `undoneAt` + `updatedAt`. */
export function markTradeBatchUndone(tradeLog, batchLoggedAt, undoneAt) {
  const targetStamp = readStamp(batchLoggedAt)
  const undoneEpoch = parseStampEpoch(undoneAt)
  return (Array.isArray(tradeLog) ? tradeLog : []).map((row) => {
    if (
      !row ||
      typeof row !== 'object' ||
      isUndoneTradeRow(row) ||
      readStamp(row.loggedAt) !== targetStamp
    ) {
      return row
    }
    return {
      ...row,
      undoneAt,
      updatedAt: nextStamp(undoneEpoch, row.updatedAt, undoneAt),
    }
  })
}

export function evaluateTradeBatchUndo({
  portfolioId = '',
  holdings = [],
  holdingsConfirmed,
  tradeLog = [],
  auditEntries = [],
  expectedBatchLoggedAt = '',
  syncMeta,
  cloudHoldingsVersion,
} = {}) {
  const fail = (code, reason) => ({ ok: false, code, reason })
  const meta =
    syncMeta !== undefined ? syncMeta : portfolioId ? readHoldingsSyncMeta(portfolioId) : null

  if (
    holdingsConfirmed === false ||
    isSeedFallbackReference(holdings) ||
    isUnverifiedBuiltInHoldings(portfolioId, holdings, meta)
  ) {
    return fail('holdings_not_ready', '持股還沒讀到，先不能復原')
  }

  if (cloudHoldingsVersion !== undefined) {
    if (!meta?.baseVersion) {
      return fail('holdings_not_ready', '持股還沒讀到，先不能復原')
    }
    if (cloudHoldingsVersion !== meta.baseVersion) {
      return fail('cloud_holdings_changed', UNDO_CLOUD_CHANGED_ERROR)
    }
  }

  if (meta?.conflict) {
    return fail('holdings_sync_conflict', '持股目前正在兩邊不一樣的狀態，請先解決同步衝突再復原')
  }

  const batch = resolveSessionUndoBatch(portfolioId, tradeLog)
  if (!batch.ok) {
    return fail(batch.code, batch.reason)
  }
  if (expectedBatchLoggedAt && batch.batchLoggedAt !== readStamp(expectedBatchLoggedAt)) {
    return fail('batch_changed', '最新批次已變動，請重新開啟復原預覽')
  }

  const activeConfirmRecords = filterActiveAuditEntries(auditEntries).filter(
    (record) => record?.action === 'trade.confirm'
  )
  const knownPrior = new Set(batch.priorBatchLoggedAts)
  const hasUnseenAuditBatch = activeConfirmRecords.some((record) =>
    getAppendedEntries(record).some((entry) => {
      const stamp = readStamp(entry?.loggedAt)
      return Boolean(stamp) && stamp !== batch.batchLoggedAt && !knownPrior.has(stamp)
    })
  )
  if (hasUnseenAuditBatch) {
    return fail('unseen_batch_in_audit', UNDO_SESSION_ONLY_NOTICE)
  }

  const auditRecord =
    activeConfirmRecords.find(
      (record) =>
        isObjectRowArray(record?.before?.holdings) &&
        isObjectRowArray(record?.after?.holdings) &&
        getAppendedEntries(record).some(
          (entry) => readStamp(entry?.loggedAt) === batch.batchLoggedAt
        )
    ) || null
  if (!auditRecord) {
    return fail('missing_audit', '稽核紀錄找不到這一批成交的快照，無法復原')
  }

  const auditBatchEntries = getAppendedEntries(auditRecord).filter(
    (entry) => readStamp(entry?.loggedAt) === batch.batchLoggedAt
  )
  if (
    auditBatchEntries.length !== batch.entries.length ||
    buildBatchSignature(auditBatchEntries) !== buildBatchSignature(batch.entries)
  ) {
    return fail('incomplete_batch', '這一批的紀錄不完整，不能復原')
  }

  const currentHoldings = Array.isArray(holdings) ? holdings : []
  const beforeHoldings = auditRecord.before.holdings
  const afterHoldings = auditRecord.after.holdings
  const touchedCodes = [
    ...new Set(batch.entries.map((entry) => normalizeCodeKey(entry?.code)).filter(Boolean)),
  ].sort()

  const duplicateCode = findDuplicateTouchedCode(
    touchedCodes,
    currentHoldings,
    beforeHoldings,
    afterHoldings
  )
  if (duplicateCode) {
    return fail(
      'duplicate_holding_code',
      `${duplicateCode} 有多列持股（含 0 股列），沒辦法自動復原`
    )
  }

  if (!doesTouchedHoldingsMatchAuditAfter(touchedCodes, currentHoldings, afterHoldings)) {
    return fail('holdings_mismatch', '這批碰到的持股股數或成本跟當時記完不一樣，不能復原')
  }

  const beforeQtyResult = readValidatedBeforeQtyByCode(touchedCodes, beforeHoldings)
  if (!beforeQtyResult.ok) {
    return fail(
      'invalid_before_holding_qty',
      `${beforeQtyResult.invalidCode} 舊紀錄裡的股數讀不到，不能復原`
    )
  }

  const restored = restoreTouchedHoldings(
    touchedCodes,
    currentHoldings,
    beforeHoldings,
    afterHoldings,
    beforeQtyResult.beforeQtyByCode
  )
  return {
    ok: true,
    ...batch,
    touchedCodes,
    auditRecord,
    ...restored,
  }
}

async function withReadTimeout(runWithSignal, timeoutMs = TRADE_AUDIT_TIMEOUT_MS) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timeoutId = null
  try {
    const workPromise = runWithSignal(controller?.signal)
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        controller?.abort()
        reject(new Error('undo read timeout'))
      }, timeoutMs)
    })
    return await Promise.race([workPromise, timeoutPromise])
  } finally {
    if (timeoutId != null) clearTimeout(timeoutId)
  }
}

export async function fetchTradeAuditForUndo({
  portfolioId,
  fetchImpl = fetch,
  limit = 240,
  timeoutMs = TRADE_AUDIT_TIMEOUT_MS,
}) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, message: UNDO_AUDIT_READ_ERROR }
  }
  try {
    const query = `portfolioId=${encodeURIComponent(portfolioId)}&limit=${encodeURIComponent(limit)}`
    const payload = await withReadTimeout(async (signal) => {
      const response = await fetchImpl(
        `${API_ENDPOINTS.TRADE_AUDIT}?${query}`,
        signal ? { signal } : undefined
      )
      return response?.ok ? response.json().catch(() => null) : null
    }, timeoutMs)
    return Array.isArray(payload?.entries)
      ? { ok: true, entries: payload.entries }
      : { ok: false, message: UNDO_AUDIT_READ_ERROR }
  } catch {
    return { ok: false, message: UNDO_AUDIT_READ_ERROR }
  }
}

async function fetchCloudHoldingsForUndo({
  fetchImpl = fetch,
  timeoutMs = TRADE_AUDIT_TIMEOUT_MS,
}) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, version: null }
  }
  try {
    const snapshot = await withReadTimeout(
      (signal) =>
        fetchCloudHoldingsSnapshot({
          fetchImpl: (url, init = {}) => fetchImpl(url, signal ? { ...init, signal } : init),
        }),
      timeoutMs
    )
    return { ok: true, version: snapshot.version }
  } catch {
    return { ok: false, version: null }
  }
}

/**
 * M01 (Round 5): fetch `/api/trade-audit`, host holdings snapshot, and run one immediate host
 * portfolio-lists sync in parallel before confirming undo. Fails closed if any of the three fails,
 * is skipped, is discarded, or has no registered sync trigger.
 */
export async function fetchUndoConfirmSnapshot({
  portfolioId,
  fetchImpl = fetch,
  limit = 240,
  timeoutMs = TRADE_AUDIT_TIMEOUT_MS,
  syncListsImpl = () => requestPortfolioListsSync({ immediate: true }),
}) {
  const safeSyncLists = async () => {
    try {
      return typeof syncListsImpl === 'function' ? await syncListsImpl() : null
    } catch {
      return null
    }
  }
  const [auditResult, cloudHoldingsResult, listsSyncResult] = await Promise.all([
    fetchTradeAuditForUndo({ portfolioId, fetchImpl, limit, timeoutMs }),
    fetchCloudHoldingsForUndo({ fetchImpl, timeoutMs }),
    safeSyncLists(),
  ])
  const listsSyncedOk =
    listsSyncResult?.ok === true && !listsSyncResult.discarded && !listsSyncResult.skipped
  if (!auditResult.ok || !cloudHoldingsResult.ok || !listsSyncedOk) {
    return { ok: false, message: UNDO_AUDIT_READ_ERROR }
  }
  return {
    ok: true,
    auditEntries: auditResult.entries,
    cloudHoldingsVersion: cloudHoldingsResult.version,
  }
}

export async function persistTradeUndo({
  portfolioId,
  holdings,
  holdingsConfirmed,
  tradeLog,
  auditEntries,
  expectedBatchLoggedAt = '',
  setHoldings,
  setTradeLog,
  disclaimerAckedAt = '',
  now = new Date(),
  syncMeta,
  cloudHoldingsVersion,
  fetchImpl = fetch,
  auditTimeoutMs = TRADE_AUDIT_TIMEOUT_MS,
} = {}) {
  const pid = String(portfolioId || '').trim()
  if (!pid) {
    throw createUndoError('不知道要復原哪個組合', 'trade_portfolio_id_required', 400)
  }

  const evaluation = evaluateTradeBatchUndo({
    portfolioId: pid,
    holdings,
    holdingsConfirmed,
    tradeLog,
    auditEntries,
    expectedBatchLoggedAt,
    syncMeta,
    cloudHoldingsVersion,
  })
  if (!evaluation.ok) {
    throw createUndoError(evaluation.reason, evaluation.code)
  }

  // Synchronous commit block (zero `await` before storage + state updates).
  const parsedNow = now instanceof Date ? now : new Date(now || Date.now())
  const undoneAt = Number.isNaN(parsedNow.getTime())
    ? new Date().toISOString()
    : parsedNow.toISOString()
  const beforeHoldingsSnapshot = Array.isArray(holdings) ? holdings : []
  const beforeTradeLogSnapshot = Array.isArray(tradeLog) ? tradeLog : []
  const nextHoldings = stripSeedFallbackFlag(evaluation.nextHoldings)
  const nextTradeLog = markTradeBatchUndone(
    beforeTradeLogSnapshot,
    evaluation.batchLoggedAt,
    undoneAt
  )
  const persistedTradeLog = persistTradeApplyStorage({
    portfolioId: pid,
    holdings: nextHoldings,
    tradeLog: nextTradeLog,
  })
  clearLastSessionTradeBatch(pid)
  requestImmediateHoldingsCloudSave(pid)
  if (isHostSyncedPortfolio(pid)) {
    removeUnsavedHoldingsTradeBatch(pid, evaluation.batchLoggedAt)
    requestPortfolioListsSync({ immediate: true })
  }
  removeCachedAuditBatch(pid, evaluation.batchLoggedAt)
  setHoldings?.(nextHoldings)
  setTradeLog?.(persistedTradeLog)

  const candidateAck = !Number.isNaN(parseStampEpoch(disclaimerAckedAt))
    ? disclaimerAckedAt
    : evaluation.auditRecord?.disclaimerAckedAt
  const resolvedDisclaimerAckedAt = !Number.isNaN(parseStampEpoch(candidateAck)) ? candidateAck : ''

  const auditPayload = {
    portfolioId: pid,
    action: 'trade.undo',
    ts: undoneAt,
    disclaimerAckedAt: resolvedDisclaimerAckedAt,
    before: {
      holdings: beforeHoldingsSnapshot,
      tradeLogCount: beforeTradeLogSnapshot.length,
    },
    after: {
      holdings: nextHoldings,
      tradeLogCount: persistedTradeLog.length,
      targetBatchLoggedAt: evaluation.batchLoggedAt,
      undoneTradeIds: evaluation.entries.map((entry) => entry?.id).filter(Boolean),
    },
  }
  const { auditSaved, auditTimedOut } = await postTradeAudit(auditPayload, {
    fetchImpl,
    timeoutMs: auditTimeoutMs,
  })

  return {
    applied: true,
    batchLoggedAt: evaluation.batchLoggedAt,
    undoneCount: evaluation.entries.length,
    after: nextHoldings,
    nextTradeLog: persistedTradeLog,
    undoneAt,
    auditSaved,
    auditTimedOut,
  }
}
