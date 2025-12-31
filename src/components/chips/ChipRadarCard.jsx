// @ts-check
import { createElement as h } from 'react'
import { ChipMiniCols } from './ChipMiniCols.jsx'

/**
 * §2 ChipRadarCard v2 — quiet-positioning radar card.
 *
 * Per CHIPS-PAGE-DESIGN-LOCK §「契約 3」 + chips.jsx:187-211 canonical.
 *
 * Stack order (NEVER rearrange):
 *   1. ghost watermark 0N top-right (serif 76px opacity 0.05)
 *   2. code+name pill (cta-soft bg) + industry caps
 *   3. serif headline 19px
 *   4. MiniCols histogram + trendLabel caps
 *   5. 4 stat rows (caps left + num right, borderTop each)
 *   6. relation footer (borderTop, iron grey)
 *
 * @param {{
 *   item: {
 *     code: string,
 *     name: string,
 *     industry: string,
 *     headline: string,
 *     trendLabel: string,
 *     trend: ReadonlyArray<number>,
 *     stats: ReadonlyArray<{ k: string, v: string }>,
 *     relation: string,
 *   },
 *   idx: number,
 * }} props
 */
export function ChipRadarCard({ item, idx }) {
  const watermarkText = `0${idx + 1}`

  return h(
    'article',
    {
      className: 'tile fade-up chip-radar-card',
      'data-delay': idx,
      'data-testid': `chip-radar-card-${item.code}`,
      style: {
        cursor: 'default',
        display: 'flex',
        flexDirection: 'column',
        gap: 0,
        position: 'relative',
        overflow: 'hidden',
      },
    },
    // 1 · Ghost watermark.
    h(
      'span',
      {
        // Qwen R1 #3: canonical chips.jsx:188 leaves the watermark on the
        // project's `.serif` class — DO NOT override fontFamily inline.
        // Each project resolves `.serif` to the headline-grade Chinese
        // typeface (here our DESIGN-SYSTEM maps it to a bold Chinese sans
        // for impact-grade serif numerics), so an explicit Source Serif
        // override here would render a thin English glyph instead.
        className: 'serif chip-radar-watermark',
        'data-testid': 'chip-radar-watermark',
        'aria-hidden': 'true',
        style: {
          position: 'absolute',
          top: 2,
          right: 14,
          color: 'var(--ink)',
          opacity: 0.05,
          pointerEvents: 'none',
          userSelect: 'none',
        },
      },
      watermarkText
    ),
    // 2 · Code pill + industry.
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
      h(
        'span',
        {
          className: 'num chip-radar-pill',
          'data-testid': 'chip-radar-pill',
        },
        `${item.code} ${item.name}`
      ),
      h('span', { className: 'caps chip-radar-industry' }, item.industry)
    ),
    // 3 · Serif headline.
    h(
      'h4',
      {
        className: 'serif chip-radar-headline',
        style: {
          margin: '14px 0 0',
        },
      },
      item.headline
    ),
    // 4 · MiniCols histogram + label.
    h(
      'div',
      { style: { marginTop: 20 } },
      h(ChipMiniCols, { values: item.trend }),
      h(
        'span',
        {
          className: 'caps',
          'data-testid': 'chip-radar-trend-label',
          style: { display: 'block', marginTop: 8 },
        },
        item.trendLabel
      )
    ),
    // 5 · 4 stat rows.
    h(
      'div',
      { style: { marginTop: 18 } },
      item.stats.map((stat, i) =>
        h(
          'div',
          {
            key: i,
            'data-testid': 'chip-radar-stat-row',
            style: {
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              gap: 12,
              padding: '7px 0',
              borderTop: '1px solid rgba(11,18,14,0.07)',
            },
          },
          h('span', { className: 'caps chip-radar-stat-caps' }, stat.k),
          h(
            'span',
            {
              className: 'num chip-radar-stat-num',
            },
            stat.v
          )
        )
      )
    ),
    // 6 · Relation footer.
    h(
      'p',
      {
        'data-testid': 'chip-radar-relation',
        className: 'chip-radar-relation',
        style: {
          margin: '14px 0 0',
          paddingTop: 14,
          borderTop: '1px solid rgba(11,18,14,0.07)',
          color: 'var(--iron)',
        },
      },
      item.relation
    )
  )
}

export default ChipRadarCard
