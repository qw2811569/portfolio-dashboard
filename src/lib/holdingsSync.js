// @ts-check

import { OWNER_PORTFOLIO_ID } from '../constants.js'
import { API_ENDPOINTS } from './apiEndpoints.js'
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'
import { isHostSyncedPortfolio } from './portfolioListsLocal.js'
import { mergeHoldingsTargetOrigin } from './targetProvenance.js'

export { mergeHoldingsTargetOrigin }

export const HOLDINGS_SYNC_SCHEMA_VERSION = 1

/**
 * The navigation owner changes before React renders the new portfolio.
 * Callers without an owner supply their current render-ref value at call time.
 * @param {string} portfolioId
 * @param {{ getSnapshot: () => { activePortfolioId: string | null } } | null} readingsOwner
 * @param {string | null | undefined} fallbackPortfolioId
 */
export function isHoldingsSyncPortfolioCurrent(portfolioId, readingsOwner, fallbackPortfolioId) {
  return (
    (readingsOwner ? readingsOwner.getSnapshot().activePortfolioId : fallbackPortfolioId) ===
    portfolioId
  )
}

const HOLDINGS_USER_EDITABLE_FIELDS = [
  'code',
  'name',
  'qty',
  'cost',
  'type',
  'alert',
  'expire',
  'targetPrice',
]

/** @param {unknown} value */
function toOpaqueVersion(value) {
  return value == null ? null : String(value)
}

/** @param {unknown} value */
function isRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

/** @param {unknown} holdings */
export function stableHashHoldingsForCloudSync(holdings) {
  if (!Array.isArray(holdings)) return ''
  const projection = holdings
    .filter((holding) => isRecord(holding) && holding.code)
    .map((holding) => {
      /** @type {Record<string, unknown>} */
      const row = {}
      for (const key of HOLDINGS_USER_EDITABLE_FIELDS) row[key] = holding[key] ?? null
      return row
    })
    .sort((left, right) => {
      const codeDelta = String(left.code).localeCompare(String(right.code))
      if (codeDelta !== 0) return codeDelta
      const leftQty = parseFormattedNumber(left.qty)
      const rightQty = parseFormattedNumber(right.qty)
      if (leftQty != null && rightQty != null) {
        const qtyDelta = leftQty - rightQty
        if (qtyDelta !== 0) return qtyDelta
      } else {
        const rawQtyDelta = String(left.qty ?? '').localeCompare(String(right.qty ?? ''))
        if (rawQtyDelta !== 0) return rawQtyDelta
      }
      const leftCost = parseFormattedNumber(left.cost)
      const rightCost = parseFormattedNumber(right.cost)
      if (leftCost != null && rightCost != null) {
        return leftCost - rightCost
      }
      return String(left.cost ?? '').localeCompare(String(right.cost ?? ''))
    })
  return JSON.stringify(projection)
}

/** @param {string} portfolioId */
export function getHoldingsSyncKey(portfolioId) {
  return `pf-${portfolioId}-holdings-sync-v1`
}

/** @param {string} portfolioId */
export function getHoldingsStorageKey(portfolioId) {
  return `pf-${portfolioId}-holdings-v2`
}

/** @param {Storage | null | undefined} storage */
function resolveStorage(storage) {
  if (storage) return storage
  return typeof localStorage === 'undefined' ? null : localStorage
}

/**
 * Summarize concrete per-stock differences between local and cloud holdings for the conflict banner.
 * Caps each bucket at `limit` entries and records overflow counts.
 * @param {unknown} localHoldings
 * @param {unknown} cloudHoldings
 * @param {{ limit?: number }} [options]
 */
export function summarizeHoldingsConflictDiff(localHoldings, cloudHoldings, { limit = 5 } = {}) {
  const cap = Number.isInteger(limit) && limit > 0 ? limit : 5
  /** @param {unknown} rows */
  const toMap = (rows) => {
    /** @type {Map<string, { code: string, name: string, qty: number | null }>} */
    const map = new Map()
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!isRecord(row)) continue
      const code = String(row.code || '')
        .trim()
        .toUpperCase()
      if (!code) continue
      const name = String(row.name || code).trim() || code
      const qty = parseFormattedNumber(row.qty)
      const prev = map.get(code)
      if (!prev) {
        map.set(code, { code, name, qty })
      } else {
        const nextQty = prev.qty != null && qty != null ? prev.qty + qty : (qty ?? prev.qty ?? null)
        map.set(code, { code, name: prev.name || name, qty: nextQty })
      }
    }
    return map
  }
  const localMap = toMap(localHoldings)
  const cloudMap = toMap(cloudHoldings)
  const allLocalOnly = []
  const allCloudOnly = []
  const allQtyChanged = []
  for (const [code, localRow] of localMap) {
    const cloudRow = cloudMap.get(code)
    if (!cloudRow) {
      allLocalOnly.push(localRow)
    } else if (localRow.qty !== cloudRow.qty) {
      allQtyChanged.push({
        code,
        name: localRow.name || cloudRow.name || code,
        localQty: localRow.qty,
        cloudQty: cloudRow.qty,
      })
    }
  }
  for (const [code, cloudRow] of cloudMap) {
    if (!localMap.has(code)) allCloudOnly.push(cloudRow)
  }
  return {
    localOnly: allLocalOnly.slice(0, cap),
    localOnlyMore: Math.max(0, allLocalOnly.length - cap),
    cloudOnly: allCloudOnly.slice(0, cap),
    cloudOnlyMore: Math.max(0, allCloudOnly.length - cap),
    qtyChanged: allQtyChanged.slice(0, cap),
    qtyChangedMore: Math.max(0, allQtyChanged.length - cap),
  }
}

/** @param {unknown} value */
function normalizeConflictDiff(value) {
  if (!isRecord(value)) return null
  /** @param {unknown} list */
  const cleanList = (list) =>
    (Array.isArray(list) ? list : [])
      .filter(isRecord)
      .map((item) => {
        const code = String(item.code || '').trim()
        if (!code) return null
        const name = String(item.name || code).trim() || code
        if ('localQty' in item || 'cloudQty' in item) {
          return {
            code,
            name,
            localQty: toNullableNumber(item.localQty),
            cloudQty: toNullableNumber(item.cloudQty),
          }
        }
        return { code, name, qty: toNullableNumber(item.qty) }
      })
      .filter(Boolean)
  const localOnly = cleanList(value.localOnly)
  const cloudOnly = cleanList(value.cloudOnly)
  const qtyChanged = cleanList(value.qtyChanged)
  const localOnlyMore = Math.max(0, toNullableNumber(value.localOnlyMore) ?? 0)
  const cloudOnlyMore = Math.max(0, toNullableNumber(value.cloudOnlyMore) ?? 0)
  const qtyChangedMore = Math.max(0, toNullableNumber(value.qtyChangedMore) ?? 0)
  return {
    localOnly,
    localOnlyMore,
    cloudOnly,
    cloudOnlyMore,
    qtyChanged,
    qtyChangedMore,
  }
}

const TRADE_CONFLICT_DISPLAY_CAP = 20
const ACT_MAP = { 買進: '買進', 買: '買進', buy: '買進', 賣出: '賣出', 賣: '賣出', sell: '賣出' }
const normalizeAction = (v) => {
  const s = String(v ?? '').trim()
  return ACT_MAP[s.toLowerCase()] || s
}
const isActiveTrade = (r) => isRecord(r) && r.undone !== true && typeof r.undoneAt !== 'string'
export const readTradeBatchStamp = (value) => (typeof value === 'string' ? value.trim() : '')
export const normalizeTradeActionLabel = normalizeAction
const normalizeBatchList = (v) => [
  ...new Set((Array.isArray(v) ? v : []).map(readTradeBatchStamp).filter(Boolean)),
]
const subtractBatches = (cur, rem) => {
  const drop = new Set(normalizeBatchList(rem))
  return normalizeBatchList(cur).filter((b) => !drop.has(b))
}
const normTradeRows = (v) =>
  (Array.isArray(v) ? v : []).filter(isRecord).map((r) => {
    const loggedAt = readTradeBatchStamp(r.loggedAt)
    return {
      date: String(r.date || ''),
      code: String(r.code || ''),
      name: String(r.name || r.code || ''),
      action: normalizeAction(r.action),
      qty: toNullableNumber(r.qty),
      ...(loggedAt ? { loggedAt } : {}),
    }
  })
function buildTradeSnapshot(batchIds, tradeLog) {
  const ids = new Set(normalizeBatchList(batchIds))
  const log = Array.isArray(tradeLog) ? tradeLog : []
  const rows = normTradeRows(
    log.filter((r) => isActiveTrade(r) && ids.has(readTradeBatchStamp(r.loggedAt)))
  )
  return {
    rows: rows.slice(0, TRADE_CONFLICT_DISPLAY_CAP),
    more: Math.max(0, rows.length - TRADE_CONFLICT_DISPLAY_CAP),
    batches: [...ids],
  }
}
/** @param {unknown} value */
function isNonBlankString(value) {
  return typeof value === 'string' && value.trim() !== ''
}
const isValidReceiptEntry = (e) =>
  isRecord(e) &&
  Array.isArray(e.batches) &&
  e.batches.length > 0 &&
  e.batches.every((b) => isNonBlankString(b) && b.trim().length <= 40) &&
  isNonBlankString(e.version) &&
  typeof e.savedAt === 'string' &&
  Number.isFinite(Date.parse(e.savedAt))
const findUnreceivedBatches = (unsaved, receipts) => {
  const list = normalizeBatchList(unsaved)
  if (!list.length || !Array.isArray(receipts)) return list
  const seen = new Set(
    receipts.filter(isValidReceiptEntry).flatMap((e) => normalizeBatchList(e.batches))
  )
  return list.filter((b) => !seen.has(b))
}
function collectRemoteBatchesSinceBase(receipts, baseVersion, exclude) {
  if (!Array.isArray(receipts) || baseVersion == null) return []
  const valid = receipts.filter(isValidReceiptEntry)
  const last = valid
    .map((e) => toOpaqueVersion(e.version))
    .lastIndexOf(toOpaqueVersion(baseVersion))
  if (last === -1) return []
  return normalizeBatchList(valid.slice(last + 1).flatMap((e) => e.batches)).filter(
    (b) => !exclude.has(b)
  )
}
function resolveMatchingCloudHoldings({
  portfolioId,
  holdings,
  cloud,
  meta,
  batchesToCheck,
  tradeLog,
  now,
  storage,
  onMetaChange,
}) {
  const checkedBatches = normalizeBatchList(batchesToCheck ?? meta?.unsavedTradeBatches)
  const unreceived = findUnreceivedBatches(checkedBatches, cloud.tradeReceipts)
  const confirmed = subtractBatches(checkedBatches, unreceived)
  if (confirmed.length) releaseUnsavedTradeBatches(portfolioId, confirmed, storage)
  const cloudFp = stableHashHoldingsForCloudSync(cloud.holdings)
  const nextMeta = unreceived.length
    ? buildSameHoldingsConflictMeta({
        syncMeta: meta,
        cloudVersion: cloud.version,
        cloudFingerprint: cloudFp,
        unreceivedBatches: unreceived,
        excludeBatches: checkedBatches,
        tradeReceipts: cloud.tradeReceipts,
        tradeLog,
        now,
      })
    : createCleanHoldingsSyncMeta(cloud.version, holdings)
  if (!unreceived.length) clearSentHoldingsSinceBase(portfolioId, storage)
  clearConflictCloudHoldings(portfolioId)
  writeHoldingsSyncMeta(portfolioId, nextMeta, storage)
  const persistedMeta = readHoldingsSyncMeta(portfolioId, storage) || nextMeta
  onMetaChange?.(persistedMeta)
  return {
    status: unreceived.length ? 'conflict' : 'clean',
    meta: persistedMeta,
    cloudHoldings: cloud.holdings,
  }
}
function buildSameHoldingsConflictMeta({
  syncMeta,
  cloudVersion,
  cloudFingerprint,
  unreceivedBatches,
  excludeBatches = unreceivedBatches,
  tradeReceipts,
  tradeLog,
  now,
}) {
  const ver = toOpaqueVersion(cloudVersion)
  const local = buildTradeSnapshot(unreceivedBatches, tradeLog)
  const remoteIds = collectRemoteBatchesSinceBase(
    tradeReceipts,
    syncMeta?.baseVersion ?? null,
    new Set(normalizeBatchList(excludeBatches))
  )
  const remote = buildTradeSnapshot(remoteIds, tradeLog)
  return {
    schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
    baseVersion: syncMeta?.baseVersion ?? ver,
    baseFingerprint: syncMeta?.baseFingerprint ?? cloudFingerprint,
    dirty: true,
    conflict: {
      kind: 'same-holdings-trades',
      cloudVersion: ver,
      cloudFingerprint,
      detectedAt: String(now || ''),
      localTrades: local.rows,
      localTradesMore: local.more,
      localTradeBatches: local.batches,
      remoteTrades: remote.rows,
      remoteTradesMore: remote.more,
      remoteTradeBatches: remote.batches,
    },
    ...(local.batches.length ? { unsavedTradeBatches: local.batches } : {}),
  }
}
function normalizeConflict(value) {
  if (!isRecord(value)) return null
  if (!['concurrent', 'migration', 'shrink', 'same-holdings-trades'].includes(value.kind)) {
    return null
  }
  const cloudCount = toNullableNumber(value.cloudCount)
  const localCount = toNullableNumber(value.localCount)
  const diff = normalizeConflictDiff(value.diff)
  const base = {
    kind: value.kind,
    cloudVersion: toOpaqueVersion(value.cloudVersion),
    cloudFingerprint: String(value.cloudFingerprint || ''),
    detectedAt: String(value.detectedAt || ''),
    ...(cloudCount != null ? { cloudCount } : {}),
    ...(localCount != null ? { localCount } : {}),
    ...(diff ? { diff } : {}),
    ...(value.diffIncomplete === true ? { diffIncomplete: true } : {}),
  }
  if (value.kind !== 'same-holdings-trades') return base
  const lb = normalizeBatchList(value.localTradeBatches)
  const rb = normalizeBatchList(value.remoteTradeBatches)
  return {
    ...base,
    localTrades: normTradeRows(value.localTrades).slice(0, TRADE_CONFLICT_DISPLAY_CAP),
    localTradesMore: Math.max(0, toNullableNumber(value.localTradesMore) ?? 0),
    ...(lb.length ? { localTradeBatches: lb } : {}),
    remoteTrades: normTradeRows(value.remoteTrades).slice(0, TRADE_CONFLICT_DISPLAY_CAP),
    remoteTradesMore: Math.max(0, toNullableNumber(value.remoteTradesMore) ?? 0),
    ...(rb.length ? { remoteTradeBatches: rb } : {}),
  }
}
export function normalizeHoldingsSyncMeta(value) {
  if (!isRecord(value) || value.schemaVersion !== HOLDINGS_SYNC_SCHEMA_VERSION) return null
  const unsaved = normalizeBatchList(value.unsavedTradeBatches)
  return {
    schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
    baseVersion: toOpaqueVersion(value.baseVersion),
    baseFingerprint: typeof value.baseFingerprint === 'string' ? value.baseFingerprint : null,
    pendingFingerprint:
      typeof value.pendingFingerprint === 'string' ? value.pendingFingerprint : null,
    dirty: value.dirty === true,
    conflict: normalizeConflict(value.conflict),
    ...(unsaved.length ? { unsavedTradeBatches: unsaved } : {}),
  }
}
export function recordUnsavedHoldingsTradeBatch(portfolioId, input, storage = null) {
  const stamp = readTradeBatchStamp(typeof input === 'string' ? input : input?.batchLoggedAt)
  if (!isHostSyncedPortfolio(portfolioId) || !stamp) return null
  const cur = readHoldingsSyncMeta(portfolioId, storage)
  const next = normalizeHoldingsSyncMeta({
    schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
    ...cur,
    dirty: true,
    unsavedTradeBatches: [...(cur?.unsavedTradeBatches || []), stamp],
  })
  writeHoldingsSyncMeta(portfolioId, next, storage)
  return next
}
function writeRawHoldingsSyncMeta(portfolioId, meta, storage = null) {
  const target = resolveStorage(storage)
  const normalized = normalizeHoldingsSyncMeta(meta)
  if (!target || !normalized) return false
  try {
    target.setItem(getHoldingsSyncKey(portfolioId), JSON.stringify(normalized))
    return true
  } catch {
    return false
  }
}
export function releaseUnsavedTradeBatches(portfolioId, batches, storage = null) {
  const cur = readHoldingsSyncMeta(portfolioId, storage)
  if (!cur) return null
  const remaining = batches === 'all' ? [] : subtractBatches(cur.unsavedTradeBatches, batches)
  const next = { ...cur }
  if (remaining.length) next.unsavedTradeBatches = remaining
  else delete next.unsavedTradeBatches
  writeRawHoldingsSyncMeta(portfolioId, next, storage)
  return next
}
export function removeUnsavedHoldingsTradeBatch(portfolioId, batchLoggedAt, storage = null) {
  const stamp = readTradeBatchStamp(batchLoggedAt)
  return stamp
    ? releaseUnsavedTradeBatches(portfolioId, [stamp], storage)
    : readHoldingsSyncMeta(portfolioId, storage)
}
export function acknowledgeSameHoldingsConflict({ portfolioId, holdings, storage = null }) {
  const cur = readHoldingsSyncMeta(portfolioId, storage)
  if (cur?.conflict?.kind !== 'same-holdings-trades') {
    return { status: 'noop', needsSave: false, meta: cur }
  }
  const c = cur.conflict
  const acked = c.localTradeBatches?.length
    ? c.localTradeBatches
    : (c.localTrades || []).map((r) => r?.loggedAt)
  const afterRelease = releaseUnsavedTradeBatches(portfolioId, acked, storage)
  const remaining = afterRelease?.unsavedTradeBatches || []
  const localFp = Array.isArray(holdings)
    ? stableHashHoldingsForCloudSync(holdings)
    : c.cloudFingerprint
  const needsSave = localFp !== c.cloudFingerprint || remaining.length > 0
  const nextMeta = {
    schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
    baseVersion: c.cloudVersion,
    baseFingerprint: c.cloudFingerprint,
    pendingFingerprint: null,
    dirty: needsSave,
    conflict: null,
    ...(remaining.length ? { unsavedTradeBatches: remaining } : {}),
  }
  clearSentHoldingsSinceBase(portfolioId, storage)
  clearConflictCloudHoldings(portfolioId)
  writeHoldingsSyncMeta(portfolioId, nextMeta, storage)
  return { status: 'acknowledged', needsSave, meta: nextMeta }
}

/**
 * @param {string} portfolioId
 * @param {Storage | null} [storage]
 */
export function readHoldingsSyncMeta(portfolioId, storage = null) {
  const target = resolveStorage(storage)
  if (!target) return null
  try {
    const raw = target.getItem(getHoldingsSyncKey(portfolioId))
    return raw == null ? null : normalizeHoldingsSyncMeta(JSON.parse(raw))
  } catch {
    return null
  }
}

/**
 * Single safe writer: always preserves existing `unsavedTradeBatches` and forces `dirty: true`
 * while any remain. Call `releaseUnsavedTradeBatches` explicitly for the 5 allowed exits.
 * @param {string} portfolioId
 * @param {unknown} meta
 * @param {Storage | null} [storage]
 */
export function writeHoldingsSyncMeta(portfolioId, meta, storage = null) {
  const normalized = normalizeHoldingsSyncMeta(meta)
  if (!normalized) return false
  const existing = readHoldingsSyncMeta(portfolioId, storage)
  const unsaved = normalizeBatchList([
    ...(existing?.unsavedTradeBatches || []),
    ...(normalized.unsavedTradeBatches || []),
  ])
  return writeRawHoldingsSyncMeta(
    portfolioId,
    {
      ...normalized,
      ...(unsaved.length ? { unsavedTradeBatches: unsaved, dirty: true } : {}),
    },
    storage
  )
}

/**
 * QA F6 (Qwen) / design §6: before the FIRST versioned arbitration (no sync meta yet) ever adopts cloud
 * or opens a migration conflict, snapshot the current local rows to a one-off backup key so a wrong
 * decision — or a later manual "adopt cloud" — can never make the pre-migration local edits unrecoverable.
 * No-op when there are no real local rows to preserve.
 * @param {string} portfolioId
 * @param {unknown} holdings
 * @param {string} timestamp
 * @param {Storage | null} [storage]
 */
export function writeHoldingsPreMigrationBackup(portfolioId, holdings, timestamp, storage = null) {
  const target = resolveStorage(storage)
  if (!target || !Array.isArray(holdings) || holdings.length === 0) return false
  const stamp = String(timestamp || '').replace(/[^0-9A-Za-z-]+/g, '')
  try {
    target.setItem(`holdings-pre-migration-${portfolioId}-${stamp}`, JSON.stringify(holdings))
    return true
  } catch {
    return false
  }
}

/**
 * @param {string} portfolioId
 * @param {Storage | null} [storage]
 */
export function hasStoredHoldingsKey(portfolioId, storage = null) {
  const target = resolveStorage(storage)
  if (!target) return false
  try {
    return target.getItem(getHoldingsStorageKey(portfolioId)) != null
  } catch {
    return false
  }
}

/**
 * Read the stored holdings array for a portfolio, or `null` when missing/unreadable.
 * @param {string} portfolioId
 * @param {Storage | null} [storage]
 * @returns {any[] | null}
 */
export function readStoredHoldingsForSync(portfolioId, storage = null) {
  const target = resolveStorage(storage)
  if (!target || !portfolioId) return null
  try {
    const raw = target.getItem(getHoldingsStorageKey(portfolioId))
    if (raw == null) return null
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** @param {string | null} baseVersion @param {unknown} holdings */
export function createCleanHoldingsSyncMeta(baseVersion, holdings) {
  return {
    schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
    baseVersion: toOpaqueVersion(baseVersion),
    baseFingerprint: stableHashHoldingsForCloudSync(holdings),
    pendingFingerprint: null,
    dirty: false,
    conflict: null,
  }
}

/**
 * In-memory cache of the host holdings snapshot behind an active conflict banner.
 * Never persisted to localStorage: after a reload without a fresh host snapshot, the banner
 * drops any stale diff list and reports `diffIncomplete: true` instead.
 * @type {Map<string, { cloudVersion: string | null, cloudFingerprint: string, holdings: any[] }>}
 */
const conflictCloudHoldingsCache = new Map()

/**
 * @param {string} portfolioId
 * @param {{ cloudVersion?: string | null, cloudFingerprint?: string, holdings?: any[] } | null} entry
 */
export function setConflictCloudHoldings(portfolioId, entry) {
  const pid = String(portfolioId || '').trim()
  if (!pid || !entry || !Array.isArray(entry.holdings)) return
  conflictCloudHoldingsCache.set(pid, {
    cloudVersion: toOpaqueVersion(entry.cloudVersion),
    cloudFingerprint: String(
      entry.cloudFingerprint || stableHashHoldingsForCloudSync(entry.holdings)
    ),
    holdings: entry.holdings,
  })
}

/** @param {string} portfolioId */
export function clearConflictCloudHoldings(portfolioId) {
  const pid = String(portfolioId || '').trim()
  if (!pid) return
  conflictCloudHoldingsCache.delete(pid)
}

/**
 * @param {string} portfolioId
 * @param {Record<string, any> | null | undefined} conflict
 * @returns {any[] | null}
 */
export function getConflictCloudHoldings(portfolioId, conflict) {
  const pid = String(portfolioId || '').trim()
  if (!pid || !conflict) return null
  const entry = conflictCloudHoldingsCache.get(pid)
  if (!entry || !Array.isArray(entry.holdings)) return null
  if (
    conflict.cloudFingerprint &&
    entry.cloudFingerprint &&
    entry.cloudFingerprint !== conflict.cloudFingerprint
  ) {
    return null
  }
  if (
    conflict.cloudVersion != null &&
    entry.cloudVersion != null &&
    toOpaqueVersion(conflict.cloudVersion) !== entry.cloudVersion
  ) {
    return null
  }
  return entry.holdings
}

/**
 * @param {string} portfolioId
 * @param {Record<string, any> | null | undefined} conflict
 * @param {unknown} localHoldings
 */
export function refreshConflictWithLocalHoldings(portfolioId, conflict, localHoldings) {
  if (!conflict || typeof conflict !== 'object') return null
  if (conflict.kind === 'same-holdings-trades') return normalizeConflict(conflict)
  const nextLocalCount = Array.isArray(localHoldings) ? localHoldings.length : conflict.localCount
  const cloudHoldings = getConflictCloudHoldings(portfolioId, conflict)
  if (cloudHoldings && Array.isArray(localHoldings)) {
    return normalizeConflict({
      ...conflict,
      cloudCount: cloudHoldings.length,
      localCount: nextLocalCount,
      diff: summarizeHoldingsConflictDiff(localHoldings, cloudHoldings),
      diffIncomplete: false,
    })
  }
  const { diff: _staleDiff, ...rest } = conflict
  return normalizeConflict({
    ...rest,
    ...(nextLocalCount != null ? { localCount: nextLocalCount } : {}),
    diffIncomplete: true,
  })
}

/**
 * @param {string} portfolioId
 * @param {unknown} holdings
 * @param {Storage | null} [storage]
 */
export function markHoldingsSyncDirty(portfolioId, holdings, storage = null) {
  const current = readHoldingsSyncMeta(portfolioId, storage)
  const nextConflict = current?.conflict
    ? refreshConflictWithLocalHoldings(portfolioId, current.conflict, holdings)
    : null
  const next = {
    schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
    baseVersion: current?.baseVersion ?? null,
    baseFingerprint: current?.baseFingerprint ?? null,
    pendingFingerprint: current?.pendingFingerprint ?? null,
    dirty: true,
    conflict: nextConflict,
    ...(current?.unsavedTradeBatches?.length
      ? { unsavedTradeBatches: current.unsavedTradeBatches }
      : {}),
  }
  writeHoldingsSyncMeta(portfolioId, next, storage)
  return next
}

/**
 * @param {Record<string, any>} args
 */
function createConflictMeta({
  syncMeta,
  cloudVersion,
  cloudFingerprint,
  kind,
  now,
  cloudCount = null,
  localCount = null,
  localHoldings = null,
  cloudHoldings = null,
}) {
  const normalizedCloudCount = toNullableNumber(cloudCount)
  const normalizedLocalCount = toNullableNumber(localCount)
  const diff =
    Array.isArray(localHoldings) && Array.isArray(cloudHoldings)
      ? summarizeHoldingsConflictDiff(localHoldings, cloudHoldings)
      : null
  return {
    schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
    baseVersion: syncMeta?.baseVersion ?? toOpaqueVersion(cloudVersion),
    baseFingerprint: syncMeta?.baseFingerprint ?? cloudFingerprint,
    dirty: true,
    conflict: {
      kind,
      cloudVersion: toOpaqueVersion(cloudVersion),
      cloudFingerprint,
      detectedAt: String(now || ''),
      ...(normalizedCloudCount != null ? { cloudCount: normalizedCloudCount } : {}),
      ...(normalizedLocalCount != null ? { localCount: normalizedLocalCount } : {}),
      ...(diff ? { diff } : {}),
    },
    ...(syncMeta?.unsavedTradeBatches?.length
      ? { unsavedTradeBatches: syncMeta.unsavedTradeBatches }
      : {}),
  }
}

/**
 * Pure boot arbiter. Versions are opaque equality tokens; they are never parsed or ordered.
 * @param {Record<string, any>} args
 */
export function arbitrateHoldingsBootstrap({
  localHoldings,
  cloudHoldings,
  cloudVersion,
  cloudAvailable,
  localKeyExists,
  localIsSeedFallback,
  syncMeta,
  tradeReceipts = null,
  tradeLog = [],
  now,
}) {
  if (!cloudAvailable || !Array.isArray(cloudHoldings)) {
    return {
      decision: 'defer',
      migration: !syncMeta,
      shouldAdoptCloud: false,
      shouldWriteMeta: false,
      canAutoSave: false,
      nextMeta: syncMeta || null,
    }
  }

  const normalizedVersion = toOpaqueVersion(cloudVersion)
  const localFingerprint = stableHashHoldingsForCloudSync(localHoldings)
  const cloudFingerprint = stableHashHoldingsForCloudSync(cloudHoldings)
  const normalizedMeta = normalizeHoldingsSyncMeta(syncMeta)

  if (!normalizedMeta) {
    if (!localKeyExists || localIsSeedFallback) {
      return {
        decision: 'adopt-cloud',
        migration: true,
        shouldAdoptCloud: true,
        shouldWriteMeta: true,
        canAutoSave: false,
        nextMeta: createCleanHoldingsSyncMeta(normalizedVersion, cloudHoldings),
      }
    }

    if (normalizedVersion == null) {
      const nextMeta = {
        schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
        baseVersion: null,
        baseFingerprint: cloudFingerprint,
        dirty: true,
        conflict: null,
      }
      return {
        decision: 'keep-local',
        migration: true,
        shouldAdoptCloud: false,
        shouldWriteMeta: true,
        canAutoSave: true,
        nextMeta,
      }
    }

    if (localFingerprint === cloudFingerprint) {
      return {
        decision: 'metadata-only',
        migration: true,
        shouldAdoptCloud: false,
        shouldWriteMeta: true,
        canAutoSave: false,
        nextMeta: createCleanHoldingsSyncMeta(normalizedVersion, localHoldings),
      }
    }

    const nextMeta = createConflictMeta({
      syncMeta: null,
      cloudVersion: normalizedVersion,
      cloudFingerprint,
      kind: 'migration',
      now,
      localHoldings,
      cloudHoldings,
    })
    return {
      decision: 'conflict',
      migration: true,
      shouldAdoptCloud: false,
      shouldWriteMeta: true,
      canAutoSave: false,
      nextMeta,
    }
  }

  if (normalizedMeta.conflict?.kind === 'same-holdings-trades') {
    const c = normalizedMeta.conflict
    const ls = c.localTradeBatches?.length
      ? buildTradeSnapshot(c.localTradeBatches, tradeLog)
      : null
    const rs = c.remoteTradeBatches?.length
      ? buildTradeSnapshot(c.remoteTradeBatches, tradeLog)
      : null
    const conflict = normalizeConflict({
      ...c,
      localTrades: ls?.rows.length ? ls.rows : c.localTrades,
      localTradesMore: ls?.rows.length ? ls.more : c.localTradesMore,
      remoteTrades: rs?.rows.length ? rs.rows : c.remoteTrades,
      remoteTradesMore: rs?.rows.length ? rs.more : c.remoteTradesMore,
    })
    return {
      decision: 'conflict',
      migration: false,
      shouldAdoptCloud: false,
      shouldWriteMeta: JSON.stringify(conflict) !== JSON.stringify(c),
      canAutoSave: false,
      nextMeta: { ...normalizedMeta, conflict },
    }
  }

  if (localFingerprint === cloudFingerprint) {
    const unsaved = normalizedMeta.unsavedTradeBatches || []
    const unreceived = unsaved.length ? findUnreceivedBatches(unsaved, tradeReceipts) : []
    const releasedTradeBatches = subtractBatches(unsaved, unreceived)
    if (unreceived.length) {
      if (
        normalizedMeta.baseVersion != null &&
        normalizedVersion === normalizedMeta.baseVersion &&
        releasedTradeBatches.length === 0
      ) {
        return {
          decision: 'keep-local',
          migration: false,
          shouldAdoptCloud: false,
          shouldWriteMeta: true,
          canAutoSave: true,
          ...(releasedTradeBatches.length ? { releasedTradeBatches } : {}),
          nextMeta: {
            ...normalizedMeta,
            dirty: true,
            conflict: null,
            unsavedTradeBatches: unreceived,
          },
        }
      }
      return {
        decision: 'conflict',
        migration: false,
        shouldAdoptCloud: false,
        shouldWriteMeta: true,
        canAutoSave: false,
        releasedTradeBatches,
        nextMeta: buildSameHoldingsConflictMeta({
          syncMeta: normalizedMeta,
          cloudVersion: normalizedVersion,
          cloudFingerprint,
          unreceivedBatches: unreceived,
          excludeBatches: unsaved,
          tradeReceipts,
          tradeLog,
          now,
        }),
      }
    }
    return {
      decision: 'metadata-only',
      migration: false,
      shouldAdoptCloud: false,
      shouldWriteMeta: true,
      canAutoSave: false,
      ...(releasedTradeBatches.length ? { releasedTradeBatches } : {}),
      nextMeta: createCleanHoldingsSyncMeta(normalizedVersion, localHoldings),
    }
  }

  const effectiveDirty =
    normalizedMeta.dirty ||
    normalizedMeta.conflict != null ||
    Boolean(normalizedMeta.unsavedTradeBatches?.length) ||
    localFingerprint !== normalizedMeta.baseFingerprint
  const tokenUnchanged = normalizedVersion === normalizedMeta.baseVersion

  if (tokenUnchanged && !effectiveDirty) {
    return {
      decision: 'keep-local',
      quadrant: 'unchanged-clean',
      migration: false,
      shouldAdoptCloud: false,
      shouldWriteMeta: true,
      canAutoSave: false,
      nextMeta: createCleanHoldingsSyncMeta(normalizedMeta.baseVersion, localHoldings),
    }
  }

  if (tokenUnchanged && effectiveDirty) {
    const nextMeta = { ...normalizedMeta, dirty: true }
    return {
      decision: normalizedMeta.conflict ? 'conflict' : 'keep-local',
      quadrant: 'unchanged-dirty',
      migration: false,
      shouldAdoptCloud: false,
      shouldWriteMeta: true,
      canAutoSave: normalizedMeta.conflict == null,
      nextMeta,
    }
  }

  // 主機檔案不在時 api/brain.js 也回 200、空清單、沒有版本號。這台同步過而且有持股，就要問，不可以跟著清空。
  const cloudVanished =
    cloudHoldings.length === 0 &&
    normalizedVersion == null &&
    normalizedMeta.baseVersion != null &&
    Array.isArray(localHoldings) &&
    localHoldings.length > 0
  if (!effectiveDirty && !cloudVanished) {
    return {
      decision: 'adopt-cloud',
      quadrant: 'changed-clean',
      migration: false,
      shouldAdoptCloud: true,
      shouldWriteMeta: true,
      canAutoSave: false,
      nextMeta: createCleanHoldingsSyncMeta(normalizedVersion, cloudHoldings),
    }
  }

  const nextMeta = createConflictMeta({
    syncMeta: normalizedMeta,
    cloudVersion: normalizedVersion,
    cloudFingerprint,
    kind: 'concurrent',
    now,
    localHoldings,
    cloudHoldings,
  })
  return {
    decision: 'conflict',
    quadrant: 'changed-dirty',
    migration: false,
    shouldAdoptCloud: false,
    shouldWriteMeta: true,
    canAutoSave: false,
    nextMeta,
  }
}

/** @param {Record<string, any>} args */
export async function fetchCloudHoldingsSnapshot({ fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('holdings cloud fetch unavailable')
  const response = await fetchImpl(API_ENDPOINTS.BRAIN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'load-holdings' }),
  })
  if (!response || response.ok === false) {
    const error = new Error('load-holdings failed')
    error.status = response?.status
    throw error
  }
  const body = await response.json()
  const hasVersion = Object.prototype.hasOwnProperty.call(body || {}, 'version')
  if (
    !Array.isArray(body?.holdings) ||
    !hasVersion ||
    body?.degraded === true ||
    body?.storage?.writable === false
  ) {
    throw new Error('load-holdings returned an unavailable snapshot')
  }
  return {
    holdings: body.holdings,
    version: toOpaqueVersion(body.version),
    tradeReceipts: Array.isArray(body.tradeReceipts) ? body.tradeReceipts : null,
  }
}

/**
 * #1387: a caller whose authority is gone (an import paused after it captured the rows)
 * gets this instead of any metadata commit, onMetaChange or success status.
 * @param {string} portfolioId @param {Storage | null} storage */
function supersededResult(portfolioId, storage) {
  return { status: 'superseded', meta: readHoldingsSyncMeta(portfolioId, storage) }
}

const MAX_LOST_RESPONSE_RETRIES = 3
/**
 * In-memory history of holdings fingerprints sent by this device since the current host baseVersion.
 * Used to distinguish our own earlier in-flight saves from another device's concurrent writes when
 * multiple quick saves race and settle out of order. Never persisted to localStorage.
 * Keyed by the device's storage, so what another device sent is never taken for our own.
 * @type {WeakMap<object, Map<string, { baseVersion: string | null, fingerprints: Set<string> }>>}
 */
let sentHoldingsSinceBase = new WeakMap()

/** @param {Storage | null} storage */
function sentHoldingsForDevice(storage) {
  const target = resolveStorage(storage)
  if (!target) return new Map()
  const known = sentHoldingsSinceBase.get(target) ?? new Map()
  sentHoldingsSinceBase.set(target, known)
  return known
}

/** @param {string} portfolioId @param {Storage | null} storage */
function clearSentHoldingsSinceBase(portfolioId, storage) {
  sentHoldingsForDevice(storage).delete(String(portfolioId || '').trim())
}

/** @param {Record<string, any>} args */
async function reconcileHoldingsVersionConflict({
  portfolioId,
  holdings,
  previousMeta,
  expectedVersion,
  priorPendingFingerprint = null,
  capturedTradeBatches = [],
  lostResponseRetryCount = 0,
  confirmEmpty = false,
  confirmOverwrite = false,
  fetchImpl,
  storage,
  tradeLog = [],
  now,
  onMetaChange,
  canCommit,
  canAdvanceBase,
}) {
  let cloud
  try {
    cloud = await fetchCloudHoldingsSnapshot({ fetchImpl })
  } catch {
    if (!canCommit()) return supersededResult(portfolioId, storage)
    return { status: 'deferred', meta: previousMeta }
  }
  if (!canCommit()) return supersededResult(portfolioId, storage)

  const latestMeta = readHoldingsSyncMeta(portfolioId, storage) || previousMeta
  const cloudFingerprint = stableHashHoldingsForCloudSync(cloud.holdings)
  const localFingerprint = stableHashHoldingsForCloudSync(holdings)
  const storedLocal = readStoredHoldingsForSync(portfolioId, storage)
  const matchingLocalHoldings =
    cloudFingerprint === localFingerprint
      ? holdings
      : Array.isArray(storedLocal) &&
          stableHashHoldingsForCloudSync(storedLocal) === cloudFingerprint
        ? storedLocal
        : null
  if (matchingLocalHoldings) {
    return resolveMatchingCloudHoldings({
      portfolioId,
      holdings: matchingLocalHoldings,
      cloud,
      meta: latestMeta,
      tradeLog,
      now,
      storage,
      onMetaChange,
    })
  }

  const sameVersion = toOpaqueVersion(cloud.version) === toOpaqueVersion(expectedVersion)
  const retryCount = toNullableNumber(lostResponseRetryCount) ?? 0
  const sentMap = sentHoldingsForDevice(storage).get(portfolioId)?.fingerprints
  const matchedSentBatches = sentMap?.has(cloudFingerprint)
    ? sentMap.get(cloudFingerprint)
    : priorPendingFingerprint && cloudFingerprint === priorPendingFingerprint
      ? capturedTradeBatches
      : undefined
  const isConfirmedLostResponse =
    matchedSentBatches !== undefined &&
    (matchedSentBatches.length === 0 ||
      findUnreceivedBatches(matchedSentBatches, cloud.tradeReceipts).length === 0)
  if (!sameVersion && isConfirmedLostResponse && retryCount < MAX_LOST_RESPONSE_RETRIES) {
    if (matchedSentBatches.length > 0) {
      const afterRelease = releaseUnsavedTradeBatches(portfolioId, matchedSentBatches, storage)
      const nextMeta = { ...(afterRelease || latestMeta), baseVersion: cloud.version }
      writeHoldingsSyncMeta(portfolioId, nextMeta, storage)
      onMetaChange?.(nextMeta)
    }
    return saveVersionedHoldings({
      portfolioId,
      holdings,
      fetchImpl,
      storage,
      tradeLog,
      confirmOverwrite,
      confirmEmpty,
      expectedVersionOverride: cloud.version,
      now,
      onMetaChange,
      canCommit,
      canAdvanceBase,
      _lostResponseRetryCount: retryCount + 1,
    })
  }
  // After this device legitimately emptied the host, api/brain.js still blocks the next buy
  // with 409 unless confirmEmpty is set. Retry once silently when version and empty base match.
  if (
    sameVersion &&
    cloud.holdings.length === 0 &&
    previousMeta?.baseFingerprint === '[]' &&
    !confirmEmpty
  ) {
    return saveVersionedHoldings({
      portfolioId,
      holdings,
      fetchImpl,
      storage,
      confirmOverwrite,
      confirmEmpty: true,
      expectedVersionOverride: cloud.version,
      now,
      onMetaChange,
      canCommit,
    })
  }

  const conflictMeta = createConflictMeta({
    syncMeta: latestMeta,
    cloudVersion: cloud.version,
    cloudFingerprint,
    kind: sameVersion ? 'shrink' : 'concurrent',
    now,
    localHoldings: holdings,
    cloudHoldings: cloud.holdings,
    ...(sameVersion ? { cloudCount: cloud.holdings.length, localCount: holdings.length } : {}),
  })
  setConflictCloudHoldings(portfolioId, {
    cloudVersion: cloud.version,
    cloudFingerprint,
    holdings: cloud.holdings,
  })
  writeHoldingsSyncMeta(portfolioId, conflictMeta, storage)
  onMetaChange?.(conflictMeta)
  return { status: 'conflict', meta: conflictMeta, cloudHoldings: cloud.holdings }
}

/**
 * Shared client producer for every holdings cloud mutation.
 * `canCommit` is checked right before each metadata commit and success status, with no
 * await in between; callers without an import-epoch capture keep the default.
 * @param {Record<string, any>} args
 */
export async function saveVersionedHoldings({
  portfolioId,
  holdings,
  fetchImpl = globalThis.fetch,
  storage = null,
  tradeLog = [],
  confirmOverwrite = false,
  confirmEmpty = false,
  expectedVersionOverride,
  now = new Date().toISOString(),
  onMetaChange,
  canCommit = () => true,
  canAdvanceBase = () => false,
  _lostResponseRetryCount = 0,
  _capturedTradeBatchesOverride,
} = {}) {
  if (!portfolioId || !Array.isArray(holdings) || typeof fetchImpl !== 'function') {
    return { status: 'deferred', meta: null }
  }

  let meta = readHoldingsSyncMeta(portfolioId, storage)
  const hasExpectedOverride = Object.prototype.hasOwnProperty.call(
    arguments[0] || {},
    'expectedVersionOverride'
  )

  if (!hasExpectedOverride && (!meta || meta.baseFingerprint == null)) {
    let cloud
    try {
      cloud = await fetchCloudHoldingsSnapshot({ fetchImpl })
    } catch {
      if (!canCommit()) return supersededResult(portfolioId, storage)
      const dirtyMeta = markHoldingsSyncDirty(portfolioId, holdings, storage)
      onMetaChange?.(dirtyMeta)
      return { status: 'deferred', meta: dirtyMeta }
    }
    if (!canCommit()) return supersededResult(portfolioId, storage)
    const arbitration = arbitrateHoldingsBootstrap({
      localHoldings: holdings,
      cloudHoldings: cloud.holdings,
      cloudVersion: cloud.version,
      cloudAvailable: true,
      localKeyExists: true,
      localIsSeedFallback: false,
      syncMeta: meta?.unsavedTradeBatches?.length ? meta : null,
      tradeReceipts: cloud.tradeReceipts,
      tradeLog,
      now,
    })
    meta = arbitration.nextMeta
    if (arbitration.decision === 'conflict' && meta?.conflict) {
      setConflictCloudHoldings(portfolioId, {
        cloudVersion: cloud.version,
        cloudFingerprint: meta.conflict.cloudFingerprint,
        holdings: cloud.holdings,
      })
    } else if (meta && !meta.conflict) {
      clearConflictCloudHoldings(portfolioId)
    }
    if (arbitration.releasedTradeBatches?.length) {
      releaseUnsavedTradeBatches(portfolioId, arbitration.releasedTradeBatches, storage)
    }
    if (meta) writeHoldingsSyncMeta(portfolioId, meta, storage)
    onMetaChange?.(meta)
    if (!arbitration.canAutoSave) {
      return {
        status: arbitration.decision === 'metadata-only' ? 'clean' : arbitration.decision,
        meta,
        cloudHoldings: cloud.holdings,
      }
    }
  }

  if (!canCommit()) return supersededResult(portfolioId, storage)
  meta = meta || markHoldingsSyncDirty(portfolioId, holdings, storage)
  const priorPendingFingerprint = meta?.pendingFingerprint ?? null
  const dirtyMeta = {
    ...meta,
    dirty: true,
    pendingFingerprint: stableHashHoldingsForCloudSync(holdings),
  }
  writeHoldingsSyncMeta(portfolioId, dirtyMeta, storage)
  onMetaChange?.(dirtyMeta)
  const expectedVersion = hasExpectedOverride
    ? toOpaqueVersion(expectedVersionOverride)
    : dirtyMeta.baseVersion

  const capturedTradeBatches = Array.isArray(_capturedTradeBatchesOverride)
    ? normalizeBatchList(_capturedTradeBatchesOverride)
    : normalizeBatchList(dirtyMeta.unsavedTradeBatches)
  const sentHoldings = sentHoldingsForDevice(storage)
  const sentRecord = sentHoldings.get(portfolioId)
  if (!sentRecord || (!hasExpectedOverride && sentRecord.baseVersion !== dirtyMeta.baseVersion)) {
    sentHoldings.set(portfolioId, {
      baseVersion: dirtyMeta.baseVersion,
      fingerprints: new Map(),
    })
  }
  sentHoldings
    .get(portfolioId)
    ?.fingerprints.set(dirtyMeta.pendingFingerprint, capturedTradeBatches)

  let response
  try {
    response = await fetchImpl(API_ENDPOINTS.BRAIN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'save-holdings',
        data: holdings,
        expectedVersion,
        ...(capturedTradeBatches.length > 0 ? { tradeBatches: capturedTradeBatches } : {}),
        ...(confirmOverwrite ? { confirmOverwrite: true } : {}),
        ...(confirmEmpty ? { confirmEmpty: true } : {}),
      }),
    })
  } catch {
    if (!canCommit()) return supersededResult(portfolioId, storage)
    return { status: 'deferred', meta: dirtyMeta }
  }

  if (response?.status === 409) {
    if (!canCommit()) return supersededResult(portfolioId, storage)
    return reconcileHoldingsVersionConflict({
      portfolioId,
      holdings,
      previousMeta: dirtyMeta,
      expectedVersion,
      priorPendingFingerprint,
      capturedTradeBatches,
      lostResponseRetryCount: _lostResponseRetryCount,
      confirmEmpty,
      confirmOverwrite,
      fetchImpl,
      storage,
      tradeLog,
      now,
      onMetaChange,
      canCommit,
      canAdvanceBase,
    })
  }

  if (!response || response.ok === false) {
    return { status: 'deferred', meta: dirtyMeta }
  }

  let body
  try {
    body = await response.json()
  } catch {
    return { status: 'deferred', meta: dirtyMeta }
  }
  if (
    body?.ok !== true ||
    !Object.prototype.hasOwnProperty.call(body || {}, 'version') ||
    body.version == null
  ) {
    return { status: 'deferred', meta: dirtyMeta }
  }

  const canCommitNow = canCommit()
  const canAdvanceBaseNow = !canCommitNow && canAdvanceBase()
  if (!canCommitNow && !canAdvanceBaseNow) return supersededResult(portfolioId, storage)
  // A historical receipt is not the current sync state: never let it replace newer meta.
  // It does prove the host now holds this older save, so move only the base forward and keep the
  // newer rows marked unsent. Otherwise a reload mistakes our own save for another device's.
  const afterRelease = releaseUnsavedTradeBatches(portfolioId, capturedTradeBatches, storage)
  const remainingAfterSave = afterRelease?.unsavedTradeBatches || []
  if (!canCommitNow) {
    if (
      canAdvanceBaseNow &&
      afterRelease?.dirty &&
      !afterRelease.conflict &&
      toOpaqueVersion(afterRelease.baseVersion) === expectedVersion
    ) {
      writeHoldingsSyncMeta(
        portfolioId,
        {
          ...afterRelease,
          baseVersion: toOpaqueVersion(body.version),
          baseFingerprint: stableHashHoldingsForCloudSync(holdings),
        },
        storage
      )
    }
    return supersededResult(portfolioId, storage)
  }
  const cleanMeta = {
    ...createCleanHoldingsSyncMeta(toOpaqueVersion(body.version), holdings),
    ...(remainingAfterSave.length > 0
      ? { dirty: true, unsavedTradeBatches: remainingAfterSave }
      : {}),
  }
  clearSentHoldingsSinceBase(portfolioId, storage)
  clearConflictCloudHoldings(portfolioId)
  writeHoldingsSyncMeta(portfolioId, cleanMeta, storage)
  onMetaChange?.(cleanMeta)
  return { status: 'saved', meta: cleanMeta }
}

/**
 * Explicit conflict action: refetch a fresh token, then CAS the current local rows.
 * @param {Record<string, any>} args
 */
export async function overwriteCloudHoldingsWithLocal(args = {}) {
  const canCommit = args.canCommit || (() => true)
  const capturedBatches = normalizeBatchList(
    readHoldingsSyncMeta(args.portfolioId, args.storage)?.unsavedTradeBatches
  )
  let cloud
  try {
    cloud = await fetchCloudHoldingsSnapshot({ fetchImpl: args.fetchImpl })
  } catch {
    if (!canCommit()) return supersededResult(args.portfolioId, args.storage)
    return { status: 'deferred', meta: readHoldingsSyncMeta(args.portfolioId, args.storage) }
  }
  if (!canCommit()) return supersededResult(args.portfolioId, args.storage)
  const mergedLocal = mergeHoldingsTargetOrigin(args.holdings, cloud.holdings)
  const mergedArgs = mergedLocal === args.holdings ? args : { ...args, holdings: mergedLocal }
  if (
    stableHashHoldingsForCloudSync(cloud.holdings) === stableHashHoldingsForCloudSync(mergedLocal)
  ) {
    const out = resolveMatchingCloudHoldings({
      portfolioId: args.portfolioId,
      holdings: mergedLocal,
      cloud,
      meta: readHoldingsSyncMeta(args.portfolioId, args.storage),
      batchesToCheck: capturedBatches,
      tradeLog: args.tradeLog || [],
      now: args.now || new Date().toISOString(),
      storage: args.storage,
      onMetaChange: args.onMetaChange,
    })
    return mergedLocal === args.holdings ? out : { ...out, holdings: mergedLocal }
  }
  const result = await saveVersionedHoldings({
    ...mergedArgs,
    expectedVersionOverride: cloud.version,
    _capturedTradeBatchesOverride: capturedBatches,
    confirmOverwrite: true,
    confirmEmpty:
      (Array.isArray(mergedLocal) && mergedLocal.length === 0) ||
      (Array.isArray(cloud.holdings) && cloud.holdings.length === 0),
  })
  return mergedLocal === args.holdings ? result : { ...result, holdings: mergedLocal }
}

/**
 * Explicit conflict action: adopt the latest cloud rows locally, then mark the exact rows clean.
 * @param {Record<string, any>} args
 */
export async function adoptCloudHoldingsLocally({
  portfolioId,
  fetchImpl = globalThis.fetch,
  normalizeHoldings = (rows) => rows,
  persistHoldings,
  localHoldings = null,
  storage = null,
  onMetaChange,
} = {}) {
  let cloud
  try {
    cloud = await fetchCloudHoldingsSnapshot({ fetchImpl })
  } catch {
    return { status: 'deferred', meta: readHoldingsSyncMeta(portfolioId, storage) }
  }
  const normalized = normalizeHoldings(cloud.holdings)
  if (!Array.isArray(normalized) || typeof persistHoldings !== 'function') {
    return { status: 'deferred', meta: readHoldingsSyncMeta(portfolioId, storage) }
  }
  let effectiveLocal = Array.isArray(localHoldings) ? localHoldings : null
  if (!effectiveLocal) {
    const target = resolveStorage(storage)
    try {
      const raw = target?.getItem(getHoldingsStorageKey(portfolioId))
      const parsed = raw ? JSON.parse(raw) : null
      if (Array.isArray(parsed)) effectiveLocal = parsed
    } catch {
      effectiveLocal = null
    }
  }
  const merged = mergeHoldingsTargetOrigin(normalized, effectiveLocal)
  await persistHoldings(merged)
  const cleanMeta = createCleanHoldingsSyncMeta(cloud.version, merged)
  clearSentHoldingsSinceBase(portfolioId, storage)
  releaseUnsavedTradeBatches(portfolioId, 'all', storage)
  writeHoldingsSyncMeta(portfolioId, cleanMeta, storage)
  onMetaChange?.(cleanMeta)
  return { status: 'adopted', meta: cleanMeta, holdings: merged }
}

// Lightweight module-level channel bridging tradeApply / usePortfolioPersistence / Step 4 UI
// without editing TradeWizard.jsx.
/** @typedef {'idle' | 'pending' | 'saving' | 'saved' | 'failed' | 'blocked' | 'adopted' | 'local-only'} HoldingsCloudSyncStatus */
/** @type {Set<string>} */
const immediateSaveRequests = new Set()
/** @type {Map<string, HoldingsCloudSyncStatus>} */
const cloudSyncStatusByPortfolio = new Map()
/** @type {Map<string, { cloudEnabled?: boolean, isCloudEnabled?: () => boolean, retry: () => any }>} */
const cloudSaveRuntimes = new Map()
/** @type {Set<() => void>} */
const cloudSyncStatusListeners = new Set()

function notifyCloudSyncStatusListeners() {
  for (const listener of cloudSyncStatusListeners) listener()
}

/**
 * @param {string} pid
 * @param {{ cloudEnabled?: boolean, isCloudEnabled?: () => boolean } | undefined} runtime
 */
function resolveRuntimeCloudEnabled(pid, runtime) {
  if (typeof runtime?.isCloudEnabled === 'function') return Boolean(runtime.isCloudEnabled())
  if (runtime && typeof runtime.cloudEnabled === 'boolean') return runtime.cloudEnabled
  return pid === OWNER_PORTFOLIO_ID
}

/** @param {string} portfolioId */
export function requestImmediateHoldingsCloudSave(portfolioId) {
  const pid = String(portfolioId || '').trim()
  if (!pid) return
  const runtime = cloudSaveRuntimes.get(pid)
  if (pid !== OWNER_PORTFOLIO_ID && !resolveRuntimeCloudEnabled(pid, runtime)) {
    publishHoldingsCloudSyncStatus(pid, 'local-only')
    return
  }
  immediateSaveRequests.add(pid)
  publishHoldingsCloudSyncStatus(pid, 'saving')
}

/** @param {string} portfolioId */
export function hasImmediateHoldingsCloudSave(portfolioId) {
  const pid = String(portfolioId || '').trim()
  return Boolean(pid && immediateSaveRequests.has(pid))
}

/** @param {string} portfolioId */
export function consumeImmediateHoldingsCloudSave(portfolioId) {
  const pid = String(portfolioId || '').trim()
  if (!pid || !immediateSaveRequests.has(pid)) return false
  immediateSaveRequests.delete(pid)
  return true
}

/**
 * @param {string} portfolioId
 * @param {HoldingsCloudSyncStatus} status
 */
export function publishHoldingsCloudSyncStatus(portfolioId, status) {
  const pid = String(portfolioId || '').trim()
  if (!pid) return
  if (cloudSyncStatusByPortfolio.get(pid) === status) return
  cloudSyncStatusByPortfolio.set(pid, status)
  notifyCloudSyncStatusListeners()
}

/** @param {string} portfolioId @returns {HoldingsCloudSyncStatus} */
export function getHoldingsCloudSyncStatus(portfolioId) {
  const pid = String(portfolioId || '').trim()
  return pid ? cloudSyncStatusByPortfolio.get(pid) || 'idle' : 'idle'
}

/** @param {() => void} listener */
export function subscribeHoldingsCloudSyncStatus(listener) {
  cloudSyncStatusListeners.add(listener)
  return () => {
    cloudSyncStatusListeners.delete(listener)
  }
}

/**
 * @param {string} portfolioId
 * @param {{ cloudEnabled?: boolean, isCloudEnabled?: () => boolean, retry: () => any }} runtime
 */
export function registerHoldingsCloudSaveRuntime(portfolioId, runtime) {
  const pid = String(portfolioId || '').trim()
  if (!pid) return () => {}
  cloudSaveRuntimes.set(pid, runtime)
  return () => {
    if (cloudSaveRuntimes.get(pid) === runtime) cloudSaveRuntimes.delete(pid)
  }
}

/** @param {string} portfolioId */
export function retryHoldingsCloudSave(portfolioId) {
  const pid = String(portfolioId || '').trim()
  const runtime = pid ? cloudSaveRuntimes.get(pid) : null
  if (!runtime || typeof runtime.retry !== 'function') return undefined
  return runtime.retry()
}

const pendingPostSaveRetryPortfolios = new Set()
export const requestHoldingsPostSaveRetry = (id) => {
  const pid = String(id || '').trim()
  if (pid) pendingPostSaveRetryPortfolios.add(pid)
}
export const consumeHoldingsPostSaveRetry = (id) =>
  Boolean(String(id || '').trim() && pendingPostSaveRetryPortfolios.delete(String(id || '').trim()))

export function __resetHoldingsCloudSyncRuntimeForTests() {
  immediateSaveRequests.clear()
  pendingPostSaveRetryPortfolios.clear()
  cloudSyncStatusByPortfolio.clear()
  cloudSaveRuntimes.clear()
  conflictCloudHoldingsCache.clear()
  sentHoldingsSinceBase = new WeakMap()
  notifyCloudSyncStatusListeners()
}
