// @ts-check
import { sanitizeHref } from './safeHref.js'

export const MEETING_CHANGE_NOTICE_MAX_TITLE_CHARS = 40

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/
const CANONICAL_TS_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/

/**
 * @typedef {{
 *   newsDate: string,
 *   newsAt: string,
 *   title: string,
 *   link: string,
 * }} MeetingChangeNotice
 */

/**
 * Normalize a raw meeting change notice object into canonical shape, or null if invalid.
 * @param {any} raw
 * @returns {MeetingChangeNotice | null}
 */
export function normalizeMeetingChangeNotice(raw) {
  if (!raw || typeof raw !== 'object') return null
  const title = String(raw.title || '').trim()
  if (!title) return null

  const rawDate = String(raw.newsDate || raw.newsAt || '')
    .trim()
    .replace(/\//g, '-')
  const dateMatch = ISO_DATE_RE.exec(rawDate)
  if (!dateMatch) return null
  const newsDate = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`

  const rawAt = String(raw.newsAt || '').trim()
  const newsAt = CANONICAL_TS_RE.test(rawAt) ? rawAt : `${newsDate} 00:00:00`
  const link = String(raw.link || '').trim()

  return { newsDate, newsAt, title, link }
}

/**
 * Collapse whitespace and truncate a headline at `maxChars` Unicode code points with `…`.
 * @param {unknown} title
 * @param {number} [maxChars]
 * @returns {string}
 */
export function truncateMeetingChangeTitle(
  title,
  maxChars = MEETING_CHANGE_NOTICE_MAX_TITLE_CHARS
) {
  const cleaned = String(title || '')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(cleaned)
  if (chars.length <= maxChars) return cleaned
  return `${chars.slice(0, maxChars).join('')}…`
}

/**
 * Format a meeting change notice into shared display parts for Events cards and market notes.
 * @param {any} notice
 * @returns {{ prefix: string, titleText: string, suffix: string, text: string, href: string } | null}
 */
export function formatMeetingChangeNoticeParts(notice) {
  const normalized = normalizeMeetingChangeNotice(notice)
  if (!normalized) return null
  const month = Number.parseInt(normalized.newsDate.slice(5, 7), 10)
  const day = Number.parseInt(normalized.newsDate.slice(8, 10), 10)
  if (!Number.isFinite(month) || !Number.isFinite(day)) return null
  const prefix = `${month}/${day} 有新聞提到這場可能改期或取消：「`
  const titleText = truncateMeetingChangeTitle(
    normalized.title,
    MEETING_CHANGE_NOTICE_MAX_TITLE_CHARS
  )
  const suffix = '」'
  const text = `${prefix}${titleText}${suffix}`
  const href = sanitizeHref(normalized.link)
  return { prefix, titleText, suffix, text, href }
}

/**
 * Format a meeting change notice as a single plain-text sentence shared across surfaces.
 * @param {any} notice
 * @returns {string}
 */
export function formatMeetingChangeNotice(notice) {
  return formatMeetingChangeNoticeParts(notice)?.text || ''
}

/**
 * Pick the newer of two meeting change notices by `newsDate`, breaking same-day ties by `newsAt`.
 * On an exact tie, prefers `nextNotice`.
 * @param {any} prevNotice
 * @param {any} nextNotice
 * @returns {MeetingChangeNotice | null}
 */
export function pickNewerMeetingChangeNotice(prevNotice, nextNotice) {
  const prev = normalizeMeetingChangeNotice(prevNotice)
  const next = normalizeMeetingChangeNotice(nextNotice)
  if (!prev) return next
  if (!next) return prev
  if (next.newsDate !== prev.newsDate) return next.newsDate > prev.newsDate ? next : prev
  if (next.newsAt !== prev.newsAt) return next.newsAt > prev.newsAt ? next : prev
  return next
}
