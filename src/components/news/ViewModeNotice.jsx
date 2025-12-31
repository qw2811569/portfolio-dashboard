// @ts-check
import { createElement as h } from 'react'
import { C, TOKENS, alpha } from '../../theme.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { Card } from '../common'

const lbl = {
  fontSize: 12,
  color: C.textSec,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * @param {{ note?: string, label?: string }} props
 */
export function ViewModeNotice({ note, label = '保守模式' }) {
  const isMobile = useIsMobile()

  if (!note) return null

  return h(
    Card,
    {
      style: {
        marginBottom: 12,
        padding: isMobile ? '12px 14px' : '16px 16px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: isMobile ? TOKENS.radii.lg : 28,
        borderLeft: `3px solid ${alpha(TOKENS.cta, '40')}`,
      },
    },
    h(
      'div',
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      { style: { ...lbl, color: C.textSec, fontSize: isMobile ? 11 : lbl.fontSize } },
      label
    ),
    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
    h('div', { style: { fontSize: isMobile ? 11 : 12, color: TOKENS.ink, lineHeight: 1.7 } }, note)
  )
}
