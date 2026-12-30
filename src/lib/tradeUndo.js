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
  requestImmediateHoldingsCloudSave,
} from './holdingsSync.js'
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
export const UNDO_CLOUD_CHANGED_ERROR = '持股版本還沒對上，等存檔完成或重新整理後再試'
export const UNDO_CLOCK_SKEW_ERROR = '兩台裝置的時間對不上，沒辦法確定哪一批是最後記的，先不能復原'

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

function readNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}

function readAuditTradeLogCounts(record) {
  const beforeCount = readNonNegativeInteger(record?.before?.tradeLogCount)
  const afterCount = readNonNegativeInteger(record?.after?.tradeLogCount)
  return beforeCount != null && afterCount != null ? { beforeCount, afterCount } : null
}

function isAuditBatchActiveInTradeLog(
  record,
  targetBatchLoggedAt,
  activeStampsInLog,
  activeTradeKeysInLog
) {
  return getAppendedEntries(record).some((entry) => {
    const entryStamp = readStamp(entry?.loggedAt)
    if (entryStamp) {
      return entryStamp !== targetBatchLoggedAt && activeStampsInLog.has(entryStamp)
    }
    return activeTradeKeysInLog.has(tradeKey(entry))
  })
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

/** Rule 三: latest non-undone batch grouped by valid ISO `loggedAt`. */
export function findLatestUndoableBatch(tradeLog) {
  let latestStamp = ''
  let latestEpoch = -Infinity
  let entries = []

  for (const row of Array.isArray(tradeLog) ? tradeLog : []) {
    if (!row || typeof row !== 'object' || isUndoneTradeRow(row)) continue
    const stamp = readStamp(row.loggedAt)
    const epoch = parseStampEpoch(stamp)
    if (epoch > latestEpoch || (epoch === latestEpoch && stamp > latestStamp)) {
      latestEpoch = epoch
      latestStamp = stamp
      entries = [row]
    } else if (stamp && stamp === latestStamp) {
      entries.push(row)
    }
  }

  if (!latestStamp) return null
  const batchDate = readStamp(entries[0]?.date || entries[0]?.tradeDate)
  return { batchLoggedAt: latestStamp, batchDate, entries }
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

function readExactQtyAndCost(row) {
  if (!row || isInvalidQtyLike(row)) return null
  const qty = parseOptionalNumber(row.qty)
  if (qty == null || qty < 0) return null
  if (row.cost === undefined || row.cost === null || row.cost === '') {
    return { qty, cost: null }
  }
  const cost = parseOptionalNumber(row.cost)
  return cost == null ? null : { qty, cost }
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

function restoreTouchedHoldings(touchedCodes, currentHoldings, beforeHoldings, afterHoldings) {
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

    const restoredQty = parseOptionalNumber(beforeRow.qty) ?? 0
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
    const beforePrice = parseOptionalNumber(beforeRow.price)
    const clonedRow = {
      ...structuredClone(beforeRow),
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
        afterQty: parseOptionalNumber(beforeRow.qty) ?? 0,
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

  const batch = findLatestUndoableBatch(tradeLog)
  if (!batch) {
    return fail('no_batch', '目前沒有可以復原的成交批次')
  }
  if (expectedBatchLoggedAt && batch.batchLoggedAt !== readStamp(expectedBatchLoggedAt)) {
    return fail('batch_changed', '最新批次已變動，請重新開啟復原預覽')
  }

  const activeConfirmRecords = filterActiveAuditEntries(auditEntries).filter(
    (record) => record?.action === 'trade.confirm'
  )
  const undoneStampsInLog = new Set(
    (Array.isArray(tradeLog) ? tradeLog : [])
      .filter((row) => isUndoneTradeRow(row) && readStamp(row?.loggedAt))
      .map((row) => readStamp(row.loggedAt))
  )
  const targetEpoch = parseStampEpoch(batch.batchLoggedAt)
  const hasNewerBatch = activeConfirmRecords.some((record) =>
    getAppendedEntries(record).some((entry) => {
      const entryStamp = readStamp(entry?.loggedAt)
      return parseStampEpoch(entryStamp) > targetEpoch && !undoneStampsInLog.has(entryStamp)
    })
  )
  if (hasNewerBatch) {
    return fail('newer_batch_exists', '後面已經記過別批成交，不能跳過復原這一批')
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

  // Cross-check clock-independent tradeLogCount order alongside the timestamp check above.
  const targetCounts = readAuditTradeLogCounts(auditRecord)
  if (targetCounts) {
    const activeLogRows = (Array.isArray(tradeLog) ? tradeLog : []).filter(
      (row) => row && typeof row === 'object' && !isUndoneTradeRow(row)
    )
    const activeStampsInLog = new Set(
      activeLogRows.map((row) => readStamp(row.loggedAt)).filter(Boolean)
    )
    const activeTradeKeysInLog = new Set(activeLogRows.map(tradeKey))
    const hasLaterCountBatch = activeConfirmRecords.some((record) => {
      if (record === auditRecord) return false
      const candidateCounts = readAuditTradeLogCounts(record)
      if (!candidateCounts || candidateCounts.beforeCount < targetCounts.afterCount) return false
      return isAuditBatchActiveInTradeLog(
        record,
        batch.batchLoggedAt,
        activeStampsInLog,
        activeTradeKeysInLog
      )
    })
    if (hasLaterCountBatch) {
      return fail('clock_skew_batch_order', UNDO_CLOCK_SKEW_ERROR)
    }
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

  const restored = restoreTouchedHoldings(
    touchedCodes,
    currentHoldings,
    beforeHoldings,
    afterHoldings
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
  if (expectedBatchLoggedAt && evaluation.batchLoggedAt !== readStamp(expectedBatchLoggedAt)) {
    throw createUndoError('最新批次已變動，請重新開啟復原預覽', 'batch_changed')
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
  requestImmediateHoldingsCloudSave(pid)
  if (isHostSyncedPortfolio(pid)) {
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
