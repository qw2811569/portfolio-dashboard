// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card, StaleBadge } from '../common'
import { AS_OF_FALLBACK_SUFFIX, formatAsOfMonthDay } from '../common/AsOfLabel.jsx'
import { roundForSignedDisplay } from '../../lib/numericUtils.js'
import {
  getWatchlistPriceSourceLabel,
  resolveWatchlistPriceSource,
} from '../../lib/watchlistReference.js'

/**
 * Watchlist Focus Card
 */
export function WatchlistFocus({ focus, asOfUpdateAvailability = 'available' }) {
  if (!focus) return null

  const priceSource = resolveWatchlistPriceSource(focus.item)
  const currentPrice = priceSource === 'missing' ? null : Number(focus.item.currentPrice)
  const currentPriceText = currentPrice == null ? '' : currentPrice.toLocaleString()
  const asOfLabel = formatAsOfMonthDay(focus.item.asOf)
  const priceLabel = getWatchlistPriceSourceLabel(priceSource)
  const referencePriceText =
    priceSource === 'missing'
      ? priceLabel
      : `${priceLabel} ${currentPriceText}${
          asOfLabel
            ? ` · 截至 ${asOfLabel}${focus.item.asOfIsFallback ? AS_OF_FALLBACK_SUFFIX : ''}`
            : priceSource === 'manual'
              ? ' · 日期未記錄'
              : ''
        }`
  const referencePriceAvailability =
    asOfUpdateAvailability === 'temporarily-unavailable' ? ' · 暫時無法更新' : ''

  // SWEEP-38b: round before choosing the sign so a sub-precision negative that
  // rounds to zero renders "+0.0%", not "-0.0%" (operator-preserving `>= 0`).
  const roundedUpside = focus.upside == null ? null : (roundForSignedDisplay(focus.upside, 1) ?? 0)

  return h(
    Card,
    {
      style: {
        borderLeft: `3px solid ${alpha(C.positive, '40')}`,
        marginBottom: 8,
        background: C.cardBlue,
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 8,
          flexWrap: 'wrap',
        },
      },
      h(
        'div',
        {
          'data-testid': 'watchlist-focus-copy',
          style: { flex: '1 1 220px', minWidth: 0 },
        },
        h(
          'div',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              color: C.textSec,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              letterSpacing: '0.1em',
              textTransform: 'uppercase',
            },
          },
          '焦點觀察'
        ),
        h(
          'div',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 15,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
              color: C.text,
              marginTop: 4,
              display: 'flex',
              gap: 4,
              alignItems: 'center',
              flexWrap: 'wrap',
            },
          },
          h('span', null, `${focus.item.name} ${focus.item.code}`),
          h(
            'span',
            {
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 11,
                padding: '4px 8px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: C.radii.lg,
                background: C.subtle,
                border: `1px solid ${C.border}`,
                color: C.textSec,
              },
            },
            focus.item.status || (focus.trackingCount > 0 ? '追蹤中' : '觀察中')
          )
        ),
        h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 12, color: C.textSec, marginTop: 4, lineHeight: 1.7 } },
          focus.summary
        ),
        h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 12, color: C.textMute, marginTop: 4, lineHeight: 1.7 } },
          focus.action
        )
      ),
      h(
        'div',
        { style: { display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' } },
        h(
          'span',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              padding: '4px 8px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: C.radii.lg,
              background: C.subtle,
              color: C.textSec,
              border: `1px solid ${C.borderSub}`,
            },
          },
          `${referencePriceText}${referencePriceAvailability}`
        ),
        priceSource === 'manual' && h(StaleBadge, { status: 'stale' }),
        h(
          'span',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              padding: '4px 8px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: C.radii.lg,
              background: C.subtle,
              color: C.textSec,
              border: `1px solid ${C.borderSub}`,
            },
          },
          `進場 ${focus.item.entryPrice ? focus.item.entryPrice.toLocaleString() : '未設定'}`
        ),
        h(
          'span',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              padding: '4px 8px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: C.radii.lg,
              background: C.subtle,
              color: C.textSec,
              border: `1px solid ${C.borderSub}`,
            },
          },
          roundedUpside != null
            ? `距進場 ${roundedUpside >= 0 ? '+' : ''}${roundedUpside.toFixed(1)}%`
            : (focus.relatedEvents?.length ?? 0) > 0
              ? `事件 ${focus.relatedEvents.length} 筆`
              : focus.eventsChecked
                ? '事件 0 筆'
                : '還沒有查事件'
        )
      )
    )
  )
}
