// @ts-check
import { useEffect, useState } from 'react'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { calculateChangePctFromPriceAndPrevClose } from '../lib/dayValuation.js'
import { toNullableNumber } from '../lib/numericUtils.js'

/**
 * Generalized day-over-day pct change fetcher for a single FinMind
 * `price` code. Extracted from `useTaiexProxyTodayPct` (a thin `'0050'`
 * wrapper, removed in PR-HPI-6, #1209) so peer-ranking (P5 #4) can fetch industry
 * benchmarks like `0052` via the same code-keyed cache.
 *
 * @typedef {object} BenchmarkPctState
 * @property {'idle' | 'loading' | 'ready' | 'error'} status
 * @property {number | null} pct
 * @property {string | null} latestDate
 * @property {string | null} previousDate
 * @property {string | null} code
 * @property {Error | null} error
 */

// Cache keyed by `${code}|${todayKeyTPE}` so a market-day rollover
// invalidates last-day's pct and a multi-code page (0050 + 0052) only
// fetches once per code per Taipei trading day.
const cache = /** @type {Map<string, BenchmarkPctState>} */ (new Map())
const inflight = /** @type {Map<string, Promise<BenchmarkPctState>>} */ (new Map())

// R2 (Codex R1 P1 cache TTL + UX P2 error caching):
// `ready` states cached for short TTL — after FinMind publishes today's
// close, the prior pre-publish stale value clears within 15min.
// `error` states cached for shorter TTL so a remount under quota
// exhaustion doesn't keep re-burning the same source.
const READY_TTL_MS = 15 * 60 * 1000
const ERROR_TTL_MS = 60 * 1000
const cacheStamps = /** @type {Map<string, number>} */ (new Map())
// #1429: consecutive-error count per cacheKey. Error TTL doubles with each
// consecutive error (60s, 120s, 240s, ...) capped at READY_TTL_MS, so a
// persistently failing /api/finmind is not re-hit every minute per code.
// Any `ready` resets the streak; a new Taipei day is a new cacheKey.
const errorStreaks = /** @type {Map<string, number>} */ (new Map())

// R2 (Codex R1 UX P1 #2 hung request): bound every fetch with a
// timeout so one hung `/api/finmind` request cannot leave every
// consumer of that code stuck behind a never-settling promise. 10s
// matches the existing day-cache gate's expected upper bound.
const FETCH_TIMEOUT_MS = 10_000

function errorTtlMs(streak) {
  const exponent = Math.min(Math.max(streak, 1) - 1, 10)
  return Math.min(ERROR_TTL_MS * 2 ** exponent, READY_TTL_MS)
}

function isFresh(cacheKey) {
  const stamp = cacheStamps.get(cacheKey)
  if (stamp == null) return false
  const ttl =
    cache.get(cacheKey)?.status === 'ready'
      ? READY_TTL_MS
      : errorTtlMs(errorStreaks.get(cacheKey) || 1)
  return Date.now() - stamp < ttl
}

function rememberCache(cacheKey, state) {
  if (state.status === 'error') {
    errorStreaks.set(cacheKey, (errorStreaks.get(cacheKey) || 0) + 1)
  } else {
    errorStreaks.delete(cacheKey)
  }
  cache.set(cacheKey, state)
  cacheStamps.set(cacheKey, Date.now())
}

function todayKeyTPE() {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  return formatter.format(new Date())
}

// Audit `feedback_day_cache_gate_requires_start_end_dates`: /api/finmind
// only routes through the Wave 6.1 day-cache when BOTH start_date AND
// end_date are present. `days=N` silently bypasses.
function shiftIsoBackByDays(iso, days) {
  const [year, month, day] = iso.split('-').map(Number)
  const d = new Date(Date.UTC(year, month - 1, day))
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

const EMPTY_STATE = /** @type {const} */ ({
  status: 'idle',
  pct: null,
  latestDate: null,
  previousDate: null,
  code: null,
  error: null,
})

/**
 * @param {string | null | undefined} code FinMind stock/ETF code.
 * @returns {BenchmarkPctState}
 */
export function useBenchmarkPct(code) {
  const safeCode = String(code || '').trim()
  const day = todayKeyTPE()
  const cacheKey = safeCode ? `${safeCode}|${day}` : ''
  // R2 (Codex R1 P1 cache TTL): only honor cache entries within TTL.
  // Stale entries are dropped so the effect re-fetches.
  const cached = cacheKey && isFresh(cacheKey) ? cache.get(cacheKey) : null

  const [state, setState] = useState(
    /** @returns {BenchmarkPctState} */
    () => cached || { ...EMPTY_STATE, code: safeCode || null }
  )

  useEffect(() => {
    if (!safeCode || cached) {
      // No code → nothing to fetch. Cached → state initializer already
      // captured it. Either way, skip without a synchronous setState
      // inside the effect body (react-hooks/set-state-in-effect).
      return undefined
    }
    let active = true

    let promise = inflight.get(cacheKey)
    if (!promise) {
      const endDate = day
      const startDate = shiftIsoBackByDays(endDate, 14)
      const params = new URLSearchParams({
        dataset: 'price',
        code: safeCode,
        start_date: startDate,
        end_date: endDate,
        cache_ok: '1',
      })
      // R2 (Codex UX P1 #2): bound fetch with AbortSignal.timeout so
      // a hung response can't leave the inflight promise dangling.
      // Modern Node + browsers support `AbortSignal.timeout`; fall back
      // to no signal if the helper isn't available (older runtimes).
      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(FETCH_TIMEOUT_MS)
          : undefined
      promise = fetch(`${API_ENDPOINTS.FINMIND}?${params.toString()}`, {
        cache: 'no-store',
        signal,
      })
        .then(async (response) => {
          if (!response.ok) {
            throw Object.assign(new Error(`${safeCode} fetch failed (${response.status})`), {
              status: response.status,
            })
          }
          return response.json()
        })
        .then(
          /** @returns {BenchmarkPctState} */
          (payload) => {
            const rows = Array.isArray(payload?.data) ? payload.data : []
            const sorted = [...rows]
              .filter((row) => toNullableNumber(row?.close) != null && row?.date)
              .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
            if (sorted.length < 2) {
              // R3 (Codex R2 sweep P2): `api/finmind.js` converts quota /
              // timeout / upstream-fail into HTTP 200 degraded payload
              // `{data: []}`, so we land here on quota exhaustion. Must
              // cache the error so remount within 60s doesn't re-burn
              // the same source. Pre-R3 only thrown errors went through
              // `.catch()` which cached; logical errors bypassed.
              const errorState = {
                status: /** @type {const} */ ('error'),
                pct: null,
                latestDate: sorted[0]?.date || null,
                previousDate: null,
                code: safeCode,
                error: new Error('Need at least 2 trading days for pct change'),
              }
              rememberCache(cacheKey, errorState)
              return errorState
            }
            const latest = Number(sorted[0].close)
            const previous = Number(sorted[1].close)
            if (previous <= 0) {
              const errorState = {
                status: /** @type {const} */ ('error'),
                pct: null,
                latestDate: sorted[0].date,
                previousDate: sorted[1].date,
                code: safeCode,
                error: new Error('previous close <= 0'),
              }
              rememberCache(cacheKey, errorState)
              return errorState
            }
            const pct = calculateChangePctFromPriceAndPrevClose(latest, previous)
            const result = {
              status: /** @type {const} */ ('ready'),
              pct,
              latestDate: sorted[0].date,
              previousDate: sorted[1].date,
              code: safeCode,
              error: null,
            }
            rememberCache(cacheKey, result)
            return result
          }
        )
        .catch(
          /** @returns {BenchmarkPctState} */
          (error) => {
            const errorState = {
              status: /** @type {const} */ ('error'),
              pct: null,
              latestDate: null,
              previousDate: null,
              code: safeCode,
              error: /** @type {Error} */ (error),
            }
            // R2 (Codex UX P2 #5): cache the error for a short TTL so
            // remount under quota exhaustion doesn't keep re-burning.
            rememberCache(cacheKey, errorState)
            return errorState
          }
        )
        .finally(() => {
          inflight.delete(cacheKey)
        })
      inflight.set(cacheKey, promise)
    }

    promise.then((outcome) => {
      if (!active) return
      setState(outcome)
    })

    return () => {
      active = false
    }
  }, [cacheKey, cached, day, safeCode])

  // Defensive: if the caller passes a null/empty code AFTER a prior
  // non-empty render, the in-memory `state` may still hold the prior
  // code's result. Always return EMPTY_STATE when there's nothing to
  // fetch (matches the "loading" semantics consumers expect).
  if (!safeCode) return { ...EMPTY_STATE, code: null }
  if (cached) return cached
  // R2 (Codex engineer P2): switching from one non-empty code to
  // another must NOT surface the prior code's ready state. Pre-R2
  // a 0052→0050 transition returned `{code:'0052', pct:20, status:'ready'}`
  // for the brief moment before the 0050 fetch resolved.
  if (state.code && state.code !== safeCode) {
    return { ...EMPTY_STATE, status: 'loading', code: safeCode }
  }
  return state
}

export default useBenchmarkPct
