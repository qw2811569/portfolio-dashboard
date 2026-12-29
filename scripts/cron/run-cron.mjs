#!/usr/bin/env node
// Exit 0 completed or skipped, 2 invalid request/SSD, 3 incomplete or deferred,
// 4 storage/worker failure, 5 lock busy. Stop ranges at the first failure.
import '../lib/taipei-stderr.mjs'
import { privateLogger, reportError } from './diagnostics.mjs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { isMainModule } from '../lib/is-main-module.mjs'
import { loadDotEnvLocal } from '../vercel-api-server-runtime.mjs'
import { localOnly } from '../../api/_lib/local-authority.js'
import { resolveStorageLocalDataDir } from '../../api/_lib/local-data-root.js'
import { withCronLock } from '../../api/_lib/cron-lock.js'
import { isFinMindMaintenanceWindow } from '../../api/_lib/finmind-maintenance.js'
import { writeJsonFile } from '../../api/_lib/local-json-store.js'
import { isCalendarDate } from '../../api/_lib/jcs.js'
import { isTradingDay } from '../../src/lib/market.js'
import { formatTaipeiDate } from '../../src/lib/datetime.js'

const daily = new Set([
  'daily-snapshot',
  'compute-valuations',
  'finmind-health',
  'server-health',
  'benchmark-lane-verify',
  'holdings-price-index',
])
const trading = new Set([
  'collect-close',
  'collect-news',
  'collect-target-prices',
  'collect-daily-events',
  'generate-daily-analysis',
  'confirm-daily-report',
  'morning-note',
  'chips-correctness-gate',
  'collect-corporate-action-preannouncements',
  ...['price', 'institutional', 'shareholding', 'valuation', 'margin'].map(
    (name) => 'warm-finmind-dataset@' + name
  ),
])

function bounds(job, args, today) {
  if (!args.length) return [today, today]
  // Never backdate a live observation, holdings seal, note or snapshot.
  if (job !== 'holdings-price-index' && !job.startsWith('warm-finmind-dataset@')) return null
  if (args.length === 2 && args[0] === '--date' && isCalendarDate(args[1]))
    return [args[1], args[1]]
  if (
    args.length === 4 &&
    args[0] === '--from' &&
    args[2] === '--to' &&
    isCalendarDate(args[1]) &&
    isCalendarDate(args[3]) &&
    args[1] <= args[3]
  )
    return [args[1], args[3]]
  return null
}

async function runDay(job, day, now, execute, report) {
  if (
    (trading.has(job) && !isTradingDay(day)) ||
    (job === 'deep-scan' && new Date(day + 'T00:00:00Z').getUTCDay() !== 1)
  ) {
    report(job + ' ' + day + ' skipped')
    return { code: 0, note: '' }
  }
  const root = resolveStorageLocalDataDir()
  const file = path.join(root, 'cron-runs', job, day + '.json')
  async function completed() {
    try {
      const receipt = JSON.parse(await readFile(file, 'utf8'))
      if (receipt.job !== job || receipt.day !== day || receipt.ok !== true)
        throw new Error('invalid completion receipt')
      report(job + ' ' + day + ' already done')
      return true
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return false
    }
  }
  // A maintenance retry is read-only, even when the storage root is still empty.
  if (await completed()) return { code: 0, note: '' }
  if (job !== 'server-health' && job !== 'deep-scan' && isFinMindMaintenanceWindow(now))
    return { code: 3, note: '' }
  // Serialize the completion check with the job and the atomic receipt. Worker
  // locks (e.g. collect-news) remain independent of this outer scheduler lock.
  return withCronLock('daily-' + job, { ttlMs: 2 * 60 * 60 * 1000 }, async () => {
    if (await completed()) return { code: 0, note: '' }
    if (job === 'collect-close' && now < new Date(day + 'T22:00:00+08:00'))
      return { code: 3, note: '' }
    const receipt = { job, day, ok: true }
    let completionNote = ''
    let stopNote = ''
    const success = await execute(job, {
      day,
      now,
      root,
      historical: day !== formatTaipeiDate(now),
      recordInstrumentEvidence(entries) {
        receipt.confirmedEmptyEvidence = entries
      },
      recordMissingCloseCount(count) {
        if (Number.isInteger(count) && count > 0) {
          receipt.missingCloseCount = count
          completionNote = ` (${count} 檔今天沒有收盤價)`
        }
      },
      recordRetriedCount(count) {
        if (Number.isInteger(count) && count > 0) {
          receipt.retriedCount = count
        }
      },
      recordReportSummary({ total, failed } = {}) {
        if (Number.isInteger(failed) && failed > 0) {
          stopNote =
            Number.isInteger(total) && total > 0
              ? `（報告已寫好，${total} 項有 ${failed} 項沒過）`
              : `（報告已寫好，${failed} 項沒過）`
        }
      },
    })
    if (success !== true) return { code: 3, note: stopNote }
    await writeJsonFile(file, { ...receipt, finishedAt: new Date().toISOString() })
    report(job + ' ' + day + ' completed' + completionNote)
    return { code: 0, note: '' }
  })
}

export async function runCron(
  [job, ...args],
  { now = new Date(), execute, report = () => {} } = {}
) {
  if (!daily.has(job) && !trading.has(job) && job !== 'deep-scan') return 2
  const today = formatTaipeiDate(now)
  const range = bounds(job, args, today)
  if (!range || range[1] > today) return 2
  try {
    if (!localOnly()) return 2
  } catch (error) {
    reportError(job + ' SSD setup', error)
    return 2
  }
  let day = range[0]
  try {
    const cursor = new Date(range[0] + 'T00:00:00Z')
    for (;;) {
      day = cursor.toISOString().slice(0, 10)
      const { code, note } = await runDay(
        job,
        day,
        now,
        execute ?? (async (...params) => (await import('./jobs.mjs')).executeJob(...params)),
        report
      )
      if (code !== 0) {
        report(job + ' ' + day + ' stopped (exit ' + code + ')' + note)
        return code
      }
      if (day === range[1]) return 0
      cursor.setUTCDate(cursor.getUTCDate() + 1)
    }
  } catch (error) {
    reportError(job + ' ' + day, error)
    report(job + ' ' + day + ' stopped')
    return error?.code === 'ELOCKED' ? 5 : 4
  }
}

if (isMainModule(import.meta.url)) {
  // The in-process API routes still call console.warn/error directly with
  // symbols, requests and raw upstream errors. Limit this to the CLI worker
  // invocation. Leave console.log/info/debug and the pd-api process alone.
  async function execute(job, ctx) {
    const { warn, error } = console
    const logger = privateLogger(job)
    try {
      console.warn = logger.warn
      console.error = logger.error
      return await (await import('./jobs.mjs')).executeJob(job, ctx)
    } finally {
      console.warn = warn
      console.error = error
    }
  }
  process.env.TZ = 'Asia/Taipei'
  process.env.NODE_ENV = 'production'
  try {
    if (
      process.env.LOAD_LOCAL_DOTENV === '1' &&
      path.isAbsolute(process.env.DEPLOY_ENV_DIR || '')
    ) {
      loadDotEnvLocal({ repoDir: process.env.DEPLOY_ENV_DIR })
    }
    process.exitCode = await runCron(process.argv.slice(2), {
      execute,
      report: (line) => process.stdout.write(line + '\n'),
    })
  } catch (error) {
    reportError('daily job setup', error)
    process.exitCode = 2
  }
  if (process.exitCode) {
    // Only emit a known job name. Invalid CLI arguments can contain private data.
    const job = process.argv[2]
    const tag = daily.has(job) || trading.has(job) || job === 'deep-scan' ? job : 'unknown'
    process.stderr.write(
      `[cron:${tag}] daily job: ` +
        {
          2: 'invalid arguments or SSD configuration',
          3: 'incomplete or deferred',
          4: 'worker or storage failed',
          5: 'busy',
        }[process.exitCode] +
        '\n'
    )
  }

  // The job has settled and released its locks. Flush both pipes before
  // exiting so leftover SDK timers cannot keep this one-shot CLI alive.
  await Promise.all(
    [process.stdout, process.stderr].map(
      (stream) => new Promise((resolve) => stream.write('', resolve))
    )
  )
  process.exit(process.exitCode)
}
