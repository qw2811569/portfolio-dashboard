// @ts-check
import { createElement as h } from 'react'
import { C } from '../../theme.js'
import { MarkdownText } from '../common'

/**
 * @param {{ value?: any, format?: 'markdown' | 'text' }} props
 */
export function DiffValue({ value, format = 'text' }) {
  if (format === 'markdown') {
    return h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 12,
          color: C.text,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          lineHeight: 1.7,
        },
      },
      h(MarkdownText, { text: String(value || '').trim() || '無', color: C.text })
    )
  }

  return h(
    'div',
    {
      style: {
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontSize: 12,
        color: C.text,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        lineHeight: 1.7,
        whiteSpace: 'pre-wrap',
      },
    },
    String(value || '').trim() || '無'
  )
}
