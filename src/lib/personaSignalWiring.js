// @ts-check

import { fetchAdjustedPriceHistory as defaultFetchAdjustedPriceHistory } from './dataAdapters/finmindAdapter.js'
import { parseFlexibleDate } from './dateUtils.js'
import { getEventStockCodes } from './eventUtils.js'
import { toNullableNumber } from './numericUtils.js'

export const PERSONA_MA_LOOKBACK_DAYS = 90
export const PERSONA_MA_REQUIRED_CLOSE_COUNT = 60
export const PERSONA_MA_MAX_PREFETCH_CODES = 4

const ONE_DAY_MS = 24 * 60 * 60 * 1000

/**
 * @typedef {{ tier?: string }} ReliabilityLike
 * @typedef {(code: string) => ReliabilityLike | null | undefined} GetReliability
 * @typedef {(code: string, days?: number) => Promise<any[]>} FetchAdjustedPriceHistory
 */

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeCode(value) {
  return String(value || '').trim()
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeAsOfDate(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''

  const compactMatch = raw.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (compactMatch) return `${compactMatch[1]}-${compactMatch[2]}-${compactMatch[3]}`

  return raw.replace(/\//g, '-')
}

/**
 * @param {Date} date
 * @returns {number}
 */
function toUtcDayMs(date) {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
}

/**
 * @param {any} row
 * @returns {number | null}
 */
function getRawClose(row) {
  return toNullableNumber(
    row?.close ?? row?.close_price ?? row?.closingPrice ?? row?.Closing_Price ?? row?.Close
  )
}

/**
 * @param {any} row
 * @param {number} index
 * @returns {{ close: number, time: number | null, index: number } | null}
 */
export function normalizeCloseRow(row, index) {
  const close = getRawClose(row)
  if (close == null || close <= 0) return null
  const parsedDate = parseFlexibleDate(row?.date || row?.tradingDate || row?.marketDate)
  return {
    close,
    time: parsedDate ? toUtcDayMs(parsedDate) : null,
    index,
  }
}

/**
 * @param {number[]} values
 * @returns {number}
 */
function average(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

/**
 * Selects only high-tier quick-scan candidates for persona MA prefetch.
 *
 * @param {any[]} dossiers
 * @param {GetReliability} getReliability
 * @param {{ limit?: number }} [options]
 * @returns {string[]}
 */
export function selectHighTierPersonaMAPrefetchCodes(
  dossiers = [],
  getReliability,
  { limit = PERSONA_MA_MAX_PREFETCH_CODES } = {}
) {
  const codes = []
  const seen = new Set()

  for (const dossier of Array.isArray(dossiers) ? dossiers : []) {
    const code = normalizeCode(dossier?.code)
    if (!code || seen.has(code)) continue
    const reliability = typeof getReliability === 'function' ? getReliability(code) : null
    if (reliability?.tier !== 'high') continue
    seen.add(code)
    codes.push(code)
    if (codes.length >= limit) break
  }

  return codes
}

/**
 * @param {string[]} codes
 * @param {{
 *   days?: number,
 *   fetchAdjustedPriceHistory?: FetchAdjustedPriceHistory,
 *   fetchPriceHistory?: FetchAdjustedPriceHistory,
 *   limit?: number,
 * }} [options]
 * @returns {Promise<Map<string, any[]>>}
 */
export async function prefetchPersonaMAPriceHistory(
  codes = [],
  {
    days = PERSONA_MA_LOOKBACK_DAYS,
    fetchAdjustedPriceHistory,
    fetchPriceHistory,
    limit = PERSONA_MA_MAX_PREFETCH_CODES,
  } = {}
) {
  const fetchHistory =
    fetchAdjustedPriceHistory || fetchPriceHistory || defaultFetchAdjustedPriceHistory
  const uniqueCodes = []
  const seen = new Set()
  for (const rawCode of Array.isArray(codes) ? codes : []) {
    const code = normalizeCode(rawCode)
    if (!code || seen.has(code)) continue
    seen.add(code)
    uniqueCodes.push(code)
    if (uniqueCodes.length >= limit) break
  }

  const settled = await Promise.allSettled(uniqueCodes.map((code) => fetchHistory(code, days)))
  const result = new Map()

  settled.forEach((entry, index) => {
    if (entry.status !== 'fulfilled' || !Array.isArray(entry.value)) return
    result.set(uniqueCodes[index], entry.value)
  })

  return result
}

/**
 * @param {any[]} priceHistory
 * @param {unknown} currentPrice
 * @returns {{ ma20?: number, ma60?: number, priceVsMA20?: number }}
 */
export function buildAdjustedCloseMASignals(priceHistory = [], currentPrice) {
  const price = toNullableNumber(currentPrice)
  if (price == null || price <= 0) return {}

  const closes = (Array.isArray(priceHistory) ? priceHistory : [])
    .map(normalizeCloseRow)
    .filter(Boolean)
    .sort((a, b) => {
      if (a.time != null && b.time != null && a.time !== b.time) return a.time - b.time
      if (a.time == null && b.time != null) return 1
      if (a.time != null && b.time == null) return -1
      return a.index - b.index
    })
    .map((row) => row.close)

  if (closes.length < PERSONA_MA_REQUIRED_CLOSE_COUNT) return {}

  const latest60 = closes.slice(-PERSONA_MA_REQUIRED_CLOSE_COUNT)
  const latest20 = latest60.slice(-20)
  const ma20 = average(latest20)
  const ma60 = average(latest60)

  return {
    ma20,
    ma60,
    priceVsMA20: price - ma20,
  }
}

export const buildRawCloseMASignals = buildAdjustedCloseMASignals

/**
 * @param {{
 *   code?: string,
 *   pendingEvents?: any[],
 *   today?: string,
 * }} options
 * @returns {number | undefined}
 */
export function resolveDaysToTrackedEvent({ code = '', pendingEvents = [], today = '' } = {}) {
  const normalizedCode = normalizeCode(code)
  const todayDate = parseFlexibleDate(today)
  if (!normalizedCode || !todayDate) return undefined

  const todayMs = toUtcDayMs(todayDate)
  let nearestDays

  for (const event of Array.isArray(pendingEvents) ? pendingEvents : []) {
    const codes = getEventStockCodes(event).map((item) => normalizeCode(item))
    if (!codes.includes(normalizedCode)) continue

    const eventDate = parseFlexibleDate(
      event?.eventDate || event?.date || event?.trackingStart || event?.startDate
    )
    if (!eventDate) continue

    const days = Math.floor((toUtcDayMs(eventDate) - todayMs) / ONE_DAY_MS)
    if (days < 0) continue
    if (nearestDays == null || days < nearestDays) {
      nearestDays = days
    }
  }

  return nearestDays
}

/**
 * @param {{
 *   code?: string,
 *   price?: unknown,
 *   priceHistory?: any[],
 *   pendingEvents?: any[],
 *   today?: string,
 * }} options
 * @returns {{
 *   ma20?: number,
 *   ma60?: number,
 *   priceVsMA20?: number,
 *   daysToEvent?: number,
 *   asOfDate?: string,
 * }}
 */
export function buildPersonaMarketSignals({
  code = '',
  price,
  priceHistory = [],
  pendingEvents = [],
  today = '',
} = {}) {
  const maSignals = buildAdjustedCloseMASignals(priceHistory, price)
  const daysToEvent = resolveDaysToTrackedEvent({ code, pendingEvents, today })
  const asOfDate = normalizeAsOfDate(today)

  return {
    ...maSignals,
    ...(daysToEvent == null ? {} : { daysToEvent }),
    ...(asOfDate ? { asOfDate } : {}),
  }
}
