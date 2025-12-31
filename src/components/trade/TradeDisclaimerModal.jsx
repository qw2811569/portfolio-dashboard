// @ts-check
import { useOverlayIsolation } from '../../hooks/useOverlayIsolation.js'
import { createElement as h } from 'react'
import { Button } from '../common/Base.jsx'
import { OverlayPortal } from '../common/AppOverlay.jsx'
import { C, alpha } from '../../theme.js'
import {
  TRADE_DISCLAIMER_DOC_HREF,
  TRADE_DISCLAIMER_LEGAL_SUMMARY,
  TRADE_DISCLAIMER_POINTS,
} from '../../lib/tradeCompliance.js'

/** @param {string} [mode] */
function getSubtitle(mode) {
  if (mode === 'confirm') {
    return '套用前再確認一次。這份聲明 90 天內有效，到期會再請你確認。'
  }
  return '進入交易頁前，先確認這份 90 天有效的使用聲明。'
}

/**
 * @typedef {{
 *   open?: boolean,
 *   checked?: boolean,
 *   onCheckedChange?: (checked: boolean) => void,
 *   onConfirm?: () => void,
 *   onCancel?: () => void,
 *   mode?: string,
 *   docHref?: string,
 * }} TradeDisclaimerModalProps
 *
 * @param {TradeDisclaimerModalProps} props
 */
export function TradeDisclaimerModal({
  open,
  checked = false,
  onCheckedChange = () => {},
  onConfirm = () => {},
  onCancel = () => {},
  mode = 'entry',
  docHref = TRADE_DISCLAIMER_DOC_HREF,
}) {
  useOverlayIsolation({
    active: open,
    container: () => document.querySelector('[data-testid="trade-disclaimer-dialog"]'),
    initialFocus: () => document.querySelector('[data-testid="trade-disclaimer-checkbox"]'),
    onEscape: () => document.querySelector('[data-testid="trade-disclaimer-checkbox"]')?.focus(),
  })

  if (!open) return null

  return h(
    OverlayPortal,
    {
      id: 'trade-disclaimer',
      kind: 'blocking',
      className: 'trade-disclaimer-modal',
      'data-testid': 'trade-disclaimer-modal',
      style: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: alpha(C.text, '70'),
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
      },
    },
    h(
      'div',
      {
        className: 'trade-disclaimer-dialog',
        'data-testid': 'trade-disclaimer-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'trade-disclaimer-title',
        'aria-describedby': 'trade-disclaimer-copy',
        style: {
          width: 'min(560px, 100%)',
          background: alpha(C.card, 'fc'),
          border: `1px solid ${alpha(C.amber, '32')}`,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 12,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          boxShadow: `${C.insetLine}, ${C.shadow}, 0 24px 64px ${alpha(C.text, '1f')}`,
        },
      },
      h(
        'div',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            minHeight: 44,
            padding: '0 12px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 8,
            background: C.amberBg,
            border: `1px solid ${alpha(C.amber, '28')}`,
            color: C.textSec,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 600,
            marginBottom: 12,
          },
        },
        '使用聲明 · 季度'
      ),
      h(
        'div',
        {
          id: 'trade-disclaimer-title',
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 28,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.35,
            color: C.text,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 900,
            marginBottom: 8,
          },
        },
        '這套系統是復盤工具，不是投資建議。',
        h('span', { style: { display: 'none' } }, '交易記錄僅供參考')
      ),
      h(
        'div',
        {
          id: 'trade-disclaimer-copy',
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 13,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.8,
            color: C.textSec,
            marginBottom: 16,
          },
        },
        getSubtitle(mode)
      ),
      h(
        'div',
        {
          style: {
            display: 'grid',
            gap: 10,
            marginBottom: 16,
          },
        },
        TRADE_DISCLAIMER_POINTS.map((point, index) =>
          h(
            'div',
            {
              key: `trade-disclaimer-point-${index}`,
              style: {
                display: 'grid',
                gridTemplateColumns: '20px 1fr',
                gap: 10,
                alignItems: 'start',
                padding: '12px 14px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 12,
                background: index === 2 ? alpha(C.amber, '14') : C.card,
                border: `1px solid ${index === 2 ? alpha(C.amber, '24') : C.border}`,
              },
            },
            h(
              'span',
              {
                'aria-hidden': 'true',
                style: {
                  color: index === 2 ? C.amber : C.orange,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 16,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.4,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 700,
                },
              },
              '•'
            ),
            h(
              'span',
              {
                style: {
                  color: C.textSec,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 13,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.8,
                },
              },
              point
            )
          )
        )
      ),
      h(
        'label',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            minHeight: 52,
            padding: '12px 14px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 12,
            border: `1px solid ${checked ? alpha(C.orange, '34') : C.border}`,
            background: checked ? alpha(C.orange, '12') : C.subtle,
            cursor: 'pointer',
            marginBottom: 16,
          },
        },
        h('input', {
          type: 'checkbox',
          checked,
          autoFocus: true,
          onChange: (/** @type {{ target: HTMLInputElement }} */ event) =>
            onCheckedChange(Boolean(event.target.checked)),
          'data-testid': 'trade-disclaimer-checkbox',
          style: {
            width: 20,
            height: 20,
            accentColor: C.orange,
            margin: 0,
            flexShrink: 0,
          },
        }),
        h(
          'span',
          {
            style: {
              color: C.text,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 14,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.6,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
            },
          },
          '我已閱讀並同意上述條款'
        )
      ),
      h(
        'div',
        {
          style: {
            padding: '12px 14px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 12,
            border: `1px solid ${C.border}`,
            background: C.card,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.75,
            color: C.textMute,
            marginBottom: 16,
          },
        },
        TRADE_DISCLAIMER_LEGAL_SUMMARY,
        ' ',
        h(
          'a',
          {
            href: docHref,
            target: '_blank',
            rel: 'noreferrer',
            style: {
              color: C.textSec,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
              textDecoration: 'underline',
              textUnderlineOffset: 3,
            },
          },
          '法律相關詳情'
        )
      ),
      h(
        'div',
        {
          style: {
            display: 'grid',
            gap: 8,
          },
        },
        h(
          Button,
          {
            'data-testid': 'trade-disclaimer-enter-btn',
            onClick: onConfirm,
            disabled: !checked,
            variant: 'filled',
            color: 'blue',
            size: 'lg',
            style: {
              width: '100%',
              minHeight: 48,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 12,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              boxShadow: checked ? `${C.insetLine}, ${C.shadow}, ${C.focusRing}` : 'none',
            },
          },
          mode === 'confirm' ? '同意並套用' : '同意並進入'
        ),
        h(
          Button,
          {
            'data-testid': 'trade-disclaimer-cancel-btn',
            onClick: onCancel,
            disabled: false,
            style: {
              width: '100%',
              minHeight: 44,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 12,
              background: 'transparent',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              boxShadow: 'none',
            },
          },
          mode === 'confirm' ? '先不要寫入' : '稍後再說'
        )
      )
    )
  )
}
