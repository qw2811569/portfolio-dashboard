/**
 * @deprecated Sprint D / A8 (2026-05-11): retired surface · canonical news
 * production path is NewsPanel → CanonicalNewsSurface → InformationTimelineSection
 * / CanonicalNewsStream. This file is kept only for legacy tests; new wiring
 * must NOT depend on it. Delete after one more sprint without external refs.
 *
 * Per docs/audits/2026-05-10-news-and-holdings-drawer-audit.md Round 2 A8.
 */
// @ts-check
import { createElement as h } from 'react'
import { C, TOKENS, alpha } from '../../theme.js'
import { Card, Button } from '../common'
import { useIsMobile } from '../../hooks/useIsMobile.js'

const lbl = {
  fontSize: 12,
  color: C.textSec,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * Render section heading text · responsive layout (mobile shows active value, desktop just title).
 * @param {{ title: string, activeValue?: string, isMobile?: boolean }} args
 */
export function renderFilterSectionHeading({ title, activeValue, isMobile }) {
  if (!isMobile) {
    return h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 14,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 600,
          color: TOKENS.ink,
          marginBottom: 8,
          fontFamily: TOKENS.fontSection,
        },
      },
      title
    )
  }

  return h(
    'div',
    {
      style: {
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'baseline',
        gap: 12,
        marginBottom: 8,
        flexWrap: 'wrap',
      },
    },
    h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 13,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 600,
          color: TOKENS.ink,
          fontFamily: TOKENS.fontSection,
        },
      },
      title
    ),
    h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 11,
          color: activeValue ? TOKENS.ink : TOKENS.iron,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          lineHeight: 1.5,
          fontFamily: TOKENS.fontBody,
        },
      },
      activeValue
    )
  )
}

/**
 * @param {{ watchlistRows?: any[], filteredEvents?: any[], newsEvents?: any[] }} args
 */
export function buildInformationFocus({
  watchlistRows = [],
  filteredEvents = [],
  newsEvents = [],
}) {
  const safeWatchlistRows = Array.isArray(watchlistRows) ? watchlistRows : []
  const safeFilteredEvents = Array.isArray(filteredEvents) ? filteredEvents : []
  const safeNewsEvents = Array.isArray(newsEvents) ? newsEvents : []
  const eventRows = safeFilteredEvents.length > 0 ? safeFilteredEvents : safeNewsEvents
  const openEventRows = eventRows.filter((event) => {
    const status = String(event?.status || '').toLowerCase()
    return status !== 'closed' && status !== 'past'
  })
  const focusWatch = safeWatchlistRows.find((item) => item?.name || item?.code)
  const focusEvent = openEventRows.find((item) => item?.title || item?.label)

  return {
    watchlistCount: safeWatchlistRows.length,
    eventCount: openEventRows.length,
    newsEventCount: safeNewsEvents.length,
    watchLabel: focusWatch
      ? `${focusWatch.name || focusWatch.code}${focusWatch.code ? ` · ${focusWatch.code}` : ''}`
      : '暫無觀察焦點',
    eventLabel: focusEvent?.title || focusEvent?.label || '近期無急件',
  }
}

/**
 * @param {{
 *   holdingCodes?: any[],
 *   watchlistRows?: any[],
 *   filteredEvents?: any[],
 *   newsEvents?: any[],
 *   onNavigateDaily?: () => void,
 * }} props
 */
export function InformationContextBand({
  holdingCodes = [],
  watchlistRows = [],
  filteredEvents = [],
  newsEvents = [],
  onNavigateDaily = () => {},
}) {
  const isMobile = useIsMobile()
  const focus = buildInformationFocus({ watchlistRows, filteredEvents, newsEvents })
  const cells = [
    {
      label: '新聞',
      value: holdingCodes.length || '自動',
      body: '先把持股相關新聞收斂成可閱讀清單。',
    },
    {
      label: '事件',
      value: focus.eventCount,
      body: focus.eventLabel,
    },
    {
      label: '觀察',
      value: focus.watchlistCount,
      body: focus.watchLabel,
    },
  ]

  return h(
    Card,
    {
      'data-testid': 'information-context-band',
      style: {
        marginBottom: 16,
        padding: isMobile ? '18px 16px' : '22px 24px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 12,
        border: `1px solid ${TOKENS.boneDeep}`,
        background: alpha(TOKENS.bone, 'f8'),
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          gap: 14,
          alignItems: isMobile ? 'flex-start' : 'center',
          flexDirection: isMobile ? 'column' : 'row',
          marginBottom: 16,
        },
      },
      h(
        'div',
        null,
        h('div', { style: { ...lbl, color: C.textSec, marginBottom: 6 } }, '情報入口'),
        h(
          'h2',
          {
            className: 'serif display-section',
            style: {
              color: TOKENS.ink,
              maxWidth: 560,
            },
          },
          '新聞、事件、觀察，先在這裡壓成一條線。'
        ),
        h(
          'div',
          {
            style: {
              marginTop: 10,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 13,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.7,
              color: TOKENS.charcoal,
              maxWidth: 620,
              fontFamily: TOKENS.fontBody,
            },
          },
          '你不用分辨該先看觀察股、事件還是新聞；這頁先整理脈絡，最後再交給收盤分析做判斷。'
        )
      ),
      h(
        Button,
        {
          type: 'button',
          onClick: onNavigateDaily,
          style: {
            minHeight: 40,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 999,
            background: alpha(TOKENS.cta, '14'),
            border: `1px solid ${alpha(TOKENS.cta, '30')}`,
            color: TOKENS.ink,
            textTransform: 'none',
            whiteSpace: 'nowrap',
          },
        },
        '查看收盤分析中的影響'
      )
    ),
    h(
      'div',
      {
        style: {
          display: 'grid',
          gridTemplateColumns: isMobile ? '1fr' : 'repeat(3, minmax(0, 1fr))',
          gap: 10,
        },
      },
      cells.map((cell) =>
        h(
          'div',
          {
            key: cell.label,
            style: {
              borderTop: `1px solid ${TOKENS.boneDeep}`,
              paddingTop: 12,
              minWidth: 0,
            },
          },
          h('div', { style: { ...lbl, color: C.textSec, marginBottom: 5 } }, cell.label),
          h(
            'div',
            {
              className: 'num',
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: isMobile ? 28 : 36,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1,
                color: cell.label === '新聞' ? TOKENS.cta : TOKENS.ink,
                marginBottom: 7,
              },
            },
            cell.value
          ),
          h(
            'div',
            {
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.7,
                color: TOKENS.charcoal,
                fontFamily: TOKENS.fontBody,
              },
            },
            cell.body
          )
        )
      )
    )
  )
}
