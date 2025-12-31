// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'

const metricCard = {
  background: C.raised,
  border: `1px solid ${C.border}`,
  borderRadius: 8,
  padding: '8px 8px',
  boxShadow: `${C.insetLine}, ${C.shadow}`,
}

/**
 * Holdings Integrity Warning · shows price-fetch gaps for selected codes.
 *
 * B-019 R2 (Codex R1 P1 #3): when `aggregateOnly` is true (insider
 * mode), suppress per-stock code/name leakage and render an
 * aggregate-count message only. Pre-R2 the warning printed
 * `${name}(${code})` above the aggregate-only holdings panel,
 * fully defeating the compliance gate.
 *
 * @param {{ issues?: Array<{ name?: string, code: string }>, aggregateOnly?: boolean }} props
 */
export function HoldingsIntegrityWarning({ issues, aggregateOnly = false }) {
  if (!issues || issues.length === 0) return null

  return h(
    'div',
    {
      'data-testid': 'holdings-integrity-warning',
      'data-variant': aggregateOnly ? 'aggregate' : 'per-stock',
      style: {
        ...metricCard,
        marginBottom: 8,
        borderLeft: `3px solid ${alpha(C.amber, '40')}`,
        padding: '8px 8px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontSize: 12,
        color: C.textSec,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        lineHeight: 1.7,
      },
    },
    aggregateOnly
      ? `有 ${issues.length} 檔資料待補，市值先少一塊。先按一次「收盤價」重抓；如果還在，就需要手動補資料。`
      : [
          `有 ${issues.length} 檔現在抓不到價格，市值會先少一塊： `,
          issues
            .slice(0, 5)
            .map((item) => `${item.name || item.code}(${item.code})`)
            .join('、'),
          issues.length > 5 ? '…' : '',
          '。先按一次「收盤價」重抓；如果還在，就表示這幾檔要手動補資料。',
        ]
  )
}
