// @ts-check
import { createElement as h, useMemo, useState } from 'react'
// useNavigate removed — component must work without Router context (App.jsx)
import { C, alpha } from '../../theme.js'
import { AsOfLabel, Card, Button, OperatingContextCard, StaleBadge } from '../common'
import { EmptyState } from '../common/EmptyState.jsx'
import { EventsTimeline } from './EventsTimeline.jsx'
import { EventCard } from './EventCard.jsx'
import { EventsGroupSection } from './EventsGroupSection.jsx'
import { EventsFilter } from './EventsFilters.jsx'
import { groupEventCardsByWindow } from '../../lib/eventWindows.js'
import { ALL_EVENTS_FILTER_LABEL, shouldCollapseEventByDefault } from '../../lib/eventTypeMeta.js'
import {
  buildEventKey,
  resolveEventFeedMeta,
  resolveLatestOfficialEventDate,
} from '../../lib/eventsPanelHelpers.js'
import { getEventStockCodes } from '../../lib/eventUtils.js'
import { buildEventCalendarNotices } from '../../lib/eventCalendarSourceStatus.js'
import { useEventCalendarSourceStatus } from '../../hooks/useEventCalendarSourceStatus.js'

/**
 * Main Events Panel
 */
export function EventsPanel({
  filterType,
  setFilterType,
  filteredEvents,
  catalystFilter: _catalystFilter,
  setCatalystFilter: _setCatalystFilter,
  eventSourceEvents = null,
  operatingContext = null,
  viewMode = 'retail',
  insiderStockCodes = [],
  holdingCodes = [],
  holdings = [],
  calendarSourceStatus = null,
  calendarDailySnapshot = null,
  calendarAsOfDate = null,
  calendarUncheckedDividendCodes = null,
  calendarLoading = null,
}) {
  const subscribedSourceStatus = useEventCalendarSourceStatus()
  const hasExplicitStatus = Boolean(calendarSourceStatus || calendarDailySnapshot)
  const activeSourceStatus = hasExplicitStatus
    ? calendarSourceStatus
    : subscribedSourceStatus.sourceStatus
  const activeDailySnapshot = hasExplicitStatus
    ? calendarDailySnapshot
    : subscribedSourceStatus.dailySnapshot
  const activeAsOfDate = hasExplicitStatus ? calendarAsOfDate : subscribedSourceStatus.asOfDate
  const activeFinMindMaintenance = hasExplicitStatus
    ? false
    : subscribedSourceStatus.finmindMaintenance
  const activeUncoveredHolidayYears = hasExplicitStatus
    ? []
    : subscribedSourceStatus.uncoveredHolidayYears
  const activeUncheckedDividendCodes = Array.isArray(calendarUncheckedDividendCodes)
    ? calendarUncheckedDividendCodes
    : hasExplicitStatus
      ? []
      : subscribedSourceStatus.uncheckedDividendCodes
  const insiderViewMode = viewMode === 'insider-compressed' || viewMode === 'insider'
  const normalizedInsiderCodes = (Array.isArray(insiderStockCodes) ? insiderStockCodes : [])
    .map((code) => String(code || '').trim())
    .filter(Boolean)
  function isInsiderSelfStock(event) {
    if (!insiderViewMode || !normalizedInsiderCodes.length) return false
    return getEventStockCodes(event).some((stock) => {
      const stockCode = String(stock || '')
        .replace(/[^A-Z0-9]/gi, '')
        .toUpperCase()
      return normalizedInsiderCodes.some((code) => stockCode.includes(code.toUpperCase()))
    })
  }
  const [showInformational, setShowInformational] = useState(false)
  const resolvedHoldingCodes = useMemo(() => {
    if (Array.isArray(holdingCodes) && holdingCodes.length > 0) return holdingCodes
    return (Array.isArray(holdings) ? holdings : []).map((holding) => holding?.code).filter(Boolean)
  }, [holdingCodes, holdings])
  const isLoading =
    typeof calendarLoading === 'boolean'
      ? calendarLoading
      : subscribedSourceStatus.loading ||
        (resolvedHoldingCodes.length > 0 && !subscribedSourceStatus.hasFetched)
  const eventCards = (Array.isArray(filteredEvents) ? filteredEvents : []).filter(
    (event) => event?.recordType !== 'news'
  )
  const sourceEvents = Array.isArray(eventSourceEvents) ? eventSourceEvents : eventCards
  const eventFeedMeta = resolveEventFeedMeta(sourceEvents, new Date(), {
    dailySnapshot: activeDailySnapshot,
  })
  const latestOfficialEventDate = resolveLatestOfficialEventDate(sourceEvents)
  const statusNotices = buildEventCalendarNotices({
    sourceStatus: activeSourceStatus,
    finmindMaintenance: activeFinMindMaintenance,
    dailySnapshot: activeDailySnapshot,
    asOfDate: activeAsOfDate,
    uncoveredHolidayYears: activeUncoveredHolidayYears,
    uncheckedDividendCodes: activeUncheckedDividendCodes,
    latestOfficialEventDate,
  })
  // Same order as the grouped list: upcoming first, expired last.
  const informationalCards = groupEventCardsByWindow(
    eventCards.filter((event) => shouldCollapseEventByDefault(event))
  ).flatMap((group) => group.items)
  const isAllFilter =
    !filterType ||
    filterType === ALL_EVENTS_FILTER_LABEL ||
    String(filterType).trim().toLowerCase() === 'all'
  const primaryCards = isAllFilter
    ? eventCards.filter((event) => !shouldCollapseEventByDefault(event))
    : eventCards
  const primaryCardGroups = groupEventCardsByWindow(primaryCards)

  return h(
    'div',
    { 'data-testid': 'events-panel', style: { maxWidth: '100%', overflowX: 'hidden' } },
    h(
      'section',
      { 'data-testid': 'events-hero', style: { marginBottom: 16 } },
      h('div', { className: 'caps', style: { color: C.textMute, marginBottom: 6 } }, '事件'),
      h(
        'h2',
        { className: 'serif display-soft', style: { margin: 0, color: C.text } },
        '事件來之前，先看清楚。'
      ),
      h(
        'p',
        {
          style: {
            margin: '8px 0 0',
            color: C.textSec,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 14,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.6,
            maxWidth: 640,
          },
        },
        '財報、股東會、總經 — 未來會影響部位的事，這裡排好順序。'
      )
    ),
    h(OperatingContextCard, { context: operatingContext, countLabelMode: 'explicit' }),
    h(
      'div',
      {
        style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' },
      },
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      h('div', { style: { fontSize: 12, color: C.textMute, fontWeight: 600 } }, '資料狀態'),
      h(StaleBadge, {
        status: eventFeedMeta.status,
        showFresh: true,
        title: 'events feed freshness',
      }),
      h(AsOfLabel, {
        label: '事件來源',
        resolvedTradingDay: eventFeedMeta.resolvedTradingDay,
        isFallback: eventFeedMeta.isFallback,
        fallbackLag: eventFeedMeta.fallbackLag,
        updateAvailability: eventFeedMeta.updateAvailability,
      })
    ),
    statusNotices.length > 0 &&
      h(
        'div',
        {
          className: 'events-source-status-notice',
          'data-testid': 'events-source-status-notice',
          role: 'status',
        },
        statusNotices.map((item, idx) =>
          h(
            'span',
            { key: item.key || idx },
            idx > 0 ? ' ' : '',
            item.text,
            item.linkText && item.linkHref
              ? h(
                  'a',
                  {
                    href: item.linkHref,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    style: { color: 'inherit', textDecoration: 'underline' },
                  },
                  item.linkText
                )
              : null,
            item.suffix || ''
          )
        )
      ),
    // Filter buttons
    h(EventsFilter, { filterType, setFilterType }),

    h(EventsTimeline, {
      events: eventCards,
      summaryCount: eventCards.length,
      holdingCodes: resolvedHoldingCodes,
      loading: isLoading,
    }),

    // Events list — empty state (suppress while initial calendar fetch is still in flight)
    !isLoading &&
      primaryCards.length === 0 &&
      informationalCards.length === 0 &&
      (!isAllFilter
        ? h(EmptyState, {
            resource: 'events',
            title: '這個分類沒有事件。',
            description: '',
          })
        : h(EmptyState, { resource: 'events' })),

    isAllFilter &&
      informationalCards.length > 0 &&
      h(
        Card,
        {
          variant: 'subtle',
          style: {
            marginBottom: 8,
            borderLeft: `2px solid ${alpha(C.textMute, '38')}`,
          },
          'data-testid': 'events-informational-collapse',
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            },
          },
          h(
            'div',
            null,
            h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { style: { fontSize: 12, fontWeight: 600, color: C.text } },
              `資訊型 · ${informationalCards.length} 則`
            ),
            h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { style: { fontSize: 12, color: C.textMute, marginTop: 4, lineHeight: 1.6 } },
              '資訊型提醒預設摺疊，因為它們通常只需要備查，不需要重看論述。'
            )
          ),
          h(
            Button,
            {
              onClick: () => setShowInformational((value) => !value),
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: C.radii.lg,
                padding: '4px 10px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 600,
                cursor: 'pointer',
                border: `1px solid ${C.border}`,
                background: showInformational ? C.surfaceMuted : 'transparent',
                color: C.textSec,
              },
            },
            showInformational ? '收合資訊型' : '展開資訊型'
          )
        )
      ),

    // Events list
    primaryCardGroups.map((group) =>
      h(EventsGroupSection, {
        key: group.key,
        group,
        insiderViewMode,
        isInsiderSelfStock,
        defaultOpen: false,
      })
    ),

    isAllFilter &&
      showInformational &&
      informationalCards.map((event, index) =>
        h(EventCard, {
          key: `${buildEventKey(event, index)}::informational`,
          event,
        })
      )
  )
}
