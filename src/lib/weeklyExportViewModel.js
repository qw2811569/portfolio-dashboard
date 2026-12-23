// @ts-check
import { normalizeTradingDayKey, formatTaipeiDate } from './datetime.js'
import { isTradingDay, resolveLastTradingDayKey } from './market.js'
import {
  isSkippedClosePriceInstrument,
  isSkippedClosePriceInstrumentType,
} from './instrumentTypes.js'
import { valueHoldingsFromCloseSnapshot } from './closeSnapshotValuation.js'
import { normalizeWatchlistItem } from './watchlistUtils.js'
import { formatWatchlistReferenceSegment } from './watchlistReference.js'
import { toNullableNumber } from './numericUtils.js'

const unavailable = (reason) => ({ state: 'unavailable', reason })
const validTime = (value) => typeof value === 'number' && Number.isFinite(value)
const validDate = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  normalizeTradingDayKey(value) === value

/** Certify one completed fetch attempt at the instant it is consumed. */
export function certifyClosePriceResponse({ record = null, now } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : now
  if (!validTime(nowMs)) return unavailable('invalid-now')
  if (record === null) return unavailable('none')
  if (!validTime(record?.fetchedAt)) return unavailable('invalid-fetched-at')
  if (record.kind === 'transport-error') return unavailable('transport-error')
  if (record.kind !== 'response') return unavailable('invalid-response')
  if (record.httpStatus !== 200) return unavailable('http-status')
  const body = record.body
  if (body?.status !== 'resolved' && body?.status !== 'walkback-resolved') {
    return unavailable('endpoint-status')
  }
  const expectedDay = validDate(body.serverToday)
    ? resolveLastTradingDayKey(body.serverToday)
    : null
  const prices = body.prices
  if (
    !validDate(body.asOf) ||
    !validDate(body.serverToday) ||
    !isTradingDay(body.asOf) ||
    !expectedDay ||
    body.asOf > expectedDay ||
    !prices ||
    typeof prices !== 'object' ||
    Array.isArray(prices) ||
    !Object.values(prices).some(
      (quote) =>
        quote &&
        typeof quote === 'object' &&
        !Array.isArray(quote) &&
        typeof quote.close === 'number' &&
        Number.isFinite(quote.close) &&
        quote.close > 0
    ) ||
    !Number.isInteger(body.collectorErrorCount) ||
    body.collectorErrorCount < 0 ||
    typeof body.degraded !== 'boolean'
  )
    return unavailable('invalid-response')
  if (nowMs < record.fetchedAt) return unavailable('clock-rewound')
  if (formatTaipeiDate(new Date(nowMs)) !== body.serverToday) {
    return unavailable('crossed-taipei-day')
  }
  if (nowMs - record.fetchedAt > 600000) return unavailable('expired')
  return {
    state: 'certified',
    snapshot: {
      asOf: body.asOf,
      serverToday: body.serverToday,
      basis: body.basis,
      prices,
      collectorErrorCount: body.collectorErrorCount,
      degraded: body.degraded,
      fallback: body.asOf < expectedDay,
    },
  }
}

/** Assemble only certified close values. All non-valuation inputs remain available to adapters. */
export function buildWeeklyExportViewModel({
  holdings = [],
  watchlist = [],
  closePrice = unavailable('none'),
  now = new Date(),
  ...content
} = {}) {
  const rawHoldings = Array.isArray(holdings) ? holdings : []
  const holdingValuationNeed = rawHoldings.some((row) => !isSkippedClosePriceInstrument(row))
    ? 'needed'
    : 'none'
  const watchlistRows = (Array.isArray(watchlist) ? watchlist : [])
    .map((item) => {
      const canonical = normalizeWatchlistItem(item)
      if (!canonical) return null
      // Only an explicit, normalized declaration can classify a watchlist row.
      const isLiveQuote = item?.priceSource === 'market' || item?.priceSource === 'intraday'
      const notApplicable = isSkippedClosePriceInstrumentType(canonical.type)
      if (notApplicable) {
        if (isLiveQuote || canonical.currentPrice <= 0) {
          return {
            ...canonical,
            currentPrice: null,
            asOf: null,
            priceSource: 'not-applicable',
            segment: `不適用收盤價（${canonical.type}）`,
          }
        }
        return {
          ...canonical,
          priceSource: 'manual',
          segment: formatWatchlistReferenceSegment({
            ...canonical,
            priceSource: 'manual',
          }),
        }
      }
      // Always prefer a certified close snapshot for eligible rows, even when a
      // live quote was unconfirmed and the caller fell back to manual/missing.
      // Same reading of a snapshot close as holdings (valueHoldingsFromCloseSnapshot).
      const snapshotClose =
        closePrice?.state === 'certified'
          ? toNullableNumber(closePrice.snapshot.prices?.[canonical.code]?.close)
          : null
      if (snapshotClose != null && snapshotClose > 0) {
        return {
          ...canonical,
          currentPrice: snapshotClose,
          asOf: closePrice.snapshot.asOf,
          priceSource: 'market',
          segment: formatWatchlistReferenceSegment({
            currentPrice: snapshotClose,
            priceSource: 'market',
            asOf: closePrice.snapshot.asOf,
          }),
        }
      }
      // Next, use a persisted manual price (never treating a live market or
      // intraday price as manual when the snapshot lacks this code).
      if (!isLiveQuote && canonical.currentPrice > 0) {
        return {
          ...canonical,
          priceSource: 'manual',
          segment: formatWatchlistReferenceSegment({
            ...canonical,
            priceSource: 'manual',
          }),
        }
      }
      if (isLiveQuote) {
        const savedManualPrice = toNullableNumber(item?.manualCurrentPrice)
        if (savedManualPrice != null && savedManualPrice > 0) {
          const savedManualAsOf =
            typeof item?.manualAsOf === 'string' && item.manualAsOf.trim()
              ? item.manualAsOf.trim()
              : null
          return {
            ...canonical,
            currentPrice: savedManualPrice,
            asOf: savedManualAsOf,
            priceSource: 'manual',
            segment: formatWatchlistReferenceSegment({
              currentPrice: savedManualPrice,
              asOf: savedManualAsOf,
              priceSource: 'manual',
            }),
          }
        }
        return {
          ...canonical,
          currentPrice: null,
          asOf: null,
          priceSource: 'market',
          segment: `${formatWatchlistReferenceSegment({ currentPrice: null, priceSource: 'market' })}（${closePrice?.state === 'certified' ? '快照無此代碼收盤價' : '收盤快照未就緒'}）`,
        }
      }
      return {
        ...canonical,
        currentPrice: null,
        asOf: null,
        priceSource: 'missing',
        segment: formatWatchlistReferenceSegment({ currentPrice: null, priceSource: 'missing' }),
      }
    })
    .filter(Boolean)
  const watchlistQuoteNeed = watchlistRows.some((row) => row.priceSource === 'market')
    ? 'needed'
    : 'none'
  const certified = closePrice?.state === 'certified'
  const valuationUnavailable = holdingValuationNeed === 'needed' && !certified
  const valuation = valueHoldingsFromCloseSnapshot(
    rawHoldings,
    holdingValuationNeed === 'none' ? null : certified ? closePrice.snapshot : { prices: {} }
  )
  const { eligible, priced } = valuation.coverage
  return {
    ...content,
    now,
    today: content.today || formatTaipeiDate(now).replace(/-/g, '/'),
    closePrice,
    holdingValuationNeed,
    watchlistQuoteNeed,
    valuationUnavailable,
    valuation,
    watchlistRows,
    partial: certified && (priced < eligible || closePrice.snapshot.collectorErrorCount > 0),
    degraded: certified && closePrice.snapshot.degraded,
  }
}
