// @ts-check
import { createElement as h } from 'react'
import { C, TOKENS, alpha } from '../../theme.js'

/**
 * Compact "chip" pill render helper used across NewsPanel sub-components.
 * @param {string} text
 * @param {Record<string, any>} [style]
 * @param {any} [key]
 * @param {{ testId?: string, dataAttrs?: Record<string, any> }} [meta]
 */
export function renderChip(text, style = {}, key = text, meta = {}) {
  return h(
    'span',
    {
      key,
      'data-testid': meta.testId,
      ...(meta.dataAttrs || {}),
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '4px 8px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 8,
        border: `1px solid ${C.border}`,
        background: alpha(C.surface, 'f4'),
        color: C.textSec,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontSize: 11,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        letterSpacing: '0.04em',
        fontFamily: TOKENS.fontBody,
        fontVariantNumeric: 'tabular-nums',
        ...style,
      },
    },
    text
  )
}
