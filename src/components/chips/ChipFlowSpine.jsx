// @ts-check
import { createElement as h, Fragment } from 'react'

/**
 * §1 資金光譜 (FlowSpine) — single-axis diverging bar chart per
 * CHIPS-PAGE-DESIGN-LOCK §「契約 1」 + chips.jsx:116-156 canonical.
 *
 * Rows are pre-sorted desc by amt at the parent. Inflow side renders
 * label then bar+num growing right; outflow renders num+bar growing left
 * then label. Outflow bars use the 135° hatched stripe pattern (per
 * chips.jsx:112 OUT_STRIPE).
 *
 * 持倉 dot — 6px round var(--cta) marker before the sector label when
 * `held` is true; selector `[data-flow-held]` for the fidelity test.
 */

// "Out stripe" — 135° hatched pattern for outflow bars (chips.jsx:112).
const OUT_STRIPE =
  'repeating-linear-gradient(135deg, rgba(60,60,60,0.6) 0px, rgba(60,60,60,0.6) 1.5px, transparent 1.5px, transparent 5px)'

/**
 * @param {{ sector: string, amt: number | null, held?: boolean, max: number }} props
 */
export function FlowSpineRow({ sector, amt, held = false, max }) {
  const isMeasured = typeof amt === 'number' && Number.isFinite(amt)
  const direction = !isMeasured ? 'unknown' : amt > 0 ? 'in' : amt < 0 ? 'out' : 'flat'
  const isIn = direction === 'in'
  const isOut = direction === 'out'
  const width = isMeasured ? Math.max(7, (Math.abs(amt) / max) * 80) : 0
  const label = h(
    'span',
    {
      className: 'flow-label',
      'data-flow-held': held ? 'true' : 'false',
      style: { display: 'inline-flex', alignItems: 'center', gap: 6 },
    },
    held
      ? h('span', {
          title: '你有持倉',
          'data-testid': 'chips-flow-holding-dot',
          className: 'chip-flow-held-dot',
        })
      : null,
    // title carries the FULL sector name so an ellipsis-truncated wide TWSE
    // label (e.g.「電腦及週邊設備業」) is still identifiable on hover (Qwen W2-C #2).
    h('span', { title: sector }, sector)
  )
  const bar =
    isIn || isOut
      ? h('div', {
          className: 'flow-bar ' + direction,
          'data-flow-bar-direction': direction,
          style: {
            width: `${width}%`,
            height: 18,
            background: isIn ? 'var(--cta)' : 'transparent',
            backgroundImage: isIn ? 'none' : OUT_STRIPE,
            // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=chips-v2.1 reason=boxShadow computed from data direction (inflow vs outflow bar)
            boxShadow: isIn ? 'none' : 'inset 0 0 0 1px rgba(60,60,60,0.3)',
          },
        })
      : null
  const num = isMeasured
    ? h(
        'span',
        {
          className: 'num flow-amt',
          'data-flow-amt': true,
          style: {
            // Exact zero is measured but directionless: no sign, no orange.
            color: isIn ? 'var(--cta)' : isOut ? 'var(--negative, #3C3C3C)' : 'var(--iron)',
          },
        },
        `${isIn ? '+' : isOut ? '−' : ''}${Math.abs(amt)}`,
        h('span', { className: 'flow-unit' }, '億')
      )
    : h(
        'span',
        {
          className: 'caps flow-unknown',
          'data-flow-unknown': true,
          style: { color: 'var(--iron)' },
        },
        '未提供'
      )

  // Inflow rows: label on left half, bar+num on right half.
  // Outflow rows: num+bar on left half (right-aligned), label on right half.
  return h(
    'div',
    {
      className: 'flow-row',
      'data-testid': 'chips-flow-row',
      'data-flow-direction': direction,
      style: {
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        alignItems: 'center',
        gap: 12,
        padding: '7px 0',
      },
    },
    h(
      'div',
      {
        className: 'flow-half left',
        'data-flow-half': 'left',
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: 10,
        },
      },
      isOut ? h(Fragment, null, num, bar) : label
    ),
    h(
      'div',
      {
        className: 'flow-half right',
        'data-flow-half': 'right',
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-start',
          gap: 10,
        },
      },
      isIn ? h(Fragment, null, bar, num) : isOut ? label : num
    )
  )
}

/**
 * @param {{ flow: ReadonlyArray<{ sector: string, amt: number | null, held?: boolean }> }} props
 */
export function ChipFlowSpine({ flow }) {
  const sortableAmount = (value) =>
    typeof value === 'number' && Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY
  const sorted = [...flow].sort((a, b) => sortableAmount(b.amt) - sortableAmount(a.amt))
  const max = Math.max(
    1,
    ...flow.map((d) => (typeof d.amt === 'number' && Number.isFinite(d.amt) ? Math.abs(d.amt) : 0))
  )

  return h(
    'div',
    { 'data-testid': 'chips-flow-spine', className: 'chips-flow-spine' },
    // Header caps row.
    h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          marginBottom: 18,
        },
      },
      h('span', { className: 'caps', style: { color: 'var(--iron)' } }, '← 資金流出'),
      h('span', { className: 'caps', style: { color: 'var(--ink)' } }, '單位 · 億元'),
      h('span', { className: 'caps', style: { color: 'var(--cta)' } }, '資金流入 →')
    ),
    h(
      'div',
      { 'data-testid': 'chips-flow-chart', className: 'flow-chart' },
      sorted.map((row) => h(FlowSpineRow, { key: row.sector, ...row, max }))
    )
  )
}

export default ChipFlowSpine
