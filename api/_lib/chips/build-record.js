// @ts-check
import {
  chipsObservationCompletion,
  chipsUsedObservations,
} from '../../../src/lib/chipsCoreObservation.js'

/**
 * Shared chip-record builder — the single code path used by BOTH the
 * on-demand endpoint (`api/chips-overview.js`) and the daily collect cron
 * (`api/cron/collect-chips.js`). Extracted from chips-overview.js so the
 * cron pre-computes records identically to a live fetch.
 *
 * Per-stock: fetch 3 official sources (TWSE T86 法人 / TWSE 融資 / TDCC 大戶)
 * in parallel with a per-dataset timeout, aggregate (股→張, trailing windows),
 * then classify the verdict. Resilient to single-dataset failure.
 */

import { fetchInstitutionalFromOfficialSourceResult } from '../../../src/lib/dataAdapters/twseInstitutionalAdapter.js'
import { fetchMarginFromOfficialSourceResult } from '../../../src/lib/dataAdapters/twseMarginAdapter.js'
import { getTdccHoldingRowsForStock } from '../../../src/lib/dataAdapters/tdccLargeHolderAdapter.js'
import {
  aggregateInstitutionalNet,
  aggregateInstitutionalBreakdown,
  aggregateLatestForeignNet,
  aggregateMarginChangePct,
  aggregateLargeHolderDelta,
  institutionalWindowDates,
  latestRowDate,
  marginWindowDates,
} from './aggregate.js'
import { fetchChipPriceSeries } from './focus-series.js'
import { classifyChipSourceResult, failedChipSource } from '../../../src/lib/chipsSourceResult.js'
import {
  createChipsCoreDomain,
  chipsCoreDomainState,
  isChipsCoreDate,
} from '../../../src/lib/chipsCoreWinner.js'
import { isTradingDay } from '../../../src/lib/market.js'
import { hasCalendarCoverage } from '../../../src/lib/twse-holidays.js'
import {
  normalizeOfficialDate,
  resolveQueryDate,
} from '../../../src/lib/dataAdapters/twseOfficialUtils.js'
import { computeChipVerdict } from './verdict.js'

// On-demand endpoint timeout (a user is waiting).
export const FETCH_TIMEOUT_MS = 15_000
// Post-close cron timeout — no user waiting, so favour completeness: a slow
// margin range fetch on a high-volume stock (2330 ~9s standalone, more under
// the official-daily limiter) must not time out and drop the signal.
export const CRON_FETCH_TIMEOUT_MS = 30_000
// Chips always fetch bounded official date ranges under the daily limiter; the
// shared TWSE 1s retry spacing only serializes institutional vs margin here.
const CHIPS_OFFICIAL_RETRY_PROFILE = 'range'

// Canonical 5-trading-day chips window (法人 / 融資). Nine calendar days covers
// ordinary weeks unchanged; long holidays extend back to the 5th trading day.
export const CHIPS_WINDOW_CALENDAR_DAYS_BACK = 9
export const CHIPS_WINDOW_MIN_TRADING_DAYS = 5

// ROOT-B: the canonical price-sanity window — calendar days trailing the snapshot
// date. SINGLE source of truth: both the cron (collect-chips) and the live cache-miss
// path (chips-overview → buildHoldingChipRecord) resolve the SAME window from this, so
// the price-window delta (and therefore the 集中/觀察 verdict downgrade) can't drift.
export const PRICE_SANITY_CALENDAR_DAYS_BACK = 14
// Cron focus shares this exact price window (`code|start|end` cache key) and
// requires minPoints=6 aligned trading days (`evaluateFocusHolding`).
export const PRICE_SANITY_MIN_TRADING_DAYS = 6

// ROOT-B: the price-sanity fetch's OWN timeout, shared by both paths. Decoupled from
// the caller's chip-data timeoutMs — the cron passes CRON_FETCH_TIMEOUT_MS (30s) for
// slow margin ranges and the live path falls to FinMind's 8s default; between those a
// price fetch finishing in 8-30s would resolve for the cron (→ downgrade) but null for
// live (→ skip), drifting the verdict. Anchored to the standard fetch budget; the price
// fetch races chip data inside Promise.all, so this never extends the live critical path.
export const PRICE_SANITY_TIMEOUT_MS = FETCH_TIMEOUT_MS

/** Raw evidence is needed during aggregation, but persisted once in coreBuild. */
function persistedSource(source) {
  return Object.fromEntries(Object.entries(source).filter(([key]) => key !== 'coreObservations'))
}

/**
 * Taipei (UTC+8, no DST) calendar date as YYYY-MM-DD.
 * @param {Date} [now]
 * @returns {string}
 */
export function todayTaipeiIso(now = new Date()) {
  const offset = 8 * 60 * 60 * 1000
  const tpe = new Date(now.getTime() + offset)
  return tpe.toISOString().slice(0, 10)
}

/**
 * Trail back N calendar days from an ISO date. Pure date math — does NOT
 * skip weekends/holidays; the adapters filter to actual trading days.
 *
 * @param {string} endIso — YYYY-MM-DD
 * @param {number} calendarDaysBack
 * @returns {string}
 */
export function computeStartDateForTrailingWindow(endIso, calendarDaysBack) {
  const [y, m, d] = String(endIso).split('-').map(Number)
  if (!y || !m || !d) return endIso
  // Date constructor uses UTC; Taipei has no DST so it's stable.
  const base = new Date(Date.UTC(y, m - 1, d))
  base.setUTCDate(base.getUTCDate() - calendarDaysBack)
  return base.toISOString().slice(0, 10)
}

/**
 * Earliest of (a) `calendarDaysBack` calendar days before `endIso` and (b) the
 * `minTradingDays`-th trading day counting back from `endIso` (inclusive) via
 * the canonical market calendar (`isTradingDay`).
 *
 * Ordinary weeks keep the exact calendar trail (preserving stored snapshot
 * domain keys). Long holidays extend back to the N-th trading day. When the
 * holiday calendar lacks coverage for that year, fall back to the pure
 * calendar trail so callers follow the existing incomplete-data path.
 *
 * @param {string} endIso — YYYY-MM-DD
 * @param {number} calendarDaysBack
 * @param {number} minTradingDays
 * @returns {string}
 */
export function computeStartDateForTrailingTradingWindow(
  endIso,
  calendarDaysBack,
  minTradingDays
) {
  const calendarStart = computeStartDateForTrailingWindow(endIso, calendarDaysBack)
  if (!isChipsCoreDate(endIso) || !Number.isInteger(minTradingDays) || minTradingDays <= 0) {
    return calendarStart
  }
  if (!hasCalendarCoverage(endIso)) return calendarStart

  const cursor = new Date(`${endIso}T00:00:00Z`)
  const maxScanDays = Math.max(
    Number.isFinite(calendarDaysBack) ? calendarDaysBack : 0,
    minTradingDays * 10
  )
  let tradingDays = 0
  for (let step = 0; step <= maxScanDays; step += 1) {
    const iso = cursor.toISOString().slice(0, 10)
    if (!hasCalendarCoverage(iso)) return calendarStart
    if (isTradingDay(iso)) {
      tradingDays += 1
      if (tradingDays >= minTradingDays) {
        return iso < calendarStart ? iso : calendarStart
      }
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }
  return calendarStart
}

/**
 * Canonical start date for the 5-trading-day chips window (institutional +
 * margin). Single authority shared across collect-chips, chips-overview,
 * holdings-day-reader, retarget-day, and chips-correctness-cron.
 *
 * @param {string} endIso — YYYY-MM-DD
 * @returns {string}
 */
export function computeChipsWindowStartDate(endIso) {
  return computeStartDateForTrailingTradingWindow(
    endIso,
    CHIPS_WINDOW_CALENDAR_DAYS_BACK,
    CHIPS_WINDOW_MIN_TRADING_DAYS
  )
}

/**
 * Canonical start date for the shared price-sanity + focus window (14 calendar
 * days, extended only across long holidays when needed to cover 6 trading days).
 *
 * @param {string} endIso — YYYY-MM-DD
 * @returns {string}
 */
export function computeChipsPriceWindowStartDate(endIso) {
  return computeStartDateForTrailingTradingWindow(
    endIso,
    PRICE_SANITY_CALENDAR_DAYS_BACK,
    PRICE_SANITY_MIN_TRADING_DAYS
  )
}

/**
 * Compute the close-to-close delta over the fetched price window. The input is
 * already a bounded server-side series from `fetchChipPriceSeries`; use the
 * first and last valid trading rows in that same range so cron core and focus
 * share the exact `code|start|end` cache key.
 *
 * @param {Array<{ date?: string, close?: number }>} rows
 * @returns {number | null}
 */
export function computePriceWindowDeltaPct(rows) {
  const clean = (Array.isArray(rows) ? rows : [])
    .filter((r) => r && typeof r.date === 'string' && Number.isFinite(r.close))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
  if (clean.length < 2) return null
  const first = Number(clean[0].close)
  const last = Number(clean[clean.length - 1].close)
  if (!Number.isFinite(first) || !Number.isFinite(last) || first === 0) return null
  return ((last - first) / Math.abs(first)) * 100
}

/**
 * @param {string} code
 * @param {{
 *   startDate?: string,
 *   endDate?: string,
 *   date?: string,
 *   priceStartDate?: string,
 *   priceEndDate?: string,
 *   timeoutMs?: number,
 *   priceTimeoutMs?: number,
 *   fetchPriceSeries?: typeof fetchChipPriceSeries,
 * }} options
 * @returns {Promise<number | null>}
 */
async function fetchPriceWindowDeltaPct(code, options) {
  const fetchPriceSeries = options.fetchPriceSeries || fetchChipPriceSeries
  const startDate = options.priceStartDate || options.startDate || ''
  const endDate = options.priceEndDate || options.endDate || options.date || ''
  const timeoutMs = Number(options.priceTimeoutMs ?? options.timeoutMs)
  try {
    const result = await fetchPriceSeries(code, {
      startDate,
      endDate,
      ...(Number.isFinite(timeoutMs) && timeoutMs > 0 ? { timeoutMs } : {}),
    })
    return computePriceWindowDeltaPct(result?.rows)
  } catch {
    return null
  }
}

/**
 * Per-stock parallel fetch with a race timeout per dataset so one upstream hang
 * does not stall the row. `timeoutMs` is tunable per caller: the on-demand
 * endpoint keeps the short default (a user is waiting), but the post-close cron
 * passes a longer budget so a high-volume stock's slow margin range fetch
 * (e.g. 2330 ~9s standalone, longer under the official-daily limiter) still
 * lands in the snapshot instead of timing out.
 *
 * @param {string} code
 * @param {{ date?: string, startDate?: string, endDate?: string, timeoutMs?: number }} [options]
 */
export async function fetchChipDataForCode(code, options = {}) {
  // Coerce so a stringy config value ("30000") works; 0 / negative / NaN /
  // Infinity / boolean all fall back to the default (Infinity = "no timeout" is
  // unsafe for a cron — a hung fetch would stall the whole job; `Number(true)`
  // would otherwise sneak in a 1ms timeout).
  const parsedTimeout = typeof options.timeoutMs === 'boolean' ? NaN : Number(options.timeoutMs)
  const timeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : FETCH_TIMEOUT_MS
  const datasetPromise = (label, run) => {
    let timer
    const timeout = new Promise((resolve) => {
      timer = setTimeout(
        () => resolve({ label, ok: false, error: 'timeout', timedOut: true }),
        timeoutMs
      )
    })
    return Promise.race([
      run().then(
        (value) => ({ label, ok: true, value }),
        (error) => ({ label, ok: false, error: String(error?.message || error).slice(0, 200) })
      ),
      timeout,
      // Clear the losing timer so a fast dataset doesn't leave a ref'd timer
      // pending for the full budget (event-loop hygiene in a long cron).
    ]).finally(() => clearTimeout(timer))
  }
  const officialRangeOptions = { ...options, retryProfile: CHIPS_OFFICIAL_RETRY_PROFILE }

  const [instRes, marginRes, tdccRes] = await Promise.all([
    datasetPromise('institutional', () =>
      fetchInstitutionalFromOfficialSourceResult(code, officialRangeOptions)
    ),
    datasetPromise('margin', () => fetchMarginFromOfficialSourceResult(code, officialRangeOptions)),
    datasetPromise('tdcc', () => getTdccHoldingRowsForStock(code)),
  ])

  const officialDataset = (result) => ({
    ok: result.ok,
    error: result.error,
    ...(result.ok
      ? classifyChipSourceResult(result.value)
      : { rows: [], source: failedChipSource(result.timedOut ? 'timeout' : result.error) }),
  })
  const tdccRows = tdccRes.ok && Array.isArray(tdccRes.value) ? tdccRes.value : []
  const tdccSource = !tdccRes.ok
    ? failedChipSource(tdccRes.timedOut ? 'timeout' : tdccRes.error)
    : tdccRes.value != null && !Array.isArray(tdccRes.value)
      ? failedChipSource('invalid-source-result')
      : { status: tdccRows.length ? 'ok' : 'empty' }
  return {
    institutional: officialDataset(instRes),
    margin: officialDataset(marginRes),
    tdcc: { rows: tdccRows, ok: tdccRes.ok, error: tdccRes.error, source: tdccSource },
  }
}

/** Resolve identity with the same defaults as the actual adapter/price requests. */
export function buildHoldingChipDomain(code, options = {}) {
  const start = normalizeOfficialDate(options.startDate || options.start_date || '')
  const end = normalizeOfficialDate(options.endDate || options.end_date || '')
  const queryDate = resolveQueryDate({ startDate: start, endDate: end })
  const includePriceSanity = options.includePriceSanity === true
  return createChipsCoreDomain(code, {
    date: options.date || todayTaipeiIso(),
    startDate: start || queryDate,
    endDate: end || queryDate,
    includePriceSanity,
    priceStartDate:
      options.priceStartDate ||
      (options.date ? computeChipsPriceWindowStartDate(options.date) : options.startDate) ||
      '',
    priceEndDate: options.priceEndDate || options.endDate || options.date || '',
  })
}

/**
 * Build one holding's chip record: fetch → aggregate → verdict + status.
 *
 * @param {string} code
 * @param {{
 *   date?: string,
 *   startDate?: string,
 *   endDate?: string,
 *   timeoutMs?: number,
 *   includePriceSanity?: boolean,
 *   priceStartDate?: string,
 *   priceEndDate?: string,
 *   priceTimeoutMs?: number,
 *   fetchPriceSeries?: typeof fetchChipPriceSeries,
 * }} [options]
 */
export async function buildHoldingChipRecord(code, options = {}) {
  const includePriceSanity = options.includePriceSanity === true
  const domain = buildHoldingChipDomain(code, options)
  // The legacy price request can omit both bounds and delegate resolution to
  // the provider. That cannot certify a requested domain. Production callers
  // already supply the bounds; reject unsupported identity before any fetch.
  if (
    chipsCoreDomainState({ code, coreBuild: { domain } }, { date: domain.snapshotDay, code }) !==
    'valid'
  ) {
    throw new Error('Unsupported chips core request domain: bounded price dates are required')
  }
  // ROOT-B: resolve the price-sanity window to the canonical 14-calendar-day trail
  // HERE, not in fetchPriceWindowDeltaPct. Otherwise a caller that opts into price
  // sanity without an explicit priceStartDate (the live cache-miss path) would fall
  // through to options.startDate — the 9-day *chip* window — and compute the delta
  // over a different span than the cron, silently drifting the verdict.
  const priceSanityOptions = includePriceSanity
    ? {
        ...options,
        // Resolve the window to the canonical 14-day trail when the caller (the live
        // cache-miss path) opts in without an explicit priceStartDate. An explicit
        // priceStartDate (the cron) is kept; with no date at all, fall back to the
        // pre-existing startDate behavior.
        priceStartDate:
          options.priceStartDate ||
          (options.date ? computeChipsPriceWindowStartDate(options.date) : options.startDate),
        // Pin the price-sanity timeout to the shared budget so it can't inherit the
        // caller's differing chip-data timeoutMs (cron 30s vs live 8s).
        priceTimeoutMs: options.priceTimeoutMs ?? PRICE_SANITY_TIMEOUT_MS,
      }
    : options
  const [data, priceWindowDeltaPct] = await Promise.all([
    fetchChipDataForCode(code, options),
    includePriceSanity ? fetchPriceWindowDeltaPct(code, priceSanityOptions) : Promise.resolve(null),
  ])
  const institutional = aggregateInstitutionalBreakdown(data.institutional.rows)
  // `inst` === breakdown.total by construction (aggregateInstitutionalNet delegates
  // to the breakdown since #1109 residual 1): one unknown actor on any window day
  // makes both null, so the verdict and the displayed total can never disagree.
  const inst = aggregateInstitutionalNet(data.institutional.rows)
  const latestForeignLots = aggregateLatestForeignNet(data.institutional.rows)
  const foreign5dNet = institutional?.foreign ?? null
  const margin = aggregateMarginChangePct(data.margin.rows)
  const big = aggregateLargeHolderDelta(data.tdcc.rows)
  const verdict = computeChipVerdict({
    inst,
    big,
    margin,
    latestForeignLots,
    foreign5dNet,
    priceWindowDeltaPct,
  })
  // `status: 'partial'` when one or more datasets failed but the others
  // produced a metric we can still classify. `fetch_failed` only when every
  // dataset returned nothing useful.
  const okCount = [inst, margin, big].filter(Number.isFinite).length
  const sourceIncomplete = [data.institutional.source, data.margin.source, data.tdcc.source].some(
    (source) => ['partial', 'unknown', 'failed', 'empty'].includes(source.status)
  )
  /** @type {'ok' | 'partial' | 'fetch_failed'} */
  let status = 'ok'
  if (okCount === 0) status = 'fetch_failed'
  else if (okCount < 3 || sourceIncomplete) status = 'partial'
  return {
    code,
    coreBuild: {
      domain,
      attemptId: globalThis.crypto.randomUUID(),
      ...chipsObservationCompletion(),
      observations: {
        institutional: chipsUsedObservations(
          data.institutional.source.coreObservations,
          institutionalWindowDates(data.institutional.rows)
        ),
        margin: chipsUsedObservations(
          data.margin.source.coreObservations,
          marginWindowDates(data.margin.rows)
        ),
      },
      // Auto mode is resolved by the existing code-filtering adapters. Require
      // agreement; mixed/unknown results do not certify an official market.
      market: ['listed', 'otc'].includes(options.market)
        ? options.market
        : data.institutional.source.source === data.margin.source.source
          ? ({ twse: 'listed', tpex: 'otc' }[data.institutional.source.source] ?? null)
          : null,
    },
    inst,
    big,
    margin,
    latestForeignLots,
    priceWindowDeltaPct,
    institutional: institutional ?? { foreign: null, investment: null, dealer: null, total: inst },
    verdict: verdict.verdict,
    tone: verdict.tone,
    reason: verdict.reason,
    isFallback: verdict.isFallback,
    status,
    // Per-metric freshness. 法人/融資 are daily (today's snapshot); 大戶 is TDCC
    // weekly (often last Friday) — so the chips page must NOT show one date for
    // all three. Derived from the SAME latest row each metric is aggregated from
    // (`latestRowDate` mirrors the aggregators' recency rule). null when a metric
    // has no dated row, so the UI shows honest "unknown freshness" not today.
    asOf: {
      inst: latestRowDate(data.institutional.rows),
      margin: latestRowDate(data.margin.rows),
      big: latestRowDate(data.tdcc.rows),
    },
    // The exact trading dates each metric's aggregation drew from. The chips
    // correctness cron's cross-source reconcile compares this against the
    // FinMind-derived window so a same-latest-date-but-different-interior-day
    // window is treated as a coverage gap, NOT a (false) cross-source mismatch.
    asOfWindow: {
      inst: institutionalWindowDates(data.institutional.rows),
      margin: marginWindowDates(data.margin.rows),
    },
    sources: {
      institutional: persistedSource(data.institutional.source),
      margin: persistedSource(data.margin.source),
      tdcc: data.tdcc.source,
    },
  }
}

/**
 * Whether a built record's CORE daily signals (法人 institutional + 融資 margin)
 * both landed. TDCC 大戶 is deliberately excluded: it is weekly + sponsor-gated,
 * so a TDCC-only gap is acceptable and must NOT count as a failure.
 *
 * This is the SINGLE source of truth shared by the endpoint (decides whether a
 * cached record can be served or must be re-fetched) and the cron (decides
 * success vs failure marker). Keeping one predicate guarantees a green cron
 * marker always means "a cache the endpoint will actually serve".
 *
 * @param {any} record
 * @returns {boolean}
 */
export function recordHasUsableCoreSignals(record) {
  if (!record || record.status === 'fetch_failed') return false
  // Check the METRIC, not the source status. The adapters resolve a clean-empty
  // result as `ok` (not a throw), so `sources.x === 'ok'` can be true while the
  // aggregated metric is still null (e.g. pre-market, or a security with no
  // 法人/融資 data). A usable record must actually carry both core metrics as
  // finite numbers (法人 inst + 融資 margin) — `Number.isFinite` accepts a real
  // 0 but rejects null/NaN/Infinity/strings. TDCC 大戶 is excluded (weekly +
  // sponsor-gated, so a TDCC-only gap is acceptable). The cron filters non-stock
  // universe (ETF/權證) up front so this never false-alarms on securities that
  // legitimately lack these signals.
  return Number.isFinite(record.inst) && Number.isFinite(record.margin)
}
