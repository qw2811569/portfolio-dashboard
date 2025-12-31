// @ts-check
import { createElement as h } from 'react'
import { ChipDivergeChart } from './ChipDivergeChart.jsx'

/**
 * §3 ChipFocusCard v2 — 2-col layout with 雙線背離圖.
 *
 * Per CHIPS-PAGE-DESIGN-LOCK §「契約 4」 + chips.jsx:256-271 canonical.
 *
 * Tone:
 *   warn → pill bg rgba(60,60,60,0.08) / color var(--negative)
 *   good → pill bg rgba(236,102,45,0.10) / color var(--cta)
 *
 * @param {{
 *   item: {
 *     code: string,
 *     name: string,
 *     tone: 'warn' | 'good',
 *     tag: string,
 *     headline: string,
 *     chartLabel: string,
 *     price: ReadonlyArray<number>,
 *     chips: ReadonlyArray<number>,
 *     body: string,
 *   },
 *   idx: number,
 * }} props
 */
export function ChipFocusCard({ item, idx }) {
  const isWarn = item.tone === 'warn'
  const accentColor = isWarn ? 'var(--negative, #3C3C3C)' : 'var(--cta)'
  // pill background moved to CSS `.chip-focus-pill[data-tone='…']` rules in WP3.

  return h(
    'article',
    {
      className: 'chip-focus fade-up',
      'data-delay': idx,
      'data-tone': item.tone,
      'data-testid': `chip-focus-${item.code}`,
      // SCAN-R4: the desktop 2-column grid lives in `.chip-focus` (index.css) and its ≤640px media query
      // collapses it to a single column. This inline style object was a byte-for-byte duplicate of the base
      // rule, and — being inline — it OVERRODE the media query (no !important on a stylesheet selector can
      // beat an inline style), so every focus card stayed crammed 2-up at 375px. Dropping it lets the class
      // (identical desktop layout) AND its mobile override both apply.
    },
    h(
      'div',
      null,
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
        h(
          'span',
          {
            className: 'num chip-focus-pill',
            'data-testid': 'chip-focus-pill',
            'data-tone': item.tone,
          },
          `${item.code} ${item.name}`
        ),
        h(
          'span',
          {
            className: 'caps chip-focus-tag',
            'data-testid': 'chip-focus-tag',
            'data-tone': item.tone,
            style: { color: accentColor },
          },
          item.tag
        )
      ),
      h(
        'h4',
        {
          className: 'serif chip-focus-headline',
          'data-testid': 'chip-focus-headline',
        },
        item.headline
      ),
      h(ChipDivergeChart, {
        price: item.price,
        chips: item.chips,
        label: item.chartLabel,
      })
    ),
    h(
      'p',
      {
        className: 'chip-focus-body',
        'data-testid': 'chip-focus-body',
        style: {
          color: 'var(--ink-soft)',
        },
      },
      item.body,
      // Per-card disclaimer (Qwen R46 #2 / LOCK 契約 8): a live card may be read
      // in isolation (screenshots, partial scroll) — the observation-not-advice
      // framing must travel WITH the card, not only in the §3 lead.
      h(
        'span',
        {
          className: 'caps',
          'data-testid': 'chip-focus-disclaimer',
          style: { display: 'block', marginTop: 10, color: 'var(--iron)' },
        },
        '觀察名單 · 不構成投資建議'
      )
    )
  )
}

export default ChipFocusCard
