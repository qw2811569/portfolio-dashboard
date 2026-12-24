// @ts-check
import { createElement as h } from 'react'
import { THESIS_FORM_FIELDS } from '../../hooks/useThesisTracking.js'
import { C, alpha } from '../../theme.js'

const THESIS_QUICK_FORM_FIELDS = ['reason', 'expectation', 'invalidation']

/**
 * @param {{
 *   code?: string,
 *   name?: string,
 *   values?: Record<string, string>,
 *   errors?: Record<string, string>,
 *   saving?: boolean,
 *   hasExistingThesis?: boolean,
 *   disableCancel?: boolean,
 *   firstTextareaRef?: any,
 *   onChange?: (fieldKey: string, value: string) => void,
 *   onSave?: () => void,
 *   onCancel?: () => void,
 * }} props
 */
export function ThesisQuickFormCard({
  code = '',
  name = '',
  values = {},
  errors = {},
  saving = false,
  hasExistingThesis = false,
  disableCancel = false,
  firstTextareaRef = null,
  onChange = () => {},
  onSave = () => {},
  onCancel = () => {},
}) {
  return h(
    'div',
    {
      'data-testid': `holding-thesis-quick-form-${code || 'unknown'}`,
      style: {
        marginTop: 8,
        padding: '12px 12px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 12,
        border: `1px solid ${alpha(C.fillTeal, '28')}`,
        background: C.card,
      },
    },
    h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 11,
          color: C.textMute,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          letterSpacing: '0.18em',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 700,
          marginBottom: 6,
        },
      },
      '買進理由'
    ),
    h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 12,
          color: C.textSec,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          lineHeight: 1.7,
          marginBottom: 10,
        },
      },
      hasExistingThesis
        ? `修改 ${name || code} 的買進理由、預期與破壞條件。`
        : `${name || code} 還沒寫買進理由，先補最小版本也夠用。`
    ),
    ...THESIS_QUICK_FORM_FIELDS.map((fieldKey, index) => {
      const field = THESIS_FORM_FIELDS[fieldKey]
      const error = String(errors?.[fieldKey] || '').trim()
      return h(
        'label',
        {
          key: fieldKey,
          style: {
            display: 'grid',
            gap: 6,
            marginBottom: 10,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            color: C.textSec,
          },
        },
        field.label,
        h('textarea', {
          ref: index === 0 ? firstTextareaRef : null,
          value: values?.[fieldKey] || '',
          rows: fieldKey === 'expectation' ? 2 : 3,
          placeholder: field.placeholder,
          onChange: (event) => onChange(fieldKey, event.target.value),
          style: {
            width: '100%',
            resize: 'vertical',
            background: C.card,
            border: `1px solid ${error ? alpha(C.down, '36') : C.border}`,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: C.radii.md,
            padding: '10px 12px',
            color: C.text,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 13,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.6,
            boxSizing: 'border-box',
          },
        }),
        error
          ? h(
              'span',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  color: C.down,
                },
              },
              error
            )
          : null
      )
    }),
    h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'flex-end',
          gap: 8,
          flexWrap: 'wrap',
        },
      },
      h(
        'button',
        {
          type: 'button',
          disabled: disableCancel,
          onClick: onCancel,
          style: {
            minHeight: 40,
            padding: '8px 12px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 8,
            border: `1px solid ${C.border}`,
            background: C.card,
            color: disableCancel ? C.textMute : C.textSec,
            cursor: disableCancel ? 'not-allowed' : 'pointer',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 600,
          },
        },
        '先收起'
      ),
      h(
        'button',
        {
          type: 'button',
          disabled: saving,
          onClick: onSave,
          style: {
            minHeight: 40,
            padding: '8px 14px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 8,
            border: 'none',
            background: saving ? C.subtle : alpha(C.fillTeal, '36'),
            color: saving ? C.textMute : C.onFill,
            cursor: saving ? 'not-allowed' : 'pointer',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 700,
          },
        },
        saving ? '儲存中...' : '存為買進理由'
      )
    )
  )
}
