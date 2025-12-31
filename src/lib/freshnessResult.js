// @ts-check

import { computeTradingDayLag, isMarketDateFallback } from './market.js'

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/**
 * @template T
 * @typedef {{
 *   data: T | null,
 *   resolvedTradingDay: string | null,
 *   isFallback: boolean,
 *   tradingDayLag: number,
 *   emptyReason: string | null,
 *   source: string | null,
 *   staleReportTradingDay: string | null,
 *   staleReportTradingDayLag: number | null,
 * }} FreshnessResult
 */

/**
 * @param {unknown} value
 * @returns {Date | null}
 */
function parseIsoDateUtc(value) {
  const normalized = String(value || '').trim()
  if (!ISO_DATE_PATTERN.test(normalized)) return null

  const [year, month, day] = normalized.split('-').map(Number)
  if (!year || !month || !day) return null

  return new Date(Date.UTC(year, month - 1, day))
}

/**
 * @param {Date} value
 * @returns {string}
 */
function formatIsoDateUtc(value) {
  return value.toISOString().slice(0, 10)
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function normalizeMaxBack(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw new RangeError('[freshness-result] maxBack must be a non-negative number')
  }
  return Math.trunc(numeric)
}

/**
 * @param {unknown} value
 * @returns {value is Promise<unknown>}
 */
function isThenable(value) {
  return Boolean(value && typeof value === 'object' && typeof value.then === 'function')
}

/**
 * @param {unknown} caught
 * @param {string[]} scannedDates
 * @returns {Error}
 */
function annotateReadError(caught, scannedDates) {
  const error =
    caught instanceof Error ? caught : new Error(String(caught || 'snapshot read failed'))
  return Object.assign(error, { scannedDates: [...scannedDates] })
}

/**
 * @template T
 * @param {{
 *   data: T | null | undefined,
 *   resolvedTradingDay?: string | null,
 *   serverToday?: string | null,
 *   source?: string | null,
 *   emptyReason?: string | null,
 *   staleReportTradingDay?: string | null,
 *   staleReportTradingDayLag?: number | null,
 * }} params
 * @returns {FreshnessResult<T>}
 */
export function buildFreshnessResult({
  data,
  resolvedTradingDay,
  serverToday,
  source = null,
  emptyReason = null,
  staleReportTradingDay = null,
  staleReportTradingDayLag = null,
}) {
  const resolved = String(resolvedTradingDay || '').trim() || null
  const serverDate = String(serverToday || '').trim() || null
  const normalizedSource = String(source || '').trim() || null

  if (data == null) {
    const normalizedEmptyReason = String(emptyReason || '').trim()
    if (!normalizedEmptyReason) {
      throw new TypeError('[freshness-result] emptyReason is required when data is null')
    }
    const carriesStaleReportMetadata = normalizedEmptyReason === 'stale-report'
    const normalizedStaleReportTradingDay = carriesStaleReportMetadata
      ? String(staleReportTradingDay || '').trim() || null
      : null
    const numericStaleReportTradingDayLag =
      staleReportTradingDayLag == null || String(staleReportTradingDayLag).trim() === ''
        ? Number.NaN
        : Number(staleReportTradingDayLag)
    const normalizedStaleReportTradingDayLag =
      carriesStaleReportMetadata && Number.isFinite(numericStaleReportTradingDayLag)
        ? numericStaleReportTradingDayLag
        : null
    return {
      data: null,
      resolvedTradingDay: resolved,
      isFallback: false,
      // No snapshot resolved → not a fallback, so zero lag (keeps lag>=1 iff isFallback).
      tradingDayLag: 0,
      emptyReason: normalizedEmptyReason,
      source: normalizedSource,
      staleReportTradingDay: normalizedStaleReportTradingDay,
      staleReportTradingDayLag: normalizedStaleReportTradingDayLag,
    }
  }

  return {
    data,
    resolvedTradingDay: resolved,
    isFallback: isMarketDateFallback(resolved, serverDate),
    // G3 (dogfood F3/F8): additive display metadata — HOW many trading days behind, so a label
    // can say「資料停在 N 個交易日前」instead of always「停在前一交易日」. Derived from the same
    // (resolved, serverDate) pair; by design lag>=1 iff isFallback, so it never changes the
    // fallback determination (that stays with isMarketDateFallback).
    tradingDayLag: computeTradingDayLag(resolved, serverDate),
    emptyReason: null,
    source: normalizedSource,
    staleReportTradingDay: null,
    staleReportTradingDayLag: null,
  }
}

/**
 * Read the latest available client-side snapshot at or before `endDate`.
 *
 * This intentionally walks snapshot existence, not a trading calendar. It is
 * for route/runtime read boundaries; React components should receive the
 * resolved result instead of launching their own walk-back loops.
 *
 * @template T
 * @param {(dateStr: string) => T | null | undefined | Promise<T | null | undefined>} readFn
 * @param {string} endDate YYYY-MM-DD
 * @param {{ maxBack?: number }} [options]
 * @returns {{
 *   data: T | null,
 *   resolvedTradingDay: string | null,
 *   isFallback: boolean,
 *   scannedDates: string[],
 * } | Promise<{
 *   data: T | null,
 *   resolvedTradingDay: string | null,
 *   isFallback: boolean,
 *   scannedDates: string[],
 * }>}
 */
export function resolveLatestAvailableClient(readFn, endDate, { maxBack = 16 } = {}) {
  if (typeof readFn !== 'function') {
    throw new TypeError('[freshness-result] readFn must be a function')
  }

  const requestedDate = String(endDate || '').trim()
  const base = parseIsoDateUtc(requestedDate)
  if (!base) {
    return {
      data: null,
      resolvedTradingDay: null,
      isFallback: false,
      scannedDates: [],
    }
  }

  const limit = normalizeMaxBack(maxBack)
  const scannedDates = []

  const found = /** @param {T} snapshot @param {string} dateStr */ (snapshot, dateStr) => ({
    data: snapshot,
    resolvedTradingDay: dateStr,
    isFallback: dateStr !== requestedDate,
    scannedDates,
  })
  const empty = () => ({
    data: null,
    resolvedTradingDay: null,
    isFallback: false,
    scannedDates,
  })

  /**
   * @param {number} startBack
   * @returns {{
   *   data: T | null,
   *   resolvedTradingDay: string | null,
   *   isFallback: boolean,
   *   scannedDates: string[],
   * } | Promise<{
   *   data: T | null,
   *   resolvedTradingDay: string | null,
   *   isFallback: boolean,
   *   scannedDates: string[],
   * }>}
   */
  function walkFrom(startBack) {
    for (let back = startBack; back <= limit; back += 1) {
      const day = new Date(base.getTime())
      day.setUTCDate(day.getUTCDate() - back)
      const dateStr = formatIsoDateUtc(day)
      scannedDates.push(dateStr)

      let snapshot
      try {
        snapshot = readFn(dateStr)
      } catch (caught) {
        throw annotateReadError(caught, scannedDates)
      }

      if (isThenable(snapshot)) {
        return snapshot
          .then((resolvedSnapshot) => {
            if (resolvedSnapshot != null) return found(/** @type {T} */ (resolvedSnapshot), dateStr)
            return walkFrom(back + 1)
          })
          .catch((caught) => {
            throw annotateReadError(caught, scannedDates)
          })
      }

      if (snapshot != null) return found(/** @type {T} */ (snapshot), dateStr)
    }

    return empty()
  }

  return walkFrom(0)
}
