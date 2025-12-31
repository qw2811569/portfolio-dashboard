import {
  getLastSuccessScopeDescriptor,
  readLastSuccess as readLastSuccessFromStore,
  writeLastSuccess as writeLastSuccessFromStore,
} from '../../api/_lib/last-success-store.js'
import { getTaipeiClock } from './datetime.js'

const DEFAULT_WEEKDAY_SUCCESS_GAP = 1
const DEFAULT_CALENDAR_SUCCESS_GAP = 1

export function getLastSuccessBlobKey(job) {
  return `last-success-${String(job || '').trim()}.json`
}

function resolveLastSuccessAccess(job, override) {
  return getLastSuccessScopeDescriptor(job, null, override).access
}

/**
 * A PUBLIC (world-readable) marker must not persist ANY caller-supplied `reason`: a slug-shaped allowlist
 * can't tell a legitimate classifier ('blob_write_failed') from a secret that happens to be slug-shaped
 * ('sk_secret_123') — both match. So public markers drop the reason to null entirely (the public crons don't
 * attach a reason in practice; ops use lastAttemptStatus + the fixed safe message). Private markers are not
 * exposed, so their reason passes through unchanged for debugging/filtering.
 */
function sanitizeMarkerReason(reason, isPublic) {
  if (reason == null) return null
  return isPublic ? null : reason
}

function parseMarketDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return null
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
}

export function countElapsedWeekdays(fromValue, toValue) {
  const from = new Date(fromValue)
  const to = new Date(toValue)
  if (
    Number.isNaN(from.getTime()) ||
    Number.isNaN(to.getTime()) ||
    from.getTime() >= to.getTime()
  ) {
    return 0
  }

  const fromMarketDate = parseMarketDate(getTaipeiClock(from).marketDate)
  const toMarketDate = parseMarketDate(getTaipeiClock(to).marketDate)
  if (!fromMarketDate || !toMarketDate || fromMarketDate.getTime() >= toMarketDate.getTime()) {
    return 0
  }

  const cursor = new Date(fromMarketDate.getTime())
  let elapsedWeekdays = 0

  while (cursor.getTime() < toMarketDate.getTime()) {
    cursor.setUTCDate(cursor.getUTCDate() + 1)
    const weekday = cursor.getUTCDay()
    if (weekday !== 0 && weekday !== 6) elapsedWeekdays += 1
  }

  return elapsedWeekdays
}

export function countElapsedCalendarDays(fromValue, toValue) {
  const fromDate = new Date(fromValue)
  const toDate = new Date(toValue)
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) return 0

  const from = parseMarketDate(getTaipeiClock(fromDate).marketDate)
  const to = parseMarketDate(getTaipeiClock(toDate).marketDate)
  if (!from || !to || from.getTime() >= to.getTime()) return 0

  return Math.max(0, Math.round((to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000)))
}

/** @param {string} job @param {Record<string, any>} [opts] */
export async function readLastSuccessMarker(job, options = {}) {
  const {
    logger = console,
    access,
    readLastSuccessImpl = readLastSuccessFromStore,
    ...storeOptions
  } = options
  const key = getLastSuccessBlobKey(job)

  try {
    return await readLastSuccessImpl(job, null, {
      ...storeOptions,
      accessOverride: access,
      logger,
    })
  } catch (error) {
    logger.warn(`[cron-monitor] failed to read ${key}:`, error)
    // safe-error-render: internal outage diagnostic, not user-facing UI copy
    const outage = /** @type {Error & {code?: string, job?: string, key?: string}} */ (
      new Error(
        `[cron-monitor] failed to read ${key}: ${/** @type {any} */ (error)?.message || error}`
      )
    )
    outage.code = 'STORAGE_OUTAGE'
    outage.cause = error
    outage.job = job
    outage.key = key
    throw outage
  }
}

/** @param {string} job @param {Record<string, any>} [opts] */
export async function writeLastSuccessMarker(job, options = {}) {
  const {
    now = new Date(),
    expectedCadence = 'weekday-daily',
    maxWeekdayGap = DEFAULT_WEEKDAY_SUCCESS_GAP,
    maxDayGap = DEFAULT_CALENDAR_SUCCESS_GAP,
    previousMarker = null,
    putImpl,
    logger = console,
    access,
    writeLastSuccessImpl = writeLastSuccessFromStore,
    ...storeOptions
  } = options
  const previousSuccessAt = String(previousMarker?.lastSuccessAt || '').trim()
  const normalizedCadence =
    expectedCadence === 'daily' || expectedCadence === 'calendar-daily' ? 'daily' : 'weekday-daily'
  const elapsedWeekdays = previousSuccessAt ? countElapsedWeekdays(previousSuccessAt, now) : 0
  const elapsedDays = previousSuccessAt ? countElapsedCalendarDays(previousSuccessAt, now) : 0
  const late =
    normalizedCadence === 'daily' ? elapsedDays > maxDayGap : elapsedWeekdays > maxWeekdayGap

  if (late) {
    logger.warn(
      normalizedCadence === 'daily'
        ? `[cron-monitor] lateness alert for ${job}: ${elapsedDays} calendar-day gaps since ${previousSuccessAt}`
        : `[cron-monitor] lateness alert for ${job}: ${elapsedWeekdays} weekday gaps since ${previousSuccessAt}`
    )
  }

  const payload = {
    job,
    lastSuccessAt: now.toISOString(),
    lastAttemptAt: now.toISOString(),
    lastAttemptStatus: 'success',
    expectedCadence: normalizedCadence,
    maxWeekdayGap,
    maxDayGap,
    lateness: {
      late,
      elapsedWeekdays,
      elapsedDays,
      previousSuccessAt: previousSuccessAt || null,
    },
  }

  await writeLastSuccessImpl(job, null, payload, {
    ...storeOptions,
    putImpl,
    accessOverride: access,
    logger,
  })

  return payload
}

/** @param {string} job @param {Record<string, any>} [opts] */
export async function markCronSuccess(job, options = {}) {
  const {
    now = new Date(),
    expectedCadence = 'weekday-daily',
    maxDayGap = DEFAULT_CALENDAR_SUCCESS_GAP,
    logger = console,
    readLastSuccessImpl = readLastSuccessFromStore,
    writeLastSuccessImpl = writeLastSuccessFromStore,
    ...storeOptions
  } = options
  const previousMarker = await readLastSuccessMarker(job, {
    ...storeOptions,
    logger,
    readLastSuccessImpl,
  })

  return writeLastSuccessMarker(job, {
    ...storeOptions,
    now,
    expectedCadence,
    previousMarker,
    maxDayGap,
    logger,
    writeLastSuccessImpl,
  })
}

function normalizeFailureOptions(errorOrOptions = {}, maybeOptions = undefined) {
  if (maybeOptions || errorOrOptions instanceof Error) {
    return {
      ...(maybeOptions || {}),
      error:
        maybeOptions?.error ||
        (errorOrOptions instanceof Error ? errorOrOptions : maybeOptions?.error) ||
        null,
    }
  }

  return errorOrOptions || {}
}

export async function markCronFailure(job, errorOrOptions = {}, maybeOptions = undefined) {
  const {
    now = new Date(),
    expectedCadence = 'weekday-daily',
    maxWeekdayGap = DEFAULT_WEEKDAY_SUCCESS_GAP,
    maxDayGap = DEFAULT_CALENDAR_SUCCESS_GAP,
    logger = console,
    access,
    error = null,
    readLastSuccessImpl = readLastSuccessFromStore,
    writeLastSuccessImpl = writeLastSuccessFromStore,
    ...storeOptions
  } = normalizeFailureOptions(errorOrOptions, maybeOptions)

  const publicMarker = resolveLastSuccessAccess(job, access) === 'public'

  const previousMarker = await readLastSuccessMarker(job, {
    ...storeOptions,
    logger,
    access,
    readLastSuccessImpl,
  })

  const previousSuccessAt = String(previousMarker?.lastSuccessAt || '').trim() || null
  const normalizedCadence =
    expectedCadence === 'daily' || expectedCadence === 'calendar-daily' ? 'daily' : 'weekday-daily'
  const elapsedWeekdays = previousSuccessAt ? countElapsedWeekdays(previousSuccessAt, now) : 0
  const elapsedDays = previousSuccessAt ? countElapsedCalendarDays(previousSuccessAt, now) : 0

  const payload = {
    job,
    lastSuccessAt: previousSuccessAt,
    lastAttemptAt: new Date(now).toISOString(),
    lastAttemptStatus: 'failed',
    expectedCadence: normalizedCadence,
    maxWeekdayGap,
    maxDayGap,
    lateness: {
      late:
        normalizedCadence === 'daily' ? elapsedDays > maxDayGap : elapsedWeekdays > maxWeekdayGap,
      elapsedWeekdays,
      elapsedDays,
      previousSuccessAt,
    },
    // A PUBLIC-scope marker (collect-news / collect-daily-events / tw-events-worker) is world-readable, so it
    // must NOT persist a raw error.message — that can carry a GCS bucket/key, internal endpoint, or storage
    // adapter diagnostic. Redact to a fixed safe string; the raw message stays in server logs (the cron's own
    // catch logs it) and ops still get the sanitized `reason`. Private markers keep the raw message unchanged.
    error: publicMarker
      ? error?.message
        ? 'cron run failed (see server logs)'
        : null
      : error?.message || null,
    // Structured failure reason (when the caller attached `error.reason`), so
    // ops/alerts can filter without parsing the human message. Null for callers
    // that don't classify (unchanged behavior). Added 2026-06-13 for the chips
    // honest-threshold policy (api/_lib/chips/cron-outcome.js).
    // On a PUBLIC marker the reason is also world-readable, so only a bounded classifier SLUG is allowed
    // through — an arbitrary string (a URL/token) or an object (which would serialize) is dropped to null.
    reason: sanitizeMarkerReason(
      (error && typeof error === 'object' && 'reason' in error && error.reason) || null,
      publicMarker
    ),
  }

  await writeLastSuccessImpl(job, null, payload, {
    ...storeOptions,
    accessOverride: access,
    logger,
  })

  return payload
}

/**
 * Freshness-honest cron outcome. Advance lastSuccessAt ONLY when the run actually PRODUCED its output;
 * a run that produced nothing (every upstream failed) or threw must markCronFailure — which PRESERVES
 * the previous lastSuccessAt and sets lastAttemptStatus:'failed', so server-health surfaces the outage
 * instead of leaving a stale green marker that makes the post-close dashboard treat today's missing data
 * as fresh. `produced` is the cron's own "did this run write real output" predicate.
 *
 * @param {string} job
 * @param {{ produced: boolean, error?: Error | null } & Record<string, any>} options
 */
export async function markCronOutcome(job, { produced, error = null, ...options } = {}) {
  if (produced) return markCronSuccess(job, options)
  return markCronFailure(job, { ...options, error })
}
