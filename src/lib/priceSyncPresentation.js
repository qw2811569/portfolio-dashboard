// @ts-check
import { POST_CLOSE_SYNC_MINUTES } from '../constants.js'
import { formatAsOfMonthDay, formatFallbackSuffix } from './asOfPresentation.js'
import { formatTaipeiMonthDayClock, normalizeTradingDayKey } from './datetime.js'
import { isCashHolding, readDayValuation } from './dayValuation.js'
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

export function priceSyncAttemptMessage(attempt) {
  if (attempt.status === 'failed') return APP_TOAST_MESSAGES.priceSyncFailedKeepCache
  if (attempt.status === 'partial')
    return APP_TOAST_MESSAGES.priceSyncSyncedPartial(
      Object.keys(attempt.rows).length,
      attempt.requestedCodes.length
    )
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
  cache = null,
  sync = null,
  clock = null,
  targetSession = null,
  didFetch = false,
  gateReason = null,
  fallbackMessage = null,
  attemptRows = null,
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

  const valuation = readDayValuation(activeHoldings, cache, sync, clock)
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
  const activeCodes = new Set(
    activeHoldings.map((row) => String(row?.code || '').trim()).filter(Boolean)
  )
  const adoptedPrices = cache?.prices && typeof cache.prices === 'object' ? cache.prices : {}
  const activeAttemptHasIntraday = Boolean(
    didFetch &&
    attemptRows &&
    typeof attemptRows === 'object' &&
    Array.from(activeCodes).some((code) => {
      const adoptedQuote = adoptedPrices[code]
      if (!adoptedQuote) return false
      if (adoptedQuote.source === 'official' || adoptedQuote.source === 'twse-close') {
        return false
      }
      return attemptRows[code]?.priceKind === 'intraday'
    })
  )

  // Step 2: 0 quoted holdings
  if (valuation.quotedCount === 0) {
    if (isPreCloseTrading) return APP_TOAST_MESSAGES.priceSyncBeforeCloseNoPrices
    return targetMd
      ? APP_TOAST_MESSAGES.priceSyncCloseUnavailableNoPrices(targetMd)
      : APP_TOAST_MESSAGES.priceSyncFailedKeepCache
  }

  // Step 3: intraday
  if (valuation.isIntraday || activeAttemptHasIntraday) {
    return APP_TOAST_MESSAGES.priceSyncBeforeCloseWithIntradayDate(dayMd || targetMd)
  }

  // Step 4: missing some holdings
  if (valuation.leftOutCount > 0) {
    return APP_TOAST_MESSAGES.priceSyncMissingCloseStillUnavailable(
      dayMd || targetMd,
      valuation.leftOutCount,
      valuation.quotableCount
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
