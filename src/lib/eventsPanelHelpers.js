// @ts-check
/**
 * Pure helpers + lookup tables shared by EventsPanel sub-components.
 * Extracted in Phase 0.6 R1 (codebase rules charter / docs/audits/2026-05-03).
 */

import { C, alpha } from '../theme.js'
import { formatTaipeiDate } from './datetime.js'
import { EVENT_TYPE_META, inferEventType } from './eventTypeMeta.js'
import { getEventDateValue, getEventDayDistance } from './eventWindows.js'
import { getEventStockCodes } from './eventUtils.js'
import { selectEventLifecycleState } from './eventCountdown.js'
import { countTradingDaysBetween } from './market.js'

const OFFICIAL_FEED_SOURCES = new Set([
  'dgbas-calendar',
  'cbc-calendar',
  'cbc-board',
  'cbc-fx',
  'cbc-news',
  'fsc-rss',
  'mof-calendar',
  'twse-ex-rights',
  'finmind-dividend',
  'finmind-capital-reduction',
  'preannouncements',
])

export const EVENT_TYPE_STYLE = Object.freeze({
  earnings: { color: C.textSec, background: alpha(C.charcoal, '08') },
  'ex-dividend': { color: C.textSec, background: alpha(C.charcoal, '08') },
  'shareholding-meeting': { color: C.textSec, background: alpha(C.charcoal, '08') },
  strategic: { color: C.textSec, background: alpha(C.charcoal, '08') },
  informational: { color: C.textMute, background: alpha(C.charcoal, '08') },
  macro: { color: C.textSec, background: alpha(C.charcoal, '08') },
  market: { color: C.textSec, background: alpha(C.charcoal, '08') },
  technical: { color: C.textSec, background: alpha(C.charcoal, '08') },
  other: { color: C.textSec, background: alpha(C.charcoal, '08') },
})

export const CATALYST_LABELS = Object.freeze({
  earnings: '財報',
  corporate: '公司',
  industry: '產業',
  macro: '總經',
  technical: '技術',
})

export const IMPACT_META = Object.freeze({
  positive: { label: '利多', color: C.textSec, bg: alpha(C.charcoal, '08') },
  negative: { label: '利空', color: C.textSec, bg: alpha(C.charcoal, '08') },
  neutral: { label: '中性', color: C.textSec, bg: alpha(C.charcoal, '08') },
  // SWEEP-3 (#13): magnitude keys must carry MAGNITUDE labels, never DIRECTION ('利多'/'中性').
  // The old high→'利多' / medium→'中性' made a bearish high-impact event render the bullish
  // '利多' chip. Direction is conveyed separately by getPredictionMeta (正向催化/負向風險).
  high: { label: '高影響', color: C.textSec, bg: alpha(C.charcoal, '08') },
  medium: { label: '中影響', color: C.textSec, bg: alpha(C.charcoal, '08') },
  low: { label: '低影響', color: C.textMute, bg: alpha(C.charcoal, '08') },
})

export function formatEventSource(source) {
  if (!source) return '手動'
  if (source === 'auto-calendar') return '行事曆'
  if (source === 'dgbas-calendar') return '主計總處'
  if (
    source === 'cbc-calendar' ||
    source === 'cbc-board' ||
    source === 'cbc-fx' ||
    source === 'cbc-news'
  ) {
    return '央行'
  }
  if (source === 'fsc-rss') return '金管會'
  if (source === 'mof-calendar') return '財政部'
  if (source === 'twse-ex-rights') return '證交所'
  if (source === 'preannouncements') return '官方預告'
  if (source === 'market-holidays') return '開休市日曆'
  if (source === 'finmind-news') return 'FinMind'
  if (source === 'finmind-dividend') return 'FinMind'
  if (source === 'finmind-capital-reduction') return 'FinMind'
  if (source === 'mops') return 'MOPS'
  if (source === 'mops-shareholder') return 'MOPS'
  if (source === 'shareholder-announcement') return 'MOPS'
  if (source === 'tw-events-worker') return 'Worker'
  return '手動'
}

export function buildEventKey(event, index) {
  const base =
    event?.id ||
    [
      event?.date,
      event?.eventType || event?.type,
      event?.title || event?.label,
      getEventStockCodes(event).join(','),
    ]
      .filter(Boolean)
      .join('|') ||
    'event'

  const titleSuffix = String(event?.title || event?.label || '')
    .trim()
    .slice(0, 40)
    .replace(/\s+/g, '_')

  return `${base}::${titleSuffix}::${index}`
}

export function getPredictionMeta(
  event,
  { insiderViewMode = false, isInsiderSelfStock = false } = {}
) {
  if (insiderViewMode && isInsiderSelfStock) return null

  if (event?.pred === 'up')
    return { label: '正向催化', color: C.textSec, bg: alpha(C.charcoal, '08') }
  if (event?.pred === 'down')
    return { label: '負向風險', color: C.textSec, bg: alpha(C.charcoal, '08') }
  if (event?.pred === 'neutral') {
    if (event?.source) return null
    return { label: '中性記錄', color: C.textSec, bg: alpha(C.charcoal, '08') }
  }
  return null
}

export function getReviewMeta(event, { now = new Date(), lifecycle = null } = {}) {
  const state = lifecycle || selectEventLifecycleState(event, now)
  if (state.state === 'verified_hit') {
    return { label: '驗證命中', color: C.textSec, bg: alpha(C.positive, '16') }
  }
  if (state.state === 'verified_miss') {
    return { label: '驗證失準', color: C.down, bg: C.downBg }
  }
  if (state.state === 'unverifiable') {
    return { label: '無法驗證', color: C.textSec, bg: alpha(C.amber, '16') }
  }
  if (state.state === 'unverified') {
    // An event without a stock code has nothing to verify, so it ended; it is not an open question.
    if (event?.verificationStatus === 'not-applicable') {
      return { label: '已結束', color: C.textSec, bg: alpha(C.charcoal, '08') }
    }
    return { label: '未驗證', color: C.textSec, bg: alpha(C.amber, '16') }
  }
  if (state.state === 'tracking') {
    return state.reviewReady
      ? { label: '待驗證', color: C.textSec, bg: alpha(C.amber, '16') }
      : { label: '追蹤中', color: C.textSec, bg: alpha(C.positive, '16') }
  }
  return { label: '待觀察', color: C.textSec, bg: alpha(C.amber, '16') }
}

export function resolveLatestOfficialEventDate(events = []) {
  const officialEvents = (Array.isArray(events) ? events : []).filter(
    (event) =>
      event?.recordType !== 'news' &&
      OFFICIAL_FEED_SOURCES.has(String(event?.source || '').toLowerCase())
  )
  let latest = null
  for (const event of officialEvents) {
    const raw = String(event?.sourceUpdatedAt || '').trim()
    if (!raw) continue
    let dateKey = ''
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      dateKey = raw
    } else {
      const parsed = new Date(raw)
      if (!Number.isNaN(parsed.getTime())) dateKey = formatTaipeiDate(parsed)
    }
    if (dateKey && (!latest || dateKey > latest)) latest = dateKey
  }
  return latest
}

export function resolveEventFeedMeta(events = [], now = new Date(), { dailySnapshot = null } = {}) {
  const nonNewsEvents = (Array.isArray(events) ? events : []).filter(
    (event) => event?.recordType !== 'news'
  )
  const officialEvents = nonNewsEvents.filter((event) =>
    OFFICIAL_FEED_SOURCES.has(String(event?.source || '').toLowerCase())
  )
  const todayMarketDate = selectEventLifecycleState({}, now).todayMarketDate

  if (dailySnapshot && typeof dailySnapshot === 'object' && dailySnapshot.status) {
    const snapStatus = String(dailySnapshot.status).trim().toLowerCase()
    const snapDate = String(dailySnapshot.snapshotDate || '').trim() || null
    if (snapStatus === 'fresh' || snapStatus === 'ok') {
      return {
        status: 'fresh',
        resolvedTradingDay: snapDate,
        updateAvailability: 'available',
        isFallback: false,
        fallbackLag:
          snapDate && todayMarketDate ? countTradingDaysBetween(snapDate, todayMarketDate) : 0,
      }
    }
    if (snapStatus === 'stale') {
      return {
        status: 'stale',
        resolvedTradingDay: snapDate,
        updateAvailability: 'available',
        isFallback: false,
        fallbackLag:
          snapDate && todayMarketDate ? countTradingDaysBetween(snapDate, todayMarketDate) : null,
      }
    }
    if (snapStatus === 'missing') {
      return {
        status: 'missing',
        resolvedTradingDay: null,
        updateAvailability: 'temporarily-unavailable',
        isFallback: false,
        fallbackLag: null,
      }
    }
  }

  // Judge freshness from official snapshot-backed events when present so locally generated
  // calendar events (FOMC, revenue, holidays) cannot mask a stale daily-events snapshot.
  const basisEvents = officialEvents.length > 0 ? officialEvents : nonNewsEvents
  const states = basisEvents.map((event) => selectEventLifecycleState(event, now))
  const resolvedTradingDay =
    states
      .map((state) => state.sourceAsOf)
      .filter(Boolean)
      .sort()
      .at(-1) || null
  const stateTodayMarketDate = states[0]?.todayMarketDate || todayMarketDate

  if (!resolvedTradingDay || !stateTodayMarketDate) {
    return {
      status: 'missing',
      resolvedTradingDay: null,
      updateAvailability: 'temporarily-unavailable',
      isFallback: false,
      fallbackLag: null,
    }
  }

  const age = countTradingDaysBetween(resolvedTradingDay, stateTodayMarketDate)
  if (age == null) {
    return {
      status: 'missing',
      resolvedTradingDay,
      updateAvailability: 'temporarily-unavailable',
      isFallback: false,
      fallbackLag: null,
    }
  }

  return {
    status: age <= 1 ? 'fresh' : 'stale',
    resolvedTradingDay,
    updateAvailability: 'available',
    isFallback: false,
    fallbackLag: age,
  }
}

export function getEventStyle(event) {
  const eventType = inferEventType(event)
  return EVENT_TYPE_STYLE[eventType] || EVENT_TYPE_STYLE.other
}

export function getEventTypeMeta(event) {
  const eventType = inferEventType(event)
  return EVENT_TYPE_META[eventType] || EVENT_TYPE_META.other
}

export function formatShortDate(value) {
  const raw = String(value || '')
    .trim()
    .replace(/\//g, '-')
  const matched = raw.match(/(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (!matched) return raw || '--/--'
  return `${matched[2].padStart(2, '0')}/${matched[3].padStart(2, '0')}`
}

export function formatEventShortDate(event) {
  const value = getEventDateValue(event)
  return value ? formatShortDate(value) : '--/--'
}

export function formatEventDisplayDate(event) {
  return getEventDateValue(event) || '--/--'
}

export function isPriorityEvent(event) {
  if (event?.needsThesisReview === true) return true
  return getEventDayDistance(getEventDateValue(event)) <= 3
}

export function splitThisWeekEvents(items = []) {
  const priority = []
  const rest = []

  items.forEach((event) => {
    if (priority.length < 3 && isPriorityEvent(event)) {
      priority.push(event)
    } else {
      rest.push(event)
    }
  })

  if (priority.length > 0) return { priority, rest }

  return {
    priority: items.slice(0, 3),
    rest: items.slice(3),
  }
}

export function extractPrimaryCode(event) {
  return getEventStockCodes(event)[0] || ''
}

function formatTrimmedDecimal(value, maxDecimals = 4) {
  return value.toFixed(maxDecimals).replace(/\.?0+$/, '')
}

export function formatDividendSummary(event) {
  const cashDividend = Number(event?.cashDividend)
  const stockDividend = Number(event?.stockDividend)
  const labels = []
  if (Number.isFinite(cashDividend) && cashDividend > 0) {
    labels.push(`預計配息 ${formatTrimmedDecimal(cashDividend, 4)} 元 / 股`)
  }
  if (Number.isFinite(stockDividend) && stockDividend > 0) {
    labels.push(
      `預計配股 ${formatTrimmedDecimal(stockDividend, 4)} 元（每千股配 ${formatTrimmedDecimal(stockDividend * 100, 2)} 股）`
    )
  }
  if (labels.length > 0) return labels.join(' · ')
  return event?.detail || '持股當日價格會依參考價調整。'
}

/** @typedef {{ id: string | number | null, title: string }} FocusedEventTarget */

/** @type {FocusedEventTarget | null} */
let pendingCmdkEventFocus = null

/** @param {FocusedEventTarget | null} target */
export function setPendingCmdkEventFocus(target) {
  if (!target) {
    pendingCmdkEventFocus = null
    return
  }
  const hasId = target.id != null && String(target.id).trim() !== ''
  const title = String(target.title || '').trim()
  pendingCmdkEventFocus = hasId || title ? { id: hasId ? target.id : null, title } : null
}

/** @returns {FocusedEventTarget | null} */
export function peekPendingCmdkEventFocus() {
  return pendingCmdkEventFocus
}

/** @returns {FocusedEventTarget | null} */
export function consumePendingCmdkEventFocus() {
  const current = pendingCmdkEventFocus
  pendingCmdkEventFocus = null
  return current
}

/**
 * Match a rendered event against a CmdK focus target.
 * When the target carries an `id`, match strictly by `id` (never fall back to title,
 * so duplicate-titled events like two 「營收公布」 entries never highlight together).
 *
 * @param {*} event
 * @param {FocusedEventTarget | null} target
 * @returns {boolean}
 */
export function matchesFocusedEventTarget(event, target) {
  if (!target || !event) return false
  if (target.id != null && String(target.id).trim() !== '') {
    return event.id != null && String(event.id) === String(target.id)
  }
  const targetTitle = String(target.title || '').trim()
  const eventTitle = String(event.label || event.title || '').trim()
  return Boolean(targetTitle && eventTitle && eventTitle === targetTitle)
}
