// @ts-check
import { useOverlayIsolation } from '../../hooks/useOverlayIsolation.js'
import { createElement as h, useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { C, alpha } from '../../theme.js'
import { lockBodyScroll, unlockBodyScroll } from '../common/AppOverlay.jsx'
import { ThesisQuickFormCard } from './ThesisQuickFormCard.jsx'

/**
 * @param {{
 *   open?: boolean,
 *   code?: string,
 *   stockName?: string,
 *   values?: Record<string, string>,
 *   errors?: Record<string, string>,
 *   saving?: boolean,
 *   hasExistingThesis?: boolean,
 *   returnFocusRef?: { current: HTMLElement | null },
 *   onChange?: (fieldKey: string, value: string) => void,
 *   onSave?: () => void,
 *   onRequestClose?: () => void,
 * }} props
 */
export function ThesisQuickFormModal({
  open = false,
  code = '',
  stockName = '',
  values = {},
  errors = {},
  saving = false,
  hasExistingThesis = false,
  returnFocusRef = { current: null },
  onChange = () => {},
  onSave = () => {},
  onRequestClose = () => {},
}) {
  const titleId = useId()
  const panelRef = useRef(/** @type {HTMLElement | null} */ (null))
  const firstTextareaRef = useRef(/** @type {HTMLTextAreaElement | null} */ (null))

  useEffect(() => {
    if (!open) return undefined
    lockBodyScroll()
    return unlockBodyScroll
  }, [open])
  useOverlayIsolation({
    active: open,
    container: () => panelRef.current,
    initialFocus: () => firstTextareaRef.current,
    trigger: () => returnFocusRef.current,
    restoreFocus: () => returnFocusRef.current,
    fallback: () => document.querySelector('[data-testid="holdings-panel-with-rail"]'),
    onEscape: () => {
      if (!saving) onRequestClose()
    },
  })

  if (!open || typeof document === 'undefined' || !document.body) return null

  const titleText = stockName || code || '買進理由'

  return createPortal(
    h(
      'div',
      {
        'data-testid': 'holding-thesis-quick-form-modal-backdrop',
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 1300,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          background: alpha(C.text, '70'),
          backdropFilter: 'blur(6px)',
          WebkitBackdropFilter: 'blur(6px)',
        },
        onMouseDown: (event) => {
          if (saving) return
          if (event.target === event.currentTarget) onRequestClose()
        },
      },
      h(
        'section',
        // eslint-disable-next-line react-hooks/refs -- ticket=W1-A reason=createElement form passes ref object as `ref` prop; the lint rule only recognizes the JSX ref= attribute, not h(...) prop literals
        {
          ref: panelRef,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          className: 'holding-thesis-quick-form-modal',
          'data-testid': 'holding-thesis-quick-form-modal',
          style: {
            width: 'min(620px, 100%)',
            background: alpha(C.card, 'fc'),
            border: `1px solid ${alpha(C.fillTeal, '30')}`,
            // eslint-disable-next-line codebase-rules/no-style-typography -- modal shell visual token
            borderRadius: 12,
            // eslint-disable-next-line codebase-rules/no-style-typography -- modal shell shadow stack
            boxShadow: `${C.insetLine}, ${C.shadow}, 0 24px 64px ${alpha(C.text, '1f')}`,
          },
          onMouseDown: (event) => event.stopPropagation(),
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: 12,
              marginBottom: 8,
            },
          },
          h(
            'div',
            null,
            h(
              'div',
              {
                className: 'caps',
                style: {
                  color: C.textMute,
                  marginBottom: 4,
                },
              },
              '買進理由'
            ),
            h(
              'h2',
              {
                id: titleId,
                className: 'serif',
                style: {
                  margin: 0,
                  color: C.text,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- modal title
                  fontSize: 24,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- modal title
                  lineHeight: 1.2,
                },
              },
              titleText
            )
          ),
          h(
            'button',
            {
              type: 'button',
              'aria-label': '關閉買進理由表單',
              disabled: saving,
              onClick: onRequestClose,
              style: {
                width: 36,
                minWidth: 36,
                height: 36,
                border: `1px solid ${C.border}`,
                background: C.card,
                color: saving ? C.textMute : C.textSec,
                // eslint-disable-next-line codebase-rules/no-style-typography -- modal close icon button
                borderRadius: 999,
                cursor: saving ? 'not-allowed' : 'pointer',
                // eslint-disable-next-line codebase-rules/no-style-typography -- modal close icon button
                fontSize: 20,
                // eslint-disable-next-line codebase-rules/no-style-typography -- modal close icon button
                lineHeight: 1,
              },
            },
            '×'
          )
        ),
        // eslint-disable-next-line react-hooks/refs -- ticket=W1-A reason=ref forwarded as named prop to inner card (not the React `ref` attribute)
        h(ThesisQuickFormCard, {
          code,
          name: titleText,
          values,
          errors,
          saving,
          hasExistingThesis,
          disableCancel: saving,
          firstTextareaRef,
          onChange,
          onSave,
          onCancel: onRequestClose,
        })
      )
    ),
    document.body
  )
}
