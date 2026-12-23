// @ts-check
import { formatAsOfMonthDay, formatFallbackSuffix } from './asOfPresentation.js'
import { formatTaipeiMonthDayClock, normalizeTradingDayKey } from './datetime.js'
import { computeTradingDayLag } from './market.js'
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
