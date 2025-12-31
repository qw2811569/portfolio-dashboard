// @ts-check
import { createElement as h } from 'react'

/**
 * §2 ChipRadarCard inline histogram chart. Per CHIPS-PAGE-DESIGN-LOCK
 * §「契約 3」 + chips.jsx:160-185 canonical.
 *
 * Vertical bars with the last column emphasized solid cta. Positive bars
 * are 55% cta opacity; negative bars get the 135° hatched stripe pattern
 * with an inset stroke. Zero line drawn at the zero-Y position.
 *
 * @param {{ values: ReadonlyArray<number>, height?: number }} props
 */
export function ChipMiniCols({ values, height = 52 }) {
  const arr = Array.isArray(values) ? values : []
  if (arr.length === 0) {
    return h('div', {
      'data-testid': 'chip-radar-minicols',
      style: { height, background: 'rgba(11,18,14,0.04)' },
    })
  }
  const maxPos = Math.max(0, ...arr)
  const maxNeg = Math.max(0, ...arr.map((v) => -v))
  const span = maxPos + maxNeg || 1
  const zeroY = (maxPos / span) * height
  const OUT_STRIPE =
    'repeating-linear-gradient(135deg, rgba(60,60,60,0.6) 0px, rgba(60,60,60,0.6) 1.5px, transparent 1.5px, transparent 5px)'

  return h(
    'div',
    {
      'data-testid': 'chip-radar-minicols',
      style: {
        position: 'relative',
        height,
        display: 'flex',
        alignItems: 'stretch',
        gap: 4,
      },
    },
    ...arr.map((v, i) => {
      const hBar = Math.max(2, (Math.abs(v) / span) * height)
      const top = v >= 0 ? zeroY - hBar : zeroY + 1
      const isLast = i === arr.length - 1
      const positive = v >= 0
      return h(
        'div',
        {
          key: i,
          style: { flex: 1, position: 'relative' },
        },
        h('div', {
          'data-mini-col-index': String(i),
          'data-mini-col-sign': v === 0 ? 'zero' : positive ? 'pos' : 'neg',
          'data-mini-col-last': isLast ? 'true' : 'false',
          style: {
            position: 'absolute',
            left: 0,
            right: 0,
            top,
            height: hBar,
            background: positive
              ? isLast
                ? 'var(--cta)'
                : 'rgba(236,102,45,0.55)'
              : 'transparent',
            backgroundImage: positive ? 'none' : OUT_STRIPE,
            // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=chips-v2.1 reason=boxShadow computed from data sign (positive vs negative bar)
            boxShadow: positive ? 'none' : 'inset 0 0 0 1px rgba(60,60,60,0.3)',
          },
        })
      )
    }),
    // Zero baseline.
    h('div', {
      'data-mini-col-zero-line': 'true',
      style: {
        position: 'absolute',
        left: 0,
        right: 0,
        top: zeroY,
        height: 1,
        background: 'rgba(11,18,14,0.3)',
      },
    })
  )
}

export default ChipMiniCols
