// @ts-check
import { createElement as h, useRef } from 'react'
import { C, alpha } from '../../theme.js'
import { OverlayPortal } from './AppOverlay.jsx'
import { Button } from './Base.jsx'
import { useOverlayIsolation } from '../../hooks/useOverlayIsolation.js'

function DialogShell({
  open,
  title,
  subtitle,
  onClose,
  ariaLabel,
  width = 'min(460px, 100%)',
  children,
  footer,
}) {
  const panelRef = useRef(/** @type {HTMLDivElement | null} */ (null))
  useOverlayIsolation({
    active: Boolean(open),
    container: () => panelRef.current,
    initialFocus: () =>
      panelRef.current?.querySelector('input, textarea, select') || panelRef.current,
    onEscape: onClose,
  })

  if (!open) return null

  return h(
    OverlayPortal,
    {
      kind: 'blocking',
      style: {
        background: alpha(C.text, '5c'),
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        zIndex: 1300,
      },
      onClick: (event) => {
        if (event.target === event.currentTarget) onClose?.()
      },
    },
    h(
      'div',
      // eslint-disable-next-line react-hooks/refs -- createElement form passes the ref object as the `ref` prop; the lint rule only recognizes the JSX ref= attribute, not h(...) prop literals (same as ThesisQuickFormModal)
      {
        ref: panelRef,
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': ariaLabel || title,
        tabIndex: -1,
        style: {
          width,
          background: C.raised,
          border: `1px solid ${C.border}`,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 12,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          boxShadow: `${C.insetLine}, ${C.shadow}`,
          padding: '16px',
          maxHeight:
            'min(720px, calc(100dvh - 32px - env(safe-area-inset-top) - env(safe-area-inset-bottom)))',
          overflowY: 'auto',
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            gap: 12,
            alignItems: 'flex-start',
            marginBottom: 12,
          },
        },
        h(
          'div',
          null,
          title &&
            h(
              'div',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 14,
                  color: C.text,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 600,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.4,
                },
              },
              title
            ),
          subtitle &&
            h(
              'div',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  color: C.textSec,
                  marginTop: 4,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.7,
                  whiteSpace: 'pre-wrap',
                },
              },
              subtitle
            )
        ),
        onClose &&
          h(
            Button,
            {
              onClick: onClose,
              style: { padding: '8px 12px' },
            },
            '關閉'
          )
      ),
      children,
      footer &&
        h(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 8,
              marginTop: 16,
              flexWrap: 'wrap',
            },
          },
          footer
        )
    )
  )
}

/**
 * @param {{
 *   open?: any,
 *   title?: any,
 *   message?: any,
 *   confirmLabel?: any,
 *   cancelLabel?: any,
 *   onConfirm?: any,
 *   onCancel?: any,
 *   busy?: any,
 *   tone?: any,
 * }} props
 */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = '確認',
  cancelLabel = '取消',
  onConfirm,
  onCancel,
  busy = false,
  confirmDisabled = false,
  tone = 'danger',
}) {
  const accent = tone === 'warning' ? C.amber : tone === 'primary' ? C.cta : C.up
  const fill = tone === 'warning' ? C.fillAmber : tone === 'primary' ? C.fillTeal : C.fillTomato
  const isDisabled = Boolean(busy || confirmDisabled)

  return h(DialogShell, {
    open,
    title,
    subtitle: message,
    onClose: isDisabled ? undefined : onCancel,
    footer: [
      h(
        Button,
        {
          key: 'cancel',
          onClick: onCancel,
          disabled: isDisabled,
          style: { padding: '8px 12px' },
        },
        cancelLabel
      ),
      h(
        Button,
        {
          key: 'confirm',
          onClick: onConfirm,
          disabled: isDisabled,
          style: {
            padding: '8px 12px',
            border: 'none',
            background: isDisabled ? C.subtle : alpha(fill, '40'),
            color: isDisabled ? C.textMute : C.onFill,
            cursor: isDisabled ? 'not-allowed' : 'pointer',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 600,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 8,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            boxShadow: `inset 0 0 0 1px ${alpha(accent, '25')}`,
          },
        },
        busy ? '處理中...' : confirmLabel
      ),
    ],
  })
}

/**
 * @param {{
 *   open?: any,
 *   title?: any,
 *   subtitle?: any,
 *   label?: any,
 *   value?: any,
 *   onChange?: any,
 *   onSubmit?: any,
 *   onCancel?: any,
 *   submitLabel?: any,
 *   cancelLabel?: any,
 *   placeholder?: any,
 *   busy?: any,
 *   submitDisabled?: any,
 *   inputMode?: any,
 *   type?: any,
 *   error?: any,
 * }} props
 */
export function TextFieldDialog({
  open,
  title,
  subtitle,
  label,
  value,
  onChange,
  onSubmit,
  onCancel,
  submitLabel = '儲存',
  cancelLabel = '取消',
  placeholder = '',
  busy = false,
  submitDisabled = false,
  inputMode,
  type = 'text',
  error = '',
}) {
  return h(
    DialogShell,
    {
      open,
      title,
      subtitle,
      onClose: onCancel,
    },
    h(
      'label',
      {
        style: {
          display: 'grid',
          gap: 4,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 12,
          color: C.textMute,
        },
      },
      label,
      h('input', {
        value,
        onChange,
        placeholder,
        // Initial focus is handled by DialogShell's focus-in effect (focuses the first form field)
        // AFTER the focus-trap hook captures the launch trigger. Using autoFocus here would move
        // focus during commit — before the hook runs — so close would restore focus to this input
        // (now unmounting) instead of the trigger (Codex R1).
        inputMode,
        type,
        style: {
          width: '100%',
          background: C.surface,
          border: `1px solid ${error ? alpha(C.up, '40') : C.border}`,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 8,
          padding: '8px 12px',
          color: C.text,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 14,
          fontFamily: 'inherit',
        },
      })
    ),
    error &&
      h(
        'div',
        {
          style: {
            marginTop: 8,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            color: C.down,
          },
        },
        error
      ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'flex-end',
          gap: 8,
          marginTop: 16,
          flexWrap: 'wrap',
        },
      },
      h(
        Button,
        {
          onClick: onCancel,
          style: { padding: '8px 12px' },
        },
        cancelLabel
      ),
      h(
        Button,
        {
          onClick: onSubmit,
          disabled: busy || submitDisabled,
          style: {
            padding: '8px 12px',
            border: 'none',
            background: busy || submitDisabled ? C.subtle : alpha(C.fillTeal, '40'),
            color: busy || submitDisabled ? C.textMute : C.onFill,
            cursor: busy || submitDisabled ? 'not-allowed' : 'pointer',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 600,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 8,
          },
        },
        busy ? '處理中...' : submitLabel
      )
    )
  )
}
