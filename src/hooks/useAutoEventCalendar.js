import { useCallback, useEffect, useRef } from 'react'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { normalizeEventRecord } from '../lib/events.js'
import {
  dedupeNormalizedEvents,
  keepCalendarEvents,
  mergeCalendarEvents,
} from '../lib/calendarEventMerge.js'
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
              clearEmptyBatchStocks: codes.length > 0,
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

export { dedupeNormalizedEvents, keepCalendarEvents, mergeCalendarEvents, mergeNewsEvents }
