// @ts-check
import { isNewsLikeEvent } from './calendarEventMerge.js'
import { collectReportedNewsKeys, getDailyPromptNewsKey } from './dailyPromptEventSelector.js'
import { formatTaipeiDate, normalizeTradingDayKey, parseFlexibleDate } from './datetime.js'

export const NEWS_EVENT_RETENTION_DAYS = 30

const MS_PER_DAY = 86_400_000
const REPORT_EVENT_ARRAY_FIELDS = [
  'eventAssessments',
  'eventCorrelations',
  'previewEvents',
  'waitingTeasers',
  'anomalies',
  'needsReview',
]

/**
 * Collect every news key and explicit event/news id referenced by saved reports.
 * Only reports that explicitly record a key or id protect an item from pruning.
 *
 * @param {any[] | null | undefined} reports
 * @returns {{ keys: Set<string>, ids: Set<string> }}
 */
export function collectProtectedNewsRefs(reports) {
  const list = Array.isArray(reports) ? reports : []
  const keys = collectReportedNewsKeys(list)
  /** @type {Set<string>} */
  const ids = new Set()

  for (const report of list) {
    if (!report || typeof report !== 'object') continue
    for (const field of REPORT_EVENT_ARRAY_FIELDS) {
      const items = report[field]
      if (!Array.isArray(items)) continue
      for (const item of items) {
        if (!item || typeof item !== 'object') continue
        for (const idField of ['id', 'eventId', 'newsId']) {
          const raw = item[idField]
          if (typeof raw === 'string' && raw.trim()) {
            ids.add(raw.trim())
          }
        }
      }
    }
  }

  return { keys, ids }
}

/**
 * True when an event carries user predictions, tracking progress, or post-event review notes.
 * Items with user state are never auto-pruned.
 *
 * @param {any} event
 * @returns {boolean}
 */
export function hasUserEventState(event) {
  if (!event || typeof event !== 'object') return true
  const status = String(event.status || '')
    .trim()
    .toLowerCase()
  if (status === 'tracking' || status === 'closed') return true
  const pred = String(event.pred || '')
    .trim()
    .toLowerCase()
  if (pred && pred !== 'neutral') return true
  if (typeof event.correct === 'boolean') return true
  for (const field of [
    'predReason',
    'actual',
    'actualNote',
    'lessons',
    'reviewDate',
    'exitDate',
    'priceAtEvent',
    'priceAtExit',
  ]) {
    const val = event[field]
    if (val != null && String(val).trim() !== '') return true
  }
  return false
}

/**
 * @param {any} event
 * @returns {string | null}
 */
function resolveEventDateKey(event) {
  if (!event || typeof event !== 'object') return null
  for (const raw of [event.eventDate, event.date, event.pubDate, event.publishedAt]) {
    if (!raw) continue
    const direct = normalizeTradingDayKey(raw)
    if (direct) return direct
    const parsed = parseFlexibleDate(raw)
    if (parsed) return formatTaipeiDate(parsed)
  }
  return null
}

/**
 * @param {string} dateKey
 * @returns {number | null}
 */
function dateKeyToUtcMs(dateKey) {
  const normalized = normalizeTradingDayKey(dateKey)
  if (!normalized) return null
  const [year, month, day] = normalized.split('-').map((part) => parseInt(part, 10))
  return Date.UTC(year, month - 1, day)
}

/**
 * @param {string} olderKey
 * @param {string} newerKey
 * @returns {number | null}
 */
function calendarDaysBetweenKeys(olderKey, newerKey) {
  const olderMs = dateKeyToUtcMs(olderKey)
  const newerMs = dateKeyToUtcMs(newerKey)
  if (olderMs == null || newerMs == null) return null
  return Math.floor((newerMs - olderMs) / MS_PER_DAY)
}

/**
 * Strict pruning predicate. ALL conditions must hold before an item may be deleted:
 *   1. It is a news-like item (per shared `isNewsLikeEvent`) and not manual/user-created.
 *   2. It carries no user prediction, tracking state, or review notes.
 *   3. It has a parseable Taipei date key strictly older than `retentionDays`.
 *   4. Neither its `getDailyPromptNewsKey` hash nor its `id` is referenced by saved reports.
 *
 * @param {any} event
 * @param {{
 *   todayKey: string,
 *   retentionDays?: number,
 *   protectedKeys?: Set<string>,
 *   protectedIds?: Set<string>,
 * }} options
 * @returns {boolean}
 */
export function isPrunableExpiredNewsEvent(
  event,
  { todayKey, retentionDays = NEWS_EVENT_RETENTION_DAYS, protectedKeys, protectedIds }
) {
  if (!event || typeof event !== 'object') return false
  const source = String(event.source || '')
    .trim()
    .toLowerCase()
  if (source === 'manual' || source === 'user') return false
  if (!isNewsLikeEvent(event)) return false
  if (hasUserEventState(event)) return false

  const eventDateKey = resolveEventDateKey(event)
  if (!eventDateKey) return false
  const ageDays = calendarDaysBetweenKeys(eventDateKey, todayKey)
  if (ageDays == null || ageDays <= retentionDays) return false

  if (protectedKeys?.has(getDailyPromptNewsKey(event))) return false
  if (event.id != null && String(event.id).trim() && protectedIds?.has(String(event.id).trim())) {
    return false
  }
  return true
}

/**
 * Filter out only expired, unreferenced, non-user news events.
 * Returns the original array reference when nothing is pruned.
 *
 * @param {any[]} events
 * @param {{
 *   todayKey: string,
 *   retentionDays?: number,
 *   protectedKeys?: Set<string>,
 *   protectedIds?: Set<string>,
 * }} options
 * @returns {{ events: any[], prunedCount: number }}
 */
export function pruneExpiredNewsEvents(events, options) {
  if (!Array.isArray(events) || events.length === 0) {
    return { events: Array.isArray(events) ? events : [], prunedCount: 0 }
  }
  const kept = events.filter((event) => !isPrunableExpiredNewsEvent(event, options))
  const prunedCount = events.length - kept.length
  return prunedCount === 0 ? { events, prunedCount: 0 } : { events: kept, prunedCount }
}

/**
 * Read saved daily reports for a portfolio from localStorage so pruning never drops
 * news referenced by closing analyses. Fails closed (`ok: false`) if stored JSON is
 * unreadable or corrupt so pruning is skipped rather than guessing.
 *
 * @param {string} pid
 * @param {{ getItem: (key: string) => string | null } | null | undefined} storage
 * @returns {{ ok: boolean, keys: Set<string>, ids: Set<string> }}
 */
export function readProtectedNewsRefsFromStorage(pid, storage) {
  if (!pid || !storage || typeof storage.getItem !== 'function') {
    return { ok: false, keys: new Set(), ids: new Set() }
  }
  const reports = []
  for (const suffix of ['daily-report-v1', 'analysis-history-v1']) {
    const key = `pf-${pid}-${suffix}`
    let raw = null
    try {
      raw = storage.getItem(key)
    } catch {
      return { ok: false, keys: new Set(), ids: new Set() }
    }
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        reports.push(...parsed)
      } else if (parsed && typeof parsed === 'object') {
        reports.push(parsed)
      }
    } catch {
      return { ok: false, keys: new Set(), ids: new Set() }
    }
  }
  const { keys, ids } = collectProtectedNewsRefs(reports)
  return { ok: true, keys, ids }
}
