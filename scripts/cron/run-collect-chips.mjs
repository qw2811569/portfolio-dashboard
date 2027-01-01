#!/usr/bin/env node
import '../lib/taipei-stderr.mjs'
// Exit 0 published / already collected / closed, 2 invalid arguments or configuration,
// 3 missing inputs or insufficient post-close coverage, 4 storage/lock error,
// 5 another collector holds the lock. A range stops at its first failed date.
import path from 'node:path'
import { isMainModule } from '../lib/is-main-module.mjs'
import { loadDotEnvLocal } from '../vercel-api-server-runtime.mjs'
import { localOnly } from '../../api/_lib/local-authority.js'
import { formatTaipeiDate } from '../../src/lib/datetime.js'
import { isTradingDay } from '../../src/lib/market.js'

function validDate(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const parsed = new Date(day + 'T00:00:00Z')
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day
}

function parseDates(args, today) {
  if (!args.length) return [today, today]
  if (args.length === 2 && args[0] === '--date' && validDate(args[1])) return [args[1], args[1]]
  if (
    args.length === 4 &&
    args[0] === '--from' &&
    args[2] === '--to' &&
    validDate(args[1]) &&
    validDate(args[3]) &&
    args[1] <= args[3]
  )
    return [args[1], args[3]]
  return null
}

async function collect(day, now, deps, { historical = false } = {}) {
  const { withCronLock } = await import('../../api/_lib/cron-lock.js')
  const { runCollectChipsJob, loadTrackedStocks } = await import('../../api/cron/collect-chips.js')
  const { readChipsSnapshot, writeChipsCoreSnapshotCas } =
    await import('../../api/_lib/chips-snapshot-store.js')
  const { isDayCompleteForRequest } = await import('../../api/_lib/chips/holdings-day-reader.js')
  const { evaluateChipsCronOutcome, DEFAULT_MIN_USABLE_RATIO } =
    await import('../../api/_lib/chips/cron-outcome.js')
  const recordMarker = async (produced, reason = null, message = '') => {
    if (historical) return
    const { markCronOutcome } = await import('../../src/lib/cronLastSuccess.js')
    const { readLastSuccess, writeLastSuccess } =
      await import('../../api/_lib/last-success-store.js')
    const error = produced
      ? null
      : Object.assign(new Error(message || 'collect-chips failed'), reason ? { reason } : {})
    await markCronOutcome('collect-chips', {
      produced,
      now,
      error,
      access: 'private',
      readLastSuccessImpl: deps.readLastSuccessImpl || readLastSuccess,
      writeLastSuccessImpl: deps.writeLastSuccessImpl || writeLastSuccess,
      logger: { info() {}, warn() {}, error() {} },
    })
  }
  return withCronLock('collect-chips', { ttlMs: 30 * 60 * 1000 }, async () => {
    try {
      const current = await readChipsSnapshot(day)
      const completed = current?.meta?.localCollection
      const previous = current?.meta?.coreUniverseCodes
      if (
        current?.date === day &&
        ['clean', 'degraded'].includes(completed) &&
        previous?.length &&
        previous.filter((code) => isDayCompleteForRequest(current.holdings[code], code, day))
          .length >= Math.ceil(previous.length * DEFAULT_MIN_USABLE_RATIO)
      ) {
        if (!historical) {
          const { readLastSuccessMarker } = await import('../../src/lib/cronLastSuccess.js')
          const { readLastSuccess } = await import('../../api/_lib/last-success-store.js')
          const existing = await readLastSuccessMarker('collect-chips', {
            access: 'private',
            readLastSuccessImpl: deps.readLastSuccessImpl || readLastSuccess,
            logger: { info() {}, warn() {}, error() {} },
          })
          const lastSuccess = existing?.lastSuccessAt ? new Date(existing.lastSuccessAt) : null
          const existingDay =
            lastSuccess && !Number.isNaN(lastSuccess.getTime())
              ? formatTaipeiDate(lastSuccess)
              : null
          if (!existing || existing.lastAttemptStatus !== 'success' || existingDay !== day) {
            await recordMarker(true)
          }
        }
        return [0, 'already collected ' + completed]
      }
      let snapshot

      // Stage all phases. Rejected days never replace prior snapshots. In
      // particular, historical ranges must not prune other days relative to now.
      // Keep the inner marker hooks as no-ops because runCollectChipsJob only
      // stages in memory before we verify own-day completeness and CAS-publish;
      // this CLI records last-success-collect-chips.json below for live daily runs.
      const result = await runCollectChipsJob({
        now,
        date: day,
        token: '',
        // The outer lock also protects the skip check and final publish.
        withCronLock: (_name, _opts, work) => work(),
        markCronSuccessImpl: async () => {},
        markCronFailureImpl: async () => {},
        ...deps,
        logger: { info() {}, warn() {}, error() {} },
        loadTrackedStocks: (opts) =>
          loadTrackedStocks({ ...opts, token: '', allowSeedDataFallback: false }),
        writeSnapshot: async (_day, payload) => {
          snapshot = payload
        },
        patchSnapshot: async (_day, fields) => {
          Object.assign(snapshot, fields)
        },
        pruneSnapshots: async () => ({ deleted: [] }),
      })
      if (result.status !== 200 || !snapshot) {
        await recordMarker(
          false,
          'upstream_unavailable',
          'tracked stocks or upstream unavailable'
        ).catch(() => {})
        return [3, 'tracked stocks or upstream unavailable']
      }
      const summary = result.body
      const codes = snapshot.meta.coreUniverseCodes
      const complete = codes.filter((code) =>
        isDayCompleteForRequest(snapshot.holdings[code], code, day)
      ).length
      const outcome = evaluateChipsCronOutcome(summary)
      if (
        !codes.length ||
        !outcome.ok ||
        complete / codes.length < outcome.thresholds.minUsableRatio
      ) {
        await recordMarker(false, 'incomplete_day', 'incomplete chips day').catch(() => {})
        return [3, 'incomplete day ' + complete + '/' + codes.length]
      }
      const status = complete === codes.length ? outcome.status : 'degraded'
      snapshot.meta.localCollection = status
      await writeChipsCoreSnapshotCas(day, snapshot, { publishSections: true })
      await recordMarker(true)
      return [
        0,
        'wrote chips-snapshot/' + day + '.json ' + status + ' ' + complete + '/' + codes.length,
      ]
    } catch (error) {
      await recordMarker(false, 'storage_or_lock_failed', 'storage or lock failed').catch(() => {})
      throw error
    }
  })
}

export async function runCollectChips(
  args,
  { now = new Date(), deps = {}, report = (line) => process.stdout.write(line + '\n') } = {}
) {
  const today = formatTaipeiDate(now)
  const bounds = parseDates(args, today)
  if (!bounds) {
    report('Usage: run-collect-chips.mjs [--date YYYY-MM-DD | --from YYYY-MM-DD --to YYYY-MM-DD]')
    return 2
  }
  const [from, to] = bounds
  const cursor = new Date(from + 'T00:00:00Z')
  for (;;) {
    const day = cursor.toISOString().slice(0, 10)
    const start = performance.now()
    let result
    if (!isTradingDay(day)) result = [0, 'market closed']
    else if (day > today || (day === today && now < new Date(today + 'T18:00:00+08:00')))
      result = [3, 'post-close data not yet due']
    else {
      try {
        if (!localOnly()) throw new Error()
      } catch {
        report('SSD mode and absolute data directory required')
        return 2
      }
      try {
        result = await collect(day, now, deps, { historical: day !== today })
      } catch (error) {
        result = error?.code === 'ELOCKED' ? [5, 'collector busy'] : [4, 'storage or lock failed']
      }
    }
    report(day + ' ' + result[1] + ' ' + Math.round(performance.now() - start) + 'ms')
    if (result[0] || day === to) return result[0]
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
}

async function main() {
  // Provider modules snapshot their environment at import time. Keep their
  // diagnostics (including possible URLs, codes or raw errors) out of job logs.
  for (const method of ['log', 'warn', 'error', 'info', 'debug']) console[method] = () => {}
  process.env.TZ = 'Asia/Taipei'
  process.env.NODE_ENV = 'production'
  delete process.env.FINMIND_TOKEN
  if (process.env.LOAD_LOCAL_DOTENV === '1' && path.isAbsolute(process.env.DEPLOY_ENV_DIR || '')) {
    loadDotEnvLocal({ repoDir: process.env.DEPLOY_ENV_DIR })
  }
  return runCollectChips(process.argv.slice(2))
}

if (isMainModule(import.meta.url)) {
  process.exitCode = await main().catch(() => {
    process.stderr.write('Invalid collector configuration\n')
    return 2
  })
}
