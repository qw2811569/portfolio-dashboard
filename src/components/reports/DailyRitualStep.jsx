// @ts-check
import { createElement as h } from 'react'

const VALID_STATES = new Set(['todo', 'active', 'done'])
const STEP_LABEL_PREFIX = 'STEP'

/**
 * @param {{
 *   n: string | number,
 *   state: 'todo' | 'active' | 'done',
 *   title: string,
 *   sub: string,
 * }} props
 */
export function DailyRitualStep({ n, state, title, sub }) {
  const normalizedState = VALID_STATES.has(state) ? state : 'todo'
  const label = String(n)

  return h(
    'div',
    {
      className: 'daily-ritual-step-card',
      'data-testid': 'daily-ritual-step-card',
      'data-state': normalizedState,
    },
    h(
      'div',
      { className: 'daily-ritual-step-marker', 'aria-hidden': true },
      normalizedState === 'done' ? '✓' : label
    ),
    h(
      'div',
      { className: 'daily-ritual-step-body' },
      h('div', { className: 'caps daily-ritual-step-label' }, [STEP_LABEL_PREFIX, label].join(' ')),
      h('div', { className: 'serif daily-ritual-step-title' }, title),
      h('div', { className: 'daily-ritual-step-sub' }, sub)
    )
  )
}

export default DailyRitualStep
