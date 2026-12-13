// @ts-check
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import {
  buildSectorFlowAttempt,
  sectorFlowAttemptFields,
} from '../_lib/chips/sector-flow-attempt.js'
import { failedChipSource } from '../../src/lib/chipsSourceResult.js'
import { countTradingDaysBetween, isTradingDayInMarket } from '../../src/lib/market.js'
import { classifyMarketDateFor } from '../../src/lib/twse-holidays.js'

import {
  buildHoldingChipRecord,
  computeStartDateForTrailingWindow,
  recordHasUsableCoreSignals,
  todayTaipeiIso,
  CRON_FETCH_TIMEOUT_MS,
  PRICE_SANITY_CALENDAR_DAYS_BACK,
} from '../_lib/chips/build-record.js'
import {
  CHIPS_BASELINE_CALENDAR_DAYS,
  writeChipsCoreSnapshotCas,
  pruneOldChipsSnapshots,
  patchChipsSnapshot,
} from '../_lib/chips-snapshot-store.js'
import { computeFocusSeriesByPortfolio } from '../_lib/chips/focus-cron.js'
import { buildSectorFlow } from '../_lib/chips/sector-flow-builder.js'
import { evaluateChipsCronOutcome, CHIPS_CRON_FAIL_REASONS } from '../_lib/chips/cron-outcome.js'
import { readLastSuccess, writeLastSuccess } from '../_lib/last-success-store.js'
import { resolveInternalApiOrigin } from '../_lib/signed-url.js'
import { fetchListedStocksCatalog } from '../_lib/twse-market-data.js'
import {
  dedupeTrackedStocks,
  getBlobToken,
  loadTrackedStocksWithFallback,
} from '../_lib/tracked-stocks.js'
import { blobList } from '../_lib/vercel-blob-store.js'
import {
  markCronFailure,
  markCronSuccess,
  readLastSuccessMarker,
} from '../../src/lib/cronLastSuccess.js'
import {
  MARKET_CLOSED_DAY_REASON,
  provenClosedMarketStatus,
} from '../_lib/chips/market-closed-day.js'
import { withCronLock as defaultWithCronLock } from '../_lib/cron-lock.js'
import {
  getInstrumentTypeKey,
  SKIPPED_TARGET_PRICE_INSTRUMENT_TYPE_KEYS,
} from '../../src/lib/instrumentTypes.js'

const CRON_JOB = 'collect-chips'
const PROCESSING_PAUSE_MS = 250
const DEFAULT_CONCURRENCY = 3
// Retention and the correctness baseline share one authority. Shortening this
// below the read window would make the requested baseline impossible by design.
const SNAPSHOT_RETAIN_DAYS = CHIPS_BASELINE_CALENDAR_DAYS
// Stop starting new batches once total elapsed crosses this, so a partial
// upstream outage (every batch racing the 30s per-dataset budget) can't push
// the job past the systemd `curl --max-time 300`. We write what we have and let
// the endpoint live-fetch the rest; better a partial snapshot than a killed run.
const JOB_TIME_BUDGET_MS = 240_000
const SECTOR_FLOW_BUDGET_MS = 60_000
const OUTER_CRON_BUDGET_MS = 300_000
// F-#133: per-VM cross-process lock. Two overlapping chips collectors would race on
// per-portfolio chips-snapshot CAS writes and the cron marker. The chips handler is
// the longest cron in the fleet (5 min budget + focus + sector-flow), so the 30-minute
// TTL comfortably exceeds the outer budget and avoids reclaiming a still-running holder.
const CRON_LOCK_NAME = 'collect-chips'
const CRON_LOCK_TTL_MS = 30 * 60 * 1000
// PRICE_SANITY_CALENDAR_DAYS_BACK now lives in build-record.js (single source shared
// with the live cache-miss path) — see ROOT-B price-window parity.

function getCronSecret() {
  return String(process.env.CRON_SECRET || '').trim()
}

function getCronMarkerOptions({
  token = getBlobToken(),
  readLastSuccessImpl = readLastSuccess,
  writeLastSuccessImpl = writeLastSuccess,
  logger = console,
} = {}) {
  return {
    token,
    access: 'private',
    readLastSuccessImpl,
    writeLastSuccessImpl,
    logger,
  }
}

async function markChipsCronFailure(error, options = {}) {
  const markFailureImpl = options.markCronFailureImpl || markCronFailure
  try {
    await markFailureImpl(CRON_JOB, error, getCronMarkerOptions(options))
  } catch (markerError) {
    const logger = options.logger || console
    logger.error?.('[collect-chips] failed to write failure marker:', markerError)
  }
}

/**
 * A closed day is a normal run that produced nothing. Carry the heartbeat forward only
 * when the last attempt succeeded and no trading day has passed since, so a long holiday
 * is not reported late; a failed, absent or missed run is left alone, because a skip must
 * not clear a real gap.
 *
 * @param {Date} runNow
 * @param {Record<string, any>} options
 */
async function carryClosedDayHeartbeat(runNow, options) {
  const markerOptions = getCronMarkerOptions(options)
  const previous = await readLastSuccessMarker(CRON_JOB, markerOptions)
  const status = String(previous?.lastAttemptStatus || '').trim()
  const lastSuccessAt = String(previous?.lastSuccessAt || '').trim()
  if (
    (status && status !== 'success') ||
    !lastSuccessAt ||
    Number.isNaN(Date.parse(lastSuccessAt)) ||
    countTradingDaysBetween(todayTaipeiIso(new Date(lastSuccessAt)), todayTaipeiIso(runNow)) !== 0
  )
    return false
  const markSuccessImpl = options.markCronSuccessImpl || markCronSuccess
  await markSuccessImpl(CRON_JOB, markerOptions)
  return true
}

export function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/**
 * @param {string} iso
 * @returns {Date | null}
 */
function parseIsoDateUtc(iso) {
  const [y, m, d] = String(iso || '')
    .split('-')
    .map(Number)
  if (!y || !m || !d) return null
  const date = new Date(Date.UTC(y, m - 1, d))
  return Number.isFinite(date.getTime()) ? date : null
}

/**
 * Build the trailing N scheduled trading dates ending at `endIso` using the
 * shared calendar. Outside calendar coverage, weekday candidates remain in the
 * window; the producer discloses them separately rather than certifying trading.
 *
 * @param {string} endIso
 * @param {number} count
 * @returns {string[]}
 */
export function computeTrailingTradingDates(endIso, count = 5) {
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const remaining = Math.max(0, Math.floor(Number(count) || 0))
  const cursor = parseIsoDateUtc(endIso)
  if (!cursor || remaining === 0) return []
  /** @type {string[]} */
  const dates = []
  while (dates.length < remaining) {
    const date = cursor.toISOString().slice(0, 10)
    if (isTradingDayInMarket(date, 'TWSE')) dates.push(date)
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }
  return dates.reverse()
}

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {number} timeoutMs
 * @param {string} label
 * @returns {Promise<T>}
 */
// NOTE (Qwen W2-B review #3): this is fire-and-forget — Promise.race only stops
// the cron from AWAITING the work; it cannot cancel the underlying fetches, so a
// timed-out sectorFlow build leaves up to ~5 all-stock FinMind fetches running to
// completion in the background before they GC. That is an accepted best-effort
// trade-off (the alternative needs AbortController threaded through the FinMind
// adapter). The budget gate (hasSectorBudget) keeps us from STARTING such work
// when the outer cron wall-clock is already tight, which is the real protection.
function withDeadline(promise, timeoutMs, label) {
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const ms = Math.max(0, Math.floor(Number(timeoutMs) || 0))
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`${label} timed out after ${ms}ms`)
      error.code = 'timeout'
      reject(error)
    }, ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/**
 * @param {{
 *   startedAtMs: number,
 *   clock: () => number,
 *   sectorBudgetMs: number,
 *   outerBudgetMs: number,
 * }} input
 */
function hasSectorBudget(input) {
  const elapsed = Number(input.clock()) - Number(input.startedAtMs)
  if (!Number.isFinite(elapsed) || elapsed < 0) return true
  return Number(input.outerBudgetMs) - elapsed > Number(input.sectorBudgetMs)
}

export function isAuthorized(req) {
  const cronSecret = getCronSecret()
  if (!cronSecret) return false
  return req.headers.authorization === `Bearer ${cronSecret}`
}

export async function loadTrackedStocks(options = {}) {
  const result = await loadTrackedStocksWithFallback({ listImpl: blobList, ...options })
  const logger = options.logger || console
  logger.info?.(`[collect-chips] using tracked stocks source=${result.source}`)
  return result
}

function resolveConcurrency(value) {
  const normalized = Number(value)
  if (!Number.isFinite(normalized) || normalized < 1) return DEFAULT_CONCURRENCY
  return Math.max(1, Math.floor(normalized))
}

function normalizeErrorMessage(error) {
  return String(error?.message || error || 'fetch failed').slice(0, 200)
}

function fetchFailedRecord(code, error) {
  const sourceError = error ? normalizeErrorMessage(error) : 'failed'
  return {
    code,
    inst: null,
    big: null,
    margin: null,
    latestForeignLots: null,
    priceWindowDeltaPct: null,
    institutional: { foreign: null, investment: null, dealer: null, total: null },
    verdict: '觀察',
    tone: 'iron',
    reason: '資料來源連線失敗，請稍後重試',
    isFallback: true,
    status: /** @type {'fetch_failed'} */ ('fetch_failed'),
    // Match the success-record shape so a snapshot's fallback rows carry the same
    // per-metric asOf keys (a cached read never hits `rec.asOf` undefined).
    asOf: { inst: null, margin: null, big: null },
    asOfWindow: { inst: [], margin: [] },
    sources: {
      institutional: failedChipSource(sourceError),
      margin: failedChipSource(sourceError),
      tdcc: failedChipSource(sourceError),
    },
  }
}

function normalizeRecord(code, record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return fetchFailedRecord(code, new Error('builder returned an invalid record'))
  }
  // Preserve an EXPLICIT null (price-window sanity unavailable) — do NOT `Number(null)===0` it into a fabricated
  // "0% flat window" that the snapshot/API then can't distinguish from a real flat day. Only coerce an actual
  // finite number; null/undefined/NaN/boolean/string all stay null. (fake-0 #10)
  const rawDelta = record.priceWindowDeltaPct
  const priceWindowDeltaPct =
    typeof rawDelta === 'number' && Number.isFinite(rawDelta) ? rawDelta : null
  return {
    ...record,
    code: String(record.code || code).trim() || code,
    priceWindowDeltaPct,
  }
}

function buildAllFailedError(summary) {
  const error = new Error(`[collect-chips] all ${summary.total} stock refreshes failed`)
  error.summary = summary
  // Structured reason rides on the error → failure marker payload, so ops can
  // filter by reason without parsing the human message (R4 landing note).
  error.reason = CHIPS_CRON_FAIL_REASONS.ALL_STOCKS_FAILED
  return error
}

function buildPartialFailureError(summary, reason) {
  const skipped = summary.skippedTimeBudget
    ? `, ${summary.skippedTimeBudget} skipped (time budget)`
    : ''
  const error = new Error(
    `[collect-chips] cron degraded (${reason}): ` +
      `${summary.failed}/${summary.total} failed${skipped}`
  )
  error.summary = summary
  error.reason = reason
  return error
}

function buildWriteFailedError(summary, cause) {
  const error = new Error(`[collect-chips] snapshot write failed: ${normalizeErrorMessage(cause)}`)
  error.summary = summary
  error.cause = cause
  error.reason = CHIPS_CRON_FAIL_REASONS.WRITE_FAILED
  return error
}

export async function collectChipsSnapshots({
  trackedStocks = [],
  now,
  date,
  startDate,
  endDate,
  // Post-close: give each dataset a longer budget so a slow margin range fetch
  // on a high-volume stock (2330) still lands instead of timing out.
  buildRecord = (code, options) =>
    buildHoldingChipRecord(code, { timeoutMs: CRON_FETCH_TIMEOUT_MS, ...options }),
  writeSnapshot = (snapshotDate, payload) => writeChipsCoreSnapshotCas(snapshotDate, payload),
  pruneSnapshots = (days) => pruneOldChipsSnapshots(days),
  retainDays = SNAPSHOT_RETAIN_DAYS,
  concurrency = DEFAULT_CONCURRENCY,
  pauseMs = PROCESSING_PAUSE_MS,
  maxJobMs = JOB_TIME_BUDGET_MS,
  clock = () => Date.now(),
  sleepFn = sleep,
  logger = console,
  includePriceSanity = true,
  priceStartDate,
} = {}) {
  // ONE clock read so date / window / generatedAt are always consistent — even
  // for backfills, replays, or a run that straddles Taipei midnight (no
  // today-date key paired with a yesterday generatedAt).
  const runNow = now ? new Date(now) : new Date()
  const snapshotDate = date || todayTaipeiIso(runNow)
  const windowStart = startDate || computeStartDateForTrailingWindow(snapshotDate, 9)
  const windowEnd = endDate || snapshotDate
  const priceWindowStart =
    priceStartDate ||
    computeStartDateForTrailingWindow(snapshotDate, PRICE_SANITY_CALENDAR_DAYS_BACK)
  const priceWindowEnd = snapshotDate
  const generatedAt = runNow.toISOString()

  const normalizedStocks = dedupeTrackedStocks(
    Array.isArray(trackedStocks) ? trackedStocks : trackedStocks?.trackedStocks
  )
  // Exclude only KNOWN non-stock instruments (權證/ETF/指數/債券) — they
  // legitimately lack 法人/融資/大戶 chip signals and would false-alarm under the
  // metric-based usable predicate. Reuse the canonical instrument-type classifier
  // (handles aliases + case + the same set 法人/target-price already skip); its
  // normalized key for an untyped or market-type label (e.g. 'listed' = 2330
  // 台積電, '股票') is NOT in the skip set, so real stocks are kept. This is a
  // DENYLIST, not an allowlist — an `=== '股票'` allowlist wrongly dropped 2330.
  const stockUniverse = normalizedStocks.filter(
    (stock) => !SKIPPED_TARGET_PRICE_INSTRUMENT_TYPE_KEYS.has(getInstrumentTypeKey(stock))
  )
  const skippedNonStock = normalizedStocks.length - stockUniverse.length
  const codes = stockUniverse.map((stock) => stock.code)
  const total = codes.length
  const holdings = {}
  // `failed` = records the endpoint would re-fetch (core signal 法人/融資 down),
  // split into `fetchFailed` (all sources down) + `coreDegraded` (some data but
  // a core signal missing). `succeeded` counts only records with usable core
  // signals — so a green marker means a cache the endpoint actually serves. A
  // TDCC-大戶-only gap stays `succeeded` (legitimately often missing).
  // `skippedTimeBudget` = codes never started because the job ran out of time.
  const summary = {
    date: snapshotDate,
    total,
    succeeded: 0,
    failed: 0,
    fetchFailed: 0,
    coreDegraded: 0,
    skippedNonStock,
    skippedTimeBudget: 0,
  }
  const batchSize = resolveConcurrency(concurrency)
  const jobStart = clock()

  const classify = (record) => {
    if (recordHasUsableCoreSignals(record)) {
      summary.succeeded += 1
      return
    }
    summary.failed += 1
    if (record?.status === 'fetch_failed') summary.fetchFailed += 1
    else summary.coreDegraded += 1
  }

  for (let offset = 0; offset < codes.length; offset += batchSize) {
    // Stop starting batches once the time budget is spent — write the partial
    // snapshot rather than risk the platform/curl killing the whole run.
    if (clock() - jobStart >= maxJobMs) {
      summary.skippedTimeBudget = codes.length - offset
      logger.warn?.(
        `[collect-chips] time budget ${maxJobMs}ms reached at ${offset}/${total}; ` +
          `skipping ${summary.skippedTimeBudget} remaining`
      )
      break
    }
    const batch = codes.slice(offset, offset + batchSize)
    logger.info?.(
      `[collect-chips] ${offset + 1}-${offset + batch.length}/${total} start ${batch.join(',')}`
    )

    const results = await Promise.allSettled(
      batch.map((code) =>
        Promise.resolve().then(() =>
          buildRecord(code, {
            date: snapshotDate,
            startDate: windowStart,
            endDate: windowEnd,
            includePriceSanity,
            priceStartDate: priceWindowStart,
            priceEndDate: priceWindowEnd,
          })
        )
      )
    )

    results.forEach((result, index) => {
      const code = batch[index]
      if (result.status === 'fulfilled') {
        const record = normalizeRecord(code, result.value)
        holdings[code] = record
        classify(record)
        return
      }

      const failedRecord = fetchFailedRecord(code, result.reason)
      holdings[code] = failedRecord
      classify(failedRecord)
      logger.error?.(`[collect-chips] ${code} failed:`, result.reason)
    })

    const processed = Math.min(offset + batch.length, total)
    if (processed < total && pauseMs > 0) {
      logger.info?.(`[collect-chips] sleeping ${pauseMs}ms before next batch`)
      await sleepFn(pauseMs)
    }
  }

  if (total > 0 && summary.succeeded === 0) {
    throw buildAllFailedError(summary)
  }

  const payload = {
    date: snapshotDate,
    generatedAt,
    holdings,
    meta: {
      source: 'collect-chips-cron',
      coreUniverseCodes: codes,
      total: summary.total,
      failed: summary.failed,
      fetchFailed: summary.fetchFailed,
      coreDegraded: summary.coreDegraded,
      skippedNonStock: summary.skippedNonStock,
      skippedTimeBudget: summary.skippedTimeBudget,
    },
  }

  try {
    await writeSnapshot(snapshotDate, payload)
  } catch (error) {
    throw buildWriteFailedError(summary, error)
  }

  // Keep the daily cache self-bounding: drop snapshots older than retainDays so
  // it never accumulates one blob/day forever on the VM disk. Best-effort —
  // a prune failure must NOT fail the cron (the snapshot already wrote).
  try {
    const pruned = await pruneSnapshots(retainDays)
    summary.pruned = Array.isArray(pruned?.deleted) ? pruned.deleted.length : 0
  } catch (error) {
    summary.pruneError = String(error?.message || error).slice(0, 200)
  }

  return summary
}

export function resolveRequestOrigin(req) {
  return resolveInternalApiOrigin(req)
}

export async function handleCollectChips(req, res, options = {}) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') return res.status(200).end()
  if (!['GET', 'POST'].includes(req.method)) {
    return res.status(405).json({ error: 'Method not allowed' })
  }
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' })

  const result = await runCollectChipsJob({ ...options, origin: resolveRequestOrigin(req) })
  return res.status(result.status).json(result.body)
}

// Both entry points cross the same market calendar gate. Only the HTTP wrapper
// handles authentication. A historical CLI run must never advance today's marker.
export async function runCollectChipsJob(options = {}) {
  const logger = options.logger || console
  const clock = typeof options.clock === 'function' ? options.clock : () => Date.now()
  // F-#133: wrap work + marker writes inside withCronLock. The per-portfolio CAS writes and
  // the cron marker must be serialized with any in-flight prior run. Tests may inject a
  // no-op withCronLock implementation via options to bypass the lock for unit isolation.
  const withCronLockImpl = options.withCronLock || options.withLock || defaultWithCronLock
  try {
    const result = await withCronLockImpl(CRON_LOCK_NAME, { ttlMs: CRON_LOCK_TTL_MS }, async () => {
      try {
        const handlerStartedAt = clock()
        const runNow = options.now ? new Date(options.now) : new Date()
        // #1386: core, focus and sectorFlow all write under this one key, so a day the
        // calendar proves closed stops here, before anything is loaded or written.
        const snapshotDate = options.date || todayTaipeiIso(runNow)
        const closedStatus = provenClosedMarketStatus(snapshotDate)
        if (closedStatus) {
          const heartbeatCarried = await carryClosedDayHeartbeat(runNow, options)
          logger.info?.(`[collect-chips] skip ${snapshotDate}: market ${closedStatus}`)
          return {
            status: 200,
            body: {
              date: snapshotDate,
              status: 'skipped',
              reason: MARKET_CLOSED_DAY_REASON,
              calendarStatus: closedStatus,
              heartbeatCarried,
            },
          }
        }
        const attemptId = randomUUID()
        const attemptedAt = runNow.toISOString()
        const origin = options.origin
        const loadTrackedStocksImpl = options.loadTrackedStocks || loadTrackedStocks
        const trackedResult = await loadTrackedStocksImpl({ logger, origin })
        const summary = await collectChipsSnapshots({
          trackedStocks: trackedResult?.trackedStocks || trackedResult,
          buildRecord: options.buildRecord,
          writeSnapshot: options.writeSnapshot,
          pruneSnapshots: options.pruneSnapshots,
          retainDays: options.retainDays,
          concurrency: options.concurrency,
          pauseMs: options.pauseMs,
          maxJobMs: options.maxJobMs,
          clock: options.clock,
          sleepFn: options.sleepFn,
          logger,
          date: snapshotDate,
          startDate: options.startDate,
          endDate: options.endDate,
          includePriceSanity: options.includePriceSanity,
          priceStartDate: options.priceStartDate,
          now: runNow,
        })

        const focusNow = runNow
        const focusDate = summary.date

        // ── W1 focus phase (R31 contract) ──────────────────────────────────────
        // AFTER the core snapshot wrote: compute per-portfolio §3 focus cards and
        // PATCH them in (separate CAS field-patch — a focus failure can never
        // corrupt the core holdings snapshot). Primary portfolio guaranteed first;
        // a hard deadline degrades the rest to null instead of starving the job.
        try {
          const allRecords = Array.isArray(trackedResult?.records) ? trackedResult.records : []
          // Live-run finding (2026-06-13 manual trigger): `records` carries EVERY
          // pid-scoped blob ever written — 114 portfolios incl. dead/test ones —
          // so an unfiltered focus pass computed 114 payloads (333 cards). Focus
          // only the registry's ACTIVE portfolios, deduped by id (first record =
          // the freshest live-sync blob wins).
          const activeIds = Array.isArray(trackedResult?.activePortfolioIds)
            ? new Set(trackedResult.activePortfolioIds)
            : null
          const seenPids = new Set()
          const records = allRecords.filter((record) => {
            if (!record?.portfolioId || seenPids.has(record.portfolioId)) return false
            if (activeIds && activeIds.size > 0 && !activeIds.has(record.portfolioId)) return false
            seenPids.add(record.portfolioId)
            return true
          })
          if (records.length !== allRecords.length) {
            logger.info?.(
              `[collect-chips] focus scope: ${records.length}/${allRecords.length} records (active portfolios only)`
            )
          }
          if (records.length > 0) {
            const focusStart =
              options.priceStartDate ||
              computeStartDateForTrailingWindow(focusDate, PRICE_SANITY_CALENDAR_DAYS_BACK)
            const portfolios = records.map((record) => {
              const deduped = dedupeTrackedStocks(record.trackedStocks)
              return {
                portfolioId: record.portfolioId,
                stocks: deduped.filter(
                  (stock) =>
                    !SKIPPED_TARGET_PRICE_INSTRUMENT_TYPE_KEYS.has(getInstrumentTypeKey(stock))
                ),
                // FULL pre-denylist universe (incl. warrants/ETF) — the endpoint's
                // empty-cards scope check needs to know the scan covered every code
                // a request may ask for (Codex R44 B2).
                universeCodes: deduped.map((stock) => String(stock.code)),
              }
            })
            const computeFocusImpl = options.computeFocus || computeFocusSeriesByPortfolio
            const focusSeriesByPortfolio = await computeFocusImpl({
              portfolios,
              primaryPortfolioId: options.primaryPortfolioId || 'me',
              snapshotDate: focusDate,
              startDate: focusStart,
              generatedAt: focusNow.toISOString(),
              // Focus gets its own slice AFTER the core budget; keep it tight so the
              // systemd curl (300s) is never threatened.
              deadlineMs: Date.now() + (options.focusBudgetMs ?? 45_000),
              deps: { logger },
            })
            const patchImpl = options.patchSnapshot || patchChipsSnapshot
            await patchImpl(focusDate, { focusSeriesByPortfolio })
            summary.focusPortfolios = Object.keys(focusSeriesByPortfolio).length
            summary.focusCards = Object.values(focusSeriesByPortfolio).reduce(
              (n, p) => n + (p?.cards?.length || 0),
              0
            )
          }
        } catch (error) {
          // Best-effort by contract: log + surface in summary, never fail the cron.
          summary.focusError = String(error?.message || error).slice(0, 200)
          logger.warn?.('[collect-chips] focus phase failed (core snapshot unaffected):', error)
        }

        // ── W2-B sectorFlow phase ───────────────────────────────────────────────
        // Market-level sector flow is an additive section: compute after focus and
        // patch by top-level field. Timeout/build/CAS failures surface in the summary
        // only; core snapshot success and the cron marker policy remain unchanged.
        const sectorBudgetMs = options.sectorBudgetMs ?? SECTOR_FLOW_BUDGET_MS
        const outerBudgetMs = options.sectorOuterBudgetMs ?? OUTER_CRON_BUDGET_MS
        const skipped =
          summary.skippedTimeBudget > 0 ||
          !hasSectorBudget({ startedAtMs: handlerStartedAt, clock, sectorBudgetMs, outerBudgetMs })
        let sectorFlow
        let sectorError
        let failedStage = /** @type {'catalog'|'build'} */ ('build')
        const sources = { catalog: null, close: null, institutional: null }
        if (skipped) {
          summary.sectorFlowError = 'budget_exhausted'
          logger.warn?.('[collect-chips] sectorFlow skipped: budget_exhausted')
        } else {
          try {
            const targetDates = computeTrailingTradingDates(summary.date, 5)
            const calendarUnknownDates = targetDates.filter(
              (date) => classifyMarketDateFor(date, 'TWSE').status === 'unknown'
            )
            summary.calendarUnknownDates = calendarUnknownDates
            const buildSectorFlowImpl = options.buildSectorFlow || buildSectorFlow
            const sectorDeadlineMs = performance.now() + sectorBudgetMs
            sectorFlow = await withDeadline(
              buildSectorFlowImpl({
                targetDates,
                fetchCatalog: async () => {
                  failedStage = 'catalog'
                  const rows = await fetchListedStocksCatalog()
                  if (!Array.isArray(rows) || rows.length === 0) {
                    const error = new Error('Sector-flow catalog is unavailable or empty')
                    error.code = 'catalog-empty'
                    throw error
                  }
                  sources.catalog = 'twse:t187ap03_L'
                  failedStage = 'build'
                  return rows
                },
                now: focusNow,
              }),
              sectorBudgetMs,
              'sectorFlow'
            )
            // Timer callbacks can lag behind promise microtasks when the event
            // loop is blocked. Reject late completion by monotonic elapsed time.
            if (performance.now() >= sectorDeadlineMs) {
              const error = new Error('sectorFlow completed after deadline')
              error.code = 'timeout'
              throw error
            }
            if (!sectorFlow || !Array.isArray(sectorFlow.rows)) {
              throw new Error('sectorFlow builder returned an invalid payload')
            }
            sectorFlow = {
              ...sectorFlow,
              provenance: { ...sectorFlow.provenance, calendarUnknownDates },
            }
          } catch (error) {
            sectorError = error
            sectorFlow = undefined
            logger.warn?.(
              '[collect-chips] sectorFlow phase failed (core snapshot unaffected):',
              error
            )
          }
        }
        // Clamp wall-clock rollback for the schema's nondecreasing timestamps;
        // these timestamps do not certify duration or cross-writer order.
        const attempt = buildSectorFlowAttempt({
          attemptId,
          requestedTradingDay: summary.date,
          attemptedAt,
          completedAt: new Date(Math.max(Date.now(), runNow.getTime())).toISOString(),
          sectorFlow,
          error: sectorError,
          failedStage,
          skipped,
          sources,
        })
        if (attempt.status === 'failed') summary.sectorFlowError = attempt.errors[0].reason
        if (attempt.status === 'empty') summary.sectorFlowError = 'sector-empty'
        summary.sectorFlowAttemptOutcome = attempt
        // Exactly one finalization after the deadline race. Late builds have no
        // commit continuation; metadata/storage failure cannot enter core catch.
        try {
          const fields = sectorFlowAttemptFields(sectorFlow, attempt)
          const patchImpl = options.patchSnapshot || patchChipsSnapshot
          await patchImpl(summary.date, fields)
          if (fields.sectorFlow) {
            summary.sectorFlowRows = fields.sectorFlow.rows.length
            summary.sectorFlowCoverage = fields.sectorFlow.provenance?.coverage?.mode ?? null
          }
        } catch (error) {
          summary.sectorFlowPersistenceError = 'sector-outcome-write-failed'
          summary.sectorFlowError ??= 'sector-outcome-write-failed'
          logger.warn?.(
            '[collect-chips] sector outcome write failed (core snapshot unaffected):',
            error
          )
        }

        // Honest monitoring (2026-06-13 reconciled policy — evaluateChipsCronOutcome
        // in api/_lib/chips/cron-outcome.js, three-way signed off in
        // .tmp/chips-cron-threshold/discussion.md R1-R5). A written snapshot that
        // serves most stocks is a SUCCESS: the endpoint live-fetches the few
        // degraded/missing codes on demand. We only hard-fail on signals that mean
        // "ops must act" — the job ran out of time budget (codes never ran), a heavy
        // upstream outage (fetch_failed cap), or broad degradation (usable-ratio
        // floor). A couple of thin stocks missing a margin/inst source (coreDegraded)
        // is normal data reality and stays GREEN, so the marker stops crying wolf
        // daily. (succeeded===0 / write-fail already threw upstream at :278/:300.)
        const outcome = evaluateChipsCronOutcome(summary, options)
        if (!outcome.ok) {
          const error = buildPartialFailureError(summary, outcome.reason)
          await markChipsCronFailure(error, options)
          return {
            status: 500,
            body: {
              ...summary,
              status: outcome.status,
              reason: outcome.reason,
              error: error.message,
            },
          }
        }

        const markSuccessImpl = options.markCronSuccessImpl || markCronSuccess
        await markSuccessImpl(CRON_JOB, getCronMarkerOptions(options))
        // Snapshot is serveable. Surface honest degradation in the response body +
        // log NOW; the server-health amber rendering (which will consume status +
        // degradedReason from the success marker) is the immediate fast-follow PR.
        if (outcome.status === 'degraded') {
          logger.warn?.(
            `[collect-chips] snapshot written, degraded (${outcome.reason}): ` +
              `${summary.coreDegraded} coreDegraded / ${summary.fetchFailed} fetchFailed / ` +
              `focusError=${Boolean(summary.focusError)}`
          )
        }
        return {
          status: 200,
          body: { ...summary, status: outcome.status, degradedReason: outcome.reason },
        }
      } catch (error) {
        logger.error?.('[collect-chips] handler failed:', error)
        await markChipsCronFailure(error, options)
        return {
          status: 500,
          body: {
            ...(error?.summary || {}),
            error: error?.message || 'collect chips failed',
          },
        }
      }
    })
    return result
  } catch (lockError) {
    if (lockError?.code === 'ELOCKED') {
      return {
        status: 409,
        body: {
          ok: false,
          status: 'locked',
          error: 'ELOCKED',
          message: 'collect-chips already running',
          holder: lockError.holder || null,
        },
      }
    }
    logger.error?.('[collect-chips] cron lock failed:', lockError)
    return {
      status: 500,
      body: {
        ok: false,
        status: 'failed',
        error: 'cron_lock_failed',
      },
    }
  }
}

export default async function handler(req, res, options = {}) {
  return handleCollectChips(req, res, options)
}
