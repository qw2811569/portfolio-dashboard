// @ts-check
import { OWNER_PORTFOLIO_ID } from '../constants.js'
import { API_ENDPOINTS } from './apiEndpoints.js'
import {
  computeMeListsPendingCount,
  hasMeHostSyncRecord,
  mergeAndSaveMeLists,
  readMeLists,
  subscribeMeLocalListsChanged,
  writeMeHostSyncRecord,
  writeMeListsAuthoritative,
} from './portfolioListsLocal.js'
import { isValidPortfolioListsShape } from './portfolioListsMerge.js'

export const PORTFOLIO_LISTS_SYNC_TIMEOUT_MS = 15_000

/**
 * @typedef {{
 *   status: 'idle' | 'loading' | 'synced' | 'error',
 *   errorKind: 'network' | 'storage-full' | 'host-record-write-failed' | null,
 *   pendingCount: number,
 *   hasLoadedOnce: boolean,
 *   isLocalOnly: boolean,
 *   portfolioId: string,
 *   lastSyncedAt: number | null,
 *   lastHostListsVersion: string | null,
 * }} PortfolioListsSyncState
 */

/** @type {PortfolioListsSyncState} */
let state = {
  status: 'idle',
  errorKind: null,
  pendingCount: 0,
  hasLoadedOnce: false,
  isLocalOnly: false,
  portfolioId: OWNER_PORTFOLIO_ID,
  lastSyncedAt: null,
  lastHostListsVersion: null,
}

let backupImportReviewOpen = false
let pendingResyncAfterReview = false
/** @type {Record<string, any> | null} */
let lastDiscardedSyncOptions = null
/** @type {Set<() => void>} */
const listeners = new Set()
/** @type {((options?: { immediate?: boolean }) => void) | null} */
let registeredSyncTrigger = null
/** @type {(() => void) | null} */
let registeredCancelHandler = null
/** @type {Promise<any> | null} */
let inFlightSync = null
let pendingUserRequestedSync = false
let pendingRemainingRetry = false

function emit() {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Keep store notifications isolated.
    }
  }
}

/** @returns {PortfolioListsSyncState} */
export function getPortfolioListsSyncSnapshot() {
  return state
}

/** @param {() => void} listener @returns {() => void} */
export function subscribePortfolioListsSync(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** @param {Partial<PortfolioListsSyncState>} patch */
export function setPortfolioListsSyncState(patch) {
  state = { ...state, ...patch }
  emit()
}

/**
 * @param {boolean} open
 * @param {{ skipResync?: boolean }} [options]
 */
export function setBackupImportReviewOpen(open, { skipResync = false } = {}) {
  const wasOpen = backupImportReviewOpen
  backupImportReviewOpen = Boolean(open)
  if (wasOpen && !backupImportReviewOpen) {
    const shouldResync = pendingResyncAfterReview && !skipResync
    const retryOpts = lastDiscardedSyncOptions
    pendingResyncAfterReview = false
    lastDiscardedSyncOptions = null
    if (shouldResync) {
      if (registeredSyncTrigger) {
        registeredSyncTrigger({ immediate: true })
      } else if (retryOpts) {
        void syncMePortfolioListsOnce(retryOpts)
      }
    }
  }
}

/** @returns {boolean} */
export function isBackupImportReviewOpen() {
  return backupImportReviewOpen
}

/** @param {((options?: { immediate?: boolean }) => void) | null} fn */
export function registerPortfolioListsSyncTrigger(fn) {
  registeredSyncTrigger = typeof fn === 'function' ? fn : null
}

/** @param {(() => void) | null} fn */
export function registerPortfolioListsCancelHandler(fn) {
  registeredCancelHandler = typeof fn === 'function' ? fn : null
}

/**
 * Cancel any pending debounced lists sync, suppress queued retries, and wait for
 * any currently in-flight sync request to settle (B01).
 * @param {string} [portfolioId]
 */
export async function cancelPendingPortfolioListsSyncAndWait(portfolioId = OWNER_PORTFOLIO_ID) {
  if (String(portfolioId || '').trim() !== OWNER_PORTFOLIO_ID) return
  pendingUserRequestedSync = false
  pendingRemainingRetry = false
  if (registeredCancelHandler) {
    registeredCancelHandler()
  }
  const active = inFlightSync
  if (active) {
    await active.catch(() => {})
  }
}

/**
 * Replace local `me` lists with an authoritative host lists snapshot (after host undo)
 * and update host sync fingerprints without triggering a rebound sync.
 * React state setters run ONLY if `isPortfolioActive()` returns true (B02).
 *
 * @param {any} hostLists
 * @param {{
 *   version?: string | null,
 *   storage?: Storage | null,
 *   isPortfolioActive?: () => boolean,
 *   setTradeLog?: ((next: any[]) => void) | null,
 *   setWatchlist?: ((next: any[]) => void) | null,
 * }} [options]
 */
export function adoptAuthoritativeMeLists(
  hostLists,
  {
    version = null,
    storage = null,
    isPortfolioActive = () => true,
    setTradeLog = null,
    setWatchlist = null,
  } = {}
) {
  if (!isValidPortfolioListsShape(hostLists)) {
    return { adopted: false }
  }
  const writeRes = writeMeListsAuthoritative(hostLists, { storage, notify: false })
  if (!writeRes.written) {
    return { adopted: false, error: writeRes.error }
  }
  if (!storage) {
    writeMeHostSyncRecord(hostLists)
  }
  const remainingPending = storage ? 0 : computeMeListsPendingCount()
  setPortfolioListsSyncState({
    status: 'synced',
    errorKind: null,
    pendingCount: remainingPending,
    hasLoadedOnce: true,
    isLocalOnly: false,
    portfolioId: OWNER_PORTFOLIO_ID,
    lastSyncedAt: Date.now(),
    lastHostListsVersion: version == null ? null : String(version),
  })
  const updatedUi = Boolean(isPortfolioActive())
  if (updatedUi) {
    setTradeLog?.(hostLists.tradeLog)
    setWatchlist?.(hostLists.watchlist)
  }
  return { adopted: true, updatedUi, lists: hostLists }
}

/** @param {{ immediate?: boolean }} [options] */
export function requestPortfolioListsSync(options = { immediate: true }) {
  if (registeredSyncTrigger) {
    registeredSyncTrigger(options)
  }
}

/**
 * Execute one host sync round-trip for `me`.
 * Guarantees:
 * - On 401/500/503/timeout/network failure: local storage is completely untouched.
 * - On reply after portfolio switch away from `me`: reply is discarded (Test #10).
 * - On reply during backup import pause/review dialog: reply is discarded without write (B-T10).
 * - On reply after concurrent local edits: merges host reply into CURRENT localStorage (Test #9).
 *
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   getActivePortfolioId?: () => string,
 *   isPaused?: () => boolean,
 *   applyMergedLists?: (lists: any) => void,
 *   timeoutMs?: number,
 * }} [options]
 */
export async function syncMePortfolioListsOnce({
  fetchImpl = globalThis.fetch,
  getActivePortfolioId = () => OWNER_PORTFOLIO_ID,
  isPaused = () => false,
  applyMergedLists = () => {},
  timeoutMs = PORTFOLIO_LISTS_SYNC_TIMEOUT_MS,
  _remainingRetryAllowed = true,
} = {}) {
  if (getActivePortfolioId() !== OWNER_PORTFOLIO_ID) {
    return { ok: false, skipped: 'non-owner' }
  }
  if (isPaused() || isBackupImportReviewOpen()) {
    pendingResyncAfterReview = true
    return { ok: false, skipped: 'backup-import-paused' }
  }
  if (typeof fetchImpl !== 'function') {
    setPortfolioListsSyncState({
      status: 'error',
      errorKind: 'network',
      pendingCount: computeMeListsPendingCount(),
      isLocalOnly: false,
      portfolioId: OWNER_PORTFOLIO_ID,
    })
    return { ok: false, error: 'no-fetch' }
  }

  if (inFlightSync) {
    pendingUserRequestedSync = true
    return inFlightSync
  }

  const run = async () => {
    const outgoingLists = readMeLists()
    const first = !hasMeHostSyncRecord()
    const pendingBefore = computeMeListsPendingCount()
    const unsubscribeLocalWrite = subscribeMeLocalListsChanged(() => {
      pendingUserRequestedSync = true
    })

    setPortfolioListsSyncState({
      status: 'loading',
      errorKind: null,
      pendingCount: pendingBefore,
      isLocalOnly: false,
      portfolioId: OWNER_PORTFOLIO_ID,
    })

    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timeoutId =
      controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null

    try {
      const response = await fetchImpl(API_ENDPOINTS.PORTFOLIO_LISTS, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
        body: JSON.stringify({
          portfolioId: OWNER_PORTFOLIO_ID,
          lists: outgoingLists,
          first,
        }),
      })

      if (!response?.ok) {
        setPortfolioListsSyncState({
          status: 'error',
          errorKind: 'network',
          pendingCount: computeMeListsPendingCount(),
          isLocalOnly: false,
          portfolioId: OWNER_PORTFOLIO_ID,
        })
        return { ok: false, status: response?.status ?? 0 }
      }

      const payload = await response.json().catch(() => null)
      const hostLists = payload?.lists
      if (!isValidPortfolioListsShape(hostLists)) {
        setPortfolioListsSyncState({
          status: 'error',
          errorKind: 'network',
          pendingCount: computeMeListsPendingCount(),
          isLocalOnly: false,
          portfolioId: OWNER_PORTFOLIO_ID,
        })
        return { ok: false, error: 'invalid-response-shape' }
      }

      // Test #10: discard stale reply if user switched to another portfolio mid-flight.
      if (getActivePortfolioId() !== OWNER_PORTFOLIO_ID) {
        return { ok: true, discarded: 'portfolio-changed' }
      }

      // B9 / B-T10: do not write while backup import confirmation/pause is active.
      if (isPaused() || isBackupImportReviewOpen()) {
        pendingResyncAfterReview = true
        lastDiscardedSyncOptions = {
          fetchImpl,
          getActivePortfolioId,
          isPaused,
          applyMergedLists,
          timeoutMs,
        }
        setPortfolioListsSyncState({
          status: 'idle',
          errorKind: null,
          pendingCount: computeMeListsPendingCount(),
          isLocalOnly: false,
          portfolioId: OWNER_PORTFOLIO_ID,
        })
        return { ok: true, discarded: 'backup-import-paused' }
      }

      // Test #9: merge host reply into CURRENT localStorage (NOT the pre-flight snapshot).
      const mergedResult = mergeAndSaveMeLists(hostLists, { notify: false })
      if (!mergedResult.written) {
        setPortfolioListsSyncState({
          status: 'error',
          errorKind: 'storage-full',
          pendingCount: computeMeListsPendingCount(),
          isLocalOnly: false,
          portfolioId: OWNER_PORTFOLIO_ID,
        })
        return { ok: false, error: 'local-storage-write-failed' }
      }

      const hostRecordWritten = writeMeHostSyncRecord(hostLists)
      if (!hostRecordWritten) {
        const remainingPending = computeMeListsPendingCount()
        setPortfolioListsSyncState({
          status: 'error',
          errorKind: 'host-record-write-failed',
          pendingCount: remainingPending,
          hasLoadedOnce: true,
          isLocalOnly: false,
          portfolioId: OWNER_PORTFOLIO_ID,
        })
        applyMergedLists(mergedResult.lists)
        return {
          ok: false,
          error: 'host-sync-record-write-failed',
          lists: mergedResult.lists,
          pendingCount: remainingPending,
        }
      }

      const remainingPending = computeMeListsPendingCount()
      setPortfolioListsSyncState({
        status: 'synced',
        errorKind: null,
        pendingCount: remainingPending,
        hasLoadedOnce: true,
        isLocalOnly: false,
        portfolioId: OWNER_PORTFOLIO_ID,
        lastSyncedAt: Date.now(),
        lastHostListsVersion: payload?.version == null ? null : String(payload.version),
      })

      applyMergedLists(mergedResult.lists)
      if (remainingPending > 0) {
        pendingRemainingRetry = true
      }
      return { ok: true, lists: mergedResult.lists, pendingCount: remainingPending }
    } catch {
      // On timeout / network error, leave localStorage completely untouched.
      setPortfolioListsSyncState({
        status: 'error',
        errorKind: 'network',
        pendingCount: computeMeListsPendingCount(),
        isLocalOnly: false,
        portfolioId: OWNER_PORTFOLIO_ID,
      })
      return { ok: false, error: 'network-or-timeout' }
    } finally {
      unsubscribeLocalWrite()
      if (timeoutId != null) clearTimeout(timeoutId)
    }
  }

  inFlightSync = run().finally(() => {
    const shouldRetryForUserEdit = pendingUserRequestedSync
    const shouldRetryForRemaining =
      !shouldRetryForUserEdit && pendingRemainingRetry && _remainingRetryAllowed
    pendingUserRequestedSync = false
    pendingRemainingRetry = false
    inFlightSync = null

    if (
      (shouldRetryForUserEdit || shouldRetryForRemaining) &&
      getActivePortfolioId() === OWNER_PORTFOLIO_ID &&
      !isPaused() &&
      !isBackupImportReviewOpen()
    ) {
      void syncMePortfolioListsOnce({
        fetchImpl,
        getActivePortfolioId,
        isPaused,
        applyMergedLists,
        timeoutMs,
        _remainingRetryAllowed: shouldRetryForUserEdit,
      })
    }
  })

  return inFlightSync
}

export function __resetPortfolioListsSyncForTests() {
  state = {
    status: 'idle',
    errorKind: null,
    pendingCount: 0,
    hasLoadedOnce: false,
    isLocalOnly: false,
    portfolioId: OWNER_PORTFOLIO_ID,
    lastSyncedAt: null,
    lastHostListsVersion: null,
  }
  backupImportReviewOpen = false
  pendingResyncAfterReview = false
  lastDiscardedSyncOptions = null
  registeredSyncTrigger = null
  registeredCancelHandler = null
  inFlightSync = null
  pendingUserRequestedSync = false
  pendingRemainingRetry = false
}
