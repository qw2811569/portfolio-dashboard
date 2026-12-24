import { captureClientDiagnostic } from '../lib/runtimeLogger.js'
// @ts-check
import { useEffect, useRef } from 'react'
import { PORTFOLIO_VIEW_MODE } from '../constants.js'
import { APP_LABELS } from '../lib/appMessages.js'
import { formatAsOfMonthDay } from '../lib/asOfPresentation.js'
import { calendarDaysBetween, normalizeTradingDayKey } from '../lib/datetime.js'
import {
  readEventClose as readEventCloseImpl,
  resolveEventBaselineDate,
} from '../lib/eventBaselinePrice.js'
import { selectEventLifecycleState } from '../lib/eventCountdown.js'
import {
  autoReviewEvent,
  needsStockCodeForPrediction,
  parseStoredEventDate as parseStoredEventDateImpl,
} from '../lib/eventUtils.js'
import { isTradingDay } from '../lib/market.js'

/**
 * @typedef {{
 *   activePortfolioId?: string,
 *   ready?: boolean,
 *   viewMode?: string,
 *   newsEvents?: any[],
 *   setNewsEvents?: (eventsOrUpdater: any[] | ((prev: any[]) => any[])) => void,
 *   portfolioTransitionRef?: { current: { isHydrating: boolean } },
 *   getMarketQuotesForCodes?: (codes: string[], options?: { ensureSynced?: boolean, acceptedOnly?: boolean }) => Promise<Record<string, { price?: number, asOf?: string | null }>>,
 *   marketPriceVersion?: string | null,
 *   marketPriceDate?: string|null,
 *   normalizeNewsEvents?: (items: any[]) => any[],
 *   getEventStockCodes?: (event: any) => string[],
 *   parseSlashDate?: (value: string) => Date | null,
 *   parseStoredEventDate?: (value: string) => Date | null,
 *   toSlashDate?: (date?: Date) => string,
 *   appendPriceHistory?: (history: any, date: string, price: any) => any,
 *   readEventClose?: (code: string, dateKey: string) => Promise<number | null>,
 * }} UseEventLifecycleSyncOptions
 *
 * @param {UseEventLifecycleSyncOptions} options
 */
export function useEventLifecycleSync({
  activePortfolioId = '',
  ready = false,
  viewMode = PORTFOLIO_VIEW_MODE,
  newsEvents = [],
  setNewsEvents = () => {},
  portfolioTransitionRef = { current: { isHydrating: false } },
  getMarketQuotesForCodes = async () => ({}),
  marketPriceDate = null,
  marketPriceVersion = marketPriceDate,
  normalizeNewsEvents = (items) => items,
  getEventStockCodes = () => [],
  parseSlashDate = () => null,
  // Event-stored dates (event.date / event.trackingStart) can be DASHED YYYY-MM-DD — the
  // event-calendar API emits ISO-dashed dates and transitionEventStatus writes todayStorageDate()
  // (also dashed). parseSlashDate only matches slash YYYY/MM/DD, so parsing those with it returns
  // null and due pending events never transition to tracking (no baseline, never auto-reviewed in
  // the 3-day window). Use the STRICT dual-format parseStoredEventDate (slash OR dash only — NOT the
  // loose new Date(freeform) fallback of parseFlexibleDate, so a malformed event date can't drive a
  // transition — Codex R1). `today` stays on parseSlashDate (toSlashDate → genuinely slash). Defaults
  // to the real impl so prod is fixed without threading the helpers chain; still injectable for tests.
  parseStoredEventDate = parseStoredEventDateImpl,
  toSlashDate = () => new Date().toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' }),
  appendPriceHistory = (history) => history,
  readEventClose = readEventCloseImpl,
}) {
  const quoteReaderRef = useRef(getMarketQuotesForCodes)
  quoteReaderRef.current = getMarketQuotesForCodes
  const closeReaderRef = useRef(readEventClose)
  closeReaderRef.current = readEventClose
  const eventsRef = useRef(newsEvents)
  eventsRef.current = newsEvents
  const eventVersion = JSON.stringify(newsEvents)
  const isHydrating = portfolioTransitionRef.current.isHydrating

  useEffect(() => {
    // Run lifecycle sync regardless of which tab is active. Previously gated
    // to specific tabs, which meant events could miss auto-review if the user
    // never opened holdings/events/news/daily. Flagged as P0 by multi-LLM
    // review (Codex+Qwen R2 consensus).
    const shouldSyncLifecycle =
      ready &&
      viewMode === PORTFOLIO_VIEW_MODE &&
      !isHydrating &&
      !portfolioTransitionRef.current.isHydrating &&
      Array.isArray(eventsRef.current) &&
      eventsRef.current.length > 0

    if (!shouldSyncLifecycle) return

    const newsEvents = eventsRef.current
    let cancelled = false
    const quoteScopes = new Map()
    const scopeKey = (event) => JSON.stringify([...new Set(getEventStockCodes(event))].sort())

    const fetchMarketPriceMap = async (codes) => {
      // Synchronization belongs to the shared producer. This consumer only
      // reacts to accepted quote content, never to failed attempt metadata.
      const quotes = await quoteReaderRef.current(codes, {
        ensureSynced: false,
        acceptedOnly: true,
      })
      let acceptedQuoteDate
      const datedQuotes = Object.values(quotes).filter((quote) => quote?.asOf !== undefined)
      if (datedQuotes.length > 0) {
        const dates = datedQuotes.map((quote) => normalizeTradingDayKey(quote.asOf))
        acceptedQuoteDate =
          datedQuotes.length === Object.keys(quotes).length &&
          dates[0] &&
          dates.every((date) => date === dates[0])
            ? dates[0]
            : null
      }
      const prices = Object.fromEntries(
        Object.entries(quotes)
          .map(
            ([code, quote]) => /** @type {[string, number | undefined]} */ ([code, quote?.price])
          )
          .filter(
            (/** @type {[string, number | undefined]} */ [, price]) =>
              Number.isFinite(price) && Number(price) > 0
          )
      )
      return { prices: acceptedQuoteDate === null ? {} : prices, asOf: acceptedQuoteDate }
    }

    const buildEventPriceRecord = (event, priceMap) => {
      const codes = getEventStockCodes(event)
      const scopedPrices = quoteScopes.get(scopeKey(event))?.prices || priceMap
      const entries = codes
        .map((code) => /** @type {[string, number | undefined]} */ ([code, scopedPrices?.[code]]))
        .filter(
          (/** @type {[string, number | undefined]} */ [, price]) =>
            Number.isFinite(price) && Number(price) > 0
        )
      return entries.length > 0 ? Object.fromEntries(entries) : null
    }

    const syncEventLifecycle = async (events = newsEvents) => {
      let normalizedEvents = normalizeNewsEvents(events)
      if (normalizedEvents.length === 0) return normalizedEvents

      let today
      // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
      try {
        today = toSlashDate()
      } catch {
        return normalizedEvents
      }
      if (!today) return normalizedEvents
      const todayDate = parseSlashDate(today)
      if (!todayDate) return normalizedEvents
      const todayKey = normalizeTradingDayKey(today)
      if (!todayKey) return normalizedEvents
      const closeDateKey = normalizeTradingDayKey(marketPriceDate)
      const parseStoredDateKey = (value) => {
        if (!parseStoredEventDate(value)) return null
        return normalizeTradingDayKey(value)
      }

      // A dated event without a stock code (FOMC, filing deadlines) has no price to observe, so the
      // price path below can never move it on. It ends with its date and is never a hit or a miss.
      // With a prediction of its own it stays open: the card asks for the code instead.
      // 行事曆自動放的 neutral 不是誰的預測，日期過了就結束，不判對錯
      const autoNeutral = (event) => Boolean(event?.source) && event?.pred === 'neutral'
      normalizedEvents = normalizedEvents.map((event) => {
        if (event.recordType === 'news') return event
        if (event.autoReviewed === true && event.pred === 'neutral') {
          return {
            ...event,
            status: 'closed',
            exitDate: event.exitDate || event.date,
            correct: null,
            autoReviewed: false,
            autoClosed: true,
            autoClosedReason: APP_LABELS.eventClosedWithoutPrediction,
            verificationStatus: 'not-applicable',
          }
        }
        if (event.status !== 'pending' && !(event.status === 'tracking' && autoNeutral(event)))
          return event
        if (
          !autoNeutral(event) &&
          (getEventStockCodes(event).length > 0 || needsStockCodeForPrediction(event))
        )
          return event
        const scheduled = parseStoredDateKey(event.date)
        if (!scheduled || scheduled >= todayKey) return event
        return {
          ...event,
          status: 'closed',
          exitDate: event.date,
          correct: null,
          autoClosed: true,
          autoClosedReason:
            getEventStockCodes(event).length > 0
              ? APP_LABELS.eventClosedWithoutPrediction
              : APP_LABELS.eventClosedWithoutStock,
          verificationStatus: 'not-applicable',
        }
      })

      const autoCloseCandidates = normalizedEvents.filter((event) => {
        if (event.status !== 'tracking') return false
        const trackingStart = parseStoredDateKey(event.trackingStart)
        if (!trackingStart) return false
        const trackingDays = calendarDaysBetween(trackingStart, todayKey)
        return trackingDays >= 90
      })

      const duePending = normalizedEvents.filter((event) => {
        if (event.status !== 'pending' || event.recordType === 'news' || autoNeutral(event))
          return false
        const scheduled = parseStoredDateKey(event.date)
        const elapsedDays = scheduled ? calendarDaysBetween(scheduled, todayKey) : null
        return elapsedDays != null && elapsedDays >= 0
      })

      const trackingEvents = normalizedEvents.filter(
        (event) =>
          event.status === 'tracking' &&
          event.recordType !== 'news' &&
          !autoNeutral(event) &&
          !autoCloseCandidates.some((item) => item.id === event.id)
      )

      const priceCodes = Array.from(
        new Set([
          ...autoCloseCandidates.flatMap(getEventStockCodes),
          ...duePending.flatMap(getEventStockCodes),
          ...trackingEvents.flatMap(getEventStockCodes),
        ])
      )

      if (priceCodes.length === 0) return normalizedEvents

      const priceMap = {}
      // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
      try {
        for (const event of [...duePending, ...trackingEvents, ...autoCloseCandidates]) {
          const key = scopeKey(event)
          if (!quoteScopes.has(key))
            quoteScopes.set(key, await fetchMarketPriceMap(getEventStockCodes(event)))
        }
      } catch (error) {
        captureClientDiagnostic(
          'event-lifecycle-quotes-failed',
          new Error('event-lifecycle-quotes-failed'),
          { errorName: error?.name ?? 'unknown' }
        )
        return normalizedEvents
      }

      const eventSourceDate = (event) => {
        const quoted = quoteScopes.get(scopeKey(event))?.asOf
        const date = quoted === undefined ? closeDateKey : quoted
        return date && date <= todayKey && isTradingDay(date) ? date : null
      }
      const eventBankDate = (event) => eventSourceDate(event)?.replace(/-/g, '/') || null

      // The starting price is the close of the event date (or the next trading day). The latest quote
      // is that close only when the page happens to be open on that day, so any other day has to come
      // from the banked history or the price history. No close for that day means no score.
      const baselineDateOf = (event) =>
        resolveEventBaselineDate(
          parseStoredDateKey(event.date) || parseStoredDateKey(event.trackingStart)
        )
      const hasBaseline = (event) =>
        Boolean(event.priceAtEventDate) &&
        event.priceAtEventDate === baselineDateOf(event) &&
        getEventStockCodes(event).every((code) => event.priceAtEvent?.[code] > 0)
      const hasStoredPrice = (event) => Object.keys(event.priceAtEvent || {}).length > 0
      // Without a prediction there is nothing to score, so a stored price is never replaced. An
      // empty one is filled only when tracking starts.
      const keepsEventPrice = (event) =>
        hasBaseline(event) || (!event.pred && (event.status !== 'pending' || hasStoredPrice(event)))
      const knownClose = (event, code, date) =>
        (Array.isArray(event.priceHistory) ? event.priceHistory : []).find(
          (entry) => normalizeTradingDayKey(entry?.date) === date
        )?.prices?.[code] ??
        (eventSourceDate(event) === date
          ? quoteScopes.get(scopeKey(event))?.prices?.[code]
          : undefined)
      const baselinePrices = new Map()
      await Promise.all(
        [...duePending, ...trackingEvents, ...autoCloseCandidates].map(async (event) => {
          const codes = getEventStockCodes(event)
          const date = baselineDateOf(event)
          if (!date || !buildEventPriceRecord(event, priceMap) || keepsEventPrice(event)) return
          const entries = await Promise.all(
            codes.map(async (code) => {
              const known = knownClose(event, code, date)
              // Only a prediction is ever scored, so only a prediction is worth a request.
              if (known > 0 || !event.pred || date >= todayKey) return [code, known]
              return [code, await closeReaderRef.current(code, date)]
            })
          )
          if (entries.every(([, price]) => typeof price === 'number' && price > 0))
            baselinePrices.set(event, Object.fromEntries(entries))
        })
      )
      const withBaseline = (event) => {
        const date = baselineDateOf(event)
        if (!date || getEventStockCodes(event).length === 0 || keepsEventPrice(event)) return event
        const next = { ...event }
        const prices = baselinePrices.get(event)
        if (prices) {
          delete next.unscoredReason
          // The first price ever stored stays in the record, so the replacement can be undone.
          if (hasStoredPrice(event) && !event.priceAtEventBefore)
            next.priceAtEventBefore = event.priceAtEvent
          return { ...next, priceAtEvent: prices, priceAtEventDate: date }
        }
        // No close to replace it with (often only an outage): leave the stored price alone.
        if (event.pred && date < todayKey)
          next.unscoredReason = APP_LABELS.eventUnscoredNoStartClose(formatAsOfMonthDay(date))
        else delete next.unscoredReason
        return next
      }

      // Auto-review: tracking events with valid priceAtEvent get automatic
      // correctness evaluation (pred vs actual price direction) AFTER a
      // minimum observation window. Stock market events need time to digest —
      // a 3-day observation period lets the market fully react before we
      // judge whether the prediction was correct.
      let result = normalizedEvents.map((storedEvent) => {
        if (storedEvent.status !== 'tracking') return storedEvent
        const latestPrices = buildEventPriceRecord(storedEvent, priceMap)
        if (!latestPrices) return storedEvent
        const event = withBaseline(storedEvent)
        const acceptedDate = eventSourceDate(event)
        const bankedCloseDate = eventBankDate(event)

        // Enforce the minimum BANKED-close window before auto-review. Use the cache's canonical
        // marketDate, not the server calendar day: before Wednesday's post-close sync, a Tuesday
        // cache must replace Tuesday's bank entry rather than fabricate a third Wednesday close.
        // Observed days are the closes after the starting close, never the starting close itself.
        const trackingStart =
          [parseStoredDateKey(event.trackingStart), event.priceAtEventDate]
            .filter(Boolean)
            .sort()
            .at(-1) || null
        const bankedPriceHistory = bankedCloseDate
          ? appendPriceHistory(event.priceHistory, bankedCloseDate, latestPrices)
          : event.priceHistory
        const lifecycle = selectEventLifecycleState(
          {
            ...event,
            trackingStart,
            priceHistory: bankedPriceHistory,
          },
          acceptedDate || todayKey
        )
        // A price that is not the event-date close may be shown, but it never decides a score.
        if (lifecycle.reviewReady && hasBaseline(event)) {
          const reviewed = autoReviewEvent(
            { ...event, priceHistory: bankedPriceHistory },
            latestPrices,
            { today }
          )
          if (reviewed) return reviewed
        }

        // Fallback: 90-day auto-close without correctness. A prediction that still lacks its
        // starting close stays open: closing it would end the lookup because of one bad load.
        if (
          autoCloseCandidates.some((item) => item.id === event.id) &&
          (!event.pred || hasBaseline(event))
        ) {
          return {
            ...event,
            priceHistory: bankedPriceHistory,
            status: 'closed',
            exitDate: today,
            priceAtExit: latestPrices,
            autoClosed: true,
            autoClosedReason: APP_LABELS.eventAutoClosedAfter90Days,
          }
        }

        return event
      })

      result = result.map((event) => {
        if (event.status === 'pending') {
          const bankedCloseDate = eventBankDate(event)
          const latestPrices = buildEventPriceRecord(event, priceMap)
          if (!duePending.includes(event) || !latestPrices) return event
          const baselineDate = baselineDateOf(event)
          // The close this event starts from does not exist yet.
          if (!baselineDate || (baselineDate >= todayKey && !baselinePrices.has(event)))
            return event
          return {
            ...withBaseline(event),
            status: 'tracking',
            eventDate: event.eventDate || event.date,
            trackingStart: baselineDate.replace(/-/g, '/'),
            priceHistory: bankedCloseDate
              ? appendPriceHistory(event.priceHistory, bankedCloseDate, latestPrices)
              : event.priceHistory,
          }
        }
        return event
      })

      result = result.map((event) => {
        if (event.status === 'tracking') {
          const bankedCloseDate = eventBankDate(event)
          const latestPrices = buildEventPriceRecord(event, priceMap)
          if (!latestPrices || !bankedCloseDate) return event
          return {
            ...event,
            priceHistory: appendPriceHistory(event.priceHistory, bankedCloseDate, latestPrices),
          }
        }
        return event
      })

      return result
    }

    ;(async () => {
      // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
      try {
        const nextEvents = await syncEventLifecycle(newsEvents)
        if (cancelled) return
        const currentJson = JSON.stringify(normalizeNewsEvents(newsEvents))
        const nextJson = JSON.stringify(nextEvents)
        if (currentJson !== nextJson) {
          setNewsEvents(nextEvents)
        }
      } catch {
        // Swallow — prevent unhandled promise rejection from crashing React
        // render cycle. Lifecycle sync is best-effort; a failure here should
        // not take down the entire events panel.
      }
    })()

    return () => {
      cancelled = true
    }
  }, [
    activePortfolioId,
    appendPriceHistory,
    getEventStockCodes,
    isHydrating,
    marketPriceDate,
    marketPriceVersion,
    eventVersion,
    normalizeNewsEvents,
    parseStoredEventDate,
    parseSlashDate,
    portfolioTransitionRef,
    ready,
    setNewsEvents,
    toSlashDate,
    viewMode,
  ])
}
