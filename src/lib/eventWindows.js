import { isClosedEvent } from './eventUtils.js'
import { calendarDaysBetween, getTaipeiClock } from './datetime.js'

function formatIsoDate(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * Parse an event calendar value into a Date anchored at local noon.
 * Date objects pass through (time normalized to local noon; original
 * time is intentionally NOT preserved — this helper is calendar-day only).
 * Strings must match `YYYY-MM-DD` or `YYYY/MM/DD` and represent a real
 * calendar day (Feb 31 / Month 13 rejected via rollover check).
 * @returns {Date | null} — `null` for missing/invalid/calendar-impossible input.
 */
export function parseEventCalendarDate(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    return new Date(value.getFullYear(), value.getMonth(), value.getDate(), 12, 0, 0, 0)
  }

  const raw = String(value || '').trim()
  if (!raw) return null
  const matched = raw.replace(/\//g, '-').match(/(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (!matched) return null

  const year = Number(matched[1])
  const month = Number(matched[2])
  const day = Number(matched[3])
  const date = new Date(year, month - 1, day, 12, 0, 0, 0)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null
  }
  return date
}

/**
 * Format an event calendar value as `YYYY-MM-DD`. Differs from
 * `parseEventCalendarDate` in the empty-state return: returns `''`
 * (empty string) for string-concatenation compatibility. Use truthy
 * checks (`if (date)`) at callsites — `''` and `null` are both falsy.
 * @returns {string} — `''` for missing/invalid input, else `YYYY-MM-DD`.
 */
export function formatEventCalendarDate(value) {
  const date = parseEventCalendarDate(value)
  if (!date) return ''
  return formatIsoDate(date.getFullYear(), date.getMonth() + 1, date.getDate())
}

export function getEventDateValue(event = {}) {
  const candidates = [event?.date, event?.eventDate, event?.trackingStart]
  for (const candidate of candidates) {
    const date = formatEventCalendarDate(candidate)
    if (date) return date
  }
  return null
}

export function getEventDayDistance(value, now = new Date()) {
  // Taipei market-day distance (DST-immune, viewer-independent). The prior local-noon `today` +
  // raw-ms floor drifted a day west of Taipei (same class as eventCountdown — Codex R4). `value` is
  // already a 'YYYY-MM-DD' market string; compare it to the Taipei calendar day of `now`.
  const current = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(current.getTime())) return 14
  const distance = calendarDaysBetween(getTaipeiClock(current).marketDate, value)
  return distance == null ? 14 : distance
}

export function isEventCalendarRecord(event = {}) {
  return event?.recordType !== 'news'
}

export function selectUpcomingEventWindow(events = [], { now = new Date(), maxDays = 3 } = {}) {
  return (Array.isArray(events) ? events : [])
    .filter((event) => isEventCalendarRecord(event) && !isClosedEvent(event))
    .map((event) => ({
      event,
      daysUntil: getEventDayDistance(getEventDateValue(event), now),
    }))
    .filter(({ daysUntil }) => Number.isFinite(daysUntil) && daysUntil >= 0 && daysUntil <= maxDays)
    .sort((left, right) => left.daysUntil - right.daysUntil)
}

/**
 * Group event cards by time window. Upcoming windows come first, nearest date on top. Expired
 * events come last, most recent on top.
 */
export function groupEventCardsByWindow(cards = [], now = new Date()) {
  const groups = [
    { key: 'this-week', label: '本週', items: [] },
    { key: 'next-week', label: '下週', items: [] },
    { key: 'later', label: '兩週後', items: [] },
    { key: 'undated', label: '日期未定', items: [] },
    { key: 'expired', label: '已過期', items: [] },
  ]
  const byDate = (left, right) => getEventDateValue(left).localeCompare(getEventDateValue(right))

  ;(Array.isArray(cards) ? cards : []).forEach((event) => {
    // SWEEP-23 (#38): a dateless event has no resolvable date, so getEventDayDistance falls back to 14
    // and the event was mis-bucketed under '兩週後' (in two weeks) — fabricating a timing that
    // contradicts the '日期未定' contract. Route dateless events to their own bucket BEFORE computing
    // distance, so they are never given a fake two-weeks-out position.
    const dateValue = getEventDateValue(event)
    if (dateValue == null) {
      groups[3].items.push(event)
      return
    }
    const days = getEventDayDistance(dateValue, now)
    if (days < 0) groups[4].items.push(event)
    else if (days <= 6) groups[0].items.push(event)
    else if (days <= 13) groups[1].items.push(event)
    else groups[2].items.push(event)
  })

  for (const index of [0, 1, 2]) groups[index].items.sort(byDate)
  groups[4].items.sort((left, right) => byDate(right, left))

  return groups.filter((group) => group.items.length > 0)
}
