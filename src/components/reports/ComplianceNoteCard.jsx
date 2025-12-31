// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card } from '../common'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * @param {{ note?: any, role?: any }} props
 */
export function ComplianceNoteCard({ note, role }) {
  if (!note) return null

  return h(
    Card,
    {
      role,
      'data-testid': 'viewmode-compliance-note',
      style: {
        marginBottom: 8,
        borderLeft: `3px solid ${alpha(C.amber, '40')}`,
      },
    },
    h('div', { style: { ...lbl, color: C.textSec } }, '保守模式'),
    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
    h('div', { style: { fontSize: 12, color: C.textSec, lineHeight: 1.7 } }, note)
  )
}
