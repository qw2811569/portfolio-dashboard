// @ts-check
import { normalizeEventRecord } from './events.js'
import { isClosedEvent } from './eventUtils.js'
import { buildCanonicalEventSemanticKey, isDerivedMeetingEvent } from './eventSemanticKey.js'
import { pickNewerMeetingChangeNotice } from './meetingChangeNotice.js'

/**
 * @param {any[]} [events]
 * @returns {any[]}
 */
export function dedupeNormalizedEvents(events = []) {
  const indexByKey = new Map()
  const rows = []

  for (const event of events) {
    const key = buildCanonicalEventSemanticKey(event) || event?.id || ''
    if (!key) continue
    const existingIndex = indexByKey.get(key)
    if (existingIndex == null) {
      indexByKey.set(key, rows.length)
      rows.push(event)
      continue
    }
    if (isBatchUnionSemanticKey(key)) {
      rows[existingIndex] = mergeBatchUnionEventFields(rows[existingIndex], event, key)
    }
  }

  return rows
}

/** @param {any} event @param {string} [semanticKey] */
export function isNewsLikeEvent(event, semanticKey = '') {
  if (isDerivedMeetingEvent(event)) return false
  if (String(semanticKey || '').startsWith('news:')) return true
  const id = String(event?.id || '').trim()
  const recordType = String(event?.recordType || '')
    .trim()
    .toLowerCase()
  const type = String(event?.type || '')
    .trim()
    .toLowerCase()
  const source = String(event?.source || '')
    .trim()
    .toLowerCase()
  if (type === 'news') return true
  if (source === 'rss' || source.startsWith('rss-')) return true
  if (
    source === 'finmind-news' ||
    source === 'vm-news-feed' ||
    source === 'news-feed' ||
    source === 'cbc-news' ||
    source === 'fsc-rss'
  ) {
    return true
  }
  const isScheduled =
    source === 'auto-calendar' ||
    source === 'twse-ex-rights' ||
    source === 'finmind-dividend' ||
    source === 'finmind-capital-reduction' ||
    source === 'preannouncements' ||
    source === 'dgbas-calendar' ||
    source === 'cbc-board' ||
    source === 'cbc-fx' ||
    source === 'mof-calendar' ||
    source === 'market-holidays' ||
    source === 'mops' ||
    /^(?:rev|earnings|div-season|dgbas|market-holiday|fomc|cbc-board|cbc-fx|mof-export|twse-ex-rights|finmind-dividend|preann|mops-conf)-/i.test(
      id
    )
  if (isScheduled) return false
  return recordType === 'news'
}

/** @param {string} [semanticKey] */
function isBatchUnionSemanticKey(semanticKey = '') {
  return (
    semanticKey.startsWith('rev:') ||
    semanticKey.startsWith('div-season:') ||
    semanticKey.startsWith('earnings:')
  )
}

/** @param {any} entry */
function extractCanonicalStockCode(entry) {
  const raw =
    entry && typeof entry === 'object'
      ? entry.code || entry.stockCode || entry.ticker || entry.id
      : entry
  const match = String(raw || '')
    .trim()
    .toUpperCase()
    .match(/\d{4,6}[A-Z]?L?/)
  return match?.[0] || ''
}

/** @param {any[]} [existingStocks] @param {any[]} [nextStocks] */
function unionEventStocks(existingStocks = [], nextStocks = []) {
  const byCode = new Map()
  const order = []
  /** @param {any} list */
  const append = (list) => {
    for (const item of Array.isArray(list) ? list : []) {
      const code = extractCanonicalStockCode(item)
      const label = String(item || '').trim()
      if (!code) {
        if (label && !byCode.has(label)) {
          byCode.set(label, label)
          order.push(label)
        }
        continue
      }
      if (!byCode.has(code)) {
        byCode.set(code, item)
        order.push(code)
      } else {
        const prev = String(byCode.get(code) || '').trim()
        if (label.length > prev.length) byCode.set(code, item)
      }
    }
  }
  append(existingStocks)
  append(nextStocks)
  return order.map((key) => byCode.get(key))
}

/** @param {any[]} [events] @param {any[]} [unionStocks] */
function extractHoldingLabels(events = [], unionStocks = []) {
  const labelByCode = new Map()
  const pairPattern = /([\u4e00-\u9fffA-Za-z0-9&.-]+)\((\d{4,6}[A-Z]?L?)\)/g
  for (const event of events) {
    const text = String(event?.detail || '')
    for (const match of text.matchAll(pairPattern)) {
      const code = match[2].toUpperCase()
      if (!labelByCode.has(code)) labelByCode.set(code, `${match[1]}(${code})`)
    }
  }
  return unionStocks
    .map((entry) => {
      const code = extractCanonicalStockCode(entry)
      if (!code) return String(entry || '').trim()
      if (labelByCode.has(code)) return labelByCode.get(code)
      const raw = String(entry || '').trim()
      return raw && raw !== code ? raw : code
    })
    .filter(Boolean)
}

/** @param {string[]} [labels] */
function formatMergedHoldingSummary(labels = []) {
  if (labels.length === 0) return ''
  if (labels.length <= 3) return labels.join('、')
  return `${labels.slice(0, 3).join('、')} 等 ${labels.length} 檔`
}

/** @param {any} baseDetail @param {string} semanticKey @param {string} summary @param {boolean} [clearEmptySummary] */
function rebuildBatchUnionDetail(baseDetail, semanticKey, summary, clearEmptySummary = false) {
  const detail = String(baseDetail || '').trim()
  if (!summary) {
    if (
      clearEmptySummary &&
      (semanticKey.startsWith('rev:') || semanticKey.startsWith('earnings:'))
    ) {
      return detail.replace(/\s*·\s*關注：.*$/, '').trim()
    }
    return detail
  }
  if (semanticKey.startsWith('rev:') || semanticKey.startsWith('earnings:')) {
    const cleaned = detail.replace(/\s*·\s*關注：.*$/, '').trim()
    return cleaned ? `${cleaned} · 關注：${summary}` : `關注：${summary}`
  }
  if (semanticKey.startsWith('div-season:')) {
    if (/關注\s+.*?\s+的除權息日程與填息表現/.test(detail)) {
      return detail.replace(
        /關注\s+.*?\s+的除權息日程與填息表現/,
        `關注 ${summary} 的除權息日程與填息表現`
      )
    }
    const cleaned = detail.replace(/\s*·\s*關注：.*$/, '').trim()
    return cleaned ? `${cleaned} · 關注：${summary}` : `關注：${summary}`
  }
  return detail
}

/** @param {any} existing @param {any} nextEvent @param {string} semanticKey */
function mergeBatchUnionEventFields(existing, nextEvent, semanticKey) {
  const stocks = unionEventStocks(existing?.stocks, nextEvent?.stocks)
  const labels = extractHoldingLabels([existing, nextEvent], stocks)
  const summary = formatMergedHoldingSummary(labels)
  const baseDetail = nextEvent?.detail || existing?.detail || ''
  const detail = rebuildBatchUnionDetail(baseDetail, semanticKey, summary)
  return normalizeEventRecord({
    ...existing,
    ...nextEvent,
    id: existing?.id || nextEvent.id,
    stocks,
    detail,
    sub: detail,
  })
}

/** @param {any} event */
function isAutoCalendarManagedEvent(event) {
  const source = String(event?.source || '')
    .trim()
    .toLowerCase()
  return Boolean(source && source !== 'manual' && source !== 'user')
}

/**
 * Pure merge: calendar rows onto an existing list. Returns `prev` itself when nothing changed.
 * @param {any} prev
 * @param {any[]} normalized
 * @param {{ replaceBatchStocks?: boolean, clearEmptyBatchStocks?: boolean }} [options]
 */
export function mergeCalendarEvents(
  prev,
  normalized,
  { replaceBatchStocks = false, clearEmptyBatchStocks = false } = {}
) {
  if (!Array.isArray(normalized) || normalized.length === 0) return prev

  const current = Array.isArray(prev) ? [...prev] : []
  const indexById = new Map(current.map((event, index) => [event?.id, index]))
  const indexBySemanticKey = new Map()
  current.forEach((event, index) => {
    // Never match or overwrite manually created user events or news articles by semantic key.
    if (!isAutoCalendarManagedEvent(event)) return
    const semanticKey = buildCanonicalEventSemanticKey(event)
    if (!semanticKey || isNewsLikeEvent(event, semanticKey)) return
    if (!indexBySemanticKey.has(semanticKey)) {
      indexBySemanticKey.set(semanticKey, index)
    }
  })
  let changed = false

  for (const nextEvent of normalized) {
    const semanticKey = buildCanonicalEventSemanticKey(nextEvent)
    const nextIsNews = isNewsLikeEvent(nextEvent, semanticKey)
    let existingIndex = indexById.get(nextEvent.id)
    if (existingIndex == null && !nextIsNews && semanticKey) {
      existingIndex = indexBySemanticKey.get(semanticKey)
    }
    if (existingIndex == null) {
      current.push(nextEvent)
      const insertedIndex = current.length - 1
      indexById.set(nextEvent.id, insertedIndex)
      if (!nextIsNews && semanticKey && isAutoCalendarManagedEvent(nextEvent)) {
        indexBySemanticKey.set(semanticKey, insertedIndex)
      }
      changed = true
      continue
    }

    const existing = current[existingIndex]
    // News articles and scheduled calendar events must never overwrite each other.
    if (isNewsLikeEvent(existing) !== nextIsNews) continue
    // Closed events are historical facts — never rewrite them on refresh.
    if (isClosedEvent(existing)) continue
    // Never downgrade an official dated event back to an estimated fallback record.
    const existingEstimated =
      Boolean(existing?.estimated) || String(existing?.title || '').includes('（預估）')
    const nextEstimated =
      Boolean(nextEvent?.estimated) || String(nextEvent?.title || '').includes('（預估）')
    if (!existingEstimated && nextEstimated) continue

    const preserveUserPred = existing?.pred && existing.pred !== 'neutral'
    const hasStartedTracking = Boolean(existing?.status) && existing.status !== 'pending'
    const batchUnion = !nextIsNews && isBatchUnionSemanticKey(semanticKey)
    const nextBatchStocks = batchUnion ? unionEventStocks([], nextEvent?.stocks) : []
    const shouldReplaceBatchStocks =
      Boolean(replaceBatchStocks) &&
      !preserveUserPred &&
      !hasStartedTracking &&
      (nextBatchStocks.length > 0 || Boolean(clearEmptyBatchStocks))
    const mergedStocks = batchUnion
      ? shouldReplaceBatchStocks
        ? nextBatchStocks
        : unionEventStocks(existing?.stocks, nextEvent?.stocks)
      : nextEvent.stocks
    const mergedDetail = batchUnion
      ? rebuildBatchUnionDetail(
          nextEvent?.detail || existing?.detail || '',
          semanticKey,
          formatMergedHoldingSummary(
            extractHoldingLabels(
              shouldReplaceBatchStocks ? [nextEvent] : [existing, nextEvent],
              mergedStocks
            )
          ),
          shouldReplaceBatchStocks
        )
      : nextEvent.detail

    const mergedChangeNotice = pickNewerMeetingChangeNotice(
      existing?.meetingChangeNotice,
      nextEvent?.meetingChangeNotice
    )
    const merged = normalizeEventRecord({
      ...existing,
      ...nextEvent,
      id: existing?.id || nextEvent.id,
      ...(batchUnion ? { stocks: mergedStocks, detail: mergedDetail, sub: mergedDetail } : {}),
      ...(mergedChangeNotice ? { meetingChangeNotice: mergedChangeNotice } : {}),
      pred: preserveUserPred ? existing.pred : (nextEvent.pred ?? existing?.pred),
      predReason: preserveUserPred
        ? existing?.predReason || nextEvent.predReason
        : existing?.predReason || nextEvent.predReason,
      status: existing?.status || nextEvent.status,
      trackingStart: existing?.trackingStart || nextEvent.trackingStart,
      // Prices are observed on this side. The calendar never carries them, so a refresh must not
      // blank the starting price, replacement trail or restart the observation window.
      priceAtEvent: existing?.priceAtEvent || nextEvent.priceAtEvent,
      priceAtEventDate: existing?.priceAtEventDate || nextEvent.priceAtEventDate,
      priceAtEventBefore: existing?.priceAtEventBefore || nextEvent.priceAtEventBefore,
      priceAtExit: existing?.priceAtExit || nextEvent.priceAtExit,
      priceHistory:
        Array.isArray(existing?.priceHistory) && existing.priceHistory.length > 0
          ? existing.priceHistory
          : nextEvent.priceHistory,
      exitDate: existing?.exitDate || nextEvent.exitDate,
      reviewDate: existing?.reviewDate || nextEvent.reviewDate,
      actual: existing?.actual || nextEvent.actual,
      actualNote: existing?.actualNote || nextEvent.actualNote,
      lessons: existing?.lessons || nextEvent.lessons,
      correct: typeof existing?.correct === 'boolean' ? existing.correct : nextEvent.correct,
      unscoredReason: existing?.unscoredReason || nextEvent.unscoredReason,
      stockOutcomes:
        Array.isArray(existing?.stockOutcomes) && existing.stockOutcomes.length > 0
          ? existing.stockOutcomes
          : nextEvent.stockOutcomes,
    })

    if (JSON.stringify(existing) !== JSON.stringify(merged)) {
      current[existingIndex] = merged
      changed = true
    }
  }

  return changed ? current : prev
}

/**
 * A stored list (cloud / reloaded snapshot) may arrive after the calendar. Replacing the state with
 * it would drop the calendar rows already on screen, so carry them onto the stored list.
 * @param {any[]} storedEvents
 * @param {any} prev
 */
export function keepCalendarEvents(storedEvents, prev) {
  const calendarRows = (Array.isArray(prev) ? prev : []).filter(isAutoCalendarManagedEvent)
  return mergeCalendarEvents(storedEvents, calendarRows, { replaceBatchStocks: true })
}
