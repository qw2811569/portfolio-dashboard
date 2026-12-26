// @ts-check

/**
 * External store surfacing browser localStorage write / quota failures to the UI
 * so a full browser store never silently drops portfolio updates.
 *
 * Tracks failures per storage key so recovery of key B never hides an un-saved
 * failure on key A, and dismissing the banner silences only the current set of
 * failed keys until a new key fails.
 */

const UNKNOWN_KEY = '__unknown__'

/**
 * @typedef {{
 *   failed: boolean,
 *   quotaExceeded: boolean,
 *   failedKey: string | null,
 *   failedKeys: readonly string[],
 *   dismissed: boolean,
 *   updatedAt: number | null,
 * }} LocalStorageWriteFailureSnapshot
 */

/** @type {LocalStorageWriteFailureSnapshot} */
const INITIAL_SNAPSHOT = Object.freeze({
  failed: false,
  quotaExceeded: false,
  failedKey: null,
  failedKeys: Object.freeze([]),
  dismissed: false,
  updatedAt: null,
})

/** @type {Map<string, { quotaExceeded: boolean }>} */
const failedKeys = new Map()
/** @type {Set<string>} */
const dismissedKeys = new Set()
/** @type {LocalStorageWriteFailureSnapshot} */
let currentSnapshot = INITIAL_SNAPSHOT
/** @type {Set<() => void>} */
const listeners = new Set()

function emit() {
  for (const listener of listeners) {
    listener()
  }
}

/**
 * @param {string | null | undefined} key
 * @returns {string}
 */
function normalizeKey(key) {
  return typeof key === 'string' && key.trim() ? key.trim() : UNKNOWN_KEY
}

function rebuildSnapshot() {
  if (failedKeys.size === 0) {
    currentSnapshot = INITIAL_SNAPSHOT
    emit()
    return
  }
  const keys = Array.from(failedKeys.keys())
  const lastKey = keys[keys.length - 1]
  const quotaExceeded = Array.from(failedKeys.values()).some((entry) => entry.quotaExceeded)
  const dismissed = keys.every((k) => dismissedKeys.has(k))
  currentSnapshot = Object.freeze({
    failed: true,
    quotaExceeded,
    failedKey: lastKey === UNKNOWN_KEY ? null : lastKey,
    failedKeys: Object.freeze(keys.filter((k) => k !== UNKNOWN_KEY)),
    dismissed,
    updatedAt: Date.now(),
  })
  emit()
}

/**
 * @param {unknown} err
 * @returns {boolean}
 */
export function isQuotaExceededError(err) {
  if (!err || typeof err !== 'object') return false
  const e = /** @type {{ name?: unknown, code?: unknown, message?: unknown }} */ (err)
  if (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED') return true
  if (e.code === 22 || e.code === 1014) return true
  // safe-error-render: boolean quota classifier only; never renders raw error message
  return /quota/i.test(String(e.message || ''))
}

/**
 * @param {{ key?: string | null, error?: unknown }} params
 */
export function reportLocalStorageWriteFailure({ key = null, error = null } = {}) {
  const normalizedKey = normalizeKey(key)
  const existing = failedKeys.get(normalizedKey)
  failedKeys.set(normalizedKey, {
    quotaExceeded: Boolean(existing?.quotaExceeded || isQuotaExceededError(error)),
  })
  // Do not remove normalizedKey from dismissedKeys so re-failing an already
  // dismissed key stays silent; a new key is absent from dismissedKeys and re-opens.
  rebuildSnapshot()
}

/**
 * Clear the failure entry for the key that just succeeded (or all keys when
 * `key` is omitted). The banner only disappears once every failed key succeeds.
 *
 * @param {string | null} [key]
 */
export function clearLocalStorageWriteFailure(key = null) {
  if (failedKeys.size === 0) return
  if (key == null || String(key).trim() === '') {
    failedKeys.clear()
    dismissedKeys.clear()
    rebuildSnapshot()
    return
  }
  const normalizedKey = normalizeKey(key)
  if (!failedKeys.has(normalizedKey)) return
  failedKeys.delete(normalizedKey)
  dismissedKeys.delete(normalizedKey)
  rebuildSnapshot()
}

export function dismissLocalStorageWriteFailure() {
  if (failedKeys.size === 0 || currentSnapshot.dismissed) return
  for (const k of failedKeys.keys()) {
    dismissedKeys.add(k)
  }
  rebuildSnapshot()
}

/**
 * @returns {LocalStorageWriteFailureSnapshot}
 */
export function getLocalStorageWriteFailureSnapshot() {
  return currentSnapshot
}

/**
 * @param {() => void} listener
 * @returns {() => void}
 */
export function subscribeLocalStorageWriteFailure(listener) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function _resetLocalStorageWriteFailureForTest() {
  failedKeys.clear()
  dismissedKeys.clear()
  currentSnapshot = INITIAL_SNAPSHOT
  emit()
}
