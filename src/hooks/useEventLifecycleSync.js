import { captureClientDiagnostic } from '../lib/runtimeLogger.js'
// @ts-check
import { useEffect, useRef } from 'react'
import { PORTFOLIO_VIEW_MODE } from '../constants.js'
import { APP_LABELS } from '../lib/appMessages.js'
import { calendarDaysBetween, normalizeTradingDayKey } from '../lib/datetime.js'
import { selectEventLifecycleState } from '../lib/eventCountdown.js'
import {
  autoReviewEvent,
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
}) {
  const quoteReaderRef = useRef(getMarketQuotesForCodes)
  quoteReaderRef.current = getMarketQuotesForCodes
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
      normalizedEvents = normalizedEvents.map((event) => {
        if (event.status !== 'pending' || event.recordType === 'news') return event
        if (getEventStockCodes(event).length > 0) return event
        const scheduled = parseStoredDateKey(event.date)
        if (!scheduled || scheduled >= todayKey) return event
        return {
          ...event,
          status: 'closed',
          exitDate: event.date,
          correct: null,
          autoClosed: true,
          autoClosedReason: APP_LABELS.eventClosedWithoutStock,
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
        if (event.status !== 'pending') return false
        const scheduled = parseStoredDateKey(event.date)
        const elapsedDays = scheduled ? calendarDaysBetween(scheduled, todayKey) : null
        return elapsedDays != null && elapsedDays >= 0
      })

      const trackingEvents = normalizedEvents.filter(
        (event) =>
          event.status === 'tracking' && !autoCloseCandidates.some((item) => item.id === event.id)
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

      // Auto-review: tracking events with valid priceAtEvent get automatic
      // correctness evaluation (pred vs actual price direction) AFTER a
      // minimum observation window. Stock market events need time to digest —
      // a 3-day observation period lets the market fully react before we
      // judge whether the prediction was correct.
      let result = normalizedEvents.map((event) => {
        if (event.status !== 'tracking') return event
        const acceptedDate = eventSourceDate(event)
        const bankedCloseDate = eventBankDate(event)
        const latestPrices = buildEventPriceRecord(event, priceMap)
        if (!latestPrices) return event

        // Enforce the minimum BANKED-close window before auto-review. Use the cache's canonical
        // marketDate, not the server calendar day: before Wednesday's post-close sync, a Tuesday
        // cache must replace Tuesday's bank entry rather than fabricate a third Wednesday close.
        const trackingStart = parseStoredDateKey(event.trackingStart)
        const bankedPriceHistory = bankedCloseDate
          ? appendPriceHistory(event.priceHistory, bankedCloseDate, latestPrices)
          : event.priceHistory
        const lifecycle = selectEventLifecycleState(
          {
            ...event,
            trackingStart: trackingStart || null,
            priceHistory: bankedPriceHistory,
          },
          acceptedDate || todayKey
        )
        if (lifecycle.reviewReady) {
          const reviewed = autoReviewEvent(
            { ...event, priceHistory: bankedPriceHistory },
            latestPrices,
            { today }
          )
          if (reviewed) return reviewed
        }

        // Fallback: 90-day auto-close without correctness (no pred or no priceAtEvent)
        if (autoCloseCandidates.some((item) => item.id === event.id)) {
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
          const scheduled = parseStoredDateKey(event.date)
          const elapsedDays = scheduled ? calendarDaysBetween(scheduled, todayKey) : null
          if (elapsedDays == null || elapsedDays < 0) return event
          const priceAtEvent = buildEventPriceRecord(event, priceMap)
          if (!priceAtEvent) return event
          return {
            ...event,
            status: 'tracking',
            eventDate: today,
            trackingStart: today,
            priceAtEvent,
            priceHistory: bankedCloseDate
              ? appendPriceHistory(event.priceHistory, bankedCloseDate, priceAtEvent)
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
