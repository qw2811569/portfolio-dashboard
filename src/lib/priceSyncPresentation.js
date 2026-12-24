// @ts-check
import { POST_CLOSE_SYNC_MINUTES } from '../constants.js'
import { formatAsOfMonthDay, formatFallbackSuffix } from './asOfPresentation.js'
import { formatTaipeiMonthDayClock, normalizeTradingDayKey } from './datetime.js'
import { isCashHolding, summarizeDayValuation, tagDayQuotes } from './dayValuation.js'
import { computeTradingDayLag, isTradingDay } from './market.js'
import { selectCompletePrices } from './priceEnvelope.js'
import { APP_TOAST_MESSAGES } from './appMessages.js'

// A settled outcome owns scope, time and rows together. A ping never creates one.
export function selectPriceSyncOutcome(priceRead, evidence) {
  return priceRead?.status && !['idle', 'loading'].includes(priceRead.status)
    ? priceRead
    : (evidence?.latestAttempt ?? null)
}

export function buildPriceSyncPresentation({ priceRead, evidence, cache, targetSession }) {
  const outcome = selectPriceSyncOutcome(priceRead, evidence)
  const complete = selectCompletePrices(evidence, outcome?.requestedCodes ?? [])
  const asOf = complete?.asOf ?? null
  const state =
    { success: '已同步', partial: '部分成功', failed: '同步失敗' }[outcome?.status] ?? '未同步'
  const time = formatTaipeiMonthDayClock(outcome?.settledAt)
  const hasPrices =
    Object.values(cache?.prices ?? {}).some(
      (row) => Number.isFinite(row?.price) && row.price > 0
    ) ||
    [
      outcome,
      evidence?.latestAttempt,
      evidence?.lastComplete,
      evidence?.lastVerifiedCandidate,
    ].some((attempt) => Object.keys(attempt?.rows ?? {}).length > 0)
  const date = asOf
    ? `收盤價截至 ${formatAsOfMonthDay(asOf)}`
    : hasPrices
      ? '收盤價日期尚未確認'
      : '尚無收盤價資料'
  const suffix =
    asOf && targetSession && asOf < targetSession
      ? formatFallbackSuffix(computeTradingDayLag(asOf, targetSession))
      : ''
  const newer =
    asOf &&
    Object.values(priceRead?.rows ?? {}).some((row) => {
      const day = normalizeTradingDayKey(row?.asOf)
      return day && day > asOf
    })
      ? ' · 部分價格較新'
      : ''
  return {
    outcome,
    complete,
    label: `${state}${time ? ` ${time}` : ''} · ${date}${suffix}${newer}`,
  }
}

function extractUniqueCodes(rows = []) {
  return [
    ...new Set(
      (Array.isArray(rows) ? rows : []).map((row) => String(row?.code || '').trim()).filter(Boolean)
    ),
  ]
}

export function computeSyncGroupBreakdown({ holdings = [], watchlist = [], syncedCodes = [] }) {
  const activeHoldings = Array.isArray(holdings)
    ? holdings.filter((row) => row && typeof row === 'object' && !isCashHolding(row))
    : []
  const holdingCodes = extractUniqueCodes(activeHoldings)
  const holdingSet = new Set(holdingCodes)
  const watchlistCodes = extractUniqueCodes(watchlist).filter((code) => !holdingSet.has(code))
  const syncedSet = new Set(
    (Array.isArray(syncedCodes) ? syncedCodes : [])
      .map((code) => String(code || '').trim())
      .filter(Boolean)
  )
  return {
    holdingsSynced: holdingCodes.filter((code) => syncedSet.has(code)).length,
    holdingsTotal: holdingCodes.length,
    watchlistSynced: watchlistCodes.filter((code) => syncedSet.has(code)).length,
    watchlistTotal: watchlistCodes.length,
  }
}

export function priceSyncAttemptMessage(attempt, { holdings = [], watchlist = [] } = {}) {
  if (attempt.status === 'failed') return APP_TOAST_MESSAGES.priceSyncFailedKeepCache
  if (attempt.status === 'partial') {
    const syncedCodes = Object.keys(attempt.rows || {})
    const breakdown =
      holdings.length > 0 || watchlist.length > 0
        ? computeSyncGroupBreakdown({ holdings, watchlist, syncedCodes })
        : null
    return APP_TOAST_MESSAGES.priceSyncSyncedPartial(
      syncedCodes.length,
      attempt.requestedCodes.length,
      breakdown
    )
  }
  return attempt.valuationComplete
    ? APP_TOAST_MESSAGES.priceSyncSyncedAll(attempt.requestedCodes.length)
    : APP_TOAST_MESSAGES.priceSyncUnconfirmed(attempt.requestedCodes.length)
}

export function priceSyncGateMessage(
  reason,
  outcome,
  cachedMarketDate = null,
  { intraday = false } = {}
) {
  const dateLabel = formatAsOfMonthDay(cachedMarketDate)
  if (reason === 'before-close')
    return dateLabel &&
      intraday &&
      typeof APP_TOAST_MESSAGES.priceSyncBeforeCloseWithIntradayDate === 'function'
      ? APP_TOAST_MESSAGES.priceSyncBeforeCloseWithIntradayDate(dateLabel)
      : dateLabel && typeof APP_TOAST_MESSAGES.priceSyncBeforeCloseWithDate === 'function'
        ? APP_TOAST_MESSAGES.priceSyncBeforeCloseWithDate(dateLabel)
        : APP_TOAST_MESSAGES.priceSyncBeforeClose
  if (reason === 'market-closed')
    return dateLabel && typeof APP_TOAST_MESSAGES.priceSyncMarketClosedWithDate === 'function'
      ? APP_TOAST_MESSAGES.priceSyncMarketClosedWithDate(dateLabel)
      : APP_TOAST_MESSAGES.priceSyncMarketClosed
  if (reason === 'no-tracked-codes') return APP_TOAST_MESSAGES.priceSyncNoTrackedCodes
  if (reason === 'already-synced')
    return outcome?.status === 'failed'
      ? APP_TOAST_MESSAGES.priceSyncAlreadyAttempted
      : APP_TOAST_MESSAGES.priceSyncAlreadyDone
  return APP_TOAST_MESSAGES.priceSyncNotRefetched
}

/**
 * Single valuation-backed post-sync toast (NAV-HEADER Contract 10 · D3).
 *
 * Callers handle Step 1 (errors, 0 fetched, no holdings, budget / already-synced blocks)
 * before calling this helper. Steps 2-6 always count active portfolio non-cash holdings
 * via `readDayValuation`, never `trackedCodes.length`.
 *
 * @param {{
 *   holdings?: Array<Record<string, any>>,
 *   watchlist?: Array<Record<string, any>>,
 *   cache?: any,
 *   sync?: any,
 *   clock?: { marketDate?: string, minutes?: number } | Date | null,
 *   targetSession?: string | null,
 *   didFetch?: boolean,
 *   gateReason?: string | null,
 *   fallbackMessage?: string | null,
 * }} params
 * @returns {string}
 */
export function buildPriceSyncResultToast({
  holdings = [],
  watchlist = [],
  cache = null,
  sync = null,
  clock = null,
  targetSession = null,
  didFetch = false,
  gateReason = null,
  fallbackMessage = null,
} = {}) {
  const activeHoldings = Array.isArray(holdings)
    ? holdings.filter((row) => row && typeof row === 'object' && !isCashHolding(row))
    : []
  if (activeHoldings.length === 0) {
    return fallbackMessage || APP_TOAST_MESSAGES.priceSyncNoTrackedCodes
  }

  if (!didFetch && gateReason === 'already-synced') {
    return fallbackMessage || APP_TOAST_MESSAGES.priceSyncAlreadyDone
  }

  const taggedRows = tagDayQuotes(activeHoldings, cache, sync, clock)
  const valuation = summarizeDayValuation(taggedRows)
  if (valuation.quotableCount === 0) {
    return fallbackMessage || APP_TOAST_MESSAGES.priceSyncNoTrackedCodes
  }

  const clockObj = clock && typeof clock === 'object' && !(clock instanceof Date) ? clock : null
  const hasValidClock = Boolean(clockObj?.marketDate && typeof clockObj.minutes === 'number')
  const isPreCloseTrading = hasValidClock
    ? Boolean(isTradingDay(clockObj.marketDate) && clockObj.minutes < POST_CLOSE_SYNC_MINUTES)
    : gateReason === 'before-close'
  const normalizedTarget = normalizeTradingDayKey(targetSession)
  const targetMd = formatAsOfMonthDay(normalizedTarget)
  const dayMd = formatAsOfMonthDay(valuation.day)
  const hasIntradayQuote =
    valuation.isIntraday || taggedRows.some((row) => row?.dayQuote?.intraday === true)

  // Step 2: 0 quoted holdings
  if (valuation.quotedCount === 0) {
    if (isPreCloseTrading) return APP_TOAST_MESSAGES.priceSyncBeforeCloseNoPrices
    return targetMd
      ? APP_TOAST_MESSAGES.priceSyncCloseUnavailableNoPrices(targetMd)
      : APP_TOAST_MESSAGES.priceSyncFailedKeepCache
  }

  // Step 3: intraday (matches dayValuation.js isQuoteProvenClose via tagDayQuotes)
  if (hasIntradayQuote) {
    return APP_TOAST_MESSAGES.priceSyncBeforeCloseWithIntradayDate(dayMd || targetMd)
  }

  // Step 4: missing some holdings
  if (valuation.leftOutCount > 0) {
    const targetDay = valuation.day || normalizedTarget
    const watchlistSyncedCodes = Object.entries(cache?.prices || {})
      .filter(([, quote]) => {
        if (!quote || typeof quote !== 'object' || quote.unconfirmed === true) return false
        const price = Number.isFinite(quote.price) && quote.price > 0
        if (!price) return false
        if (!targetDay) return true
        return normalizeTradingDayKey(quote.asOf) === targetDay
      })
      .map(([code]) => code)
    const breakdown =
      Array.isArray(watchlist) && watchlist.length > 0
        ? computeSyncGroupBreakdown({
            holdings: activeHoldings,
            watchlist,
            syncedCodes: watchlistSyncedCodes,
          })
        : null
    return APP_TOAST_MESSAGES.priceSyncMissingCloseStillUnavailable(
      dayMd || targetMd,
      valuation.leftOutCount,
      valuation.quotableCount,
      breakdown
    )
  }

  // Step 5: full coverage, fetched now, and matches target session
  if (didFetch && valuation.day && normalizedTarget && valuation.day === normalizedTarget) {
    return APP_TOAST_MESSAGES.priceSyncCaughtUpAll(dayMd, valuation.quotableCount)
  }

  // Step 6: remaining (e.g. pre-close/holiday not fetched, or post-close still showing prior day)
  if (gateReason === 'market-closed' && !didFetch) {
    return dayMd
      ? APP_TOAST_MESSAGES.priceSyncMarketClosedWithDate(dayMd)
      : APP_TOAST_MESSAGES.priceSyncMarketClosed
  }
  if (isPreCloseTrading) {
    return dayMd
      ? APP_TOAST_MESSAGES.priceSyncBeforeCloseWithDate(dayMd)
      : APP_TOAST_MESSAGES.priceSyncBeforeClose
  }
  if (targetMd && dayMd && valuation.day !== normalizedTarget) {
    return APP_TOAST_MESSAGES.priceSyncPreviousCloseUnavailable(targetMd, dayMd)
  }
  return fallbackMessage || APP_TOAST_MESSAGES.priceSyncNotRefetched
}
