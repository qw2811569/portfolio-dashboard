// @ts-check
import { createElement as h, useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useOverlayIsolation } from '../../hooks/useOverlayIsolation.js'
import { C, TOKENS, alpha } from '../../theme.js'
import { Button } from '../common'
import { lockBodyScroll, unlockBodyScroll } from '../common/AppOverlay.jsx'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { formatTimelineTime, getTimelineDayLabel } from '../../lib/newsTimelineHelpers.js'
import { getDailyPromptNewsKey } from '../../lib/dailyPromptEventSelector.js'
import { sanitizeHref } from '../../lib/safeHref.js'
import { renderChip } from './NewsChip.jsx'

const lbl = {
  fontSize: 12,
  color: C.textSec,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * B-023 (full-sweep 2026-05-25): replace the existing `高影響` marker
 * with an action-timing verdict chip so the user immediately knows
 * WHEN to look at this event, not just that it matters.
 *
 *   - `先看` — high-impact OR holding-relevant events that need
 *     attention NOW.
 *   - `收盤後` — scheduled events that land after TPE close (13:30);
 *     not urgent, can wait for the daily debrief.
 *   - `背景資訊` — general market context / low-priority items.
 *
 * @param {{ impact?: string, time?: number, lane?: { code?: string } }} event
 * @returns {{ label: string, tone: 'urgent' | 'scheduled' | 'background' }}
 */
export function resolveEventVerdictChip(event) {
  const impact = String(event?.impact || '').toLowerCase()
  if (impact === 'high') return { label: '先看', tone: 'urgent' }
  const time = Number(event?.time)
  // Taiwan market closes at 13:30 (= 13.5 in fractional-hour format).
  // Events past close (e.g. after-hours earnings calls, US-overnight
  // news) earn the `收盤後` cue.
  if (Number.isFinite(time) && time >= 13.5) return { label: '收盤後', tone: 'scheduled' }
  return { label: '背景資訊', tone: 'background' }
}

const VERDICT_TONE_STYLES = {
  urgent: { color: TOKENS.cta, background: alpha(TOKENS.cta, '14'), border: TOKENS.cta },
  scheduled: {
    color: TOKENS.ink,
    background: alpha(TOKENS.ink, '08'),
    border: alpha(TOKENS.ink, '24'),
  },
  background: {
    color: C.textMute,
    background: alpha(C.textMute, '10'),
    border: alpha(C.textMute, '20'),
  },
}

/**
 * Side drawer that shows event detail · keyboard-Esc + body class side-effects.
 * @param {{
 *   event?: any,
 *   onClose?: () => void,
 *   onNavigateDaily?: (event: any) => void,
 *   reportedNewsKeys?: Set<string>,
 *   viewMode?: string,
 * }} props
 */
export function InformationEventDrawer({
  event = null,
  onClose = () => {},
  onNavigateDaily = () => {},
  reportedNewsKeys = undefined,
  viewMode = 'retail',
  returnFocus,
}) {
  const isMobile = useIsMobile()
  const open = Boolean(event)
  const panelRef = useRef(/** @type {HTMLElement | null} */ (null))
  const titleId = useId()
  const navigationRef = useRef(false)

  useEffect(() => {
    if (!open) return undefined
    lockBodyScroll()
    return unlockBodyScroll
  }, [open])
  useOverlayIsolation({
    active: open,
    container: () => panelRef.current,
    initialFocus: () => panelRef.current,
    trigger: () => returnFocus,
    restoreFocus: () =>
      navigationRef.current ? document.querySelector('.app-shell.route-content') : returnFocus,
    fallback: () => document.querySelector('[data-testid="news-panel"]'),
    onEscape: onClose,
  })

  if (!event) return null

  // A7 VM dogfood root cause (Codex 2026-05-11 rootcause investigate):
  // body.drawer-open #root sets pointer-events: none; without portaling out
  // of #root the drawer becomes its own hit-test victim — real mouse clicks
  // fall through to body, breaking the CTA. Portal to document.body matches
  // HoldingDetailPane and is what the CSS comment already assumed.
  const dayLabel = getTimelineDayLabel(event.dayOffset)
  const isReported = Boolean(reportedNewsKeys?.has(getDailyPromptNewsKey(event.raw || event)))
  const detail =
    event.detail ||
    (viewMode === 'insider-compressed'
      ? '這則事件已壓縮成組合層級資訊，只保留情境脈絡，不提供個股買賣建議。'
      : '這則沒有摘要。')
  const safeLink = sanitizeHref(event.raw?.link || event.link)

  const pane = h(
    'div',
    {
      'data-testid': 'information-event-drawer-overlay',
      onClick: onClose,
      style: {
        position: 'fixed',
        inset: 0,
        height: '100dvh',
        maxHeight: '100dvh',
        zIndex: 60,
        background: alpha(TOKENS.ink, '28'),
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'stretch',
        justifyContent: 'flex-end',
      },
    },
    h(
      'aside',
      // eslint-disable-next-line react-hooks/refs -- createElement form passes the ref object as the `ref` prop; the lint rule only recognizes the JSX ref= attribute, not h(...) prop literals (same as ThesisQuickFormModal / Dialogs)
      {
        ref: panelRef,
        'data-testid': 'information-event-drawer',
        role: 'dialog',
        'aria-modal': 'true',
        // Names the dialog by its visible <h2> title so a screen reader announces it when focus
        // moves into the (tabIndex=-1) container on open (Codex R1: a focused dialog must be named).
        'aria-labelledby': titleId,
        tabIndex: -1,
        onClick: (eventClick) => eventClick.stopPropagation(),
        style: {
          width: isMobile ? '100vw' : 'min(520px, 92vw)',
          maxHeight: '100dvh',
          height: '100dvh',
          overflowY: 'auto',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 0,
          background: TOKENS.boneSoft,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          boxShadow: '-24px 0 72px rgba(11,18,14,0.18)',
          animation: `editorial-side-drawer-in ${isMobile ? 280 : 300}ms var(--ease-out, ease-out) both`,
        },
      },
      h(
        'div',
        {
          style: {
            padding: isMobile ? '24px 24px 72px' : '34px 36px 80px',
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 16,
            },
          },
          h('div', { style: { ...lbl, color: C.textSec, marginBottom: 0 } }, '事件詳情'),
          h(
            'button',
            {
              type: 'button',
              className: 'ui-btn',
              // B-NEW-003 (full-sweep 2026-05-25): close control needs
              // an accessible name (visible "關閉" is also the
              // accessible name, but explicit aria-label hardens it
              // against future icon-only refactors) plus 44×44 tap
              // target per PR #224 R3 standard.
              'aria-label': '關閉事件詳情',
              'data-testid': 'information-event-drawer-close',
              onClick: onClose,
              style: {
                border: `1px solid ${alpha(TOKENS.ink, '14')}`,
                background: 'transparent',
                color: TOKENS.ink,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 999,
                padding: '7px 14px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                cursor: 'pointer',
                minWidth: 44,
                minHeight: 44,
              },
            },
            '關閉'
          )
        ),
        h(
          'div',
          {
            style: {
              marginTop: 28,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
            },
          },
          h('span', {
            style: {
              width: 10,
              height: 10,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 2,
              background: event.lane.color,
            },
          }),
          h(
            'span',
            { style: { ...lbl, color: event.lane.color, marginBottom: 0 } },
            event.lane.label
          ),
          // B-023: action-timing verdict chip replaces the prior
          // `高影響` marker. The chip says WHEN to read (先看/收盤後/
          // 背景資訊) instead of WHAT severity, which is more
          // actionable for the user.
          (() => {
            const verdict = resolveEventVerdictChip(event)
            const tone = VERDICT_TONE_STYLES[verdict.tone] || VERDICT_TONE_STYLES.background
            return h(
              'span',
              {
                'data-testid': 'information-event-drawer-verdict-chip',
                'data-tone': verdict.tone,
                style: {
                  marginLeft: 'auto',
                  display: 'inline-flex',
                  alignItems: 'center',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 700,
                  color: tone.color,
                  background: tone.background,
                  border: `1px solid ${tone.border}`,
                  padding: '3px 10px',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 999,
                },
              },
              verdict.label
            )
          })()
        ),
        h(
          'h2',
          {
            id: titleId,
            className: 'serif',
            style: {
              margin: '22px 0 0',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: isMobile ? 34 : 46,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              letterSpacing: 0,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.05,
              color: TOKENS.ink,
            },
          },
          safeLink
            ? h(
                'a',
                {
                  className: 'news-original-link',
                  href: safeLink,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                },
                event.title
              )
            : event.title
        ),
        h(
          'div',
          {
            className: 'num',
            style: {
              marginTop: 14,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 13,
              color: TOKENS.iron,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              letterSpacing: '0.04em',
            },
          },
          `${dayLabel.md} · 週${dayLabel.weekday} · ${formatTimelineTime(event.time)} · ${event.source}`
        ),
        event.stockCodes.length > 0 &&
          h(
            'div',
            {
              style: {
                display: 'flex',
                gap: 8,
                flexWrap: 'wrap',
                marginTop: 18,
              },
            },
            ...event.stockCodes.map((code) =>
              renderChip(code, {
                background: alpha(event.lane.color, '12'),
                border: `1px solid ${alpha(event.lane.color, '24')}`,
                color: TOKENS.ink,
              })
            )
          ),
        h(
          'div',
          {
            style: {
              marginTop: 34,
              paddingTop: 24,
              borderTop: `1px solid ${alpha(TOKENS.ink, '10')}`,
            },
          },
          h('div', { style: { ...lbl, color: C.textSec, marginBottom: 12 } }, '脈絡'),
          h(
            'p',
            {
              className: 'serif',
              style: {
                margin: 0,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: isMobile ? 21 : 24,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.55,
                color: TOKENS.charcoal,
              },
            },
            detail
          )
        ),
        h(
          'div',
          {
            style: {
              marginTop: 34,
              paddingTop: 24,
              borderTop: `1px solid ${alpha(TOKENS.ink, '10')}`,
            },
          },
          h('div', { style: { ...lbl, color: C.textSec, marginBottom: 12 } }, '下一步'),
          viewMode === 'insider-compressed' &&
            h(
              'p',
              {
                style: {
                  margin: 0,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 14,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.75,
                  color: TOKENS.charcoal,
                  fontFamily: TOKENS.fontBody,
                },
              },
              '保持組合層級觀察，收盤分析只做合規敘事與資料完整性提醒。'
            ),
          h(
            Button,
            // eslint-disable-next-line react-hooks/refs -- ticket=#1057 reason=h props carry an event handler; navigation ref is written only on click
            {
              onClick: () => {
                navigationRef.current = true
                onClose()
                onNavigateDaily(event.raw || event)
              },
              style: {
                marginTop: 18,
                background: TOKENS.cta,
                border: `1px solid ${alpha(TOKENS.cta, '40')}`,
                color: TOKENS.bone,
                textTransform: 'none',
              },
            },
            isReported ? '查看收盤分析中的影響' : '查看收盤分析'
          )
        )
      )
    )
  )

  if (typeof document === 'undefined' || !document.body) return pane
  return createPortal(pane, document.body)
}
