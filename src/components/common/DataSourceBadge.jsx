// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'

const SOURCE_META = {
  finmind: {
    label: 'FinMind 資料',
    text: C.textSec,
    border: alpha(C.ink, '24'),
    background: alpha(C.ink, '10'),
  },
  cnyes_aggregate: {
    // Audit Phase 3A R2 (Codex R1 P2) — pre-fix `cnyes_aggregate`
    // source rendered as `FactSet 共識` here, same provenance
    // fabrication as the retired research-surface finding F5. Production data
    // comes from `api/_lib/cnyes-target-price.js`, not FactSet.
    label: '鉅亨網 共識',
    text: C.textSec,
    border: alpha(C.up, '24'),
    background: alpha(C.up, '10'),
  },
  rss: {
    label: '新聞摘錄',
    text: C.textSec,
    border: alpha(C.amber, '28'),
    background: alpha(C.amber, '12'),
  },
  gemini_grounded: {
    label: 'AI 搜尋綜合',
    text: C.text,
    border: alpha(C.neutralCharcoal, '1f'),
    background: alpha(C.neutralCharcoal, '08'),
  },
  cmoney: {
    label: 'CMoney 投顧',
    text: C.text,
    border: alpha(C.orange, '28'),
    background: alpha(C.orange, '10'),
  },
  user_manual: {
    label: '手動輸入',
    text: C.textMute,
    border: alpha(C.textMute, '30'),
    background: alpha(C.textMute, '12'),
  },
}

/**
 * @param {{ source?: any, style?: any }} props
 */
export function DataSourceBadge({ source, style = {} }) {
  const meta = SOURCE_META[source] || SOURCE_META.user_manual

  return h(
    'span',
    {
      'data-source-badge': source || 'unknown',
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 8,
        padding: '4px 8px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontSize: 12,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        lineHeight: 1.2,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontWeight: 700,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        letterSpacing: '0.01em',
        whiteSpace: 'nowrap',
        border: `1px solid ${meta.border}`,
        background: meta.background,
        color: meta.text,
        userSelect: 'none',
        ...style,
      },
    },
    meta.label
  )
}
