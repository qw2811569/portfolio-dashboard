// @ts-check
import { createElement as h } from 'react'

/**
 * §3 holdings-table MetricCell — value + 64px-wide inline mini-axis.
 *
 * Per CHIPS-PAGE-DESIGN-LOCK §「契約 5」 + chips.jsx:275-290 canonical.
 *
 * Axis is 3px tall, light background, with a 1px center divider at 50%.
 * The fill div grows right from 50% for positive values (or left for
 * negative). Color: cta if `v * healthSign > 0`, negative otherwise.
 * 融資 column passes healthSign = -1 so reduction reads as healthy.
 *
 * `null` values render an em dash (—) and a flat dimmed axis — never
 * silently substitute zero (which would mis-render as healthy / iron).
 *
 * @param {{
 *   value: number | null,
 *   unit: string,
 *   digits?: number,
 *   healthSign?: 1 | -1,
 *   max: number,
 *   label?: string,
 * }} props
 */
export function ChipMetricCell({ value, unit, digits = 1, healthSign = 1, max, label }) {
  const isNull = value == null || !Number.isFinite(value)
  const safeMax = Number.isFinite(max) && max > 0 ? max : 1
  const v = isNull ? 0 : Number(value)
  const positive = v > 0
  const negative = v < 0
  const color = isNull
    ? 'var(--iron)'
    : v === 0
      ? 'var(--iron)'
      : v * healthSign > 0
        ? 'var(--cta)'
        : 'var(--negative, #3C3C3C)'
  const widthPct = Math.max(2, Math.min(1, Math.abs(v) / safeMax) * 50)
  const sign = positive ? '+' : negative ? '−' : ''
  const display = isNull
    ? '—'
    : `${sign}${Math.abs(v).toLocaleString(undefined, {
        maximumFractionDigits: digits,
      })}${unit}`

  return h(
    'div',
    {
      'data-metric-cell': 'true',
      'data-metric-label': label || '',
      'data-metric-sign': isNull ? 'null' : v === 0 ? 'zero' : positive ? 'pos' : 'neg',
      style: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: 6,
      },
    },
    h(
      'span',
      {
        // Qwen R1 #5: keep null em-dash inside `.num` so it shares
        // tabular-nums + Source Serif 4 with the populated cells; never
        // fall back to the body sans which would visually disconnect.
        className: 'num chip-metric-num',
        style: { color },
      },
      display
    ),
    // 64px wide center-axis bar.
    h(
      'div',
      {
        'data-metric-axis': 'true',
        style: {
          position: 'relative',
          width: 64,
          maxWidth: '100%',
          height: 3,
          background: 'rgba(11,18,14,0.06)',
        },
      },
      // Center divider.
      h('div', {
        'data-metric-axis-center': 'true',
        style: {
          position: 'absolute',
          top: -2,
          bottom: -2,
          left: '50%',
          width: 1,
          background: 'rgba(11,18,14,0.22)',
        },
      }),
      // Fill bar.
      isNull
        ? null
        : h('div', {
            'data-metric-axis-fill': 'true',
            style: positive
              ? {
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: '50%',
                  width: `${widthPct}%`,
                  background: color,
                  opacity: v === 0 ? 0.3 : 0.9,
                }
              : {
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  right: '50%',
                  width: `${widthPct}%`,
                  background: color,
                  opacity: v === 0 ? 0.3 : 0.9,
                },
          })
    )
  )
}

export default ChipMetricCell
