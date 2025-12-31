// @ts-check
import { createElement as h } from 'react'

import { formatAsOfMonthDay, formatFallbackSuffix } from '../../lib/asOfPresentation.js'
export {
  AS_OF_FALLBACK_SUFFIX,
  formatAsOfMonthDay,
  formatFallbackSuffix,
  parseAsOfMonthDay,
} from '../../lib/asOfPresentation.js'

/**
 * @param {{
 *   resolvedTradingDay?: unknown,
 *   isFallback?: boolean,
 *   fallbackLag?: number | null,
 *   label?: string,
 *   updateAvailability?: 'available' | 'temporarily-unavailable',
 * }} props
 * @returns {import('react').ReactElement | null}
 */
export function AsOfLabel({
  resolvedTradingDay,
  isFallback = false,
  fallbackLag = null,
  label = '',
  updateAvailability = 'available',
}) {
  const monthDay = formatAsOfMonthDay(resolvedTradingDay)
  const isTemporarilyUnavailable = updateAvailability === 'temporarily-unavailable'
  if (!monthDay && !isTemporarilyUnavailable) return null

  const prefix = String(label || '').trim()
  // isFallback is the canonical gate (still isMarketDateFallback upstream). fallbackLag only
  // refines the DEGREE — lag>=2 → 「N 個交易日前」, otherwise the unchanged single-step suffix.
  const suffix = isFallback ? formatFallbackSuffix(fallbackLag) : ''
  const dateText = monthDay ? `${prefix ? `${prefix} ` : ''}截至 ${monthDay}${suffix}` : prefix
  const unavailableSeparator = dateText ? (dateText.endsWith('·') ? ' ' : ' · ') : ''
  return h(
    'span',
    { className: 'as-of-label' },
    dateText,
    isTemporarilyUnavailable
      ? h(
          'span',
          { className: 'as-of-label__unavailable', style: { opacity: 0.72 } },
          `${unavailableSeparator}暫時無法更新`
        )
      : null
  )
}

export default AsOfLabel
