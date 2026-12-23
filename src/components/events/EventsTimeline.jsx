// @ts-check
import { createElement as h, useMemo, useState } from 'react'
import { toNullableNumber } from '../../lib/numericUtils.js'
import { C, alpha } from '../../theme.js'
import { Card } from '../common/index.js'
import { getEventTypeLabel, inferEventType } from '../../lib/eventTypeMeta.js'
import {
  normalizeTimelineHoldingCode,
  normalizeTimelineHoldingCodeSet,
} from '../../lib/newsTimelineHelpers.js'
import { formatTaipeiDate } from '../../lib/datetime.js'
import { getEventStockCodes } from '../../lib/eventUtils.js'
import { getEventDateValue } from '../../lib/eventWindows.js'

const WINDOW_DAYS = 30
const TOTAL_DAYS = WINDOW_DAYS * 2
const TIMELINE_STYLE_ID = 'events-timeline-styles'

// Phase 4C F12 (Codex + Qwen 3-way design consensus) — anchor calendar
// dates to UTC midnight so timezone of the browser is irrelevant.
// Pre-F12 used `new Date(...)` then `setHours(0,0,0,0)` which produced
// LOCAL midnight; a US/Pacific user (UTC-7) viewing Taiwan-market events
// saw "tomorrow Taipei" rendered as "today" or vice-versa.
// `ymdToUtcDate('2026-05-22')` always produces UTC 2026-05-22T00:00,
// independent of where the browser is.
/**
 * Parse a strict YYYY-MM-DD string to a UTC-midnight Date. Strict format
 * only — callers should normalize alternate punctuation (e.g. `2026/04/25`)
 * via `ensureDate` before invoking this helper directly.
 * @param {string | null | undefined} ymd — must match `^\d{4}-\d{2}-\d{2}$`
 * @returns {Date | null}
 */
function ymdToUtcDate(ymd) {
  const match = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return null
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  // Phase 6 R2 (Qwen Q6-C2): this rollover check is defensive — when
  // called via `ensureDate(getEventDateValue(event))`, `parseEventCalendarDate`
  // already rejected calendar-impossible dates. But `ymdToUtcDate` is also
  // called directly from `today = ymdToUtcDate(formatTaipeiDate(new Date()))`
  // (line 143) and may have future callers. Keep the check.
  if (
    date.getUTCFullYear() !== Number(match[1]) ||
    date.getUTCMonth() !== Number(match[2]) - 1 ||
    date.getUTCDate() !== Number(match[3])
  ) {
    return null
  }
  return date
}

function ensureDate(value) {
  const raw = String(value || '').trim()
  if (!raw) return null
  const matched = raw.match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/)
  if (!matched) return null
  const ymd = `${matched[1]}-${matched[2].padStart(2, '0')}-${matched[3].padStart(2, '0')}`
  return ymdToUtcDate(ymd)
}

function ensureEventDate(event) {
  return ensureDate(getEventDateValue(event))
}

function diffInDays(target, base) {
  if (!(target instanceof Date) || !(base instanceof Date)) return null
  return Math.round((target.getTime() - base.getTime()) / 86400000)
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function formatShortDate(value) {
  // Phase 4C F12 — accept either a string (raw event.date) or a Date
  // (already-parsed UTC midnight from `ensureDate`). Both produce
  // identical M/D output via UTC getters.
  const date = value instanceof Date ? value : ensureDate(value)
  if (!date || Number.isNaN(date.getTime())) return '--/--'
  // Use UTC getters because `ensureDate` returns UTC midnight.
  // Browser-local getters would shift to "yesterday" for non-Taipei
  // users (e.g. UTC 2026-05-22T00:00 = 2026-05-21 17:00 PDT → getMonth
  // returns 4 instead of 5).
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${month}/${day}`
}

function formatEventLabel(event) {
  return getEventTypeLabel(event?.eventType || inferEventType(event))
}

function buildTooltip(event, daysFromToday, dateLabel) {
  const title = event?.label || event?.title || '未命名事件'
  const stocks = getEventStockCodes(event).join('、')
  const relative =
    daysFromToday === 0
      ? '今天'
      : daysFromToday > 0
        ? `${daysFromToday} 天後`
        : `${Math.abs(daysFromToday)} 天前`

  return [
    title,
    dateLabel,
    relative,
    getEventTypeLabel(event?.eventType || inferEventType(event)),
    stocks,
    event?.detail || event?.sub,
  ]
    .filter(Boolean)
    .join('\n')
}

function resolveEventTone(daysFromToday) {
  if (daysFromToday === 0) {
    return {
      marker: `var(--up, ${C.up})`,
      line: `var(--up, ${C.up})`,
      text: C.text,
      rail: alpha(C.up, '22'),
    }
  }

  if (daysFromToday < 0) {
    return {
      marker: `var(--muted, ${C.textMute})`,
      line: `var(--muted, ${C.textMute})`,
      text: C.textMute,
      rail: alpha(C.textMute, '18'),
    }
  }

  return {
    marker: `var(--positive, ${C.up})`,
    line: `var(--positive, ${C.up})`,
    text: C.text,
    rail: alpha(C.iron, '18'),
  }
}

export function buildTimelineEvents(events, holdingCodes) {
  // Phase 4C F12 — `today` is the Asia/Taipei calendar day, UTC-anchored.
  // `formatTaipeiDate(new Date())` gives the YYYY-MM-DD string for the
  // Taipei calendar, then `ymdToUtcDate` parses it as UTC midnight.
  // This guarantees `diffInDays` between event.date (also UTC midnight
  // via ensureDate) and today produces correct day deltas regardless
  // of where the user's browser is.
  const today = ymdToUtcDate(formatTaipeiDate(new Date()))
  const holdingSet = normalizeTimelineHoldingCodeSet(holdingCodes)

  return (Array.isArray(events) ? events : [])
    .map((event, index) => {
      const date = ensureEventDate(event)
      if (!date) return null

      const daysFromToday = diffInDays(date, today)
      if (!Number.isFinite(daysFromToday)) return null
      if (daysFromToday < -WINDOW_DAYS || daysFromToday > WINDOW_DAYS) return null

      const stockCodes = getEventStockCodes(event)
      const matchesHolding = stockCodes.some((stockCode) => {
        const matchedCode = normalizeTimelineHoldingCode(stockCode)
        return matchedCode && holdingSet.has(matchedCode)
      })
      const isImportant = Boolean(event?.urgent || event?.isUrgent || matchesHolding)
      const position = clamp(((daysFromToday + WINDOW_DAYS) / TOTAL_DAYS) * 100, 0, 100)
      const lane = index % 2 === 0 ? 'top' : 'bottom'
      const dateLabel = formatShortDate(date)

      return {
        ...event,
        daysFromToday,
        dateLabel,
        formattedLabel: formatEventLabel(event),
        fullLabel: event?.label || event?.title || '未命名事件',
        matchesHolding,
        isImportant,
        position,
        lane,
        tooltip: buildTooltip(event, daysFromToday, dateLabel),
        tone: resolveEventTone(daysFromToday),
      }
    })
    .filter(Boolean)
    .sort((a, b) => {
      if (a.daysFromToday !== b.daysFromToday) return a.daysFromToday - b.daysFromToday
      if (a.isImportant !== b.isImportant) return a.isImportant ? -1 : 1
      return a.fullLabel.localeCompare(b.fullLabel, 'zh-Hant')
    })
    .map((event, index) => ({
      ...event,
      lane: index % 2 === 0 ? 'top' : 'bottom',
    }))
}

export function buildTimelineGroups(timelineEvents) {
  const buckets = new Map()

  for (const event of Array.isArray(timelineEvents) ? timelineEvents : []) {
    const key = `${event.position.toFixed(2)}:${event.dateLabel}`
    const current = buckets.get(key) || []
    current.push(event)
    buckets.set(key, current)
  }

  return Array.from(buckets.values())
    .map((eventsAtPosition) => {
      const primary = eventsAtPosition[0]
      if (eventsAtPosition.length === 1) return primary

      const isImportant = eventsAtPosition.some((event) => event.isImportant)
      const matchesHolding = eventsAtPosition.some((event) => event.matchesHolding)
      const fullLabel = `${eventsAtPosition.length} events · ${primary.dateLabel}`

      return {
        ...primary,
        key: `group-${primary.position.toFixed(2)}-${primary.dateLabel}`,
        isGroup: true,
        groupedEvents: eventsAtPosition,
        formattedLabel: `${eventsAtPosition.length} events`,
        fullLabel,
        isImportant,
        matchesHolding,
        tooltip: eventsAtPosition
          .map((event) => `${event.fullLabel} · ${event.formattedLabel}`)
          .join('\n'),
      }
    })
    .map((event, index) => ({
      ...event,
      lane: index % 2 === 0 ? 'top' : 'bottom',
    }))
}

function TimelineMarker({ event, onHover, onLeave, onClick }) {
  const markerSize = event.isImportant ? 18 : 12

  return h(
    'button',
    {
      key: event.key || `${event.date}-${event.fullLabel}`,
      type: 'button',
      className: `events-timeline__marker events-timeline__marker--${event.lane}`,
      title: event.tooltip,
      'aria-label': event.fullLabel,
      onMouseEnter: () => onHover(event),
      onMouseLeave: onLeave,
      onFocus: () => onHover(event),
      onBlur: onLeave,
      onClick: () => onClick(event),
      style: {
        left: `${event.position}%`,
        '--marker-size': `${markerSize}px`,
        '--marker-color': event.tone.marker,
        '--marker-rail': event.tone.rail,
        '--marker-text': event.tone.text,
      },
    },
    h('span', {
      className: 'events-timeline__dot',
      style: {
        borderWidth: event.daysFromToday === 0 ? 3 : event.isImportant ? 2.5 : 2,
      },
    }),
    h(
      'span',
      {
        className: 'events-timeline__label events-timeline__label--truncate',
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: event.isImportant ? 700 : 500,
        },
      },
      h('span', { className: 'events-timeline__label-type' }, event.formattedLabel),
      h(
        'span',
        { className: 'events-timeline__label-date' },
        `${event.dateLabel}${event.matchesHolding ? ' · 持股' : ''}`
      )
    )
  )
}

function EmptyTimelineState({ eventCount = 0, loading = false }) {
  const hasEvents = eventCount > 0

  return h(
    Card,
    {
      style: {
        marginBottom: 8,
        padding: '16px 16px 16px',
        background: alpha(C.iron, '08'),
        border: `1px solid ${C.borderSub}`,
      },
    },
    h(
      'div',
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      { style: { fontSize: 12, fontWeight: 600, color: C.text, marginBottom: 4 } },
      hasEvents
        ? `事件清單仍有 ${eventCount} 件待查看`
        : loading
          ? '事件載入中'
          : '清單裡沒有接下來 30 天的事件'
    ),
    h(
      'div',
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      { style: { fontSize: 12, color: C.textSec, lineHeight: 1.7 } },
      hasEvents
        ? '這些事件落在時間軸 30 天視窗之外；下方清單仍會顯示完整事件卡。'
        : loading
          ? '正在同步行事曆與公告資料，完成後會更新時間軸與事件清單。'
          : '清單仍保留完整事件紀錄；時間軸只顯示今天前後 30 天內的重點視窗。'
    )
  )
}

export function EventsTimeline({ events = [], summaryCount, holdingCodes = [], loading = false }) {
  const [hoveredEvent, setHoveredEvent] = useState(null)
  const [expandedGroupKey, setExpandedGroupKey] = useState('')

  const timelineEvents = useMemo(
    () => buildTimelineEvents(events, holdingCodes),
    [events, holdingCodes]
  )
  const timelineGroups = useMemo(() => buildTimelineGroups(timelineEvents), [timelineEvents])
  const expandedGroup = timelineGroups.find(
    (event) =>
      event.isGroup && (event.key || `${event.date}-${event.fullLabel}`) === expandedGroupKey
  )

  const handleMarkerClick = (event) => {
    if (!event?.isGroup) {
      setHoveredEvent(event)
      setExpandedGroupKey('')
      return
    }

    const key = event.key || `${event.date}-${event.fullLabel}`
    setExpandedGroupKey((current) => (current === key ? '' : key))
    setHoveredEvent(event)
  }

  if (timelineGroups.length === 0) {
    const eventCount =
      toNullableNumber(summaryCount) != null
        ? Math.max(0, Number(summaryCount))
        : (Array.isArray(events) ? events : []).length
    return h(EmptyTimelineState, { eventCount, loading })
  }

  return h(
    Card,
    {
      variant: 'secondary',
      style: {
        marginBottom: 8,
        padding: '16px 16px 12px',
        overflow: 'hidden',
      },
    },
    h(
      'style',
      { id: TIMELINE_STYLE_ID },
      `
.events-timeline{position:relative}
.events-timeline__details{margin:0}
.events-timeline__summary{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap;cursor:pointer;list-style:none}
.events-timeline__summary::-webkit-details-marker{display:none}
.events-timeline__summary::after{content:"展開";font-size:11px;font-weight:700;color:${C.textMute};border:1px solid ${C.borderSub};border-radius:8px;padding:4px 8px;background:${alpha(C.bg, '88')}}
.events-timeline__details[open] .events-timeline__summary::after{content:"收合"}
.events-timeline__header{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap}
.events-timeline__title{font-size:12px;font-weight:700;color:${C.text};letter-spacing:.04em}
.events-timeline__sub{font-size:12px;color:${C.textSec};margin-top:3px;line-height:1.6}
.events-timeline__legend{display:flex;gap:8px;flex-wrap:wrap;font-size:11px;color:${C.textMute}}
.events-timeline__legend-item{display:inline-flex;align-items:center;gap:4px}
.events-timeline__legend-dot{width:8px;height:8px;border-radius:999px;display:inline-block}
.events-timeline__desktop{position:relative;height:180px;margin-top:14px}
.events-timeline__axis{position:absolute;left:0;right:0;top:50%;height:3px;transform:translateY(-50%);background:${alpha(C.iron, '40')};border-radius:999px;box-shadow:inset 0 0 0 1px ${alpha(C.borderStrong, '25')}}
.events-timeline__tick{position:absolute;top:50%;width:1px;height:18px;transform:translate(-50%,-50%);background:${alpha(C.borderStrong, '60')}}
.events-timeline__tick--today{width:4px;height:34px;background:var(--up, ${C.up});border-radius:999px}
.events-timeline__tick-label{position:absolute;top:calc(50% + 18px);transform:translateX(-50%);font-size:11px;color:${C.textMute};white-space:nowrap}
.events-timeline__tick-label--today{color:var(--up, ${C.up});font-weight:700}
.events-timeline__marker{position:absolute;left:0;transform:translateX(-50%);display:inline-flex;flex-direction:column;align-items:center;justify-content:center;min-width:44px;min-height:44px;max-width:132px;border:none;border-radius:14px;background:transparent;padding:4px;cursor:pointer;text-align:center;color:var(--marker-text)}
.events-timeline__marker--top{top:18px}
.events-timeline__marker--bottom{bottom:20px}
.events-timeline__marker--top .events-timeline__label{margin-top:8px}
.events-timeline__marker--bottom .events-timeline__label{margin-bottom:8px;display:block}
.events-timeline__marker--bottom .events-timeline__dot{order:2}
.events-timeline__marker:focus-visible .events-timeline__dot,.events-timeline__marker:hover .events-timeline__dot{transform:scale(1.08);box-shadow:0 0 0 5px ${alpha(C.ink, '10')}}
.events-timeline__dot{display:block;width:var(--marker-size);height:var(--marker-size);border-radius:999px;background:${C.bg};border-style:solid;border-color:var(--marker-color);margin:0 auto;box-shadow:0 8px 18px var(--marker-rail);transition:transform .15s ease, box-shadow .15s ease}
.events-timeline__label{display:block;font-size:12px;line-height:1.45;color:var(--marker-text)}
.events-timeline__label--truncate{max-width:80px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.events-timeline__label-type{display:block;color:${C.text};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.events-timeline__label-date{display:block;color:${C.textMute};font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.events-timeline__tooltip{margin-top:12px;padding:8px 12px;border-radius:10px;background:${alpha(C.bg, '96')};border:1px solid ${C.borderSub};font-size:12px;color:${C.textSec};line-height:1.7}
.events-timeline__tooltip-title{font-size:11px;font-weight:700;color:${C.text}}
.events-timeline__tooltip-meta{color:${C.textMute};margin-top:2px}
.events-timeline__expanded-list{margin-top:12px;display:grid;gap:6px;padding:10px 12px;border-radius:12px;border:1px solid ${C.borderSub};background:${alpha(C.bg, '92')}}
.events-timeline__expanded-title{font-size:11px;font-weight:700;color:${C.text};letter-spacing:.04em}
.events-timeline__expanded-item{display:flex;justify-content:space-between;gap:10px;font-size:12px;color:${C.textSec};line-height:1.5}
.events-timeline__expanded-meta{color:${C.textMute};white-space:nowrap}
.events-timeline__mobile{display:none;margin-top:12px}
.events-timeline__mobile-list{display:grid;gap:8px}
.events-timeline__mobile-item{display:grid;grid-template-columns:18px 1fr;gap:12px;align-items:start;width:100%;min-height:44px;padding:12px 0;border:none;background:transparent;text-align:left;cursor:pointer}
.events-timeline__mobile-line{position:relative;width:18px;height:100%}
.events-timeline__mobile-line::before{content:"";position:absolute;left:8px;top:-12px;bottom:-12px;width:2px;background:${alpha(C.borderStrong, '24')};border-radius:999px}
.events-timeline__mobile-dot{position:absolute;left:0;top:6px;width:18px;height:18px;border-radius:999px;background:${C.bg};border:2px solid var(--marker-color)}
.events-timeline__mobile-title{font-size:11px;color:${C.text};line-height:1.5}
.events-timeline__mobile-date{font-size:11px;color:${C.textMute};margin-top:2px}
@media (max-width: 767px){
  .events-timeline__desktop{display:none}
  .events-timeline__mobile{display:block}
}
      `
    ),
    h(
      'details',
      { className: 'events-timeline events-timeline__details', 'data-testid': 'events-timeline' },
      h(
        'summary',
        { className: 'events-timeline__header events-timeline__summary' },
        h(
          'div',
          null,
          h('div', { className: 'events-timeline__title' }, '事件時間軸'),
          h(
            'div',
            { className: 'events-timeline__sub' },
            '過去 30 天在左，未來 30 天在右；粗點代表緊急事件或目前持股相關事件。'
          )
        ),
        h(
          'div',
          { className: 'events-timeline__legend' },
          h(
            'span',
            { className: 'events-timeline__legend-item' },
            h('span', {
              className: 'events-timeline__legend-dot',
              style: { background: `var(--muted, ${C.textMute})` },
            }),
            '過去'
          ),
          h(
            'span',
            { className: 'events-timeline__legend-item' },
            h('span', {
              className: 'events-timeline__legend-dot',
              style: { background: `var(--up, ${C.up})` },
            }),
            '今天'
          ),
          h(
            'span',
            { className: 'events-timeline__legend-item' },
            h('span', {
              className: 'events-timeline__legend-dot',
              style: { background: `var(--positive, ${C.up})` },
            }),
            '未來'
          )
        )
      ),
      h(
        'div',
        { className: 'events-timeline__desktop' },
        h('div', { className: 'events-timeline__axis' }),
        [
          { left: 0, label: '過去 30 天' },
          { left: 50, label: '今天', today: true },
          { left: 100, label: '未來 30 天' },
        ].map((tick) =>
          h(
            'div',
            {
              key: tick.label,
              className: `events-timeline__tick${tick.today ? ' events-timeline__tick--today' : ''}`,
              style: { left: `${tick.left}%` },
            },
            h(
              'span',
              {
                className: `events-timeline__tick-label${tick.today ? ' events-timeline__tick-label--today' : ''}`,
              },
              tick.label
            )
          )
        ),
        timelineGroups.map((event) =>
          h(TimelineMarker, {
            key: event.key || `${event.date}-${event.fullLabel}-${event.position}`,
            event,
            onHover: setHoveredEvent,
            onLeave: () => setHoveredEvent(null),
            onClick: handleMarkerClick,
          })
        )
      ),
      expandedGroup &&
        h(
          'div',
          {
            className: 'events-timeline__expanded-list',
            'data-testid': 'events-timeline-expanded-list',
          },
          h('div', { className: 'events-timeline__expanded-title' }, expandedGroup.fullLabel),
          expandedGroup.groupedEvents.map((event) =>
            h(
              'div',
              {
                key: `${event.date}-${event.fullLabel}-expanded`,
                className: 'events-timeline__expanded-item',
              },
              h('span', null, event.fullLabel),
              h('span', { className: 'events-timeline__expanded-meta' }, event.formattedLabel)
            )
          )
        ),
      h(
        'div',
        { className: 'events-timeline__mobile' },
        h(
          'div',
          { className: 'events-timeline__mobile-list' },
          timelineGroups.map((event) =>
            h(
              'button',
              {
                key: `${event.key || `${event.date}-${event.fullLabel}`}-mobile`,
                type: 'button',
                className: 'events-timeline__mobile-item',
                title: event.tooltip,
                'aria-label': event.fullLabel,
                onClick: () => handleMarkerClick(event),
                onFocus: () => setHoveredEvent(event),
                onBlur: () => setHoveredEvent(null),
              },
              h(
                'div',
                {
                  className: 'events-timeline__mobile-line',
                  style: { '--marker-color': event.tone.marker },
                },
                h('span', { className: 'events-timeline__mobile-dot' })
              ),
              h(
                'div',
                null,
                h(
                  'div',
                  {
                    className: 'events-timeline__mobile-title',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    style: { fontWeight: event.isImportant ? 700 : 500 },
                  },
                  event.formattedLabel
                ),
                h(
                  'div',
                  { className: 'events-timeline__mobile-date' },
                  `${event.dateLabel} · ${event.daysFromToday === 0 ? '今天' : event.daysFromToday > 0 ? `${event.daysFromToday} 天後` : `${Math.abs(event.daysFromToday)} 天前`}${event.matchesHolding ? ' · 持股' : ''}`
                )
              )
            )
          )
        )
      ),
      hoveredEvent &&
        h(
          'div',
          { className: 'events-timeline__tooltip' },
          h('div', { className: 'events-timeline__tooltip-title' }, hoveredEvent.fullLabel),
          h(
            'div',
            { className: 'events-timeline__tooltip-meta' },
            `${hoveredEvent.date} · ${hoveredEvent.formattedLabel}${hoveredEvent.matchesHolding ? ' · 目前持股' : ''}`
          ),
          h(
            'div',
            null,
            hoveredEvent.detail ||
              hoveredEvent.sub ||
              hoveredEvent.tooltip.split('\n').slice(2).join(' · ')
          )
        )
    )
  )
}
