// @ts-check
import { createElement as h } from 'react'
import { C } from '../../theme.js'
import { roundDecimal } from '../../lib/numericUtils.js'

const metricCard = {
  background: C.raised,
  border: `1px solid ${C.border}`,
  borderRadius: 8,
  padding: '8px 8px',
  boxShadow: `${C.insetLine}, ${C.shadow}`,
}

/**
 * Holdings Summary Metrics · 4-cell grid showing cost / value / count / today P&L.
 * @param {{
 *   holdings: any[],
 *   totalVal: number | null,
 *   totalCost: number | null,
 *   todayTotalPnl?: number,
 *   todayPnlHasPriceData?: boolean,
 *   todayPnlIsStale?: boolean,
 *   marketPriceSync?: { status?: string } | null,
 * }} props
 */
export function HoldingsSummary({
  holdings,
  totalVal,
  totalCost,
  todayTotalPnl = 0,
  todayPnlHasPriceData = true,
  todayPnlIsStale = false,
  marketPriceSync = null,
}) {
  const displayedPnl = roundDecimal(todayTotalPnl, 0)
  const showStalePlaceholder = Boolean(
    holdings.length > 0 &&
    (todayPnlIsStale ||
      !todayPnlHasPriceData ||
      todayTotalPnl == null ||
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      (marketPriceSync?.status === 'failed' && Number(todayTotalPnl || 0) === 0))
  )
  const todayPnlColor = showStalePlaceholder
    ? C.textMute
    : displayedPnl > 0
      ? C.text
      : displayedPnl < 0
        ? C.down
        : C.textSec
  const todayPnlText = showStalePlaceholder
    ? '—'
    : displayedPnl > 0
      ? `+${displayedPnl.toLocaleString()}`
      : displayedPnl < 0
        ? displayedPnl.toLocaleString()
        : '0'

  const metrics = [
    ['總成本', roundDecimal(totalCost, 0)?.toLocaleString() ?? '—', C.textSec],
    ['總市值', roundDecimal(totalVal, 0)?.toLocaleString() ?? '—', C.text],
    ['持股數', `${holdings.length}檔`, C.neutralIron],
    ['今日損益', todayPnlText, todayPnlColor],
  ]

  return h(
    'div',
    {
      style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 4, marginBottom: 8 },
    },
    metrics.map(([label, value, color]) =>
      h(
        'div',
        { key: label, className: 'ui-card', style: metricCard },
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { fontSize: 11, color: C.textMute, letterSpacing: '0.18em' } }, label),
        h(
          'div',
          {
            'data-testid': label === '今日損益' ? 'holdings-summary-today-pnl' : undefined,
            className: 'tn',
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 14,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
              color: label === '總市值' ? C.text : label === '持股數' ? C.textSec : color,
              marginTop: 4,
            },
          },
          value
        )
      )
    )
  )
}
