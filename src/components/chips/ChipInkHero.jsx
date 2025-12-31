// @ts-check
import { createElement as h } from 'react'

/**
 * §1 ink hero block — black rounded editorial anchor.
 * Per CHIPS-PAGE-DESIGN-LOCK §「契約 2」 + chips.jsx:335-357 canonical.
 *
 * @param {{
 *   headline?: string | null,
 *   headlineHighlight?: string | null, // 主流還沒換邊
 *   headlineRemainder?: string | null, // ，錢還在你的場子裡。
 *   body: string,
 *   statNumerator?: number | string | null,
 *   statDenominator?: number | string | null,
 *   statCaption?: string | null,
 *   sourceLabel?: string | null,
 *   sourceTestId?: string,
 *   showDirectionalShell?: boolean,
 *   showStat?: boolean,
 * }} props
 */
export function ChipInkHero({
  headline = null,
  headlineHighlight = null,
  headlineRemainder = null,
  body,
  statNumerator = null,
  statDenominator = null,
  statCaption = null,
  sourceLabel = null,
  sourceTestId = 'chips-ink-hero-source-mock',
  showDirectionalShell = true,
  showStat = true,
}) {
  const hasDirectionalHeadline =
    showDirectionalShell &&
    typeof headlineHighlight === 'string' &&
    typeof headlineRemainder === 'string'

  return h(
    'div',
    {
      'data-testid': 'chips-ink-hero',
      className: 'chips-ink-hero',
      style: {
        marginTop: 48,
        padding: '32px 36px 36px',
        background: 'var(--ink)',
        color: 'var(--bone-soft, #fafafa)',
        position: 'relative',
        overflow: 'hidden',
      },
    },
    h(
      'div',
      {
        className: 'chips-ink-hero-layout',
        'data-has-stat': showStat ? 'true' : 'false',
        style: {
          display: 'grid',
          gap: 32,
          alignItems: 'center',
        },
      },
      // Left column.
      h(
        'div',
        null,
        showDirectionalShell || sourceLabel
          ? h(
              'div',
              {
                className: 'chips-ink-hero-row',
                style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
              },
              showDirectionalShell
                ? h('span', {
                    'aria-hidden': 'true',
                    className: 'chips-ink-hero-dot',
                  })
                : null,
              showDirectionalShell
                ? h(
                    'span',
                    {
                      className: 'caps chips-ink-hero-kicker',
                      style: { color: 'rgba(250,250,250,0.55)' },
                    },
                    '近 5 個交易日判讀'
                  )
                : null,
              sourceLabel
                ? h(
                    'span',
                    {
                      className: 'caps chips-ink-hero-kicker',
                      'data-testid': sourceTestId,
                      style: {
                        marginLeft: showDirectionalShell ? 'auto' : 0,
                        color: 'rgba(250,250,250,0.55)',
                        overflowWrap: 'anywhere',
                        textAlign: showDirectionalShell ? 'right' : 'left',
                      },
                    },
                    sourceLabel
                  )
                : null
            )
          : null,
        h(
          'h3',
          {
            'data-testid': 'chips-ink-hero-headline',
            className: 'serif chips-ink-hero-headline',
          },
          hasDirectionalHeadline
            ? [
                // Per chips.jsx:347-351 the directional layout is:
                //   <span color=cta>主流還沒換邊</span>，<br/>錢還在你的場子裡。
                // The full-width comma ALWAYS appears between the highlight and
                // the line break. Neutral tiers use plain `headline` instead.
                h('span', { key: 'highlight', style: { color: 'var(--cta)' } }, headlineHighlight),
                '，',
                h('br', { key: 'break' }),
                headlineRemainder.replace(/^[，,]/, ''),
              ]
            : String(headline || '')
        ),
        h(
          'p',
          {
            className: 'chips-ink-hero-body',
          },
          body
        )
      ),
      // Right column: big stat exists only when measured/explicit-demo data
      // earns it. Tier 2/3 and total=0 remove the entire slot.
      showStat
        ? h(
            'div',
            { className: 'chips-ink-hero-stat-slot' },
            h(
              'div',
              {
                'data-testid': 'chips-ink-hero-stat',
                className: 'num chips-ink-hero-stat-num',
              },
              h('span', { style: { color: 'var(--cta)' } }, String(statNumerator)),
              h('span', { style: { opacity: 0.35 } }, `/${statDenominator}`)
            ),
            h(
              'span',
              {
                className: 'caps',
                'data-testid': 'chips-ink-hero-stat-caption',
                style: { display: 'block', marginTop: 12, color: 'rgba(250,250,250,0.55)' },
              },
              statCaption
            )
          )
        : null
    )
  )
}

export default ChipInkHero
