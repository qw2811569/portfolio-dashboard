// @ts-check
import { createElement as h } from 'react'
import { TOKENS, alpha } from '../../theme.js'
import { getDailyPromptEventId } from '../../lib/dailyPromptEventSelector.js'
import { booleanSortKey, toNullableNumber } from '../../lib/numericUtils.js'
import {
  CANONICAL_INFORMATION_TIMELINE_LANES,
  DEFAULT_TIMELINE_WINDOW,
  TIMELINE_RANGE,
  getTimelineBaseDate,
  getTimelineDayLabel,
  getTaipeiTimelineNowTime,
  formatTimelineTime,
} from '../../lib/newsTimelineHelpers.js'
import { TimelineEventCard } from './NewsTimelineControls.jsx'

function shouldCollapseTimelineDays(timelineWindow) {
  return timelineWindow === 'quarter' || timelineWindow === 'all'
}

function buildTimelineDays(
  events = [],
  timelineRange = TIMELINE_RANGE,
  timelineWindow = DEFAULT_TIMELINE_WINDOW
) {
  if (shouldCollapseTimelineDays(timelineWindow)) {
    return [
      ...new Set([
        0,
        ...(Array.isArray(events) ? events : [])
          .map((event) => toNullableNumber(event?.dayOffset))
          .filter((offset) => offset != null),
      ]),
    ].sort((a, b) => a - b)
  }

  if (Number.isFinite(timelineRange?.past) && Number.isFinite(timelineRange?.future)) {
    const days = []
    for (let d = timelineRange.past; d <= timelineRange.future; d += 1) days.push(d)
    return days
  }

  const offsets = (Array.isArray(events) ? events : [])
    .map((event) => toNullableNumber(event?.dayOffset))
    .filter((offset) => offset != null)
  const min = Math.min(0, ...offsets)
  const max = Math.max(0, ...offsets)
  const days = []
  for (let d = min; d <= max; d += 1) days.push(d)
  return days
}

// Audit Phase 3B R4 (Codex R2) — shared sort key now lives in
// `newsTimelineHelpers.js` so both `buildTimelineEvents` (production
// normalizer) and the React view comparators use the same "unknown
// time sorts last" semantics. Re-export keeps test imports stable.
import { eventTimeSortKey } from '../../lib/newsTimelineHelpers.js'
export { eventTimeSortKey }

function getVisibleEvents(events = [], activeLane = 'all') {
  return (Array.isArray(events) ? events : [])
    .filter((event) => activeLane === 'all' || event.laneCode === activeLane)
    .sort(
      (a, b) =>
        a.dayOffset - b.dayOffset ||
        booleanSortKey(a.genericSystemEvent) - booleanSortKey(b.genericSystemEvent) ||
        eventTimeSortKey(a) - eventTimeSortKey(b)
    )
}

function buildEventCellIndex(events = []) {
  const index = new Map()
  for (const event of Array.isArray(events) ? events : []) {
    const key = `${event.laneCode}:${event.dayOffset}`
    const rows = index.get(key) || []
    rows.push(event)
    index.set(key, rows)
  }
  // Global sort orders by dayOffset → genericSystemEvent → time, but events
  // from different lanes can interleave, so each (lane, day) bucket needs a
  // local sort to guarantee generic events stack to the bottom of every cell.
  for (const rows of index.values()) {
    rows.sort(
      (a, b) =>
        booleanSortKey(a.genericSystemEvent) - booleanSortKey(b.genericSystemEvent) ||
        eventTimeSortKey(a) - eventTimeSortKey(b)
    )
  }
  return index
}

/**
 * Desktop timeline view (windowed day grid · lane rows · now-line indicator)
 * @param {{ events: any[], activeLane: string, timelineRange?: { past: number | null, future: number | null }, timelineWindow?: string, promptIncludedEventIds?: Set<string>, onOpenEvent: (event: any, trigger?: HTMLElement) => void }} props
 */
export function InformationTimelineDesktop({
  events,
  activeLane,
  timelineRange = TIMELINE_RANGE,
  timelineWindow = DEFAULT_TIMELINE_WINDOW,
  promptIncludedEventIds = new Set(),
  onOpenEvent,
}) {
  const baseDate = getTimelineBaseDate()
  const visibleEvents = getVisibleEvents(events, activeLane)
  const days = buildTimelineDays(visibleEvents, timelineRange, timelineWindow)
  const eventsByCell = buildEventCellIndex(visibleEvents)
  const visibleLanes = CANONICAL_INFORMATION_TIMELINE_LANES.filter(
    (lane) => activeLane === 'all' || activeLane === lane.code
  )
  const dayCol = 140
  const labelCol = 120
  // Taipei time-of-day (not browser-local) so the "now" marker lines up with the Taipei day columns.
  const nowTime = getTaipeiTimelineNowTime()
  const todayIndex = Math.max(0, days.indexOf(0))
  const nowLeft = labelCol + dayCol * todayIndex + (nowTime / 24) * dayCol

  return h(
    'div',
    {
      className: 'information-timeline-desktop fade-up',
      'data-testid': 'information-timeline-desktop',
      style: {
        marginTop: 8,
        paddingBottom: 20,
        overflowX: 'auto',
      },
    },
    h(
      'div',
      {
        style: {
          minWidth: labelCol + dayCol * days.length,
        },
      },
      h(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: `${labelCol}px repeat(${days.length}, ${dayCol}px)`,
            alignItems: 'end',
          },
        },
        h('div', null),
        ...days.map((offset) => {
          const label = getTimelineDayLabel(offset, baseDate)
          const isToday = offset === 0
          return h(
            'div',
            {
              key: offset,
              className: `information-timeline-day-header fade-up${isToday ? ' is-today' : ''}`,
              'data-day-offset': String(offset),
              style: {
                position: 'relative',
                padding: '0 8px 12px',
                textAlign: 'left',
                animationDelay: `${Math.max(0, offset - days[0]) * 28}ms`,
              },
            },
            h(
              'div',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  letterSpacing: 0,
                  color: TOKENS.iron,
                  textTransform: 'uppercase',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 700,
                },
              },
              label.relative
            ),
            h(
              'div',
              {
                className: 'num',
                style: {
                  marginTop: 2,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 18,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 700,
                  color: isToday ? TOKENS.cta : TOKENS.ink,
                },
              },
              label.md
            ),
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            h('div', { style: { fontSize: 11, color: TOKENS.iron } }, `週${label.weekday}`)
          )
        })
      ),
      h(
        'div',
        {
          style: {
            position: 'relative',
            borderTop: `1px solid ${alpha(TOKENS.ink, '12')}`,
          },
        },
        h(
          'div',
          {
            className: 'information-now-line',
            style: {
              position: 'absolute',
              left: nowLeft,
              top: 0,
              bottom: 0,
              width: 1,
              background: TOKENS.cta,
              zIndex: 2,
              pointerEvents: 'none',
              overflow: 'visible',
            },
          },
          h('div', { className: 'information-now-sweep now-sweep' }),
          h(
            'div',
            {
              style: {
                position: 'absolute',
                top: -10,
                left: -28,
                padding: '2px 6px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 10,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 800,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                letterSpacing: 0,
                color: TOKENS.bone,
                background: TOKENS.cta,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 3,
                whiteSpace: 'nowrap',
              },
            },
            `NOW · ${formatTimelineTime(nowTime)}`
          ),
          h('div', {
            className: 'information-now-pulse now-pulse',
            style: {
              position: 'absolute',
              top: 36,
              left: -3,
              width: 7,
              height: 7,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: '50%',
              background: TOKENS.cta,
            },
          })
        ),
        ...visibleLanes.map((lane) =>
          h(
            'div',
            {
              key: lane.code,
              className: 'information-timeline-lane-row',
              'data-lane': lane.code,
              style: {
                display: 'grid',
                gridTemplateColumns: `${labelCol}px repeat(${days.length}, ${dayCol}px)`,
                borderBottom: `1px solid ${alpha(TOKENS.ink, '07')}`,
                minHeight: 64,
                alignItems: 'stretch',
              },
            },
            h(
              'div',
              {
                style: {
                  padding: '12px 16px 12px 0',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  borderRight: `1px solid ${alpha(TOKENS.ink, '09')}`,
                },
              },
              h('span', {
                style: {
                  width: 8,
                  height: 8,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 2,
                  background: lane.color,
                  flexShrink: 0,
                },
              }),
              h(
                'span',
                {
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 12,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontWeight: 700,
                    color: TOKENS.ink,
                    whiteSpace: 'nowrap',
                  },
                },
                lane.label
              )
            ),
            ...days.map((offset) => {
              const cellEvents = eventsByCell.get(`${lane.code}:${offset}`) || []
              return h(
                'div',
                {
                  key: `${lane.code}-${offset}`,
                  className: `information-timeline-day-cell${offset === 0 ? ' is-today' : ''}${
                    cellEvents.length === 0 ? ' is-empty' : ''
                  }`,
                  'data-day-offset': String(offset),
                  style: {
                    position: 'relative',
                    padding: '6px 4px',
                    borderRight: `1px solid ${alpha(TOKENS.ink, '04')}`,
                  },
                },
                ...cellEvents.map((event) =>
                  h(TimelineEventCard, {
                    key: event.id,
                    event,
                    promptIncludedEventIds,
                    onOpen: onOpenEvent,
                  })
                )
              )
            })
          )
        )
      )
    )
  )
}

/**
 * Mobile timeline view (vertical scroll · per-day sections)
 * @param {{ events: any[], activeLane: string, timelineRange?: { past: number | null, future: number | null }, timelineWindow?: string, promptIncludedEventIds?: Set<string>, onOpenEvent: (event: any, trigger?: HTMLElement) => void }} props
 */
export function InformationTimelineMobile({
  events,
  activeLane,
  timelineRange = TIMELINE_RANGE,
  timelineWindow = DEFAULT_TIMELINE_WINDOW,
  promptIncludedEventIds = new Set(),
  onOpenEvent,
}) {
  const baseDate = getTimelineBaseDate()
  const visibleEvents = getVisibleEvents(events, activeLane)
  const days = buildTimelineDays(visibleEvents, timelineRange, timelineWindow)
  const eventsByCell = buildEventCellIndex(visibleEvents)

  return h(
    'div',
    {
      className: 'information-timeline-mobile',
      'data-testid': 'information-timeline-mobile',
      style: {
        marginTop: 12,
        paddingBottom: 24,
      },
    },
    ...days.map((offset) => {
      const dayEvents =
        activeLane === 'all'
          ? CANONICAL_INFORMATION_TIMELINE_LANES.flatMap(
              (lane) => eventsByCell.get(`${lane.code}:${offset}`) || []
            ).sort(
              (a, b) =>
                booleanSortKey(a.genericSystemEvent) - booleanSortKey(b.genericSystemEvent) ||
                eventTimeSortKey(a) - eventTimeSortKey(b)
            )
          : eventsByCell.get(`${activeLane}:${offset}`) || []
      if (!dayEvents.length) return null

      const label = getTimelineDayLabel(offset, baseDate)
      const isToday = offset === 0
      return h(
        'section',
        {
          key: offset,
          className: 'information-timeline-mobile-day',
          'data-testid': 'information-timeline-mobile-day',
          'data-day-offset': String(offset),
          style: {
            marginBottom: 28,
          },
        },
        h(
          'div',
          {
            className: `information-timeline-mobile-day-header${isToday ? ' is-today' : ''}`,
            'data-testid': 'information-timeline-mobile-day-header',
            'data-day-offset': String(offset),
            style: {
              display: 'flex',
              alignItems: 'baseline',
              gap: 10,
              padding: '8px 0',
              borderBottom: isToday
                ? `2px solid ${TOKENS.cta}`
                : `1px solid ${alpha(TOKENS.ink, '12')}`,
              position: 'sticky',
              top: 0,
              background: 'var(--bone-soft, #FAFAF7)',
              zIndex: 1,
            },
          },
          h(
            'span',
            {
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 10,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                letterSpacing: 0,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 800,
                color: isToday ? TOKENS.cta : TOKENS.iron,
                textTransform: 'uppercase',
              },
            },
            label.relative
          ),
          h(
            'span',
            {
              className: 'num',
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 16,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 700,
                color: isToday ? TOKENS.cta : TOKENS.ink,
              },
            },
            label.md
          ),
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('span', { style: { fontSize: 11, color: TOKENS.iron } }, `週${label.weekday}`),
          h(
            'span',
            {
              className: 'num',
              style: {
                marginLeft: 'auto',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 10,
                color: TOKENS.iron,
              },
            },
            `${dayEvents.length} 件`
          )
        ),
        h(
          'div',
          { style: { marginTop: 8 } },
          ...dayEvents.map((event) => {
            const isPast =
              event.dayOffset < 0 ||
              (event.dayOffset === 0 && event.time < getTaipeiTimelineNowTime())
            return h(
              'button',
              {
                key: event.id,
                type: 'button',
                className: 'ui-btn event-card information-timeline-mobile-event',
                'data-testid': 'information-timeline-mobile-event',
                'data-day-offset': String(event.dayOffset),
                'data-lane': event.laneCode,
                onClick: (click) => onOpenEvent(event, click.currentTarget),
                style: {
                  display: 'grid',
                  gridTemplateColumns: '48px 4px minmax(0, 1fr)',
                  gap: 12,
                  padding: '12px 0',
                  border: 0,
                  borderBottom: `1px solid ${alpha(TOKENS.ink, '07')}`,
                  background: 'transparent',
                  width: '100%',
                  textAlign: 'left',
                  cursor: 'pointer',
                  fontFamily: TOKENS.fontBody,
                  opacity: isPast ? 0.56 : 1,
                },
              },
              h(
                'div',
                {
                  className: 'num',
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 11,
                    color: TOKENS.iron,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontWeight: 700,
                    paddingTop: 2,
                  },
                },
                formatTimelineTime(event.time)
              ),

              h('div', {
                className: 'information-timeline-mobile-lane-rail',
                style: { background: event.lane.color },
              }),
              h(
                'div',
                { style: { minWidth: 0 } },
                h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      alignItems: 'baseline',
                      gap: 6,
                      marginBottom: 2,
                      minWidth: 0,
                    },
                  },
                  h(
                    'span',
                    {
                      style: {
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        fontSize: 9,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        fontWeight: 800,
                        color: event.lane.color,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        letterSpacing: 0,
                        textTransform: 'uppercase',
                      },
                    },
                    event.lane.label
                  ),
                  event.stockCodes[0] &&
                    h(
                      'span',
                      {
                        className: 'num',
                        style: {
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          fontSize: 10,
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          fontWeight: 800,
                          color: TOKENS.ink,
                        },
                      },
                      event.stockCodes[0]
                    ),
                  event.impact === 'high' &&
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    h('span', { style: { fontSize: 9, color: TOKENS.cta, fontWeight: 800 } }, '●')
                ),
                event.genericSystemEvent === true &&
                  h('span', { className: 'generic-chip' }, '系統提醒'),
                promptIncludedEventIds.has(getDailyPromptEventId(event.raw || event)) &&
                  h('span', { className: 'news-canonical-auto-label' }, '✓ 已納入收盤分析'),
                h(
                  'div',
                  {
                    style: {
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      fontSize: 13,
                      color: TOKENS.ink,
                      opacity: event.genericSystemEvent === true ? 0.7 : 1,
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      lineHeight: 1.45,
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      fontWeight: event.impact === 'high' ? 700 : 600,
                    },
                  },
                  event.title
                ),
                h(
                  'div',
                  {
                    style: {
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      fontSize: 10,
                      color: TOKENS.iron,
                      marginTop: 4,
                    },
                  },
                  event.source
                )
              )
            )
          })
        )
      )
    })
  )
}
