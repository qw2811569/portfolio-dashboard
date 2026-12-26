// @ts-check
/**
 * FinMind day-cache warmer · Wave 6.2.2.
 *
 * Pre-populates the day-cache for a single dataset by iterating a list of
 * stock codes and calling /api/finmind upstream. The /api/finmind write
 * path (Wave 6.2.1) automatically writes per-day files via writeDayCacheRange.
 *
 * Designed to be invoked by a systemd timer (Wave 6.2.3) at the dataset's
 * publishWindowTPE (Wave 6.0). One systemd unit template per dataset; the
 * timer URL passes `?dataset=X` and the warmer fans out across codes.
 *
 * Scope:
 *  - Only `daily-trading` / `daily-continuous` cadence eligible datasets.
 *  - Acquires withLock(`warm-finmind-{dataset}`) so the next timer firing
 *    can't overlap an in-flight warmer.
 *  - Per-call pause to stay under the FinMind governor's budget.
 *  - Returns { warmed, skipped, failures, durationMs } — surfaces partial
 *    failures so ops can spot persistent problems.
 *
 * Auth: cron secret via withApiAuth (same as collect-target-prices).
 */
import { withApiAuth, buildInternalAuthHeaders } from '../_lib/auth-middleware.js'
import { withLock } from '../_lib/cron-lock.js'
import { withUpstreamTimeout } from '../_lib/upstream-timeout.js'
import { classifyFinMindWarmResult } from '../_lib/finmind-warm-result.js'
import { createInstrumentEvidenceLookup } from '../_lib/finmind-instrument-end.js'
import { queryFinMindDataset } from '../_lib/finmind-governor.js'
import { formatTaipeiDate } from '../../src/lib/datetime.js'
import {
  getDayCacheCoverage,
  pruneOldDayCache,
  readDayCacheRange,
} from '../_lib/finmind-day-cache.js'
import { pruneStaleServerCache } from '../_lib/finmind-server-cache.js'
import { resolveInternalApiOrigin } from '../_lib/signed-url.js'
import { markCronFailure, markCronSuccess } from '../../src/lib/cronLastSuccess.js'
import {
  getFinMindDatasetConfig,
  getCanonicalCacheRange,
  getDatasetCadence,
  isDatasetApplicableNow,
  daysAgo,
} from '../../src/lib/dataAdapters/finmindDatasetRegistry.js'
import {
  getTrackedContentFailureReceipt,
  loadTrackedStocksWithFallback,
} from '../_lib/tracked-stocks.js'
import { resolveStorageDataDir } from '../_lib/local-data-root.js'
import path from 'node:path'

const DAY_CACHE_ELIGIBLE_DATASETS = new Set([
  'price',
  'institutional',
  'margin',
  'valuation',
  'shareholding',
])

const DEFAULT_PER_STOCK_PAUSE_MS = 250
const DEFAULT_LOCK_TTL_MS = 30 * 60 * 1000
// The warmer runs under `curl --max-time 1800` (deploy/systemd/jcv-warm-finmind-dataset@.service). The per-fetch
// AbortSignal (PR #758) bounds ONE stalled code to ~30s, but a serial run over many codes that each stall to that
// cap would still exceed 1800s and be SIGKILLed before it writes its terminal marker (leaving it stale-green).
// Stop STARTING new codes once (budget − reserve) is spent; the reserve covers the in-flight warmStock, day-cache
// pruning, the marker write, and the HTTP response. Deferred codes converge on the next run.
const WARM_RUN_BUDGET_MS = 1800 * 1000
const WARM_RUN_RESERVE_MS = 300 * 1000

/**
 * Count Mon–Fri days from the Unix epoch (1970-01-01, a Thursday) up to `dateMs`. Used to rotate the warmer's
 * code window by the number of ELIGIBLE runs (the timer only fires on weekdays), so under sustained overload no
 * fixed residue is ever starved — the offset advances by exactly 1 per actual run. Holidays cause rare,
 * irregular single-offset drift, never the fixed-residue starvation a calendar-day count would.
 *
 * @param {number} dateMs
 * @returns {number}
 */
export function weekdaysSinceEpoch(dateMs) {
  const DAY_MS = 86_400_000
  const dayIndex = Math.floor(dateMs / DAY_MS)
  if (!Number.isFinite(dayIndex) || dayIndex <= 0) return 0
  const fullWeeks = Math.floor(dayIndex / 7)
  let weekdays = fullWeeks * 5
  const remainder = dayIndex % 7
  for (let i = 0; i < remainder; i += 1) {
    // epoch day 0 = Thursday (dow 4; 0=Sun..6=Sat); fullWeeks*7 ≡ 0 (mod 7), so dow of the i-th trailing day is:
    const dow = (4 + i) % 7
    if (dow !== 0 && dow !== 6) weekdays += 1
  }
  return weekdays
}
const EMPTY_PRUNE_SUMMARY = Object.freeze({
  prunedDayFiles: 0,
  prunedServerFiles: 0,
  pruneBytesFreed: 0,
})

function withPruneSummary(summary) {
  return { ...summary, ...EMPTY_PRUNE_SUMMARY }
}

function resolveFinmindCacheDir() {
  return path.resolve(resolveStorageDataDir('FINMIND_CACHE_DIR', 'finmind-cache'))
}

function parseCodes(value) {
  if (!value) return []
  return String(value)
    .split(',')
    .map((code) => code.trim())
    .filter((code) => /^[0-9A-Z]{2,8}$/i.test(code))
}

function resolveDateRange(config, now = new Date()) {
  const cacheRange = getCanonicalCacheRange(config.key)
  if (cacheRange?.snapshot) return null
  let daysBack = 30
  if (Number.isFinite(cacheRange?.days)) {
    daysBack = Number(cacheRange.days)
  } else if (Number.isFinite(cacheRange?.months)) {
    daysBack = Number(cacheRange.months) * 31
  }
  const endDate = now.toISOString().slice(0, 10)
  const startDate = daysAgo(daysBack, now)
  return { startDate, endDate, daysBack }
}

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const WARM_TIMEOUT_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
])

/**
 * @param {unknown} err
 * @param {AbortSignal} [signal]
 * @returns {boolean}
 */
function isWarmTimeoutError(err, signal) {
  const record = err && typeof err === 'object' ? /** @type {Record<string, any>} */ (err) : null
  if (
    signal?.aborted &&
    (err === signal.reason || record?.name === 'TimeoutError' || record?.name === 'AbortError')
  ) {
    return true
  }
  if (record?.name === 'TimeoutError') return true
  return (
    WARM_TIMEOUT_ERROR_CODES.has(record?.code) || WARM_TIMEOUT_ERROR_CODES.has(record?.cause?.code)
  )
}

/**
 * @param {string} dataset
 * @param {string} code
 * @param {{ startDate: string, endDate: string, origin: string, fetchImpl?: typeof fetch, now?: Date }} ctx
 * @returns {Promise<any>}
 */
async function warmStock(dataset, code, ctx) {
  const url = new URL('/api/finmind', ctx.origin)
  url.searchParams.set('dataset', dataset)
  url.searchParams.set('code', code)
  url.searchParams.set('start_date', ctx.startDate)
  url.searchParams.set('end_date', ctx.endDate)
  // No cache_ok=1 — we want fresh upstream so /api/finmind populates day-cache.
  const fetchImpl = ctx.fetchImpl || fetch
  const fetchInit = withUpstreamTimeout({
    headers: buildInternalAuthHeaders(),
  })
  try {
    const response = await fetchImpl(url, fetchInit)
    if (!response.ok) {
      return {
        ok: false,
        status: 'failed',
        error: `HTTP ${response.status}`,
      }
    }
    const payload = await response.json().catch(() => null)
    const outcome = classifyFinMindWarmResult(payload, { ...ctx, dataset, code })
    if (payload?.code != null && payload.code !== code) {
      return { ok: false, status: 'failed', error: 'response code mismatch' }
    }
    const result = { ...outcome, ok: outcome.complete, error: outcome.reason }
    if (
      outcome.status === 'available' &&
      outcome.complete &&
      !outcome.missingDays?.includes(ctx.endDate)
    ) {
      const targetRow = payload.data.find((row) => row?.date === ctx.endDate)
      if (targetRow) return { ...result, targetRow }
    }
    if (
      ((outcome.status === 'available' && outcome.complete) ||
        (dataset !== 'price' && outcome.status === 'unknown-empty')) &&
      outcome.missingDays?.includes(ctx.endDate) &&
      payload.code === code &&
      payload.data.every((row) => row.code == null || row.code === code)
    ) {
      if (dataset !== 'price') return { ...result, checkEnd: true }
      const lastPriceDay = payload.data.reduce(
        (last, row) => (row.date > last ? row.date : last),
        ''
      )
      return { ...outcome, ok: true, lastPriceDay }
    }
    return result
  } catch (err) {
    const timedOut = isWarmTimeoutError(err, fetchInit.signal)
    return {
      ok: false,
      status: 'failed',
      error: String(err?.message || err || 'fetch threw'),
      ...(timedOut ? { timedOut: true } : {}),
    }
  }
}

// Use the price history window even when warming a short non-price range.
// Include the query day: a price on that day rules out an ended instrument.
async function findPrices(code, cacheDir, now, endDate) {
  const startDate = daysAgo(getFinMindDatasetConfig('price').defaultWindowDays, now)
  const range = { startDate, endDate }
  const cached = await readDayCacheRange(cacheDir, 'price', code, range)
  if (cached) {
    const last = cached.rows.at(-1)
    return { lastPriceDay: last.code == null || last.code === code ? last.date : null }
  }
  const rows = await queryFinMindDataset('price', { code, ...range, requireComplete: true })
  // requireComplete: an empty list here is the provider's own complete answer.
  if (!rows.length) return { emptySince: startDate }
  if (rows.some((row) => row?.stock_id !== code)) return {}
  const prices = getDayCacheCoverage('price', rows, range)
  if (prices.rows.length !== rows.length) return {}
  return { lastPriceDay: rows.reduce((last, row) => (row.date > last ? row.date : last), '') }
}

async function loadCodesFromTrackedStocks({ origin, fetchImpl, logger }) {
  try {
    const result = await loadTrackedStocksWithFallback({
      origin,
      fetchImpl: fetchImpl || fetch,
      logger,
    })
    const stocks = Array.isArray(result?.trackedStocks) ? result.trackedStocks : []
    return stocks
      .map((stock) => String(stock?.code || '').trim())
      .filter((code) => /^[0-9A-Z]{2,8}$/i.test(code))
  } catch (err) {
    if (getTrackedContentFailureReceipt(err)) throw err
    logger?.warn?.('[warm-finmind-dataset] loadTrackedStocks failed', err?.message || err)
    return []
  }
}

async function pruneFinMindCaches(summary, opts, { dataset, now, logger }) {
  const cacheDir = path.resolve(opts.cacheDir || resolveFinmindCacheDir())
  const pruneDayCache = opts.pruneDayCacheImpl || pruneOldDayCache
  const pruneServerCache = opts.pruneServerCacheImpl || pruneStaleServerCache
  let bytesFreed = 0

  try {
    const result = await pruneDayCache(cacheDir, { dataset, now })
    summary.prunedDayFiles = Array.isArray(result?.deleted) ? result.deleted.length : 0
    bytesFreed += Number.isFinite(result?.bytesFreed) ? Number(result.bytesFreed) : 0
  } catch (error) {
    summary.pruneError = String(error?.message || error).slice(0, 200)
    logger.warn?.(
      `[warm-finmind-dataset] ${dataset} day-cache prune failed`,
      error?.message || error
    )
  }

  try {
    const result = await pruneServerCache(cacheDir, { now })
    summary.prunedServerFiles = Array.isArray(result?.deleted) ? result.deleted.length : 0
    bytesFreed += Number.isFinite(result?.bytesFreed) ? Number(result.bytesFreed) : 0
  } catch (error) {
    const message = String(error?.message || error).slice(0, 200)
    summary.pruneError = summary.pruneError ? `${summary.pruneError}; ${message}` : message
    logger.warn?.(
      `[warm-finmind-dataset] ${dataset} server-cache prune failed`,
      error?.message || error
    )
  }

  summary.pruneBytesFreed = bytesFreed
  return summary
}

/**
 * @typedef {{ code: string, reason: string, source?: string, instrumentType?: string,
 *   listingDate?: string, lastTradingDay?: string, delistingDate?: string }} ConfirmedEmptyEvidence
 */

/**
 * Run the warmer for a single dataset across a list of stock codes.
 *
 * If `codes` is empty AND `loadCodes` is permitted (default true), the warmer
 * auto-discovers codes from the tracked-stocks blob via
 * `loadTrackedStocksWithFallback`. This is what the systemd timer relies on
 * for production — operators set the timer with no `?codes=` query param,
 * and the warmer warms whatever stocks are currently tracked.
 *
 * @param {{
 *   dataset: string,
 *   codes?: string[],
 *   origin: string,
 *   now?: Date,
 *   perStockPauseMs?: number,
 *   fetchImpl?: typeof fetch,
 *   logger?: { info?: (...args: unknown[]) => void, warn?: (...args: unknown[]) => void, error?: (...args: unknown[]) => void },
 *   isTradingDay?: (date: Date) => boolean,
 *   loadCodesImpl?: (ctx: { origin: string, fetchImpl?: typeof fetch, logger?: unknown }) => Promise<string[]>,
 *   cacheDir?: string,
 *   pruneDayCacheImpl?: typeof pruneOldDayCache,
 *   pruneServerCacheImpl?: typeof pruneStaleServerCache,
 *   onRetriedTargetRow?: (info: { code: string, row: unknown, startedAt: number }) => void,
 * }} opts
 * @returns {Promise<{ dataset: string, warmed: number, retriedCount?: number, coverageGaps?: Array<{code: string, missingDays: string[]}>, available?: number, confirmedEmpty?: number, confirmedEmptyEvidence?: ConfirmedEmptyEvidence[], unknownEmpty?: number, unknowns?: Array<{code: string, reason: string}>, incomplete?: Array<{code: string, missingDays?: string[], reason: string}>, degraded?: boolean, skipped: number, deferred?: number, failures: Array<{ code: string, error: string }>, durationMs: number, applicable: boolean, reason?: string, codeSource?: string, prunedDayFiles: number, prunedServerFiles: number, pruneBytesFreed: number, pruneError?: string }>}
 */
export async function runWarmer(opts) {
  const nowMsFn = typeof opts.nowMsFn === 'function' ? opts.nowMsFn : () => Date.now()
  const runBudgetMs = Number.isFinite(opts.runBudgetMs)
    ? Number(opts.runBudgetMs)
    : WARM_RUN_BUDGET_MS
  const runReserveMs = Number.isFinite(opts.runReserveMs)
    ? Number(opts.runReserveMs)
    : WARM_RUN_RESERVE_MS
  const start = nowMsFn()
  const logger = opts.logger || console
  const dataset = String(opts.dataset || '').trim()
  let codes = Array.isArray(opts.codes) ? opts.codes : []
  const now = opts.now || new Date()
  const perStockPauseMs = Number.isFinite(opts.perStockPauseMs)
    ? Number(opts.perStockPauseMs)
    : DEFAULT_PER_STOCK_PAUSE_MS

  const config = getFinMindDatasetConfig(dataset)
  if (!config) {
    return withPruneSummary({
      dataset,
      warmed: 0,
      skipped: 0,
      failures: [],
      durationMs: Date.now() - start,
      applicable: false,
      reason: 'unknown-dataset',
    })
  }
  if (!DAY_CACHE_ELIGIBLE_DATASETS.has(dataset)) {
    return withPruneSummary({
      dataset,
      warmed: 0,
      skipped: 0,
      failures: [],
      durationMs: Date.now() - start,
      applicable: false,
      reason: 'dataset-not-day-cache-eligible',
    })
  }
  if (!isDatasetApplicableNow(dataset, { now, isTradingDay: opts.isTradingDay })) {
    return withPruneSummary({
      dataset,
      warmed: 0,
      skipped: codes.length,
      failures: [],
      durationMs: Date.now() - start,
      applicable: false,
      reason: 'not-applicable-today',
    })
  }
  let codeSource = 'param'
  if (codes.length === 0) {
    const loader = opts.loadCodesImpl || loadCodesFromTrackedStocks
    codes = await loader({ origin: opts.origin, fetchImpl: opts.fetchImpl, logger })
    codeSource = 'tracked-stocks'
    if (codes.length === 0) {
      return withPruneSummary({
        dataset,
        warmed: 0,
        skipped: 0,
        failures: [],
        durationMs: Date.now() - start,
        applicable: true,
        reason: 'no-codes',
        codeSource,
      })
    }
  }

  const range = resolveDateRange(config, now)
  if (!range) {
    return withPruneSummary({
      dataset,
      warmed: 0,
      skipped: codes.length,
      failures: [],
      durationMs: Date.now() - start,
      applicable: false,
      reason: 'snapshot-not-warmable-via-day-cache',
    })
  }

  // Rotate the processed window by the number of ELIGIBLE (weekday) runs so an overloaded run does not starve the
  // SAME tail forever. A calendar-day residue would be wrong: the warmer's systemd timer only fires Mon–Fri
  // (deploy/systemd/jcv-warm-finmind-dataset@*.timer), so a `floor(day)%len` offset never lands on the two
  // weekend residues and — with a code count divisible by the weekly skip — some codes NEVER run (Codex PR-A2
  // review). Counting weekdays advances the offset by exactly 1 per actual run, so every code reaches the warmed
  // prefix over `len` runs. A not-yet-warmed code just falls back to a live fetch (the day-cache is a latency
  // optimization), and the honest marker below leaves lastSuccessAt stale so monitoring surfaces the overload.
  if (codes.length > 1) {
    const rotateBy = weekdaysSinceEpoch(new Date(now).getTime()) % codes.length
    if (rotateBy > 0) codes = [...codes.slice(rotateBy), ...codes.slice(0, rotateBy)]
  }

  let warmed = 0
  let available = 0
  let confirmedEmpty = 0
  const confirmedEmptyEvidence = []
  const { lookupEnd, lookupWarrant } = createInstrumentEvidenceLookup(codes, range.endDate)
  const pricesByCode = new Map()
  async function getPrices(code) {
    if (!pricesByCode.has(code)) {
      const cacheDir = opts.cacheDir || resolveFinmindCacheDir()
      pricesByCode.set(code, await findPrices(code, cacheDir, now, range.endDate).catch(() => ({})))
    }
    return pricesByCode.get(code)
  }

  async function checkMissingDay(code, result) {
    if (!result.lastPriceDay && !result.checkEnd && !result.checkWarrant) return null
    if (range.endDate !== formatTaipeiDate(now)) return null
    if (result.checkWarrant) return lookupWarrant(dataset, code, getPrices)
    return lookupEnd(code, result.lastPriceDay || (await getPrices(code)).lastPriceDay)
  }

  const unknowns = []
  const incomplete = []
  const coverageGaps = []
  let deferred = 0
  let retriedCount = 0
  /** @type {Array<{ code: string, error: string }>} */
  const timedOutRetries = []
  const failures = []

  async function recordOutcome(code, result, { retried = false, retryStartedAt = 0 } = {}) {
    // This proves absence only on the requested day. Preserve historical
    // gap diagnostics and never excuse a failed write of a returned row.
    if (result.status === 'available' && result.missingDays?.length) {
      coverageGaps.push({ code, missingDays: result.missingDays })
    }
    const evidence = await checkMissingDay(code, result)
    if (evidence) {
      confirmedEmpty += 1
      confirmedEmptyEvidence.push(evidence)
      if (retried) retriedCount += 1
    } else if (result.status === 'available') {
      available += 1
      if (result.ok && !result.missingDays?.includes(range.endDate)) {
        warmed += 1
        if (retried) {
          retriedCount += 1
          if (result.targetRow !== undefined) {
            opts.onRetriedTargetRow?.({ code, row: result.targetRow, startedAt: retryStartedAt })
          }
        }
      } else {
        incomplete.push({
          code,
          missingDays: result.missingDays,
          reason: result.ok ? 'missing target day' : result.error,
        })
      }
    } else if (result.status === 'confirmed-empty') {
      confirmedEmpty += 1
      confirmedEmptyEvidence.push({ code, reason: result.reason })
      if (retried) retriedCount += 1
    } else if (result.status === 'unknown-empty') {
      unknowns.push({ code, reason: result.error })
    } else {
      failures.push({ code, error: result.error || 'unknown' })
      logger.warn?.(`[warm-finmind-dataset] ${dataset} ${code} failed: ${result.error}`)
    }
  }

  for (let i = 0; i < codes.length; i += 1) {
    if (nowMsFn() - start > runBudgetMs - runReserveMs) {
      // Not enough of the systemd budget remains to safely warm the rest before the curl deadline. Defer the
      // remaining codes (they converge on the next run) so this run returns and writes its terminal marker
      // instead of being SIGKILLed mid-warm.
      deferred = codes.length - i
      logger.info?.(
        `[warm-finmind-dataset] ${dataset} deferred ${deferred} code(s) at run deadline (${nowMsFn() - start}ms elapsed)`
      )
      break
    }
    const code = codes[i]
    const result = await warmStock(dataset, code, {
      startDate: range.startDate,
      endDate: range.endDate,
      origin: opts.origin,
      fetchImpl: opts.fetchImpl,
      now,
    })
    if (result.status === 'failed' && result.timedOut) {
      timedOutRetries.push({ code, error: result.error || 'unknown' })
      logger.info?.(
        `[warm-finmind-dataset] ${dataset} ${code} timed out; queued for end-of-pass retry`
      )
    } else {
      await recordOutcome(code, result)
    }
    if (i < codes.length - 1 && perStockPauseMs > 0) {
      await pause(perStockPauseMs)
    }
  }

  // Retry only timed-out codes, at most once each, within the original run budget.
  const retryThresholdMs = runBudgetMs - runReserveMs
  for (let i = 0; i < timedOutRetries.length; i += 1) {
    const { code, error: initialError } = timedOutRetries[i]
    if (nowMsFn() - start >= retryThresholdMs) {
      failures.push({ code, error: initialError })
      logger.warn?.(
        `[warm-finmind-dataset] ${dataset} ${code} retry skipped at run deadline: ${initialError}`
      )
      continue
    }
    if (perStockPauseMs > 0) {
      await pause(perStockPauseMs)
    }
    if (nowMsFn() - start >= retryThresholdMs) {
      failures.push({ code, error: initialError })
      logger.warn?.(
        `[warm-finmind-dataset] ${dataset} ${code} retry skipped at run deadline: ${initialError}`
      )
      continue
    }
    const retryStartedAt = Date.now()
    const retryResult = await warmStock(dataset, code, {
      startDate: range.startDate,
      endDate: range.endDate,
      origin: opts.origin,
      fetchImpl: opts.fetchImpl,
      now,
    })
    await recordOutcome(code, retryResult, { retried: true, retryStartedAt })
  }

  const summary = {
    dataset,
    warmed,
    ...(retriedCount > 0 ? { retriedCount } : {}),
    available,
    confirmedEmpty,
    confirmedEmptyEvidence,
    unknownEmpty: unknowns.length,
    unknowns,
    incomplete,
    coverageGaps,
    degraded: failures.length > 0 || unknowns.length > 0 || incomplete.length > 0 || deferred > 0,
    skipped: 0,
    deferred,
    failures,
    durationMs: Date.now() - start,
    applicable: true,
    cadence: getDatasetCadence(dataset),
    range,
    codeSource,
  }
  return pruneFinMindCaches(withPruneSummary(summary), opts, { dataset, now, logger })
}

/**
 * The success marker may be advanced ONLY for a COMPLETE warm: applicable, zero failures, at least one code
 * satisfied (trusted fresh response or positively confirmed absence), and — crucially — zero codes deferred by the whole-run deadline. A run that deferred a rotating subset
 * has not refreshed every code; advancing lastSuccessAt for it would be a stale-green claim (Codex PR-A2 review P1).
 *
 * @param {{ applicable?: boolean, failures?: unknown[], deferred?: number, warmed?: number, confirmedEmpty?: number, confirmedEmptyEvidence?: ConfirmedEmptyEvidence[], unknownEmpty?: number, incomplete?: unknown[], degraded?: boolean }} result
 * @returns {boolean}
 */
export function shouldMarkWarmSuccess(result) {
  return (
    result?.applicable !== false &&
    (result?.failures?.length || 0) === 0 &&
    (result?.deferred || 0) === 0 &&
    result?.degraded !== true &&
    (result?.unknownEmpty || 0) === 0 &&
    (result?.incomplete?.length || 0) === 0 &&
    (result?.warmed || 0) + (result?.confirmedEmpty || 0) > 0
  )
}

async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }
  const dataset = String(req.query?.dataset || '').trim()
  if (!dataset) {
    return res.status(400).json({ error: 'dataset query parameter required' })
  }
  const codes = parseCodes(req.query?.codes)
  const origin = resolveInternalApiOrigin(req)

  try {
    const lockName = `warm-finmind-${dataset}`
    const result = await withLock(lockName, { ttlMs: DEFAULT_LOCK_TTL_MS }, () =>
      runWarmer({ dataset, codes, origin })
    )

    if (shouldMarkWarmSuccess(result)) {
      await markCronSuccess(`warm-finmind-${dataset}`, {}).catch(() => {})
    } else if (result.deferred > 0) {
      // A run that hit the whole-run deadline warmed only a rotating subset — it is NOT a complete warm. Do NOT
      // advance lastSuccessAt (that would be a stale-green claim of full freshness, per Codex). Leaving the
      // marker makes freshness monitoring surface the sustained overload honestly; the deferred codes rotate to
      // the front on the next run.
      console.warn(
        `[warm-finmind-dataset] ${dataset} deferred ${result.deferred} code(s) at the run deadline — leaving the success marker (not a complete warm)`
      )
    }

    return res.status(200).json({ success: true, ...result })
  } catch (err) {
    if (err?.code === 'ELOCKED') {
      return res.status(409).json({
        success: false,
        error: 'ELOCKED',
        message: 'Warmer already running for this dataset',
        holder: err.holder || null,
      })
    }
    const receipt = getTrackedContentFailureReceipt(err)
    if (receipt) {
      const error = 'tracked-stocks stored content is corrupt'
      // The existing marker serializer stores messages. Supply only the safe
      // receipt there, so operators retain pid/code without parser body text.
      await markCronFailure(
        `warm-finmind-${dataset}`,
        new Error(`${error}: ${JSON.stringify(receipt)}`)
      ).catch(() => {})
      return res.status(500).json({ success: false, error, ...receipt })
    }
    await markCronFailure(`warm-finmind-${dataset}`, err).catch(() => {})
    return res
      .status(500)
      .json({ success: false, error: String(err?.message || err || 'warmer failed') })
  }
}

export default withApiAuth(handler)

export const _internal = {
  parseCodes,
  resolveDateRange,
  warmStock,
  loadCodesFromTrackedStocks,
  pruneFinMindCaches,
  resolveFinmindCacheDir,
}
