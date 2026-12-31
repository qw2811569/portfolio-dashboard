// @ts-check

import { OWNER_PORTFOLIO_ID } from '../constants.js'
import { API_ENDPOINTS } from './apiEndpoints.js'
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'
import { isUndoneTradeRow } from './portfolioListsMerge.js'
import { mergeHoldingsTargetOrigin } from './targetProvenance.js'

const ME_TRADE_LOG_KEY = 'pf-me-log-v2'

/** @param {string} portfolioId */
function isOwnerHoldingsPortfolio(portfolioId) {
  return String(portfolioId || '').trim() === OWNER_PORTFOLIO_ID
}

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
export function collectTradeBatchEntriesByStamps(
  tradeLog,
  batchStamps,
  { activeOnly = false } = {}
) {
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

/** @param {unknown} value */
function normalizeConflictTradeItems(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter(isRecord)
    .map((item) => {
      const code = String(item.code || '').trim()
      const name = String(item.name || code).trim() || code
      const date = String(item.date || '').trim()
      const action = normalizeTradeActionLabel(item.action)
      const qty = toNullableNumber(item.qty)
      const loggedAt = readTradeBatchStamp(item.loggedAt)
      if (!code && !name && qty == null) return null
      return {
        date,
        code,
        name,
        action,
        qty,
        ...(loggedAt ? { loggedAt } : {}),
      }
    })
    .filter(Boolean)
}

/** @param {unknown} value */
function normalizeConflict(value) {
  if (!isRecord(value)) return null
  if (
    value.kind !== 'concurrent' &&
    value.kind !== 'migration' &&
    value.kind !== 'shrink' &&
    value.kind !== 'same-holdings-trades'
  ) {
    return null
  }
  const cloudCount = toNullableNumber(value.cloudCount)
  const localCount = toNullableNumber(value.localCount)
  const diff = normalizeConflictDiff(value.diff)
  const localTrades = normalizeConflictTradeItems(value.localTrades)
  const remoteTrades = normalizeConflictTradeItems(value.remoteTrades)
  const localTradesMore = Math.max(0, toNullableNumber(value.localTradesMore) ?? 0)
  const remoteTradesMore = Math.max(0, toNullableNumber(value.remoteTradesMore) ?? 0)
  const localTradeBatches = collectUniqueTradeBatchStamps(value.localTradeBatches)
  const remoteTradeBatches = collectUniqueTradeBatchStamps(value.remoteTradeBatches)
  return {
    kind: value.kind,
    cloudVersion: toOpaqueVersion(value.cloudVersion),
    cloudFingerprint: String(value.cloudFingerprint || ''),
    detectedAt: String(value.detectedAt || ''),
    ...(cloudCount != null ? { cloudCount } : {}),
    ...(localCount != null ? { localCount } : {}),
    ...(diff ? { diff } : {}),
    ...(value.diffIncomplete === true ? { diffIncomplete: true } : {}),
    ...(localTrades.length > 0 ? { localTrades } : {}),
    ...(localTradesMore > 0 ? { localTradesMore } : {}),
    ...(localTradeBatches.length > 0 ? { localTradeBatches } : {}),
    ...(remoteTrades.length > 0 ? { remoteTrades } : {}),
    ...(remoteTradesMore > 0 ? { remoteTradesMore } : {}),
    ...(remoteTradeBatches.length > 0 ? { remoteTradeBatches } : {}),
  }
}

/** @param {unknown} meta */
function hasUnsavedTradeBatches(meta) {
  return (
    isRecord(meta) && Array.isArray(meta.unsavedTradeBatches) && meta.unsavedTradeBatches.length > 0
  )
}

/** @param {unknown} value */
export function normalizeHoldingsSyncMeta(value) {
  if (!isRecord(value) || value.schemaVersion !== HOLDINGS_SYNC_SCHEMA_VERSION) return null
  const unsavedTradeBatches = collectUniqueTradeBatchStamps(value.unsavedTradeBatches)
  const hasBaseTradeBatches = Array.isArray(value.baseTradeBatches)
  const baseTradeBatches = hasBaseTradeBatches
    ? collectUniqueTradeBatchStamps(value.baseTradeBatches)
    : null
  return {
    schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
    baseVersion: toOpaqueVersion(value.baseVersion),
    baseFingerprint: typeof value.baseFingerprint === 'string' ? value.baseFingerprint : null,
    pendingFingerprint:
      typeof value.pendingFingerprint === 'string' ? value.pendingFingerprint : null,
    dirty: value.dirty === true,
    conflict: normalizeConflict(value.conflict),
    ...(baseTradeBatches !== null ? { baseTradeBatches } : {}),
    ...(unsavedTradeBatches.length > 0 ? { unsavedTradeBatches } : {}),
  }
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
 * @param {string} portfolioId
 * @param {unknown} meta
 * @param {Storage | null} [storage]
 */
export function writeHoldingsSyncMeta(portfolioId, meta, storage = null) {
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

/**
 * Read the stored trade log array for a portfolio, returning `[]` when missing/unreadable.
 * @param {string} portfolioId
 * @param {Storage | null} [storage]
 * @returns {any[]}
 */
function readStoredTradeLogForSync(portfolioId, storage = null) {
  const target = resolveStorage(storage)
  if (!target || !portfolioId) return []
  const key = isOwnerHoldingsPortfolio(portfolioId)
    ? ME_TRADE_LOG_KEY
    : `pf-${portfolioId}-trade-log-v1`
  try {
    const raw = target.getItem(key)
    if (raw == null) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * Check whether both this device (via `unsavedTradeBatches`) and another device (via active
 * trade batches outside `baseTradeBatches` and `unsavedTradeBatches`) recorded trades.
 * Pure set membership — never compares clocks across devices.
 * @param {unknown} tradeLog
 * @param {Record<string, any> | null | undefined} syncMeta
 */
function findSameHoldingsTradeConflictEntries(tradeLog, syncMeta) {
  const empty = {
    hasConflict: false,
    localTrades: [],
    localTradesMore: 0,
    localTradeBatches: [],
    remoteTrades: [],
    remoteTradesMore: 0,
    remoteTradeBatches: [],
  }
  if (!hasUnsavedTradeBatches(syncMeta)) return empty
  const ownStamps = syncMeta.unsavedTradeBatches
  const baseStamps = Array.isArray(syncMeta.baseTradeBatches) ? syncMeta.baseTradeBatches : []
  const localRows = collectTradeBatchEntriesByStamps(tradeLog, ownStamps, { activeOnly: true })
  const remoteRows = findUnseenTradeBatchEntries(tradeLog, {
    ownBatchStamps: ownStamps,
    knownBatchStamps: baseStamps,
    activeOnly: true,
  })
  if (localRows.length === 0 || remoteRows.length === 0) return empty
  const localSnap = buildTradeBatchSnapshot(localRows)
  const remoteSnap = buildTradeBatchSnapshot(remoteRows)
  return {
    hasConflict: true,
    localTrades: localSnap.items,
    localTradesMore: localSnap.more,
    localTradeBatches: collectTradeBatchStamps(localRows),
    remoteTrades: remoteSnap.items,
    remoteTradesMore: remoteSnap.more,
    remoteTradeBatches: collectTradeBatchStamps(remoteRows),
  }
}

/**
 * Sync owner portfolio lists via the caller-injected `syncLists` callback so `holdingsSync.js`
 * never imports `portfolioListsSync.js`. Missing callback fails closed (`ok: false`).
 * @param {{ syncLists?: ((args: { fetchImpl?: typeof fetch }) => Promise<any>) | null, fetchImpl?: typeof fetch }} args
 * @returns {Promise<{ ok: boolean, tradeLog: any[] | null }>}
 */
async function syncPortfolioListsForConflictCheck({ syncLists, fetchImpl }) {
  if (typeof syncLists !== 'function') return { ok: false, tradeLog: null }
  const result = await syncLists({ fetchImpl })
  if (
    result?.ok === true &&
    !result.discarded &&
    !result.skipped &&
    Array.isArray(result.lists?.tradeLog)
  ) {
    return { ok: true, tradeLog: result.lists.tradeLog }
  }
  return { ok: false, tradeLog: null }
}

/**
 * After a lists sync succeeds, check whether the log contains any batch stamp not yet in
 * `baseTradeBatches` or `unsavedTradeBatches`. If none exist, returns immediately without
 * fetching the host. If unfamiliar batches exist, verifies the host holdings version still
 * matches `baseVersion` before adding them to `baseTradeBatches`.
 * For legacy meta lacking `baseTradeBatches`, seeds it from `preSyncTradeLog` first (Rule 6).
 * @param {{
 *   portfolioId?: string,
 *   tradeLog?: unknown,
 *   preSyncTradeLog?: unknown,
 *   fetchImpl?: typeof fetch,
 *   storage?: Storage | null,
 *   canCommit?: () => boolean,
 * }} [args]
 */
export async function reconcileBaseTradeBatchesAfterListsSync({
  portfolioId = OWNER_PORTFOLIO_ID,
  tradeLog = [],
  preSyncTradeLog = null,
  fetchImpl = globalThis.fetch,
  storage = null,
  canCommit = () => true,
} = {}) {
  if (!portfolioId || !canCommit()) return { status: 'skipped', meta: null }
  let meta = readHoldingsSyncMeta(portfolioId, storage)
  if (!meta || meta.baseVersion == null) return { status: 'skipped', meta }

  if (!Array.isArray(meta.baseTradeBatches)) {
    const seededBase = collectTradeBatchStamps(
      Array.isArray(preSyncTradeLog) ? preSyncTradeLog : []
    )
    meta = { ...meta, baseTradeBatches: seededBase }
    if (!canCommit()) return { status: 'superseded', meta }
    writeHoldingsSyncMeta(portfolioId, meta, storage)
  }

  const baseSet = new Set(meta.baseTradeBatches)
  const unsavedSet = new Set(collectUniqueTradeBatchStamps(meta.unsavedTradeBatches))
  const allStamps = collectTradeBatchStamps(tradeLog)
  const unknownStamps = allStamps.filter((stamp) => !baseSet.has(stamp) && !unsavedSet.has(stamp))
  if (unknownStamps.length === 0) return { status: 'no-unknown', meta }

  let cloud
  try {
    cloud = await fetchCloudHoldingsSnapshot({ fetchImpl })
  } catch {
    return { status: 'unchanged', meta }
  }
  if (!canCommit()) return { status: 'superseded', meta }

  const latest = readHoldingsSyncMeta(portfolioId, storage)
  if (
    !latest ||
    latest.baseVersion == null ||
    toOpaqueVersion(cloud.version) !== toOpaqueVersion(latest.baseVersion) ||
    toOpaqueVersion(cloud.version) !== toOpaqueVersion(meta.baseVersion)
  ) {
    return { status: 'version-mismatch', meta: latest }
  }

  const latestUnsavedSet = new Set(collectUniqueTradeBatchStamps(latest.unsavedTradeBatches))
  const verifiedToAdd = unknownStamps.filter((stamp) => !latestUnsavedSet.has(stamp))
  if (verifiedToAdd.length === 0) return { status: 'no-unknown', meta: latest }

  const nextBase = collectUniqueTradeBatchStamps([
    ...(Array.isArray(latest.baseTradeBatches) ? latest.baseTradeBatches : meta.baseTradeBatches),
    ...verifiedToAdd,
  ])
  const updated = { ...latest, baseTradeBatches: nextBase }
  writeHoldingsSyncMeta(portfolioId, updated, storage)
  return { status: 'updated', meta: updated }
}

/**
 * @param {string | null} baseVersion
 * @param {unknown} holdings
 * @param {{ baseTradeBatches?: unknown[] | null }} [options]
 */
export function createCleanHoldingsSyncMeta(baseVersion, holdings, options = {}) {
  const hasBase = Array.isArray(options?.baseTradeBatches)
  return {
    schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
    baseVersion: toOpaqueVersion(baseVersion),
    baseFingerprint: stableHashHoldingsForCloudSync(holdings),
    pendingFingerprint: null,
    dirty: false,
    conflict: null,
    ...(hasBase
      ? { baseTradeBatches: collectUniqueTradeBatchStamps(options.baseTradeBatches) }
      : {}),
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
  if (conflict.kind === 'same-holdings-trades') {
    return normalizeConflict(conflict)
  }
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
    ...(Array.isArray(current?.baseTradeBatches)
      ? { baseTradeBatches: current.baseTradeBatches }
      : {}),
    ...(hasUnsavedTradeBatches(current)
      ? { unsavedTradeBatches: current.unsavedTradeBatches }
      : {}),
  }
  writeHoldingsSyncMeta(portfolioId, next, storage)
  return next
}

/**
 * Record a newly applied trade batch alongside the holdings dirty flag so a later
 * same-holdings 409 or bootstrap can tell whether another device logged a concurrent trade.
 * Preserves existing `baseTradeBatches`; seeds it from `priorBatchLoggedAts` only on legacy meta.
 * @param {string} portfolioId
 * @param {{ batchLoggedAt?: string, priorBatchLoggedAts?: unknown[], holdings?: unknown }} [args]
 * @param {Storage | null} [storage]
 */
export function recordUnsavedHoldingsTradeBatch(
  portfolioId,
  { batchLoggedAt = '', priorBatchLoggedAts = [], holdings = null } = {},
  storage = null
) {
  const stamp = readTradeBatchStamp(batchLoggedAt)
  if (!portfolioId || !stamp) return readHoldingsSyncMeta(portfolioId, storage)
  const current = readHoldingsSyncMeta(portfolioId, storage)
  const alreadyHasUnsaved = hasUnsavedTradeBatches(current)
  const unsavedTradeBatches = alreadyHasUnsaved
    ? collectUniqueTradeBatchStamps([...current.unsavedTradeBatches, stamp])
    : [stamp]
  const baseTradeBatches = Array.isArray(current?.baseTradeBatches)
    ? collectUniqueTradeBatchStamps(current.baseTradeBatches)
    : collectUniqueTradeBatchStamps(priorBatchLoggedAts)
  const nextConflict = current?.conflict
    ? Array.isArray(holdings)
      ? refreshConflictWithLocalHoldings(portfolioId, current.conflict, holdings)
      : normalizeConflict(current.conflict)
    : null
  const next = {
    schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
    baseVersion: current?.baseVersion ?? null,
    baseFingerprint: current?.baseFingerprint ?? null,
    pendingFingerprint: current?.pendingFingerprint ?? null,
    dirty: true,
    conflict: nextConflict,
    baseTradeBatches,
    unsavedTradeBatches,
  }
  writeHoldingsSyncMeta(portfolioId, next, storage)
  return next
}

/**
 * Remove an undone batch stamp from `unsavedTradeBatches`.
 * @param {string} portfolioId
 * @param {string} batchLoggedAt
 * @param {Storage | null} [storage]
 */
export function removeUnsavedHoldingsTradeBatch(portfolioId, batchLoggedAt, storage = null) {
  const stamp = readTradeBatchStamp(batchLoggedAt)
  if (!portfolioId || !stamp) return readHoldingsSyncMeta(portfolioId, storage)
  const current = readHoldingsSyncMeta(portfolioId, storage)
  if (!hasUnsavedTradeBatches(current)) return current
  const remaining = current.unsavedTradeBatches.filter((item) => item !== stamp)
  const next = {
    schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
    baseVersion: current.baseVersion,
    baseFingerprint: current.baseFingerprint,
    pendingFingerprint: current.pendingFingerprint,
    dirty: current.dirty,
    conflict: current.conflict,
    ...(Array.isArray(current.baseTradeBatches)
      ? { baseTradeBatches: current.baseTradeBatches }
      : {}),
    ...(remaining.length > 0 ? { unsavedTradeBatches: remaining } : {}),
  }
  writeHoldingsSyncMeta(portfolioId, next, storage)
  return next
}

/**
 * Acknowledge a `same-holdings-trades` conflict banner. Moves only the batches listed by the
 * banner into `baseTradeBatches` and removes only those local batches from `unsavedTradeBatches`,
 * keeping any trade recorded after the banner appeared unsaved so the caller saves it via CAS.
 * @param {{
 *   portfolioId?: string,
 *   holdings?: unknown,
 *   storage?: Storage | null,
 *   onMetaChange?: (meta: any) => void,
 * }} [args]
 */
export function acknowledgeSameHoldingsConflict({
  portfolioId = '',
  holdings = null,
  storage = null,
  onMetaChange,
} = {}) {
  const current = readHoldingsSyncMeta(portfolioId, storage)
  if (!current || current.conflict?.kind !== 'same-holdings-trades') {
    return { status: 'clean', meta: current, needsSave: false }
  }
  const ackedVersion = current.conflict.cloudVersion ?? current.baseVersion
  const ackedFingerprint = current.conflict.cloudFingerprint || current.baseFingerprint
  const currentHoldings = Array.isArray(holdings)
    ? holdings
    : readStoredHoldingsForSync(portfolioId, storage)
  const localFingerprint = Array.isArray(currentHoldings)
    ? stableHashHoldingsForCloudSync(currentHoldings)
    : ackedFingerprint
  const hasLocalChanges = Boolean(ackedFingerprint && localFingerprint !== ackedFingerprint)

  const conflictLocalStamps = collectUniqueTradeBatchStamps(
    current.conflict.localTradeBatches?.length
      ? current.conflict.localTradeBatches
      : current.conflict.localTrades?.map((t) => t.loggedAt)
  )
  const conflictRemoteStamps = collectUniqueTradeBatchStamps(
    current.conflict.remoteTradeBatches?.length
      ? current.conflict.remoteTradeBatches
      : current.conflict.remoteTrades?.map((t) => t.loggedAt)
  )
  const hasExplicitLocalStamps = conflictLocalStamps.length > 0
  const ackedLocalSet = new Set(conflictLocalStamps)
  const remainingUnsaved = hasExplicitLocalStamps
    ? collectUniqueTradeBatchStamps(current.unsavedTradeBatches).filter(
        (stamp) => !ackedLocalSet.has(stamp)
      )
    : []
  const priorBase = Array.isArray(current.baseTradeBatches) ? current.baseTradeBatches : []
  const nextBaseTradeBatches = collectUniqueTradeBatchStamps([
    ...priorBase,
    ...conflictLocalStamps,
    ...conflictRemoteStamps,
  ])
  const needsSave = hasLocalChanges || remainingUnsaved.length > 0
  const nextMeta = needsSave
    ? {
        schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
        baseVersion: ackedVersion,
        baseFingerprint: ackedFingerprint,
        pendingFingerprint: null,
        dirty: true,
        conflict: null,
        baseTradeBatches: nextBaseTradeBatches,
        ...(remainingUnsaved.length > 0 ? { unsavedTradeBatches: remainingUnsaved } : {}),
      }
    : createCleanHoldingsSyncMeta(ackedVersion, currentHoldings || [], {
        baseTradeBatches: nextBaseTradeBatches,
      })
  clearConflictCloudHoldings(portfolioId)
  writeHoldingsSyncMeta(portfolioId, nextMeta, storage)
  onMetaChange?.(nextMeta)
  return { status: 'acknowledged', meta: nextMeta, needsSave }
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
  localTrades = null,
  localTradesMore = 0,
  localTradeBatches = null,
  remoteTrades = null,
  remoteTradesMore = 0,
  remoteTradeBatches = null,
  fallbackBaseTradeBatches = null,
}) {
  const normalizedCloudCount = toNullableNumber(cloudCount)
  const normalizedLocalCount = toNullableNumber(localCount)
  const diff =
    kind !== 'same-holdings-trades' && Array.isArray(localHoldings) && Array.isArray(cloudHoldings)
      ? summarizeHoldingsConflictDiff(localHoldings, cloudHoldings)
      : null
  const normalizedLocalTrades =
    kind === 'same-holdings-trades' ? normalizeConflictTradeItems(localTrades) : []
  const normalizedRemoteTrades =
    kind === 'same-holdings-trades' ? normalizeConflictTradeItems(remoteTrades) : []
  const normalizedLocalBatches =
    kind === 'same-holdings-trades' ? collectUniqueTradeBatchStamps(localTradeBatches) : []
  const normalizedRemoteBatches =
    kind === 'same-holdings-trades' ? collectUniqueTradeBatchStamps(remoteTradeBatches) : []
  const safeLocalTradesMore = Math.max(0, toNullableNumber(localTradesMore) ?? 0)
  const safeRemoteTradesMore = Math.max(0, toNullableNumber(remoteTradesMore) ?? 0)
  const baseTradeBatches = Array.isArray(syncMeta?.baseTradeBatches)
    ? collectUniqueTradeBatchStamps(syncMeta.baseTradeBatches)
    : Array.isArray(fallbackBaseTradeBatches)
      ? collectUniqueTradeBatchStamps(fallbackBaseTradeBatches)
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
      ...(normalizedLocalTrades.length > 0 ? { localTrades: normalizedLocalTrades } : {}),
      ...(safeLocalTradesMore > 0 ? { localTradesMore: safeLocalTradesMore } : {}),
      ...(normalizedLocalBatches.length > 0 ? { localTradeBatches: normalizedLocalBatches } : {}),
      ...(normalizedRemoteTrades.length > 0 ? { remoteTrades: normalizedRemoteTrades } : {}),
      ...(safeRemoteTradesMore > 0 ? { remoteTradesMore: safeRemoteTradesMore } : {}),
      ...(normalizedRemoteBatches.length > 0
        ? { remoteTradeBatches: normalizedRemoteBatches }
        : {}),
    },
    ...(baseTradeBatches !== null ? { baseTradeBatches } : {}),
    ...(hasUnsavedTradeBatches(syncMeta)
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
  tradeLog = [],
  tradeLogSynced = false,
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

  const logStamps = collectTradeBatchStamps(tradeLog)

  if (!normalizedMeta) {
    if (!localKeyExists || localIsSeedFallback) {
      return {
        decision: 'adopt-cloud',
        migration: true,
        shouldAdoptCloud: true,
        shouldWriteMeta: true,
        canAutoSave: false,
        nextMeta: createCleanHoldingsSyncMeta(normalizedVersion, cloudHoldings, {
          baseTradeBatches: [],
        }),
      }
    }

    if (normalizedVersion == null) {
      const nextMeta = {
        schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
        baseVersion: null,
        baseFingerprint: cloudFingerprint,
        dirty: true,
        conflict: null,
        baseTradeBatches: logStamps,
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
        nextMeta: createCleanHoldingsSyncMeta(normalizedVersion, localHoldings, {
          baseTradeBatches: logStamps,
        }),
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
      fallbackBaseTradeBatches: logStamps,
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

  const carriedBaseTradeBatches = Array.isArray(normalizedMeta.baseTradeBatches)
    ? normalizedMeta.baseTradeBatches
    : null

  if (normalizedMeta.conflict?.kind === 'same-holdings-trades') {
    const cloudUnchangedSinceConflict =
      normalizedMeta.conflict.cloudVersion != null &&
      normalizedVersion === normalizedMeta.conflict.cloudVersion
    if (localFingerprint === cloudFingerprint || cloudUnchangedSinceConflict) {
      return {
        decision: 'conflict',
        quadrant: 'same-holdings-trades',
        migration: false,
        shouldAdoptCloud: false,
        shouldWriteMeta: false,
        canAutoSave: false,
        nextMeta: normalizedMeta,
      }
    }
  }

  if (localFingerprint === cloudFingerprint) {
    const tokenUnchanged = normalizedVersion === normalizedMeta.baseVersion
    if (!tokenUnchanged && hasUnsavedTradeBatches(normalizedMeta)) {
      const detected = findSameHoldingsTradeConflictEntries(tradeLog, normalizedMeta)
      if (detected.hasConflict) {
        const nextMeta = createConflictMeta({
          syncMeta: normalizedMeta,
          cloudVersion: normalizedVersion,
          cloudFingerprint,
          kind: 'same-holdings-trades',
          now,
          ...detected,
        })
        return {
          decision: 'conflict',
          quadrant: 'same-holdings-trades',
          migration: false,
          shouldAdoptCloud: false,
          shouldWriteMeta: true,
          canAutoSave: false,
          nextMeta,
        }
      }
      if (!tradeLogSynced) {
        return {
          decision: 'defer',
          quadrant: 'same-holdings-needs-lists-sync',
          needsListsSync: true,
          migration: false,
          shouldAdoptCloud: false,
          shouldWriteMeta: false,
          canAutoSave: false,
          nextMeta: normalizedMeta,
        }
      }
    }
    const nextBase =
      carriedBaseTradeBatches !== null
        ? hasUnsavedTradeBatches(normalizedMeta)
          ? collectUniqueTradeBatchStamps([
              ...carriedBaseTradeBatches,
              ...normalizedMeta.unsavedTradeBatches,
            ])
          : carriedBaseTradeBatches
        : undefined
    return {
      decision: 'metadata-only',
      migration: false,
      shouldAdoptCloud: false,
      shouldWriteMeta: true,
      canAutoSave: false,
      nextMeta: createCleanHoldingsSyncMeta(normalizedVersion, localHoldings, {
        baseTradeBatches: nextBase,
      }),
    }
  }

  const effectiveDirty =
    normalizedMeta.dirty ||
    normalizedMeta.conflict != null ||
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
      nextMeta: createCleanHoldingsSyncMeta(normalizedMeta.baseVersion, localHoldings, {
        baseTradeBatches: carriedBaseTradeBatches ?? undefined,
      }),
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
      nextMeta: createCleanHoldingsSyncMeta(normalizedVersion, cloudHoldings, {
        baseTradeBatches: carriedBaseTradeBatches ?? [],
      }),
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

/**
 * Advance `baseVersion` and move only `sentUnsavedBatches` out of `unsavedTradeBatches` into
 * `baseTradeBatches`, preserving any newer batches logged while the save was in flight.
 */
function buildMetaAfterConfirmedBatches({
  latestMeta,
  fallbackMeta,
  sentUnsavedBatches,
  version,
  holdings,
  keepDirty = false,
}) {
  const sentSet = new Set(collectUniqueTradeBatchStamps(sentUnsavedBatches))
  const hasBase =
    Array.isArray(latestMeta?.baseTradeBatches) || Array.isArray(fallbackMeta?.baseTradeBatches)
  const priorBase = Array.isArray(latestMeta?.baseTradeBatches)
    ? latestMeta.baseTradeBatches
    : Array.isArray(fallbackMeta?.baseTradeBatches)
      ? fallbackMeta.baseTradeBatches
      : []
  const nextBaseTradeBatches = hasBase
    ? collectUniqueTradeBatchStamps([...priorBase, ...sentSet])
    : null
  const remainingUnsaved = collectUniqueTradeBatchStamps(latestMeta?.unsavedTradeBatches).filter(
    (stamp) => !sentSet.has(stamp)
  )
  if (remainingUnsaved.length > 0 || keepDirty) {
    return {
      schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
      baseVersion: toOpaqueVersion(version),
      baseFingerprint: stableHashHoldingsForCloudSync(holdings),
      pendingFingerprint: keepDirty ? (latestMeta?.pendingFingerprint ?? null) : null,
      dirty: true,
      conflict: keepDirty ? (latestMeta?.conflict ?? null) : null,
      ...(nextBaseTradeBatches !== null ? { baseTradeBatches: nextBaseTradeBatches } : {}),
      ...(remainingUnsaved.length > 0 ? { unsavedTradeBatches: remainingUnsaved } : {}),
    }
  }
  return createCleanHoldingsSyncMeta(version, holdings, {
    baseTradeBatches: nextBaseTradeBatches ?? undefined,
  })
}

/**
 * Shared helper for `reconcileHoldingsVersionConflict`: checks whether `tradeLog` contains any
 * active remote trade batch outside `baseTradeBatches` and `unsavedTradeBatches`. Syncs owner
 * portfolio lists via the injected `syncLists` callback when no remote trade is already visible
 * locally, failing closed (`deferred`) on sync failure or missing callback.
 * @param {{
 *   portfolioId: string,
 *   syncMeta: Record<string, any>,
 *   syncLists?: ((args: { fetchImpl?: typeof fetch }) => Promise<any>) | null,
 *   fetchImpl?: typeof fetch,
 *   storage?: Storage | null,
 *   canCommit: () => boolean,
 * }} args
 */
async function checkRemoteTradeConflictForSync({
  portfolioId,
  syncMeta,
  syncLists,
  fetchImpl,
  storage,
  canCommit,
}) {
  let detected = findSameHoldingsTradeConflictEntries(
    readStoredTradeLogForSync(portfolioId, storage),
    syncMeta
  )
  if (!detected.hasConflict && isOwnerHoldingsPortfolio(portfolioId)) {
    const listsSync = await syncPortfolioListsForConflictCheck({ syncLists, fetchImpl })
    if (!canCommit()) return { status: 'superseded', detected }
    if (!listsSync.ok) return { status: 'deferred', detected }
    const latestMeta = readHoldingsSyncMeta(portfolioId, storage)
    const effective =
      hasUnsavedTradeBatches(latestMeta) || Array.isArray(latestMeta?.baseTradeBatches)
        ? {
            ...syncMeta,
            ...(Array.isArray(latestMeta?.baseTradeBatches)
              ? { baseTradeBatches: latestMeta.baseTradeBatches }
              : {}),
            ...(hasUnsavedTradeBatches(latestMeta)
              ? { unsavedTradeBatches: latestMeta.unsavedTradeBatches }
              : {}),
          }
        : syncMeta
    detected = findSameHoldingsTradeConflictEntries(listsSync.tradeLog, effective)
  }
  return { status: detected.hasConflict ? 'conflict' : 'clean', detected }
}

/** @param {Record<string, any>} args */
async function reconcileHoldingsVersionConflict({
  portfolioId,
  holdings,
  previousMeta,
  expectedVersion,
  priorPendingFingerprint = null,
  sentUnsavedBatches = [],
  lostResponseRetryCount = 0,
  confirmEmpty = false,
  confirmOverwrite = false,
  syncLists = null,
  fetchImpl,
  storage,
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

  const cloudFingerprint = stableHashHoldingsForCloudSync(cloud.holdings)
  const storedLocal = readStoredHoldingsForSync(portfolioId, storage)
  const matchingLocalHoldings =
    cloudFingerprint === stableHashHoldingsForCloudSync(holdings)
      ? holdings
      : Array.isArray(storedLocal) &&
          stableHashHoldingsForCloudSync(storedLocal) === cloudFingerprint
        ? storedLocal
        : null
  const sameVersion = toOpaqueVersion(cloud.version) === toOpaqueVersion(expectedVersion)
  const latestMeta = readHoldingsSyncMeta(portfolioId, storage)
  const effectiveMeta = hasUnsavedTradeBatches(latestMeta) ? latestMeta : previousMeta
  if (matchingLocalHoldings) {
    if (previousMeta?.conflict?.kind === 'same-holdings-trades') {
      return { status: 'conflict', meta: previousMeta, cloudHoldings: cloud.holdings }
    }
    if (!sameVersion && hasUnsavedTradeBatches(effectiveMeta)) {
      const remoteCheck = await checkRemoteTradeConflictForSync({
        portfolioId,
        syncMeta: effectiveMeta,
        syncLists,
        fetchImpl,
        storage,
        canCommit,
      })
      if (remoteCheck.status === 'superseded') return supersededResult(portfolioId, storage)
      if (remoteCheck.status === 'deferred') return { status: 'deferred', meta: previousMeta }
      if (remoteCheck.status === 'conflict') {
        const conflictMeta = createConflictMeta({
          syncMeta: effectiveMeta,
          cloudVersion: cloud.version,
          cloudFingerprint,
          kind: 'same-holdings-trades',
          now,
          ...remoteCheck.detected,
        })
        clearConflictCloudHoldings(portfolioId)
        writeHoldingsSyncMeta(portfolioId, conflictMeta, storage)
        onMetaChange?.(conflictMeta)
        return { status: 'conflict', meta: conflictMeta, cloudHoldings: cloud.holdings }
      }
    }
    const freshLatest = readHoldingsSyncMeta(portfolioId, storage)
    const cleanMeta = buildMetaAfterConfirmedBatches({
      latestMeta: freshLatest,
      fallbackMeta: effectiveMeta,
      sentUnsavedBatches,
      version: cloud.version,
      holdings: matchingLocalHoldings,
    })
    clearConflictCloudHoldings(portfolioId)
    writeHoldingsSyncMeta(portfolioId, cleanMeta, storage)
    onMetaChange?.(cleanMeta)
    return { status: 'clean', meta: cleanMeta, cloudHoldings: cloud.holdings }
  }
  // If a prior save from this device landed on the host before its HTTP response dropped or while
  // newer quick saves raced ahead, adopt the host version and retry up to MAX_LOST_RESPONSE_RETRIES.
  // Before trusting a matching prior fingerprint, confirm host lists have no unreflected remote trade.
  const retryCount = toNullableNumber(lostResponseRetryCount) ?? 0
  const sentFingerprints = sentHoldingsForDevice(storage).get(portfolioId)?.fingerprints
  if (
    !sameVersion &&
    ((priorPendingFingerprint && cloudFingerprint === priorPendingFingerprint) ||
      sentFingerprints?.has(cloudFingerprint)) &&
    retryCount < MAX_LOST_RESPONSE_RETRIES
  ) {
    let allowLostResponseRetry = true
    if (hasUnsavedTradeBatches(effectiveMeta)) {
      const remoteCheck = await checkRemoteTradeConflictForSync({
        portfolioId,
        syncMeta: effectiveMeta,
        syncLists,
        fetchImpl,
        storage,
        canCommit,
      })
      if (remoteCheck.status === 'superseded') return supersededResult(portfolioId, storage)
      if (remoteCheck.status === 'deferred') return { status: 'deferred', meta: previousMeta }
      if (remoteCheck.status === 'conflict') allowLostResponseRetry = false
    }
    if (allowLostResponseRetry) {
      return saveVersionedHoldings({
        portfolioId,
        holdings,
        syncLists,
        fetchImpl,
        storage,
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
      syncLists,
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
    syncMeta: previousMeta,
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
  syncLists = null,
  storage = null,
  confirmOverwrite = false,
  confirmEmpty = false,
  expectedVersionOverride,
  now = new Date().toISOString(),
  onMetaChange,
  canCommit = () => true,
  canAdvanceBase = () => false,
  _lostResponseRetryCount = 0,
} = {}) {
  if (!portfolioId || !Array.isArray(holdings) || typeof fetchImpl !== 'function') {
    return { status: 'deferred', meta: null }
  }

  let meta = readHoldingsSyncMeta(portfolioId, storage)
  if (meta?.conflict?.kind === 'same-holdings-trades' && !confirmOverwrite) {
    return { status: 'conflict', meta }
  }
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
      syncMeta: null,
      tradeLog: readStoredTradeLogForSync(portfolioId, storage),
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
  // Best-effort pre-save lists sync lets Rule 3 verify already-reflected remote batches while
  // the host is still at baseVersion (Fix-2 m1: adopt-cloud before lists arrive, then save drops).
  if (
    !hasExpectedOverride &&
    hasUnsavedTradeBatches(meta) &&
    isOwnerHoldingsPortfolio(portfolioId) &&
    typeof syncLists === 'function'
  ) {
    await syncPortfolioListsForConflictCheck({ syncLists, fetchImpl }).catch(() => null)
    if (!canCommit()) return supersededResult(portfolioId, storage)
    meta = readHoldingsSyncMeta(portfolioId, storage) ?? meta
  }
  meta = meta || markHoldingsSyncDirty(portfolioId, holdings, storage)
  const priorPendingFingerprint = meta?.pendingFingerprint ?? null
  const sentUnsavedBatches = hasUnsavedTradeBatches(meta) ? [...meta.unsavedTradeBatches] : []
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

  const sentHoldings = sentHoldingsForDevice(storage)
  const sentRecord = sentHoldings.get(portfolioId)
  if (!sentRecord || (!hasExpectedOverride && sentRecord.baseVersion !== dirtyMeta.baseVersion)) {
    sentHoldings.set(portfolioId, {
      baseVersion: dirtyMeta.baseVersion,
      fingerprints: new Set(),
    })
  }
  sentHoldings.get(portfolioId)?.fingerprints.add(dirtyMeta.pendingFingerprint)

  let response
  try {
    response = await fetchImpl(API_ENDPOINTS.BRAIN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'save-holdings',
        data: holdings,
        expectedVersion,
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
      sentUnsavedBatches,
      lostResponseRetryCount: _lostResponseRetryCount,
      confirmEmpty,
      confirmOverwrite,
      syncLists,
      fetchImpl,
      storage,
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

  // A historical receipt is not the current sync state: never let it replace newer meta.
  // It does prove the host now holds this older save, so move only the base forward and move
  // only the sent batches from unsavedTradeBatches to baseTradeBatches (Fix-2 m4).
  if (!canCommit()) {
    const current = readHoldingsSyncMeta(portfolioId, storage)
    if (
      canAdvanceBase() &&
      current?.dirty &&
      !current.conflict &&
      toOpaqueVersion(current.baseVersion) === expectedVersion
    ) {
      const advanced = buildMetaAfterConfirmedBatches({
        latestMeta: current,
        fallbackMeta: dirtyMeta,
        sentUnsavedBatches,
        version: body.version,
        holdings,
        keepDirty: true,
      })
      writeHoldingsSyncMeta(portfolioId, advanced, storage)
    }
    return supersededResult(portfolioId, storage)
  }
  const latestAfterSave = readHoldingsSyncMeta(portfolioId, storage)
  const cleanMeta = buildMetaAfterConfirmedBatches({
    latestMeta: latestAfterSave,
    fallbackMeta: dirtyMeta,
    sentUnsavedBatches,
    version: body.version,
    holdings,
  })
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
  const logBatches = collectTradeBatchStamps(
    readStoredTradeLogForSync(args.portfolioId, args.storage)
  )
  if (
    stableHashHoldingsForCloudSync(cloud.holdings) === stableHashHoldingsForCloudSync(mergedLocal)
  ) {
    const cleanMeta = createCleanHoldingsSyncMeta(cloud.version, mergedLocal, {
      baseTradeBatches: logBatches,
    })
    writeHoldingsSyncMeta(args.portfolioId, cleanMeta, args.storage)
    args.onMetaChange?.(cleanMeta)
    return mergedLocal === args.holdings
      ? { status: 'clean', meta: cleanMeta }
      : { status: 'clean', meta: cleanMeta, holdings: mergedLocal }
  }
  const result = await saveVersionedHoldings({
    ...mergedArgs,
    expectedVersionOverride: cloud.version,
    confirmOverwrite: true,
    confirmEmpty:
      (Array.isArray(mergedLocal) && mergedLocal.length === 0) ||
      (Array.isArray(cloud.holdings) && cloud.holdings.length === 0),
  })
  if (result?.status === 'saved' || result?.status === 'clean') {
    const nextMeta = createCleanHoldingsSyncMeta(
      result.meta?.baseVersion ?? cloud.version,
      mergedLocal,
      {
        baseTradeBatches: collectTradeBatchStamps(
          readStoredTradeLogForSync(args.portfolioId, args.storage)
        ),
      }
    )
    writeHoldingsSyncMeta(args.portfolioId, nextMeta, args.storage)
    args.onMetaChange?.(nextMeta)
    return mergedLocal === args.holdings
      ? { ...result, meta: nextMeta }
      : { ...result, meta: nextMeta, holdings: mergedLocal }
  }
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
  const cleanMeta = createCleanHoldingsSyncMeta(cloud.version, merged, {
    baseTradeBatches: collectTradeBatchStamps(readStoredTradeLogForSync(portfolioId, storage)),
  })
  clearSentHoldingsSinceBase(portfolioId, storage)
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

export function __resetHoldingsCloudSyncRuntimeForTests() {
  immediateSaveRequests.clear()
  cloudSyncStatusByPortfolio.clear()
  cloudSaveRuntimes.clear()
  conflictCloudHoldingsCache.clear()
  sentHoldingsSinceBase = new WeakMap()
  notifyCloudSyncStatusListeners()
}
