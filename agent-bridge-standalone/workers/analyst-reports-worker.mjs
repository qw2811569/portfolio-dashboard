import { randomUUID } from 'node:crypto'
import {
  assertAnalystSourcesAvailable,
  resolveStockInput,
  runAnalystReportsPipeline,
  writeAnalystReportsSnapshot,
} from '../../api/analyst-reports.js'
import { buildTargetPriceSnapshot } from '../../api/_lib/target-price-snapshot.js'
import { writeTargetPriceSnapshot } from '../../api/_lib/target-prices-store.js'

function serializeJob(job) {
  if (!job) return null
  return {
    jobId: job.jobId,
    status: job.status,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    code: job.code,
    name: job.name,
    error: job.error,
    result: job.result,
  }
}

// Keep completed/failed jobs briefly so a late status poll can still read the terminal result, then evict them
// so the in-memory jobs Map does not grow unbounded (it is also scanned on every submit for single-flight).
const TERMINAL_JOB_TTL_MS = 10 * 60 * 1000

// Pipeline-level hard deadline for a single job. Each upstream fetch inside runAnalystReportsPipeline is already
// individually bounded (AbortSignal.timeout), but this caps the WHOLE pipeline so a pathological chain of slow
// providers can't pin a job (and its single-flight slot) open indefinitely. Kept well under the systemd cron
// budget (300s) so a caller/cron never blocks on a worker past its own deadline.
const DEFAULT_JOB_DEADLINE_MS = 120 * 1000

function resolveJobDeadlineMs() {
  const raw = Number(process.env.ANALYST_WORKER_JOB_DEADLINE_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_JOB_DEADLINE_MS
}

export function createAnalystReportsWorker({
  logger = console,
  now = () => Date.now(),
  jobDeadlineMs = resolveJobDeadlineMs(),
} = {}) {
  const jobs = new Map()

  function pruneTerminalJobs() {
    const cutoff = now() - TERMINAL_JOB_TTL_MS
    for (const [id, job] of jobs) {
      if (
        (job.status === 'completed' || job.status === 'failed') &&
        job.completedAt &&
        Date.parse(job.completedAt) < cutoff
      ) {
        jobs.delete(id)
      }
    }
  }

  async function runJob(job) {
    job.status = 'running'
    job.startedAt = new Date().toISOString()

    let deadlineExceeded = false
    let deadlineTimer
    const deadline = new Promise((_resolve, reject) => {
      deadlineTimer = setTimeout(() => {
        deadlineExceeded = true
        reject(
          new Error(
            `[analyst-reports-worker] job for ${job.code} exceeded ${jobDeadlineMs}ms pipeline deadline`
          )
        )
      }, jobDeadlineMs)
    })

    try {
      // Race the pipeline against a hard deadline. If the deadline wins it REJECTS here → we fall through to
      // catch and the job is marked failed WITHOUT publishing (an expired run must never write a snapshot after
      // the caller/cron has given up). The losing pipeline promise keeps running to completion on its own
      // per-fetch timeouts; we swallow its late settle so it can't surface as an unhandled rejection.
      const pipelinePromise = runAnalystReportsPipeline(job.input)
      pipelinePromise.catch(() => {})
      const result = await Promise.race([pipelinePromise, deadline])
      if (deadlineExceeded) {
        // Deterministic guard for the edge where pipeline + deadline settle in the same tick: if the deadline
        // fired, do not publish even though the pipeline value is in hand.
        throw new Error(
          `[analyst-reports-worker] job for ${job.code} deadline elapsed before publish`
        )
      }
      assertAnalystSourcesAvailable(result, job.code)

      // Publish the analyst-reports snapshot (the primary authority). The store guard may SKIP this write when a
      // newer refresh already published a fresher generation — in which case THIS result was NOT accepted as the
      // authority, so we must NOT materialize target-prices from it (that would drift target ahead of/behind the
      // accepted analyst snapshot — the A5 cross-keyspace bug).
      const analystWrite = await writeAnalystReportsSnapshot(job.code, result)
      if (analystWrite?.skipped) {
        logger.info?.(
          `[analyst-reports-worker] analyst publish skipped (stale generation) ${job.code}; skipping target materialize`
        )
      } else {
        // Materialize the target-prices snapshot HERE, on job completion, from the ACCEPTED result. This is what
        // guarantees convergence: when a refresh outruns the caller's poll deadline (the handler returns 503 and
        // the cron skips), the VM worker still derives and writes target-prices for that stock — so the data
        // catches up without the cron waiting or the pipeline running twice. Best-effort: a blob-write hiccup
        // must not fail the job (the cron retries), but analyst-reports (the primary artifact) is already written.
        try {
          const targetSnapshot = buildTargetPriceSnapshot({
            stock: { code: job.code, name: job.name, type: job.input?.type },
            analystPayload: result,
          })
          // The write is generation-guarded at the store boundary (writeTargetPriceSnapshot), so an OLDER refresh
          // can't clobber a fresher snapshot — every other writer (cron, backfill) goes through the same guard.
          await writeTargetPriceSnapshot(job.code, targetSnapshot)
        } catch (targetError) {
          logger.error?.(
            `[analyst-reports-worker] target-prices materialize failed ${job.code}:`,
            targetError
          )
        }
      }
      job.status = 'completed'
      job.completedAt = new Date().toISOString()
      job.result = result
      logger.info?.(
        `[analyst-reports-worker] completed ${job.code} (${result?.targetPriceCount || 0} targets)`
      )
    } catch (error) {
      job.status = 'failed'
      job.completedAt = new Date().toISOString()
      job.error = error?.message || 'analyst-reports job failed'
      logger.error?.(`[analyst-reports-worker] failed ${job.code}:`, error)
    } finally {
      clearTimeout(deadlineTimer)
    }
  }

  async function submit(input = {}, { wait = false } = {}) {
    const { code, name } = resolveStockInput(input)
    if (!code || !name) {
      throw new Error('缺少 code 或 name')
    }

    pruneTerminalJobs()

    // Single-flight / per-code idempotency: if a refresh for this code is already queued or running, JOIN it
    // instead of starting a second concurrent job. Together with the store-boundary generation guard this stops
    // two overlapping jobs from writing different-generation snapshots for the same stock, and avoids double
    // provider cost. (Single-threaded: submit runs to its first await AFTER jobs.set, so a later submit always
    // observes the in-flight job.)
    const inflight = [...jobs.values()].find(
      (existing) =>
        existing.code === code && (existing.status === 'queued' || existing.status === 'running')
    )
    if (inflight) {
      if (wait) await inflight.promise
      return serializeJob(inflight)
    }

    const jobId = `analyst_${code}_${randomUUID().slice(0, 8)}`
    const job = {
      jobId,
      status: 'queued',
      createdAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null,
      code,
      name,
      input: { ...input, code, name },
      error: null,
      result: null,
      promise: null,
    }
    jobs.set(jobId, job)

    job.promise = runJob(job)
    if (wait) {
      await job.promise
    } else {
      job.promise.catch(() => {})
    }

    return serializeJob(job)
  }

  function get(jobId) {
    return serializeJob(jobs.get(String(jobId || '').trim()))
  }

  return {
    submit,
    get,
  }
}
