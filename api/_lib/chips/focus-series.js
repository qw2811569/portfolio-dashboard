// @ts-check

/**
 * §3 chip-focus server-side infra (W0). The W1 builder (cards + narrative) lands
 * on top of this; W0 ships the two pieces W1 can't move on:
 *
 *   1. `fetchChipPriceSeries` — a SERVER-SIDE price-series fetch via the governed
 *      `queryFinMindDataset`. The route helper `fetchPriceHistory` proxies through
 *      `/api/finmind` and is unreachable from the cron's Node runtime (Codex R26
 *      B1); the podcast cron already uses this same `queryFinMindDataset` path
 *      (`scripts/lib/podcast-finmind-fetcher.mjs:688`).
 *   2. `assertFocusSeriesPayload` / `assertFocusCardSchema` — shape validators so
 *      the cron writes a valid `focusSeriesByPortfolio` or writes null, never a
 *      half-formed card (Codex R26 Missed-1). Defining the schema here lets W1's
 *      narrative/UI tests depend on stable field names.
 */

import { queryFinMindDataset } from '../finmind-governor.js'
import { FINMIND_MAINTENANCE_CODE, isFinMindMaintenanceError } from '../finmind-maintenance.js'

/** Coerce to a finite number or null. */
function numOrNull(v) {
  if (v == null) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * Classify a price-fetch failure so callers can be HONEST about why data is
 * missing (Qwen R39 blocker: `[]` must not conflate「rate-limited」with
 * 「genuinely no data」— the UI would claim "no divergence" during an outage).
 * @param {any} error
 * @returns {'rate_limited' | 'timeout' | 'fetch_failed'}
 */
function classifyPriceFetchError(error) {
  // PD-8: the Sunday 00:00–07:00 (Asia/Taipei) refusal is its own reason, not a fetch failure / timeout
  if (isFinMindMaintenanceError(error)) return FINMIND_MAINTENANCE_CODE
  // FinMind's REAL quota path (Codex R40 probe): FinMindApiError with
  // status:402, code:'rate_limited', message:'requests reached upper limit'
  // (api/_lib/finmind-governor.js:237-240, 284-287). Check the structured
  // fields FIRST, then status codes, then text patterns.
  if (String(error?.code || '') === 'rate_limited') return 'rate_limited'
  const status = Number(error?.status)
  if (status === 429 || status === 402) return 'rate_limited'
  const text = String(error?.name || '') + ' ' + String(error?.message || '')
  if (/abort|timeout|timed out/i.test(text)) return 'timeout'
  if (/rate.?limit|quota|upper limit|429/i.test(text)) return 'rate_limited'
  return 'fetch_failed'
}

// Helper-level singleflight + short-TTL cache keyed `code|start|end` (Qwen R39
// blocker: portfolios share codes; without this, every portfolio's focus pass
// re-fetches the same series — quota burn + budget risk). Mirrors the proven
// T86 / MI_MARGN pattern, including the stale-promise identity guard.
const PRICE_SERIES_TTL_MS = 300_000 // 5 min — one cron focus pass, not staleness-bearing
/** @type {Map<string, Promise<{ rows: Array<{date:string, close:number}>, error: string | null }>>} */
const inFlightPrice = new Map()
/** @type {Map<string, { value: { rows: Array<{date:string, close:number}>, error: string | null }, expiresAt: number }>} */
const priceCache = new Map()
let priceClockNow = () => Date.now()

/** Test-only reset of the price-series singleflight + cache. */
export function _resetChipPriceSeriesCacheForTest() {
  inFlightPrice.clear()
  priceCache.clear()
}

/** Test-only clock injection. Pass null to restore Date.now. */
export function _setChipPriceSeriesClockForTest(fn) {
  priceClockNow = fn || (() => Date.now())
}

export const _PRICE_SERIES_TTL_MS_FOR_TEST = PRICE_SERIES_TTL_MS

/**
 * Server-side daily price series for one stock, ascending by date, finite close
 * only. Returns `{ rows, error }` — `error` is null on success (even when rows
 * are legitimately empty) and a CLASSIFIED reason on failure, so callers can
 * distinguish「no data」from「couldn't fetch」(honesty contract). Failed fetches
 * are NOT cached (the next caller retries). `query` is injectable for tests.
 *
 * @param {string} code
 * @param {{ startDate?: string, endDate?: string, query?: typeof queryFinMindDataset, timeoutMs?: number }} [options]
 * @returns {Promise<{ rows: Array<{ date: string, close: number }>, error: string | null }>}
 */
export async function fetchChipPriceSeries(code, options = {}) {
  const query = options.query || queryFinMindDataset
  const stock = String(code || '').trim()
  if (!stock) return { rows: [], error: null }

  const key = `${stock}|${options.startDate || ''}|${options.endDate || ''}`
  const cached = priceCache.get(key)
  if (cached && cached.expiresAt > priceClockNow()) return cached.value
  const existing = inFlightPrice.get(key)
  if (existing) return existing

  let promise
  promise = (async () => {
    try {
      const raw = await query('price', {
        code: stock,
        startDate: options.startDate || '',
        endDate: options.endDate || '',
        ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
      })
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : []
      const rows = list
        .filter((r) => r && typeof (r.date || r.Date) === 'string')
        .map((r) => ({
          date: String(r.date || r.Date),
          close: numOrNull(r.close ?? r.Close ?? r.closing_price),
        }))
        .filter((r) => r.close != null)
        .sort((a, b) => a.date.localeCompare(b.date))
      const value = { rows, error: null }
      priceCache.set(key, { value, expiresAt: priceClockNow() + PRICE_SERIES_TTL_MS })
      return value
    } catch (error) {
      // Honest degraded value; NOT cached so a transient failure can recover.
      return { rows: [], error: classifyPriceFetchError(error) }
    }
  })()
  inFlightPrice.set(key, promise)
  // PD-8 R2: clean up AFTER the entry exists. With the old in-body `finally`, a query that rejected
  // synchronously ran the cleanup before `set`, leaving a settled promise in the map for this key until the
  // process restarted (the same key kept answering finmind_maintenance after 07:00).
  void promise.finally(() => {
    if (inFlightPrice.get(key) === promise) inFlightPrice.delete(key)
  })
  return promise
}

const TONES = new Set(['warn', 'good'])

/**
 * Validate one §3 focus card before it ships in a snapshot. Throws on violation
 * so a malformed card never silently renders (Codex R26 Missed-1). Checks the
 * INVARIANTS the UI + honesty contract rely on, not every optional field.
 *
 * @param {any} card
 * @param {{ points?: number }} [opts]
 */
export function assertFocusCardSchema(card, opts = {}) {
  const points = opts.points ?? 10
  const where = `[focus-card ${card?.code ?? '?'}]`
  if (!card || typeof card !== 'object') throw new Error(`${where} card must be an object`)
  if (typeof card.code !== 'string' || !card.code) throw new Error(`${where} code required`)
  if (!TONES.has(card.tone)) throw new Error(`${where} tone must be 'warn'|'good'`)
  if (typeof card.headline !== 'string' || !card.headline)
    throw new Error(`${where} headline required`)
  if (typeof card.chartLabel !== 'string' || !card.chartLabel)
    throw new Error(`${where} chartLabel required (honest chips source)`)
  // Qwen R46 #3: the label must declare its cadence —「大戶持股（週）」vs
  //「法人累計買賣超（日）」are different truths; an undated label hides which.
  if (!/[日週]/.test(card.chartLabel))
    throw new Error(`${where} chartLabel must state cadence（日/週）`)
  for (const key of ['price', 'chips']) {
    const arr = card[key]
    if (!Array.isArray(arr) || arr.length !== points)
      throw new Error(`${where} ${key} must be a ${points}-point array`)
    if (!arr.every((n) => Number.isFinite(n)))
      throw new Error(`${where} ${key} must be all finite numbers`)
  }
  // metricRefs ties every narrative number back to a raw metric (honesty ledger).
  if (!Array.isArray(card.metricRefs)) throw new Error(`${where} metricRefs[] required`)
  return true
}

/**
 * Validate a per-portfolio focusSeries payload (the value stored at
 * `snapshot.focusSeriesByPortfolio[portfolioId]`). Throws on violation; the cron
 * catches and writes null + a provenance reason instead of a corrupt section.
 *
 * @param {any} payload
 * @param {{ points?: number }} [opts]
 */
export function assertFocusSeriesPayload(payload, opts = {}) {
  if (!payload || typeof payload !== 'object')
    throw new Error('[focus-series] payload must be an object')
  if (payload.version !== 1) throw new Error('[focus-series] version must be 1')
  if (typeof payload.generatedAt !== 'string')
    throw new Error('[focus-series] generatedAt (ISO) required')
  const scope = payload.scope
  if (!scope || scope.type !== 'portfolio' || typeof scope.portfolioId !== 'string')
    throw new Error('[focus-series] scope.{type:portfolio, portfolioId} required (no global serve)')
  if (!Array.isArray(payload.cards)) throw new Error('[focus-series] cards[] required')
  for (const card of payload.cards) assertFocusCardSchema(card, opts)
  if (!payload.provenance || typeof payload.provenance.source !== 'string')
    throw new Error('[focus-series] provenance.source required')
  // HONESTY (Qwen R39): an empty cards list MUST say why — "scanned and found
  // no divergence" and "couldn't fetch the data" are different truths, and the
  // UI renders them differently (empty-state vs labeled fallback).
  if (payload.cards.length === 0) {
    const reason = payload.provenance?.coverage?.reason ?? payload.provenance?.reason
    if (typeof reason !== 'string' || !reason)
      throw new Error('[focus-series] cards:[] requires provenance.(coverage.)reason')
  }
  return true
}
