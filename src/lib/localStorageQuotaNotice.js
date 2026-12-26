// @ts-check

/**
 * External store surfacing browser localStorage write / quota failures to the UI
 * so a full browser store never silently drops portfolio updates.
 */

/**
 * @typedef {{
 *   failed: boolean,
 *   quotaExceeded: boolean,
 *   failedKey: string | null,
 *   dismissed: boolean,
 *   updatedAt: number | null,
 * }} LocalStorageWriteFailureSnapshot
 */

/** @type {LocalStorageWriteFailureSnapshot} */
const INITIAL_SNAPSHOT = Object.freeze({
  failed: false,
  quotaExceeded: false,
  failedKey: null,
  dismissed: false,
  updatedAt: null,
})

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
  currentSnapshot = Object.freeze({
    failed: true,
    quotaExceeded: isQuotaExceededError(error),
    failedKey: typeof key === 'string' && key.trim() ? key.trim() : null,
    dismissed: false,
    updatedAt: Date.now(),
  })
  emit()
}

/**
 * Clear the active warning after a successful write to the failing key (or unconditionally
 * when `key` is omitted).
 *
 * @param {string | null} [key]
 */
export function clearLocalStorageWriteFailure(key = null) {
  if (!currentSnapshot.failed) return
  if (key && currentSnapshot.failedKey && key !== currentSnapshot.failedKey) return
  currentSnapshot = INITIAL_SNAPSHOT
  emit()
}

export function dismissLocalStorageWriteFailure() {
  if (!currentSnapshot.failed || currentSnapshot.dismissed) return
  currentSnapshot = Object.freeze({ ...currentSnapshot, dismissed: true })
  emit()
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
  currentSnapshot = INITIAL_SNAPSHOT
  emit()
}
