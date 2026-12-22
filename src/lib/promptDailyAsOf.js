// @ts-check
import { POST_CLOSE_SYNC_MINUTES } from '../constants.js'
import { formatAsOfMonthDay } from './asOfPresentation.js'
import { getTaipeiClock, normalizeTradingDayKey, storageDateDaysAgo } from './datetime.js'
import { isTradingDay, resolveLastTradingDayKey } from './market.js'

/**
 * Daily-trading FinMind datasets rendered in AI prompts.
 * Guarded against `FINMIND_DATASET_REGISTRY` in `tests/lib/promptDailyAsOf.guard.test.js`
 * so adding a new daily-trading dossier dataset forces adding date/staleness coverage.
 */
export const DAILY_TIME_SERIES_PROMPT_DATASETS = Object.freeze([
  'institutional',
  'valuation',
  'margin',
  'shareholding',
])

/**
 * Strictly normalize a daily date string (`YYYY-MM-DD`, `YYYY/MM/DD`, `YYYYMMDD`).
 * Rejects non-strings (arrays, booleans, numbers, Date objects), invalid calendar dates,
 * and month-only strings so callers never guess a date from malformed inputs.
 *
 * @param {unknown} value
 * @returns {string | null} ISO YYYY-MM-DD or null
 */
export function normalizeStrictDailyDateKey(value) {
  if (typeof value !== 'string') return null
  return normalizeTradingDayKey(value) || null
}

/**
 * Filter a time-series array to plain object rows carrying a valid daily date string.
 * Preserves the original array order (callers rely on index 0 being the caller's latest row).
 *
 * @template T
 * @param {T[] | null | undefined} rows
 * @returns {T[]}
 */
export function filterDatedDailyRows(rows) {
  if (!Array.isArray(rows)) return []
  return rows.filter(
    (row) =>
      Boolean(row) &&
      typeof row === 'object' &&
      !Array.isArray(row) &&
      normalizeStrictDailyDateKey(/** @type {any} */ (row).date) !== null
  )
}

/**
 * Resolve the most recent complete trading day (ISO YYYY-MM-DD) for AI prompt freshness checks.
 *
 * - An explicit date-only `referenceDate` (or date-only `now` string) resolves via
 *   `resolveLastTradingDayKey` (weekends/holidays walk back to the last trading day).
 * - A timestamp (`Date` or ISO datetime string) additionally walks back one calendar day
 *   when Taipei wall-clock time is on a trading day before market close (`POST_CLOSE_SYNC_MINUTES`),
 *   so early-morning checks (e.g. 04:39 TPE) do not falsely flag the prior close as stale.
 *
 * @param {{ referenceDate?: unknown, now?: unknown }} [options]
 * @returns {string | null}
 */
export function resolvePromptExpectedTradingDay({ referenceDate = null, now = null } = {}) {
  if (referenceDate != null) {
    const refKey = normalizeStrictDailyDateKey(referenceDate)
    if (refKey) return resolveLastTradingDayKey(refKey) || null
  }

  if (typeof now === 'string') {
    const dateOnlyKey = normalizeStrictDailyDateKey(now)
    if (dateOnlyKey) return resolveLastTradingDayKey(dateOnlyKey) || null
  }

  /** @type {Date} */
  let targetDate
  if (now instanceof Date && Number.isFinite(now.getTime())) {
    targetDate = now
  } else if (typeof now === 'string' && now.trim()) {
    const parsed = new Date(now)
    targetDate = Number.isFinite(parsed.getTime()) ? parsed : new Date()
  } else {
    targetDate = new Date()
  }

  const clock = getTaipeiClock(targetDate)
  if (isTradingDay(clock.marketDate) && clock.minutes < POST_CLOSE_SYNC_MINUTES) {
    return resolveLastTradingDayKey(storageDateDaysAgo(1, targetDate)) || null
  }
  return resolveLastTradingDayKey(clock.marketDate) || null
}

/**
 * Format an as-of tag matching `<AsOfLabel>` (`截至 M/D`), adding `，非最新` when the row date
 * is older than the expected complete trading day, and prefixing `YYYY/` across year boundaries.
 *
 * @param {unknown} rowDate
 * @param {{ referenceDate?: unknown, now?: unknown, expectedTradingDay?: unknown }} [options]
 * @returns {{ dateKey: string, displayDate: string, isStale: boolean, text: string } | null}
 */
export function formatDailyAsOfTag(
  rowDate,
  { referenceDate = null, now = null, expectedTradingDay = null } = {}
) {
  const dateKey = normalizeStrictDailyDateKey(rowDate)
  if (!dateKey) return null

  const monthDay = formatAsOfMonthDay(dateKey)
  if (!monthDay) return null

  const expectedKey =
    normalizeStrictDailyDateKey(expectedTradingDay) ||
    resolvePromptExpectedTradingDay({ referenceDate, now })
  const isStale = Boolean(expectedKey && dateKey < expectedKey)
  const displayDate =
    expectedKey && dateKey.slice(0, 4) !== expectedKey.slice(0, 4)
      ? `${dateKey.slice(0, 4)}/${monthDay}`
      : monthDay
  const text = isStale ? `截至 ${displayDate}，非最新` : `截至 ${displayDate}`

  return { dateKey, displayDate, isStale, text }
}

/**
 * Filter a daily FinMind series to dated rows and resolve its as-of tag.
 * Returns null when no row carries a valid daily date (callers omit the section rather than guess).
 *
 * @template {{ date?: unknown }} T
 * @param {T[] | null | undefined} rows
 * @param {{
 *   referenceDate?: unknown,
 *   now?: unknown,
 *   expectedTradingDay?: unknown,
 *   dateSelection?: 'first' | 'max',
 *   windowSize?: number,
 * }} [options]
 * @returns {{ rows: T[], latest: T, asOf: { dateKey: string, displayDate: string, isStale: boolean, text: string } } | null}
 */
export function resolveDatedDailySeries(rows, options = {}) {
  const datedRows = filterDatedDailyRows(rows)
  if (datedRows.length === 0) return null

  let selectedDate = datedRows[0].date
  if (options?.dateSelection === 'max') {
    const windowRows =
      typeof options.windowSize === 'number' && options.windowSize > 0
        ? datedRows.slice(0, options.windowSize)
        : datedRows
    let maxKey = ''
    for (const row of windowRows) {
      const key = normalizeStrictDailyDateKey(row.date)
      if (key && key > maxKey) maxKey = key
    }
    selectedDate = maxKey || null
  }

  const asOf = formatDailyAsOfTag(selectedDate, options)
  if (!asOf) return null

  return { rows: datedRows, latest: datedRows[0], asOf }
}
