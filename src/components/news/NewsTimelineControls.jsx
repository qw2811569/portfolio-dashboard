// @ts-check
import { createElement as h } from 'react'
import { TOKENS, alpha } from '../../theme.js'
import { getDailyPromptEventId } from '../../lib/dailyPromptEventSelector.js'
import {
  CANONICAL_INFORMATION_TIMELINE_LANES,
  TIMELINE_WINDOW_OPTIONS,
  formatTimelineTime,
  getTaipeiTimelineNowTime,
} from '../../lib/newsTimelineHelpers.js'

/**
 * @param {{ value: 'stream' | 'timeline', onChange: (value: string) => void }} props
 */
export function InformationSegmentedControl({ value, onChange }) {
  return h(
    'div',
    {
      'data-testid': 'information-view-switch',
      role: 'group',
      'aria-label': '情報顯示方式',
      style: {
        display: 'inline-flex',
        padding: 4,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 999,
        background: alpha(TOKENS.ink, '08'),
        margin: '32px 0 0',
      },
    },
    ...[
      ['stream', '文字流'],
      ['timeline', '時間軸'],
    ].map(([key, label]) =>
      h(
        'button',
        {
          key,
          type: 'button',
          className: 'ui-btn information-segment-button',
          'data-active': value === key ? 'true' : 'false',
          'aria-pressed': value === key,
          onClick: () => onChange(key),
          onKeyDown: (event) => {
            if (event.key !== ' ') return
            event.preventDefault()
            onChange(key)
          },
          style: {
            minHeight: 36,
            padding: '8px 20px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 999,
            border: 0,
            background: value === key ? TOKENS.ink : 'transparent',
            color: value === key ? TOKENS.bone : TOKENS.charcoal,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 700,
            fontFamily: TOKENS.fontBody,
            cursor: 'pointer',
            transition:
              'background 200ms var(--ease-out), color 200ms var(--ease-out), transform 140ms var(--ease-out)',
          },
        },
        label
      )
    )
  )
}

/**
 * @param {{ activeLane: string, onChange: (code: string) => void }} props
 */
export function TimelineLanePills({ activeLane, onChange }) {
  const allLanes = [
    { code: 'all', label: '全部', color: TOKENS.ink },
    ...CANONICAL_INFORMATION_TIMELINE_LANES,
  ]

  return h(
    'div',
    {
      className: 'timeline-lane-pills',
      style: {
        display: 'flex',
        gap: 6,
        flexWrap: 'wrap',
        marginTop: 16,
        marginBottom: 32,
      },
    },
    ...allLanes.map((lane) => {
      const active = activeLane === lane.code
      return h(
        'button',
        {
          key: lane.code,
          type: 'button',
          className: 'ui-btn timeline-lane-pill',
          'data-active': active ? 'true' : 'false',
          onClick: () => onChange(lane.code),
          style: {
            padding: '7px 13px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 999,
            border: `1px solid ${active ? lane.color : alpha(TOKENS.ink, '14')}`,
            background: active ? lane.color : 'transparent',
            color: active ? TOKENS.bone : TOKENS.charcoal,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 11,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 700,
            fontFamily: TOKENS.fontBody,
            cursor: 'pointer',
            transition:
              'background 180ms var(--ease-out), border-color 180ms var(--ease-out), transform 140ms var(--ease-out)',
          },
        },
        lane.label
      )
    })
  )
}

/**
 * @param {{ value: string, onChange: (value: string) => void }} props
 */
export function TimelineWindowPills({ value, onChange }) {
  return h(
    'div',
    {
      className: 'timeline-window-pills',
      'data-testid': 'timeline-window-switch',
      role: 'group',
      'aria-label': '時間軸範圍',
      style: {
        display: 'flex',
        gap: 6,
        overflowX: 'auto',
        scrollbarWidth: 'none',
        marginTop: 14,
        maxWidth: '100%',
      },
    },
    ...TIMELINE_WINDOW_OPTIONS.map((option) => {
      const active = value === option.key
      return h(
        'button',
        {
          key: option.key,
          type: 'button',
          className: 'ui-btn timeline-window-pill',
          'data-active': active ? 'true' : 'false',
          'aria-pressed': active,
          onClick: () => onChange(option.key),
          onKeyDown: (event) => {
            if (event.key !== ' ') return
            event.preventDefault()
            onChange(option.key)
          },
          style: {
            flex: '0 0 auto',
            minHeight: 34,
            padding: '7px 13px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 999,
            border: `1px solid ${active ? TOKENS.ink : alpha(TOKENS.ink, '14')}`,
            background: active ? TOKENS.ink : 'transparent',
            color: active ? TOKENS.bone : TOKENS.charcoal,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 11,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 700,
            fontFamily: TOKENS.fontBody,
            cursor: 'pointer',
            transition:
              'background 180ms var(--ease-out), border-color 180ms var(--ease-out), color 180ms var(--ease-out), transform 140ms var(--ease-out)',
          },
        },
        option.label
      )
    })
  )
}

/**
 * @param {{ event: any, onOpen: (event: any, trigger?: HTMLElement) => void, promptIncludedEventIds?: Set<string> }} props
 */
export function TimelineEventCard({ event, onOpen, promptIncludedEventIds = new Set() }) {
  const isPast =
    event.dayOffset < 0 || (event.dayOffset === 0 && event.time < getTaipeiTimelineNowTime())
  const isPromptIncluded = promptIncludedEventIds.has(getDailyPromptEventId(event.raw || event))
  const isGeneric = event.genericSystemEvent === true
  return h(
    'button',
    {
      type: 'button',
      className: 'ui-btn event-card',
      'data-past': isPast ? 'true' : 'false',
      'data-prompt-included': isPromptIncluded ? 'true' : 'false',
      onClick: (click) => onOpen(event, click.currentTarget),
      style: {
        display: 'block',
        width: '100%',
        textAlign: 'left',
        padding: '7px 8px',
        marginTop: 4,
        background: TOKENS.boneSoft,
        border: `1px solid ${alpha(TOKENS.ink, '08')}`,
        borderLeft: `3px solid ${event.lane.color}`,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 4,
        opacity: isPast ? 0.56 : 1,
        cursor: 'pointer',
        fontFamily: TOKENS.fontBody,
        transition: 'all 180ms var(--ease-out)',
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          gap: 6,
          alignItems: 'baseline',
        },
      },
      h(
        'span',
        {
          className: 'num',
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 10,
            color: TOKENS.iron,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 700,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            letterSpacing: 0,
          },
        },
        formatTimelineTime(event.time)
      ),
      event.stockCodes[0] &&
        h(
          'span',
          {
            className: 'num',
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 10,
              color: event.lane.color,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 800,
            },
          },
          event.stockCodes[0]
        ),
      isPromptIncluded && h('span', { className: 'news-canonical-auto-label' }, '✓ 已納入收盤分析')
    ),
    isGeneric && h('span', { className: 'generic-chip' }, '系統提醒'),
    h(
      'div',
      {
        style: {
          marginTop: 2,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 11,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          lineHeight: 1.45,
          color: TOKENS.ink,
          opacity: isGeneric ? 0.7 : 1,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: event.impact === 'high' ? 600 : 500,
          display: '-webkit-box',
          WebkitLineClamp: 3,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
        },
      },
      event.title
    )
  )
}
