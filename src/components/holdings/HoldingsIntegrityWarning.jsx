// @ts-check
import { createElement as h } from 'react'
import { isInvalidQtyLike } from '../../lib/holdingDisplayMetrics.js'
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
 * @param {{ issues?: Array<{ name?: string, code: string, integrityIssue?: string | null }>, aggregateOnly?: boolean }} props
 */
export function HoldingsIntegrityWarning({ issues, aggregateOnly = false }) {
  if (!issues || issues.length === 0) return null

  const invalidQtyIssues = issues.filter((item) => isInvalidQtyLike(item))
  const missingPriceIssues = issues.filter((item) => !isInvalidQtyLike(item))
  const formatNames = (list) =>
    [
      list
        .slice(0, 5)
        .map((item) => `${item.name || item.code}(${item.code})`)
        .join('、'),
      list.length > 5 ? '…' : '',
    ].join('')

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
    missingPriceIssues.length > 0 &&
      h(
        'div',
        null,
        aggregateOnly
          ? `有 ${missingPriceIssues.length} 檔資料待補，市值先少一塊。可按上方「同步收盤價」重抓；如果還是抓不到，代表這幾檔目前沒有當天報價（例如權證或未成交）。`
          : `有 ${missingPriceIssues.length} 檔現在抓不到價格，市值會先少一塊： ${formatNames(missingPriceIssues)}。可按上方「同步收盤價」重抓；如果還是抓不到，代表這幾檔目前沒有當天報價（例如權證或未成交）。`
      ),
    invalidQtyIssues.length > 0 &&
      h(
        'div',
        { 'data-testid': 'holdings-invalid-qty-warning' },
        aggregateOnly
          ? `有 ${invalidQtyIssues.length} 檔股數讀不到，已保留原值、沒算進合計。`
          : `有 ${invalidQtyIssues.length} 檔股數讀不到，已保留原值、沒算進合計： ${formatNames(invalidQtyIssues)}。`
      )
  )
}
