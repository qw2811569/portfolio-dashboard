import { captureClientDiagnostic } from '../lib/runtimeLogger.js'
import { useCallback, useMemo, useRef, useState } from 'react'
import {
  MARKET_PRICE_CACHE_KEY,
  MARKET_PRICE_SYNC_KEY,
  PORTFOLIO_ALIAS_TO_SUFFIX,
  PORTFOLIO_VIEW_MODE,
  POST_CLOSE_SYNC_MINUTES,
  STATUS_MESSAGE_TIMEOUT_MS,
} from '../constants.js'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { APP_DIALOG_MESSAGES, APP_TOAST_MESSAGES } from '../lib/appMessages.js'
import {
  getTaipeiClock,
  isMarketDateForClock,
  normalizeTradingDayKey,
  parseStoredDate,
  todayStorageDate,
  priceEvidenceRetryDecision,
} from '../lib/datetime.js'
import { toNullableNumber } from '../lib/numericUtils.js'
import { getEventStockCodes } from '../lib/eventUtils.js'
import { applyMarketQuotesToHoldings, resolveHoldingPrice } from '../lib/holdings.js'
import {
  buildOfficialCloseQuotes,
  buildOfficialPriceRows,
  fetchOfficialClosePrices,
} from '../lib/officialCloseOverlay.js'
import {
  buildPostCloseSyncMeta,
  canRunPostClosePriceSync,
  createEmptyMarketPriceCache,
  extractBestPrice,
  extractYesterday,
  getCachedQuotesForCodes,
  normalizeMarketPriceCache,
  normalizeMarketPriceSync,
  isTradingDay,
  resolveLastTradingDayKey,
} from '../lib/market.js'
import {
  hydrateLegacyPriceCache,
  isCashHolding,
  isQuoteProvenClose,
  stampQuoteDays,
  tagDayQuotes,
} from '../lib/dayValuation.js'
import { mergeEventQuoteHistory, selectEventQuotePacket } from '../lib/eventQuoteHistory.js'
import {
  marketSyncBudgetDecision,
  readMarketSyncBudget,
  reserveMarketSyncAttempt,
} from '../lib/marketSyncBudget.js'
import {
  buildTwseBatchQueries,
  collectTrackedCodes as collectTrackedCodesFromPortfolios,
  collectWarrantCodes as collectWarrantCodesFromPortfolios,
} from '../lib/marketSyncRuntime.js'
import {
  fetchMarketQuotesWithDegradedFallback,
  fetchPreviousSessionCloseForUncovered,
} from '../lib/marketQuoteFallback.js'
import { pfKey, readStorageValue, save } from '../lib/portfolioUtils.js'
import { formatAsOfMonthDay } from '../lib/asOfPresentation.js'
import {
  headlineTargetSession,
  resolveHeadlinePriceAsOf,
} from '../lib/portfolioHeadlineEnvelope.js'
import {
  buildPriceSyncPresentation,
  buildPriceSyncResultToast,
  selectPriceSyncOutcome,
  priceSyncAttemptMessage,
  priceSyncGateMessage,
} from '../lib/priceSyncPresentation.js'
import { C } from '../theme.js'
import {
  createPriceAttempt,
  createPriceRequestIdentity,
  priceCoverage,
  reconcilePriceEnvelope,
  selectCompletePrices,
} from '../lib/priceEnvelope.js'
import { readPriceEnvelope, writePriceEnvelope } from '../lib/priceEnvelopeStorage.js'

const DEFAULT_PRICE_RETRY_POLICY = Object.freeze({ enabled: false })

function eventQuoteHorizon(clock = getTaipeiClock(new Date())) {
  let key = clock.marketDate
  if (isTradingDay(key) && clock.minutes < POST_CLOSE_SYNC_MINUTES) {
    const previous = new Date(`${key}T00:00:00Z`)
    previous.setUTCDate(previous.getUTCDate() - 1)
    key = previous.toISOString().slice(0, 10)
  }
  return resolveLastTradingDayKey(key)
}

function selectLifecyclePrices(evidence, history, codes) {
  const horizon = eventQuoteHorizon()
  const certified = selectCompletePrices(evidence, codes)
  const eligible =
    certified && certified.asOf <= horizon && isTradingDay(certified.asOf) ? certified : null
  const observed = selectEventQuotePacket(history, codes, horizon, isTradingDay)
  return observed && (!eligible || observed.asOf > eligible.asOf) ? observed : eligible
}

// A non-failed attempt that asked upstream for a code and got no usable row has
// answered it for that price session; retrying the same session cannot price
// it. A later session, or a code the attempt never asked about, is no longer
// excused here; a cache without eventQuotes still takes the legacy date check
// in hasSuccessfulCurrentPrices, so a kept old price can pass as complete.
function unquotedForSession(sync, clock) {
  const attemptedAt = Date.parse(sync?.syncedAt)
  if (!sync?.unquotedCodes || !Number.isFinite(attemptedAt)) return new Set()
  return eventQuoteHorizon(getTaipeiClock(new Date(attemptedAt))) === eventQuoteHorizon(clock)
    ? new Set(sync.unquotedCodes)
    : new Set()
}

function findColdStartMissingCodes(cache, sync, codes, clock) {
  const unquoted = unquotedForSession(sync, clock)
  return codes.filter((code) => {
    const price = toNullableNumber(cache?.prices?.[code]?.price)
    return !(price != null && price > 0) && !unquoted.has(code)
  })
}

function hasColdStartGap(cache, sync, codes, clock) {
  return findColdStartMissingCodes(cache, sync, codes, clock).length > 0
}

function findUncoveredCloseCodes(cache, sync, codes, targetSession) {
  const targetDay = normalizeTradingDayKey(targetSession)
  if (!targetDay || !Array.isArray(codes) || codes.length === 0) return []
  const tagged = tagDayQuotes(
    codes.map((code) => ({ code, qty: 1 })),
    cache,
    sync
  )
  return tagged
    .filter((row) => {
      const code = String(row?.code || '').trim()
      const quote = cache?.prices?.[code]
      const dq = row?.dayQuote
      return !(
        dq?.current &&
        !dq.intraday &&
        dq.day === targetDay &&
        isQuoteProvenClose(quote, targetDay, cache)
      )
    })
    .map((row) => String(row.code || '').trim())
    .filter(Boolean)
}

function readHydratedCache(sync, fallbackCache = null) {
  const rawCache =
    normalizeMarketPriceCache(readStorageValue(MARKET_PRICE_CACHE_KEY)) || fallbackCache
  return hydrateLegacyPriceCache(rawCache, sync)
}

function hasProvenCloseForDay(cache, codes, day) {
  const targetDay = normalizeTradingDayKey(day)
  if (!targetDay || !cache?.prices || typeof cache.prices !== 'object') return false
  const packageIsDated = Object.values(cache.prices).some((quote) =>
    normalizeTradingDayKey(quote?.asOf)
  )
  return codes.some((code) => {
    const quote = cache.prices[code]
    if (!quote || quote.unconfirmed === true) return false
    const price = toNullableNumber(quote.price)
    if (!(price != null && price > 0)) return false
    const ownDay = normalizeTradingDayKey(quote.asOf)
    const quoteDay = ownDay || (!packageIsDated ? normalizeTradingDayKey(cache.marketDate) : null)
    return quoteDay === targetDay && isQuoteProvenClose(quote, targetDay, cache)
  })
}

function stampQuoteProvenance(quotes, resolveSource, fetchedAt) {
  return Object.fromEntries(
    Object.entries(quotes || {}).map(([code, quote]) => [
      code,
      {
        ...quote,
        fetchedAt,
        source: resolveSource(code, quote),
      },
    ])
  )
}

function needsStaleSessionCatchup(
  cache,
  sync,
  codes,
  clock,
  { isTrading = isTradingDay(clock.marketDate), missingCodesCount = null } = {}
) {
  if (!Array.isArray(codes) || codes.length === 0) return false
  const hasExistingPrices = Object.values(cache?.prices || {}).some((quote) => {
    const price = toNullableNumber(quote?.price)
    return price != null && price > 0
  })
  if (!hasExistingPrices) return false
  const cachedMarketDate =
    normalizeTradingDayKey(cache?.marketDate) || normalizeTradingDayKey(sync?.marketDate)
  const provenCachedMarketDate = hasProvenCloseForDay(cache, codes, cachedMarketDate)
    ? cachedMarketDate
    : null
  const isIntradayOnlyCache = Boolean(cachedMarketDate && !provenCachedMarketDate)
  const lastCompleteSession = eventQuoteHorizon(clock)
  const isBeforeCloseTrading = isTrading && clock.minutes < POST_CLOSE_SYNC_MINUTES
  const isTodayLiveIntradayCache =
    isBeforeCloseTrading && isIntradayOnlyCache && cachedMarketDate === clock.marketDate
  return (
    !isTodayLiveIntradayCache &&
    Boolean(
      lastCompleteSession &&
      (!provenCachedMarketDate || provenCachedMarketDate < lastCompleteSession)
    ) &&
    (isBeforeCloseTrading || (!isTrading && (missingCodesCount == null || missingCodesCount === 0)))
  )
}

function hasSuccessfulCurrentPrices(cache, sync, codes, clock) {
  if (
    sync?.status !== 'success' ||
    !isMarketDateForClock(sync.marketDate, clock) ||
    !isMarketDateForClock(cache?.marketDate, clock) ||
    !codes.length
  )
    return false
  const unquoted = unquotedForSession(sync, clock)
  const quotable = codes.filter((code) => !unquoted.has(code))
  if (
    !quotable.every(
      (code) =>
        cache?.prices?.[code]?.price > 0 &&
        isQuoteProvenClose(cache.prices[code], clock.marketDate, cache)
    )
  )
    return false
  // Legacy caches predate per-code history. Once observations exist, a global
  // date must not mark a mixed-date package complete for today's tracked set.
  return (
    !quotable.length ||
    !cache.eventQuotes ||
    selectEventQuotePacket(cache.eventQuotes, quotable, clock.marketDate, isTradingDay)?.asOf ===
      clock.marketDate
  )
}

/** @param {Record<string, any>} options */
export function useMarketData({
  holdings = [],
  watchlist = [],
  newsEvents = [],
  portfoliosRef = { current: [] },
  activePortfolioIdRef = { current: '' },
  viewModeRef = { current: PORTFOLIO_VIEW_MODE },
  setHoldings = () => {},
  notifySaved = () => {},
  requestConfirmation = async () => true,
  priceRetryPolicy = DEFAULT_PRICE_RETRY_POLICY,
} = {}) {
  const [marketPriceCache, setMarketPriceCache] = useState(() => {
    const initialSync = normalizeMarketPriceSync(readStorageValue(MARKET_PRICE_SYNC_KEY))
    return readHydratedCache(initialSync)
  })
  const [marketPriceSync, setMarketPriceSync] = useState(() =>
    normalizeMarketPriceSync(readStorageValue(MARKET_PRICE_SYNC_KEY))
  )
  const [lastUpdate, setLastUpdate] = useState(() => {
    const cachedSync = normalizeMarketPriceSync(readStorageValue(MARKET_PRICE_SYNC_KEY))
    const cachedPrice = normalizeMarketPriceCache(readStorageValue(MARKET_PRICE_CACHE_KEY))
    return parseStoredDate(cachedSync?.syncedAt || cachedPrice?.syncedAt)
  })
  const [refreshing, setRefreshing] = useState(false)

  const [priceEvidence, setPriceEvidence] = useState(() => readPriceEnvelope())
  const [priceRead, setPriceRead] = useState({
    status: 'idle',
    requestId: null,
    generation: null,
    requestedCodes: [],
  })
  const priceEvidenceRef = useRef(priceEvidence)
  const priceReadIdentityRef = useRef(null)
  const settledPriceReadRef = useRef(null)
  const priceRetryBlockedRef = useRef(false)
  const priceTaskRejectedRef = useRef(false)

  const priceSyncInFlightRef = useRef(null)
  const priceSelfHealRef = useRef({})

  const persistMarketPriceState = useCallback(async (cache, syncMeta) => {
    const normalizedCache = normalizeMarketPriceCache(cache)
    const normalizedSync = normalizeMarketPriceSync(syncMeta)
    // Two localStorage keys cannot commit atomically. Cache-first is deliberate:
    // the quote/date LKG lands before sync becomes the commit record. Readers
    // prefer cache.marketDate and treat a newer cache + older official envelope
    // as soft-unavailable instead of trusting a torn attempt.
    await save(MARKET_PRICE_CACHE_KEY, normalizedCache)
    await save(MARKET_PRICE_SYNC_KEY, normalizedSync)
    setMarketPriceCache(normalizedCache)
    setMarketPriceSync(normalizedSync)
    const syncedAt = parseStoredDate(normalizedSync?.syncedAt || normalizedCache?.syncedAt)
    if (syncedAt) setLastUpdate(syncedAt)
  }, [])

  const collectTrackedCodes = useCallback(
    () =>
      collectTrackedCodesFromPortfolios({
        portfolios: portfoliosRef.current,
        currentActivePortfolioId: activePortfolioIdRef.current,
        currentViewMode: viewModeRef.current,
        liveState: {
          holdings,
          watchlist,
          newsEvents,
        },
        readStorageValue,
        pfKey,
        portfolioAliasToSuffix: PORTFOLIO_ALIAS_TO_SUFFIX,
        getEventStockCodes,
        portfolioViewMode: PORTFOLIO_VIEW_MODE,
      }),
    [holdings, newsEvents, watchlist, portfoliosRef, activePortfolioIdRef, viewModeRef]
  )

  const collectWarrantCodes = useCallback(
    () =>
      collectWarrantCodesFromPortfolios({
        portfolios: portfoliosRef.current,
        currentActivePortfolioId: activePortfolioIdRef.current,
        currentViewMode: viewModeRef.current,
        liveState: {
          holdings,
          watchlist,
        },
        readStorageValue,
        pfKey,
        portfolioAliasToSuffix: PORTFOLIO_ALIAS_TO_SUFFIX,
        portfolioViewMode: PORTFOLIO_VIEW_MODE,
      }),
    [holdings, watchlist, portfoliosRef, activePortfolioIdRef, viewModeRef]
  )

  // Bounds the serverToday-only ping to once per Taipei day + blocks concurrent pings
  // (see refreshCachedServerTodaySignal). { day: <YYYY-MM-DD>, inFlight: boolean }.
  const serverTodayPingRef = useRef({ day: null, inFlight: false })

  const fetchServerTodaySignal = useCallback(async (codes, timeoutMs = 5000) => {
    const [code] = buildTwseBatchQueries(codes).flat()
    if (!code) return null
    const exCh = [`tse_${code}.tw`, `otc_${code}.tw`].join('|')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    // eslint-disable-next-line codebase-rules/no-component-trycatch -- server-today ping must degrade silently and keep cached prices
    try {
      const response = await fetch(`${API_ENDPOINTS.TWSE}?ex_ch=${encodeURIComponent(exCh)}`, {
        signal: controller.signal,
      })
      const data = await response.json()
      if (!response.ok) return null
      const serverToday = String(data?.serverToday || '').trim()
      return serverToday || null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }, [])

  const refreshCachedServerTodaySignal = useCallback(
    async ({ trackedCodes = [], cachedPrice = null, cachedSync = null, timeoutMs = 5000 } = {}) => {
      if (!Array.isArray(trackedCodes) || trackedCodes.length === 0) return cachedPrice
      // Self-bound the serverToday-only ping to at most ONCE per Taipei calendar day across
      // ALL callers + block concurrent pings. usePostCloseSilentSync is guarded, but the gated
      // ping is also reachable unguarded via getMarketQuotesForCodes (useEventLifecycleSync /
      // useStressTestWorkflow), so the guard must live here, not at the caller (Qwen/audit
      // PR #487 B1/F3). serverToday changes once per calendar day, so day-granularity is enough.
      const dedupDay = todayStorageDate()
      if (serverTodayPingRef.current.inFlight) return cachedPrice
      if (serverTodayPingRef.current.day === dedupDay) return cachedPrice
      serverTodayPingRef.current = { day: dedupDay, inFlight: true }
      try {
        const serverToday = await fetchServerTodaySignal(trackedCodes, timeoutMs)
        if (!serverToday) return cachedPrice

        const nextSync = {
          ...(cachedSync || {}),
          serverToday,
        }
        const nextCache = cachedPrice || createEmptyMarketPriceCache()
        await persistMarketPriceState(nextCache, nextSync)
        // Return the ORIGINAL cache (possibly null), never the empty placeholder: the caller
        // feeds this into applyMarketQuotesToHoldings, and an empty {prices:{}} would zero every
        // holding's price. The empty cache is only persisted to carry serverToday forward; the
        // cold-start fetch path is what actually seeds prices when the cache is empty (PR #487).
        return cachedPrice
      } finally {
        serverTodayPingRef.current.inFlight = false
      }
    },
    [fetchServerTodaySignal, persistMarketPriceState]
  )

  const fetchPostCloseQuotes = useCallback(async (codes, timeoutMs = 8000, options = {}) => {
    const normalizedCodes = buildTwseBatchQueries(codes).flat()
    if (normalizedCodes.length === 0) return { quotes: {}, failedCodes: [], marketDate: null }
    const recordEvidence = options?.recordEvidence !== false
    const attemptClock = getTaipeiClock(new Date())
    const identity = recordEvidence ? createPriceRequestIdentity() : null
    if (recordEvidence) {
      priceTaskRejectedRef.current = false
      priceReadIdentityRef.current = identity
      setPriceRead({ ...identity, status: 'loading', requestedCodes: normalizedCodes })
    }
    const settle = (rows, errorCode = null) => {
      if (!recordEvidence || !identity) return null
      const attempt = createPriceAttempt({
        ...identity,
        requestedCodes: normalizedCodes,
        rows,
        settledAt: new Date().toISOString(),
        errorCode,
      })
      // Another tab may have committed while this fetch was in flight. Rebase
      // whole packages on that validated record; never join rows/generations.
      const previous = readPriceEnvelope() || priceEvidenceRef.current
      const record = reconcilePriceEnvelope(previous, attempt, priceReadIdentityRef.current)
      if (record === previous) return
      const previousRetry = previous?.retry
      // Premarket/weekend legacy reads must not spend the post-close budget.
      // Bind the eligible attempt to its start session, even across midnight.
      if (
        isTradingDay(attemptClock.marketDate) &&
        attemptClock.minutes >= POST_CLOSE_SYNC_MINUTES
      ) {
        const day = attemptClock.marketDate
        record.retry = {
          day,
          attempts: (previousRetry?.day === day ? previousRetry.attempts : 0) + 1,
          lastAttemptAt: attempt.settledAt,
        }
      } else if (previousRetry) {
        record.retry = previousRetry
      }
      const stored = writePriceEnvelope(record)
      priceRetryBlockedRef.current = !stored.ok
      if (stored.ok) {
        priceEvidenceRef.current = stored.record
        setPriceEvidence(stored.record)
      }
      const outcome = {
        ...attempt,
        status: stored.ok ? attempt.status : 'failed',
        errorCode: stored.errorCode || errorCode,
      }
      settledPriceReadRef.current = outcome
      setPriceRead(outcome)
      return outcome
    }
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=QP reason=actual-price-read-must-settle-reject-and-abort
    try {
      const logFailures = options?.logFailures !== false
      const {
        quotes,
        failedCodes,
        marketDate: observedMarketDate,
        serverToday: observedServerToday,
        priceRows = {},
      } = await fetchMarketQuotesWithDegradedFallback(normalizedCodes, {
        timeoutMs,
        logFailures,
        includeEvidence: true,
        signal: options.signal,
        fetchImpl: fetch,
        now: () => new Date(),
        extractBestPrice,
        extractYesterday,
        onBatchError: ({ error, batchIndex }) => {
          console.warn(`收盤價同步批次 ${batchIndex + 1} 失敗:`, error)
        },
        onFinMindFallbackError: ({ error, code }) => {
          console.warn(`FinMind 降級價格 fallback (${code}) 失敗:`, error)
        },
      })

      // 永豐 official close is the authoritative settlement price for the SAME trading
      // day TWSE reported (same-day guard inside buildOfficialCloseQuotes). Tier 1
      // overlays codes TWSE quoted (price level only, yesterday/change preserved);
      // Tier 2 RESCUES codes TWSE missed (mis degraded/dropped) when Shioaji has
      // close + previousClose, so a flaky TWSE response no longer leaves a held code
      // with no quote. Non-throwing: endpoint down → quotes stand.
      const official = await fetchOfficialClosePrices(timeoutMs, { signal: options.signal })
      if (options.signal?.aborted) throw new DOMException('Price read aborted', 'AbortError')
      const {
        officialAsOf,
        overrides: officialOverrides,
        rescued: officialRescued,
        failedCodes: reconciledFailedCodes,
      } = buildOfficialCloseQuotes({
        quotes,
        official,
        requestedCodes: new Set(normalizedCodes),
        observedMarketDate,
        failedCodes,
      })

      const officialRows = buildOfficialPriceRows(official, normalizedCodes)
      // A full older official package is selectable without the MIS global date.
      // Neither branch reuses rows from earlier attempts/generations.
      const candidateRows = priceCoverage(officialRows, normalizedCodes).valuationComplete
        ? officialRows
        : { ...priceRows, ...officialRows }
      const attempt = settle(candidateRows)
      const eventRows = Object.fromEntries(
        Object.entries(quotes).flatMap(([code, quote]) => {
          const row =
            priceRows[code]?.price === quote.price
              ? priceRows[code]
              : officialRows[code]?.price === quote.price
                ? officialRows[code]
                : null
          return row && row.asOf <= eventQuoteHorizon(attemptClock) && isTradingDay(row.asOf)
            ? [[code, row]]
            : []
        })
      )
      const readAt = new Date().toISOString()
      const normalizedObservedDay = normalizeTradingDayKey(observedMarketDate)
      const matchedOfficialDay =
        normalizeTradingDayKey(official?.asOf) &&
        normalizeTradingDayKey(official?.asOf) === normalizedObservedDay
      const stampedQuotes = stampQuoteProvenance(
        stampQuoteDays(quotes, [priceRows, officialRows], observedMarketDate),
        (code, quote) =>
          matchedOfficialDay && officialRows[code]?.price === quote.price ? 'official' : 'twse',
        readAt
      )
      return {
        quotes: stampedQuotes,
        attempt,
        eventRows,
        // ROOT-B: the overlay reconciles failedCodes (rescued codes drop out), so a
        // Tier-2 rescue no longer leaves a false "部分失敗" status.
        failedCodes: reconciledFailedCodes,
        marketDate: observedMarketDate,
        serverToday: observedServerToday,
        officialCloseAsOf: officialAsOf,
        officialCloseOverrides: officialOverrides,
        officialCloseRescued: officialRescued,
        officialCloseResult: official,
      }
    } catch (error) {
      settle({}, error?.name === 'AbortError' ? 'PRICE_READ_ABORTED' : 'PRICE_READ_REJECTED')
      throw error
    }
  }, [])

  const fetchOfficialCloseCatchup = useCallback(
    async (codes, targetSession, timeoutMs = 8000, options = {}) => {
      const normalizedCodes = buildTwseBatchQueries(codes).flat()
      if (normalizedCodes.length === 0)
        return { quotes: {}, failedCodes: [], marketDate: null, eventRows: {} }
      const identity = createPriceRequestIdentity()
      priceTaskRejectedRef.current = false
      priceReadIdentityRef.current = identity
      setPriceRead({ ...identity, status: 'loading', requestedCodes: normalizedCodes })
      const settle = (rows, errorCode = null) => {
        const attempt = createPriceAttempt({
          ...identity,
          requestedCodes: normalizedCodes,
          rows,
          settledAt: new Date().toISOString(),
          errorCode,
        })
        const previous = readPriceEnvelope() || priceEvidenceRef.current
        const record = reconcilePriceEnvelope(previous, attempt, priceReadIdentityRef.current)
        if (record === previous) return
        if (previous?.retry) {
          record.retry = previous.retry
        }
        const stored = writePriceEnvelope(record)
        priceRetryBlockedRef.current = !stored.ok
        if (stored.ok) {
          priceEvidenceRef.current = stored.record
          setPriceEvidence(stored.record)
        }
        const outcome = {
          ...attempt,
          status: stored.ok ? attempt.status : 'failed',
          errorCode: stored.errorCode || errorCode,
        }
        settledPriceReadRef.current = outcome
        setPriceRead(outcome)
        return outcome
      }
      // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=PD-62 reason=official-close-catchup-must-settle-reject-and-abort
      try {
        const official = await fetchOfficialClosePrices(timeoutMs, { signal: options.signal })
        if (options.signal?.aborted) throw new DOMException('Price read aborted', 'AbortError')
        const quotes = {}
        const { failedCodes: reconciledFailedCodes } = buildOfficialCloseQuotes({
          quotes,
          official,
          requestedCodes: new Set(normalizedCodes),
          observedMarketDate: targetSession,
          failedCodes: normalizedCodes,
        })
        const matchedOfficial = normalizeTradingDayKey(official?.asOf) === targetSession
        const officialRows = matchedOfficial
          ? buildOfficialPriceRows(official, normalizedCodes)
          : {}
        // Official close snapshots omit warrants; ask TWSE strictly for uncovered codes
        // using the 3-case trading-day calendar rule (never intraday prices; deltas null).
        // When official close is unavailable/mismatched and `warrantFallbackCodes` is
        // supplied (same-session gap-fill only), fall back to TWSE strictly for warrants.
        const uncovered = normalizedCodes.filter((code) => !quotes[code])
        const warrantFallbackSet =
          options.warrantFallbackCodes != null
            ? new Set(
                Array.from(options.warrantFallbackCodes, (code) =>
                  String(code || '').trim()
                ).filter(Boolean)
              )
            : null
        const twseFallbackCodes = matchedOfficial
          ? uncovered
          : warrantFallbackSet
            ? uncovered.filter((code) => warrantFallbackSet.has(code))
            : []
        const uncoveredCloses =
          twseFallbackCodes.length > 0
            ? await fetchPreviousSessionCloseForUncovered(twseFallbackCodes, targetSession, {
                timeoutMs,
                signal: options.signal,
                fetchImpl: fetch,
              })
            : {}
        const uncoveredRows = Object.fromEntries(
          Object.entries(uncoveredCloses).map(([code, quote]) => [
            code,
            {
              code,
              price: quote.price,
              asOf: targetSession,
              source: 'twse-mis',
              priceKind: 'unverified',
            },
          ])
        )
        const combinedRows = { ...officialRows, ...uncoveredRows }
        const readAt = new Date().toISOString()
        const stampedOfficialQuotes = stampQuoteProvenance(
          stampQuoteDays(quotes, [officialRows], targetSession),
          () => 'official',
          readAt
        )
        const stampedUncoveredCloses = stampQuoteProvenance(
          uncoveredCloses,
          () => 'twse-close',
          readAt
        )
        const mergedQuotes = {
          ...stampedOfficialQuotes,
          ...stampedUncoveredCloses,
        }
        const hasAnyQuotes = Object.keys(mergedQuotes).length > 0
        const attempt = settle(
          hasAnyQuotes ? combinedRows : {},
          hasAnyQuotes ? null : 'PREVIOUS_CLOSE_UNAVAILABLE'
        )
        const eventRows = Object.fromEntries(
          Object.entries(quotes).flatMap(([code]) => {
            const row = officialRows[code]
            return row && row.asOf === targetSession && isTradingDay(targetSession)
              ? [[code, row]]
              : []
          })
        )
        return {
          quotes: mergedQuotes,
          attempt,
          failedCodes: reconciledFailedCodes.filter((code) => !uncoveredCloses[code]),
          marketDate: hasAnyQuotes ? targetSession : null,
          officialCloseResult: official,
          eventRows,
        }
      } catch (error) {
        settle({}, error?.name === 'AbortError' ? 'PRICE_READ_ABORTED' : 'PRICE_READ_REJECTED')
        throw error
      }
    },
    []
  )

  const syncPostClosePrices = useCallback(
    async ({ silent = false, force = false, evidenceRetry = false, signal } = {}) => {
      // The shared task produces a result; each manual subscriber owns its
      // notification even when it joins a silent task already in flight.
      const deliver = async (task, joined = false) => {
        // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=1414 reason=manual-subscriber-owns-rejection-feedback
        try {
          const result = await task
          // A serverToday ping or gated silent no-op is not a price attempt.
          // A joining manual repair must run its own intent after that task.
          if (!silent && joined && force && !result.attempted)
            return syncPostClosePrices({ silent: false, force: true, signal })
          if (!silent) notifySaved(result.message, result.duration)
          return result.cache
        } catch (error) {
          if (!silent) notifySaved(APP_TOAST_MESSAGES.priceSyncFailedRetry)
          throw error
        }
      }
      if (priceSyncInFlightRef.current) return deliver(priceSyncInFlightRef.current, true)
      let attemptedPriceRead = false
      const task = (async () => {
        const currentViewMode = viewModeRef.current
        const cachedSync =
          normalizeMarketPriceSync(readStorageValue(MARKET_PRICE_SYNC_KEY)) || marketPriceSync
        const cachedPrice = readHydratedCache(cachedSync, marketPriceCache)
        const trackedCodes = collectTrackedCodes()
        const durable = readPriceEnvelope() || priceEvidenceRef.current
        const priorOutcome = selectPriceSyncOutcome(settledPriceReadRef.current, durable)
        const retryState = durable?.retry
        const retry =
          evidenceRetry || priceRetryPolicy.enabled
            ? {
                ...priceRetryPolicy,
                completeAsOf: selectCompletePrices(durable, trackedCodes)?.asOf,
                attempts: retryState?.day === todayStorageDate() ? retryState.attempts : 0,
                lastAttemptAt:
                  retryState?.day === todayStorageDate() ? retryState.lastAttemptAt : null,
              }
            : {}
        const gate = canRunPostClosePriceSync(new Date(), cachedSync, retry)
        const hasCurrentPrices = hasSuccessfulCurrentPrices(
          cachedPrice,
          cachedSync,
          trackedCodes,
          getTaipeiClock()
        )
        const isSessionGateBlocked =
          gate.reason === 'before-close' || gate.reason === 'market-closed'
        const allowForcedRetry =
          (force ||
            (!isSessionGateBlocked &&
              evidenceRetry &&
              (priceRetryPolicy.enabled || !hasCurrentPrices))) &&
          trackedCodes.length > 0
        const cachedMarketDate =
          normalizeTradingDayKey(cachedPrice?.marketDate) ||
          normalizeTradingDayKey(cachedSync?.marketDate)
        const provenCachedMarketDate = hasProvenCloseForDay(
          cachedPrice,
          trackedCodes,
          cachedMarketDate
        )
          ? cachedMarketDate
          : null
        const isIntradayOnlyCache = Boolean(cachedMarketDate && !provenCachedMarketDate)
        const gateMessage = (reason, outcome = priorOutcome) =>
          priceSyncGateMessage(
            reason,
            outcome,
            isIntradayOnlyCache ? cachedMarketDate : provenCachedMarketDate,
            { intraday: isIntradayOnlyCache }
          )
        const hasExistingPrices = Object.values(cachedPrice?.prices || {}).some((quote) => {
          const price = toNullableNumber(quote?.price)
          return price != null && price > 0
        })
        let attemptedColdStart = false
        let isBackfillOnly = false
        let codesToFetch = trackedCodes

        if (
          silent &&
          priceRetryPolicy.enabled &&
          !gate.allowed &&
          gate.reason.startsWith('evidence-')
        )
          return {
            cache: cachedPrice,
            reason: gate.reason,
            message: priceSyncGateMessage(gate.reason, priorOutcome, cachedMarketDate),
          }

        if (!gate.allowed && !allowForcedRetry) {
          const lastCompleteSession = eventQuoteHorizon(gate.clock)
          const missingCodes =
            trackedCodes.length > 0 &&
            (gate.reason === 'market-closed' || gate.reason === 'before-close')
              ? findColdStartMissingCodes(cachedPrice, cachedSync, trackedCodes, gate.clock)
              : []
          const isStaleSessionCatchup =
            (gate.reason === 'before-close' || gate.reason === 'market-closed') &&
            needsStaleSessionCatchup(cachedPrice, cachedSync, trackedCodes, gate.clock, {
              isTrading: gate.reason === 'before-close',
              missingCodesCount: missingCodes.length,
            })

          if (isStaleSessionCatchup) {
            const budgetOptions = { session: lastCompleteSession }
            const decision = marketSyncBudgetDecision(
              readMarketSyncBudget(),
              new Date(),
              budgetOptions
            )
            if (silent && (!decision.allowed || priceRetryBlockedRef.current))
              return {
                cache: cachedPrice,
                reason: decision.reason,
                message: gateMessage(decision.reason),
              }
            const reservation = reserveMarketSyncAttempt(
              new Date(),
              globalThis.localStorage,
              budgetOptions
            )
            if (!reservation.ok) {
              priceRetryBlockedRef.current = true
              if (silent)
                return {
                  cache: cachedPrice,
                  reason: 'storage-failed',
                  message: gateMessage('storage-failed'),
                }
            } else {
              priceRetryBlockedRef.current = false
            }
            const syncedAt = new Date().toISOString()
            attemptedPriceRead = true
            const { quotes, attempt, failedCodes, officialCloseResult, eventRows } =
              await fetchOfficialCloseCatchup(
                trackedCodes,
                lastCompleteSession,
                silent ? 15000 : 8000,
                { signal }
              )
            if (Object.keys(quotes).length === 0) {
              return {
                cache: cachedPrice,
                reason: 'previous-close-unavailable',
                message: APP_TOAST_MESSAGES.priceSyncPreviousCloseUnavailable(
                  formatAsOfMonthDay(lastCompleteSession),
                  formatAsOfMonthDay(provenCachedMarketDate)
                ),
                outcome: attempt,
                duration: STATUS_MESSAGE_TIMEOUT_MS.LONG,
                attempted: true,
              }
            }
            const { cache: nextCache, sync: nextSync } = buildPostCloseSyncMeta({
              quotes,
              failedCodes,
              observedMarketDate: lastCompleteSession,
              observedServerToday: gate.clock.marketDate,
              cachedPrice,
              cachedSync,
              syncedAt,
              trackedCodes,
              coldStartDay: todayStorageDate(),
              officialCloseResult,
            })
            const history = mergeEventQuoteHistory(cachedPrice?.eventQuotes, eventRows)
            const eventCache = {
              ...nextCache,
              ...(Object.keys(history).length ? { eventQuotes: history } : {}),
            }
            await persistMarketPriceState(eventCache, nextSync)
            if (currentViewMode === PORTFOLIO_VIEW_MODE) {
              setHoldings((prev) => applyMarketQuotesToHoldings(prev, nextCache.prices))
            }
            const message = buildPriceSyncResultToast({
              holdings,
              watchlist,
              cache: eventCache,
              sync: nextSync,
              clock: gate.clock,
              targetSession: lastCompleteSession,
              didFetch: true,
              gateReason: gate.reason,
            })
            return {
              cache: nextCache,
              message,
              outcome: attempt,
              duration: STATUS_MESSAGE_TIMEOUT_MS.LONG,
              attempted: true,
            }
          }

          const shouldCheckMissingCloseRetry =
            provenCachedMarketDate === lastCompleteSession &&
            (gate.reason === 'before-close' || gate.reason === 'market-closed') &&
            (!silent || missingCodes.length === 0)
          if (shouldCheckMissingCloseRetry) {
            const unquoted = unquotedForSession(cachedSync, gate.clock)
            const rawUncovered = findUncoveredCloseCodes(
              cachedPrice,
              cachedSync,
              trackedCodes,
              lastCompleteSession
            )
            const codesToRetry = silent
              ? rawUncovered.filter((code) => !unquoted.has(code))
              : rawUncovered
            if (codesToRetry.length > 0) {
              const budgetOptions = { session: lastCompleteSession }
              const decision = marketSyncBudgetDecision(
                readMarketSyncBudget(),
                new Date(),
                budgetOptions
              )
              if (silent && (!decision.allowed || priceRetryBlockedRef.current))
                return {
                  cache: cachedPrice,
                  reason: decision.reason,
                  message: gateMessage(decision.reason),
                }
              const reservation = reserveMarketSyncAttempt(
                new Date(),
                globalThis.localStorage,
                budgetOptions
              )
              if (!reservation.ok) {
                priceRetryBlockedRef.current = true
                if (silent)
                  return {
                    cache: cachedPrice,
                    reason: 'storage-failed',
                    message: gateMessage('storage-failed'),
                  }
              } else {
                priceRetryBlockedRef.current = false
              }
              const syncedAt = new Date().toISOString()
              attemptedPriceRead = true
              let rescuedQuotes = {}
              let officialCloseResult = null
              let retryEventRows = {}
              const alreadyHasTargetOfficial =
                cachedSync?.officialClose?.asOf === lastCompleteSession
              if (alreadyHasTargetOfficial) {
                const rawRescued = await fetchPreviousSessionCloseForUncovered(
                  codesToRetry,
                  lastCompleteSession,
                  {
                    timeoutMs: silent ? 15000 : 8000,
                    signal,
                    fetchImpl: fetch,
                  }
                )
                rescuedQuotes = stampQuoteProvenance(rawRescued, () => 'twse-close', syncedAt)
              } else {
                const catchup = await fetchOfficialCloseCatchup(
                  codesToRetry,
                  lastCompleteSession,
                  silent ? 15000 : 8000,
                  { signal, warrantFallbackCodes: collectWarrantCodes() }
                )
                rescuedQuotes = catchup.quotes || {}
                officialCloseResult = catchup.officialCloseResult ?? null
                retryEventRows = catchup.eventRows || {}
              }
              const preservedExisting =
                cachedPrice?.prices && typeof cachedPrice.prices === 'object'
                  ? cachedPrice.prices
                  : {}
              const rescuedCount = Object.keys(rescuedQuotes).length
              const mergedPrices =
                rescuedCount > 0 ? { ...preservedExisting, ...rescuedQuotes } : preservedExisting
              const remainingFailed = (cachedSync?.failedCodes || []).filter(
                (code) => !rescuedQuotes[code]
              )
              const remainingUnquoted = (cachedSync?.unquotedCodes || []).filter(
                (code) => !rescuedQuotes[code]
              )
              const stillMissingCodes = findUncoveredCloseCodes(
                { ...(cachedPrice || {}), marketDate: lastCompleteSession, prices: mergedPrices },
                {
                  ...(cachedSync || {}),
                  failedCodes: remainingFailed,
                  unquotedCodes: remainingUnquoted,
                },
                trackedCodes,
                lastCompleteSession
              )
              const priorRows = durable?.latestAttempt?.rows || {}
              const combinedRows = Object.fromEntries(
                trackedCodes.flatMap((code) => {
                  if (stillMissingCodes.includes(code)) return []
                  const quote = mergedPrices[code]
                  const price = toNullableNumber(quote?.price)
                  if (!(price != null && price > 0)) return []
                  const existingRow = priorRows[code]
                  if (
                    !rescuedQuotes[code] &&
                    existingRow &&
                    existingRow.asOf === lastCompleteSession &&
                    existingRow.price === price
                  ) {
                    return [[code, existingRow]]
                  }
                  return [
                    [
                      code,
                      {
                        code,
                        price,
                        asOf: lastCompleteSession,
                        source: quote?.source === 'official' ? 'shioaji-raw' : 'twse-mis',
                        priceKind: 'unverified',
                      },
                    ],
                  ]
                })
              )
              const identity = createPriceRequestIdentity()
              priceTaskRejectedRef.current = false
              priceReadIdentityRef.current = identity
              const retryAttempt = createPriceAttempt({
                ...identity,
                requestedCodes: trackedCodes,
                rows: combinedRows,
                settledAt: syncedAt,
                errorCode: null,
              })
              const prevEnv = readPriceEnvelope() || priceEvidenceRef.current
              const nextEnv = reconcilePriceEnvelope(
                prevEnv,
                retryAttempt,
                priceReadIdentityRef.current
              )
              if (nextEnv !== prevEnv) {
                if (prevEnv?.retry) nextEnv.retry = prevEnv.retry
                const stored = writePriceEnvelope(nextEnv)
                priceRetryBlockedRef.current = !stored.ok
                if (stored.ok) {
                  priceEvidenceRef.current = stored.record
                  setPriceEvidence(stored.record)
                }
              }
              const retryOutcome = {
                ...retryAttempt,
                status: priceRetryBlockedRef.current ? 'failed' : retryAttempt.status,
              }
              settledPriceReadRef.current = retryOutcome
              setPriceRead(retryOutcome)
              const history = mergeEventQuoteHistory(cachedPrice?.eventQuotes, retryEventRows)
              const nextCache = {
                ...(cachedPrice || createEmptyMarketPriceCache()),
                marketDate: lastCompleteSession,
                syncedAt: rescuedCount > 0 ? syncedAt : cachedPrice?.syncedAt || syncedAt,
                source: cachedPrice?.source || 'twse',
                status: stillMissingCodes.length === 0 ? 'fresh' : 'partial',
                prices: mergedPrices,
                ...(Object.keys(history).length ? { eventQuotes: history } : {}),
              }
              const mergedFailedCodes = Array.from(
                new Set([...remainingFailed, ...stillMissingCodes])
              )
              const nextSync = {
                marketDate: lastCompleteSession,
                serverToday: gate.clock.marketDate,
                syncedAt,
                status: mergedFailedCodes.length === 0 ? 'success' : 'partial',
                codes: trackedCodes,
                failedCodes: mergedFailedCodes,
                ...(remainingUnquoted.length ? { unquotedCodes: remainingUnquoted } : {}),
                coldStartDay: cachedSync?.coldStartDay ?? todayStorageDate(),
                ...(officialCloseResult
                  ? { officialClose: officialCloseResult }
                  : cachedSync?.officialClose
                    ? { officialClose: cachedSync.officialClose }
                    : {}),
              }
              if (rescuedCount > 0) {
                await persistMarketPriceState(nextCache, nextSync)
                if (currentViewMode === PORTFOLIO_VIEW_MODE) {
                  setHoldings((prev) => applyMarketQuotesToHoldings(prev, nextCache.prices))
                }
              } else {
                await persistMarketPriceState(nextCache, nextSync)
              }
              const message = buildPriceSyncResultToast({
                holdings,
                watchlist,
                cache: nextCache,
                sync: nextSync,
                clock: gate.clock,
                targetSession: lastCompleteSession,
                didFetch: rescuedCount > 0,
                gateReason: gate.reason,
              })
              return {
                cache: nextCache,
                message,
                outcome: retryOutcome,
                duration: STATUS_MESSAGE_TIMEOUT_MS.LONG,
                attempted: true,
              }
            }
          }

          // Non-trading or before-close reads keep the previous complete trading day intact.
          // When cached quotes already exist, fetch only codes that have no quote yet.
          if (missingCodes.length === 0) {
            const refreshedCachedPrice = await refreshCachedServerTodaySignal({
              trackedCodes,
              cachedPrice,
              cachedSync,
              timeoutMs: silent ? 5000 : 3000,
            })
            const message = buildPriceSyncResultToast({
              holdings,
              watchlist,
              cache: refreshedCachedPrice,
              sync: cachedSync,
              clock: gate.clock,
              targetSession: lastCompleteSession,
              didFetch: false,
              gateReason: gate.reason,
              fallbackMessage: gateMessage(gate.reason),
            })
            if (refreshedCachedPrice?.prices && currentViewMode === PORTFOLIO_VIEW_MODE) {
              setHoldings((prev) => applyMarketQuotesToHoldings(prev, refreshedCachedPrice.prices))
            }
            return { cache: refreshedCachedPrice, reason: gate.reason, message }
          }
          // Keep the legacy stamp for compatibility, not as a retry veto.
          attemptedColdStart = true
          const isClosedDayCatchup =
            gate.reason === 'market-closed' &&
            Boolean(
              cachedMarketDate && lastCompleteSession && cachedMarketDate < lastCompleteSession
            )
          if (hasExistingPrices && !isClosedDayCatchup) {
            isBackfillOnly = true
            codesToFetch = missingCodes
          }
        }

        if (trackedCodes.length === 0) {
          return { cache: cachedPrice, message: APP_TOAST_MESSAGES.priceSyncNoTrackedCodes }
        }

        // force is a data repair intent, never permission for an automatic
        // caller to bypass backoff. A user may explicitly retry; it still
        // reserves an attempt and joins any existing task.
        const budgetOptions = { session: eventQuoteHorizon(gate.clock) }
        const decision = marketSyncBudgetDecision(readMarketSyncBudget(), new Date(), budgetOptions)
        if (silent && (!decision.allowed || priceRetryBlockedRef.current))
          return {
            cache: cachedPrice,
            reason: decision.reason,
            message: priceSyncGateMessage(decision.reason, priorOutcome, cachedMarketDate),
          }
        const reservation = reserveMarketSyncAttempt(
          new Date(),
          globalThis.localStorage,
          budgetOptions
        )
        if (!reservation.ok) {
          priceRetryBlockedRef.current = true
          if (silent)
            return {
              cache: cachedPrice,
              reason: 'storage-failed',
              message: priceSyncGateMessage('storage-failed', priorOutcome, cachedMarketDate),
            }
          // Storage is a fail-closed boundary for automation. An explicit user
          // retry can still read prices when persistence/quota is unavailable.
        } else {
          priceRetryBlockedRef.current = false
        }
        const syncedAt = new Date().toISOString()
        attemptedPriceRead = true
        const {
          quotes,
          attempt,
          failedCodes,
          marketDate: observedMarketDate,
          serverToday: observedServerToday,
          officialCloseResult,
          eventRows,
        } = await fetchPostCloseQuotes(codesToFetch, silent ? 15000 : 8000, {
          logFailures: !silent,
          signal,
          recordEvidence: !isBackfillOnly,
        })
        // Preserve the legacy stamp without using it to permanently veto retries.
        const coldStartDay = attemptedColdStart
          ? todayStorageDate()
          : (cachedSync?.coldStartDay ?? null)

        // Shared meta builder owns date honesty; never fabricate an as-of for unaccepted data
        // in the canonical market writer (audit PR #489).
        const {
          isFailure,
          cache: nextCache,
          sync: nextSync,
        } = buildPostCloseSyncMeta({
          quotes,
          failedCodes,
          observedMarketDate,
          observedServerToday,
          cachedPrice,
          cachedSync,
          syncedAt,
          trackedCodes: codesToFetch,
          coldStartDay,
          officialCloseResult,
          preserveExisting: isBackfillOnly,
        })

        const history = mergeEventQuoteHistory(cachedPrice?.eventQuotes, eventRows)
        const eventCache = {
          ...nextCache,
          ...(Object.keys(history).length ? { eventQuotes: history } : {}),
        }

        if (isFailure) {
          await persistMarketPriceState(eventCache, nextSync)
          return {
            cache: cachedPrice,
            message: isBackfillOnly
              ? buildPriceSyncResultToast({
                  holdings,
                  watchlist,
                  cache: cachedPrice,
                  sync: cachedSync,
                  clock: gate.clock,
                  targetSession: eventQuoteHorizon(gate.clock),
                  didFetch: false,
                  gateReason: gate.reason,
                  fallbackMessage: priceSyncGateMessage(
                    gate.reason,
                    priorOutcome,
                    cachedMarketDate
                  ),
                })
              : priceSyncAttemptMessage(attempt, { holdings, watchlist }),
            outcome: isBackfillOnly ? priorOutcome : attempt,
            attempted: true,
          }
        }

        await persistMarketPriceState(eventCache, nextSync)
        if (currentViewMode === PORTFOLIO_VIEW_MODE) {
          setHoldings((prev) => applyMarketQuotesToHoldings(prev, nextCache.prices))
        }

        const fetchedCount = Object.keys(quotes || {}).length
        const message = isBackfillOnly
          ? buildPriceSyncResultToast({
              holdings,
              watchlist,
              cache: eventCache,
              sync: nextSync,
              clock: gate.clock,
              targetSession: eventQuoteHorizon(gate.clock),
              didFetch: fetchedCount > 0,
              gateReason: gate.reason,
              fallbackMessage: priceSyncGateMessage(gate.reason, priorOutcome, cachedMarketDate),
            })
          : fetchedCount === 0 || attempt.status === 'failed'
            ? priceSyncAttemptMessage(attempt, { holdings, watchlist })
            : buildPriceSyncResultToast({
                holdings,
                watchlist,
                cache: eventCache,
                sync: nextSync,
                clock: gate.clock,
                targetSession: eventQuoteHorizon(gate.clock),
                didFetch: true,
                gateReason: gate.reason,
              })
        return {
          cache: nextCache,
          message,
          outcome: isBackfillOnly ? priorOutcome : attempt,
          duration: STATUS_MESSAGE_TIMEOUT_MS.LONG,
          attempted: true,
        }
      })()
        .catch((error) => {
          // A failure before actual fetch has no durable attempt/budget. Do not
          // turn that into an immediate 0ms automatic retry loop.
          if (!attemptedPriceRead) priceTaskRejectedRef.current = true
          throw error
        })
        .finally(() => {
          priceSyncInFlightRef.current = null
        })

      priceSyncInFlightRef.current = task
      return deliver(task)
    },
    [
      collectTrackedCodes,
      collectWarrantCodes,
      fetchOfficialCloseCatchup,
      fetchPostCloseQuotes,
      holdings,
      watchlist,
      marketPriceCache,
      marketPriceSync,
      notifySaved,
      persistMarketPriceState,
      refreshCachedServerTodaySignal,
      setHoldings,
      viewModeRef,
      priceRetryPolicy,
    ]
  )

  const getPriceRetryDecision = useCallback(() => {
    if (priceTaskRejectedRef.current)
      return { allowed: false, reason: 'task-rejected-before-fetch' }
    if (priceRetryBlockedRef.current) return { allowed: false, reason: 'storage-failed' }
    const trackedCodes = collectTrackedCodes()
    if (trackedCodes.length === 0) return { allowed: false, reason: 'no-codes' }
    const clock = getTaipeiClock(new Date())
    const durable = readPriceEnvelope() || priceEvidenceRef.current
    const cachedSync = normalizeMarketPriceSync(readStorageValue(MARKET_PRICE_SYNC_KEY))
    const cachedPrice = readHydratedCache(cachedSync)
    const coldStart = hasColdStartGap(cachedPrice, cachedSync, trackedCodes, clock)
    const budgetOptions = { session: eventQuoteHorizon(clock) }
    if (!isTradingDay(clock.marketDate) || clock.minutes < POST_CLOSE_SYNC_MINUTES) {
      const staleCatchup = needsStaleSessionCatchup(cachedPrice, cachedSync, trackedCodes, clock)
      if (!coldStart && !staleCatchup) return { allowed: false, reason: 'session-gate' }
      return marketSyncBudgetDecision(readMarketSyncBudget(), new Date(), budgetOptions)
    }
    if (selectCompletePrices(durable, trackedCodes)?.asOf === clock.marketDate)
      return { allowed: false, reason: 'complete' }
    // The shipped policy cannot produce QS-certified prices. A successful
    // current-day observation covering every tracked code completes ordinary
    // sync, while an explicitly enabled evidence policy can still revalidate.
    if (
      !priceRetryPolicy.enabled &&
      hasSuccessfulCurrentPrices(cachedPrice, cachedSync, trackedCodes, clock)
    )
      return { allowed: false, reason: 'already-synced' }
    const budget = marketSyncBudgetDecision(readMarketSyncBudget(), new Date(), budgetOptions)
    if (!priceRetryPolicy.enabled) return budget
    const retry = durable?.retry
    const evidenceDecision = priceEvidenceRetryDecision({
      ...priceRetryPolicy,
      targetDate: clock.marketDate,
      completeAsOf: selectCompletePrices(durable, trackedCodes)?.asOf,
      attempts: retry?.day === todayStorageDate() ? retry.attempts : 0,
      lastAttemptAt: retry?.day === todayStorageDate() ? retry.lastAttemptAt : null,
    })
    if (!evidenceDecision.allowed && evidenceDecision.reason !== 'backoff') return evidenceDecision
    if (!budget.allowed && budget.reason !== 'backoff') return budget
    const delayMs = Math.max(budget.delayMs || 0, evidenceDecision.delayMs || 0)
    return { allowed: delayMs === 0, reason: delayMs ? 'backoff' : 'retry-ready', delayMs }
  }, [priceRetryPolicy, collectTrackedCodes])

  const quoteStateRef = useRef(null)
  quoteStateRef.current = { cache: marketPriceCache, sync: syncPostClosePrices }
  const getMarketQuotesForCodes = useCallback(
    async (codes, { ensureSynced = true, acceptedOnly = false } = {}) => {
      const normalizedCodes = Array.from(
        new Set((codes || []).map((code) => String(code || '').trim()).filter(Boolean))
      )
      if (normalizedCodes.length === 0) return {}
      if (acceptedOnly) {
        const cache =
          normalizeMarketPriceCache(readStorageValue(MARKET_PRICE_CACHE_KEY)) ||
          quoteStateRef.current.cache
        const accepted = selectLifecyclePrices(
          readPriceEnvelope() || priceEvidenceRef.current,
          cache?.eventQuotes,
          normalizedCodes
        )
        if (!accepted) return {}
        return Object.fromEntries(
          normalizedCodes.map((code) => [
            code,
            {
              price: accepted.rows[code].price,
              asOf: accepted.asOf,
            },
          ])
        )
      }
      const cache = ensureSynced
        ? await quoteStateRef.current.sync({ silent: true })
        : normalizeMarketPriceCache(readStorageValue(MARKET_PRICE_CACHE_KEY)) ||
          quoteStateRef.current.cache
      return getCachedQuotesForCodes(cache, normalizedCodes)
    },
    []
  )

  const refreshPrices = useCallback(async () => {
    if (refreshing) return
    setRefreshing(true)
    let manualSyncStarted = false

    // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
    try {
      const clock = getTaipeiClock(new Date())
      const hasMissingTrackedQuotes =
        Array.isArray(holdings) &&
        holdings.some((item) => {
          if (!item || typeof item !== 'object' || isCashHolding(item)) return false
          const code = String(item?.code || '').trim()
          return code && !(marketPriceCache?.prices?.[code]?.price > 0)
        })
      const isCompletedSession =
        isTradingDay(clock.marketDate) && clock.minutes >= POST_CLOSE_SYNC_MINUTES
      // Normalize compact (20260618) vs dashed (2026-06-18) — a raw === is always
      // false and would make this never true / force-repair always fire.
      const trackedCodes = collectTrackedCodes()
      const latestSync =
        normalizeMarketPriceSync(readStorageValue(MARKET_PRICE_SYNC_KEY)) || marketPriceSync
      const latestCache = readHydratedCache(latestSync, marketPriceCache)
      const hasUncoveredTodayClose =
        isCompletedSession &&
        findUncoveredCloseCodes(latestCache, latestSync, trackedCodes, clock.marketDate).length > 0
      const isTodayIntradayOnly =
        isMarketDateForClock(latestCache?.marketDate, clock) &&
        !hasProvenCloseForDay(latestCache, trackedCodes, clock.marketDate)
      const alreadySyncedToday =
        isMarketDateForClock(latestSync?.marketDate, clock) && !isTodayIntradayOnly

      const confirmationOutcome = selectPriceSyncOutcome(
        settledPriceReadRef.current,
        priceEvidenceRef.current
      )
      const confirmationTargetSession = headlineTargetSession(
        clock,
        latestSync?.serverToday,
        POST_CLOSE_SYNC_MINUTES
      )
      const confirmationAsOf = resolveHeadlinePriceAsOf({
        holdings,
        priceEvidence: priceEvidenceRef.current,
        marketPriceCache: latestCache,
        marketPriceSync: latestSync,
        targetSession: confirmationTargetSession,
        valuationClock: clock,
        fallbackCodes: confirmationOutcome?.requestedCodes ?? [],
      })
      const confirmationDate = formatAsOfMonthDay(confirmationAsOf)
      const hasPartialTodayClose =
        hasUncoveredTodayClose && hasProvenCloseForDay(latestCache, trackedCodes, clock.marketDate)
      if (
        isCompletedSession &&
        alreadySyncedToday &&
        !hasMissingTrackedQuotes &&
        !hasPartialTodayClose
      ) {
        const confirmed = await requestConfirmation(
          APP_DIALOG_MESSAGES.priceSyncAlreadySynced(confirmationDate)
        )
        if (!confirmed) {
          notifySaved(
            confirmationDate
              ? APP_TOAST_MESSAGES.priceSyncUseCache
              : APP_TOAST_MESSAGES.priceSyncUseUnconfirmedCache,
            STATUS_MESSAGE_TIMEOUT_MS.BRIEF
          )
          return
        }
      }

      const shouldForceRepair =
        isCompletedSession &&
        (hasUncoveredTodayClose ||
          (Array.isArray(holdings) &&
            (holdings.some(
              (item) => item?.integrityIssue === 'missing-price' || resolveHoldingPrice(item) <= 0
            ) ||
              !isMarketDateForClock(latestSync?.marketDate, clock) ||
              hasMissingTrackedQuotes)))
      const lastCompleteSession = eventQuoteHorizon(clock)
      const cachedMarketDate =
        normalizeTradingDayKey(marketPriceCache?.marketDate) ||
        normalizeTradingDayKey(marketPriceSync?.marketDate)
      const isClosedDayCatchup =
        !isTradingDay(clock.marketDate) &&
        Boolean(cachedMarketDate && lastCompleteSession && cachedMarketDate < lastCompleteSession)
      const shouldForceManualRefresh =
        (isCompletedSession && alreadySyncedToday) || isClosedDayCatchup
      manualSyncStarted = true
      const cache = await syncPostClosePrices({
        silent: false,
        force: shouldForceRepair || shouldForceManualRefresh,
      })

      if (
        cache?.prices &&
        Object.keys(cache.prices).length > 0 &&
        viewModeRef.current === PORTFOLIO_VIEW_MODE
      ) {
        setHoldings((prev) => applyMarketQuotesToHoldings(prev, cache.prices))
      }
    } catch (error) {
      captureClientDiagnostic('market-price-sync-failed', new Error('market-price-sync-failed'), {
        errorName: error?.name ?? 'unknown',
      })
      if (!manualSyncStarted) notifySaved(APP_TOAST_MESSAGES.priceSyncFailedRetry)
    } finally {
      setRefreshing(false)
    }
  }, [
    collectTrackedCodes,
    holdings,
    marketPriceCache,
    marketPriceSync,
    notifySaved,
    refreshing,
    requestConfirmation,
    setHoldings,
    syncPostClosePrices,
    viewModeRef,
  ])

  const presentation = buildPriceSyncPresentation({
    priceRead: priceRead.status === 'loading' ? settledPriceReadRef.current : priceRead,
    evidence: priceEvidence,
    cache: marketPriceCache,
    targetSession: headlineTargetSession(
      getTaipeiClock(),
      marketPriceSync?.serverToday,
      POST_CLOSE_SYNC_MINUTES
    ),
  })
  const priceSyncStatusLabel = presentation.label
  const priceSyncLoading = priceRead.status === 'loading'
  const priceSyncStatusTone =
    presentation.outcome?.status === 'failed'
      ? C.down
      : presentation.outcome
        ? C.textSec
        : C.textMute
  const activePriceSyncAt = parseStoredDate(presentation.outcome?.settledAt)

  const acceptedPriceVersion = useMemo(() => {
    const codes = [
      ...new Set([
        ...Object.keys(marketPriceCache?.eventQuotes || {}),
        ...[
          priceEvidence?.latestAttempt,
          priceEvidence?.lastComplete,
          priceEvidence?.lastVerifiedCandidate,
        ].flatMap((record) => Object.keys(record?.rows || {})),
      ]),
    ].sort()
    return JSON.stringify(
      codes.flatMap((code) => {
        const selected = selectLifecyclePrices(priceEvidence, marketPriceCache?.eventQuotes, [code])
        return selected ? [[code, selected.rows[code].price, selected.asOf]] : []
      })
    )
  }, [priceEvidence, marketPriceCache])

  return {
    marketPriceCache,
    marketPriceSync,
    priceEvidence,
    priceRead,
    lastUpdate,
    setLastUpdate,
    refreshing,
    priceSyncStatusLabel,
    priceSyncLoading,
    priceSyncStatusTone,
    activePriceSyncAt,
    refreshPrices,
    syncPostClosePrices: Object.assign(syncPostClosePrices, { getPriceRetryDecision }),
    getMarketQuotesForCodes: Object.assign(getMarketQuotesForCodes, { acceptedPriceVersion }),
    priceSelfHealRef,
  }
}
