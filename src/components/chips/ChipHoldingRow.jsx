// @ts-check
import { createElement as h } from 'react'
import { ChipMetricCell } from './ChipMetricCell.jsx'
import { formatAsOfMonthDay } from '../common/AsOfLabel.jsx'

/** LOCK 5.2: dates are source days, never the device clock. */
export function holdingDayLag(owningDay, sectionDay) {
  const own = formatAsOfMonthDay(owningDay)
  const section = formatAsOfMonthDay(sectionDay)
  if (!own || !section || owningDay >= sectionDay) return null
  const full = (day) =>
    `${day.slice(0, 4)}/${formatAsOfMonthDay(day)}（週${'日一二三四五六'[new Date(`${day}T00:00:00Z`).getUTCDay()]}）`
  return {
    text: `停在 ${own}`,
    title: `這檔的法人與融資資料停在 ${full(owningDay)}；其他持股已更新到 ${full(sectionDay)}。`,
  }
}

/**
 * §3 ChipHoldingRow v2 per CHIPS-PAGE-DESIGN-LOCK §「契約 5」.
 *
 * 6-col grid `64px 1fr 110px 92px 92px 92px`.
 * Each numeric cell renders a value + 64px-wide inline mini-axis below
 * it (Tufte-style 0-axis bar per chips.jsx:275-290). 融資 column uses
 * healthSign = -1 so reduction reads as orange (healthy).
 * Verdict cell prepends a 6px round dot in the verdict color before the
 * word.
 *
 * Color tone map (verdictTone → CSS var):
 *   cta       集中 → orange
 *   cta-soft  沉澱 → soft orange
 *   negative  背離 / 鬆動 → grey-negative
 *   iron      觀察 → grey
 *
 * Qwen R1 #8: mobile hides 大戶 + 融資 columns. Footnote-promised
 * behavior must actually fire — caller passes `isMobile` from useIsMobile
 * so the row + header agree.
 *
 * @param {{
 *   h: { code: string, name: string },
 *   c: {
 *     inst: number | null,
 *     big: number | null,
 *     margin: number | null,
 *     verdict: '集中' | '沉澱' | '背離' | '鬆動' | '觀察' | '資料未齊',
 *   },
 *   maxes: { inst: number, big: number, margin: number },
 *   verdictTone: 'cta' | 'cta-soft' | 'negative' | 'iron',
 *   isMobile?: boolean,
 *   isFallback?: boolean,
 *   owningDay?: string | null,
 *   sectionDay?: string | null,
 * }} props
 */
export function ChipHoldingRow({
  h: holding,
  c,
  maxes,
  verdictTone,
  isMobile = false,
  isFallback = false,
  owningDay = null,
  sectionDay = null,
}) {
  const dayLag = holdingDayLag(owningDay, sectionDay)
  const verdictColor = resolveVerdictColor(verdictTone)
  const gridTemplateColumns = isMobile
    ? '56px minmax(0, 1fr) minmax(0, 1fr) 64px'
    : '64px 1fr 110px 92px 92px 92px'

  return h(
    'div',
    {
      className: 'chip-grid chip-holding-row',
      'data-testid': `chip-holding-row-${holding.code}`,
      'data-mobile': isMobile ? 'true' : 'false',
      role: 'row',
      style: {
        display: 'grid',
        gridTemplateColumns,
        gap: 14,
        alignItems: 'center',
        padding: '12px 4px',
        borderBottom: '1px solid rgba(11,18,14,0.06)',
      },
    },
    h(
      'span',
      {
        className: 'num chip-holding-code',
        role: 'cell',
      },
      holding.code
    ),
    h(
      'span',
      {
        className: 'chip-holding-name',
        role: 'cell',
      },
      h('span', { className: 'chip-holding-name-text' }, holding.name),
      dayLag
        ? h(
            'span',
            {
              className: 'chip-holding-day-lag',
              'data-testid': 'chip-holding-day-lag',
              title: dayLag.title,
              'aria-label': dayLag.title,
            },
            dayLag.text
          )
        : null
    ),
    h(
      'div',
      { role: 'cell' },
      h(ChipMetricCell, {
        value: c.inst,
        unit: ' 張',
        digits: 0,
        max: maxes?.inst || 1,
        healthSign: 1,
        label: '法人 5 日',
      })
    ),
    isMobile
      ? null
      : h(
          'div',
          { role: 'cell', 'data-chip-col': 'big' },
          h(ChipMetricCell, {
            value: c.big,
            unit: 'pp',
            max: maxes?.big || 1,
            healthSign: 1,
            label: '大戶 3 週',
          })
        ),
    isMobile
      ? null
      : h(
          'div',
          { role: 'cell', 'data-chip-col': 'margin' },
          h(ChipMetricCell, {
            value: c.margin,
            unit: '%',
            max: maxes?.margin || 1,
            // 融資以「減少」為健康（橘色）.
            healthSign: -1,
            label: '融資 5 日',
          })
        ),
    h(
      'span',
      {
        className: 'chip-holding-verdict chip-holding-verdict-text',
        'data-testid': 'chip-holding-verdict',
        'data-verdict-tone': verdictTone,
        role: 'cell',
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: 6,
          // LOCK 契約 5 (#1318): the verdict word and the 推估 marker never split.
          // Desktop's 92px track fits them on one line; the mobile 64px track
          // fits the word line, and the marker wraps under it.
          whiteSpace: 'nowrap',
          flexWrap: 'wrap',
          rowGap: 2,
          color: verdictColor,
        },
      },
      // 6px round verdict dot.
      h('span', {
        'data-verdict-dot': 'true',
        'aria-hidden': 'true',
        className: 'chip-holding-verdict-dot',
        style: { background: verdictColor },
      }),
      c.verdict,
      // Per CHIPS-PAGE-SPEC §4.5: a verdict computed from incomplete data
      // gets a 「推估結果，僅供參考」 hint so the user never reads an
      // estimate as a measured conclusion. Rendered as a title tooltip +
      // a superscript marker so the dense table stays scannable.
      //
      // The estimate marker is provenance, not optional decoration. Keep it at
      // 375px as well; on the 64px mobile verdict track it wraps under the word so a
      // fallback row never becomes visually indistinguishable from a measured
      // verdict.
      isFallback
        ? h(
            'span',
            {
              'data-testid': 'chip-holding-fallback-hint',
              className: 'chip-holding-fallback-hint',
              title: '推估結果，僅供參考',
              'aria-label': '推估結果，僅供參考',
              style: { color: 'var(--iron)' },
            },
            '推估'
          )
        : null
    )
  )
}

function resolveVerdictColor(tone) {
  switch (tone) {
    case 'cta':
      return 'var(--cta)'
    case 'cta-soft':
      return 'var(--cta-soft, rgba(236,102,45,0.6))'
    case 'negative':
      return 'var(--negative, #3C3C3C)'
    case 'iron':
    default:
      return 'var(--iron)'
  }
}

export default ChipHoldingRow
