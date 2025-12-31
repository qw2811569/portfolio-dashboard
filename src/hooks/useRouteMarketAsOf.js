// @ts-check
import { useEffect, useState } from 'react'
import { fetchOfficialClosePrices } from '../lib/officialCloseOverlay.js'
import { isMarketDateFallback, normalizeTradingDayKey } from '../lib/market.js'

function validTradingDay(value) {
  return normalizeTradingDayKey(value) ? value : null
}

function officialCloseDisplayAvailability(officialClose) {
  const status = String(officialClose?.status || '').trim()
  if (!status) return 'available'
  return status === 'resolved' || status === 'walkback-resolved'
    ? 'available'
    : 'temporarily-unavailable'
}

function isOfficialEnvelopeOlderThanCache(marketPriceCache, officialClose) {
  const cacheTime = Date.parse(String(marketPriceCache?.syncedAt || ''))
  const officialTime = Date.parse(String(officialClose?.checkedAt || ''))
  return Number.isFinite(cacheTime) && Number.isFinite(officialTime) && cacheTime > officialTime
}

export function resolveRouteMarketAsOf(
  marketState = {},
  fallbackTradingDay = null,
  fallbackIsFallback = false,
  fallbackOfficialClose = null
) {
  const marketPriceCache = marketState?.marketPriceCache || null
  const marketPriceSync = marketState?.marketPriceSync || null
  const stateTradingDay =
    validTradingDay(marketPriceCache?.marketDate) || validTradingDay(marketPriceSync?.marketDate)
  const fallbackDate = validTradingDay(fallbackTradingDay)
  const persistedOfficialClose = marketPriceSync?.officialClose || null
  // MARKET_PRICE_CACHE_KEY is the quote/date LKG and always wins date selection.
  // MARKET_PRICE_SYNC_KEY is the second-write commit record for availability. If
  // cache is newer than its official envelope, a storage write tore: preserve the
  // LKG date but show the same soft-unavailable projection as an upstream failure.
  const hasTornOfficialCommit = isOfficialEnvelopeOlderThanCache(
    marketPriceCache,
    persistedOfficialClose
  )
  const officialCloseForDisplay = stateTradingDay
    ? persistedOfficialClose
    : fallbackOfficialClose || persistedOfficialClose

  return {
    resolvedTradingDay: stateTradingDay || fallbackDate || null,
    // When live market state is present, decide fallback via the trading-day-aware
    // resolver. On the cold-start branch (no state → walk-back via /api/close-price)
    // stateTradingDay is null, so honour the snapshot's own isFallback flag instead —
    // otherwise a genuine prior-trading-day walk-back would render 截至 X/XX WITHOUT
    // the 「· 停在前一交易日」marker, presenting stale data as today's (freshness R3).
    asOfIsFallback: Boolean(
      stateTradingDay
        ? isMarketDateFallback(stateTradingDay, marketPriceSync?.serverToday)
        : fallbackDate && fallbackIsFallback
    ),
    asOfUpdateAvailability: hasTornOfficialCommit
      ? 'temporarily-unavailable'
      : officialCloseDisplayAvailability(officialCloseForDisplay),
  }
}

export function useRouteMarketAsOf(marketState = {}) {
  const stateTradingDay =
    validTradingDay(marketState?.marketPriceCache?.marketDate) ||
    validTradingDay(marketState?.marketPriceSync?.marketDate)
  const [fallback, setFallback] = useState({
    tradingDay: null,
    isFallback: false,
    officialClose: null,
  })

  useEffect(() => {
    if (stateTradingDay) {
      return undefined
    }

    let active = true
    fetchOfficialClosePrices()
      .then((snapshot) => {
        if (!active) return
        const tradingDay = normalizeTradingDayKey(snapshot?.asOf)
        // Trading-day-aware marker, consistent with the state-populated branch below:
        // combine the walk-back asOf with the endpoint's serverToday via isMarketDateFallback,
        // so a genuine 停在前一交易日 (today IS a trading day but we are stuck on an earlier
        // close) shows the marker, while a normal weekend/holiday (serverToday not a trading
        // day) does NOT — the endpoint's raw isFallback is date-mismatch only and would
        // wrongly mark a Sat→Fri walk-back (deep-scan R4 / #555 #557 contract).
        setFallback({
          tradingDay,
          isFallback:
            Boolean(tradingDay) && isMarketDateFallback(tradingDay, snapshot?.serverToday),
          officialClose: snapshot,
        })
      })
      .catch(() => {
        if (!active) return
        setFallback({
          tradingDay: null,
          isFallback: false,
          officialClose: {
            status: 'transport-error',
            errorCode: 'OFFICIAL_CLOSE_TRANSPORT_ERROR',
            retryable: true,
          },
        })
      })

    return () => {
      active = false
    }
  }, [stateTradingDay])

  return resolveRouteMarketAsOf(
    marketState,
    stateTradingDay ? null : fallback.tradingDay,
    stateTradingDay ? false : fallback.isFallback,
    stateTradingDay ? null : fallback.officialClose
  )
}
