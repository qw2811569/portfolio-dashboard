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
 * Short key of an event for the list a report keeps. News IDs can hold a whole article link, and a
 * report is stored many times, so the report keeps a 53-bit hash instead.
 *
 * @param {any} event
 */
export function getDailyPromptNewsKey(event) {
  const id = getDailyPromptEventId(event || {})
  let low = 0xdeadbeef
  let high = 0x41c6ce57
  for (let index = 0; index < id.length; index += 1) {
    const code = id.charCodeAt(index)
    low = Math.imul(low ^ code, 2654435761)
    high = Math.imul(high ^ code, 1597334677)
  }
  low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909)
  high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909)
  return (4294967296 * (2097151 & high) + (low >>> 0)).toString(36)
}

/**
 * Keys of every item that a saved report really used. Reports written before the list existed prove
 * nothing, so they add nothing.
 *
 * @param {any[] | null | undefined} reports
 * @returns {Set<string>}
 */
export function collectReportedNewsKeys(reports) {
  return new Set(
    (Array.isArray(reports) ? reports : []).flatMap((report) =>
      Array.isArray(report?.promptNewsKeys) ? report.promptNewsKeys : []
    )
  )
}
