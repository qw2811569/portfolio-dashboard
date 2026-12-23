// @ts-check
/**
 * Timeline helpers extracted from src/components/news/NewsPanel.jsx
 * Phase 0.3 R3 · god-file decomposition
 *
 * Pure helpers for timeline event normalization, day/time parsing, lane meta.
 * INFORMATION_TIMELINE_LANES const re-exported for components that need lane lookups.
 */

import { TOKENS } from '../theme.js'
import { formatTaipeiDate, getTaipeiClock } from './datetime.js'
import { getEventTypeLabel, inferEventType } from './eventTypeMeta.js'
import { readNewsSummary } from './newsItemContract.js'
import { toNullableNumber } from './numericUtils.js'

export const INFORMATION_TIMELINE_LANES = [
  { code: 'earnings', label: '法說 / 財報', color: TOKENS.cta },
  { code: 'dividend', label: '除權息', color: '#7C9A85' },
  { code: 'policy', label: '央行 / 政策', color: '#3D5A6C' },
  { code: 'industry', label: '產業事件', color: '#A87C5A' },
  { code: 'institution', label: '法人動向', color: '#5C6B5E' },
  { code: 'unlock', label: '解禁 / 增減資', color: '#8C7A6B' },
  { code: 'signal', label: 'AI 偵測', color: '#C44536' },
  { code: 'news', label: '文字新聞', color: '#9B9B9B' },
]

export const CANONICAL_INFORMATION_TIMELINE_LANES = INFORMATION_TIMELINE_LANES

// V2 PR 7 (2026-06-01) news timeline range:
// NEWS-PAGE-SPEC §3.1 says fixed 9-day editorial window (-1 to +7) as
// the visual DNA (lane grid, NOW radar, fixed cell widths). User decision
// 2026-06-01 = hybrid · 9-day default + expand toggle for longer windows.
// `editorial-9d` is the new default; week/month/quarter/all kept as
// opt-in expansions for users who want longer cadence visibility.
export const TIMELINE_RANGE = { past: -1, future: 7 }

export const DEFAULT_TIMELINE_WINDOW = 'editorial-9d'

export const TIMELINE_WINDOW_OPTIONS = Object.freeze([
  Object.freeze({ key: 'editorial-9d', label: '九日視野', past: -1, future: 7 }),
  Object.freeze({ key: 'week', label: '近一週', past: -3, future: 7 }),
  Object.freeze({ key: 'month', label: '近一個月', past: -3, future: 30 }),
  Object.freeze({ key: 'quarter', label: '近一季', past: -3, future: 90 }),
  Object.freeze({ key: 'all', label: '不限日期', past: null, future: null }),
])

/**
 * @param {unknown} value
 */
export function normalizeTimelineWindow(value) {
  const key = String(value || '').trim()
  return TIMELINE_WINDOW_OPTIONS.some((option) => option.key === key)
    ? key
    : DEFAULT_TIMELINE_WINDOW
}

/**
 * @param {unknown} value
 */
export function getTimelineWindowMeta(value) {
  const key = normalizeTimelineWindow(value)
  return (
    TIMELINE_WINDOW_OPTIONS.find((option) => option.key === key) ||
    TIMELINE_WINDOW_OPTIONS.find((option) => option.key === DEFAULT_TIMELINE_WINDOW)
  )
}

export const FILTER_DEFAULTS = {
  source: '全部來源',
  impact: '全部影響',
  ticker: '全部持股',
}

const TIMELINE_LANE_ALIASES = {
  'ex-dividend': 'dividend',
  dividend: 'dividend',
  'shareholding-meeting': 'earnings',
  strategic: 'industry',
  macro: 'policy',
  market: 'institution',
  technical: 'signal',
  informational: 'news',
  information: 'news',
  supply: 'industry',
  holding: 'industry',
  risk: 'signal',
  other: 'news',
}

const EXPLICIT_TIMEZONE_RE = /(?:[zZ]|[+-]\d{2}:?\d{2})$|\b(?:GMT|UTC)\b/

function hasExplicitTimezone(value) {
  return EXPLICIT_TIMEZONE_RE.test(String(value || '').trim())
}

/**
 * Parse a digit-only token that has already been produced by a date/time regex or the canonical
 * YYYY-MM-DD formatter. This is deliberate syntax parsing, not nullable data extraction.
 *
 * @param {string} value
 */
function parseVerifiedIntegerToken(value) {
  return Number.parseInt(value, 10)
}

/**
 * @param {{ sourceFilter?: string, impactFilter?: string, tickerFilter?: string }} args
 */
export function countActiveFilters({
  sourceFilter = FILTER_DEFAULTS.source,
  impactFilter = FILTER_DEFAULTS.impact,
  tickerFilter = FILTER_DEFAULTS.ticker,
}) {
  let count = 0
  if (sourceFilter !== FILTER_DEFAULTS.source) count += 1
  if (impactFilter !== FILTER_DEFAULTS.impact) count += 1
  if (tickerFilter !== FILTER_DEFAULTS.ticker) count += 1
  return count
}

/**
 * @param {{ sourceFilter?: string, impactFilter?: string, tickerFilter?: string }} args
 */
export function buildActiveFilterSummary({
  sourceFilter = FILTER_DEFAULTS.source,
  impactFilter = FILTER_DEFAULTS.impact,
  tickerFilter = FILTER_DEFAULTS.ticker,
}) {
  const activeFilters = [
    sourceFilter !== FILTER_DEFAULTS.source ? sourceFilter : null,
    impactFilter !== FILTER_DEFAULTS.impact ? impactFilter : null,
    tickerFilter !== FILTER_DEFAULTS.ticker ? tickerFilter : null,
  ].filter(Boolean)

  if (activeFilters.length === 0) {
    return '預設：全部來源 / 全部影響 / 全部持股'
  }

  return activeFilters.join(' · ')
}

export function getTimelineBaseDate() {
  // Anchor "today" to the Asia/Taipei calendar day, NOT browser-local midnight. The timeline is a
  // LOCAL-frame system (parseTimelineDateValue builds `new Date(y, m-1, d, …)` and getTimelineDayLabel
  // uses local setDate), so we keep the local frame but derive y/m/d from the Taipei calendar — a
  // US/Pacific browser near the day boundary otherwise anchors to the wrong day and renders today's
  // Taipei events under 明天/昨天 with an off-by-one day header. Mirrors the EventsTimeline F12 fix
  // (which uses a UTC frame); this module's local frame needs the local-Taipei-midnight form.
  const [y, m, d] = formatTaipeiDate(new Date()).split('-').map(parseVerifiedIntegerToken)
  return new Date(y, m - 1, d)
}

/**
 * Current time-of-day on the Asia/Taipei clock as fractional hours (e.g. 9.5 = 09:30), for the
 * timeline's "now" marker and the event past/upcoming split. Must be Taipei (NOT browser-local
 * getHours()): the day columns are Taipei days and event.time is a Taipei market time, so comparing
 * them against a browser-local "now" would mis-position the marker and wrongly mark a Taipei-morning
 * event as already past for a user in a western timezone (Codex R1, resolving the Qwen disagreement).
 * @param {Date} [date]
 * @returns {number}
 */
export function getTaipeiTimelineNowTime(date = new Date()) {
  const clock = getTaipeiClock(date)
  return clock.hour + clock.minute / 60
}

/**
 * @param {unknown} value
 */
export function parseTimelineDateValue(value) {
  if (!value) return null
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value
  const raw = String(value || '').trim()
  if (!raw || /q\d|持續|未定|待定/i.test(raw)) return null

  const normalized = raw.replace(/[./]/g, '-')
  if (hasExplicitTimezone(raw)) {
    const parsed = new Date(raw)
    if (!Number.isNaN(parsed.getTime())) {
      const [taipeiYear, taipeiMonth, taipeiDay] = formatTaipeiDate(parsed)
        .split('-')
        .map(parseVerifiedIntegerToken)
      const taipeiClock = getTaipeiClock(parsed)
      return new Date(taipeiYear, taipeiMonth - 1, taipeiDay, taipeiClock.hour, taipeiClock.minute)
    }
  }

  const dateMatch = normalized.match(/(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (dateMatch) {
    const [, y, m, d] = dateMatch
    const timeMatch = normalized.match(/(\d{1,2}):(\d{2})/)
    return new Date(
      parseVerifiedIntegerToken(y),
      parseVerifiedIntegerToken(m) - 1,
      parseVerifiedIntegerToken(d),
      timeMatch ? parseVerifiedIntegerToken(timeMatch[1]) : 9,
      timeMatch ? parseVerifiedIntegerToken(timeMatch[2]) : 0
    )
  }

  const parsed = new Date(raw)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

/**
 * @param {any} [event]
 */
export function parseTimelineDate(event = {}) {
  const candidates = [
    event.date,
    event.eventDate,
    event.trackingStart,
    event.exitDate,
    event.publishedAt,
    event.pubDate,
    event.updatedAt,
  ]
  for (const candidate of candidates) {
    const parsed = parseTimelineDateValue(candidate)
    if (parsed) return parsed
  }
  return null
}

/**
 * Audit Phase 3B R4 (Codex R2 P1 + Codex Phase 3 finding 4) — pre-R4
 * `parseTimelineTime` synthesized fake timestamps for date-only events:
 * `09:00`, `9 + index * 0.7`, etc. The UI then displayed these as
 * precise event times and the sort defeated downstream "unknown last"
 * logic because the unknown event already had `time: 9`. Now returns
 * `null` when no explicit/parsible time exists; UI renders `--:--`
 * via `formatTimelineTime(null)` and sort uses `eventTimeSortKey`
 * to push null-time events to end of bucket.
 *
 * @param {any} [event]
 * @param {Date | null} [parsedDate]
 * @param {number} [_index]
 */
// eslint-disable-next-line no-unused-vars -- reason: index kept for caller-call-site stability after API contract narrowed.
export function parseTimelineTime(event = {}, parsedDate = null, _index = 0) {
  if (Number.isFinite(event?.time)) return Math.max(0, Math.min(23.99, event.time))
  if (Number.isFinite(event?.timeOfDay)) return Math.max(0, Math.min(23.99, event.timeOfDay))

  const candidates = [
    event?.time,
    event?.date,
    event?.eventDate,
    event?.publishedAt,
    event?.pubDate,
  ]
  for (const candidate of candidates) {
    if (!candidate) continue
    const raw = String(candidate || '').trim()
    const timeMatch = raw.match(/(\d{1,2}):(\d{2})/)
    if (!timeMatch) continue
    if (hasExplicitTimezone(raw)) {
      const parsed = new Date(raw)
      if (!Number.isNaN(parsed.getTime())) {
        const taipeiClock = getTaipeiClock(parsed)
        return taipeiClock.hour + taipeiClock.minute / 60
      }
    }
    return parseVerifiedIntegerToken(timeMatch[1]) + parseVerifiedIntegerToken(timeMatch[2]) / 60
  }

  // Audit Phase 3B R4 — only honour `parsedDate.getHours()` when the
  // original source string actually carried time information (HH:MM
  // matched above, OR an ISO datetime with `T`). A plain `YYYY-MM-DD`
  // parses to midnight UTC which converts to a non-zero hour in some
  // timezones (e.g. 08:00 Asia/Taipei) — that's not a real timestamp,
  // it's a TZ artifact. Returning null here preserves the
  // "unknown time" semantic.
  return null
}

// Audit Phase 3B R4 (Codex R2) — sort key helper lives in the lib
// module so `buildTimelineEvents` (which normalizes raw events before
// any view sees them) can use the same "unknown last" semantics as
// the React view comparators.
export function eventTimeSortKey(event) {
  return event?.time ?? Infinity
}

/**
 * @param {number | null | undefined} value
 */
export function formatTimelineTime(value) {
  if (!Number.isFinite(value)) return '--:--'
  const hour = Math.floor(value)
  const minute = Math.round((value - hour) * 60)
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/**
 * @param {number} offset
 * @param {Date} [baseDate]
 */
export function getTimelineDayLabel(offset, baseDate = getTimelineBaseDate()) {
  const date = new Date(baseDate)
  date.setDate(baseDate.getDate() + offset)
  const weekday = ['日', '一', '二', '三', '四', '五', '六'][date.getDay()]
  const md = `${date.getMonth() + 1}/${String(date.getDate()).padStart(2, '0')}`
  if (offset === -1) return { md, weekday, relative: '昨日' }
  if (offset === -2) return { md, weekday, relative: '前天' }
  if (offset === 0) return { md, weekday, relative: '今天' }
  if (offset === 1) return { md, weekday, relative: '明天' }
  return { md, weekday, relative: offset > 0 ? `+${offset}d` : `${offset}d` }
}

/**
 * @param {any} [event]
 */
export function normalizeTimelineStockCodes(event = {}) {
  const source = []
  if (event.code) source.push(event.code)
  if (event.ticker) source.push(event.ticker)
  if (event.stockCode) source.push(event.stockCode)
  if (Array.isArray(event.stockCodes)) source.push(...event.stockCodes)
  if (Array.isArray(event.stocks)) source.push(...event.stocks)
  if (Array.isArray(event.relatedStocks)) source.push(...event.relatedStocks)
  return [
    ...new Set(
      source
        .map((stock) =>
          // SWEEP-14 (#27, R2): include nested `stockCode` for 3-way parity with
          // todayPriorityRanking.extractCode and newsPanelHelpers.extractAllStockCodesForPriority.
          // Without it a `{ stockCode }` nested entry classified as a holding in the priority ranker
          // but was dropped from the News timeline — a "priority says news exists, News page can't show
          // it" split. Now all three canonical extractors agree.
          typeof stock === 'string'
            ? stock
            : stock?.code || stock?.stockCode || stock?.ticker || stock?.id || ''
        )
        .map((code) => String(code || '').trim())
        .filter(Boolean)
    ),
  ]
}

/**
 * @param {unknown} value
 */
export function normalizeTimelineHoldingCode(value) {
  /** @type {unknown} */
  let raw = ''
  if (typeof value === 'string' || typeof value === 'number') {
    raw = value
  } else if (value && typeof value === 'object') {
    const item =
      /** @type {{ code?: unknown, ticker?: unknown, stockCode?: unknown, id?: unknown }} */ (value)
    raw = item.code || item.ticker || item.stockCode || item.id || ''
  }
  const text = String(raw || '')
    .trim()
    .toUpperCase()
  if (!text) return ''
  return text.match(/\d{4,6}[A-Z]?L?/i)?.[0]?.toUpperCase() || text
}

/**
 * @param {unknown} values
 */
export function normalizeTimelineHoldingCodeSet(values) {
  const source = values instanceof Set ? Array.from(values) : Array.isArray(values) ? values : []
  return new Set(source.map(normalizeTimelineHoldingCode).filter(Boolean))
}

/**
 * @param {string} code
 */
export function getLaneMeta(code) {
  const normalized = normalizeTimelineLaneCode(code) || 'news'
  const found = INFORMATION_TIMELINE_LANES.find((lane) => lane.code === normalized)
  if (found) return found
  return {
    code: normalized,
    label: getEventTypeLabel(normalized),
    color: TOKENS.iron,
  }
}

/**
 * @param {unknown} code
 */
export function normalizeTimelineLaneCode(code) {
  const raw = String(code || '').trim()
  if (!raw) return null
  if (TIMELINE_LANE_ALIASES[raw]) return TIMELINE_LANE_ALIASES[raw]
  if (INFORMATION_TIMELINE_LANES.some((lane) => lane.code === raw)) return raw
  return null
}

/**
 * @param {any} [event]
 */
export function resolveTimelineLaneCode(event = {}) {
  return (
    normalizeTimelineLaneCode(event.lane) ||
    normalizeTimelineLaneCode(event.laneCode) ||
    normalizeTimelineLaneCode(event.eventType) ||
    normalizeTimelineLaneCode(event.type) ||
    normalizeTimelineLaneCode(inferEventType(event)) ||
    'news'
  )
}

/**
 * @param {any} [event]
 * @param {number} [index]
 * @param {Date} [baseDate]
 */
export function normalizeTimelineEvent(event = {}, index = 0, baseDate = getTimelineBaseDate()) {
  const parsedDate = parseTimelineDate(event)
  const explicitOffset = toNullableNumber(event?.dayOffset)
  if (!parsedDate && explicitOffset == null) return null

  const eventDate =
    parsedDate ||
    (() => {
      const date = new Date(baseDate)
      date.setDate(baseDate.getDate() + (explicitOffset ?? 0))
      return date
    })()
  const dayOffset =
    explicitOffset ??
    Math.round(
      (new Date(eventDate.getFullYear(), eventDate.getMonth(), eventDate.getDate()).getTime() -
        baseDate.getTime()) /
        86400000
    )
  const laneCode = resolveTimelineLaneCode(event)
  const lane = getLaneMeta(laneCode)
  const stockCodes = normalizeTimelineStockCodes(event)
  const title = event.title || event.label || '未命名事件'
  const source = event.source || event.provider || '事件資料'
  // Only text that adds something counts: not a generated sentence, not the source name, and not the
  // title once more.
  const detail =
    [
      event.detail,
      event.description,
      event.sub,
      event.context,
      event.predReason === source ? '' : event.predReason,
      event.summary,
    ]
      .map(readNewsSummary)
      .find((text) => text && !String(title).trim().endsWith(text)) || ''

  return {
    id: event.id || `${laneCode}-${event.title || event.label || index}-${dayOffset}`,
    raw: event,
    lane,
    laneCode,
    dayOffset,
    time: parseTimelineTime(event, eventDate, index),
    date: eventDate,
    title,
    source,
    detail,
    stockCodes,
    marketContext: event.marketContext === true,
    genericSystemEvent: isGenericSystemEvent(event),
    impact:
      event.impact === 'high' ||
      event.urgency === 'high' ||
      event.pred === 'down' ||
      event.predictionMeta?.impact === 'high'
        ? 'high'
        : 'normal',
    status: event.status || '',
  }
}

/**
 * Sources whose stockless events are genuinely market-wide (per
 * api/event-calendar.js generators). An untagged corporate news from
 * `finmind-news` / `vm-news-feed` should NOT be treated as public market.
 *
 * Per Codex Round 4 challenge in 2026-05-10 audit: empty stockCodes alone
 * is too weak a signal — explicit allowlist closes the false-positive door.
 */
const PUBLIC_MARKET_SOURCES = Object.freeze(
  new Set([
    'auto-calendar', // FOMC / 財報季 / 月營收 / 除權息旺季
    'dgbas-calendar', // GDP / CPI / 經濟預測
    'cbc-calendar', // 央行理監事 / 外匯存底
    'cbc-news', // 央行新聞稿
    'fsc-rss', // 金管會
    'mof-calendar', // 財政部出口統計
  ])
)

const PUBLIC_MARKET_CATALYST_TYPES = Object.freeze(new Set(['macro']))

/**
 * Public market events (FOMC, 財報季, 月營收, 除權息旺季, 總經 cadence) carry
 * no stock codes because they affect the whole market. They must bypass
 * holding scope filter, otherwise users with pinned holdings never see
 * "下一個 FOMC / 下一個財報季".
 *
 * Discriminator (per Codex Round 4 hardening 2026-05-11):
 *   1. stockCodes is empty (necessary)
 *   2. AND (source in allowlist OR catalystType === 'macro' OR type === 'macro')
 *
 * @param {any} event
 */
export function isPublicMarketEvent(event) {
  if (normalizeTimelineStockCodes(event).length > 0) return false
  if (event?.marketContext === true) return true

  const source = String(event?.source || '')
    .trim()
    .toLowerCase()
  if (PUBLIC_MARKET_SOURCES.has(source)) return true

  const catalystType = String(event?.catalystType || event?.type || '')
    .trim()
    .toLowerCase()
  if (PUBLIC_MARKET_CATALYST_TYPES.has(catalystType)) return true

  return false
}

/**
 * @param {any} [event]
 */
export function isGenericSystemEvent(event = {}) {
  const raw = event?.raw || event
  const source = String(raw?.source || event?.source || '').trim()
  const id = String(raw?.id || event?.id || '').trim()
  return source === 'auto-calendar' && (/^rev-/u.test(id) || /^div-season-/u.test(id))
}

/**
 * @param {any} event
 * @param {Set<string>} holdingSet
 * @param {string} [activeHoldingCode]
 */
function timelineEventMatchesHolding(event, holdingSet, activeHoldingCode = '') {
  const activeCode = normalizeTimelineHoldingCode(activeHoldingCode)
  if (!activeCode && holdingSet.size === 0) return true

  if (isPublicMarketEvent(event)) return true

  const eventCodes = normalizeTimelineHoldingCodeSet(event?.stockCodes || [])
  if (activeCode) return eventCodes.has(activeCode)
  return Array.from(eventCodes).some((code) => holdingSet.has(code))
}

/**
 * @param {{ filteredEvents?: any[], newsEvents?: any[], holdingCodes?: unknown[], activeHoldingCode?: string }} args
 */
export function buildTimelineEvents({
  filteredEvents = [],
  newsEvents = [],
  holdingCodes = [],
  activeHoldingCode = '',
}) {
  const baseDate = getTimelineBaseDate()
  const sourceEvents = filteredEvents.length ? filteredEvents : newsEvents
  const holdingSet = normalizeTimelineHoldingCodeSet(holdingCodes)
  return (Array.isArray(sourceEvents) ? sourceEvents : [])
    .map((event, index) => normalizeTimelineEvent(event, index, baseDate))
    .filter(Boolean)
    .filter((event) => timelineEventMatchesHolding(event, holdingSet, activeHoldingCode))
    .sort((a, b) => a.dayOffset - b.dayOffset || eventTimeSortKey(a) - eventTimeSortKey(b))
}
