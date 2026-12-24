import { MARKET_TIMEZONE, POST_CLOSE_SYNC_MINUTES } from '../constants.js'
import { toNullableNumber } from './numericUtils.js'

export function parseStoredDate(value) {
  if (!value || typeof value !== 'string') return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export function parseFlexibleDate(value) {
  if (!value) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : new Date(value)
  if (typeof value === 'number') {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? null : date
  }

  const raw = String(value).trim()
  if (!raw) return null

  const slashDate = raw.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/)
  if (slashDate) {
    const date = new Date(Number(slashDate[1]), Number(slashDate[2]) - 1, Number(slashDate[3]))
    return Number.isNaN(date.getTime()) ? null : date
  }

  const isoDate = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (isoDate) {
    const date = new Date(Number(isoDate[1]), Number(isoDate[2]) - 1, Number(isoDate[3]))
    return Number.isNaN(date.getTime()) ? null : date
  }

  const parsed = new Date(raw)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

// Audit Phase 1 R1 (Codex B6 / Qwen B1) — `new Date().toISOString().slice(0, 10)`
// returned UTC date, not the Asia/Taipei market date. During the
// 00:00–08:00 Taipei window (UTC 16:00–24:00 prior day) this returned
// yesterday, corrupting all storage keys, freshness math, and event
// "today" comparisons. Resolved by formatting against an explicit
// `Asia/Taipei` calendar. Local helper avoids a cross-module dependency
// on `dataAdapters/twseOfficialUtils.js` so `datetime.js` stays the
// canonical low-level utility module.
export function formatTaipeiDate(date = new Date()) {
  const target = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date()
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(target)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

export function todayStorageDate() {
  return formatTaipeiDate(new Date())
}

// ROOT-C: the canonical "N days/years before `now`, as an Asia/Taipei storage date".
// Replaces the `new Date(); d.setDate(d.getDate()-n); d.toISOString().slice(0,10)`
// pattern that mixed LOCAL arithmetic with UTC serialization — between 00:00-08:00
// Taipei that returns the PREVIOUS day, so e.g. a price-history start_date diverged
// from a Taipei-aware end_date by a day. Anchors to the Taipei calendar date of
// `now`, then does the offset in UTC so it can never drift by timezone.
function offsetTaipeiStorageDate(now, { days = 0, years = 0 } = {}) {
  const base = formatTaipeiDate(now instanceof Date ? now : new Date())
  const [y, m, d] = base.split('-').map(Number)
  const ms = Date.UTC(y - years, m - 1, d - days)
  const back = new Date(ms)
  const yy = back.getUTCFullYear()
  const mm = String(back.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(back.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

/** @param {number} days @param {Date} [now] @returns {string} YYYY-MM-DD (Asia/Taipei) */
export function storageDateDaysAgo(days = 0, now = new Date()) {
  return offsetTaipeiStorageDate(now, { days: toNullableNumber(days) ?? 0 })
}

/** @param {number} years @param {Date} [now] @returns {string} YYYY-MM-DD (Asia/Taipei) */
export function storageDateYearsAgo(years = 0, now = new Date()) {
  return offsetTaipeiStorageDate(now, { years: toNullableNumber(years) ?? 0 })
}

// Phase 4B (UTC date trap sweep) — sibling helpers for the two other
// common date formats that production code derived via inline
// `new Date().toISOString().slice(0, 10).replace(/-/g, ...)`. All three
// now route through `formatTaipeiDate` so the Asia/Taipei 00:00-08:00
// UTC-drift trap is impossible to re-introduce by accident.
export function todaySlashDate() {
  return formatTaipeiDate(new Date()).replace(/-/g, '/')
}

export function todayCompactDate() {
  return formatTaipeiDate(new Date()).replace(/-/g, '')
}

export function normalizeTradingDayKey(value) {
  const raw = String(value || '').trim()
  if (!raw) return null

  const dashed = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/)
  const compact = raw.match(/^(\d{4})(\d{2})(\d{2})$/)
  const match = dashed || compact
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return null

  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null
  }

  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function formatDateToStorageDate(value) {
  const parsed = parseFlexibleDate(value)
  return parsed ? formatTaipeiDate(parsed) : todayStorageDate()
}

// Audit Phase 4C F10 R3 — Codex caught that `parseFlexibleDate('YYYY-MM-DD')`
// constructs `new Date(y, m, d)` in BROWSER LOCAL timezone. A Tokyo-resident
// user (UTC+9) parsing '2026-05-22' gets `2026-05-21T15:00:00Z`, which
// `formatTaipeiDate` then renders as '2026-05-21' — losing a calendar day.
// `parseFlexibleDate('2026-02-31')` also silently normalizes to 2026-03-03.
// `matchesTaipeiCalendarDay` treats `YYYY-MM-DD` / `YYYY/MM/DD` strings as
// calendar days (direct compare, with validity check), and falls back to
// Taipei-formatted parse only for Date / numeric / freeform string inputs.
export function matchesTaipeiCalendarDay(value, today = todayStorageDate()) {
  if (value === null || value === undefined || value === '') return false

  // SWEEP-11 (#17): the value branch normalizes '/' → '-', but `today` was compared byte-exact, so a
  // slash-format today ('YYYY/MM/DD', e.g. morningNoteBuilder's todaySlashDate) never matched a
  // dash-normalized value. Normalize today the same way — dash callers (todayStorageDate) are a
  // no-op, so this is zero-regression and makes the both-formats contract this function documents hold.
  const todaySlash =
    typeof today === 'string' ? today.trim().match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/) : null
  const normalizedToday = todaySlash
    ? `${todaySlash[1]}-${String(todaySlash[2]).padStart(2, '0')}-${String(todaySlash[3]).padStart(2, '0')}`
    : today

  if (typeof value === 'string') {
    const raw = value.trim()
    if (!raw) return false

    const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (iso) {
      const y = Number(iso[1])
      const m = Number(iso[2])
      const d = Number(iso[3])
      if (m < 1 || m > 12 || d < 1 || d > 31) return false
      const probe = new Date(Date.UTC(y, m - 1, d))
      if (
        probe.getUTCFullYear() !== y ||
        probe.getUTCMonth() !== m - 1 ||
        probe.getUTCDate() !== d
      ) {
        return false
      }
      return raw === normalizedToday
    }

    const slash = raw.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/)
    if (slash) {
      const normalized = `${slash[1]}-${String(slash[2]).padStart(2, '0')}-${String(slash[3]).padStart(2, '0')}`
      return matchesTaipeiCalendarDay(normalized, normalizedToday)
    }
  }

  const parsed = parseFlexibleDate(value)
  if (!parsed) return false
  return formatTaipeiDate(parsed) === normalizedToday
}

export function daysSince(value, now = new Date()) {
  const parsed = parseFlexibleDate(value)
  if (!parsed) return null

  const current = now instanceof Date ? new Date(now) : parseFlexibleDate(now)
  if (!current) return null

  parsed.setHours(0, 0, 0, 0)
  current.setHours(0, 0, 0, 0)
  return Math.round((current.getTime() - parsed.getTime()) / (1000 * 60 * 60 * 24))
}

/**
 * Signed CALENDAR-day difference `to - from`, anchored to the Asia/Taipei market calendar and
 * computed via `Date.UTC` so it is DST-immune (raw `(b-a)/86400000` floors off-by-one across a
 * spring-forward; `daysSince` setHours-anchors to the VIEWER's local day, which drifts a Taipei
 * market date for a non-Taipei user). Use this for market-date age / windows, NOT viewer-relative age.
 *
 * Accepts a Date (its Taipei calendar day is taken via getTaipeiClock) or a 'YYYY-MM-DD' / 'YYYY/MM/DD'
 * string (its leading date is read directly — it already IS a Taipei market date). Returns null if
 * either side is unparseable.
 * @param {Date | string | null | undefined} from
 * @param {Date | string | null | undefined} to
 * @returns {number | null}
 */
export function calendarDaysBetween(from, to) {
  const a = toTaipeiCalendarParts(from)
  const b = toTaipeiCalendarParts(to)
  if (!a || !b) return null
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000)
}

/**
 * @param {Date | string | null | undefined} value
 * @returns {{ y: number, m: number, d: number } | null}
 */
function toTaipeiCalendarParts(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    const [y, m, d] = getTaipeiClock(value).marketDate.split('-').map(Number)
    return { y, m, d }
  }
  const match = String(value ?? '')
    .trim()
    .match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  if (!match) return null
  const y = Number(match[1])
  const m = Number(match[2])
  const d = Number(match[3])
  // Reject impossible months/days so an out-of-range string can't silently overflow via Date.UTC
  // (e.g. '2026-02-31' → Mar 3). Day 1-31 is a coarse guard; exact month-length validation is
  // unnecessary here — callers feed canonical market dates.
  if (m < 1 || m > 12 || d < 1 || d > 31) return null
  return { y, m, d }
}

export function computeStaleness(
  value,
  thresholdDays,
  { missingWhenEmpty = true, now = new Date() } = {}
) {
  if (value == null || value === '') return missingWhenEmpty ? 'missing' : 'stale'
  const age = daysSince(value, now)
  if (age == null) return 'missing'
  return age <= thresholdDays ? 'fresh' : 'stale'
}

/**
 * Normalize an Intl `hour` part to the 0-23 range. Under `hour12: false`, ICU picks
 * hourCycle h23 or h24 per runtime: h23 renders Taipei midnight as "00" (macOS/Node 24),
 * but h24 renders it as "24" (the VM's Node 20). A raw `Number(hourPart)` then yields 24,
 * so any `hour*60 + minute` becomes 1440+ and corrupts clock/cron/sync gates
 * (canRunPostClosePriceSync, publish-window checks, market-open checks). Map 24→0; pass
 * 0-23 through; empty/NaN → 0. This is the numeric twin of the h24 string fix (SWEEP-45a)
 * and mirrors the existing 24→0 guards in freshness.js / brain-store.js. (SWEEP-45e)
 *
 * Contract: expects an Intl `hour: '2-digit'` part ("00".."24"). It is NOT a general
 * sanitizer — the `% 24` fold only special-cases the h24 "24"; other out-of-domain
 * inputs pass through ("23.5"→23.5, "-1"→-1). Non-numeric/empty → 0 (preserves the
 * `Number(x || 0)` fallback the callsites had).
 *
 * @param {string | number} hourPart Intl hour part, "00".."24"
 * @returns {number} hour in 0-23
 */
export function normalizeClockHour(hourPart) {
  return (toNullableNumber(hourPart) ?? 0) % 24
}

export function getTaipeiClock(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: MARKET_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hour12: false,
  }).formatToParts(date)

  const info = Object.fromEntries(
    parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value])
  )
  const hour = normalizeClockHour(info.hour)
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const minute = Number(info.minute || 0)

  return {
    marketDate: `${info.year}-${info.month}-${info.day}`,
    weekday: info.weekday || '',
    hour,
    minute,
    minutes: hour * 60 + minute,
    isWeekend: info.weekday === 'Sat' || info.weekday === 'Sun',
  }
}

// Canonical 24-hour Asia/Taipei wall-clock "HH:MM" for display stamps (price-sync / last-update /
// daily-report / event-review / trade-fallback). Pins the market timezone AND the 24-hour hour cycle in
// ONE place — no callsite can hand-roll the zh-TW toLocaleTimeString options and forget hour12:false,
// which is the NEW-H drift that rendered "下午01:30" inconsistently with the app's other 24-hour stamps.
//
// Midnight normalization: hour12:false is engine-dependent at 00:00 — some V8/ICU builds resolve it to
// hourCycle h24 and render Taipei midnight as "24:00" (this repo's CI/VM runtime does; the local dev V8
// happens to render "00:00"). The old per-site inline calls inherited that split, so production actually
// showed "24:00" at midnight on the VM. Formatting through this one helper lets us normalize the leading
// "24:" to "00:" so EVERY engine shows the conventional 24-hour midnight — deterministic and correct,
// which is the whole point of a canonical formatter. All non-midnight times are byte-identical to the old
// output. Like the old inline code, a bad Date yields "Invalid Date" (the replace is a no-op on it) rather
// than throwing. Distinct from formatTime() below, which is browser-local (getHours) and wrong for a
// non-Taipei viewer.
export function formatTaipeiClockHHMM(date = new Date()) {
  return date
    .toLocaleTimeString('zh-TW', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: MARKET_TIMEZONE,
      hour12: false,
    })
    .replace(/^24:/, '00:')
}

// Canonical Taipei "M/D HH:MM" wall-clock stamp. Every surface that shows a Taipei date+time must
// route through this, NOT a raw `Intl.DateTimeFormat`/`toLocaleString` with hour12:false — on this
// repo's CI/VM the ICU resolves zh-TW+hour12:false to hourCycle h24 and renders Taipei midnight as
// "24:07" (local dev V8 shows "00:07"). Composing the date part with the already-normalized
// formatTaipeiClockHHMM guarantees a conventional "00:07" on every engine. See
// feedback_tolocaletimestring_midnight_h24_trap.
export function formatTaipeiMonthDayClock(value, { padDate = false } = {}) {
  // `new Date(null)` is the epoch (a valid date), not NaN — guard falsy input explicitly so a
  // missing timestamp renders '' rather than "1/1 08:00".
  if (value == null || value === '') return ''
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const monthDay = new Intl.DateTimeFormat('zh-TW', {
    timeZone: MARKET_TIMEZONE,
    month: padDate ? '2-digit' : 'numeric',
    day: padDate ? '2-digit' : 'numeric',
  }).format(date)
  return `${monthDay} ${formatTaipeiClockHHMM(date)}`
}

export function priceEvidenceRetryDecision({
  enabled = false,
  completeAsOf = null,
  targetDate,
  attempts = 0,
  lastAttemptAt = null,
  now = new Date(),
  maxAttempts = 3,
  backoffMs = 60000,
  lateAttemptMinutes = 22 * 60 + 15,
} = {}) {
  if (!enabled) return { allowed: false, reason: 'disabled' }
  if (normalizeTradingDayKey(completeAsOf) === normalizeTradingDayKey(targetDate) && targetDate)
    return { allowed: false, reason: 'complete' }
  if (
    !Number.isInteger(attempts) ||
    attempts < 0 ||
    !Number.isInteger(maxAttempts) ||
    maxAttempts < 1 ||
    attempts >= maxAttempts
  )
    return { allowed: false, reason: 'budget-exhausted' }
  const last = lastAttemptAt ? Date.parse(lastAttemptAt) : null
  const current = new Date(now).getTime()
  if (
    !Number.isFinite(current) ||
    !Number.isFinite(backoffMs) ||
    backoffMs < 0 ||
    (lastAttemptAt && !Number.isFinite(last))
  )
    return { allowed: false, reason: 'invalid-retry' }
  const delayMs = last == null ? 0 : Math.max(0, backoffMs - (current - last))
  // Preserve one attempt for late official publication instead of exhausting
  // a daily budget minutes after close. This checkpoint is configurable when
  // QS-R approves its provider schedule; it is not a guarantee of availability.
  if (maxAttempts > 1 && attempts === maxAttempts - 1 && lateAttemptMinutes != null) {
    if (
      !Number.isInteger(lateAttemptMinutes) ||
      lateAttemptMinutes < 0 ||
      lateAttemptMinutes >= 24 * 60
    )
      return { allowed: false, reason: 'invalid-retry' }
    const hour = String(Math.floor(lateAttemptMinutes / 60)).padStart(2, '0')
    const minute = String(lateAttemptMinutes % 60).padStart(2, '0')
    const checkpoint = Date.parse(
      `${normalizeTradingDayKey(targetDate)}T${hour}:${minute}:00+08:00`
    )
    if (!Number.isFinite(checkpoint)) return { allowed: false, reason: 'invalid-retry' }
    const reservedDelay = Math.max(delayMs, checkpoint - current)
    if (reservedDelay > 0) return { allowed: false, reason: 'backoff', delayMs: reservedDelay }
  }
  return { allowed: delayMs === 0, reason: delayMs ? 'backoff' : 'retry-ready', delayMs }
}

export function getSessionCloseTimestampMs(day, closeMinutes = POST_CLOSE_SYNC_MINUTES) {
  const normalizedDay = normalizeTradingDayKey(day)
  if (!normalizedDay || !Number.isFinite(closeMinutes)) return Number.NaN
  const totalMinutes = Math.max(0, Math.floor(closeMinutes))
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0')
  const mm = String(totalMinutes % 60).padStart(2, '0')
  return Date.parse(`${normalizedDay}T${hh}:${mm}:00+08:00`)
}

export function canRunPostClosePriceSync(date = new Date(), syncMeta = null, retry = {}) {
  const clock = getTaipeiClock(date)
  if (clock.isWeekend) return { allowed: false, reason: 'market-closed', clock }
  if (clock.minutes < POST_CLOSE_SYNC_MINUTES)
    return { allowed: false, reason: 'before-close', clock }
  const retryDecision = priceEvidenceRetryDecision({
    ...retry,
    targetDate: clock.marketDate,
    now: date,
  })
  if (retry.enabled && !retryDecision.allowed)
    return { allowed: false, reason: `evidence-${retryDecision.reason}`, clock }
  if (priceEvidenceRetryDecision({ ...retry, targetDate: clock.marketDate, now: date }).allowed)
    return { allowed: true, reason: 'evidence-retry', clock }
  const syncedAtMs = syncMeta?.syncedAt ? Date.parse(String(syncMeta.syncedAt)) : NaN
  const closeAtMs = getSessionCloseTimestampMs(clock.marketDate)
  const wasBeforeClose =
    Number.isFinite(syncedAtMs) && Number.isFinite(closeAtMs) && syncedAtMs < closeAtMs
  if (
    normalizeTradingDayKey(syncMeta?.marketDate) === clock.marketDate &&
    syncMeta?.status &&
    syncMeta.status !== 'idle' &&
    !wasBeforeClose
  ) {
    return { allowed: false, reason: 'already-synced', clock }
  }
  return { allowed: true, reason: 'ready', clock }
}

// True when a persisted/observed marketDate refers to the same trading day as the
// clock. MUST normalize both sides: TWSE `item.d` (and therefore the persisted
// marketPriceSync/cache marketDate) is COMPACT `20260618`, while clock.marketDate
// is DASHED `2026-06-18`, so a raw `===` is always false — which silently makes
// "already synced today" never true and force-repair always fire on trading days.
export function isMarketDateForClock(marketDate, clock) {
  const canonical = normalizeTradingDayKey(marketDate)
  const clockKey = normalizeTradingDayKey(clock?.marketDate)
  return Boolean(canonical && clockKey && canonical === clockKey)
}

export function formatDateTW(value) {
  const date = value instanceof Date ? value : parseFlexibleDate(value)
  if (!date) return ''
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}/${month}/${day}`
}

export function formatDateMD(value) {
  const date = value instanceof Date ? value : parseFlexibleDate(value)
  if (!date) return ''
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${month}/${day}`
}

export function formatTime(value) {
  const date = value instanceof Date ? value : parseFlexibleDate(value)
  if (!date) return ''
  const hour = String(date.getHours()).padStart(2, '0')
  const minute = String(date.getMinutes()).padStart(2, '0')
  return `${hour}:${minute}`
}

export function formatDateTime(value) {
  const date = value instanceof Date ? value : parseFlexibleDate(value)
  if (!date) return ''
  return `${formatDateTW(date)} ${formatTime(date)}`
}

export function getRelativeTime(value, now = new Date()) {
  const date = parseFlexibleDate(value)
  if (!date) return ''

  const diffMs = now.getTime() - date.getTime()
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))

  if (diffDays === 0) return '今天'
  if (diffDays === 1) return '昨天'
  if (diffDays < 7) return `${diffDays}天前`
  if (diffDays < 30) return `${Math.floor(diffDays / 7)}週前`
  if (diffDays < 365) return `${Math.floor(diffDays / 30)}個月前`
  return `${Math.floor(diffDays / 365)}年前`
}
