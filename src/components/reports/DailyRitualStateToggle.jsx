// @ts-check
import { createElement as h } from 'react'
import { RITUAL_STATE_LABELS } from '../../lib/dailyRitualCopy.js'

// B-016 (full-sweep 2026-05-25): user-facing labels are the centralized
// `action` strings (`先別動/半套/齊了`), not the raw `WAITING/PARTIAL/
// READY` internal enum. Subtitles unchanged.
const STATE_OPTIONS = [
  { key: 'waiting', label: RITUAL_STATE_LABELS.waiting.action, subtitle: '尚未收到' },
  { key: 'partial', label: RITUAL_STATE_LABELS.partial.action, subtitle: '不是完整確認版' },
  { key: 'ready', label: RITUAL_STATE_LABELS.ready.action, subtitle: '已分析' },
]

/**
 * @param {{
 *   currentState: 'waiting' | 'partial' | 'ready',
 *   onSelect: (state: 'waiting' | 'partial' | 'ready') => void,
 *   enabled: boolean,
 * }} props
 */
export function DailyRitualStateToggle({ currentState, onSelect, enabled }) {
  if (!enabled) return null

  return h(
    'div',
    {
      className: 'daily-ritual-state-toggle',
      'data-testid': 'daily-ritual-state-toggle',
      role: 'group',
      'aria-label': 'Daily demo state',
    },
    STATE_OPTIONS.map((option) =>
      h(
        'button',
        {
          key: option.key,
          type: 'button',
          className: `daily-ritual-state-pill${option.key === currentState ? ' is-selected' : ''}`,
          'data-testid': `daily-ritual-state-pill-${option.key}`,
          'aria-pressed': option.key === currentState ? 'true' : 'false',
          onClick: () => onSelect(/** @type {'waiting' | 'partial' | 'ready'} */ (option.key)),
        },
        h('span', { className: 'daily-ritual-state-pill-label' }, option.label),
        h('span', { className: 'daily-ritual-state-pill-subtitle' }, option.subtitle)
      )
    )
  )
}

export default DailyRitualStateToggle
