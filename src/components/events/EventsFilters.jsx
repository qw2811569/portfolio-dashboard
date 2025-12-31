// @ts-check
import { createElement as h } from 'react'
import { Chip } from '../common'
import {
  ALL_EVENTS_FILTER_LABEL,
  EVENT_TYPE_META,
  PRIMARY_EVENT_FILTERS,
} from '../../lib/eventTypeMeta.js'
import { CATALYST_LABELS } from '../../lib/eventsPanelHelpers.js'

/**
 * Events Filter Buttons (event-type filter row).
 * Extracted in Phase 0.6 R5 (codebase rules charter / docs/audits/2026-05-03).
 */
export function EventsFilter({ filterType, setFilterType }) {
  return h(
    'div',
    { style: { display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 } },
    // B-007 (full-sweep 2026-05-25): migrate from ad-hoc `Button`
    // with `padding: '4px 8px'` (24px tap target) to shared `Chip`
    // primitive (≥ 44px tap target by default, WCAG 2.5.5).
    [ALL_EVENTS_FILTER_LABEL, ...PRIMARY_EVENT_FILTERS].map((t) =>
      h(
        Chip,
        {
          key: t,
          selected: filterType === t,
          'aria-pressed': filterType === t ? 'true' : 'false',
          onClick: () => setFilterType(t),
          testId: `events-filter-${t}`,
        },
        t === ALL_EVENTS_FILTER_LABEL ? '全部' : EVENT_TYPE_META[t]?.filterLabel || t
      )
    )
  )
}

/**
 * Catalyst Type Filter Buttons (catalyst-type filter row).
 * Extracted in Phase 0.6 R5.
 */
export function CatalystFilter({ catalystFilter, setCatalystFilter }) {
  return h(
    'div',
    { style: { display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 } },
    ['全部', ...Object.keys(CATALYST_LABELS)].map((t) =>
      h(
        Chip,
        {
          key: t,
          selected: catalystFilter === t,
          'aria-pressed': catalystFilter === t ? 'true' : 'false',
          onClick: () => setCatalystFilter(t),
          testId: `catalyst-filter-${t}`,
        },
        t === '全部' ? '全部主題' : CATALYST_LABELS[t]
      )
    )
  )
}
