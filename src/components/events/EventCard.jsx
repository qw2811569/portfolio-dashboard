// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card } from '../common'
import { EventCountdownBadge } from './EventCountdownBadge.jsx'
import { EventContextBlock } from './EventContextBlock.jsx'
import { calculateEventCountdown } from '../../lib/eventCountdown.js'
import { isClosedEvent, needsStockCodeForPrediction } from '../../lib/eventUtils.js'
import { APP_LABELS } from '../../lib/appMessages.js'
import { formatMeetingChangeNoticeParts } from '../../lib/meetingChangeNotice.js'
import {
  IMPACT_META,
  formatEventSource,
  formatEventDisplayDate,
  getEventStyle,
  getEventTypeMeta,
  getPredictionMeta,
  getReviewMeta,
} from '../../lib/eventsPanelHelpers.js'

/**
 * News-driven event card — primary visual unit on the events panel.
 * Extracted in Phase 0.6 R3 (codebase rules charter / docs/audits/2026-05-03).
 */
export function NewsEventCard({
  event,
  onToggle,
  insiderViewMode = false,
  isInsiderSelfStock = false,
  isFocused = false,
}) {
  if (!event) return null
  const eventMeta = getEventTypeMeta(event)
  const typeStyle = getEventStyle(event)
  const impactMeta = IMPACT_META[event.impact] || IMPACT_META.neutral
  const predictionMeta = getPredictionMeta(event, { insiderViewMode, isInsiderSelfStock })
  const countdown = calculateEventCountdown(event)
  const reviewMeta = getReviewMeta(event, { lifecycle: countdown.lifecycle })
  const title = event.label || event.title || '未命名事件'
  const subtitle = event.sub || event.detail || ''
  const reviewSummary = [event.actualNote, event.lessons].filter(Boolean).join('｜')
  const displayDate = formatEventDisplayDate(event)
  const isScored = typeof event.correct === 'boolean'
  const changeNotice = formatMeetingChangeNoticeParts(event.meetingChangeNotice)
  const statusNote = [
    isClosedEvent(event) ? event.autoClosedReason : null,
    isScored ? null : event.unscoredReason,
    event.status === 'pending' && countdown.daysUntil < 0 && needsStockCodeForPrediction(event)
      ? APP_LABELS.eventNeedsStockCode
      : null,
  ]
    .filter(Boolean)
    .join('｜')

  return h(
    Card,
    {
      'data-focused': isFocused ? 'true' : undefined,
      tabIndex: isFocused ? -1 : undefined,
      style: {
        marginBottom: 8,
        border: `1px solid ${isFocused ? C.cta : C.border}`,
        borderLeft: `2px solid ${isFocused ? C.cta : event.urgent ? C.textSec : alpha(C.charcoal, '32')}`,
        cursor: onToggle ? 'pointer' : 'default',
      },
      onClick: onToggle,
    },
    h(
      'div',
      {
        style: { display: 'flex', gap: 8, alignItems: 'flex-start' },
      },
      h(
        'div',
        { style: { minWidth: 48 } },
        h(
          'div',
          {
            style: {
              background: event.urgent ? C.upBg : typeStyle.background,
              color: C.textSec,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
              padding: '4px 8px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 4,
              textAlign: 'center',
              marginBottom: 4,
            },
          },
          eventMeta.label
        ),
        h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 11, color: C.textMute, textAlign: 'center', lineHeight: 1.4 } },
          displayDate
        )
      ),
      h(
        'div',
        { style: { flex: 1 } },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
            },
          },
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('div', { style: { fontSize: 12, fontWeight: 500, color: C.text } }, title),
          h(
            'div',
            { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
            event?.needsThesisReview &&
              h(
                'span',
                {
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 11,
                    padding: '4px 8px',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: 8,
                    background: alpha(C.charcoal, '08'),
                    color: C.textSec,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontWeight: 700,
                  },
                },
                '重看投資理由'
              ),
            !event?.needsThesisReview &&
              h(
                'span',
                {
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 11,
                    padding: '4px 8px',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: 8,
                    background: alpha(C.charcoal, '08'),
                    color: C.textSec,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontWeight: 700,
                  },
                },
                '資訊備查'
              ),
            h(EventCountdownBadge, { countdown })
          )
        ),
        subtitle
          ? h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { style: { fontSize: 12, color: C.textMute, marginTop: 4, lineHeight: 1.6 } },
              subtitle
            )
          : null,
        changeNotice
          ? h(
              'div',
              {
                className: 'event-card-change-notice',
                'data-testid': 'event-change-notice',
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
                      onClick: (e) => e.stopPropagation(),
                    },
                    changeNotice.titleText
                  )
                : changeNotice.titleText,
              changeNotice.suffix
            )
          : null,
        h(EventContextBlock, { event }),
        h(
          'div',
          {
            style: {
              display: 'flex',
              gap: 4,
              flexWrap: 'wrap',
              marginTop: 4,
              alignItems: 'center',
            },
          },
          h(
            'span',
            {
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 11,
                padding: '4px 8px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 8,
                background: impactMeta.bg,
                color: impactMeta.color,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 600,
              },
            },
            impactMeta.label
          ),
          predictionMeta &&
            h(
              'span',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  padding: '4px 8px',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  background: predictionMeta.bg,
                  color: predictionMeta.color,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 600,
                },
              },
              predictionMeta.label
            ),
          h(
            'span',
            {
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 11,
                padding: '4px 8px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 8,
                background: reviewMeta.bg,
                color: reviewMeta.color,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 600,
              },
            },
            reviewMeta.label
          ),
          h(
            'span',
            {
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 11,
                padding: '4px 8px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 8,
                background: alpha(C.textMute, '12'),
                color: C.textMute,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 600,
              },
            },
            formatEventSource(event.source)
          )
        ),
        predictionMeta &&
          h(
            'div',
            {
              style: {
                marginTop: 8,
                padding: '8px 0 0',
                borderTop: `1px solid ${C.borderSub}`,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                color: C.textSec,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.6,
              },
            },
            `預測：${predictionMeta.label.replace('預測', '')}`,
            event.predReason ? `｜${event.predReason}` : ''
          ),
        reviewSummary &&
          h(
            'div',
            {
              style: {
                marginTop: 8,
                padding: '8px 0 0',
                borderTop: `1px solid ${C.borderSub}`,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                color: C.textSec,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.6,
              },
            },
            `驗證：${reviewSummary}`
          ),
        statusNote &&
          h(
            'div',
            { className: 'event-card-status-note', 'data-testid': 'event-status-note' },
            statusNote
          )
      )
    )
  )
}

/**
 * Backward-compatible export name for existing tests/imports.
 */
export const EventCard = NewsEventCard
