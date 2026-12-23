import { useCallback, useEffect, useRef } from 'react'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { normalizeEventRecord } from '../lib/events.js'
import { isClosedEvent } from '../lib/eventUtils.js'
import { buildCanonicalEventSemanticKey, isDerivedMeetingEvent } from '../lib/eventSemanticKey.js'
import {
  beginEventCalendarSourceStatusCycle,
  finishEventCalendarSourceStatusCycle,
  recordEventCalendarSourceStatus,
  resetEventCalendarSourceStatusForPortfolio,
} from '../lib/eventCalendarSourceStatus.js'
import { requestSharedNewsFeed } from '../lib/sharedNewsFeed.js'
import { recordEventCalendarMaintenance } from '../lib/finmindMaintenanceNotice.js'

export const DEFAULT_EVENT_CALENDAR_BATCH_SIZE = 5
const DEFAULT_EVENT_CALENDAR_TIMEOUT_MS = 20000
// Audit 2026-05-18 (Codex R1 PR #159): aligned with /api/news-feed default
// AND IndustryNewsCard's maxDayDelta=8. Live VM evidence showed the
// drawer's industry-news section was always empty because this caller
// sent days=3 (overriding the API default) and the news collector cron
// had lagged > 3 days. 8 days survives realistic cron lag without
// stretching past the contract.

function normalizeStockCodes(stockCodes = []) {
  return Array.from(
    new Set(
      (Array.isArray(stockCodes) ? stockCodes : [])
        .map((code) =>
          String(code || '')
            .trim()
            .toUpperCase()
        )
        .filter(Boolean)
    )
  ).sort()
}

function chunkStockCodes(stockCodes, batchSize) {
  const size = Math.max(1, Number(batchSize) || DEFAULT_EVENT_CALENDAR_BATCH_SIZE)
  const chunks = []
  for (let index = 0; index < stockCodes.length; index += size) {
    chunks.push(stockCodes.slice(index, index + size))
  }
  return chunks
}

function dedupeNormalizedEvents(events = []) {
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

function isNewsLikeEvent(event, semanticKey = '') {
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

function isBatchUnionSemanticKey(semanticKey = '') {
  return (
    semanticKey.startsWith('rev:') ||
    semanticKey.startsWith('div-season:') ||
    semanticKey.startsWith('earnings:')
  )
}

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

function unionEventStocks(existingStocks = [], nextStocks = []) {
  const byCode = new Map()
  const order = []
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

function formatMergedHoldingSummary(labels = []) {
  if (labels.length === 0) return ''
  if (labels.length <= 3) return labels.join('、')
  return `${labels.slice(0, 3).join('、')} 等 ${labels.length} 檔`
}

function rebuildBatchUnionDetail(baseDetail, semanticKey, summary) {
  const detail = String(baseDetail || '').trim()
  if (!summary) return detail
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

function isAutoCalendarManagedEvent(event) {
  const source = String(event?.source || '')
    .trim()
    .toLowerCase()
  return Boolean(source && source !== 'manual' && source !== 'user')
}

/** Pure merge: calendar rows onto an existing list. Returns `prev` itself when nothing changed. */
export function mergeCalendarEvents(prev, normalized, { replaceBatchStocks = false } = {}) {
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
    const shouldReplaceBatchStocks =
      Boolean(replaceBatchStocks) && !preserveUserPred && !hasStartedTracking
    const batchUnion = !nextIsNews && isBatchUnionSemanticKey(semanticKey)
    const mergedStocks = batchUnion
      ? shouldReplaceBatchStocks
        ? unionEventStocks([], nextEvent?.stocks)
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
          )
        )
      : nextEvent.detail

    const merged = normalizeEventRecord({
      ...existing,
      ...nextEvent,
      id: existing?.id || nextEvent.id,
      ...(batchUnion ? { stocks: mergedStocks, detail: mergedDetail, sub: mergedDetail } : {}),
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
 */
export function keepCalendarEvents(storedEvents, prev) {
  const calendarRows = (Array.isArray(prev) ? prev : []).filter(isAutoCalendarManagedEvent)
  return mergeCalendarEvents(storedEvents, calendarRows, { replaceBatchStocks: true })
}

function mergeNewsEvents(setNewsEvents, normalized, options) {
  if (normalized.length === 0) return
  setNewsEvents((prev) => mergeCalendarEvents(prev, normalized, options))
}

async function fetchCalendarBatch({ stockCodes, timeoutMs, isCurrent = () => true }) {
  const params = new URLSearchParams({ range: '60', fast: '1' })
  if (stockCodes.length > 0) params.set('codes', stockCodes.join(','))

  const res = await fetch(`${API_ENDPOINTS.EVENT_CALENDAR}?${params}`, {
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    if (isCurrent()) {
      recordEventCalendarSourceStatus({
        sourceStatus: { 'event-calendar': { status: 'failed', label: '事件行事曆' } },
      })
    }
    return { ok: false, events: [] }
  }

  const data = await res.json()
  // PD-8: this response is what carries FinMind news events into the news page; keep its maintenance state
  if (isCurrent()) {
    recordEventCalendarMaintenance(data)
    recordEventCalendarSourceStatus(data)
  }
  const sourceUpdatedAt = String(data.generatedAt || '').trim() || new Date().toISOString()
  return {
    ok: true,
    events: (Array.isArray(data.events) ? data.events : [])
      .map((event) =>
        normalizeEventRecord({
          ...event,
          eventDate: event?.eventDate || event?.date || null,
          sourceUpdatedAt: event?.sourceUpdatedAt || sourceUpdatedAt,
        })
      )
      .filter(Boolean),
  }
}

async function fetchNewsFeedEvents({ stockCodes, scope }) {
  if (!stockCodes.length) return []
  const snapshot = await requestSharedNewsFeed(stockCodes, undefined, scope)
  return snapshot.events
}

function startNewsFeedEventsRequest({ stockCodes, scope, setNewsEvents, logFailures }) {
  return fetchNewsFeedEvents({ stockCodes, scope })
    .then((events) => {
      const feedEvents = dedupeNormalizedEvents(events)
      mergeNewsEvents(setNewsEvents, feedEvents)
      return feedEvents
    })
    .catch((error) => {
      if (logFailures) {
        console.warn('自動新聞載入失敗:', error)
      }
      return []
    })
}

/**
 * 自動事件行事曆 hook
 *
 * 直接呼叫 /api/event-calendar 即時 API 獲取事件資料
 * 事件來源包括：
 * 1. 月營收公布日（每月 1-10 號）
 * 2. FOMC、台灣央行等固定行事曆
 * 3. 除權息預估
 * 4. FinMind 個股新聞（篩選法說/股東會/除權息關鍵字）
 * 5. VM news-feed cron 蒐集的多來源持倉新聞
 *
 * 持股篩選機制（2026-07-26 對齊實作·#859 review 抓到本註解與 code 相反）：
 * 持股 codes 以 `?codes=` query param 傳給兩個 API（見 fetchCalendarBatch() 與
 * fetchNewsFeedEvents()），相關性篩選在 API 端完成；mergeNewsEvents() 僅
 * dedupe/upsert，無 post-merge 前端持股 filter。公共事件（FOMC、央行、財報季）
 * 不綁 codes，所有人都看到。
 */
/**
 * @param {{
 *   setNewsEvents?: (next: any[] | ((prev: any[]) => any[])) => void,
 *   logFailures?: boolean,
 *   batchSize?: number,
 *   timeoutMs?: number,
 * }} [options]
 */
export function useAutoEventCalendar({
  setNewsEvents = () => {},
  activePortfolioId = null,
  logFailures = false,
  batchSize = DEFAULT_EVENT_CALENDAR_BATCH_SIZE,
  timeoutMs = DEFAULT_EVENT_CALENDAR_TIMEOUT_MS,
} = {}) {
  // SCAN-R5: the auto-events fan-out runs several multi-second batch fetches + a news-feed fetch, each of
  // which merges into the SHARED newsEvents state (and is persisted per-portfolio). Without a guard, a
  // portfolio switch mid-flight lets portfolio A's batch merge its holding-specific events into portfolio
  // B's live newsEvents and write them back to A — persistent cross-portfolio corruption. Mirror the
  // refreshAnalystReports guard (useReportRefreshWorkflow): a ref that tracks the active portfolio, compared
  // against the id the fan-out STARTED for. Assigned DURING render (not a passive effect) so the ref is
  // synchronously latest the instant a switch commits — closing the commit→effect stale window a useEffect
  // would leave open (Codex R1). Mirrors the sibling's render-time assignment.
  const activePortfolioIdRef = useRef(activePortfolioId)
  // eslint-disable-next-line react-hooks/refs -- ticket=SCAN-R5 reason=latest-ref pattern; render-time write closes the commit→effect stale window so a mid-flight portfolio switch is detected the instant it commits (mirrors useReportRefreshWorkflow)
  activePortfolioIdRef.current = activePortfolioId
  const latestRoundRef = useRef(0)
  const prevPortfolioIdRef = useRef(activePortfolioId)
  useEffect(() => {
    if (prevPortfolioIdRef.current !== activePortfolioId) {
      prevPortfolioIdRef.current = activePortfolioId
      resetEventCalendarSourceStatusForPortfolio()
    }
  }, [activePortfolioId])

  const fetchAutoEvents = useCallback(
    async (stockCodes = []) => {
      const startedPortfolioId = activePortfolioIdRef.current
      const round = latestRoundRef.current + 1
      latestRoundRef.current = round
      // A newer round means the holdings changed: this one still names a stock that was sold.
      const isCurrentPortfolio = () =>
        activePortfolioIdRef.current === startedPortfolioId && latestRoundRef.current === round
      // Drop every post-await merge if the user switched portfolios while this fan-out was in flight.
      const guardedSetNewsEvents = (updater) => {
        if (!isCurrentPortfolio()) return
        setNewsEvents(updater)
      }
      const codes = normalizeStockCodes(stockCodes)
      const batches = codes.length > 0 ? chunkStockCodes(codes, batchSize) : [[]]
      const collected = []
      const cycleToken = beginEventCalendarSourceStatusCycle()
      const feedEventsPromise = startNewsFeedEventsRequest({
        stockCodes: codes,
        scope: startedPortfolioId,
        setNewsEvents: guardedSetNewsEvents,
        logFailures,
      })

      try {
        let hadBatchFailure = false
        const calendarBatchEvents = []
        for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
          const batch = batches[batchIndex]
          // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
          try {
            const batchResult = await fetchCalendarBatch({
              stockCodes: batch,
              timeoutMs,
              isCurrent: isCurrentPortfolio,
            })
            if (!batchResult.ok) {
              hadBatchFailure = true
              continue
            }
            const batchEvents = dedupeNormalizedEvents(batchResult.events)
            calendarBatchEvents.push(...batchEvents)
            collected.push(...batchEvents)
            mergeNewsEvents(guardedSetNewsEvents, batchEvents)
          } catch (error) {
            hadBatchFailure = true
            if (isCurrentPortfolio()) {
              recordEventCalendarSourceStatus({
                sourceStatus: { 'event-calendar': { status: 'failed', label: '事件行事曆' } },
              })
            }
            if (logFailures) {
              console.warn('自動事件行事曆載入失敗:', error)
            }
          }
        }

        if (!hadBatchFailure) {
          const completeCalendarEvents = dedupeNormalizedEvents(calendarBatchEvents)
          if (completeCalendarEvents.length > 0) {
            mergeNewsEvents(guardedSetNewsEvents, completeCalendarEvents, {
              replaceBatchStocks: true,
            })
          }
        }

        collected.push(...(await feedEventsPromise))
      } finally {
        if (isCurrentPortfolio()) {
          finishEventCalendarSourceStatusCycle(cycleToken)
        }
      }

      const normalized = dedupeNormalizedEvents(collected)
      if (normalized.length === 0) {
        return []
      }

      return normalized
    },
    [batchSize, logFailures, setNewsEvents, timeoutMs]
  )

  return { fetchAutoEvents }
}

export { dedupeNormalizedEvents, mergeNewsEvents }
