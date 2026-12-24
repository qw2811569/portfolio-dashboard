// @ts-check
import { useEffect, useState } from 'react'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { toNullableNumber } from '../lib/numericUtils.js'

/**
 * @typedef {object} FiftyTwoWeekRange
 * @property {number | null} low — lowest price over the trailing window
 * @property {number | null} high — highest price over the trailing window
 * @property {string | null} fromDate — earliest date observed in YYYY-MM-DD
 * @property {string | null} toDate — latest date observed in YYYY-MM-DD
 * @property {number} sampleCount — number of trading rows used
 * @property {'high-low' | 'close-only'} basis — extrema source used for the range
 * @property {string | null} label — explicit degraded-basis label for the UI
 * @property {Record<string, number>} [closeByDate] — per-date close prices for valuation-date anchoring
 */

/**
 * @typedef {object} Hook52wState
 * @property {'idle' | 'loading' | 'ready' | 'error'} status
 * @property {string} code
 * @property {FiftyTwoWeekRange | null} range
 * @property {Error | null} error
 */

const rangeCache = new Map()
// Per-code in-flight promise dedup so rapid open/close/reopen of the same
// drawer never spawns concurrent /api/finmind fetches (Qwen R1 fuzzing).
const inflightByCode = new Map()
// 365 calendar days covers a full 52 trading weeks (≈252 trading rows).
// Codex R1: `/api/finmind?days=` is treated as calendar days, not trading
// rows, so 260 calendar days only yielded ~180 trading rows.
const REQUEST_CALENDAR_DAYS = 365
// Codex R2: shared timeout/abort so a never-settling fetch (network hang,
// SSE-style stuck connection) cannot pin `inflightByCode` forever. After
// the timeout fires, the in-flight entry is dropped and the next mount
// can issue a fresh request.
const REQUEST_TIMEOUT_MS = 15_000

/**
 * Returns today's date in Asia/Taipei as YYYY-MM-DD.
 */
function todayIsoTPE() {
  // Intl gives us the calendar date in Asia/Taipei regardless of host TZ.
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  return formatter.format(new Date())
}

/**
 * Subtract `days` calendar days from `yyyymmdd` and return YYYY-MM-DD.
 * @param {string} yyyymmdd
 * @param {number} days
 */
function shiftIsoBackByDays(yyyymmdd, days) {
  const date = new Date(`${yyyymmdd}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - days)
  return date.toISOString().slice(0, 10)
}

/**
 * Codex R1: `/api/finmind` normalizes FinMind raw `max`/`min` into `high`/`low`
 * (see api/finmind.js:340-341). Read those normalized fields first, fall back
 * to closes only if a non-standard adapter response is encountered.
 *
 * @param {Array<{ close?: number | string | null, high?: number | string | null, low?: number | string | null, max?: number | string | null, min?: number | string | null, date?: string }>} rows
 * @returns {FiftyTwoWeekRange | null}
 */
function computeRangeFromRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null
  let low = Number.POSITIVE_INFINITY
  let high = Number.NEGATIVE_INFINITY
  let fromDate = null
  let toDate = null
  let count = 0
  let hasHighLow = false
  let hasClose = false
  /** @type {Record<string, number>} */
  const closeByDate = {}
  for (const row of rows) {
    const dailyHigh = toNullableNumber(row?.high ?? row?.max)
    const dailyLow = toNullableNumber(row?.low ?? row?.min)
    const close = toNullableNumber(row?.close)
    let touched = false
    if (dailyHigh != null && dailyHigh > 0) {
      if (dailyHigh > high) high = dailyHigh
      hasHighLow = true
      touched = true
    }
    if (dailyLow != null && dailyLow > 0) {
      if (dailyLow < low) low = dailyLow
      hasHighLow = true
      touched = true
    }
    if (close != null && close > 0) {
      if (close < low) low = close
      if (close > high) high = close
      hasClose = true
      touched = true
    }
    if (touched) count += 1
    const date = typeof row?.date === 'string' ? row.date.slice(0, 10) : null
    if (date) {
      if (fromDate == null || date < fromDate) fromDate = date
      if (toDate == null || date > toDate) toDate = date
      if (close != null && close > 0) closeByDate[date] = close
    }
  }
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null
  const closeOnly = hasClose && !hasHighLow
  return {
    low,
    high,
    fromDate,
    toDate,
    sampleCount: count,
    basis: closeOnly ? 'close-only' : 'high-low',
    label: closeOnly ? '52週收盤區間' : null,
    closeByDate,
  }
}

/**
 * Trailing-window 52-week price range for a single stock code.
 *
 * Sends explicit `start_date`/`end_date` (Codex R1) so the Wave 6.1 day-cache
 * gating (`isDayCacheEligibleDataset(dataset) && startDate && endDate` in
 * api/finmind.js:972) actually routes us to the stitched day-cache instead of
 * falling back to legacy/upstream.
 *
 * Per-code in-flight Promise dedup (Qwen R1) prevents concurrent open/close
 * cycles from spawning duplicate fetches.
 *
 * @param {string | null | undefined} code
 * @returns {Hook52wState}
 */
export function useHolding52wRange(code) {
  const normalizedCode = String(code || '').trim()
  const cached = normalizedCode ? rangeCache.get(normalizedCode) : null
  const [resolved, setResolved] = useState(
    /** @returns {Hook52wState} */
    () => ({
      status: 'idle',
      code: '',
      range: null,
      error: null,
    })
  )

  useEffect(() => {
    if (!normalizedCode) return undefined
    if (cached) return undefined

    let active = true

    let inflight = inflightByCode.get(normalizedCode)
    if (!inflight) {
      const endDate = todayIsoTPE()
      const startDate = shiftIsoBackByDays(endDate, REQUEST_CALENDAR_DAYS)
      const params = new URLSearchParams({
        dataset: 'price',
        code: normalizedCode,
        start_date: startDate,
        end_date: endDate,
        cache_ok: '1',
      })
      const url = `${API_ENDPOINTS.FINMIND}?${params.toString()}`
      // Codex R2: shared abort+timeout for the in-flight fetch so a hung
      // request cannot pin the in-flight map forever.
      const sharedController = new AbortController()
      const timeoutId = setTimeout(() => {
        sharedController.abort()
      }, REQUEST_TIMEOUT_MS)
      inflight = fetch(url, { cache: 'no-store', signal: sharedController.signal })
        .then(async (response) => {
          // Codex R2: 304 Not Modified — treat as ready with cached body
          // semantics (no new rows) rather than throwing.
          if (response.status === 304) {
            return /** @type {const} */ ({ ok: true, range: null })
          }
          if (!response.ok) {
            throw Object.assign(new Error(`price fetch failed (${response.status})`), {
              status: response.status,
            })
          }
          const payload = await response.json()
          const rows = Array.isArray(payload?.data) ? payload.data : []
          const range = computeRangeFromRows(rows)
          if (range) rangeCache.set(normalizedCode, range)
          return /** @type {const} */ ({ ok: true, range })
        })
        .catch((error) => {
          return /** @type {const} */ ({ ok: false, error: /** @type {Error} */ (error) })
        })
        .finally(() => {
          clearTimeout(timeoutId)
          inflightByCode.delete(normalizedCode)
        })
      inflightByCode.set(normalizedCode, inflight)
    }

    inflight.then((outcome) => {
      if (!active) return
      if (outcome.ok) {
        setResolved({
          status: 'ready',
          code: normalizedCode,
          range: outcome.range,
          error: null,
        })
      } else {
        setResolved({
          status: 'error',
          code: normalizedCode,
          range: null,
          error: outcome.error,
        })
      }
    })

    return () => {
      active = false
    }
  }, [normalizedCode, cached])

  if (!normalizedCode) {
    return { status: 'idle', code: '', range: null, error: null }
  }
  if (cached) {
    return { status: 'ready', code: normalizedCode, range: cached, error: null }
  }
  if (resolved.code !== normalizedCode) {
    return { status: 'loading', code: normalizedCode, range: null, error: null }
  }
  return resolved
}

export function __resetHolding52wRangeCacheForTests() {
  rangeCache.clear()
  inflightByCode.clear()
}

export default useHolding52wRange
