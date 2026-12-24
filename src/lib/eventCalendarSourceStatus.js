// @ts-check
/**
 * Request-scoped status store for `/api/event-calendar` source health.
 * Mirrors `src/lib/finmindMaintenanceNotice.js`: only real API responses update it,
 * and UI copy only names failed sources in plain Traditional Chinese (never raw errors).
 */

import { formatTaipeiDate } from './datetime.js'
import { toNullableNumber } from './numericUtils.js'

const MOPS_CONFERENCE_URL = 'https://mops.twse.com.tw/mops/#/web/t100sb02_1'

export const EVENT_SOURCE_LABELS = Object.freeze({
  'revenue-calendar': '月營收行事曆',
  'fixed-calendar': '固定行事曆',
  'market-holidays': '開休市日曆',
  'dividend-season': '除權息旺季提醒',
  'dgbas-calendar': '主計總處',
  'cbc-board': '央行理監事會',
  'cbc-fx': '央行外匯存底',
  'cbc-news': '央行新聞',
  'fsc-rss': '金管會',
  'mof-calendar': '財政部',
  'twse-ex-rights': '證交所除權息',
  preannouncements: '官方預告檔',
  'finmind-dividend': 'FinMind 除權息',
  'finmind-capital-reduction': 'FinMind 減資',
  'finmind-news': 'FinMind 新聞',
  mops: 'MOPS 公告',
  'event-calendar': '事件行事曆',
})

const FINMIND_SOURCE_KEYS = new Set([
  'finmind-dividend',
  'finmind-capital-reduction',
  'finmind-news',
])
const LIVE_ADDITIVE_SOURCE_KEYS = new Set(['finmind-news'])
const LIVE_FETCHED_SOURCE_KEYS = new Set(['finmind-news', 'event-calendar'])

/** @type {Record<string, any>} */
let currentSourceStatus = {}
/** @type {boolean} */
let currentFinMindMaintenance = false
/** @type {{ status: string, snapshotDate: string | null, expectedTradingDay: string | null } | null} */
let currentDailySnapshot = null
/** @type {string | null} */
let currentAsOfDate = null
/** @type {number[]} */
let currentUncoveredHolidayYears = []
/** @type {string[]} */
let currentUncheckedDividendCodes = []
/** @type {boolean} */
let currentLoading = false
/** @type {boolean} */
let currentHasFetched = false
/** @type {number} */
let activeCycleToken = 0
/** @type {Set<() => void>} */
const listeners = new Set()

function emit() {
  for (const listener of [...listeners]) listener()
}

const STATUS_SEVERITY = Object.freeze({
  not_checked: 0,
  empty: 1,
  ok: 2,
  failed: 3,
})

function statusSeverity(entry) {
  const status = String(entry?.status || '')
    .trim()
    .toLowerCase()
  return STATUS_SEVERITY[/** @type {keyof typeof STATUS_SEVERITY} */ (status)] ?? 0
}

function mergeSourceStatusEntry(prevEntry, nextEntry, sourceKey = '') {
  if (!prevEntry || typeof prevEntry !== 'object') return nextEntry
  if (!nextEntry || typeof nextEntry !== 'object') return prevEntry
  const prevRank = statusSeverity(prevEntry)
  const nextRank = statusSeverity(nextEntry)
  if (LIVE_ADDITIVE_SOURCE_KEYS.has(sourceKey)) {
    const winner = nextRank > prevRank ? nextEntry : prevEntry
    const count =
      (toNullableNumber(prevEntry.count) ?? 0) + (toNullableNumber(nextEntry.count) ?? 0)
    const failedCount =
      (toNullableNumber(prevEntry.failedCount) ?? 0) +
      (toNullableNumber(nextEntry.failedCount) ?? 0)
    const totalCount =
      (toNullableNumber(prevEntry.totalCount) ?? 0) + (toNullableNumber(nextEntry.totalCount) ?? 0)
    const failedSource =
      nextEntry.status === 'failed' ? nextEntry : prevEntry.status === 'failed' ? prevEntry : null
    const mergedReason = failedSource
      ? failedCount > 0 && totalCount > 0
        ? `failed:${failedCount}/${totalCount}`
        : failedSource.reason || ''
      : ''
    const prevSnapshotFailed = toNullableNumber(prevEntry.snapshotFailedCount)
    const nextSnapshotFailed = toNullableNumber(nextEntry.snapshotFailedCount)
    const mergedSnapshotFailed =
      prevSnapshotFailed != null || nextSnapshotFailed != null
        ? Math.max(prevSnapshotFailed ?? 0, nextSnapshotFailed ?? 0)
        : null
    const {
      reason: _dropReason,
      failedCount: _dropFailed,
      totalCount: _dropTotal,
      snapshotFailedCount: _dropSnapshotFailed,
      ...base
    } = winner
    return {
      ...base,
      count,
      ...(mergedReason ? { reason: mergedReason } : {}),
      ...(failedCount > 0 ? { failedCount } : {}),
      ...(totalCount > 0 ? { totalCount } : {}),
      ...(mergedSnapshotFailed != null && mergedSnapshotFailed > 0
        ? { snapshotFailedCount: mergedSnapshotFailed }
        : {}),
    }
  }
  const meetingsFromNews = Boolean(prevEntry.meetingsFromNews || nextEntry.meetingsFromNews)
  if (prevRank > nextRank)
    return meetingsFromNews && !prevEntry.meetingsFromNews
      ? { ...prevEntry, meetingsFromNews: true }
      : prevEntry
  if (nextRank > prevRank)
    return meetingsFromNews && !nextEntry.meetingsFromNews
      ? { ...nextEntry, meetingsFromNews: true }
      : nextEntry
  const prevCount = toNullableNumber(prevEntry.count)
  const nextCount = toNullableNumber(nextEntry.count)
  const mergedCount =
    prevCount != null && nextCount != null
      ? Math.max(prevCount, nextCount)
      : (nextCount ?? prevCount)
  const prevFailed = toNullableNumber(prevEntry.failedCount)
  const nextFailed = toNullableNumber(nextEntry.failedCount)
  const prevTotal = toNullableNumber(prevEntry.totalCount)
  const nextTotal = toNullableNumber(nextEntry.totalCount)
  return {
    ...prevEntry,
    ...nextEntry,
    ...(meetingsFromNews ? { meetingsFromNews: true } : {}),
    ...(mergedCount != null ? { count: mergedCount } : {}),
    ...(prevFailed != null || nextFailed != null
      ? { failedCount: Math.max(prevFailed ?? 0, nextFailed ?? 0) }
      : {}),
    ...(prevTotal != null || nextTotal != null
      ? { totalCount: Math.max(prevTotal ?? 0, nextTotal ?? 0) }
      : {}),
  }
}

function formatShortMonthDay(dateKey) {
  const match = String(dateKey || '')
    .trim()
    .match(/^\d{4}-(\d{2})-(\d{2})/)
  if (!match) return ''
  return `${Number.parseInt(match[1], 10)}/${Number.parseInt(match[2], 10)}`
}

function resolveSnapshotDateFromPayload(payload) {
  const explicit = String(
    /** @type {any} */ (payload)?.dailySnapshot?.snapshotDate ||
      /** @type {any} */ (payload)?.snapshotDate ||
      ''
  ).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(explicit)) return explicit
  const generatedAt = String(/** @type {any} */ (payload)?.generatedAt || '').trim()
  if (!generatedAt) return ''
  const parsed = new Date(generatedAt)
  if (Number.isNaN(parsed.getTime())) return ''
  return formatTaipeiDate(parsed)
}

/**
 * Update loading indicator for initial/in-flight auto-calendar refresh.
 * @param {boolean} loading
 */
export function setEventCalendarLoading(loading) {
  const next = Boolean(loading)
  const nextHasFetched = next ? currentHasFetched : true
  if (next === currentLoading && nextHasFetched === currentHasFetched) return
  currentLoading = next
  currentHasFetched = nextHasFetched
  emit()
}

/**
 * Reset accumulated source health at the start of a new multi-batch refresh cycle.
 * Within a cycle, `recordEventCalendarSourceStatus` keeps the worst status per source.
 * @returns {number} cycle token for `finishEventCalendarSourceStatusCycle`
 */
export function beginEventCalendarSourceStatusCycle() {
  activeCycleToken += 1
  currentSourceStatus = {}
  currentFinMindMaintenance = false
  currentDailySnapshot = null
  currentAsOfDate = null
  currentUncoveredHolidayYears = []
  currentUncheckedDividendCodes = []
  currentLoading = true
  emit()
  return activeCycleToken
}

/**
 * Mark a refresh cycle finished only if its token is still the active cycle.
 * Prevents a slow request from an earlier portfolio from clearing the next portfolio's loading state.
 * @param {number | null} [token]
 */
export function finishEventCalendarSourceStatusCycle(token = null) {
  if (token != null && token !== activeCycleToken) return
  if (!currentLoading && currentHasFetched) return
  currentLoading = false
  currentHasFetched = true
  emit()
}

/**
 * Clear status and reset `hasFetched` when switching portfolios so the incoming portfolio shows
 * loading until its own fetch completes (never reusing the previous portfolio's status or loading).
 */
export function resetEventCalendarSourceStatusForPortfolio() {
  activeCycleToken += 1
  currentSourceStatus = {}
  currentFinMindMaintenance = false
  currentDailySnapshot = null
  currentAsOfDate = null
  currentUncoveredHolidayYears = []
  currentUncheckedDividendCodes = []
  currentLoading = false
  currentHasFetched = false
  emit()
}

/**
 * Record `sourceStatus` from an `/api/event-calendar` response payload,
 * keeping the worst status per source across batches (`failed` > `ok` > `empty` > `not_checked`).
 * @param {unknown} payload
 */
export function recordEventCalendarSourceStatus(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return
  const data = /** @type {any} */ (payload)
  const incoming = data.sourceStatus
  const hasSourceStatus = Boolean(
    incoming && typeof incoming === 'object' && !Array.isArray(incoming)
  )
  const maintenance = currentFinMindMaintenance || Boolean(data.finmindMaintenance)
  /** @type {Record<string, any>} */
  const next = { ...currentSourceStatus }
  if (hasSourceStatus) {
    for (const [key, entry] of Object.entries(incoming)) {
      if (!entry || typeof entry !== 'object') continue
      next[key] = mergeSourceStatusEntry(next[key], entry, key)
    }
  }

  let nextDailySnapshot = currentDailySnapshot
  if (data.dailySnapshot && typeof data.dailySnapshot === 'object') {
    const incomingStatus = String(data.dailySnapshot.status || '').trim()
    const prevRank =
      currentDailySnapshot?.status === 'missing'
        ? 3
        : currentDailySnapshot?.status === 'stale'
          ? 2
          : currentDailySnapshot?.status === 'fresh'
            ? 1
            : 0
    const nextRank =
      incomingStatus === 'missing'
        ? 3
        : incomingStatus === 'stale'
          ? 2
          : incomingStatus === 'fresh'
            ? 1
            : 0
    if (nextRank >= prevRank) {
      const hasMeetingMentions = Boolean(
        currentDailySnapshot?.hasMeetingMentions || data.dailySnapshot.hasMeetingMentions
      )
      nextDailySnapshot = {
        status: incomingStatus || 'missing',
        snapshotDate: data.dailySnapshot.snapshotDate || null,
        expectedTradingDay: data.dailySnapshot.expectedTradingDay || null,
        ...(hasMeetingMentions ? { hasMeetingMentions: true } : {}),
      }
    } else if (
      data.dailySnapshot.hasMeetingMentions &&
      currentDailySnapshot &&
      !currentDailySnapshot.hasMeetingMentions
    ) {
      nextDailySnapshot = { ...currentDailySnapshot, hasMeetingMentions: true }
    }
  }

  const nextAsOfDate = resolveSnapshotDateFromPayload(data) || currentAsOfDate
  const holidayYears = Array.isArray(next['market-holidays']?.uncoveredYears)
    ? next['market-holidays'].uncoveredYears
    : []
  const nextUncovered = Array.from(
    new Set(
      [...currentUncoveredHolidayYears, ...holidayYears].filter((year) => Number.isInteger(year))
    )
  ).sort((a, b) => a - b)

  const incomingUnchecked = Array.isArray(data.uncheckedDividendCodes)
    ? data.uncheckedDividendCodes
        .map((code) =>
          String(code || '')
            .trim()
            .toUpperCase()
        )
        .filter(Boolean)
    : []
  const nextUncheckedDividendCodes = Array.from(
    new Set([...currentUncheckedDividendCodes, ...incomingUnchecked])
  ).sort()

  const changed =
    JSON.stringify(next) !== JSON.stringify(currentSourceStatus) ||
    maintenance !== currentFinMindMaintenance ||
    JSON.stringify(nextDailySnapshot) !== JSON.stringify(currentDailySnapshot) ||
    nextAsOfDate !== currentAsOfDate ||
    JSON.stringify(nextUncovered) !== JSON.stringify(currentUncoveredHolidayYears) ||
    JSON.stringify(nextUncheckedDividendCodes) !== JSON.stringify(currentUncheckedDividendCodes)
  if (!changed) return
  currentSourceStatus = next
  currentFinMindMaintenance = maintenance
  currentDailySnapshot = nextDailySnapshot
  currentAsOfDate = nextAsOfDate
  currentUncoveredHolidayYears = nextUncovered
  currentUncheckedDividendCodes = nextUncheckedDividendCodes
  emit()
}

/**
 * @returns {{
 *   sourceStatus: Record<string, any>,
 *   finmindMaintenance: boolean,
 *   dailySnapshot: { status: string, snapshotDate: string | null, expectedTradingDay: string | null } | null,
 *   asOfDate: string | null,
 *   uncoveredHolidayYears: number[],
 *   uncheckedDividendCodes: string[],
 *   loading: boolean,
 *   hasFetched: boolean,
 * }}
 */
export function readEventCalendarSourceStatus() {
  return {
    sourceStatus: currentSourceStatus,
    finmindMaintenance: currentFinMindMaintenance,
    dailySnapshot: currentDailySnapshot,
    asOfDate: currentAsOfDate,
    uncoveredHolidayYears: currentUncoveredHolidayYears,
    uncheckedDividendCodes: currentUncheckedDividendCodes,
    loading: currentLoading,
    hasFetched: currentHasFetched,
  }
}

/**
 * Build structured, safe user-facing notice items for `EventsPanel`.
 * @param {{
 *   sourceStatus?: Record<string, any> | null,
 *   finmindMaintenance?: boolean,
 *   dailySnapshot?: { status?: string, snapshotDate?: string | null } | null,
 *   asOfDate?: string | null,
 *   uncoveredHolidayYears?: number[],
 *   uncheckedDividendCodes?: string[],
 *   latestOfficialEventDate?: string | null,
 * }} input
 * @returns {Array<{ key: string, text: string, linkText?: string, linkHref?: string, suffix?: string }>}
 */
export function buildEventCalendarNotices({
  sourceStatus = null,
  finmindMaintenance = false,
  dailySnapshot = null,
  asOfDate = null,
  uncoveredHolidayYears = [],
  uncheckedDividendCodes = [],
  latestOfficialEventDate = null,
} = {}) {
  const notices = []
  const snapshotStatus = String(dailySnapshot?.status || '').trim()
  const snapshotDate = String(dailySnapshot?.snapshotDate || '').trim()
  const snapshotShort = formatShortMonthDay(snapshotDate)
  const fallbackShort = formatShortMonthDay(asOfDate)
  const latestOfficialShort = formatShortMonthDay(latestOfficialEventDate)

  if (snapshotStatus === 'missing') {
    notices.push({
      key: 'snapshot-missing',
      text: latestOfficialShort
        ? `官方事件這次沒收到，清單上的是 ${latestOfficialShort} 收到的。`
        : '官方事件（除權息、CPI、央行、財政部）還沒收到，這裡只有固定行事曆。',
    })
  } else if (snapshotStatus === 'stale' && snapshotShort) {
    notices.push({
      key: 'snapshot-stale',
      text: `官方事件只更新到 ${snapshotShort}。`,
    })
  }

  if (sourceStatus && typeof sourceStatus === 'object' && !Array.isArray(sourceStatus)) {
    const labels = []
    const seen = new Set()
    let hasLiveFetchedFailure = false
    for (const [key, entry] of Object.entries(sourceStatus)) {
      if (!entry || typeof entry !== 'object') continue
      if (entry.status !== 'failed') continue
      if (finmindMaintenance && FINMIND_SOURCE_KEYS.has(key)) continue
      if (key === 'mops' && finmindMaintenance) {
        const days = toNullableNumber(entry.days) ?? 0
        const maintDays = toNullableNumber(entry.finmindMaintenanceDays) ?? 0
        const failedDays = toNullableNumber(entry.failedDays) ?? 0
        if (days > 0 && maintDays === days && failedDays === 0) continue
      }
      const baseLabel =
        typeof entry.label === 'string' && entry.label.trim()
          ? entry.label.trim()
          : EVENT_SOURCE_LABELS[/** @type {keyof typeof EVENT_SOURCE_LABELS} */ (key)] || ''
      if (!baseLabel) continue
      if (LIVE_FETCHED_SOURCE_KEYS.has(key)) hasLiveFetchedFailure = true
      const failedCount = toNullableNumber(entry.failedCount)
      const totalCount = toNullableNumber(entry.totalCount)
      const label =
        failedCount != null &&
        totalCount != null &&
        failedCount > 0 &&
        totalCount > 0 &&
        failedCount < totalCount
          ? `${baseLabel}（${totalCount} 檔有 ${failedCount} 檔沒抓到）`
          : baseLabel
      if (seen.has(label)) continue
      seen.add(label)
      labels.push(label)
    }

    if (labels.length > 0) {
      const dateShort = hasLiveFetchedFailure ? '' : snapshotShort || fallbackShort
      const prefix = dateShort ? `${dateShort} ` : ''
      const suffix = snapshotStatus === 'missing' ? '。' : '，其餘事件照常顯示。'
      notices.push({
        key: 'sources-failed',
        text: `${prefix}有來源沒抓到：${labels.join('、')}${suffix}`,
      })
    }

    const meetingsFromNews = Boolean(
      sourceStatus.mops?.meetingsFromNews || dailySnapshot?.hasMeetingMentions
    )
    const snapshotNewsFailed = Math.max(
      0,
      Math.trunc(
        toNullableNumber(sourceStatus['finmind-news']?.snapshotFailedCount) ??
          (meetingsFromNews ? toNullableNumber(sourceStatus['finmind-news']?.failedCount) : null) ??
          0
      )
    )
    if (!finmindMaintenance && snapshotNewsFailed > 0) {
      notices.push({
        key: 'meeting-news-failed',
        text: `有 ${snapshotNewsFailed} 檔這次沒問到新聞，法說會可能漏。`,
      })
    }

    if (sourceStatus.mops?.status === 'not_checked') {
      const mopsHref = String(sourceStatus.mops?.link || '').trim()
      const safeHref = /^https?:\/\//i.test(mopsHref) ? mopsHref : MOPS_CONFERENCE_URL
      notices.push({
        key: 'mops-not-checked',
        text: meetingsFromNews
          ? '法說會、股東會是從新聞標題找的，可能有漏，請看'
          : '法說會、股東會沒有自動查，請看',
        linkText: '公開資訊觀測站',
        linkHref: safeHref,
        suffix: '。',
      })
    }
  }

  const uncheckedCodes = Array.from(
    new Set(
      (Array.isArray(uncheckedDividendCodes) ? uncheckedDividendCodes : [])
        .map((code) =>
          String(code || '')
            .trim()
            .toUpperCase()
        )
        .filter(Boolean)
    )
  )
  if (uncheckedCodes.length > 0) {
    notices.push({
      key: 'dividend-unchecked',
      text: `有 ${uncheckedCodes.length} 檔還沒查除權息（含 ETF）。`,
    })
  }

  const holidayYearsFromStatus = Array.isArray(sourceStatus?.['market-holidays']?.uncoveredYears)
    ? sourceStatus['market-holidays'].uncoveredYears
    : []
  const years = Array.from(
    new Set([
      ...(Array.isArray(uncoveredHolidayYears) ? uncoveredHolidayYears : []),
      ...holidayYearsFromStatus,
    ])
  ).filter((year) => Number.isInteger(year))
  years.sort((a, b) => a - b)
  if (years.length > 0) {
    notices.push({
      key: 'holiday-uncovered',
      text: `${years.join('、')} 年的休市日還沒公布。`,
    })
  }

  return notices
}

/**
 * Format a plain-text notice string summarizing missing/stale snapshots, failed sources,
 * unchecked MOPS conferences, and uncovered holiday years.
 * @param {Record<string, any> | null | undefined} sourceStatus
 * @param {{
 *   finmindMaintenance?: boolean,
 *   dailySnapshot?: { status?: string, snapshotDate?: string | null } | null,
 *   asOfDate?: string | null,
 *   uncoveredHolidayYears?: number[],
 *   latestOfficialEventDate?: string | null,
 * }} [options]
 * @returns {string}
 */
export function formatFailedEventSourcesNotice(
  sourceStatus,
  {
    finmindMaintenance = false,
    dailySnapshot = null,
    asOfDate = null,
    uncoveredHolidayYears = [],
    uncheckedDividendCodes = [],
    latestOfficialEventDate = null,
  } = {}
) {
  return buildEventCalendarNotices({
    sourceStatus,
    finmindMaintenance,
    dailySnapshot,
    asOfDate,
    uncoveredHolidayYears,
    uncheckedDividendCodes,
    latestOfficialEventDate,
  })
    .map((item) => `${item.text}${item.linkText || ''}${item.suffix || ''}`)
    .join(' ')
}

/** @param {() => void} listener */
export function subscribeEventCalendarSourceStatus(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function __resetEventCalendarSourceStatusForTests() {
  currentSourceStatus = {}
  currentFinMindMaintenance = false
  currentDailySnapshot = null
  currentAsOfDate = null
  currentUncoveredHolidayYears = []
  currentUncheckedDividendCodes = []
  currentLoading = false
  currentHasFetched = false
  activeCycleToken = 0
  emit()
}
