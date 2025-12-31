// @ts-check
import { createElement as h } from 'react'
import { SoftMessage } from './SoftMessage.jsx'
import { getSoftStateMessage } from '../../lib/copyTokens.js'

/**
 * Thin renderer on top of `SoftMessage` that pulls its copy + tone
 * from the canonical `copyTokens` registry. B-020 split A
 * (full-sweep 2026-05-25).
 *
 * Pre-B-020 consumers wrote inline copy at every loading / empty /
 * error site; this component centralizes the tokens so future copy
 * audits (B-020 split B will add a lint rule) can detect drift.
 *
 * ## Usage
 *
 *   <SoftStateMessage surface="news" state="loading" />
 *   <SoftStateMessage surface="overview" state="empty" testId="custom-id" />
 *
 * Callers can override the body via `children` for the rare case
 * where the registry's copy isn't right; the tone is still
 * consumed from the registry.
 *
 * @param {{
 *   surface?: 'news' | 'overview' | 'holdings' | 'daily' | 'research' | 'default',
 *   state: 'loading' | 'empty' | 'error' | 'degraded',
 *   reason?: string,
 *   testId?: string,
 *   children?: import('react').ReactNode,
 *   style?: import('react').CSSProperties,
 * }} props
 */
export function SoftStateMessage({ surface = 'default', state, reason, testId, children, style }) {
  const { tone, label, body } = getSoftStateMessage({ surface, state, reason })
  // Children win when explicitly supplied (rare override case);
  // otherwise compose `label · body` from the registry.
  const rendered = children != null ? children : `${label} · ${body}`
  return h(
    SoftMessage,
    {
      tone,
      style,
    },
    h(
      'span',
      {
        'data-testid': testId,
        'data-soft-state': state,
        'data-soft-surface': surface,
      },
      rendered
    )
  )
}

export default SoftStateMessage
