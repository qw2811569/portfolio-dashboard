// @ts-check
/**
 * Request-scoped status store for `/api/event-calendar` source health.
 * Mirrors `src/lib/finmindMaintenanceNotice.js`: only real API responses update it,
 * and UI copy only names failed sources in plain Traditional Chinese (never raw errors).
 */

import { toNullableNumber } from './numericUtils.js'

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

/** @type {Record<string, { status: string, label?: string, count?: number }>} */
let currentSourceStatus = {}
/** @type {boolean} */
let currentFinMindMaintenance = false
/** @type {Set<() => void>} */
const listeners = new Set()

function emit() {
  for (const listener of [...listeners]) listener()
}

const STATUS_SEVERITY = Object.freeze({
  empty: 1,
  ok: 2,
  failed: 3,
})

function statusSeverity(entry) {
  const status = String(entry?.status || '')
    .trim()
    .toLowerCase()
  return STATUS_SEVERITY[/** @type {keyof typeof STATUS_SEVERITY} */ (status)] || 0
}

function mergeSourceStatusEntry(prevEntry, nextEntry) {
  if (!prevEntry || typeof prevEntry !== 'object') return nextEntry
  if (!nextEntry || typeof nextEntry !== 'object') return prevEntry
  const prevRank = statusSeverity(prevEntry)
  const nextRank = statusSeverity(nextEntry)
  if (prevRank > nextRank) return prevEntry
  if (nextRank > prevRank) return nextEntry
  const prevCount = toNullableNumber(prevEntry.count)
  const nextCount = toNullableNumber(nextEntry.count)
  const mergedCount =
    prevCount != null && nextCount != null
      ? Math.max(prevCount, nextCount)
      : (nextCount ?? prevCount)
  return {
    ...prevEntry,
    ...nextEntry,
    ...(mergedCount != null ? { count: mergedCount } : {}),
  }
}

/**
 * Reset accumulated source health at the start of a new multi-batch refresh cycle.
 * Within a cycle, `recordEventCalendarSourceStatus` keeps the worst status per source.
 */
export function beginEventCalendarSourceStatusCycle() {
  const changed = Object.keys(currentSourceStatus).length > 0 || currentFinMindMaintenance
  if (!changed) return
  currentSourceStatus = {}
  currentFinMindMaintenance = false
  emit()
}

/**
 * Record `sourceStatus` from an `/api/event-calendar` response payload,
 * keeping the worst status per source across batches (`failed` > `ok` > `empty`).
 * @param {unknown} payload
 */
export function recordEventCalendarSourceStatus(payload) {
  const incoming = /** @type {any} */ (payload)?.sourceStatus
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return
  const maintenance =
    currentFinMindMaintenance || Boolean(/** @type {any} */ (payload)?.finmindMaintenance)
  /** @type {Record<string, any>} */
  const next = { ...currentSourceStatus }
  for (const [key, entry] of Object.entries(incoming)) {
    if (!entry || typeof entry !== 'object') continue
    next[key] = mergeSourceStatusEntry(next[key], entry)
  }
  const changed =
    JSON.stringify(next) !== JSON.stringify(currentSourceStatus) ||
    maintenance !== currentFinMindMaintenance
  if (!changed) return
  currentSourceStatus = next
  currentFinMindMaintenance = maintenance
  emit()
}

/**
 * @returns {{ sourceStatus: Record<string, any>, finmindMaintenance: boolean }}
 */
export function readEventCalendarSourceStatus() {
  return {
    sourceStatus: currentSourceStatus,
    finmindMaintenance: currentFinMindMaintenance,
  }
}

/**
 * Format a single-line neutral notice naming sources whose status is `'failed'`.
 * Returns `''` when every source succeeded or is legitimately empty.
 * @param {Record<string, any> | null | undefined} sourceStatus
 * @param {{ finmindMaintenance?: boolean }} [options]
 * @returns {string}
 */
export function formatFailedEventSourcesNotice(sourceStatus, { finmindMaintenance = false } = {}) {
  if (!sourceStatus || typeof sourceStatus !== 'object' || Array.isArray(sourceStatus)) return ''
  const labels = []
  const seen = new Set()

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
    const label =
      typeof entry.label === 'string' && entry.label.trim()
        ? entry.label.trim()
        : EVENT_SOURCE_LABELS[/** @type {keyof typeof EVENT_SOURCE_LABELS} */ (key)] || ''
    if (!label || seen.has(label)) continue
    seen.add(label)
    labels.push(label)
  }

  if (labels.length === 0) return ''
  return `今日部分來源抓不到：${labels.join('、')}，其餘事件照常顯示。`
}

/** @param {() => void} listener */
export function subscribeEventCalendarSourceStatus(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function __resetEventCalendarSourceStatusForTests() {
  currentSourceStatus = {}
  currentFinMindMaintenance = false
  emit()
}
