// @ts-check

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const SNAPSHOT_READ_ERROR_CODE = 'SNAPSHOT_READ_ERROR'
const INVALID_SNAPSHOT_ERROR_CODE = 'INVALID_SNAPSHOT'

/**
 * A read adapter throws this error when the dated object exists but its schema
 * or contents are invalid. Ordinary storage failures must use their native
 * error so the helper can classify them as `read-error` instead.
 */
export class SnapshotValidationError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, date?: string | null, cause?: unknown }} [options]
   */
  constructor(message, { code = INVALID_SNAPSHOT_ERROR_CODE, date = null, cause } = {}) {
    super(String(message || 'snapshot validation failed'))
    this.name = 'SnapshotValidationError'
    this.code = String(code || '').trim() || INVALID_SNAPSHOT_ERROR_CODE
    this.date = String(date || '').trim() || null
    if (cause !== undefined) this.cause = cause
  }
}

/**
 * Runtime exhaustiveness guard for snapshot walk-back consumers.
 *
 * @param {never} status
 * @param {string} [context]
 * @returns {never}
 */
export function assertNeverSnapshotWalkbackStatus(status, context = 'snapshot-walkback') {
  const error = /** @type {Error & { code: string }} */ (
    new Error(`[${context}] unexpected snapshot walkback status: ${String(status)}`)
  )
  error.code = 'UNEXPECTED_SNAPSHOT_WALKBACK_STATUS'
  throw error
}

/**
 * @template T
 * @typedef {
 *   | { status: 'resolved', snapshot: T, resolvedDate: string, isFallback: false, scannedDates: string[] }
 *   | { status: 'walkback-resolved', snapshot: T, resolvedDate: string, isFallback: true, scannedDates: string[] }
 *   | { status: 'window-exhausted', snapshot: null, resolvedDate: null, isFallback: false, scannedDates: string[] }
 *   | { status: 'invalid-request', snapshot: null, resolvedDate: null, isFallback: false, scannedDates: [], requestedDate: string }
 *   | { status: 'read-error', snapshot: null, resolvedDate: null, isFallback: false, scannedDates: string[], failedDate: string, errorCode: 'SNAPSHOT_READ_ERROR', cause: unknown }
 *   | { status: 'invalid-snapshot', snapshot: null, resolvedDate: null, isFallback: false, scannedDates: string[], failedDate: string, errorCode: string, cause: SnapshotValidationError }
 * } SnapshotWalkbackResult
 */

/**
 * @param {string} value
 * @returns {Date | null}
 */
function parseIsoDateUtc(value) {
  const normalized = String(value || '').trim()
  if (!ISO_DATE_PATTERN.test(normalized)) return null

  const [year, month, day] = normalized.split('-').map(Number)
  if (!year || !month || !day) return null

  // B5 (#175): reject out-of-range calendar dates. Date.UTC silently rolls e.g. 2026-02-31 → Mar 3,
  // which would make walk-back scan/label the wrong day. Only accept a date that round-trips exactly.
  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null
  }
  return parsed
}

/**
 * @param {Date} value
 * @returns {string}
 */
function formatIsoDateUtc(value) {
  return value.toISOString().slice(0, 10)
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function normalizeMaxBack(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw new RangeError('[snapshot-walkback] maxBack must be a non-negative number')
  }
  return Math.trunc(numeric)
}

/**
 * Read the latest available dated snapshot at or before `endDate`.
 *
 * The helper intentionally walks calendar days, not an exchange calendar. In P0,
 * snapshot existence is the authority for whether a candidate trading day has
 * usable data. `maxBack: 16` is inclusive: 17 candidates total (the requested
 * date plus 16 calendar days back).
 *
 * @template T
 * @param {(dateStr: string) => Promise<T | null | undefined>} readFn
 * @param {string} endDate YYYY-MM-DD
 * @param {{ maxBack?: number }} [options]
 * @returns {Promise<SnapshotWalkbackResult<T>>}
 */
export async function readLatestAvailableSnapshot(readFn, endDate, { maxBack = 16 } = {}) {
  if (typeof readFn !== 'function') {
    throw new TypeError('[snapshot-walkback] readFn must be a function')
  }

  // Configuration/programmer errors remain exceptions even when the request
  // date is also invalid; they are not storage read failures.
  const limit = normalizeMaxBack(maxBack)

  const requestedDate = String(endDate || '').trim()
  const base = parseIsoDateUtc(requestedDate)
  if (!base) {
    return {
      status: 'invalid-request',
      snapshot: null,
      resolvedDate: null,
      isFallback: false,
      scannedDates: [],
      requestedDate,
    }
  }

  const scannedDates = []

  for (let back = 0; back <= limit; back += 1) {
    const day = new Date(base.getTime())
    day.setUTCDate(day.getUTCDate() - back)
    const dateStr = formatIsoDateUtc(day)
    scannedDates.push(dateStr)

    let snapshot = null
    try {
      snapshot = await readFn(dateStr)
    } catch (caught) {
      if (caught instanceof SnapshotValidationError) {
        return {
          status: 'invalid-snapshot',
          snapshot: null,
          resolvedDate: null,
          isFallback: false,
          failedDate: caught.date || dateStr,
          scannedDates: [...scannedDates],
          errorCode: caught.code,
          cause: caught,
        }
      }
      return {
        status: 'read-error',
        snapshot: null,
        resolvedDate: null,
        isFallback: false,
        failedDate: dateStr,
        scannedDates: [...scannedDates],
        errorCode: SNAPSHOT_READ_ERROR_CODE,
        cause: caught,
      }
    }
    if (snapshot != null) {
      if (dateStr === requestedDate) {
        return {
          status: 'resolved',
          snapshot,
          resolvedDate: dateStr,
          isFallback: false,
          scannedDates,
        }
      }
      return {
        status: 'walkback-resolved',
        snapshot,
        resolvedDate: dateStr,
        isFallback: true,
        scannedDates,
      }
    }
  }

  return {
    status: 'window-exhausted',
    snapshot: null,
    resolvedDate: null,
    isFallback: false,
    scannedDates,
  }
}
