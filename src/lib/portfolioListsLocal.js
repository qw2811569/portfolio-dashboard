// @ts-check
import { OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX, STORAGE_KEYS } from '../constants.js'
import {
  clearLocalStorageWriteFailure,
  reportLocalStorageWriteFailure,
} from './localStorageQuotaNotice.js'
import {
  EMPTY_PORTFOLIO_LISTS,
  buildListsHostFingerprints,
  countPendingListChanges,
  isValidPortfolioListsShape,
  mergeLists,
  nextStamp,
  stripLegacySampleWatchlist,
  watchKey,
} from './portfolioListsMerge.js'

export const ME_WATCHLIST_KEY = `pf-${OWNER_PORTFOLIO_ID}-${PORTFOLIO_ALIAS_TO_SUFFIX.watchlist}`
export const ME_TRADE_LOG_KEY = `pf-${OWNER_PORTFOLIO_ID}-${PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog}`
export const ME_THESES_KEY = `${STORAGE_KEYS.THESIS}-${OWNER_PORTFOLIO_ID}`
export const ME_WATCHLIST_DELETED_KEY = `pf-${OWNER_PORTFOLIO_ID}-watchlist-deleted-v1`
export const ME_LISTS_HOST_KEY = `pf-${OWNER_PORTFOLIO_ID}-lists-host-v1`
export const THESES_SYNC_CHANNEL = 'portfolio-theses-sync-v1'
export const THESES_SYNC_EVENT = 'pf:theses-sync'
export const LOCAL_STORAGE_FULL_MESSAGE = '這台裝置存不下了，這次沒有存到。'

const LIST_KEYS = Object.freeze({
  watchlist: ME_WATCHLIST_KEY,
  watchlistDeleted: ME_WATCHLIST_DELETED_KEY,
  tradeLog: ME_TRADE_LOG_KEY,
  theses: ME_THESES_KEY,
})

/** @type {Set<(detail: { immediate: boolean }) => void>} */
const localChangeListeners = new Set()
/** @type {BroadcastChannel | null} */
let thesesBroadcastChannel = null

/** @param {unknown} portfolioId @returns {boolean} */
export function isHostSyncedPortfolio(portfolioId) {
  return String(portfolioId || '').trim() === OWNER_PORTFOLIO_ID
}

/** @returns {Storage | null} */
function getStorage() {
  if (typeof localStorage !== 'undefined') return localStorage
  return null
}

/**
 * Safely read a JSON value from localStorage.
 * If the raw string is corrupt JSON or wrong top-level shape (array vs plain object),
 * preserves the raw string under `${key}-unreadable` (without overwriting a prior backup)
 * and returns `empty` so unreadable data is never silently destroyed (Test #12).
 *
 * @template T
 * @param {string} key
 * @param {T} empty
 * @returns {T}
 */
export function readStorageJsonWithBackup(key, empty) {
  const storage = getStorage()
  if (!storage || !key) return empty
  const raw = storage.getItem(key)
  if (raw == null) return empty
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed) === Array.isArray(empty)) {
      return parsed
    }
  } catch {
    // Fall through to backup below.
  }
  const backupKey = `${key}-unreadable`
  try {
    if (storage.getItem(backupKey) == null) {
      storage.setItem(backupKey, raw)
    }
  } catch {
    // Best-effort preservation when storage is full.
  }
  return empty
}

/**
 * Read owner (`me`) watchlist tombstones, filtering out any invalid entry (non-string or unparseable date)
 * so one corrupt entry never causes host 400 rejections forever. Preserves the raw string under
 * `${ME_WATCHLIST_DELETED_KEY}-unreadable` whenever any entry was filtered out.
 * @returns {Record<string, string>}
 */
function readMeWatchlistDeletedWithCleanup() {
  const storage = getStorage()
  const rawBefore = storage ? storage.getItem(ME_WATCHLIST_DELETED_KEY) : null
  const rawObj = readStorageJsonWithBackup(ME_WATCHLIST_DELETED_KEY, {})
  /** @type {Record<string, string>} */
  const cleaned = {}
  let hadInvalid = false

  for (const [code, at] of Object.entries(rawObj)) {
    const trimmedCode = typeof code === 'string' ? code.trim() : ''
    const isValid =
      Boolean(trimmedCode) && typeof at === 'string' && Number.isFinite(Date.parse(at))
    if (isValid) {
      const prev = cleaned[trimmedCode]
      if (!prev || Date.parse(at) > Date.parse(prev)) {
        cleaned[trimmedCode] = at
      }
    } else {
      hadInvalid = true
    }
  }

  if (hadInvalid && storage && rawBefore != null) {
    const backupKey = `${ME_WATCHLIST_DELETED_KEY}-unreadable`
    try {
      if (storage.getItem(backupKey) == null) {
        storage.setItem(backupKey, rawBefore)
      }
    } catch {
      // Best-effort preservation when storage is full.
    }
  }

  return cleaned
}

/**
 * Read current owner (`me`) lists from localStorage.
 * Strips untouched legacy 3 sample watchlist rows on read without writing tombstones.
 * @param {{ sampleFingerprints?: ReadonlySet<string> }} [options]
 * @returns {{
 *   schemaVersion: 1,
 *   watchlist: any[],
 *   watchlistDeleted: Record<string, string>,
 *   tradeLog: any[],
 *   theses: any[],
 * }}
 */
export function readMeLists({ sampleFingerprints } = {}) {
  const rawWatchlist = readStorageJsonWithBackup(ME_WATCHLIST_KEY, [])
  const rawDeleted = readMeWatchlistDeletedWithCleanup()
  const rawTradeLog = readStorageJsonWithBackup(ME_TRADE_LOG_KEY, [])
  const rawTheses = readStorageJsonWithBackup(ME_THESES_KEY, [])

  return {
    schemaVersion: 1,
    watchlist: stripLegacySampleWatchlist(rawWatchlist, sampleFingerprints),
    watchlistDeleted: rawDeleted,
    tradeLog: rawTradeLog,
    theses: rawTheses,
  }
}

/**
 * Read last confirmed host fingerprint snapshot from `pf-me-lists-host-v1`.
 * Returns `null` when never synced with the host yet (`first: true`).
 * @returns {any | null}
 */
export function readMeHostSyncRecord() {
  const storage = getStorage()
  if (!storage) return null
  const raw = storage.getItem(ME_LISTS_HOST_KEY)
  if (raw == null) return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** @returns {boolean} */
export function hasMeHostSyncRecord() {
  return readMeHostSyncRecord() !== null
}

/**
 * Record compact fingerprints of the host-confirmed lists in `pf-me-lists-host-v1`.
 * @param {any} hostLists
 */
export function writeMeHostSyncRecord(hostLists) {
  const storage = getStorage()
  if (!storage || !isValidPortfolioListsShape(hostLists)) return false
  try {
    const fingerprints = buildListsHostFingerprints(hostLists)
    storage.setItem(ME_LISTS_HOST_KEY, JSON.stringify(fingerprints))
    return true
  } catch {
    return false
  }
}

/**
 * Compute pending local change count (N) against the last confirmed host fingerprints.
 * Untouched legacy 3 sample rows are stripped before counting so N stays 0 (B-T12).
 * @param {{ sampleFingerprints?: ReadonlySet<string> }} [options]
 * @returns {number}
 */
export function computeMeListsPendingCount(options = {}) {
  return countPendingListChanges(readMeLists(options), readMeHostSyncRecord(), options)
}

/** @param {boolean} immediate */
function notifyLocalListsChanged(immediate) {
  for (const listener of localChangeListeners) {
    try {
      listener({ immediate })
    } catch {
      // Do not let a listener break storage writes.
    }
  }
}

/**
 * Subscribe to local `me` list writes so the sync scheduler can debounce or flush immediately.
 * @param {(detail: { immediate: boolean }) => void} listener
 * @returns {() => void}
 */
export function subscribeMeLocalListsChanged(listener) {
  if (typeof listener !== 'function') return () => {}
  localChangeListeners.add(listener)
  return () => localChangeListeners.delete(listener)
}

/** @returns {BroadcastChannel | null} */
function getThesesBroadcastChannel() {
  const BroadcastChannelCtor =
    typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function'
      ? window.BroadcastChannel
      : typeof globalThis.BroadcastChannel === 'function'
        ? globalThis.BroadcastChannel
        : null
  if (!BroadcastChannelCtor) return null
  if (!thesesBroadcastChannel) {
    thesesBroadcastChannel = new BroadcastChannelCtor(THESES_SYNC_CHANNEL)
    thesesBroadcastChannel.unref?.()
  }
  return thesesBroadcastChannel
}

/**
 * Notify both same-window hooks and other tabs that theses changed in storage (B3).
 * @param {string} portfolioId
 */
export function broadcastThesesSync(portfolioId) {
  const pid = String(portfolioId || '').trim()
  if (!pid) return
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(THESES_SYNC_EVENT, { detail: { portfolioId: pid } }))
    } catch {
      // ignore in restricted environments
    }
  }
  const channel = getThesesBroadcastChannel()
  if (!channel) return
  try {
    channel.postMessage({ portfolioId: pid })
  } catch {
    // BroadcastChannel is best-effort.
  }
}

/**
 * Subscribe to same-window and cross-tab theses sync notifications.
 * @param {(payload: { portfolioId: string }) => void} listener
 * @returns {() => void}
 */
export function subscribeThesesSync(listener) {
  if (typeof listener !== 'function') return () => {}
  /** @param {Event} event */
  const handleCustomEvent = (event) => {
    const detail = /** @type {CustomEvent} */ (event)?.detail
    if (detail?.portfolioId) listener({ portfolioId: String(detail.portfolioId) })
  }
  /** @param {MessageEvent} event */
  const handleBroadcast = (event) => {
    const data = event?.data
    if (data?.portfolioId) listener({ portfolioId: String(data.portfolioId) })
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener(THESES_SYNC_EVENT, handleCustomEvent)
  }
  const channel = getThesesBroadcastChannel()
  if (channel && typeof channel.addEventListener === 'function') {
    channel.addEventListener('message', handleBroadcast)
  }

  return () => {
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener(THESES_SYNC_EVENT, handleCustomEvent)
    }
    if (channel && typeof channel.removeEventListener === 'function') {
      channel.removeEventListener('message', handleBroadcast)
    }
  }
}

/**
 * Single write entry for owner (`me`) lists:
 * reads current localStorage -> merges `patch` with `mergeLists` -> writes all changed keys atomically.
 * If any `setItem` throws, restores every key written in this call back to its exact previous raw string
 * (or removes it when it was previously absent), suppresses notifications/broadcasts, and returns `written: false`.
 *
 * @param {Partial<{ watchlist: any[], watchlistDeleted: Record<string, string>, tradeLog: any[], theses: any[] }>} patch
 * @param {{ notify?: boolean, immediateSync?: boolean }} [options]
 * @returns {{
 *   lists: { schemaVersion: 1, watchlist: any[], watchlistDeleted: Record<string, string>, tradeLog: any[], theses: any[] },
 *   changed: boolean,
 *   changedFields: string[],
 *   written: boolean,
 *   error: unknown,
 * }}
 */
export function mergeAndSaveMeLists(patch, { notify = true, immediateSync = false } = {}) {
  const current = readMeLists()
  const merged = mergeLists(current, {
    ...EMPTY_PORTFOLIO_LISTS,
    ...(patch && typeof patch === 'object' ? patch : {}),
  })
  const storage = getStorage()
  const fields = /** @type {const} */ (['watchlist', 'watchlistDeleted', 'tradeLog', 'theses'])
  /** @type {Record<string, string | null>} */
  const prevRawByField = {}
  for (const field of fields) {
    prevRawByField[field] = storage ? storage.getItem(LIST_KEYS[field]) : null
  }

  /** @type {string[]} */
  const changedFields = []
  /** @type {Array<{ key: string, prevRaw: string | null }>} */
  const writtenEntries = []
  /** @type {unknown} */
  let writeError = null
  let written = true

  for (const field of fields) {
    const key = LIST_KEYS[field]
    const nextRaw = JSON.stringify(merged[field])
    const prevRaw = prevRawByField[field]
    if (prevRaw !== nextRaw) {
      if (!storage) {
        changedFields.push(field)
        continue
      }
      try {
        storage.setItem(key, nextRaw)
        writtenEntries.push({ key, prevRaw })
        changedFields.push(field)
      } catch (err) {
        written = false
        writeError = err
        reportLocalStorageWriteFailure({ key, error: err })
        // Pass 1: remove newly created keys first to free quota before restoring prior strings.
        for (const entry of writtenEntries) {
          if (entry.prevRaw == null) {
            try {
              storage.removeItem(entry.key)
            } catch {
              // Best-effort rollback when storage is full.
            }
          }
        }
        // Pass 2: restore previously existing keys to their exact prior raw strings.
        for (const entry of writtenEntries) {
          if (entry.prevRaw != null) {
            try {
              storage.setItem(entry.key, entry.prevRaw)
            } catch {
              // Best-effort rollback when storage is full.
            }
          }
        }
        return {
          lists: current,
          changed: false,
          changedFields: [],
          written: false,
          error: writeError,
        }
      }
    }
  }

  if (written) {
    for (const entry of writtenEntries) {
      clearLocalStorageWriteFailure(entry.key)
    }
  }

  if (notify && changedFields.length > 0 && written) {
    if (changedFields.includes('theses')) {
      broadcastThesesSync(OWNER_PORTFOLIO_ID)
    }
    notifyLocalListsChanged(immediateSync)
  }

  return {
    lists: merged,
    changed: changedFields.length > 0,
    changedFields,
    written,
    error: writeError,
  }
}

/**
 * Merge and save a single owner list field, returning the merged array.
 * @param {'watchlist' | 'tradeLog' | 'theses'} field
 * @param {any[]} rows
 * @param {{ notify?: boolean, immediateSync?: boolean }} [options]
 * @returns {any[]}
 */
export function saveMeListField(field, rows, options = {}) {
  const result = mergeAndSaveMeLists({ [field]: Array.isArray(rows) ? rows : [] }, options)
  return result.lists[field]
}

/**
 * Monotonic timestamp for adding/updating a watchlist row in `me`.
 * Takes max of now, existing row updatedAt + 1ms, and existing tombstone + 1ms.
 * @param {string} code
 * @param {unknown} [existingUpdatedAt]
 * @param {number} [now]
 * @returns {string}
 */
export function stampMeWatchlistCode(code, existingUpdatedAt = undefined, now = Date.now()) {
  const normalizedCode = String(code || '').trim()
  const current = readMeLists()
  const existingRow = current.watchlist.find((row) => watchKey(row) === normalizedCode)
  return nextStamp(
    now,
    existingUpdatedAt,
    existingRow?.updatedAt,
    current.watchlistDeleted[normalizedCode]
  )
}

/**
 * Atomically delete a watchlist row and record its tombstone for `me` in one step.
 * Must be called outside React state updaters (B9).
 * @param {string} code
 * @param {number} [now]
 */
export function deleteMeWatchlistCode(code, now = Date.now()) {
  const normalizedCode = String(code || '').trim()
  if (!normalizedCode) return { ...readMeLists(), written: true, error: null }
  const current = readMeLists()
  const existingRow = current.watchlist.find((row) => watchKey(row) === normalizedCode)
  const deletedAt = nextStamp(now, existingRow?.updatedAt, current.watchlistDeleted[normalizedCode])
  const res = mergeAndSaveMeLists(
    { watchlistDeleted: { [normalizedCode]: deletedAt } },
    { notify: true, immediateSync: true }
  )
  return { ...res.lists, written: res.written, error: res.error }
}

/**
 * Atomically rename a watchlist item for `me`: writes tombstone for `oldCode` and saves `nextItem`.
 * Must be called outside React state updaters (B9).
 * @param {string} oldCode
 * @param {any} nextItem
 * @param {number} [now]
 */
export function renameMeWatchlistCode(oldCode, nextItem, now = Date.now()) {
  const normalizedOld = String(oldCode || '').trim()
  const current = readMeLists()
  const oldRow = current.watchlist.find((row) => watchKey(row) === normalizedOld)
  const deletedAt = nextStamp(now, oldRow?.updatedAt, current.watchlistDeleted[normalizedOld])
  const res = mergeAndSaveMeLists(
    {
      watchlist: [nextItem],
      watchlistDeleted: normalizedOld ? { [normalizedOld]: deletedAt } : {},
    },
    { notify: true, immediateSync: true }
  )
  return { ...res.lists, written: res.written, error: res.error }
}

export function __resetThesesBroadcastChannelForTests() {
  if (thesesBroadcastChannel && typeof thesesBroadcastChannel.close === 'function') {
    try {
      thesesBroadcastChannel.close()
    } catch {
      // ignore cleanup errors
    }
  }
  thesesBroadcastChannel = null
}

/**
 * Memory-only tracker of trade batch stamps (`loggedAt`) already reflected in this device's
 * holdings. Kept separate from `tradeLog` so background `focus` / `visibilitychange` / `online`
 * list syncs never make an unreflected remote trade look "already seen" when a user records a
 * local trade against stale holdings.
 * Keyed by device storage so tests/devices never share state.
 * @typedef {{
 *   aligned: boolean,
 *   reflectedCaptured: boolean,
 *   listsSyncedBeforeAlign: boolean,
 *   pageOpenBatches: string[] | null,
 *   reflectedBatches: string[],
 *   savedOwnBatches: string[],
 * }} ReflectedTradeBatchesState
 * @type {WeakMap<object, Map<string, ReflectedTradeBatchesState>>}
 */
let reflectedTradeBatchesByDevice = new WeakMap()

/** @param {Storage | null | undefined} storage @returns {Storage | null} */
function resolveReflectedStorage(storage) {
  if (storage) return storage
  return getStorage()
}

/** @param {unknown} values @returns {string[]} */
function uniqueBatchStamps(values) {
  if (!Array.isArray(values)) return []
  /** @type {Set<string>} */
  const seen = new Set()
  for (const value of values) {
    const stamp = typeof value === 'string' ? value.trim() : ''
    if (stamp) seen.add(stamp)
  }
  return [...seen]
}

/** @param {unknown} tradeLog @returns {string[]} */
function batchStampsFromLog(tradeLog) {
  if (!Array.isArray(tradeLog)) return []
  return uniqueBatchStamps(tradeLog.map((row) => row?.loggedAt))
}

/**
 * @param {string} portfolioId
 * @param {Storage | null | undefined} storage
 * @returns {ReflectedTradeBatchesState | null}
 */
function getOrCreateReflectedState(portfolioId, storage) {
  const pid = String(portfolioId || '').trim()
  const target = resolveReflectedStorage(storage)
  if (!pid || !target) return null
  let byPortfolio = reflectedTradeBatchesByDevice.get(target)
  if (!byPortfolio) {
    byPortfolio = new Map()
    reflectedTradeBatchesByDevice.set(target, byPortfolio)
  }
  let entry = byPortfolio.get(pid)
  if (!entry) {
    entry = {
      aligned: false,
      reflectedCaptured: false,
      listsSyncedBeforeAlign: false,
      pageOpenBatches: null,
      reflectedBatches: [],
      savedOwnBatches: [],
    }
    byPortfolio.set(pid, entry)
  }
  return entry
}

/**
 * Capture the device's local tradeLog batches once when the page opens (before any remote
 * list sync merges new entries in). Used as fallback if a user records a trade before holdings
 * ever aligned with the host (e.g., opened offline).
 * @param {string} portfolioId
 * @param {unknown} tradeLog
 * @param {Storage | null} [storage]
 */
export function capturePageOpenTradeBatches(portfolioId, tradeLog, storage = null) {
  const entry = getOrCreateReflectedState(portfolioId, storage)
  if (!entry || entry.pageOpenBatches !== null) return
  entry.pageOpenBatches = batchStampsFromLog(tradeLog)
}

/**
 * Mark that this device's holdings have aligned with the host (`adopt-cloud`, `metadata-only`,
 * or `unchanged-clean`). If `listsSyncedBeforeAlign` is already true, captures the current
 * tradeLog immediately; otherwise waits for the first subsequent lists sync completion.
 * @param {string} portfolioId
 * @param {unknown} [tradeLog]
 * @param {Storage | null} [storage]
 * @param {{ adoptedCloud?: boolean }} [options]
 */
export function recordHoldingsAlignedWithHost(
  portfolioId,
  tradeLog = null,
  storage = null,
  { adoptedCloud = false } = {}
) {
  const entry = getOrCreateReflectedState(portfolioId, storage)
  if (!entry) return
  entry.aligned = true
  if (adoptedCloud) {
    if (entry.listsSyncedBeforeAlign) {
      entry.reflectedBatches = uniqueBatchStamps([
        ...batchStampsFromLog(tradeLog),
        ...entry.savedOwnBatches,
      ])
      entry.savedOwnBatches = []
      entry.reflectedCaptured = true
    } else {
      entry.reflectedCaptured = false
    }
    return
  }
  if (!entry.reflectedCaptured && entry.listsSyncedBeforeAlign) {
    entry.reflectedBatches = uniqueBatchStamps([
      ...batchStampsFromLog(tradeLog),
      ...entry.savedOwnBatches,
    ])
    entry.savedOwnBatches = []
    entry.reflectedCaptured = true
  }
}

/**
 * Called after `syncMePortfolioListsOnce` writes a merged list. Only the FIRST sync after
 * holdings alignment captures `reflectedBatches`; later `focus`/`visibilitychange`/`online`
 * syncs never add remote batches to the reflected set.
 * @param {string} portfolioId
 * @param {unknown} tradeLog
 * @param {Storage | null} [storage]
 */
export function recordListsSyncCompletedForHoldings(portfolioId, tradeLog, storage = null) {
  const entry = getOrCreateReflectedState(portfolioId, storage)
  if (!entry || entry.reflectedCaptured) return
  if (entry.aligned) {
    entry.reflectedBatches = uniqueBatchStamps([
      ...batchStampsFromLog(tradeLog),
      ...entry.savedOwnBatches,
    ])
    entry.savedOwnBatches = []
    entry.reflectedCaptured = true
    return
  }
  entry.listsSyncedBeforeAlign = true
}

/**
 * Explicitly reset the reflected set to the current tradeLog after a user conflict action
 * (`採用雲端`, `以本機覆寫`, `我對過了`).
 * @param {string} portfolioId
 * @param {unknown} tradeLog
 * @param {Storage | null} [storage]
 */
export function setHoldingsReflectedTradeBatches(portfolioId, tradeLog, storage = null) {
  const entry = getOrCreateReflectedState(portfolioId, storage)
  if (!entry) return
  entry.aligned = true
  entry.reflectedCaptured = true
  entry.reflectedBatches = batchStampsFromLog(tradeLog)
  entry.savedOwnBatches = []
}

/**
 * Append this device's own batch stamps once their holdings save succeeds on the host.
 * @param {string} portfolioId
 * @param {unknown[]} batchStamps
 * @param {Storage | null} [storage]
 */
export function addHoldingsReflectedTradeBatches(portfolioId, batchStamps, storage = null) {
  const entry = getOrCreateReflectedState(portfolioId, storage)
  const clean = uniqueBatchStamps(batchStamps)
  if (!entry || clean.length === 0) return
  if (entry.reflectedCaptured) {
    entry.reflectedBatches = uniqueBatchStamps([...entry.reflectedBatches, ...clean])
    return
  }
  entry.savedOwnBatches = uniqueBatchStamps([...entry.savedOwnBatches, ...clean])
}

/**
 * Read the batch stamps known to be reflected in this device's holdings, or `null` when
 * neither alignment nor page-open capture has occurred (unit tests invoking `tradeApply` directly).
 * @param {string} portfolioId
 * @param {Storage | null} [storage]
 * @returns {string[] | null}
 */
export function getHoldingsReflectedTradeBatches(portfolioId, storage = null) {
  const pid = String(portfolioId || '').trim()
  const target = resolveReflectedStorage(storage)
  if (!pid || !target) return null
  const entry = reflectedTradeBatchesByDevice.get(target)?.get(pid)
  if (!entry) return null
  if (entry.reflectedCaptured) return [...entry.reflectedBatches]
  if (entry.pageOpenBatches !== null) {
    return uniqueBatchStamps([...entry.pageOpenBatches, ...entry.savedOwnBatches])
  }
  return null
}

export function __resetReflectedTradeBatchesForTests() {
  reflectedTradeBatchesByDevice = new WeakMap()
}
