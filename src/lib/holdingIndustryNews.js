// @ts-check
/**
 * holdingIndustryNews · UI #2 (Wave 6 follow-up) selector + normalizer.
 *
 * Pure helper module that turns the report's event-related arrays
 * (`eventCorrelations`, `eventAssessments`, `pendingEvents`, `needsReview`)
 * into a compact list of items the IndustryNewsCard component can render.
 *
 * Selection rules:
 *  1. Merge all event arrays into a single dedupe pool.
 *  2. Filter to events that mention the target stock (`stocks[]` literal
 *     code match OR `title` contains the stock display name).
 *  3. Normalize date / time / title / source / impactLevel into one shape.
 *  4. Compute `dayDelta` relative to today (TPE calendar).
 *  5. Filter to `|dayDelta| <= 8`.
 *  6. Sort ascending by dayDelta (past first, then today, then future).
 */

import { classifyNewsSource, shouldEnforceNewsSourceQuality } from './newsSourceQuality.js'
import { formatTaipeiClockHHMM } from './datetime.js'
import { sanitizeHref } from './safeHref.js'

const TPE_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const TPE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const EXPLICIT_TIMEZONE_RE = /(?:[zZ]|[+-]\d{2}:?\d{2})$|\b(?:GMT|UTC)\b/

function hasExplicitTimezone(value) {
  return EXPLICIT_TIMEZONE_RE.test(String(value || '').trim())
}

/**
 * Heuristic impact-level derivation when the raw event does not carry it.
 * High: 法說會 / 除息 / 除權 / Q[1-4]財報 / 增資 / 減資
 * Med:  AI-flagged (eventAssessments) / 預警 / 警示
 * Low:  fallback for everything else
 * @param {Record<string, unknown>} event
 * @returns {'high' | 'med' | 'low'}
 */
export function deriveImpactLevel(event) {
  const declared = String(event?.impactLevel || event?.impact || '').toLowerCase()
  // Codex R1: existing repo data (data/events.json, analysis-history) uses
  // `impact: "medium"` and `"moderate"` — normalize those to the canonical
  // `med` instead of silently falling through to the keyword heuristic.
  if (declared === 'medium' || declared === 'moderate') return 'med'
  if (declared === 'high' || declared === 'med' || declared === 'low') {
    return /** @type {'high' | 'med' | 'low'} */ (declared)
  }
  const title = String(event?.title || event?.headline || '').trim()
  if (/法說會|除息|除權|財報|增資|減資/.test(title)) return 'high'
  if (event?.source === 'eventAssessments' || event?.aiAssessed === true) return 'med'
  if (/預警|警示|警告/.test(title)) return 'med'
  return 'low'
}

/**
 * @param {Record<string, unknown> | string | undefined} stock
 * @returns {{ code: string, name: string }}
 */
function normalizeStockEntry(stock) {
  if (!stock) return { code: '', name: '' }
  if (typeof stock === 'string') {
    const codeMatch = stock.match(/\d{3,6}/)
    return { code: codeMatch ? codeMatch[0] : '', name: stock }
  }
  if (typeof stock === 'object') {
    return {
      code: String(/** @type {Record<string, unknown>} */ (stock).code || '').trim(),
      name: String(/** @type {Record<string, unknown>} */ (stock).name || '').trim(),
    }
  }
  return { code: '', name: '' }
}

/**
 * @param {Record<string, unknown>} event
 * @param {string} stockCode
 * @param {string} stockName
 * @returns {boolean}
 */
export function eventMentionsStock(event, stockCode, stockName) {
  const code = String(stockCode || '').trim()
  const name = String(stockName || '').trim()
  if (!code && !name) return false
  const stocks = Array.isArray(event?.stocks) ? event.stocks : []
  for (const entry of stocks) {
    const normalized = normalizeStockEntry(entry)
    if (code && normalized.code === code) return true
    if (name && normalized.name && normalized.name.includes(name)) return true
  }
  const title = String(event?.title || event?.headline || '')
  if (name && title.includes(name)) return true
  if (code && title.includes(code)) return true
  return false
}

/**
 * Returns the YYYY-MM-DD date in Asia/Taipei for `date`.
 * @param {Date} date
 */
function tpeIsoDate(date) {
  return TPE_DATE_FORMATTER.format(date)
}

/**
 * Days between two YYYY-MM-DD strings (`b - a`). Returns null when malformed.
 * @param {string} aIso
 * @param {string} bIso
 * @returns {number | null}
 */
export function dayDelta(aIso, bIso) {
  if (!TPE_DATE_RE.test(aIso) || !TPE_DATE_RE.test(bIso)) return null
  const a = Date.parse(`${aIso}T00:00:00Z`)
  const b = Date.parse(`${bIso}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  return Math.round((b - a) / (24 * 60 * 60 * 1000))
}

/**
 * Day label per spec — 今天 / 昨日 / 明天 / +Nd / -Nd.
 * @param {number} delta
 * @returns {string}
 */
export function dayLabel(delta) {
  if (delta === 0) return '今天'
  if (delta === -1) return '昨日'
  if (delta === 1) return '明天'
  if (delta > 0) return `+${delta}d`
  return `${delta}d`
}

/**
 * Normalize a raw event into the card row shape.
 * @param {Record<string, unknown>} event
 * @param {string} todayIso
 * @returns {{ id: string, date: string, time: string, title: string, source: string, link: string | null, impactLevel: 'high' | 'med' | 'low', dayDelta: number } | null}
 */
export function normalizeEventForCard(event, todayIso) {
  const rawDate = String(event?.date || '')
    .slice(0, 10)
    .replace(/\//g, '-')
  if (!TPE_DATE_RE.test(rawDate)) return null
  const delta = dayDelta(todayIso, rawDate)
  if (delta == null) return null
  const time = String(event?.time || '').slice(0, 5)
  const title = String(event?.title || event?.headline || '').trim()
  const source = String(event?.source || event?.publisher || '').trim()
  if (!title) return null
  return {
    id: String(event?.id || `${rawDate}-${title}`),
    date: rawDate,
    time,
    title,
    source,
    link: sanitizeHref(event?.link || event?.url) || null,
    impactLevel: deriveImpactLevel(event),
    dayDelta: delta,
  }
}

/**
 * Build the deduped + filtered + sorted list of card items.
 *
 * @param {{
 *   stockCode: string,
 *   stockName: string,
 *   report: Record<string, unknown> | null | undefined,
 *   now?: Date,
 *   maxDayDelta?: number,
 * }} input
 * @returns {Array<{ id: string, date: string, time: string, title: string, source: string, impactLevel: 'high' | 'med' | 'low', dayDelta: number }>}
 */
export function buildIndustryNewsItems({
  stockCode,
  stockName,
  report,
  now = new Date(),
  maxDayDelta = 8,
}) {
  if (!report || typeof report !== 'object') return []
  const todayIso = tpeIsoDate(now)
  const pool = []
  for (const key of ['eventCorrelations', 'eventAssessments', 'pendingEvents', 'needsReview']) {
    const arr = /** @type {Record<string, unknown>} */ (report)[key]
    if (Array.isArray(arr)) {
      for (const event of arr) {
        if (event && typeof event === 'object') {
          // `eventAssessments` items are AI-flagged · stamp `aiAssessed:true`
          // so `deriveImpactLevel` upgrades them to `med` even when the raw
          // event lacks an explicit impactLevel field. No other source tag
          // is propagated — keeps the pool entries lean.
          pool.push(
            key === 'eventAssessments' && event?.aiAssessed !== true
              ? { ...event, aiAssessed: true }
              : event
          )
        }
      }
    }
  }
  const seen = new Set()
  const items = []
  for (const event of pool) {
    if (!eventMentionsStock(event, stockCode, stockName)) continue
    const normalized = normalizeEventForCard(event, todayIso)
    if (!normalized) continue
    if (Math.abs(normalized.dayDelta) > maxDayDelta) continue
    const dedupeKey = `${normalized.date}|${normalized.title}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    items.push(normalized)
  }
  items.sort((a, b) => a.dayDelta - b.dayDelta || a.date.localeCompare(b.date))
  return items
}

/**
 * Convert one newsEvent (informational stream shape used by the 情報脈絡 route)
 * into the IndustryNewsCard row shape. newsEvent items expose `title`/`source`/
 * `pubDate` (variable format · ISO 8601 / RFC 2822 / YYYY/MM/DD · audit
 * 2026-05-18) and `relatedStocks: [{ code, name }]`.
 *
 * Production news-feed comes from Google News RSS which serves pubDate in
 * RFC 2822 form like `"Mon, 18 May 2026 09:19:12 GMT"` — previous slice(0,10)
 * approach produced `"Mon, 18 Ma"` which failed the ISO regex. Now we use
 * `new Date(pub)` which accepts both ISO + RFC 2822 + YYYY/MM/DD natively.
 *
 * @param {Record<string, unknown>} newsEvent
 * @param {string} todayIso
 */
function normalizeNewsEventForCard(newsEvent, todayIso) {
  const pub = String(newsEvent?.pubDate || newsEvent?.publishedAt || newsEvent?.date || '').trim()
  if (!pub) return null
  // Try Date parser first (handles ISO 8601 / RFC 2822 / YYYY-MM-DD / YYYY/MM/DD).
  // The TPE_DATE_FORMATTER then projects to TPE calendar date so cross-timezone
  // events land on the right TPE day.
  const parsed = new Date(pub)
  let rawDate = ''
  if (!Number.isNaN(parsed.getTime())) {
    rawDate = TPE_DATE_FORMATTER.format(parsed)
  } else {
    // Final fallback: legacy YYYY-MM-DD or YYYY/MM/DD literal at the start.
    rawDate = pub.slice(0, 10).replace(/\//g, '-')
  }
  if (!TPE_DATE_RE.test(rawDate)) return null
  const delta = dayDelta(todayIso, rawDate)
  if (delta == null) return null
  // Extract HH:MM from ISO pubDate when present; otherwise from RFC 2822
  // (which carries time as "HH:MM:SS" after the day-month-year segment).
  const time = (() => {
    const isoMatch = pub.match(/T(\d{2}:\d{2})/)
    if (isoMatch && !hasExplicitTimezone(pub)) return isoMatch[1]
    if (!Number.isNaN(parsed.getTime())) {
      // SWEEP-45: TPE-projected HH:MM via the canonical clock so a midnight publish time shows
      // "00:07", not the CI/VM h24 "24:07" (was a raw en-GB Intl formatter).
      return formatTaipeiClockHHMM(parsed)
    }
    return ''
  })()
  const title = String(newsEvent?.title || newsEvent?.headline || '').trim()
  if (!title) return null
  const source = String(newsEvent?.source || newsEvent?.publisher || '').trim()
  const qualityTier = String(newsEvent?.qualityTier || '').trim()
  const qualityPolicyMode = String(newsEvent?.qualityPolicyMode || '').trim()
  const rawTags = Array.isArray(newsEvent?.tags)
    ? newsEvent.tags.map((tag) => String(tag || '').trim()).filter(Boolean)
    : []
  const tags =
    qualityTier === 'editorial-opinion' && shouldEnforceNewsSourceQuality(qualityPolicyMode)
      ? Array.from(new Set(['觀點', ...rawTags]))
      : rawTags
  return {
    id: String(newsEvent?.id || newsEvent?.link || `${rawDate}-${title}`),
    date: rawDate,
    time,
    title,
    source,
    link: sanitizeHref(newsEvent?.link || newsEvent?.url) || null,
    impactLevel: deriveImpactLevel(newsEvent),
    dayDelta: delta,
    qualityTier,
    qualityPolicyMode,
    tags,
  }
}

function shouldDropHardNewsEvent(newsEvent, qualityPolicyMode = '') {
  const mode = qualityPolicyMode || newsEvent?.qualityPolicyMode
  if (!shouldEnforceNewsSourceQuality(mode)) return false
  if (newsEvent?.qualityTier === 'hard') return true
  return (
    classifyNewsSource({
      url: newsEvent?.link,
      publisherUrl: newsEvent?.publisherUrl,
      source: newsEvent?.source,
      title: newsEvent?.title,
    }).tier === 'hard'
  )
}

/** @param {any} event @param {string} code @param {string} name */
export function industryNewsEventMentionsStock(event, code, name) {
  const relatedStocks = Array.isArray(
    /** @type {{relatedStocks?: unknown}} */ (event).relatedStocks
  )
    ? /** @type {Array<unknown>} */ (event.relatedStocks)
    : []
  const stocksStrArray = Array.isArray(/** @type {{stocks?: unknown}} */ (event).stocks)
    ? /** @type {Array<unknown>} */ (event.stocks)
    : []
  let stockMentioned = false
  for (const entry of relatedStocks) {
    const normalized = normalizeStockEntry(/** @type {Record<string, unknown>} */ (entry))
    if (code && normalized.code === code) {
      stockMentioned = true
      break
    }
    if (name && normalized.name && normalized.name.includes(name)) {
      stockMentioned = true
      break
    }
  }
  if (!stockMentioned) {
    for (const entry of stocksStrArray) {
      const normalized = normalizeStockEntry(entry)
      if (code && normalized.code === code) {
        stockMentioned = true
        break
      }
      if (name && normalized.name && normalized.name.includes(name)) {
        stockMentioned = true
        break
      }
    }
  }
  if (!stockMentioned) {
    // Fallback: title substring containment (matches informationContext
    // route which often surfaces stock-tagged headlines).
    const title = String(event?.title || event?.headline || '')
    return Boolean((name && title.includes(name)) || (code && title.includes(code)))
  }
  return true
}

// A resolved feed source is a separate projection; owner lifecycle fields stay on the record.
/** @param {any} record */
export function selectNewsFeedEventSource(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null
  if (!Object.hasOwn(record, 'newsFeedSource')) return record
  const source = record.newsFeedSource
  if (
    !source ||
    typeof source !== 'object' ||
    Array.isArray(source) ||
    source.id !== record.id ||
    typeof source.newsFeedProvenance !== 'string' ||
    !source.newsFeedProvenance ||
    source.newsFeedProvenance !== record.newsFeedProvenance
  )
    return null
  return source
}

/**
 * Build IndustryNewsCard items from the canonical newsEvents stream (the same
 * data 情報脈絡 renders). Filters by `relatedStocks[].code/name` match against
 * the holding's stockCode/stockName, ignoring news items without a stock
 * binding so we never surface market-wide noise inside a single-stock drawer.
 *
 * @param {{
 *   stockCode: string,
 *   stockName: string,
 *   newsEvents: Array<Record<string, unknown>> | null | undefined,
 *   now?: Date,
 *   maxDayDelta?: number,
 *   qualityPolicyMode?: string,
 * }} input
 */
export function buildIndustryNewsItemsFromNewsEvents({
  stockCode,
  stockName,
  newsEvents,
  now = new Date(),
  maxDayDelta = 8,
  qualityPolicyMode = '',
}) {
  if (!Array.isArray(newsEvents) || newsEvents.length === 0) return []
  const todayIso = tpeIsoDate(now)
  const seen = new Set()
  const items = []
  const code = String(stockCode || '').trim()
  const name = String(stockName || '').trim()
  for (const record of newsEvents) {
    const event = selectNewsFeedEventSource(record)
    if (!event || typeof event !== 'object') continue
    if (shouldDropHardNewsEvent(event, qualityPolicyMode)) continue
    // Audit 2026-05-18: after normalizeEventRecord (eventUtils.js:482) the
    // event no longer carries `relatedStocks` — it lives as a parsed
    // `stocks: ['name code', ...]` string array. Check BOTH shapes so the
    // selector works pre- and post-normalization.
    if (!industryNewsEventMentionsStock(event, code, name)) continue
    const normalized = normalizeNewsEventForCard(event, todayIso)
    if (!normalized) continue
    if (Math.abs(normalized.dayDelta) > maxDayDelta) continue
    const dedupeKey = `${normalized.date}|${normalized.title}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    items.push(normalized)
  }
  items.sort(
    (a, b) =>
      b.dayDelta - a.dayDelta || b.date.localeCompare(a.date) || b.time.localeCompare(a.time)
  )
  return items
}

export const _internal = { TPE_DATE_FORMATTER, normalizeStockEntry, normalizeNewsEventForCard }
