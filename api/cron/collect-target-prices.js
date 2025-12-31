import { buildInternalAuthHeaders } from '../_lib/auth-middleware.js'
import { readLastSuccess, writeLastSuccess } from '../_lib/last-success-store.js'
import { buildSilentDropFailure, recordSilentDrop } from '../_lib/silentDropLog.js'
import { resolveInternalApiOrigin } from '../_lib/signed-url.js'
import { writeTargetPriceSnapshot } from '../_lib/target-prices-store.js'
import { readAnalystReportsSnapshot } from '../_lib/analyst-reports-store.js'
import { buildTargetPriceSnapshot } from '../_lib/target-price-snapshot.js'
import { blobList } from '../_lib/vercel-blob-store.js'
import {
  dedupeTrackedStocks,
  getBlobToken,
  loadTrackedStocksWithFallback,
  normalizeTrackedStock,
  extractTrackedStocksFromPayload,
  getFallbackTrackedStocks,
} from '../_lib/tracked-stocks.js'
import { markCronFailure, markCronSuccess } from '../../src/lib/cronLastSuccess.js'
import { withCronLock } from '../_lib/cron-lock.js'
import { isSkippedTargetPriceInstrumentType } from '../../src/lib/instrumentTypes.js'
// Phase 6.4 R13 (Codex R12 P1 fix): hardened scalar parser to reject
// non-scalar inputs (Symbol/Array/Object/Date/boolean) at the boundary.
// Pre-R13 used `Number()` directly which mints `true → 1`, `[1200] → 1200`,
// `{valueOf: () => 2} → 2`, `new Date() → epoch ms`. Codex empirically
// reproduced malformed analyst rows minting to the dossier downstream.

export {
  normalizeTrackedStock,
  dedupeTrackedStocks,
  extractTrackedStocksFromPayload,
  getFallbackTrackedStocks,
} from '../_lib/tracked-stocks.js'

const PROCESSING_PAUSE_MS = 250
const CRON_JOB = 'collect-target-prices'
// Per-call bound for ONE analyst-reports refresh POST. The handler polls the VM job up to its own ~190s budget
// then returns 503, so this must exceed that (or it would spuriously abort a legitimately-polling handler) while
// still capping a hung connection. In the loop it is further clamped to the remaining overall budget.
const FETCH_ANALYST_TIMEOUT_MS = 200 * 1000
// Overall cron deadline: stop STARTING new stocks past this so the whole run returns well under the systemd 300s
// budget, leaving room to write the success/failure marker and clean up. Deferred stocks converge next run + via
// the VM worker's own target materialization — nothing is lost.
const OVERALL_DEADLINE_MS = 270 * 1000
// Headroom RESERVED, per stock, for the work that happens AFTER the refresh POST returns: the accepted-analyst
// re-read (GCS metadata+download) + the generation-guarded target write (read-before-write + save). A
// stock is only started when this much budget remains, and its refresh is clamped to (remaining − reserve), so the
// WHOLE per-stock lifecycle has room to finish before the overall deadline — not just the fetch.
const POST_FETCH_RESERVE_MS = 60 * 1000
// Hard ceiling for the WHOLE handler (collector loop + success/failure marker), kept just under systemd's 300s so
// the invocation returns and writes its marker instead of being SIGKILLed mid-write and recorded as hung.
const HANDLER_DEADLINE_MS = 295 * 1000
// F-#133: per-VM cross-process lock. Two overlapping target-price collectors would race
// on per-code `target-prices/{code}.json` (CAS generationId write) and the cron marker;
// a slow prior run finishing AFTER a fast fresh run would publish an out-of-order
// marker. The 20-minute TTL is safely above the handler's enforced 295-second ceiling.
const CRON_LOCK_NAME = 'collect-target-prices'
const CRON_LOCK_TTL_MS = 20 * 60 * 1000

// ENFORCE (not just estimate) that a post-deadline-sensitive async op cannot block the run past its budget. The
// reserve above SIZES headroom; this makes it a real ceiling: a contended generation-guarded CAS (up to 3 retry
// rounds of read+save) or a stalled GCS request — which @google-cloud/storage does NOT cap to a small
// per-op timeout — is raced against the remaining budget. On timeout the op is ABANDONED, not cancelled: every
// write here is an idempotent CAS (an older generation can never clobber a newer snapshot), so a late background
// completion is harmless, while the collector/handler returns in time to write its marker. setTimeoutFn /
// clearTimeoutFn are injectable so tests drive the timer deterministically instead of by wall-clock.
export function raceDeadline(
  promise,
  budgetMs,
  label,
  { setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout } = {}
) {
  let timer
  const guard = new Promise((_resolve, reject) => {
    timer = setTimeoutFn(
      () => {
        reject(
          new Error(`${label} exceeded its ${Math.max(1, Math.round(budgetMs))}ms deadline budget`)
        )
      },
      Math.max(1, budgetMs)
    )
    // Never let this watchdog keep the process alive on its own (production long timers).
    if (timer && typeof timer.unref === 'function') timer.unref()
  })
  return Promise.race([promise, guard]).finally(() => clearTimeoutFn(timer))
}

function getCronSecret() {
  return String(process.env.CRON_SECRET || '').trim()
}

function getCronMarkerOptions() {
  return {
    token: getBlobToken(),
    access: 'private',
    readLastSuccessImpl: readLastSuccess,
    writeLastSuccessImpl: writeLastSuccess,
    logger: console,
  }
}

async function markTargetPriceCronFailure(error) {
  try {
    await markCronFailure(CRON_JOB, error, getCronMarkerOptions())
  } catch (markerError) {
    console.error('[collect-target-prices] failed to write failure marker:', markerError)
  }
}

export function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export function isSkippedInstrumentType(type) {
  return isSkippedTargetPriceInstrumentType(type)
}

export async function loadTrackedStocks(options = {}) {
  const result = await loadTrackedStocksWithFallback({ listImpl: blobList, ...options })
  const logger = options.logger || console
  logger.info(`[collect-target-prices] using tracked stocks source=${result.source}`)
  return result
}

// buildTargetPriceSnapshot (including report and aggregate normalization)
// now lives in api/_lib/target-price-snapshot.js so the VM analyst-reports worker can materialize the SAME
// snapshot shape on job completion. Re-exported here to preserve the existing import surface.
export { buildTargetPriceSnapshot }

export function resolveRequestOrigin(req) {
  return resolveInternalApiOrigin(req)
}

async function readJsonSafely(response, { context = 'collect-target-prices.readJsonSafely' } = {}) {
  try {
    return await response.json()
  } catch (error) {
    await recordSilentDrop({
      context,
      reason: 'fetch-failed',
      dataset: 'analyst-reports',
      error,
    })
    return buildSilentDropFailure(error, {
      reason: 'fetch-failed',
      dataset: 'analyst-reports',
    })
  }
}

async function fetchAnalystReports(
  stock,
  { origin, fetchImpl = fetch, timeoutMs = FETCH_ANALYST_TIMEOUT_MS } = {}
) {
  const response = await fetchImpl(new URL('/api/analyst-reports?refresh=1', origin), {
    method: 'POST',
    headers: buildInternalAuthHeaders({
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({
      code: stock.code,
      name: stock.name,
      // Forwarded so the VM worker can stamp the instrument type when it materializes the target-prices
      // snapshot on job completion (the convergence path when this cron's own poll times out into a 503).
      type: stock.type,
    }),
    // Bound the refresh POST — without a deadline a stalled connection (past the handler's own VM poll budget)
    // would pin the cron open indefinitely. AbortSignal.timeout aborts both the connection and the body read.
    signal: AbortSignal.timeout(timeoutMs),
  })

  const payload = await readJsonSafely(response, {
    context: `collect-target-prices.fetchAnalystReports:${stock.code}`,
  })
  if (!response.ok) {
    throw new Error(
      payload?.detail ||
        (payload?.ok === false
          ? `analyst-reports failed (${response.status}): ${payload.error}`
          : payload?.error) ||
        `analyst-reports failed (${response.status})`
    )
  }
  if (payload?.ok === false) {
    throw new Error(payload.error || 'analyst-reports returned invalid JSON')
  }

  return payload || {}
}

export async function putTargetPriceSnapshot(code, snapshot, { token = getBlobToken() } = {}) {
  return writeTargetPriceSnapshot(code, snapshot, { token })
}

export async function collectTargetPriceSnapshots({
  trackedStocks = [],
  origin = 'http://127.0.0.1:3002',
  fetchImpl = fetch,
  writeSnapshot = (code, snapshot) => putTargetPriceSnapshot(code, snapshot),
  readAcceptedAnalystImpl = (code) => readAnalystReportsSnapshot(code),
  pauseMs = PROCESSING_PAUSE_MS,
  sleepFn = sleep,
  now = () => Date.now(),
  overallDeadlineMs = OVERALL_DEADLINE_MS,
  postFetchReserveMs = POST_FETCH_RESERVE_MS,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  logger = console,
} = {}) {
  const timerDeps = { setTimeoutFn, clearTimeoutFn }
  const normalizedStocks = dedupeTrackedStocks(trackedStocks)
  const eligibleCount = normalizedStocks.filter(
    (stock) => !isSkippedInstrumentType(stock.type)
  ).length
  const summary = { processed: 0, succeeded: 0, failed: 0, skipped: 0, deferred: 0 }
  const overallDeadline = now() + overallDeadlineMs

  for (const stock of normalizedStocks) {
    if (isSkippedInstrumentType(stock.type)) {
      summary.skipped += 1
      logger.info(`[collect-target-prices] skipped ${stock.code} ${stock.name} (${stock.type})`)
      continue
    }

    const remainingBudget = overallDeadline - now()
    if (remainingBudget <= postFetchReserveMs) {
      // Not enough budget left to safely finish this stock's WHOLE lifecycle (refresh + accepted re-read + target
      // CAS write + marker) before the overall deadline — stop STARTING new stocks so the run returns under the
      // systemd budget. The deferred stocks converge on the next cron run and via the VM worker's materialization.
      summary.deferred += 1
      logger.info(
        `[collect-target-prices] deferred ${stock.code} ${stock.name} (overall deadline reached)`
      )
      continue
    }

    summary.processed += 1
    logger.info(
      `[collect-target-prices] ${summary.processed}/${eligibleCount} start ${stock.code} ${stock.name}`
    )

    try {
      // Clamp this stock's refresh so that fetch + the reserved post-fetch work both fit in the remaining budget
      // (never longer than the per-call cap). Math.max(1) keeps a positive integer for AbortSignal.timeout even in
      // the sub-millisecond tail — the deferral guard above already guarantees remaining > reserve.
      const perCallTimeout = Math.max(
        1,
        Math.min(FETCH_ANALYST_TIMEOUT_MS, remainingBudget - postFetchReserveMs)
      )
      await fetchAnalystReports(stock, { origin, fetchImpl, timeoutMs: perCallTimeout })

      // A5: materialize target from the ACCEPTED analyst snapshot (re-read), NOT the raw refresh response. An
      // overlapping newer refresh may have won the analyst CAS, making this POST's body a NON-accepted generation
      // — deriving target from it would drift the target keyspace off the analyst authority (analyst=T10 while
      // cron writes target=T9). Reading back the accepted snapshot guarantees target tracks the same generation
      // analyst actually published.
      // Bound the post-fetch re-read AND the target CAS write to the budget still left before the overall
      // deadline. Clamping only the fetch (above) is not enough: a slow/contended re-read or CAS could still push
      // the WHOLE run past systemd's ceiling (Codex F7 re-review). raceDeadline makes the reserve a real ceiling —
      // an op that outruns the budget is abandoned and the stock counts as FAILED, so the collector returns in
      // time to write its marker rather than being SIGKILLed mid-write.
      const accepted = await raceDeadline(
        readAcceptedAnalystImpl(stock.code),
        overallDeadline - now(),
        `${stock.code} accepted re-read`,
        timerDeps
      )
      if (!accepted) {
        // The refresh returned 200 but there is NO accepted analyst snapshot to derive from. This is an anomaly:
        // the VM path awaits worker completion (which writes the snapshot) and a stale-skip implies a NEWER
        // snapshot exists — so a null here means the promised authority was never persisted (e.g. a local-fallback
        // whose GCS write failed and was swallowed). Count it as FAILED so the run's marker reflects reality; do
        // NOT report success or advance the success marker for a stock that persisted nothing.
        summary.failed += 1
        logger.error(
          `[collect-target-prices] ${stock.code} refresh returned 200 but no accepted analyst snapshot was persisted — not writing target`
        )
      } else {
        const snapshot = buildTargetPriceSnapshot({ stock, analystPayload: accepted })
        await raceDeadline(
          writeSnapshot(stock.code, snapshot),
          overallDeadline - now(),
          `${stock.code} target write`,
          timerDeps
        )
        summary.succeeded += 1
        logger.info(
          `[collect-target-prices] ${stock.code} saved (${snapshot.targets.reports.length} targets, ${snapshot.analystReports.items.length} items, source=${snapshot.targets.source}, coverage=${snapshot.targets.coverageState})`
        )
      }
    } catch (error) {
      summary.failed += 1
      logger.error(`[collect-target-prices] ${stock.code} failed:`, error)
    }

    if (summary.processed < eligibleCount && pauseMs > 0 && now() < overallDeadline) {
      logger.info(`[collect-target-prices] sleeping ${pauseMs}ms before next stock`)
      await sleepFn(pauseMs)
    }
  }

  return summary
}

export function isAuthorized(req) {
  const cronSecret = getCronSecret()
  if (!cronSecret) return false
  return req.headers.authorization === `Bearer ${cronSecret}`
}

// Write a cron marker WITHOUT letting a stalled marker write hang the handler past the systemd ceiling. The stocks
// already succeeded/failed regardless of this bookkeeping write; if it cannot finish in the remaining handler
// budget we log and return so the invocation completes cleanly under 300s (the next run re-reconciles the marker)
// rather than being SIGKILLed mid-write and recorded as hung.
export async function writeMarkerBounded(markerFactory, budgetMs, label, timerDeps = {}) {
  try {
    await raceDeadline(markerFactory(), budgetMs, label, timerDeps)
  } catch (error) {
    console.error(
      `[collect-target-prices] ${label} did not complete within the handler budget:`,
      error
    )
  }
}

export default async function handler(req, res) {
  const handlerStart = Date.now()
  const markerBudget = () => HANDLER_DEADLINE_MS - (Date.now() - handlerStart)

  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') return res.status(200).end()
  if (!['GET', 'POST'].includes(req.method)) {
    return res.status(405).json({ error: 'Method not allowed' })
  }
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' })

  // F-#133: wrap work + marker writes inside withCronLock. Two overlapping collectors would
  // race on per-code target-prices CAS writes and the cron marker.
  try {
    const result = await withCronLock(CRON_LOCK_NAME, { ttlMs: CRON_LOCK_TTL_MS }, async () => {
      try {
        const origin = resolveRequestOrigin(req)
        const { trackedStocks } = await loadTrackedStocks({ logger: console, origin })
        const summary = await collectTargetPriceSnapshots({
          trackedStocks,
          origin,
          logger: console,
        })

        // D-#136: per-stock outcome. A single analyst fetch failure used to red-marker the
        // entire cron (500 + failure marker), which hid the successful M-1 refreshes from the
        // walk-back path and punished one flaky upstream call with a full "cron broken" signal.
        // Now: success only when every eligible stock refreshed; partial when at least one
        // succeeded alongside failures (200 + success marker — the cron *ran* and the data it
        // did write is fresh); failure only on a total outage (zero successes with work attempted).
        const succeeded = Number.isFinite(summary.succeeded) ? Math.max(0, summary.succeeded) : 0
        const hasAttempted = (summary.processed || 0) > 0
        const totalOutage = hasAttempted && succeeded === 0

        if (totalOutage) {
          const error = new Error(
            `[collect-target-prices] total outage: 0/${summary.processed} stock refreshes succeeded`
          )
          await writeMarkerBounded(
            () => markTargetPriceCronFailure(error),
            markerBudget(),
            'failure marker'
          )
          return {
            status: 500,
            body: {
              ...summary,
              status: 'failed',
              succeeded,
              error: error.message,
            },
          }
        }

        if (summary.failed > 0) {
          // Partial: most stocks refreshed, some failed. Mark SUCCESS (the cron produced fresh
          // data) but surface the partial shape in the body so operators / the dashboard can
          // see the failed subset and investigate the specific upstream codes.
          await writeMarkerBounded(
            () => markCronSuccess(CRON_JOB, getCronMarkerOptions()),
            markerBudget(),
            'partial success marker'
          )
          return {
            status: 200,
            body: {
              ...summary,
              status: 'partial',
              succeeded,
              failed: summary.failed,
            },
          }
        }

        await writeMarkerBounded(
          () => markCronSuccess(CRON_JOB, getCronMarkerOptions()),
          markerBudget(),
          'success marker'
        )
        return { status: 200, body: summary }
      } catch (error) {
        console.error('[collect-target-prices] handler failed:', error)
        await writeMarkerBounded(
          () => markTargetPriceCronFailure(error),
          markerBudget(),
          'failure marker'
        )
        return {
          status: 500,
          body: { error: error?.message || 'collect target prices failed' },
        }
      }
    })
    return res.status(result.status).json(result.body)
  } catch (lockError) {
    if (lockError?.code === 'ELOCKED') {
      return res.status(409).json({
        ok: false,
        status: 'locked',
        error: 'ELOCKED',
        message: 'collect-target-prices already running',
        holder: lockError.holder || null,
      })
    }
    console.error('[collect-target-prices] cron lock failed:', lockError)
    return res.status(500).json({
      ok: false,
      status: 'failed',
      error: 'cron_lock_failed',
    })
  }
}
