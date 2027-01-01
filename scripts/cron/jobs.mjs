import { fork } from 'node:child_process'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { withCronLock } from '../../api/_lib/cron-lock.js'
import {
  loadActivePortfolioIds,
  loadPortfolioHoldings,
} from '../../api/cron/snapshot-portfolios.js'
import { isTradingDay, resolveLastTradingDayKey } from '../../src/lib/market.js'
import { markCronOutcome } from '../../src/lib/cronLastSuccess.js'
import { readLastSuccess, writeLastSuccess } from '../../api/_lib/last-success-store.js'
import { internalFetch } from './in-process.mjs'
import { privateLogger, reportError, safeDiagnostic } from './diagnostics.mjs'
import { snapshotFiles } from './snapshot-files.mjs'

async function tracked() {
  const { loadTrackedStocksWithFallback } = await import('../../api/_lib/tracked-stocks.js')
  const { trackedStocks } = await loadTrackedStocksWithFallback({
    token: '',
    allowSeedDataFallback: false,
    logger: privateLogger('tracked-stocks'),
  })
  if (!trackedStocks?.length) throw new Error('missing tracked stocks')
  return trackedStocks
}

const SAFE_DAILY_FAILURE_REASONS = new Set([
  'close_price_not_today',
  'no_price_data',
  'holdings_unreadable',
  'no_holdings',
  'no_report',
  'datasets_not_ready',
  'before_confirmation_cutoff',
])

function isCorruptHoldingsError(error) {
  if (!error || typeof error !== 'object') return false
  return (
    error.name === 'RemoteCorruptError' ||
    error.name === 'LocalCorruptError' ||
    error.code === 'REMOTE_CORRUPT' ||
    error.code === 'LOCAL_CORRUPT' ||
    error.code === 'SNAPSHOT_READ_ERROR'
  )
}

function pickDailyFailureReason(result, fallback = null) {
  const rows = Array.isArray(result?.results) ? result.results : []
  for (const row of rows) {
    const code = String(row?.reason || '').trim()
    if (SAFE_DAILY_FAILURE_REASONS.has(code)) return code
  }
  return fallback
}

async function marked(job, now, work, failureReason) {
  return withCronLock(job, { ttlMs: 60 * 60 * 1000 }, async () => {
    const record = (produced, error) =>
      markCronOutcome(job, {
        produced,
        now,
        error,
        access: 'private',
        readLastSuccessImpl: readLastSuccess,
        writeLastSuccessImpl: writeLastSuccess,
        logger: privateLogger(job),
      })
    let produced
    try {
      produced = await work()
    } catch (error) {
      // Private markers persist error.message verbatim, so pass the safe
      // description and preserve the original exception for the caller.
      try {
        const markerError = new Error(safeDiagnostic(error))
        if (failureReason) {
          const safeReason = failureReason()
          if (safeReason) markerError.reason = safeReason
        }
        await record(false, markerError)
      } catch (markerError) {
        reportError(job + ' marker', markerError)
      }
      throw error
    }
    const error = produced ? null : new Error('incomplete daily job')
    if (error && failureReason) error.reason = failureReason()
    await record(produced, error)
    return produced
  })
}

// Private failure markers keep structured reasons. Never retain codes, messages,
// dates or the original roster order. Unknown empties lack a day count.
function warmFailure(result, cacheMissing = 0) {
  function summarize(rows = []) {
    const missingDays = rows.map((row) =>
      Array.isArray(row.missingDays) ? row.missingDays.length : null
    )
    missingDays.sort((a, b) => (a ?? -1) - (b ?? -1))
    return { count: rows.length, missingDays }
  }
  return {
    unknownEmpty: summarize(result.unknowns),
    incomplete: summarize(result.incomplete),
    coverageGaps: summarize(result.coverageGaps),
    failures: result.failures?.length ?? 0,
    deferred: result.deferred ?? 0,
    cacheMissing,
  }
}

export function resolveHpiTargetDate(day) {
  const prevCalendarDay = new Date(Date.parse(day + 'T00:00:00Z') - 86400000)
    .toISOString()
    .slice(0, 10)
  const target = resolveLastTradingDayKey(prevCalendarDay)
  return target && target <= prevCalendarDay && isTradingDay(target) ? target : null
}

async function runHpi({
  day,
  root,
  now,
  runSupervisor: runSupervisorImpl,
  readHead: readHeadImpl,
  log,
}) {
  const target = resolveHpiTargetDate(day)
  if (!target) return false
  const { readHoldingsEvidence } = await import('../../api/_lib/holdings-evidence-store.js')
  const { readClosePrices } = await import('../../api/_lib/close-price-store.js')
  const { writeTextFile } = await import('../../api/_lib/local-json-store.js')
  const runSupervisor =
    runSupervisorImpl ?? (await import('../compute-holdings-price-index.mjs')).runSupervisor
  // Do not let an early/manual run create a permanent holdings_missing record.
  const { resolveMetricStoragePolicyId } = await import('../../api/_lib/portfolio-policy.js')
  const ids = (await loadActivePortfolioIds({ strict: true })).filter(
    (id) => resolveMetricStoragePolicyId(id) != null
  )
  if (!ids.length) return false
  // Refuse to auto-bootstrap canonical HPI before the first manual promote.
  // A read failure must fail closed rather than look like an unbootstrapped store.
  const readHead =
    readHeadImpl ?? (await import('../../api/_lib/holdings-price-index-store.js')).readHead
  let hasCanonicalHead = false
  for (const id of ids) {
    let head
    try {
      head = await readHead('canonical', id)
    } catch (error) {
      reportError('holdings-price-index canonical head', error)
      return false
    }
    if (head?.payload) hasCanonicalHead = true
  }
  if (!hasCanonicalHead) {
    const writeLog = log ?? ((line) => process.stderr.write(line + '\n'))
    writeLog('holdings-price-index 正式區還沒啟用，要先手動跑一次')
    return false
  }
  if ((await readClosePrices(target))?.date !== target) return false
  for (const id of ids) if (!(await readHoldingsEvidence(id, target))) return false
  const code = await runSupervisor({
    argv: ['--mode', 'promote', '--target-date', target],
    now: () => now.getTime(),
    // The worker speaks IPC. Its diagnostic stderr can include private roster data.
    fork: (module, args, options) =>
      fork(module, args, { ...options, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }),
    writeLine: (line) => writeTextFile(path.join(root, 'hpi-receipts', day + '.json'), line + '\n'),
    log: () => {},
  })
  return code === 0
}

async function localReport(job, ctx) {
  const { now, root } = ctx
  const { runServerHealthReport } = await import('../server-health-report.mjs')
  const serverHealthRunner = ({ writeFiles }) =>
    runServerHealthReport({
      now,
      writeFiles,
      localRoot: root,
      outputDir: path.join(root, 'server-health'),
    })
  if (job === 'server-health') {
    const { report, output } = await serverHealthRunner({ writeFiles: true })
    if (!report.ok && output && report.summary) {
      ctx.recordReportSummary?.({
        total: report.summary.total,
        failed: report.summary.failed,
      })
    }
    return report.ok
  }
  const { runDeepScan } = await import('../deep-scan.mjs')
  const { report, output } = await runDeepScan({
    now,
    targets: [{ name: 'local', apiOrigin: 'local', publicOrigin: 'local' }],
    serverHealthRunner,
    outputDir: path.join(root, 'deep-scan'),
  })
  if (report.problems.length > 0 && output) {
    const healthSummary = report.evidence?.serverHealth?.[0]?.summary
    ctx.recordReportSummary?.({
      total: healthSummary?.total,
      failed: report.problems.length,
    })
  }
  return report.problems.length === 0
}

export async function executeJob(job, ctx) {
  const { now, day, root } = ctx
  const logger = privateLogger(job)
  if (job.startsWith('warm-finmind-dataset@')) {
    const dataset = job.split('@')[1]
    const { runWarmer, shouldMarkWarmSuccess } =
      await import('../../api/cron/warm-finmind-dataset.js')
    const { readDayCacheEntry } = await import('../../api/_lib/finmind-day-cache.js')
    let gaps
    const warm = async () => {
      // Validate the same SSD override used by the API before issuing requests.
      const { resolveFinmindPriceCacheDir } = await import('../../api/finmind.js')
      const cacheDir = resolveFinmindPriceCacheDir()
      // Only the query window changes. Cache I/O, TTL and maintenance use wall time.
      const windowEnd = ctx.historical ? new Date(day + 'T22:00:00+08:00') : now
      const codes = (await tracked()).map((stock) => stock.code)
      const retriedTargets = new Map()
      const result = await runWarmer({
        dataset,
        logger,
        now: windowEnd,
        origin: 'https://internal.invalid',
        fetchImpl: internalFetch,
        codes,
        onRetriedTargetRow({ code, row, startedAt }) {
          retriedTargets.set(code, { row, startedAt })
        },
      })
      if (!shouldMarkWarmSuccess(result)) {
        gaps = warmFailure(result)
        return false
      }
      // The API can return good data after a failed cache write. Require each
      // positive day's file, except for evidence-backed empty responses.
      // For retried codes, also require the on-disk row to match this retry's
      // write time and content so a stale file from attempt 1 cannot mask it.
      const empty = new Set(result.confirmedEmptyEvidence?.map((entry) => entry.code))
      let cacheMissing = 0
      for (const code of codes) {
        if (empty.has(code)) continue
        const entry = await readDayCacheEntry(cacheDir, dataset, code, day, { now })
        if (!entry?.row) {
          cacheMissing++
          continue
        }
        const retried = retriedTargets.get(code)
        if (
          retried &&
          (entry.ts < retried.startedAt || !isDeepStrictEqual(entry.row, retried.row))
        ) {
          cacheMissing++
        }
      }
      if (cacheMissing) {
        gaps = warmFailure(result, cacheMissing)
        return false
      }
      const evidence = result.confirmedEmptyEvidence
      if (evidence?.length) ctx.recordInstrumentEvidence?.(evidence)
      if (result.retriedCount > 0) ctx.recordRetriedCount?.(result.retriedCount)
      return true
    }
    const name = 'warm-finmind-' + dataset
    // A historical warm must not advance today's freshness marker.
    return ctx.historical
      ? withCronLock(name, { ttlMs: 60 * 60 * 1000 }, warm)
      : marked(name, now, warm, () => gaps)
  }
  switch (job) {
    case 'collect-close': {
      const { collectClosePrices } = await import('../../api/cron/collect-close.js')
      return marked(job, now, async () => {
        const summary = await collectClosePrices({
          now,
          logger,
          loadPortfolioHoldingsImpl: (id, opts) =>
            loadPortfolioHoldings(id, { ...opts, fetchImpl: internalFetch }),
        })
        const ok =
          summary.status === 'ok' &&
          summary.priceCount > 0 &&
          summary.payload?.meta?.universeCoverage?.status === 'complete'
        if (ok) {
          const missingCount = Math.max(0, (summary.total || 0) - (summary.priceCount || 0))
          if (missingCount > 0) ctx.recordMissingCloseCount?.(missingCount)
        }
        return ok
      })
    }
    case 'collect-news': {
      const { runNewsJob } = await import('../../api/cron/collect-news.js')
      const { status, body } = await runNewsJob({ token: '', allowSeedDataFallback: false })
      return status === 200 && body.ok && !body.outcome
    }
    case 'collect-daily-events': {
      const { runDailyEventsJob } = await import('../../api/cron/collect-daily-events.js')
      const { status, body } = await runDailyEventsJob({ today: now, blobToken: '' })
      return status === 200 && body.ok && !body.deferred
    }
    case 'collect-target-prices':
    case 'compute-valuations':
      return marked(job, now, async () => {
        const trackedStocks = await tracked()
        const result =
          job === 'collect-target-prices'
            ? await (
                await import('../../api/cron/collect-target-prices.js')
              ).collectTargetPriceSnapshots({ trackedStocks, logger, fetchImpl: internalFetch })
            : await (
                await import('../../api/cron/compute-valuations.js')
              ).collectValuationSnapshots({ trackedStocks, now, logger })
        return result.succeeded > 0 && !result.failed && !result.deferred
      })
    case 'finmind-health': {
      const { runFinMindHealthCheck } = await import('../../api/cron/finmind-health.js')
      const { writeFinMindHealthMarker } = await import('../../api/_lib/finmind-health-store.js')
      const { isFinMindMaintenanceError } = await import('../../api/_lib/finmind-maintenance.js')
      try {
        return (await runFinMindHealthCheck({ now, logger })).markerCount > 0
      } catch (error) {
        if (!isFinMindMaintenanceError(error)) {
          await writeFinMindHealthMarker(
            {
              key: 'finmind-health-check-failed',
              severity: 'critical',
              checkedAt: new Date(now).toISOString(),
              error: safeDiagnostic(error),
            },
            { logger, now }
          ).catch((markerError) => reportError('finmind-health marker', markerError))
        }
        throw error
      }
    }
    case 'generate-daily-analysis': {
      let reason = null
      return marked(
        job,
        now,
        async () => {
          const {
            generateDailyAnalyses,
            resolveGenerateCronOutcome,
            loadLatestLocalStorageSnapshot,
          } = await import('../../api/cron/generate-daily-analysis.js')
          let result
          try {
            result = await generateDailyAnalyses({
              now,
              logger,
              mode: 'fixed',
              fetchImpl: internalFetch,
              loadLatestSnapshot: async (opts) => {
                const snapshot = await loadLatestLocalStorageSnapshot(opts)
                return snapshot?.resolvedDate === day ? snapshot : null
              },
            })
          } catch (error) {
            if (isCorruptHoldingsError(error)) reason = 'holdings_unreadable'
            throw error
          }
          const ok =
            !result.failed &&
            resolveGenerateCronOutcome(result)?.produced === true &&
            result.results.some(
              (row) =>
                row.reason === 'already_generated' ||
                row.reason === 'existing_report_better' ||
                (['generated', 'retried'].includes(row.status) &&
                  ['succeeded', 'partial'].includes(row.analysisStatus))
            )
          if (!ok) reason = pickDailyFailureReason(result)
          return ok
        },
        () => reason
      )
    }
    case 'confirm-daily-report': {
      let reason = null
      return marked(
        job,
        now,
        async () => {
          const {
            confirmDailyReports,
            fetchDailyConfirmationDossier,
            isPastDailyConfirmationCutoff,
            resolveConfirmCronOutcome,
          } = await import('../../api/cron/confirm-daily-report.js')
          if (!isPastDailyConfirmationCutoff(now)) {
            reason = 'before_confirmation_cutoff'
            return false
          }
          let result
          try {
            result = await confirmDailyReports({
              now,
              logger,
              fetchDossierData: (code, opts) =>
                fetchDailyConfirmationDossier(code, { ...opts, fetchImpl: internalFetch }),
            })
          } catch (error) {
            if (isCorruptHoldingsError(error)) reason = 'holdings_unreadable'
            throw error
          }
          const ok =
            resolveConfirmCronOutcome(result)?.produced === true &&
            !result.deferred &&
            !result.failed &&
            !result.stillT0 &&
            result.results.some(
              (row) => row.status === 'upgraded' || row.reason === 'already_confirmed'
            )
          if (!ok) reason = pickDailyFailureReason(result)
          return ok
        },
        () => reason
      )
    }
    case 'daily-snapshot': {
      const { runSnapshotWorker } =
        await import('../../agent-bridge-standalone/workers/snapshot-worker.mjs')
      const result = await runSnapshotWorker({
        now,
        ...snapshotFiles(root),
        logger,
        fetchImpl: internalFetch,
      })
      return result.ok && result.snapshotDate === day && result.benchmarkLane?.keyWritten === true
    }
    case 'morning-note': {
      const { runMorningNoteWorker } =
        await import('../../agent-bridge-standalone/workers/morning-note-worker.mjs')
      const result = await runMorningNoteWorker({ now, logger, fetchImpl: internalFetch })
      if (!result.skipped && result.status === 'failed') {
        const ownerNote = result.portfolios?.me
        const reasons = Array.isArray(ownerNote?.staleReasons)
          ? ownerNote.staleReasons
          : Array.isArray(result.staleReasons)
            ? result.staleReasons
            : []
        if (reasons.includes('holdings_missing')) throw new Error('missing local holdings')
        if (reasons.includes('holdings_unreadable'))
          throw new Error('read failed: holdings_unreadable')
        if (reasons.includes('close_prices_missing')) throw new Error('no close-price snapshot')
        throw new Error(`morning-note failed: ${reasons[0] || 'unknown'}`)
      }
      return !result.skipped && result.marketDate === day
    }
    case 'holdings-price-index':
      return runHpi(ctx)
    case 'benchmark-lane-verify': {
      const { loadBenchmarkTelegramEnv, runBenchmarkLaneVerification } =
        await import('../verify-benchmark-price-return.mjs')
      const telegramEnv = await loadBenchmarkTelegramEnv(process.env)
      return (await runBenchmarkLaneVerification({ now, scheduled: true, telegramEnv, logger })).ok
    }
    case 'chips-correctness-gate': {
      const { isChipsCorrectnessGateComplete, runChipsCorrectnessCron } =
        await import('../chips-correctness-cron.mjs')
      const result = await runChipsCorrectnessCron({
        now,
        deps: { logger },
        reconcileDryRun: false,
        mutationDryRun: true,
        outputDir: path.join(root, 'chips-correctness'),
      })
      return isChipsCorrectnessGateComplete(result)
    }
    case 'collect-corporate-action-preannouncements': {
      const { runCollectCorporateActionPreannouncements } =
        await import('../collect-corporate-action-preannouncements.mjs')
      const result = await runCollectCorporateActionPreannouncements({
        now,
        runKind: 'scheduled-slot',
      })
      return result.valid > 0 && result.valid === result.results.length
    }
    case 'server-health':
    case 'deep-scan':
      return localReport(job, ctx)
    default:
      throw new Error('unregistered daily job')
  }
}
