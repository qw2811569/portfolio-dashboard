// @ts-check
import { createElement as h } from 'react'

/**
 * @param {{
 *   kicker: import('react').ReactNode,
 *   title: import('react').ReactNode,
 *   lead: string,
 *   id?: string,
 * }} props
 */
export function DailyRitualSectionTitle({ kicker, title, lead, id }) {
  return h(
    'div',
    { className: 'daily-ritual-section-title' },
    h('div', { className: 'caps daily-ritual-section-kicker' }, kicker),
    h('h2', { id, className: 'serif display-section daily-ritual-section-heading' }, title),
    h('p', { className: 'daily-ritual-section-lead' }, lead)
  )
}

export default DailyRitualSectionTitle
