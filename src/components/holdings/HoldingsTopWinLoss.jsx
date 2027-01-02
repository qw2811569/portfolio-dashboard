// @ts-check
import { roundReturnPctForDisplay } from '../../lib/holdingMath.js'
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card } from '../common'
import {
  formatHoldingDisplayValue,
  getHoldingDisplayMetric,
} from '../../lib/holdingDisplayMetrics.js'
import { roundForSignedDisplay } from '../../lib/numericUtils.js'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * Top 5 Holdings by Market Value · pill-row of name + percent.
 * @param {{ holdings: any[], totalVal: number }} props
 */
export function Top5Holdings({ holdings, totalVal }) {
  const top5 = [...holdings]
    .map((holding) => ({ holding, metric: getHoldingDisplayMetric(holding) }))
    .filter(({ metric }) => Number.isFinite(metric.value))
    .sort((a, b) => b.metric.value - a.metric.value)
    .slice(0, 5)

  if (top5.length === 0) return null
  const resolvedTotal =
    Number.isFinite(Number(totalVal)) && Number(totalVal) > 0
      ? Number(totalVal)
      : top5.reduce((sum, row) => sum + row.metric.value, 0)

  return h(
    Card,
    { style: { marginBottom: 8 } },
    h('div', { style: lbl }, '市值前 5 大'),
    h(
      'div',
      { style: { display: 'flex', gap: 4, flexWrap: 'wrap' } },
      top5.map(({ holding, metric }) => {
        const pct = resolvedTotal > 0 ? (metric.value / resolvedTotal) * 100 : null
        return h(
          'div',
          {
            key: holding.code,
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              background: C.subtle,
              border: `1px solid ${C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: C.radii.lg,
              padding: '4px 8px',
            },
          },
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('span', { style: { fontSize: 11, color: C.textSec, fontWeight: 500 } }, holding.name),
          h(
            'span',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 11, fontWeight: 700, color: C.text } },
            formatHoldingDisplayValue(pct, (value) => `${value.toFixed(1)}%`)
          )
        )
      })
    )
  )
}

/**
 * Winners and Losers Summary · 2-card grid (top 3 each).
 * @param {{ winners: any[], losers: any[] }} props
 */
export function WinLossSummary({ winners, losers }) {
  const winnerRows = (Array.isArray(winners) ? winners : [])
    .map((holding) => ({ holding, metric: getHoldingDisplayMetric(holding) }))
    .filter(({ metric }) => Number.isFinite(metric.pct))
  const loserRows = (Array.isArray(losers) ? losers : [])
    .map((holding) => ({ holding, metric: getHoldingDisplayMetric(holding) }))
    .filter(({ metric }) => Number.isFinite(metric.pct))
  const formatSignedPct = (value) =>
    formatHoldingDisplayValue(value, (pct) => {
      // Round before the sign so a fractionally-negative pct that rounds to 0 renders "+0.00%", not the
      // misleading "-0.00%" toFixed alone would produce (SCAN-R4 signed-zero root cause).
      const rounded = roundForSignedDisplay(pct, 2) ?? 0
      return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(2)}%`
    })

  return h(
    'div',
    { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, marginBottom: 8 } },
    h(
      Card,
      {
        style: {
          borderLeft: `3px solid ${alpha(C.up, '40')}`,
          padding: '8px 8px',
        },
      },
      h(
        'div',
        { style: { ...lbl, color: C.textSec, marginBottom: 4 } },
        `獲利 ${winnerRows.length}檔`
      ),
      winnerRows.slice(0, 3).map(({ holding, metric }) =>
        h(
          'div',
          {
            key: holding.code,
            style: { display: 'flex', justifyContent: 'space-between', marginTop: 4 },
          },
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('span', { style: { fontSize: 11, color: C.textSec } }, holding.name),
          h(
            'span',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 11, fontWeight: 600, color: C.text } },
            formatSignedPct(roundReturnPctForDisplay(metric.pct, 2))
          )
        )
      )
    ),
    h(
      Card,
      {
        style: {
          borderLeft: `3px solid ${alpha(C.down, '40')}`,
          padding: '8px 8px',
        },
      },
      h('div', { style: { ...lbl, color: C.down, marginBottom: 4 } }, `虧損 ${loserRows.length}檔`),
      loserRows.slice(0, 3).map(({ holding, metric }) =>
        h(
          'div',
          {
            key: holding.code,
            style: { display: 'flex', justifyContent: 'space-between', marginTop: 4 },
          },
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('span', { style: { fontSize: 11, color: C.textSec } }, holding.name),
          h(
            'span',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 11, fontWeight: 600, color: C.down } },
            formatSignedPct(roundReturnPctForDisplay(metric.pct, 2))
          )
        )
      )
    )
  )
}
