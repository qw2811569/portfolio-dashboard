import { CLOSED_EVENT_STATUSES, DEFAULT_REVIEW_FORM, EVENT_HISTORY_LIMIT } from '../constants.js'
import { STOCK_META } from '../seedData.js'
import { NEWS_EVENTS } from '../seedDataEvents.js'
import { APP_LABELS } from './appMessages.js'
import { normalizeBrainEvidenceRefs } from './brainEvidenceRefs.js'
import { matchesTaipeiCalendarDay, todayStorageDate } from './datetime.js'
import { getEventTypeLabel, inferEventType, shouldEventNeedThesisReview } from './eventTypeMeta.js'
import { roundForSignedDisplay, toNullableNumber } from './numericUtils.js'

export function createDefaultReviewForm(overrides = {}) {
  return { ...DEFAULT_REVIEW_FORM, ...overrides }
}

export function isClosedEvent(event) {
  return CLOSED_EVENT_STATUSES.has(event?.status)
}

/**
 * Summarize closed-event prediction accuracy.
 * Uses `isClosedEvent` for closure and counts only events with an explicit boolean
 * `correct` verdict (`true` or `false`), so missing/`undefined`/`null` verdicts are
 * never counted as misses.
 *
 * @param {unknown} events
 * @returns {{ hits: number, total: number }}
 */
export function summarizeClosedEventHitRate(events = []) {
  const closed = (Array.isArray(events) ? events : []).filter(isClosedEvent)
  let hits = 0
  let total = 0
  for (const event of closed) {
    if (event?.correct === true) {
      hits += 1
      total += 1
    } else if (event?.correct === false) {
      total += 1
    }
  }
  return { hits, total }
}

export function countPendingEventsForToday(newsEvents = [], today = todayStorageDate()) {
  if (!Array.isArray(newsEvents) || newsEvents.length === 0) return 0
  return newsEvents.filter((event) => {
    if (!event || event.status !== 'pending' || event.recordType === 'news') return false
    const rawDate = event.eventDate || event.date || event.trackingStart
    return matchesTaipeiCalendarDay(rawDate, today)
  }).length
}

export function toSlashDate(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}/${month}/${day}`
}

export function parseSlashDate(value) {
  const match = String(value || '')
    .trim()
    .match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  if (
    date.getFullYear() !== Number(match[1]) ||
    date.getMonth() !== Number(match[2]) - 1 ||
    date.getDate() !== Number(match[3])
  )
    return null
  date.setHours(0, 0, 0, 0)
  return date
}

/**
 * Strict parser for STORED event dates: accepts ONLY YYYY/MM/DD or YYYY-MM-DD (the two formats the
 * event-calendar API and event storage actually produce — slash from toSlashDate, dash from
 * todayStorageDate / the calendar API's ISO output). Unlike parseFlexibleDate it does NOT fall back
 * to `new Date(freeform)`, so a malformed/garbage event date stays null and cannot drive a lifecycle
 * transition (Codex R1). Mirrors parseSlashDate's round-trip validation (rejects e.g. 2026-02-30).
 * @param {unknown} value
 * @returns {Date | null}
 */
export function parseStoredEventDate(value) {
  const match = String(value || '')
    .trim()
    .match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  if (
    date.getFullYear() !== Number(match[1]) ||
    date.getMonth() !== Number(match[2]) - 1 ||
    date.getDate() !== Number(match[3])
  )
    return null
  date.setHours(0, 0, 0, 0)
  return date
}

export function parseFlexibleDate(value) {
  if (!value) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : new Date(value)
  if (typeof value === 'number') {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? null : date
  }
  const raw = String(value).trim()
  if (!raw) return null
  const slashDate = parseSlashDate(raw)
  if (slashDate) return slashDate
  const isoDate = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (isoDate) {
    const date = new Date(Number(isoDate[1]), Number(isoDate[2]) - 1, Number(isoDate[3]))
    return Number.isNaN(date.getTime()) ? null : date
  }
  const parsed = new Date(raw)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

export function getEventStockCodes(event) {
  const candidates = [
    ...(Array.isArray(event?.stockCodes) ? event.stockCodes : []),
    ...(Array.isArray(event?.stocks) ? event.stocks : []),
    ...(Array.isArray(event?.relatedStocks) ? event.relatedStocks : []),
    event?.code,
    event?.ticker,
    event?.stockCode,
  ]

  return Array.from(
    new Set(
      candidates
        .map((stock) => {
          const raw =
            stock && typeof stock === 'object'
              ? stock.code || stock.stockCode || stock.ticker || stock.id
              : stock
          return String(raw || '').match(/\d{4,6}[A-Z]?L?/i)?.[0] || null
        })
        .filter(Boolean)
    )
  )
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeMatchText(value) {
  return String(value || '')
    .normalize('NFKC')
    .trim()
}

function collectEventMatchTexts(event) {
  const texts = [
    event?.label,
    event?.title,
    event?.name,
    event?.detail,
    event?.summary,
    event?.description,
    event?.sub,
    event?.body,
    event?.headline,
    event?.catalyst,
    event?.note,
    event?.pred,
    event?.actualNote,
    event?.lessons,
    event?.predReason,
    event?.reason,
    event?.companyName,
    event?.changeNotice?.title,
  ]
  for (const list of [event?.stocks, event?.stockCodes, event?.relatedStocks]) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      if (typeof item === 'string') texts.push(item)
      else if (item && typeof item === 'object') {
        texts.push(item.code, item.name, item.stockCode, item.ticker)
      }
    }
  }
  return texts.map(normalizeMatchText).filter(Boolean)
}

function buildPortfolioIdentityMatchers(holdings = []) {
  const codeMatchers = []
  const nameMatchers = []
  const seenCodes = new Set()
  const seenNames = new Set()

  for (const entry of Array.isArray(holdings) ? holdings : []) {
    const rawCode =
      entry && typeof entry === 'object'
        ? entry.code || entry.stockCode || entry.ticker || ''
        : typeof entry === 'string'
          ? entry
          : ''
    const code = normalizeMatchText(rawCode).toUpperCase()
    if (code && !seenCodes.has(code)) {
      seenCodes.add(code)
      codeMatchers.push(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(code)}(?![A-Za-z0-9])`, 'iu'))
    }
    const fullName = entry && typeof entry === 'object' ? normalizeMatchText(entry.name) : ''
    // News writes 某某-KY and 某某* without the suffix.
    for (const name of [fullName, fullName.replace(/(?:-KY|-DR|\*)+$/iu, '')]) {
      if (!name || seenNames.has(name)) continue
      seenNames.add(name)
      if (/^[A-Za-z0-9._-]+$/u.test(name)) {
        nameMatchers.push({
          type: 'regex',
          value: new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(name)}(?![A-Za-z0-9])`, 'iu'),
        })
      } else {
        // Exact full stock name match (supports 1- and 2-char names like 甲股 / 鴻海).
        nameMatchers.push({ type: 'includes', value: name })
      }
    }
  }

  return { codeMatchers, nameMatchers }
}

/**
 * Shared aggregate-only gate for events, morning note, weekly reports, and news.
 * Returns true when an event is tagged with any stock code/pillar or mentions a
 * portfolio holding's code or full exact name in its title/detail/metadata text.
 *
 * @param {any} event
 * @param {any[]} [holdings]
 * @returns {boolean}
 */
export function isEventMentioningPortfolioStock(event, holdings = []) {
  if (!event || typeof event !== 'object') return false
  if (getEventStockCodes(event).length > 0) return true
  if (Array.isArray(event.relatedPillars) && event.relatedPillars.length > 0) return true

  const { codeMatchers, nameMatchers } = buildPortfolioIdentityMatchers(holdings)
  if (codeMatchers.length === 0 && nameMatchers.length === 0) return false

  const texts = collectEventMatchTexts(event)
  for (const text of texts) {
    for (const re of codeMatchers) {
      if (re.test(text)) return true
    }
    for (const matcher of nameMatchers) {
      if (matcher.type === 'regex' ? matcher.value.test(text) : text.includes(matcher.value)) {
        return true
      }
    }
  }
  return false
}

/**
 * Filter a list of events/news items for aggregate-only mode, keeping macro/general
 * items that neither carry stock tags nor mention any portfolio code/exact name.
 *
 * @param {any[]} [events]
 * @param {any[]} [holdings]
 * @returns {any[]}
 */
export function filterAggregateOnlyEvents(events = [], holdings = []) {
  return (Array.isArray(events) ? events : []).filter(
    (event) => !isEventMentioningPortfolioStock(event, holdings)
  )
}

/**
 * A prediction without a stock code can never be priced or scored. The calendar puts a neutral
 * placeholder on every event it creates; that is not a prediction anyone made.
 */
export function needsStockCodeForPrediction(event) {
  if (!event?.pred || getEventStockCodes(event).length > 0) return false
  return !(event.pred === 'neutral' && (event.source || inferEventType(event) === 'macro'))
}

/**
 * Extract the primary stock code from an event-shaped payload.
 *
 * Used by the A7 deep-link contract: `InformationEventDrawer` /
 * `NewsFeedCard` / `InformationContextBand` pass payloads in different
 * shapes — `stocks: [string | { code }]`, `stockCodes: [string]`,
 * `relatedStocks: [{ code, name }]`, or top-level `code` / `ticker`.
 *
 * Per Codex Round 5 challenge in 2026-05-10 audit.
 * @param {any} eventLike
 * @returns {string | null}
 */
export function extractEventPrimaryStockCode(eventLike) {
  if (!eventLike || typeof eventLike !== 'object') return null

  const candidateLists = [
    Array.isArray(eventLike.stockCodes) ? eventLike.stockCodes : null,
    Array.isArray(eventLike.stocks) ? eventLike.stocks : null,
    Array.isArray(eventLike.relatedStocks) ? eventLike.relatedStocks : null,
  ]

  for (const list of candidateLists) {
    if (!list) continue
    for (const entry of list) {
      const raw =
        typeof entry === 'string' || typeof entry === 'number'
          ? entry
          : entry?.code || entry?.stockCode || entry?.ticker || entry?.id || ''
      const matched = String(raw || '')
        .trim()
        .match(/\d{4,6}[A-Z]?L?/i)?.[0]
      if (matched) return matched.toUpperCase()
    }
  }

  const top = String(eventLike.code || eventLike.ticker || eventLike.stockCode || '').trim()
  const matched = top.match(/\d{4,6}[A-Z]?L?/i)?.[0]
  if (matched) return matched.toUpperCase()

  return null
}

export function normalizePriceRecord(value, event) {
  if (value == null) return null
  if (typeof value === 'number' && Number.isFinite(value)) {
    const codes = getEventStockCodes(event)
    return codes.length === 1 ? { [codes[0]]: value } : null
  }
  if (typeof value !== 'object' || Array.isArray(value)) return null
  // Audit Phase 1.5 R2 (Codex R1 P1) — bare `Number(price)` accepted
  // boolean `true → 1` as a valid price. Route through the canonical
  // helper so booleans / null / empty / dash all collapse to null
  // before the `> 0` filter.
  const entries = Object.entries(value)
    .map(
      ([code, price]) => /** @type {[string, number | null]} */ ([code, toNullableNumber(price)])
    )
    .filter(([, price]) => price != null && price > 0)
  return entries.length > 0 ? Object.fromEntries(entries) : null
}

export function normalizePriceHistory(value, event) {
  if (!Array.isArray(value)) return []
  return value
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null
      const date = typeof entry.date === 'string' ? entry.date : null
      const prices = normalizePriceRecord(entry.prices, event)
      if (!date || !prices) return null
      return { date, prices }
    })
    .filter(Boolean)
    .slice(-EVENT_HISTORY_LIMIT)
}

export function parseEventStockDescriptor(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const code = String(value.code || '').trim()
    const name = String(value.name || '').trim() || STOCK_META[code]?.name || code
    return code ? { code, name } : null
  }
  const raw = String(value || '').trim()
  if (!raw) return null
  const code = raw.match(/\d{4,6}[A-Z]?L?/i)?.[0] || ''
  if (!code) return null
  const stripped = raw
    .replace(code, ' ')
    .replace(/[()（）-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return {
    code,
    name: stripped || STOCK_META[code]?.name || code,
  }
}

export function buildEventStockDescriptors(event) {
  if (!event || typeof event !== 'object') return []

  const candidates = [
    ...(Array.isArray(event?.stocks) ? event.stocks : []),
    ...(Array.isArray(event?.stockCodes) ? event.stockCodes : []),
    ...(Array.isArray(event?.relatedStocks) ? event.relatedStocks : []),
    event?.code,
    event?.ticker,
    event?.stockCode,
  ]
  const seen = new Set()
  const descriptors = []

  for (const candidate of candidates) {
    const descriptor = parseEventStockDescriptor(candidate)
    if (!descriptor || seen.has(descriptor.code)) continue
    seen.add(descriptor.code)
    descriptors.push(descriptor)
  }

  return descriptors
}

export function averagePriceRecord(value) {
  // Audit Phase 1.5 R4 (Codex R3 P2) — bare `Number(true) === 1` was
  // accepted as a valid price, then `inferEventActual` produced a fake
  // `neutral` outcome when `normalizeEventStockOutcome` fell back to
  // raw parent `event.priceAtEvent` with boolean values. Route through
  // canonical helper so booleans collapse before the `> 0` filter.
  const prices = Object.values(value || {})
    .map((price) => toNullableNumber(price))
    .filter((price) => price != null && price > 0)
  if (prices.length === 0) return null
  return prices.reduce((sum, price) => sum + price, 0) / prices.length
}

function averageEventReturnPct(priceAtEvent, priceAtExit, weights = null) {
  if (!priceAtEvent || !priceAtExit) return null
  if (typeof priceAtEvent !== 'object' || typeof priceAtExit !== 'object') return null
  if (Array.isArray(priceAtEvent) || Array.isArray(priceAtExit)) return null

  const hasWeights = weights && typeof weights === 'object' && !Array.isArray(weights)
  const exitCodes = new Set(Object.keys(priceAtExit))
  const weightCodes = hasWeights ? new Set(Object.keys(weights)) : null
  const codes = Object.keys(priceAtEvent).filter(
    (code) => exitCodes.has(code) && (!weightCodes || weightCodes.has(code))
  )
  if (codes.length === 0) return null

  let weightedPctSum = 0
  let totalWeight = 0
  for (const code of codes) {
    const entry = toNullableNumber(priceAtEvent[code])
    const exit = toNullableNumber(priceAtExit[code])
    if (entry == null || entry <= 0 || exit == null || exit <= 0) continue

    const weight = hasWeights ? (toNullableNumber(weights[code]) ?? 0) : 1
    if (weight <= 0) continue

    weightedPctSum += (exit / entry - 1) * 100 * weight
    totalWeight += weight
  }

  return totalWeight > 0 ? weightedPctSum / totalWeight : null
}

function classifyEventReturnPct(pct) {
  const neutralThresholdPct = 1
  if (Math.abs(pct) <= neutralThresholdPct + Number.EPSILON * 100) return 'neutral'
  return pct > 0 ? 'up' : 'down'
}

const EVENT_DIRECTION_ALIASES = Object.freeze({
  up: 'up',
  rise: 'up',
  rising: 'up',
  upward: 'up',
  positive: 'up',
  bullish: 'up',
  看多: 'up',
  利多: 'up',
  上漲: 'up',
  down: 'down',
  fall: 'down',
  falling: 'down',
  downward: 'down',
  negative: 'down',
  bearish: 'down',
  看空: 'down',
  利空: 'down',
  下跌: 'down',
  neutral: 'neutral',
  flat: 'neutral',
  sideways: 'neutral',
  unchanged: 'neutral',
  stable: 'neutral',
  觀望: 'neutral',
  中性: 'neutral',
  持平: 'neutral',
})

export function normalizeEventDirectionLabel(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase()
  return EVENT_DIRECTION_ALIASES[normalized] || null
}

export function eventDirectionsMatch(predicted, actual) {
  const normalizedPredicted = normalizeEventDirectionLabel(predicted)
  const normalizedActual = normalizeEventDirectionLabel(actual)
  if (!normalizedPredicted || !normalizedActual) return false
  return normalizedPredicted === normalizedActual
}

export function inferEventActual(priceAtEvent, priceAtExit, weights = null) {
  const pct = averageEventReturnPct(priceAtEvent, priceAtExit, weights)
  if (pct == null) return null
  return classifyEventReturnPct(pct)
}

export function isAutoNeutralEvent(event) {
  return Boolean(event?.source) && event?.pred === 'neutral'
}

/**
 * @param {any} event
 * @param {any} priceAtExit
 * @param {{ today?: string }} [options]
 */
export function autoReviewEvent(event, priceAtExit, { today } = {}) {
  if (!event || event.status !== 'tracking') return null
  if (event.recordType === 'news' || isAutoNeutralEvent(event)) return null
  if (!event.pred) return null
  if (!event.priceAtEvent || Object.keys(event.priceAtEvent).length === 0) return null
  if (!priceAtExit || Object.keys(priceAtExit).length === 0) return null

  // Require at least one overlapping stock code between entry and exit prices.
  // Without overlap, inferEventActual would average unrelated stocks and produce
  // a meaningless direction — flagged as P0 by multi-LLM review.
  const entryCodes = Object.keys(event.priceAtEvent)
  const exitCodes = Object.keys(priceAtExit)
  const hasOverlap = entryCodes.some((code) => exitCodes.includes(code))
  if (!hasOverlap) return null

  const actual = inferEventActual(event.priceAtEvent, priceAtExit)
  if (!actual) return null

  return {
    ...event,
    status: 'closed',
    exitDate: today || toSlashDate(),
    priceAtExit,
    actual,
    correct: eventDirectionsMatch(event.pred, actual),
    autoReviewed: true,
  }
}

export function appendPriceHistory(history, date, prices) {
  const next = Array.isArray(history) ? [...history] : []
  const idx = next.findIndex((item) => item?.date === date)
  const record = { date, prices }
  if (idx >= 0) next[idx] = record
  else next.push(record)
  return next.slice(-EVENT_HISTORY_LIMIT)
}

export function normalizeEventOutcomeLabel(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase()
  return ['supported', 'contradicted', 'mixed', 'inconclusive'].includes(normalized)
    ? normalized
    : 'inconclusive'
}

export function normalizeEventStockOutcome(value, event) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const descriptor =
    parseEventStockDescriptor(value) ||
    parseEventStockDescriptor({ code: value.code, name: value.name })
  const code = descriptor?.code || ''
  if (!code) return null
  const predicted =
    normalizeEventDirectionLabel(value.predicted) || normalizeEventDirectionLabel(event?.pred)
  // Audit Phase 1.5 R2 (Codex R1 P1) — normalize boolean/null inputs
  // at the top so downstream finite-checks see real numbers only.
  // The old `Number.isFinite(Number(false))` accepted booleans as `0`
  // and `Number(false → 0)` for `changePct` made the formatter render
  // a real `+0.0%`. Route through canonical helper first.
  const priceAtEventNorm = toNullableNumber(value.priceAtEvent)
  const priceAtExitNorm = toNullableNumber(value.priceAtExit)
  const changePctNorm = toNullableNumber(value.changePct)
  // SWEEP-3 (#12): when this outcome item omits its own price, fall back to the event's stored
  // price FOR THIS CODE ONLY — never the whole event's multi-code map. Passing the full map to
  // inferEventActual averages other stocks' directions and mislabels this individual stock; a
  // code with no price anywhere must yield actual=null (未明), not the event-wide direction.
  const eventEntry = toNullableNumber(event?.priceAtEvent?.[code])
  const eventExit = toNullableNumber(event?.priceAtExit?.[code])
  const actual =
    normalizeEventDirectionLabel(value.actual) ||
    inferEventActual(
      priceAtEventNorm != null
        ? { [code]: priceAtEventNorm }
        : eventEntry != null
          ? { [code]: eventEntry }
          : null,
      priceAtExitNorm != null
        ? { [code]: priceAtExitNorm }
        : eventExit != null
          ? { [code]: eventExit }
          : null
    )
  const thesisHeld = typeof value.thesisHeld === 'boolean' ? value.thesisHeld : null
  return {
    code,
    name: descriptor?.name || code,
    predicted,
    actual: actual || null,
    priceAtEvent: priceAtEventNorm != null && priceAtEventNorm > 0 ? priceAtEventNorm : null,
    priceAtExit: priceAtExitNorm != null && priceAtExitNorm > 0 ? priceAtExitNorm : null,
    changePct: changePctNorm != null ? Math.round(changePctNorm * 100) / 100 : null,
    thesisHeld,
    outcomeLabel: normalizeEventOutcomeLabel(value.outcomeLabel),
    note: String(value.note || '').trim(),
  }
}

export function buildEventStockOutcomes(event) {
  const descriptors = buildEventStockDescriptors(event)
  if (descriptors.length === 0) return []
  return descriptors
    .map(({ code, name }) => {
      // Audit Phase 1.5 R4 (Qwen R3 follow-up) — bare Number(true) was
      // accepted as price $1, then inferEventActual returned fake
      // outcome. Route through canonical helper.
      const entryPrice = toNullableNumber(event?.priceAtEvent?.[code])
      const exitPrice = toNullableNumber(event?.priceAtExit?.[code])
      const actual =
        inferEventActual(
          entryPrice != null && entryPrice > 0 ? { [code]: entryPrice } : null,
          exitPrice != null && exitPrice > 0 ? { [code]: exitPrice } : null
        ) || (descriptors.length === 1 ? normalizeEventDirectionLabel(event?.actual) : null)
      const changePct =
        entryPrice != null && entryPrice > 0 && exitPrice != null && exitPrice > 0
          ? (exitPrice / entryPrice - 1) * 100
          : null
      const predicted = normalizeEventDirectionLabel(event?.pred)
      let outcomeLabel = 'inconclusive'
      if (predicted && actual) {
        if (predicted === actual) outcomeLabel = 'supported'
        else if (actual === 'neutral' || predicted === 'neutral') outcomeLabel = 'mixed'
        else outcomeLabel = 'contradicted'
      }
      const thesisHeld =
        outcomeLabel === 'supported' ? true : outcomeLabel === 'contradicted' ? false : null
      const roundedChangePct = roundForSignedDisplay(changePct, 1)
      const autoNote =
        roundedChangePct != null
          ? `${name} 事件價 ${entryPrice.toFixed(1)} -> 結案 ${exitPrice.toFixed(1)}（${roundedChangePct >= 0 ? '+' : ''}${roundedChangePct.toFixed(1)}%）`
          : event?.actualNote || ''
      return normalizeEventStockOutcome(
        {
          code,
          name,
          predicted,
          actual,
          priceAtEvent: entryPrice,
          priceAtExit: exitPrice,
          changePct,
          thesisHeld,
          outcomeLabel,
          note: autoNote,
        },
        event
      )
    })
    .filter(Boolean)
}

export function formatEventStockOutcomeLine(outcome) {
  if (!outcome) return ''
  const actualLabel =
    outcome.actual === 'up'
      ? '上漲'
      : outcome.actual === 'down'
        ? '下跌'
        : outcome.actual === 'neutral'
          ? '中性'
          : '未明'
  const verdict =
    outcome.outcomeLabel === 'supported'
      ? '支持原判斷'
      : outcome.outcomeLabel === 'contradicted'
        ? '與原判斷相反'
        : outcome.outcomeLabel === 'mixed'
          ? '部分支持'
          : '暫無定論'
  // Audit Phase 1.5 (Qwen R7-F2) — same boolean trap as events.js:285.
  const pctValue = toNullableNumber(outcome.changePct)
  const roundedPctValue = roundForSignedDisplay(pctValue, 1)
  const pct =
    roundedPctValue != null
      ? `（${roundedPctValue >= 0 ? '+' : ''}${roundedPctValue.toFixed(1)}%）`
      : ''
  return `${outcome.name || outcome.code}：${actualLabel}${pct}｜${verdict}`
}

/**
 * Infer catalyst type from event title text
 * @returns {'earnings'|'corporate'|'industry'|'macro'|'technical'|null}
 */
export function inferCatalystType(event) {
  const text = `${event?.title || ''} ${event?.detail || ''}`.toLowerCase()
  const eventType = inferEventType(event)
  if (eventType === 'earnings') return 'earnings'
  if (eventType === 'ex-dividend' || eventType === 'shareholding-meeting') return 'corporate'
  if (eventType === 'macro') return 'macro'
  if (eventType === 'technical') return 'technical'
  if (eventType === 'strategic') {
    if (/政策|法規|關稅|補助|央行|利率/.test(text)) return 'macro'
    if (/產能|訂單|供應鏈|技術|製程|平台|ai/.test(text)) return 'industry'
    return 'corporate'
  }
  if (eventType === 'informational') return 'corporate'
  if (!text) return null
  if (/營收|財報|eps|法說|季報|年報/.test(text)) return 'earnings'
  if (/併購|增資|庫藏|董事|除權|除息/.test(text)) return 'corporate'
  if (/產能|訂單|供應鏈|技術|製程/.test(text)) return 'industry'
  if (/fed|利率|gdp|cpi|央行|匯率|關稅/.test(text)) return 'macro'
  if (/外資|融資|融券|成交量|突破|跌破/.test(text)) return 'technical'
  return null
}

/**
 * Infer impact level from catalyst type
 * @returns {'high'|'medium'|'low'|null}
 */
export function inferImpact(event) {
  const eventType = inferEventType(event)
  if (eventType === 'earnings' || eventType === 'strategic') return 'high'
  if (eventType === 'ex-dividend' || eventType === 'shareholding-meeting') return 'medium'
  if (eventType === 'informational') return 'low'
  const type = event?.catalystType
  if (!type) return null
  if (type === 'earnings') return 'high'
  if (type === 'technical') return 'low'
  return 'medium'
}

export function normalizeEventRecord(event) {
  if (!event || typeof event !== 'object') return null
  const isStoredAutoReviewedNeutral = event.autoReviewed === true && event.pred === 'neutral'
  const status = isStoredAutoReviewedNeutral
    ? 'closed'
    : event.status === 'tracking'
      ? 'tracking'
      : isClosedEvent(event)
        ? 'closed'
        : 'pending'
  const priceAtEvent = normalizePriceRecord(event.priceAtEvent, event)
  const priceAtExit = normalizePriceRecord(event.priceAtExit, event)
  const reviewDate = event.reviewDate || null
  const eventDate =
    event.eventDate || (status === 'closed' ? event.date || reviewDate || null : null)
  const trackingStart = event.trackingStart || eventDate || null
  const exitDate = event.exitDate || (status === 'closed' ? reviewDate || null : null)
  const actual =
    normalizeEventDirectionLabel(event.actual) || inferEventActual(priceAtEvent, priceAtExit)
  const stockOutcomes =
    Array.isArray(event.stockOutcomes) && event.stockOutcomes.length > 0
      ? event.stockOutcomes.map((item) => normalizeEventStockOutcome(item, event)).filter(Boolean)
      : status === 'closed'
        ? buildEventStockOutcomes({ ...event, priceAtEvent, priceAtExit, actual })
        : []
  const catalystType = event.catalystType || inferCatalystType(event)
  const eventType = inferEventType(event)

  // Discriminator: items with pred (directional hypothesis) are 'event',
  // pure informational items are 'news'. Uses `recordType` (not `type`) because
  // `event.type` is already used for catalyst classification (法說/財報/營收/etc.)
  // and overwriting it would break EventCard color mapping + filter buttons.
  const recordType =
    event.recordType === 'news' || event.recordType === 'event'
      ? event.recordType
      : event.pred || status === 'tracking' || event.trackingStart || priceAtEvent
        ? 'event'
        : 'news'

  // Preserve legacy categorical `type` (法說/財報/營收/etc.) used by EventCard
  // color mapping and EventsFilter buttons. If the incoming event carries
  // type='event' or type='news' (recordType discriminator values that leaked into
  // the wrong field), strip it so filter buttons don't break.  We delete
  // the collision rather than overwrite with null, so event.type is simply
  // absent — matching the same shape as seed events that omit the field.
  const RECORD_TYPE_COLLISION = new Set(['event', 'news'])
  const sanitizedType = RECORD_TYPE_COLLISION.has(event.type) ? undefined : event.type
  const needsThesisReview =
    typeof event.needsThesisReview === 'boolean'
      ? event.needsThesisReview
      : recordType === 'event' && shouldEventNeedThesisReview({ ...event, eventType })

  return {
    ...event,
    type: sanitizedType,
    recordType,
    eventType,
    eventTypeLabel: getEventTypeLabel(eventType),
    needsThesisReview,
    label: String(event.label || event.title || '').trim(),
    sub: String(event.sub || event.detail || '').trim(),
    status,
    stocks: buildEventStockDescriptors(event).map((item) => `${item.name} ${item.code}`),
    eventDate,
    trackingStart,
    exitDate,
    priceAtEvent,
    priceAtExit,
    priceHistory: normalizePriceHistory(event.priceHistory, event),
    actual: actual || null,
    actualNote: event.actualNote || '',
    stockOutcomes,
    ...(isStoredAutoReviewedNeutral
      ? {
          autoReviewed: false,
          autoClosed: true,
          autoClosedReason: APP_LABELS.eventClosedWithoutPrediction,
          verificationStatus: 'not-applicable',
        }
      : {}),
    correct: isStoredAutoReviewedNeutral
      ? null
      : typeof event.correct === 'boolean'
        ? event.correct
        : null,
    lessons: event.lessons || '',
    reviewDate,
    // Catalyst fields (backward compatible)
    catalystType: catalystType || null,
    impact: event.impact || inferImpact({ ...event, catalystType, eventType }) || null,
    relatedThesisIds: Array.isArray(event.relatedThesisIds) ? event.relatedThesisIds : [],
    pillarImpact: event.pillarImpact || null,
  }
}

const BUILT_IN_SEED_EVENT_TITLES = new Map(
  NEWS_EVENTS.map((ev) => [ev.id, String(ev.title || '').trim()])
)

export function isBuiltInSeedEvent(event) {
  if (!event || typeof event !== 'object') return false
  if (typeof event.id !== 'number' || !Number.isInteger(event.id)) return false
  if (!BUILT_IN_SEED_EVENT_TITLES.has(event.id)) return false
  return String(event.title || '').trim() === BUILT_IN_SEED_EVENT_TITLES.get(event.id)
}

export function filterOutBuiltInSeedEvents(items) {
  return (Array.isArray(items) ? items : []).filter((item) => !isBuiltInSeedEvent(item))
}

export function normalizeNewsEvents(items) {
  return filterOutBuiltInSeedEvents(items).map(normalizeEventRecord).filter(Boolean)
}

export function buildEventReviewEvidenceRefs(event, reviewDate = toSlashDate()) {
  const refId = String(event?.id || '').trim()
  const label = event?.title ? `事件驗證：${event.title}` : '事件驗證'
  const codes = buildEventStockDescriptors(event).map((item) => item.code)
  const refs = (codes.length > 0 ? codes : ['']).map((code) => ({
    type: 'review',
    refId,
    code,
    label,
    date: reviewDate,
  }))
  return normalizeBrainEvidenceRefs(refs)
}
