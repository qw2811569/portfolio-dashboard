// @ts-check
// FinMind scheduled maintenance window (PD-8, owner rule 2026-12-03):
// every Sunday [00:00, 07:00) Asia/Taipei FinMind does not serve requests.
//
// One clock rule for every FinMind I/O entry (governor, health `user_info`, the
// src client's direct upstream fetches, the valuation adapter's retry, cron
// handlers and runners). Callers check BEFORE each outbound attempt, including
// each retry, so a request first sent on Saturday 23:59:59 whose retry would
// land at Sunday 00:00:00 is stopped at the retry.
//
// Leaf module: imports only the error vocabulary leaf, no env, no Node APIs —
// the browser bundle (src/lib/dataAdapters/finmindClient.js) can load it.

export const FINMIND_MAINTENANCE_TIME_ZONE = 'Asia/Taipei'
/** 0 = Sunday (Intl weekday 'Sun') */
export const FINMIND_MAINTENANCE_WEEKDAY = 'Sun'
export const FINMIND_MAINTENANCE_START_HOUR = 0
export const FINMIND_MAINTENANCE_END_HOUR = 7
/** token for a refusal in message text, run-receipt details and chips price-series reasons (not an error `code`) */
export const FINMIND_MAINTENANCE_CODE = 'finmind_maintenance'
/** degraded / deferred reason string used in API payloads, summaries and logs */
export const FINMIND_MAINTENANCE_REASON = 'finmind-maintenance'
/** user-facing label: maintenance is not an outage */
export const FINMIND_MAINTENANCE_LABEL = 'FinMind 維護中'

const partsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: FINMIND_MAINTENANCE_TIME_ZONE,
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

// Stored on globalThis (not a module `let`) so a test seam survives `vi.resetModules()` re-instantiation.
const CLOCK_KEY = Symbol.for('jcv.finmindMaintenance.defaultClock')

/**
 * The override is honoured ONLY in a test process (Vitest sets VITEST; subprocess witnesses pass
 * NODE_ENV=test). A browser bundle has no `process`, and production Node never sets either, so there the
 * default is always `Date.now()` whatever sits on globalThis (R1 minor #7).
 */
function testSeamAllowed() {
  const env = typeof process !== 'undefined' && process?.env ? process.env : null
  return Boolean(env && (env.VITEST || env.NODE_ENV === 'test'))
}

/**
 * The wall clock every caller uses when it was not handed one. Production: `Date.now()`.
 * @returns {number}
 */
export function finmindMaintenanceNow() {
  const override = testSeamAllowed() ? /** @type {any} */ (globalThis)[CLOCK_KEY] : null
  return typeof override === 'function' ? override() : Date.now()
}

/**
 * Test seam only. Throws outside a test process. Pass `null` to restore `Date.now()`.
 * @param {(() => number) | null} clock
 */
export function __setFinMindMaintenanceClockForTests(clock) {
  if (!testSeamAllowed())
    throw new Error('__setFinMindMaintenanceClockForTests is only available in a test process')
  if (typeof clock === 'function') /** @type {any} */ (globalThis)[CLOCK_KEY] = clock
  else delete (/** @type {any} */ (globalThis)[CLOCK_KEY])
}

/** @param {unknown} value */
function toEpochMs(value) {
  if (value == null) return finmindMaintenanceNow()
  if (typeof value === 'function') return toEpochMs(value())
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return value
  return new Date(/** @type {any} */ (value)).getTime()
}

/** @param {number} ms */
function taipeiParts(ms) {
  /** @type {Record<string, string>} */
  const parts = {}
  for (const part of partsFormatter.formatToParts(new Date(ms))) parts[part.type] = part.value
  return {
    weekday: parts.weekday,
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  }
}

/** Taipei has had no DST since 1979; +08:00 is exact for any date this code will see. */
function taipeiWallClockIso(date, hour) {
  return new Date(`${date}T${String(hour).padStart(2, '0')}:00:00+08:00`).toISOString()
}

/**
 * State of the window at `now` (Date | epoch ms | ISO | clock function; default `Date.now()`).
 * `endsAt` / `resumeAt` are ISO instants; `taipeiDate` is the Taipei calendar date at `now`.
 * @param {unknown} [now]
 */
export function getFinMindMaintenanceState(now) {
  const ms = toEpochMs(now)
  if (!Number.isFinite(ms)) throw new TypeError('getFinMindMaintenanceState: invalid clock value')
  const p = taipeiParts(ms)
  const active =
    p.weekday === FINMIND_MAINTENANCE_WEEKDAY &&
    p.hour >= FINMIND_MAINTENANCE_START_HOUR &&
    p.hour < FINMIND_MAINTENANCE_END_HOUR
  return {
    active,
    timeZone: FINMIND_MAINTENANCE_TIME_ZONE,
    checkedAt: new Date(ms).toISOString(),
    taipeiDate: p.date,
    taipeiWeekday: p.weekday,
    startsAt: active ? taipeiWallClockIso(p.date, FINMIND_MAINTENANCE_START_HOUR) : null,
    endsAt: active ? taipeiWallClockIso(p.date, FINMIND_MAINTENANCE_END_HOUR) : null,
    resumeAt: active ? taipeiWallClockIso(p.date, FINMIND_MAINTENANCE_END_HOUR) : null,
  }
}

/** @param {unknown} [now] */
export function isFinMindMaintenanceWindow(now) {
  return getFinMindMaintenanceState(now).active
}

/**
 * @param {unknown} [now]
 * @param {{ context?: string }} [options]
 */
/**
 * The refusal raised by the FinMind transport inside the window. Deliberately NOT a FinMindApiError and it
 * carries no `code`: it is not an upstream status/quota/contract outcome. Identity is the class / the
 * `maintenance` flag (`isFinMindMaintenanceError`). `status: 503` keeps generic transient classifiers
 * (HPI security master, I/O shape checks) on their transient branch instead of a permanent / contract one.
 */
export class FinMindMaintenanceError extends Error {
  /** @param {string} message @param {{ resumeAt: string | null }} details */
  constructor(message, { resumeAt }) {
    super(message)
    this.name = 'FinMindMaintenanceError'
    this.status = 503
    this.maintenance = true
    this.reason = FINMIND_MAINTENANCE_REASON
    this.resumeAt = resumeAt
  }
}

/**
 * @param {unknown} [now]
 * @param {{ context?: string }} [options]
 */
export function createFinMindMaintenanceError(now, { context = '' } = {}) {
  const state = getFinMindMaintenanceState(now)
  // the `[finmind_maintenance]` token survives consumers that keep only a message string (security master
  // `why`, envelope messages), so a deferral stays recognisable after it crosses such a boundary
  return new FinMindMaintenanceError(
    `[${FINMIND_MAINTENANCE_CODE}] FinMind scheduled maintenance (Sun 00:00-07:00 Asia/Taipei) until ${state.resumeAt}${
      context ? ` · ${context}` : ''
    }`,
    { resumeAt: state.resumeAt }
  )
}

/**
 * Throw a FinMindMaintenanceError when the window is open. Production code calls this ONLY through the
 * FinMind transport (`api/_lib/finmind-transport.js`), immediately before the outbound fetch.
 * @param {unknown} [now]
 * @param {{ context?: string }} [options]
 */
export function assertFinMindAvailable(now, options = {}) {
  const ms = toEpochMs(now)
  if (isFinMindMaintenanceWindow(ms)) throw createFinMindMaintenanceError(ms, options)
}

/**
 * A maintenance deferral that reached a consumer only as text (e.g. `identity_source_unavailable` whose `why`
 * concatenates source messages, or an error wrapping it). Returns the resume instant when one is named.
 * @param {unknown} value error or message
 * @returns {{ resumeAt: string | null } | null}
 */
export function findFinMindMaintenance(value) {
  if (isFinMindMaintenanceError(value))
    return { resumeAt: /** @type {any} */ (value).resumeAt ?? null }
  const seen = new Set()
  let cursor = value
  while (cursor && typeof cursor === 'object' && !seen.has(cursor)) {
    seen.add(cursor)
    const text = String(/** @type {any} */ (cursor).message ?? '')
    const hit = matchMaintenanceText(text)
    if (hit) return hit
    cursor = /** @type {any} */ (cursor).cause
    if (isFinMindMaintenanceError(cursor))
      return { resumeAt: /** @type {any} */ (cursor).resumeAt ?? null }
  }
  return typeof value === 'string' ? matchMaintenanceText(value) : null
}

/** @param {string} text */
function matchMaintenanceText(text) {
  if (!text.includes(`[${FINMIND_MAINTENANCE_CODE}]`)) return null
  const until = /until (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)/u.exec(text)
  return { resumeAt: until ? until[1] : null }
}

/** @param {unknown} error */
export function isFinMindMaintenanceError(error) {
  if (!error || typeof error !== 'object') return false
  const e = /** @type {any} */ (error)
  return (
    error instanceof FinMindMaintenanceError ||
    (e.maintenance === true && e.reason === FINMIND_MAINTENANCE_REASON) ||
    e.name === 'FinMindMaintenanceError'
  )
}
