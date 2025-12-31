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
 * @param {{ report?: any }} props
 */
export function WeeklyExportNarrativeCard({ report }) {
  if (!report) return null

  return h(
    Card,
    {
      variant: 'subtle',
      style: {
        marginBottom: 8,
        borderLeft: `3px solid ${alpha(C.ink, '40')}`,
      },
    },
    h('div', { style: { ...lbl, color: C.textSec } }, '週報匯出內容'),
    h(
      'div',
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      { style: { fontSize: 12, color: C.textSec, lineHeight: 1.7 } },
      '複製週報素材時一併附上「本週敘事」；合規壓縮模式另附合規備註。'
    )
  )
}
