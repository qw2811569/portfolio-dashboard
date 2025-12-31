// @ts-check
import { classifyNewsSource, shouldEnforceNewsSourceQuality } from './newsSourceQuality.js'

export const DAILY_PROMPT_AUTO_EVENT_LIMIT = 10

/**
 * Keep this filter in parity with the daily prompt's auto-news inclusion policy.
 * @param {any} event
 */
export function shouldIncludeDailyPromptNewsEvent(event) {
  if (!shouldEnforceNewsSourceQuality(event?.qualityPolicyMode)) return true
  if (event?.qualityTier === 'hard') return false
  return (
    classifyNewsSource({
      url: event?.link,
      publisherUrl: event?.publisherUrl,
      source: event?.source,
      title: event?.title,
    }).tier !== 'hard'
  )
}

/**
 * @param {any} [event]
 */
export function getDailyPromptEventId(event = {}) {
  return String(
    event.id ||
      event.link ||
      `${event.date || event.eventDate || ''}|${event.source || ''}|${event.title || ''}`
  )
}

/**
 * @param {{
 *   newsEvents?: any[],
 *   defaultNewsEvents?: any[],
 *   limit?: number,
 * }} [args]
 */
export function selectDailyPromptNewsEvents({
  newsEvents,
  defaultNewsEvents,
  limit = DAILY_PROMPT_AUTO_EVENT_LIMIT,
} = {}) {
  const source = Array.isArray(newsEvents) ? newsEvents : defaultNewsEvents || []
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const cappedLimit = Math.max(0, Number(limit) || 0)
  return source.filter(shouldIncludeDailyPromptNewsEvent).slice(0, cappedLimit)
}

/**
 * @param {Parameters<typeof selectDailyPromptNewsEvents>[0]} [args]
 */
export function selectDailyPromptEventIds(args = {}) {
  return new Set(selectDailyPromptNewsEvents(args).map(getDailyPromptEventId).filter(Boolean))
}
