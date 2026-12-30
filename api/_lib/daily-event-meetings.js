// @ts-check
/**
 * Pure event-sourced helpers for storing FinMind-news meeting mentions and
 * deterministically projecting conference, annual shareholder meeting, and
 * extraordinary shareholder meeting lists from the unordered set of mentions.
 *
 * Contract (Fix Round 7):
 * - Dates NEVER change, delete, or invalidate because of reschedule/cancel words.
 * - A change-word mention (`action: 'notice'`) attaches ONLY as a reminder on
 *   matching unheld meetings of the same `(code, kind)` (latest wins).
 * - Dateless notices with no matching unheld meeting produce nothing.
 * - Subsequent normal headlines never remove an attached reminder.
 */

import { APP_LABELS } from '../../src/lib/appMessages.js'
import {
  isAnnualShareholderText,
  isDerivedMeetingEvent,
  isExtraordinaryShareholderText,
} from '../../src/lib/eventSemanticKey.js'
import { OFFICIAL_SECURITY_NAMES } from '../../src/lib/securityNames.js'

export const MEETING_BACKFILL_DAYS = 14
export const MEETING_LOOKAHEAD_DAYS = 180
export const MEETING_RETENTION_PAST_DAYS = 30
/**
 * Schema/parser version persisted alongside `meetingMentions` in the daily snapshot.
 * Only `collectDailyMeetingEvents` checks this version so read paths (events page,
 * morning note) keep serving existing meetings between deploy and the next cron run.
 * On mismatch, collection keeps pre-window and failed-day mentions intact and only
 * replaces `(code, newsDate)` mentions for dates that actually succeed.
 */
export const MEETING_PARSER_VERSION = 2

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/
const CANONICAL_TS_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
const LOCAL_TS_RE = /^(\d{4})[-/](\d{2})[-/](\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/
const STOCK_CODE_RE = /\d{4,6}[A-Z]?L?/i
const TAIPEI_OFFSET_MS = 8 * 3600000

/**
 * @typedef {'conference' | 'shareholder' | 'shareholder-extraordinary'} MeetingKind
 * @typedef {{
 *   code: string,
 *   kind: MeetingKind,
 *   action?: 'notice',
 *   meetingDate: string,
 *   newsAt: string,
 *   title: string,
 *   detail?: string,
 *   link: string,
 *   souvenir?: string,
 * }} MeetingMention
 */

/**
 * Fast ASCII string comparator (much faster than localeCompare for large sorts).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Parse a YYYY-MM-DD prefix into UTC midnight milliseconds, or null.
 * @param {unknown} value
 * @returns {number | null}
 */
function toUtcMidnightMs(value) {
  const match = String(value || '')
    .trim()
    .replace(/\//g, '-')
    .match(ISO_DATE_RE)
  if (!match) return null
  const year = Number.parseInt(match[1], 10)
  const month = Number.parseInt(match[2], 10)
  const day = Number.parseInt(match[3], 10)
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null
  const ms = Date.UTC(year, month - 1, day)
  const check = new Date(ms)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  return ms
}

/**
 * Format a YYYY-MM-DD key from UTC midnight milliseconds.
 * @param {number} ms
 * @returns {string}
 */
function formatUtcDateKey(ms) {
  const d = new Date(ms)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate()
  ).padStart(2, '0')}`
}

/**
 * Normalize a date-like string to YYYY-MM-DD, or ''.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeMeetingDateKey(value) {
  if (typeof value === 'string' && value.length >= 10 && value[4] === '-' && value[7] === '-') {
    const prefix = value.slice(0, 10)
    if (toUtcMidnightMs(prefix) != null) return prefix
  }
  const ms = toUtcMidnightMs(value)
  return ms == null ? '' : formatUtcDateKey(ms)
}

/**
 * Normalize a FinMind news timestamp into canonical Taipei `'YYYY-MM-DD HH:mm:ss'`, or ''.
 * Timezone-bearing ISO strings (`Z`, `+HH:mm`, `-HH:mm`) are converted to Asia/Taipei (+08:00).
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeNewsTimestamp(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return ''
    if (CANONICAL_TS_RE.test(trimmed)) return trimmed
    const localMatch = LOCAL_TS_RE.exec(trimmed)
    if (localMatch) {
      const dateKey = normalizeMeetingDateKey(`${localMatch[1]}-${localMatch[2]}-${localMatch[3]}`)
      if (!dateKey) return ''
      const hh = localMatch[4] || '00'
      const mm = localMatch[5] || '00'
      const ss = localMatch[6] || '00'
      return `${dateKey} ${hh}:${mm}:${ss}`
    }
    const parsedMs = Date.parse(trimmed)
    if (Number.isFinite(parsedMs)) {
      const taipeiIso = new Date(parsedMs + TAIPEI_OFFSET_MS).toISOString()
      return `${taipeiIso.slice(0, 10)} ${taipeiIso.slice(11, 19)}`
    }
    return ''
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    const taipeiIso = new Date(value.getTime() + TAIPEI_OFFSET_MS).toISOString()
    return `${taipeiIso.slice(0, 10)} ${taipeiIso.slice(11, 19)}`
  }
  return ''
}

/**
 * Pure date-only shift in calendar days.
 * @param {unknown} dateKey
 * @param {number} deltaDays
 * @returns {string}
 */
export function shiftDateKey(dateKey, deltaDays) {
  const ms = toUtcMidnightMs(dateKey)
  if (ms == null || !Number.isFinite(deltaDays)) return ''
  return formatUtcDateKey(ms + Math.trunc(deltaDays) * 86400000)
}

/**
 * Signed integer calendar days from `fromDateKey` to `toDateKey`.
 * @param {unknown} fromDateKey
 * @param {unknown} toDateKey
 * @returns {number | null}
 */
export function diffCalendarDays(fromDateKey, toDateKey) {
  const fromMs = toUtcMidnightMs(fromDateKey)
  const toMs = toUtcMidnightMs(toDateKey)
  if (fromMs == null || toMs == null) return null
  return Math.round((toMs - fromMs) / 86400000)
}

/**
 * Return chronological YYYY-MM-DD keys ending at `todayKey` (inclusive).
 * @param {unknown} todayKey
 * @param {number} [days]
 * @returns {string[]}
 */
export function buildBackfillDateKeys(todayKey, days = MEETING_BACKFILL_DAYS) {
  const anchor = normalizeMeetingDateKey(todayKey)
  const count = Math.max(0, Math.trunc(days))
  if (!anchor || count === 0) return []
  /** @type {string[]} */
  const keys = []
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    keys.push(shiftDateKey(anchor, -offset))
  }
  return keys
}

/**
 * Return the inclusive date range to query for one stock based on its last
 * successful query date (`lastSuccessDate`). Re-queries `lastSuccessDate`
 * itself so news published after 16:10 (and across weekends/holidays) is
 * never skipped, capped at `maxDays` calendar days back including `todayKey`.
 * @param {unknown} lastSuccessDate
 * @param {unknown} todayKey
 * @param {number} [maxDays]
 * @returns {string[]}
 */
export function buildDatesToQueryForCode(
  lastSuccessDate,
  todayKey,
  maxDays = MEETING_BACKFILL_DAYS
) {
  const anchor = normalizeMeetingDateKey(todayKey)
  const cap = Math.max(1, Math.trunc(maxDays))
  if (!anchor) return []
  const earliest = shiftDateKey(anchor, -(cap - 1))
  const last = normalizeMeetingDateKey(lastSuccessDate)
  if (!last) return buildBackfillDateKeys(anchor, cap)
  if (last > anchor) return [anchor]
  const start = last < earliest ? earliest : last
  /** @type {string[]} */
  const keys = []
  for (let offset = 0; offset < cap; offset += 1) {
    const key = shiftDateKey(start, offset)
    if (!key || key > anchor) break
    keys.push(key)
  }
  return keys
}

/**
 * Read a sanitized per-stock last-successful-query cursor map from a snapshot.
 * @param {any} snapshot
 * @returns {Record<string, string>}
 */
export function readMeetingNewsCursorByCode(snapshot) {
  /** @type {Record<string, string>} */
  const result = {}
  const raw = snapshot?.meetingNewsCursorByCode
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result
  for (const [rawCode, rawDate] of Object.entries(raw)) {
    const code = String(rawCode || '').trim()
    const dateKey = normalizeMeetingDateKey(rawDate)
    if (code && dateKey) result[code] = dateKey
  }
  return result
}

/**
 * Whether a snapshot already uses the event-sourced `meetingMentions` model.
 * Intentionally ignores `meetingParserVersion` so read paths (events page, morning note)
 * keep serving existing meetings between deploy and the next cron backfill.
 * @param {any} snapshot
 * @returns {boolean}
 */
export function hasPersistedMeetingMentions(snapshot) {
  return Array.isArray(snapshot?.meetingMentions)
}

/**
 * Whether a snapshot's `meetingMentions` were produced by the current parser version.
 * Used only by daily collection to trigger a non-destructive 14-day backfill on upgrade.
 * @param {any} snapshot
 * @returns {boolean}
 */
export function hasCurrentMeetingParserVersion(snapshot) {
  return (
    hasPersistedMeetingMentions(snapshot) &&
    snapshot?.meetingParserVersion === MEETING_PARSER_VERSION
  )
}

/**
 * Normalize and bound pending backfill dates (oldest..today, unique, valid YYYY-MM-DD).
 * @param {Iterable<unknown>} dates
 * @param {unknown} todayKey
 * @param {number} [maxAgeDays]
 * @returns {string[]}
 */
export function prunePendingBackfillDates(dates, todayKey, maxAgeDays = MEETING_LOOKAHEAD_DAYS) {
  const anchor = normalizeMeetingDateKey(todayKey)
  const earliest = anchor ? shiftDateKey(anchor, -Math.max(0, Math.trunc(maxAgeDays))) : ''
  /** @type {Set<string>} */
  const kept = new Set()
  for (const raw of dates || []) {
    const key = normalizeMeetingDateKey(raw)
    if (!key) continue
    if (anchor && (key > anchor || (earliest && key < earliest))) continue
    kept.add(key)
  }
  return [...kept].sort(cmpStr)
}

/**
 * Read a sanitized map of pending backfill dates per uppercased stock code.
 * @param {any} snapshot
 * @returns {Record<string, string[]>}
 */
export function readMeetingBackfillPendingDatesByCode(snapshot) {
  /** @type {Record<string, string[]>} */
  const result = {}
  const raw = snapshot?.meetingBackfillPendingDatesByCode
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result
  for (const [rawCode, rawDates] of Object.entries(raw)) {
    const code = String(rawCode || '')
      .trim()
      .toUpperCase()
    if (!code || !Array.isArray(rawDates)) continue
    /** @type {Set<string>} */
    const uniqueDates = new Set()
    for (const rawDate of rawDates) {
      const dateKey = normalizeMeetingDateKey(rawDate)
      if (dateKey) uniqueDates.add(dateKey)
    }
    if (uniqueDates.size > 0) {
      result[code] = [...uniqueDates].sort(cmpStr)
    }
  }
  return result
}

/**
 * Remove mentions whose `(code, newsDate)` belongs to a successfully replaced backfill day.
 * Mentions outside the replaced set (pre-window records, failed days, non-backfilled stocks)
 * are preserved verbatim.
 * @param {any[]} [mentions]
 * @param {Map<string, Set<string>>} [replacedDatesByCode]
 * @returns {any[]}
 */
export function filterOutReplacedMeetingMentions(mentions = [], replacedDatesByCode = new Map()) {
  if (!Array.isArray(mentions) || mentions.length === 0) return []
  if (!replacedDatesByCode || replacedDatesByCode.size === 0) return mentions
  return mentions.filter((mention) => {
    const code = String(mention?.code || '')
      .trim()
      .toUpperCase()
    const dateSet = replacedDatesByCode.get(code)
    if (!dateSet || dateSet.size === 0) return true
    const newsDate = normalizeNewsTimestamp(mention?.newsAt).slice(0, 10)
    return !dateSet.has(newsDate)
  })
}

/**
 * @param {unknown} raw
 * @returns {MeetingKind | null}
 */
function normalizeMeetingKind(raw) {
  if (raw === 'conference' || raw === 'shareholder' || raw === 'shareholder-extraordinary') {
    return raw
  }
  return null
}

/**
 * Sanitize one raw mention record, returning null if required fields are missing/invalid.
 * Stored `meetingDate` values are preserved verbatim without readback recomputation.
 * @param {any} raw
 * @returns {MeetingMention | null}
 */
export function normalizeMeetingMention(raw) {
  if (!raw || typeof raw !== 'object') return null
  const code = String(raw.code || '')
    .trim()
    .toUpperCase()
  const kind = normalizeMeetingKind(raw.kind)
  const isNotice = raw.action === 'notice'
  const meetingDate = isNotice ? '' : normalizeMeetingDateKey(raw.meetingDate)
  const newsAt = normalizeNewsTimestamp(raw.newsAt)
  const title = String(raw.title || '').trim()
  if (!code || !kind || !newsAt || !title) return null
  if (!isNotice && !meetingDate) return null

  const detail = String(raw.detail || '').trim()
  const link = String(raw.link || '').trim()
  const souvenir = String(raw.souvenir || '').trim()

  /** @type {MeetingMention} */
  const mention = {
    code,
    kind,
    ...(isNotice ? { action: 'notice' } : {}),
    meetingDate,
    newsAt,
    title,
    link,
  }
  if (detail && detail !== title) mention.detail = detail
  if (souvenir) mention.souvenir = souvenir
  return mention
}

/**
 * Read sanitized `meetingMentions` from a snapshot (empty array when absent).
 * @param {any} snapshot
 * @returns {MeetingMention[]}
 */
export function readMeetingMentions(snapshot) {
  if (!Array.isArray(snapshot?.meetingMentions)) return []
  /** @type {MeetingMention[]} */
  const list = []
  for (const raw of snapshot.meetingMentions) {
    const normalized = normalizeMeetingMention(raw)
    if (normalized) list.push(normalized)
  }
  return list
}

/**
 * Canonical deterministic comparator for meeting mentions.
 * @param {MeetingMention} a
 * @param {MeetingMention} b
 * @returns {number}
 */
function compareMentions(a, b) {
  const aRank = a.action === 'notice' ? 1 : 0
  const bRank = b.action === 'notice' ? 1 : 0
  return (
    cmpStr(a.code, b.code) ||
    cmpStr(a.kind, b.kind) ||
    cmpStr(a.newsAt, b.newsAt) ||
    aRank - bRank ||
    cmpStr(a.meetingDate, b.meetingDate) ||
    cmpStr(a.title, b.title) ||
    cmpStr(a.link, b.link)
  )
}

/**
 * Combine two duplicate mentions sharing the same `(code, kind, action, meetingDate, newsAt, title)`
 * commutatively and deterministically.
 * @param {MeetingMention} a
 * @param {MeetingMention} b
 * @returns {MeetingMention}
 */
function combineDuplicateMentions(a, b) {
  const aDetail = a.detail || ''
  const bDetail = b.detail || ''
  const detail =
    bDetail.length > aDetail.length
      ? bDetail
      : aDetail.length > bDetail.length
        ? aDetail
        : cmpStr(aDetail, bDetail) <= 0
          ? aDetail
          : bDetail
  const link = a.link && b.link ? (cmpStr(a.link, b.link) <= 0 ? a.link : b.link) : a.link || b.link
  const souvenir =
    a.souvenir && b.souvenir
      ? cmpStr(a.souvenir, b.souvenir) <= 0
        ? a.souvenir
        : b.souvenir
      : a.souvenir || b.souvenir || ''
  const meetingDate = cmpStr(a.meetingDate, b.meetingDate) >= 0 ? a.meetingDate : b.meetingDate

  /** @type {MeetingMention} */
  const merged = {
    code: a.code,
    kind: a.kind,
    ...(a.action === 'notice' ? { action: 'notice' } : {}),
    meetingDate,
    newsAt: a.newsAt,
    title: a.title,
    link,
  }
  if (detail && detail !== a.title) merged.detail = detail
  if (souvenir) merged.souvenir = souvenir
  return merged
}

/**
 * Pure commutative, associative, idempotent set union of meeting mentions.
 * Keyed by `(code, kind, action, meetingDate, newsAt, title)` and returned in canonical sorted order.
 * @param {any[]} [previousMentions]
 * @param {any[]} [incomingMentions]
 * @returns {MeetingMention[]}
 */
export function mergeMeetingMentions(previousMentions = [], incomingMentions = []) {
  /** @type {Map<string, MeetingMention>} */
  const byKey = new Map()
  const addList = (/** @type {any[]} */ items) => {
    if (!Array.isArray(items)) return
    for (const raw of items) {
      const normalized = normalizeMeetingMention(raw)
      if (!normalized) continue
      const actionKey = normalized.action === 'notice' ? 'notice' : 'schedule'
      const key = `${normalized.code}|${normalized.kind}|${actionKey}|${normalized.meetingDate}|${normalized.newsAt}|${normalized.title}`
      const existing = byKey.get(key)
      byKey.set(key, existing ? combineDuplicateMentions(existing, normalized) : normalized)
    }
  }
  addList(previousMentions)
  addList(incomingMentions)
  return [...byKey.values()].sort(compareMentions)
}

/**
 * Identify whether an event is a derived conference, annual shareholder meeting,
 * or extraordinary shareholder meeting.
 * @param {any} event
 * @returns {MeetingKind | null}
 */
export function getMeetingKind(event) {
  if (!isDerivedMeetingEvent(event)) return null
  const id = String(event?.id || '').toLowerCase()
  const eventType = String(event?.eventType || event?.type || '').toLowerCase()
  const eventSubType = String(event?.eventSubType || '').toLowerCase()
  const title = String(event?.title || '')
  if (
    eventSubType === 'extraordinary' ||
    id.includes('-shareholding-meeting-extraordinary-') ||
    isExtraordinaryShareholderText(title)
  ) {
    return 'shareholder-extraordinary'
  }
  if (
    eventType === 'shareholding-meeting' ||
    id.includes('-shareholding-meeting-') ||
    isAnnualShareholderText(title)
  ) {
    return 'shareholder'
  }
  if (
    eventType === 'earnings' ||
    event?.catalystType === 'conference' ||
    id.includes('-earnings-') ||
    /法說會|法人說明會/.test(title)
  ) {
    return 'conference'
  }
  return null
}

/**
 * Extract the uppercased primary stock code from a meeting event.
 * @param {any} event
 * @returns {string}
 */
export function getMeetingStockCode(event) {
  const candidates = [
    ...(Array.isArray(event?.stocks) ? event.stocks : []),
    event?.code,
    event?.stockCode,
  ]
  for (const item of candidates) {
    const raw =
      item && typeof item === 'object' ? item.code || item.stockCode || item.ticker || '' : item
    const match = String(raw || '')
      .trim()
      .toUpperCase()
      .match(STOCK_CODE_RE)
    if (match?.[0]) return match[0]
  }
  return ''
}

/**
 * Close a meeting event whose scheduled date has already passed.
 * @param {any} event
 * @param {unknown} todayKey
 * @returns {any}
 */
export function closePastMeetingEvent(event, todayKey) {
  const normalizedToday = normalizeMeetingDateKey(todayKey)
  const eventDate = normalizeMeetingDateKey(event?.eventDate || event?.date)
  if (!normalizedToday || !eventDate || eventDate >= normalizedToday) return event
  return {
    ...event,
    status: 'closed',
    exitDate: event?.exitDate || eventDate,
    correct: null,
    autoClosed: true,
    autoClosedReason: APP_LABELS.eventClosedWithoutPrediction,
    verificationStatus: 'not-applicable',
  }
}

/**
 * @param {string} code
 * @returns {string}
 */
function resolveCompanyLabel(code) {
  const normalizedCode = String(code || '')
    .trim()
    .toUpperCase()
  if (!normalizedCode) return ''
  const name = OFFICIAL_SECURITY_NAMES.get(normalizedCode) || ''
  return name && name !== normalizedCode ? `${name}(${normalizedCode})` : normalizedCode
}

/**
 * Build a calendar event from a projected meeting slot.
 * @param {{ date: string, earliestNewsDate: string, latestMention: MeetingMention, notice: { newsDate: string, newsAt: string, title: string, link: string } | null }} slot
 * @param {string} normalizedToday
 */
function buildProjectedMeetingEvent(slot, normalizedToday) {
  const m = slot.latestMention
  const companyLabel = resolveCompanyLabel(m.code)
  const isExtraordinary = m.kind === 'shareholder-extraordinary'
  const isAnnual = m.kind === 'shareholder'
  const isShareholder = isAnnual || isExtraordinary
  const eventType = isShareholder ? 'shareholding-meeting' : 'earnings'
  const eventSubType = isExtraordinary ? 'extraordinary' : isAnnual ? 'annual' : null
  const title = isExtraordinary
    ? `${companyLabel} 股東臨時會`
    : isAnnual
      ? `${companyLabel} 股東常會`
      : `${companyLabel} 法說會`
  const idType = isExtraordinary ? 'shareholding-meeting-extraordinary' : eventType
  const idTitle = `${m.code} ${m.title}`.trim()
  const souvenir = m.souvenir || ''
  const detail = m.detail || m.title
  const newsDate = m.newsAt.slice(0, 10)

  const event = {
    id: `finmind-news-${m.code}-${idType}-${slot.date}-${idTitle.slice(0, 24)}`,
    date: slot.date,
    eventDate: slot.date,
    type: eventType,
    eventType,
    eventSubType,
    recordType: 'event',
    source: 'finmind-news',
    canonicalSource: 'TaiwanStockNews',
    title,
    detail,
    stocks: [m.code],
    status: 'pending',
    pred: 'neutral',
    predReason: 'FinMind TaiwanStockNews 衍生事件',
    catalystType: isShareholder ? 'corporate' : 'conference',
    impact: isShareholder && souvenir ? 'medium' : 'high',
    link: m.link || '',
    time: '',
    marketSegment: 'calendar',
    needsThesisReview: true,
    sourceUpdatedAt: null,
    marketContext: false,
    souvenir,
    newsDate,
    ...(slot.notice ? { meetingChangeNotice: slot.notice } : {}),
  }

  return normalizedToday ? closePastMeetingEvent(event, normalizedToday) : event
}

/**
 * Pure two-pass event-sourced projection from `meetingMentions`:
 * - Pass 1: build immutable meeting slots keyed by `(code, kind, meetingDate)`.
 * - Pass 2: attach change-word notices (`action: 'notice'`) onto every unheld slot
 *   whose `earliestNewsDate <= noticeDate <= slot.date` (latest notice wins).
 *   Dateless notices with no matching slot produce nothing.
 *
 * @param {any[]} [mentions]
 * @param {{ todayKey?: string, retainPastDays?: number, lookaheadDays?: number }} [options]
 * @returns {{ events: any[], retainedMentions: MeetingMention[] }}
 */
export function evaluateMeetingMentions(
  mentions = [],
  {
    todayKey = '',
    retainPastDays = MEETING_RETENTION_PAST_DAYS,
    lookaheadDays = MEETING_LOOKAHEAD_DAYS,
  } = {}
) {
  const normalizedToday = normalizeMeetingDateKey(todayKey)
  const minDate = normalizedToday ? shiftDateKey(normalizedToday, -retainPastDays) : ''
  const maxDate = normalizedToday ? shiftDateKey(normalizedToday, lookaheadDays) : ''

  const canonicalMentions = mergeMeetingMentions([], mentions)
  if (canonicalMentions.length === 0) {
    return { events: [], retainedMentions: [] }
  }

  /** @type {Map<string, MeetingMention[]>} */
  const groups = new Map()
  for (const mention of canonicalMentions) {
    const groupKey = `${mention.code}|${mention.kind}`
    let list = groups.get(groupKey)
    if (!list) {
      list = []
      groups.set(groupKey, list)
    }
    list.push(mention)
  }

  /** @type {any[]} */
  const events = []
  /** @type {MeetingMention[]} */
  const retainedMentions = []

  for (const groupMentions of groups.values()) {
    /** @type {Map<string, { date: string, earliestNewsDate: string, latestMention: MeetingMention, notice: { newsDate: string, newsAt: string, title: string, link: string } | null }>} */
    const slots = new Map()
    /** @type {MeetingMention[]} */
    const noticeMentions = []

    // Pass 1: schedule mentions only — dates are immutable.
    for (const m of groupMentions) {
      if (m.action === 'notice') {
        noticeMentions.push(m)
        continue
      }
      const newsDate = m.newsAt.slice(0, 10)
      const existing = slots.get(m.meetingDate)
      if (existing) {
        if (newsDate && (!existing.earliestNewsDate || newsDate < existing.earliestNewsDate)) {
          existing.earliestNewsDate = newsDate
        }
        existing.latestMention = m
      } else {
        slots.set(m.meetingDate, {
          date: m.meetingDate,
          earliestNewsDate: newsDate,
          latestMention: m,
          notice: null,
        })
      }
    }

    // Pass 2: attach change notices (sorted oldest->newest so the latest wins).
    /** @type {Set<MeetingMention>} */
    const attachedToKeptSlot = new Set()
    for (const m of noticeMentions) {
      const noticeDate = m.newsAt.slice(0, 10)
      for (const slot of slots.values()) {
        if (slot.earliestNewsDate && noticeDate < slot.earliestNewsDate) continue
        if (noticeDate > slot.date) continue
        slot.notice = {
          newsDate: noticeDate,
          newsAt: m.newsAt,
          title: m.title,
          link: m.link,
        }
        if (!minDate || slot.date >= minDate) {
          attachedToKeptSlot.add(m)
        }
      }
    }

    // Retention pruning.
    for (const m of groupMentions) {
      if (!minDate) {
        retainedMentions.push(m)
        continue
      }
      if (m.action === 'notice') {
        if (m.newsAt.slice(0, 10) >= minDate || attachedToKeptSlot.has(m)) {
          retainedMentions.push(m)
        }
        continue
      }
      if (m.meetingDate >= minDate) {
        retainedMentions.push(m)
      }
    }

    for (const slot of slots.values()) {
      if (minDate && slot.date < minDate) continue
      if (maxDate && slot.date > maxDate) continue
      events.push(buildProjectedMeetingEvent(slot, normalizedToday))
    }
  }

  events.sort(
    (a, b) =>
      cmpStr(String(a.date || ''), String(b.date || '')) ||
      cmpStr(String(a.stocks?.[0] || ''), String(b.stocks?.[0] || '')) ||
      cmpStr(String(a.eventType || ''), String(b.eventType || '')) ||
      cmpStr(String(a.eventSubType || ''), String(b.eventSubType || '')) ||
      cmpStr(String(a.id || ''), String(b.id || ''))
  )
  retainedMentions.sort(compareMentions)

  return { events, retainedMentions }
}

/**
 * Project calendar meeting events purely from `meetingMentions`.
 * @param {any[]} [mentions]
 * @param {{ todayKey?: string, retainPastDays?: number, lookaheadDays?: number }} [options]
 * @returns {any[]}
 */
export function projectMeetingsFromMentions(mentions = [], options = {}) {
  return evaluateMeetingMentions(mentions, options).events
}

/**
 * Return retained `meetingMentions` after retention pruning.
 * @param {any[]} [mentions]
 * @param {{ todayKey?: string, retainPastDays?: number, lookaheadDays?: number }} [options]
 * @returns {MeetingMention[]}
 */
export function pruneMeetingMentions(mentions = [], options = {}) {
  return evaluateMeetingMentions(mentions, options).retainedMentions
}
