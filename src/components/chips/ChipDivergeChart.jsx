// @ts-check
import { createElement as h } from 'react'

/**
 * §3 ChipFocusCard inline 雙線背離圖. Per CHIPS-PAGE-DESIGN-LOCK §「契約 4」
 * + chips.jsx:215-254 canonical.
 *
 * Black solid line = 股價 (price); orange dashed line = 籌碼 (chips). End
 * dots mark the latest data point on each. Legend uses 16x2 swatches
 * mirroring the line style.
 *
 * @param {{
 *   price: ReadonlyArray<number>,
 *   chips: ReadonlyArray<number>,
 *   label: string,                     // 大戶持股 / 投信動向 etc.
 *   width?: number,
 *   height?: number,
 * }} props
 */
export function ChipDivergeChart({ price, chips, label, width = 280, height = 84 }) {
  const pad = 6
  const pricePath = toPath(price, width, height, pad)
  const chipsPath = toPath(chips, width, height, pad)
  const priceEnd = endPoint(price, width, height, pad)
  const chipsEnd = endPoint(chips, width, height, pad)

  return h(
    'div',
    {
      'data-testid': 'chip-focus-diverge-chart',
      style: { marginTop: 18 },
    },
    h(
      'svg',
      {
        viewBox: `0 0 ${width} ${height}`,
        role: 'img',
        'aria-label': `股價 vs ${label}`,
        style: {
          display: 'block',
          width: '100%',
          maxWidth: 320,
          height: 'auto',
          overflow: 'visible',
        },
      },
      // Baseline.
      h('line', {
        x1: pad,
        y1: height - pad,
        x2: width - pad,
        y2: height - pad,
        stroke: 'rgba(11,18,14,0.12)',
        strokeWidth: 1,
      }),
      // Price (solid black).
      h('path', {
        'data-line': 'price',
        d: pricePath,
        fill: 'none',
        stroke: 'var(--ink)',
        strokeWidth: 1.8,
        strokeLinejoin: 'round',
        strokeLinecap: 'round',
      }),
      // Chips (dashed orange).
      h('path', {
        'data-line': 'chips',
        d: chipsPath,
        fill: 'none',
        stroke: 'var(--cta)',
        strokeWidth: 1.8,
        strokeDasharray: '5 4',
        strokeLinejoin: 'round',
        strokeLinecap: 'round',
      }),
      // End dots.
      priceEnd
        ? h('circle', {
            'data-end-dot': 'price',
            cx: priceEnd.x,
            cy: priceEnd.y,
            r: 3,
            fill: 'var(--ink)',
          })
        : null,
      chipsEnd
        ? h('circle', {
            'data-end-dot': 'chips',
            cx: chipsEnd.x,
            cy: chipsEnd.y,
            r: 3,
            fill: 'var(--cta)',
          })
        : null
    ),
    // Legend.
    h(
      'div',
      { style: { display: 'flex', gap: 18, marginTop: 10 } },
      h(
        'span',
        {
          'data-testid': 'chip-focus-legend-price',
          style: { display: 'inline-flex', alignItems: 'center', gap: 7 },
        },
        h('span', { className: 'chip-focus-legend-swatch-price' }),
        h('span', { className: 'caps chip-focus-legend-caps' }, '股價')
      ),
      h(
        'span',
        {
          'data-testid': 'chip-focus-legend-chips',
          style: { display: 'inline-flex', alignItems: 'center', gap: 7 },
        },
        h('span', {
          'data-dashed': 'true',
          style: {
            width: 16,
            height: 2,
            flexShrink: 0,
            // Render the dashed swatch as a tiled segment so the legend matches
            // the SVG path's `5 4` dasharray pattern visually.
            backgroundImage: 'linear-gradient(90deg, var(--cta) 0 60%, transparent 60% 100%)',
            backgroundSize: '6px 2px',
          },
        }),
        h(
          'span',
          { className: 'caps chip-focus-legend-caps', style: { color: 'var(--cta)' } },
          label
        )
      )
    )
  )
}

function toPath(arr, width, height, pad) {
  if (!Array.isArray(arr) || arr.length === 0) return ''
  const min = Math.min(...arr)
  const max = Math.max(...arr)
  const range = max - min || 1
  const stepX = (width - pad * 2) / Math.max(1, arr.length - 1)
  return arr
    .map((v, i) => {
      const x = pad + i * stepX
      const y = pad + (1 - (v - min) / range) * (height - pad * 2)
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`
    })
    .join(' ')
}

function endPoint(arr, width, height, pad) {
  if (!Array.isArray(arr) || arr.length === 0) return null
  const min = Math.min(...arr)
  const max = Math.max(...arr)
  const range = max - min || 1
  const y = pad + (1 - (arr[arr.length - 1] - min) / range) * (height - pad * 2)
  return { x: width - pad, y }
}

export default ChipDivergeChart
