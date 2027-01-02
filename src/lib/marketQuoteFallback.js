// @ts-check

import { API_ENDPOINTS } from './apiEndpoints.js'
import { normalizeTradingDayKey } from './datetime.js'
import { calculateChangePctFromPriceAndPrevClose } from './dayValuation.js'
import {
  buildTwseBatchQueries,
  extractPreviousSessionCloseFromTwsePayload,
  extractQuotesFromTwsePayload,
} from './marketSyncRuntime.js'

/**
 * @typedef {(input: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean, status?: number, json: () => Promise<any> }>} FetchImpl
 * @typedef {(item: unknown) => number | null} QuoteFieldExtractor
 * @typedef {{ price: number, yesterday: number | null, change: number, changePct: number, name?: string }} QuoteSnapshot
 * @typedef {Record<string, QuoteSnapshot>} QuoteMap
 * @typedef {{ quotes: QuoteMap, marketDate: string | null, priceRows?: Record<string, any> }} QuoteExtractResult
 * @typedef {(payload: unknown, options: { extractBestPrice: QuoteFieldExtractor, extractYesterday: QuoteFieldExtractor, includeEvidence?: boolean }) => QuoteExtractResult} QuoteExtractor
 * @typedef {(codes: unknown[] | ReadonlyArray<unknown>, batchSize?: number) => string[][]} BatchQueryBuilder
 * @typedef {(context: { error: unknown, batch: string[], batchIndex: number }) => void} BatchErrorHandler
 * @typedef {(context: { error: unknown, code: string }) => void} FinMindFallbackErrorHandler
 *
 * @typedef {{
 *   signal?: AbortSignal,
 *   includeEvidence?: boolean,
 *   timeoutMs?: number,
 *   logFailures?: boolean,
 *   fetchImpl?: FetchImpl,
 *   now?: Date | string | number | (() => Date | string | number),
 *   extractBestPrice?: QuoteFieldExtractor,
 *   extractYesterday?: QuoteFieldExtractor,
 *   onBatchError?: BatchErrorHandler,
 *   onFinMindFallbackError?: FinMindFallbackErrorHandler,
 *   buildTwseBatchQueriesImpl?: BatchQueryBuilder,
 *   extractQuotesFromTwsePayloadImpl?: QuoteExtractor,
 * }} MarketQuoteFallbackOptions
 *
 * @typedef {{
 *   priceRows?: Record<string, any>,
 *   quotes: QuoteMap,
 *   failedCodes: string[],
 *   marketDate: string | null,
 *   serverToday: string | null,
 * }} MarketQuoteFallbackResult
 */

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Format a Date as Asia/Taipei YYYY-MM-DD. FinMind fallback must align its
 * request window with the server-side TPE date snapshot, not UTC midnight.
 * @param {Date} when
 * @returns {string}
 */
function formatTaipeiYmd(when) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(when)
  const lookup = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${lookup.year}-${lookup.month}-${lookup.day}`
}

/**
 * @param {MarketQuoteFallbackOptions['now']} now
 * @returns {Date}
 */
function resolveNow(now) {
  const value = typeof now === 'function' ? now() : now
  const date = value instanceof Date ? value : value != null ? new Date(value) : new Date()
  return Number.isFinite(date.getTime()) ? date : new Date()
}

/**
 * @returns {FetchImpl}
 */
function getDefaultFetch() {
  return (input, init) => globalThis.fetch(input, init)
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function toPositiveNumber(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function toDateKey(value) {
  return String(value || '').slice(0, 10)
}

/**
 * @param {Iterable<unknown>} values
 * @returns {string | null}
 */
function latestNormalizedDate(values) {
  return (
    Array.from(values)
      .map((value) => normalizeTradingDayKey(toDateKey(value)))
      .filter(Boolean)
      .sort()
      .slice(-1)[0] || null
  )
}

/**
 * @param {string} endDate
 * @param {unknown} todayDate
 * @param {unknown} yesterdayDate
 * @returns {boolean}
 */
function isRecentTwoRowWindow(endDate, todayDate, yesterdayDate) {
  const nowMs = Date.parse(`${endDate}T00:00:00Z`)
  const todayMs = Date.parse(`${toDateKey(todayDate)}T00:00:00Z`)
  const ydayMs = Date.parse(`${toDateKey(yesterdayDate)}T00:00:00Z`)
  return (
    Number.isFinite(nowMs) &&
    Number.isFinite(todayMs) &&
    Number.isFinite(ydayMs) &&
    (nowMs - todayMs) / DAY_MS <= 5 &&
    (todayMs - ydayMs) / DAY_MS <= 5
  )
}

/**
 * Fetch TWSE quote batches and rescue degraded/missing quotes with the existing
 * sequential FinMind price fallback. State-free by design; callers own React
 * state, persistence, cold-start gating, and official-close overlays.
 *
 * @param {unknown[] | ReadonlyArray<unknown>} codes
 * @param {MarketQuoteFallbackOptions} [opts]
 * @returns {Promise<MarketQuoteFallbackResult>}
 */
export async function fetchMarketQuotesWithDegradedFallback(codes, opts = {}) {
  const {
    signal,
    includeEvidence = false,
    timeoutMs = 8000,
    logFailures = true,
    fetchImpl = getDefaultFetch(),
    now = new Date(),
    extractBestPrice = () => null,
    extractYesterday = () => null,
    onBatchError,
    onFinMindFallbackError,
    buildTwseBatchQueriesImpl = buildTwseBatchQueries,
    extractQuotesFromTwsePayloadImpl = extractQuotesFromTwsePayload,
  } = opts

  const normalizedCodes = buildTwseBatchQueriesImpl(codes).flat()
  if (normalizedCodes.length === 0) {
    return { quotes: {}, failedCodes: [], marketDate: null, serverToday: null }
  }

  /** @type {QuoteMap} */
  const quotes = {}
  const priceRows = {}
  const failedCodes = new Set()
  const observedMarketDates = new Set()
  const observedServerTodays = new Set()
  const degradedCodes = new Set()
  const batches = buildTwseBatchQueriesImpl(normalizedCodes)

  await Promise.all(
    batches.map(async (batch, batchIndex) => {
      const queries = batch.flatMap((code) => [`tse_${code}.tw`, `otc_${code}.tw`])
      const exCh = queries.join('|')
      const controller = new AbortController()
      const abort = () => controller.abort()
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
      const timer = setTimeout(abort, timeoutMs)

      try {
        const response = await fetchImpl(
          `${API_ENDPOINTS.TWSE}?ex_ch=${encodeURIComponent(exCh)}`,
          { signal: controller.signal }
        )
        const data = await response.json()
        if (!response.ok) {
          throw new Error(data?.detail || data?.error || `TWSE 請求失敗 (${response.status})`)
        }
        if (data?.degraded === true) {
          batch.forEach((code) => degradedCodes.add(code))
        }
        if (typeof data?.serverToday === 'string' && data.serverToday.trim()) {
          observedServerTodays.add(data.serverToday.trim())
        }
        const extracted = extractQuotesFromTwsePayloadImpl(data, {
          extractBestPrice,
          extractYesterday,
          includeEvidence,
        })
        Object.assign(quotes, extracted.quotes)
        Object.assign(priceRows, extracted.priceRows || {})
        if (extracted.marketDate) observedMarketDates.add(extracted.marketDate)
      } catch (error) {
        batch.forEach((code) => failedCodes.add(code))
        if (logFailures) onBatchError?.({ error, batch, batchIndex })
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
      }
    })
  )

  if (signal?.aborted) throw new DOMException('Price read aborted', 'AbortError')
  const tpeNow = resolveNow(now)
  const finmindEndDate = formatTaipeiYmd(tpeNow)
  const finmindStartDate = formatTaipeiYmd(new Date(tpeNow.getTime() - 14 * DAY_MS))
  const fallbackTargets = Array.from(degradedCodes).filter((code) => !quotes[code])
  const observedMarketDate = latestNormalizedDate(observedMarketDates)

  // Sequential per-code fallback preserves the old quota/gate pressure profile.
  for (const code of fallbackTargets) {
    const fbController = new AbortController()
    const abort = () => fbController.abort()
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    const fbTimer = setTimeout(abort, timeoutMs)
    try {
      const fbUrl =
        `${API_ENDPOINTS.FINMIND}?dataset=price` +
        `&code=${encodeURIComponent(code)}` +
        `&start_date=${finmindStartDate}` +
        `&end_date=${finmindEndDate}` +
        `&cache_ok=1`
      const fbRes = await fetchImpl(fbUrl, { signal: fbController.signal })
      if (!fbRes.ok) {
        failedCodes.add(code)
        continue
      }
      const fbData = await fbRes.json()
      const rows = Array.isArray(fbData?.data) ? fbData.data : []
      const sorted = rows
        .slice()
        .sort((a, b) => String(b?.date || '').localeCompare(String(a?.date || '')))
      const today = sorted[0]
      const yday = sorted[1]
      const price = toPositiveNumber(today?.close)
      const yPrice = toPositiveNumber(yday?.close)
      const fallbackDate = normalizeTradingDayKey(toDateKey(today?.date))
      // The shadow candidate keeps its own date even when the legacy anchor
      // rejects it. FinMind has no approved final-session attestation here.
      if (
        includeEvidence &&
        price &&
        fallbackDate &&
        isRecentTwoRowWindow(finmindEndDate, today?.date, yday?.date)
      ) {
        priceRows[code] = {
          code,
          price,
          asOf: fallbackDate,
          source: 'finmind-daily',
          priceKind: 'unverified',
          evidenceVersion: 'finmind:1',
        }
      }
      if (
        !price ||
        !yPrice ||
        !fallbackDate ||
        !observedMarketDate ||
        fallbackDate !== observedMarketDate ||
        !isRecentTwoRowWindow(finmindEndDate, today?.date, yday?.date)
      ) {
        failedCodes.add(code)
        continue
      }
      quotes[code] = {
        price,
        yesterday: yPrice,
        change: price - yPrice,
        changePct: calculateChangePctFromPriceAndPrevClose(price, yPrice),
      }
      if (today?.date) observedMarketDates.add(toDateKey(today.date))
    } catch (error) {
      failedCodes.add(code)
      if (logFailures) onFinMindFallbackError?.({ error, code })
    } finally {
      clearTimeout(fbTimer)
      signal?.removeEventListener('abort', abort)
    }
  }

  if (signal?.aborted) throw new DOMException('Price read aborted', 'AbortError')
  return {
    quotes,
    failedCodes: Array.from(failedCodes).filter((code) => !quotes[code]),
    marketDate: Array.from(observedMarketDates).sort().slice(-1)[0] || null,
    serverToday: Array.from(observedServerTodays).sort().slice(-1)[0] || null,
    ...(includeEvidence ? { priceRows } : {}),
  }
}

/**
 * Fetch prior completed session closes from `/api/twse` strictly for codes missing from
 * the official close snapshot (e.g. warrants). Uses `extractPreviousSessionCloseFromTwsePayload`
 * (3-case trading-day calendar rule; no intraday fallback; delta fields null). Non-abort errors
 * degrade cleanly so official stock closes are preserved.
 *
 * @param {string[]} codes
 * @param {string | null} targetSession
 * @param {{ timeoutMs?: number, signal?: AbortSignal | null, fetchImpl?: FetchImpl }} [opts]
 * @returns {Promise<Record<string, { price: number, yesterday: null, change: null, changePct: null, asOf: string, name?: string }>>}
 */
export async function fetchPreviousSessionCloseForUncovered(
  codes,
  targetSession,
  { timeoutMs = 8000, signal = null, fetchImpl = getDefaultFetch() } = {}
) {
  const normalizedTarget = normalizeTradingDayKey(targetSession)
  const batches = buildTwseBatchQueries(codes)
  if (!normalizedTarget || batches.length === 0) return {}

  const quotes = {}
  await Promise.all(
    batches.map(async (batch) => {
      const exCh = batch.flatMap((code) => [`tse_${code}.tw`, `otc_${code}.tw`]).join('|')
      const controller = new AbortController()
      const abort = () => controller.abort()
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
      const timer = setTimeout(abort, timeoutMs)
      try {
        const res = await fetchImpl(`${API_ENDPOINTS.TWSE}?ex_ch=${encodeURIComponent(exCh)}`, {
          signal: controller.signal,
        })
        if (!res.ok) return
        const data = await res.json()
        Object.assign(
          quotes,
          extractPreviousSessionCloseFromTwsePayload(data, {
            codes: batch,
            targetSession: normalizedTarget,
          })
        )
      } catch (error) {
        if (signal?.aborted) throw error
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
      }
    })
  )
  return quotes
}
