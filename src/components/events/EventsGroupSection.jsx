// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { EventCard } from './EventCard.jsx'
import {
  buildEventKey,
  matchesFocusedEventTarget,
  splitThisWeekEvents,
} from '../../lib/eventsPanelHelpers.js'

function EventGroupSummary({ label, count, helper }) {
  return h(
    'summary',
    {
      style: {
        cursor: 'pointer',
        listStyle: 'none',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        margin: '10px 0 6px',
        padding: '8px 10px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 8,
        border: `1px solid ${C.borderSub}`,
        background: alpha(C.charcoal, '06'),
        color: C.textSec,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontSize: 12,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontWeight: 700,
      },
    },
    h('span', null, `${label} ${count} 件`),
    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
    helper && h('span', { style: { color: C.textMute, fontWeight: 600 } }, helper)
  )
}

/**
 * Events grouped section (per time-window: this-week / soon / later …).
 * Extracted in Phase 0.6 R4 (codebase rules charter / docs/audits/2026-05-03).
 */
export function EventsGroupSection({
  group,
  insiderViewMode,
  isInsiderSelfStock,
  defaultOpen = false,
  focusedEventTarget = null,
}) {
  const renderCard = (event, index, keySuffix = '') =>
    h(EventCard, {
      key: `${buildEventKey(event, index)}${keySuffix}`,
      event,
      insiderViewMode,
      isInsiderSelfStock: isInsiderSelfStock(event),
      isFocused: matchesFocusedEventTarget(event, focusedEventTarget),
    })

  if (group.key === 'this-week') {
    const { priority, rest } = splitThisWeekEvents(group.items)
    const restHasFocused = rest.some((event) =>
      matchesFocusedEventTarget(event, focusedEventTarget)
    )

    return h(
      'section',
      { key: group.key, 'data-testid': `events-group-${group.key}` },
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            margin: '10px 0 6px',
            padding: '0 2px',
            color: C.textMute,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 700,
          },
        },
        h('span', null, group.label),
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('span', { style: { fontWeight: 600 } }, `${group.items.length} 則`)
      ),
      priority.map((event, index) => renderCard(event, index, '::priority')),
      rest.length > 0 &&
        h(
          'details',
          { open: restHasFocused, 'data-testid': 'events-group-this-week-rest' },
          h(EventGroupSummary, {
            label: '本週其餘',
            count: rest.length,
            helper: restHasFocused ? '已展開' : '展開查看',
          }),
          rest.map((event, index) => renderCard(event, index, '::rest'))
        )
    )
  }

  const groupHasFocused = group.items.some((event) =>
    matchesFocusedEventTarget(event, focusedEventTarget)
  )
  const isOpen = defaultOpen || groupHasFocused

  return h(
    'section',
    { key: group.key, 'data-testid': `events-group-${group.key}` },
    h(
      'details',
      { open: isOpen, 'data-testid': `events-group-${group.key}-details` },
      h(EventGroupSummary, {
        label: group.label,
        count: group.items.length,
        helper: isOpen ? '已展開' : '展開查看',
      }),
      group.items.map((event, index) => renderCard(event, index))
    )
  )
}
