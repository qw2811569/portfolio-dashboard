// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { resolveTone } from '../../lib/toneResolver.js'
import { formatMeetingChangeNoticeParts } from '../../lib/meetingChangeNotice.js'
import { toNullableNumber, roundForSignedDisplay } from '../../lib/numericUtils.js'
import {
  getWatchlistPriceSourceLabel,
  resolveWatchlistPriceSource,
} from '../../lib/watchlistReference.js'
import { AsOfLabel } from '../common/AsOfLabel.jsx'
import { Card, Button, StaleBadge } from '../common'

const bgTints = [C.raised, C.surface, C.raised]

/** Distance at which the bar is full. A larger distance is only told by the number. */
const ENTRY_BAR_SCALE_PCT = 30

/** The bar starts at the entry price in the middle: right = above, left = below. */
function getEntryBarStyle(distancePct) {
  const width = (Math.min(Math.abs(distancePct), ENTRY_BAR_SCALE_PCT) / ENTRY_BAR_SCALE_PCT) * 50
  return { left: `${distancePct < 0 ? 50 - width : 50}%`, width: `${width}%` }
}

/**
 * Single Watchlist Row
 */
export function WatchlistRow({
  item,
  index,
  relatedEvents,
  eventsChecked = false,
  hits,
  misses,
  pendingCount,
  trackingCount,
  expanded,
  onToggle,
  onEdit,
  onDelete,
  compactActions = false,
  asOfUpdateAvailability = 'available',
}) {
  if (!item) return null

  const w = item
  const asOf = w.asOf || null
  const asOfIsFallback = Boolean(w.asOfIsFallback)
  const priceSource = resolveWatchlistPriceSource(w)
  const currentPrice = priceSource === 'missing' ? null : Number(w.currentPrice)
  const entryPrice = toNullableNumber(w.entryPrice) ?? 0
  const priceLabel = getWatchlistPriceSourceLabel(priceSource)
  const entryDistancePct =
    entryPrice > 0 && currentPrice ? ((currentPrice - entryPrice) / entryPrice) * 100 : null
  // SWEEP-38b: round to display precision BEFORE choosing the sign so a
  // sub-precision negative that rounds to zero renders "+0.0%", not "-0.0%".
  // Round only for the DISPLAY text; the raw entryDistancePct still drives the
  // entry-status bands and the bar below (which need the unrounded magnitude).
  const roundedEntryDistancePct =
    entryDistancePct == null ? null : (roundForSignedDisplay(entryDistancePct, 1) ?? 0)
  const entryDistanceText =
    roundedEntryDistancePct == null
      ? '—'
      : `${roundedEntryDistancePct >= 0 ? '+' : ''}${roundedEntryDistancePct.toFixed(1)}%`
  const entryStatus =
    entryDistancePct == null
      ? '觀察中'
      : Math.abs(entryDistancePct) <= 5
        ? '接近'
        : entryDistancePct > 0
          ? '高於'
          : '低於'
  const entryBar = entryDistancePct == null ? null : getEntryBarStyle(entryDistancePct)
  const sc = resolveTone(w.scKey, 'info')
  const isWExp = expanded

  // B-NEW-002 (full-sweep 2026-05-25): the toggle area was a bare
  // <div onClick> with no role / tabindex / keyboard handler, so
  // screen-reader users couldn't perceive it as interactive and
  // keyboard-only users couldn't reach it. A native <button> would
  // invalidate the nested edit/delete buttons (HTML disallows nested
  // interactive elements), so apply the full role/tabindex/keyboard
  // contract instead. `aria-expanded` reflects state, `aria-label`
  // names the row, `onKeyDown` translates Enter/Space to onToggle.
  const accessibleName = `${w.name || ''} ${w.code || ''}`.trim() || '展開觀察清單項目'
  const handleToggleKeyDown = (event) => {
    // B-NEW-002 R2 (Codex R1 finding 2 · 2026-05-25): when Enter /
    // Space lands on a nested interactive (edit / delete <Button>),
    // the keydown bubbles to this parent — without the guard the
    // parent would (a) toggle the row alongside the child action,
    // and (b) call preventDefault on Space, suppressing the child
    // button's native Space activation. The currentTarget/target
    // identity check is the standard React/DOM idiom for "only my
    // own keypress, not a bubbled one".
    if (event.currentTarget !== event.target) return
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
      event.preventDefault()
      onToggle?.()
    }
  }
  return h(
    Card,
    {
      className: 'card-hover-lift',
      style: {
        background: bgTints[index % 3],
        marginBottom: 8,
      },
    },
    h(
      'div',
      {
        'data-testid': 'watchlist-row-toggle',
        role: 'button',
        tabIndex: 0,
        'aria-expanded': isWExp ? 'true' : 'false',
        'aria-label': accessibleName,
        onClick: onToggle,
        onKeyDown: handleToggleKeyDown,
        style: { cursor: 'pointer' },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 8,
          },
        },
        h(
          'div',
          { style: { flex: 1, minWidth: 0 } },
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 16, fontWeight: 600, color: C.text } },
            w.name,
            h(
              'span',
              {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                style: { fontSize: 12, color: C.textMute, fontWeight: 400, marginLeft: 4 },
              },
              w.code
            ),
            relatedEvents.length > 0 &&
              h(
                'span',
                {
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 11,
                    padding: '4px 8px',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: 3,
                    marginLeft: 4,
                    background: alpha(C.iron, '12'),
                    color: C.textSec,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontWeight: 500,
                  },
                },
                hits > 0 && `✓${hits}`,
                misses > 0 && ` ✗${misses}`,
                pendingCount > 0 && ` ⏳${pendingCount}`,
                trackingCount > 0 && ` 👁${trackingCount}`
              )
          ),
          h(
            'div',
            {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              style: { fontSize: 12, color: C.textMute, marginTop: 4, lineHeight: 1.6 },
            },
            w.catalyst || '尚未補上催化劑',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            h('span', { style: { fontSize: 11 } }, isWExp ? '▲' : '▼')
          )
        ),
        (!compactActions || isWExp) &&
          h(
            'div',
            { style: { display: 'flex', gap: 4, alignItems: 'center' } },
            h(
              Button,
              {
                onClick: (e) => {
                  e.stopPropagation()
                  onEdit()
                },
                style: {
                  padding: '4px 8px',
                  background: 'transparent',
                  border: `1px solid ${C.border}`,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  color: C.textMute,
                  cursor: 'pointer',
                },
              },
              '編輯'
            ),
            h(
              Button,
              {
                onClick: (e) => {
                  e.stopPropagation()
                  onDelete()
                },
                style: {
                  padding: '4px 8px',
                  background: 'transparent',
                  border: `1px solid ${C.up}`,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  color: C.textSec,
                  cursor: 'pointer',
                },
              },
              '刪除'
            )
          ),
        h(
          'span',
          {
            style: {
              background: C.subtle,
              color: C.textSec,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 500,
              border: `1px solid ${C.border}`,
              padding: '4px 8px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: C.radii.lg,
              flexShrink: 0,
            },
          },
          w.status || '觀察中'
        )
      ),
      h(
        'div',
        {
          style: { display: 'flex', gap: 16, marginTop: 12, flexWrap: 'wrap' },
        },
        h(
          'div',
          null,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, priceLabel),
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 17, fontWeight: 600, color: C.text } },
            currentPrice != null ? currentPrice.toLocaleString() : '—'
          ),
          priceSource === 'market' || priceSource === 'intraday'
            ? h(AsOfLabel, {
                resolvedTradingDay: asOf,
                isFallback: asOfIsFallback,
                label: `${priceLabel} ·`,
                updateAvailability: asOfUpdateAvailability,
              })
            : priceSource === 'manual'
              ? h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      marginTop: 4,
                      flexWrap: 'wrap',
                    },
                  },
                  asOf
                    ? h(AsOfLabel, {
                        resolvedTradingDay: asOf,
                        label: '手動紀錄 ·',
                      })
                    : h(
                        'span',
                        {
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          style: { fontSize: 11, color: C.textMute },
                        },
                        '手動紀錄 · 日期未記錄'
                      ),
                  h(StaleBadge, { status: 'stale' })
                )
              : asOfUpdateAvailability === 'temporarily-unavailable'
                ? h(AsOfLabel, {
                    resolvedTradingDay: null,
                    label: `${priceLabel} ·`,
                    updateAvailability: asOfUpdateAvailability,
                  })
                : h(
                    'span',
                    {
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      style: { fontSize: 11, color: C.textMute, marginTop: 4, display: 'block' },
                    },
                    '未取得報價'
                  )
        ),
        h(
          'div',
          null,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '進場價'),
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 17, fontWeight: 600, color: C.textSec } },
            entryPrice > 0 ? entryPrice.toLocaleString() : '未設定'
          )
        ),
        h(
          'div',
          null,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '距進場價'),
          h(
            'div',
            {
              'data-testid': `watchlist-entry-distance-${w.code}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              style: { fontSize: 28, lineHeight: 1, fontWeight: 800, color: C.text },
            },
            entryDistanceText
          ),
          h(
            'span',
            {
              style: {
                display: 'inline-flex',
                marginTop: 6,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 8,
                padding: '4px 8px',
                border: `1px solid ${C.border}`,
                background: alpha(C.charcoal, '08'),
                color: C.textSec,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 11,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 800,
              },
            },
            entryStatus
          )
        )
      ),
      entryBar &&
        h(
          'div',
          { style: { marginTop: 12 } },
          h(
            'div',
            {
              'data-testid': `watchlist-entry-bar-${w.code}`,
              'aria-hidden': 'true',
              style: { position: 'relative', background: C.subtle, height: 4 },
            },
            h('div', {
              style: {
                position: 'absolute',
                top: 0,
                height: '100%',
                background: alpha(sc, '60'),
                left: entryBar.left,
                width: entryBar.width,
              },
            }),
            h('div', {
              style: {
                position: 'absolute',
                top: -2,
                bottom: -2,
                left: 'calc(50% - 1px)',
                width: 2,
                background: C.textMute,
              },
            })
          ),
          h(
            'div',
            { className: 'text-xs', style: { color: C.textMute, marginTop: 4 } },
            `中線是進場價，兩端是 ±${ENTRY_BAR_SCALE_PCT}%`
          )
        ),
      h(
        'div',
        {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          style: { fontSize: 12, color: C.textMute, marginTop: 8, lineHeight: 1.7 },
        },
        w.note || '尚未補上觀察重點。'
      )
    ),

    // Expanded: Strategy tracking
    isWExp &&
      h(
        'div',
        {
          style: {
            marginTop: 8,
            padding: '8px 12px',
            background: C.surface,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: C.radii.md,
          },
        },
        relatedEvents.length === 0
          ? h(
              'div',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  color: C.textMute,
                  textAlign: 'center',
                  padding: '8px 0',
                },
              },
              eventsChecked ? '尚無相關事件預測紀錄' : '還沒有查事件'
            )
          : h(
              'div',
              null,
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 8,
                  },
                },
                h(
                  'div',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  { style: { fontSize: 12, color: C.neutralIron, fontWeight: 600 } },
                  `策略追蹤（${relatedEvents.length} 筆）`
                ),
                h(
                  'div',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  { style: { fontSize: 12 } },
                  hits > 0 &&
                    h('span', { style: { color: C.textSec, marginRight: 8 } }, `準確 ${hits}`),
                  misses > 0 &&
                    h('span', { style: { color: C.textSec, marginRight: 8 } }, `失誤 ${misses}`),
                  pendingCount + trackingCount > 0 &&
                    h(
                      'span',
                      { style: { color: C.textMute } },
                      `待處理 ${pendingCount + trackingCount}`
                    ),
                  hits + misses > 0 &&
                    h(
                      'span',
                      {
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        style: { color: C.textSec, marginLeft: 8, fontWeight: 600 },
                      },
                      `勝率 ${Math.round((hits / (hits + misses)) * 100)}%`
                    )
                )
              ),
              relatedEvents.map((e) => {
                const changeNotice = formatMeetingChangeNoticeParts(e?.meetingChangeNotice)
                return h(
                  'div',
                  {
                    key: e.id,
                    style: { padding: '8px 0', borderBottom: `1px solid ${C.borderSub}` },
                  },
                  h(
                    'div',
                    {
                      style: {
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                      },
                    },
                    h(
                      'div',
                      { style: { flex: 1 } },
                      h(
                        'div',
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        { style: { fontSize: 11, fontWeight: 500, color: C.text } },
                        e.title
                      ),
                      h(
                        'div',
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        { style: { fontSize: 11, color: C.textMute, marginTop: 4 } },
                        e.date
                      ),
                      changeNotice
                        ? h(
                            'div',
                            {
                              className: 'event-card-change-notice',
                              'data-testid': 'watchlist-event-change-notice',
                              role: 'note',
                            },
                            changeNotice.prefix,
                            changeNotice.href
                              ? h(
                                  'a',
                                  {
                                    href: changeNotice.href,
                                    target: '_blank',
                                    rel: 'noopener noreferrer',
                                    className: 'event-card-change-notice-link',
                                    onClick: (ev) => ev.stopPropagation(),
                                  },
                                  changeNotice.titleText
                                )
                              : changeNotice.titleText,
                            changeNotice.suffix
                          )
                        : null
                    ),
                    h(
                      'div',
                      {
                        style: { display: 'flex', gap: 4, alignItems: 'center', flexShrink: 0 },
                      },
                      h(
                        'span',
                        {
                          style: {
                            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                            fontSize: 11,
                            padding: '4px 8px',
                            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                            borderRadius: 3,
                            background:
                              e.pred === 'up'
                                ? C.upBg
                                : e.pred === 'down'
                                  ? C.downBg
                                  : alpha(C.ink, '10'),
                            color: e.pred === 'up' ? C.up : e.pred === 'down' ? C.down : C.charcoal,
                          },
                        },
                        `預測${e.pred === 'up' ? '看漲' : e.pred === 'down' ? '看跌' : '中性'}`
                      ),
                      e.correct === true &&
                        h(
                          'span',
                          {
                            style: {
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              fontSize: 11,
                              padding: '4px 8px',
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              borderRadius: 3,
                              background: alpha(C.iron, '12'),
                              color: C.textSec,
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              fontWeight: 600,
                            },
                          },
                          '✓ 準確'
                        ),
                      e.correct === false &&
                        h(
                          'span',
                          {
                            style: {
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              fontSize: 11,
                              padding: '4px 8px',
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              borderRadius: 3,
                              background: C.upBg,
                              color: C.textSec,
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              fontWeight: 600,
                            },
                          },
                          '✗ 失誤'
                        ),
                      e.correct == null &&
                        e.status === 'pending' &&
                        h(
                          'span',
                          {
                            style: {
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              fontSize: 11,
                              padding: '4px 8px',
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              borderRadius: 3,
                              background: alpha(C.ink, '10'),
                              color: C.textSec,
                            },
                          },
                          '待驗證'
                        ),
                      e.correct == null &&
                        e.status === 'tracking' &&
                        h(
                          'span',
                          {
                            style: {
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              fontSize: 11,
                              padding: '4px 8px',
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              borderRadius: 3,
                              background: alpha(C.ink, '10'),
                              color: C.textSec,
                            },
                          },
                          '追蹤中'
                        )
                    )
                  ),
                  h(
                    'div',
                    {
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      style: { fontSize: 12, color: C.textMute, marginTop: 4, lineHeight: 1.6 },
                    },
                    e.predReason
                  ),
                  e.actualNote &&
                    h(
                      'div',
                      {
                        style: {
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          fontSize: 12,
                          color: C.textSec,
                          marginTop: 4,
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          lineHeight: 1.6,
                          borderLeft: `2px solid ${alpha(e.correct ? C.iron : C.up, '40')}`,
                          paddingLeft: 8,
                        },
                      },
                      `結果：${e.actualNote}`
                    ),
                  Array.isArray(e.stockOutcomes) &&
                    e.stockOutcomes.length > 0 &&
                    h(
                      'div',
                      {
                        style: {
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          fontSize: 11,
                          color: C.textMute,
                          marginTop: 4,
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          lineHeight: 1.6,
                          paddingLeft: 8,
                        },
                      },
                      `逐檔結果：${e.stockOutcomes.map((o) => o.note || '').join('；')}`
                    ),
                  e.lessons &&
                    h(
                      'div',
                      {
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        style: { fontSize: 12, color: C.textSec, marginTop: 4, lineHeight: 1.6 },
                      },
                      `教訓：${e.lessons}`
                    )
                )
              })
            )
      )
  )
}
