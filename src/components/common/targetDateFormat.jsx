// @ts-check
import { createElement as h } from 'react'

const TARGET_DATE_TOKEN_PATTERN = /(\d{4}-\d{2}-\d{2}\([A-Za-z]{3}\))/g
const TARGET_DATE_EXACT_PATTERN = /^\d{4}-\d{2}-\d{2}\([A-Za-z]{3}\)$/

/**
 * Keep formatted target report dates (YYYY-MM-DD(Day)) unbroken across line wraps.
 * @param {string | null | undefined} text
 */
export function renderTextWithNoWrapDates(text) {
  const raw = String(text ?? '')
  if (!raw) return raw
  const parts = raw.split(TARGET_DATE_TOKEN_PATTERN)
  if (parts.length === 1) return raw
  return parts.map((part, index) =>
    TARGET_DATE_EXACT_PATTERN.test(part)
      ? h('span', { key: index, className: 'target-date-nowrap' }, part)
      : part
  )
}
