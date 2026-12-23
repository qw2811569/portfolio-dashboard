// @ts-check
import { createElement as h } from 'react'
import { C, TOKENS, alpha } from '../../theme.js'
import { Button } from '../common'
import {
  classifyNewsPriority,
  formatDateTime,
  inferImpact,
  normalizeSourceLabel,
  summarizeItem,
} from '../../lib/newsPanelHelpers.js'
import { sanitizeHref } from '../../lib/safeHref.js'
import { renderChip } from './NewsChip.jsx'

const IMPACT_COPY = {
  positive: '利多',
  negative: '利空',
  neutral: '中性',
}

/**
 * Article-style news card with impact pill, related stocks, mark-read + navigate-to-daily CTA.
 * @param {{
 *   item: any,
 *   isRead?: boolean,
 *   isLast?: boolean,
 *   isMobile?: boolean,
 *   onToggleRead?: (item: any) => void,
 *   onNavigateDaily?: (item: any) => void,
 *   holdingCodes?: ReadonlyArray<string>,
 * }} props
 */
export function NewsFeedCard({
  item,
  isRead = false,
  isLast = false,
  isMobile = false,
  onToggleRead = () => {},
  onNavigateDaily = () => {},
  // B-015 (full-sweep 2026-05-25): the priority tier classifier
  // reads holdingCodes to decide whether this item is
  // user-portfolio-relevant. Default empty array preserves the
  // legacy `general` classification for callers that don't supply.
  holdingCodes = [],
}) {
  const suppressImpact = Boolean(item?.suppressImpactJudgment || item?.isRelatedSelfStock)
  // item.link is an untrusted RSS <link> (api/cron/collect-news.js) — only allow a
  // script-safe scheme through to the <a href>, else render an inert (hrefless) title.
  const safeLink = sanitizeHref(item?.link)
  const impact = inferImpact(item)
  // B-015: priority tier drives the visual weight of the card via
  // `data-priority-tier` + opacity / accent-bar styling.
  const priorityTier = classifyNewsPriority(item, impact, holdingCodes)
  // 2026-06-11 per NEWS-PAGE-DESIGN-LOCK §「契約 1」/ NEWS-PAGE-SPEC §2.2:
  //   up   chip: bg = 橘 10% · color = var(--cta) 橘文字
  //   warn chip: bg = 灰 08% · color = var(--negative) 灰文字（**不是紅**）
  // Prior code used `color: TOKENS.ink` (黑字) for both tones — that violates
  // the design's 紅線「跌幅 ticker chip 不能用紅 — 不放大焦慮」AND erases
  // the tone color the spec explicitly requires (灰 vs 橘). Black text reads
  // as "serious alert" on the negative chip; orange text carries the
  // product's "順風" semantic on the positive one. Locked by
  // tests/design-fidelity/news.test.jsx.
  const impactTone =
    impact === 'positive'
      ? {
          label: IMPACT_COPY.positive,
          bg: alpha(TOKENS.cta, '10'),
          color: TOKENS.cta,
          border: alpha(TOKENS.cta, '28'),
        }
      : impact === 'negative'
        ? {
            label: `▼ ${IMPACT_COPY.negative}`,
            bg: alpha(TOKENS.charcoal, '08'),
            color: TOKENS.negative,
            border: alpha(TOKENS.charcoal, '24'),
          }
        : {
            label: IMPACT_COPY.neutral,
            bg: alpha(TOKENS.boneDeep, 'd6'),
            color: C.textSec,
            border: alpha(TOKENS.charcoal, '16'),
          }

  // B-015: tier-driven visual weight. Holding-relevant items get a
  // left-border accent in the CTA tone + full opacity. Noise items
  // dim to 0.65 opacity so they recede in scanning. General items
  // keep the existing neutral treatment.
  const priorityAccentBorder =
    priorityTier === 'holding'
      ? `4px solid ${TOKENS.cta}`
      : priorityTier === 'noise'
        ? `4px solid transparent`
        : `4px solid transparent`
  const priorityOpacity = priorityTier === 'noise' ? 0.65 : 1

  return h(
    'article',
    {
      'data-testid': 'news-article-card',
      'data-priority-tier': priorityTier,
      style: {
        padding: '24px 0 16px 12px',
        borderLeft: priorityAccentBorder,
        borderBottom: isLast ? 'none' : `1px solid ${TOKENS.boneDeep}`,
        opacity: priorityOpacity,
      },
    },
    h(
      'div',
      {
        'data-testid': 'news-article-row',
        style: {
          display: 'flex',
          justifyContent: isMobile ? 'flex-start' : 'space-between',
          alignItems: isMobile ? 'stretch' : 'flex-start',
          gap: isMobile ? 12 : 16,
          flexWrap: isMobile ? 'nowrap' : 'wrap',
          flexDirection: isMobile ? 'column' : 'row',
        },
      },
      h(
        'div',
        {
          'data-testid': 'news-article-main',
          style: { flex: 1, minWidth: isMobile ? 0 : 280 },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              gap: 8,
              flexWrap: 'wrap',
              alignItems: 'center',
              marginBottom: 12,
            },
          },
          renderChip(normalizeSourceLabel(item.source), {
            background: alpha(TOKENS.warning, '18'),
            border: `1px solid ${alpha(TOKENS.warning, '24')}`,
            color: TOKENS.ink,
          }),
          !suppressImpact &&
            renderChip(
              impactTone.label,
              {
                background: impactTone.bg,
                color: impactTone.color,
                border: `1px solid ${impactTone.border}`,
              },
              `${item?.id || item?.link || ''}-impact`,
              {
                testId: 'news-card-impact-chip',
                dataAttrs: { 'data-impact': impact },
              }
            )
        ),
        h(
          'a',
          {
            href: safeLink || undefined,
            target: safeLink ? '_blank' : undefined,
            rel: safeLink ? 'noopener noreferrer' : undefined,
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 26,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
              color: TOKENS.ink,
              textDecoration: 'none',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.08,
              fontFamily: TOKENS.fontSection,
              display: 'block',
              textDecorationLine: isRead ? 'line-through' : 'none',
              opacity: isRead ? 0.62 : 1,
            },
          },
          item.title
        ),
        summarizeItem(item) &&
          h(
            'div',
            {
              style: {
                marginTop: 8,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 14,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.7,
                color: TOKENS.charcoal,
                fontFamily: TOKENS.fontBody,
                maxWidth: 560,
                textDecorationLine: isRead ? 'line-through' : 'none',
                opacity: isRead ? 0.72 : 1,
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              },
            },
            summarizeItem(item)
          ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              gap: 8,
              flexWrap: 'wrap',
              marginTop: 12,
            },
          },
          ...(item.relatedStocks || []).map((stock) =>
            renderChip(
              `${stock.code} ${stock.name}`,
              {
                background: alpha(C.surface, 'f2'),
                color: C.textSec,
                border: `1px solid ${C.border}`,
              },
              stock.code
            )
          )
        )
      ),
      h(
        'div',
        {
          'data-testid': 'news-article-rail',
          style: {
            width: isMobile ? '100%' : 170,
            flexShrink: isMobile ? 1 : 0,
            display: 'flex',
            flexDirection: isMobile ? 'row' : 'column',
            flexWrap: isMobile ? 'wrap' : 'nowrap',
            justifyContent: isMobile ? 'space-between' : 'flex-start',
            alignItems: isMobile ? 'center' : 'flex-end',
            gap: 8,
          },
        },
        h(
          'div',
          {
            style: {
              width: isMobile ? '100%' : 'auto',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              letterSpacing: '0.18em',
              textTransform: 'uppercase',
              color: C.textSec,
              fontFamily: TOKENS.fontCaption,
              fontVariantNumeric: 'tabular-nums',
            },
          },
          formatDateTime(item.pubDate)
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'ui-btn',
            onClick: () => onToggleRead(item),
            style: {
              border: `1px solid ${C.border}`,
              background: isRead ? C.surfaceMuted : alpha(C.surface, 'ed'),
              color: isRead ? C.textSec : C.textSec,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              padding: '8px 12px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              fontFamily: TOKENS.fontBody,
              fontVariantNumeric: 'tabular-nums',
              cursor: 'pointer',
            },
          },
          isRead ? '已看' : '標記已看'
        ),
        !suppressImpact &&
          h(
            Button,
            {
              onClick: () => onNavigateDaily(item),
              style: {
                background: TOKENS.cta,
                border: `1px solid ${alpha(TOKENS.cta, '40')}`,
                color: TOKENS.ink,
                textTransform: 'none',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                letterSpacing: '0.02em',
                padding: '8px 12px',
                width: isMobile ? 'auto' : '100%',
                justifyContent: 'center',
              },
            },
            '→ 判讀影響'
          )
      )
    )
  )
}
