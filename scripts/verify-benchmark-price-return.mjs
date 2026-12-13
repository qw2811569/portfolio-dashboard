#!/usr/bin/env node
// @ts-check

// HPI §2.3 v31 (PR-HPI-3g): daily verifier of the benchmark raw price-return lane.
// Decision: docs/decisions/2026-09-09-holdings-price-index.md §2.3 v30 (3g contract) + v31 G1–G7.
//
// One run, holding the single-flight lock the whole time:
//   read every expected storage date's benchmark key → one raw fetch → classify each date →
//   CAS the verdict (re-verify with fresh reads when the key moved) → read it back →
//   CAS the alert state, sending / resolving alerts → create-only receipt → exit 0 only if all
//   of that persisted and every required alert was delivered.

import { localOnly, isLocalVersion, supportsConditionalWrite } from '../api/_lib/local-authority.js'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  benchmarkSnapshotStore,
  getBenchmarkSnapshotStoreKey,
} from '../api/_lib/benchmark-snapshot-store.js'
import {
  BENCHMARK_VERDICTS,
  DEFAULT_VERIFIER_CALENDAR,
  buildBenchmarkVerdict,
  classifyStorageDate,
  normalizeBenchmarkVerdict,
  observationForStorageDate,
} from '../api/_lib/benchmark-lane-verifier.js'
import {
  BENCHMARK_VERIFY_STATE_KEY,
  benchmarkVerifyStore,
  getBenchmarkVerdictKey,
  getBenchmarkVerifyReceiptKey,
} from '../api/_lib/benchmark-verify-store.js'
import { formatDailySnapshotDate } from '../api/_lib/daily-snapshot.js'
import { queryFinMindDataset } from '../api/_lib/finmind-governor.js'
import { isMainModule } from './lib/is-main-module.mjs'
import { resolveWorkspaceRoot } from './lib/workspace-root.mjs'
import { notifyAlert, resolveAlert } from './notify-alert.mjs'

export const VERIFY_WINDOW_DAYS = 60
// v31 補: 2026-09-30 is the first storage date that actually has a lane. The 3f writer (#1200)
// adds a lane only for the wall-clock day, so once Taipei 2026-09-29 ended its key could no longer
// gain one; an authoritative read after that end found `priceReturn: null` there. Earlier dates can
// never get a lane (no backfill, v30); verifying them would only raise alerts that never close.
export const PRICE_RETURN_WRITER_EPOCH = '2026-09-30'
export const VERIFY_CAS_ATTEMPTS = 3
const RAW_TIMEOUT_MS = 8000
const BENCHMARK_CODE = '0050'
const GCS_GENERATION = /^\d+$/u
const LOCK_ENV = 'JCV_BENCHMARK_VERIFY_LOCKED'
const IMMEDIATE = Object.freeze({ mismatch: 'P1', identity_unknown: 'P2' })
const PERSISTENT = Object.freeze(new Set(['missing_key', 'missing_lane', 'source_unverifiable']))

function shiftDate(dateKey, days) {
  const cursor = new Date(`${dateKey}T00:00:00Z`)
  cursor.setUTCDate(cursor.getUTCDate() + days)
  return cursor.toISOString().slice(0, 10)
}

export function expectedStorageDates(
  today,
  windowDays = VERIFY_WINDOW_DAYS,
  { writerEpoch = PRICE_RETURN_WRITER_EPOCH } = {}
) {
  const dates = []
  for (let offset = windowDays; offset >= 0; offset -= 1) {
    const date = shiftDate(today, -offset)
    if (date >= writerEpoch) dates.push(date)
  }
  return dates
}

function isAuthoritativeToken(token) {
  return localOnly() ? isLocalVersion(token) : GCS_GENERATION.test(String(token ?? ''))
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

/** Authoritative read: a GCS generation, or a confirmed miss. Anything else throws. */
async function readAuthoritative(store, key, options) {
  const read = await store.readWithVersion(key, options)
  if (read == null) return null
  if (!isAuthoritativeToken(read.versionToken)) {
    throw Object.assign(new Error(`non-authoritative read for ${key}`), { code: 'NON_GCS_TOKEN' })
  }
  return { payload: read.payload, versionToken: String(read.versionToken) }
}

async function casWriteAndReadBack(store, key, payload, token, options) {
  await store.writeIfVersion(key, payload, token, options)
  const back = await readAuthoritative(store, key, options)
  if (!back || !sameJson(back.payload, payload)) {
    throw Object.assign(new Error(`readback mismatch for ${key}`), { code: 'READBACK_MISMATCH' })
  }
  return back
}

function rawWindowStart(dates, calendar, today) {
  let earliest = today
  for (const date of dates) {
    const observation = observationForStorageDate(date, { calendar })
    if (observation && observation.previousDate < earliest) earliest = observation.previousDate
  }
  return earliest
}

async function fetchRawRows(fetchRaw, startDate, endDate) {
  try {
    return { rows: await fetchRaw(startDate, endDate) }
  } catch (error) {
    return { error }
  }
}

/**
 * Verify one storage date and CAS its verdict. When the verdict key moved under us, or the
 * benchmark key changed generation between the check and the write, drop what we read and
 * re-read the key AND re-fetch the raw rows for this date before trying again (v31 G2).
 */
async function verifyStorageDate({ date, initialBenchmark, initialRaw, context }) {
  const {
    benchmarkStore,
    verifyStore,
    fetchRaw,
    calendar,
    runId,
    checkedAt,
    options,
    maxAttempts,
  } = context
  let benchmark = initialBenchmark
  let raw = initialRaw
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const classified = classifyStorageDate({ storageDate: date, benchmark, raw, calendar })
    const verdict = buildBenchmarkVerdict(classified, { runId, checkedAt })
    const verdictKey = getBenchmarkVerdictKey(date)
    const existing = await readAuthoritative(verifyStore, verdictKey, options)
    const current = await readAuthoritative(
      benchmarkStore,
      getBenchmarkSnapshotStoreKey(date),
      options
    )
    const moved = (current?.versionToken ?? null) !== (benchmark?.versionToken ?? null)
    if (!moved) {
      try {
        const back = await casWriteAndReadBack(
          verifyStore,
          verdictKey,
          verdict,
          existing?.versionToken ?? null,
          options
        )
        return { date, verdict, verdictGeneration: back.versionToken, attempts: attempt }
      } catch (error) {
        if (error?.code !== 'VERSION_CONFLICT') throw error
      }
    }
    // Fresh reads for this date only; never pair the old raw with a new benchmark generation.
    benchmark = await readAuthoritative(benchmarkStore, getBenchmarkSnapshotStoreKey(date), options)
    const observation = observationForStorageDate(date, { calendar })
    raw = observation
      ? await fetchRawRows(fetchRaw, observation.previousDate, date)
      : { error: new Error('calendar_unresolved') }
  }
  throw Object.assign(new Error(`verdict for ${date} did not settle in ${maxAttempts} attempts`), {
    code: 'VERDICT_UNSTABLE',
  })
}

const STATE_ENTRY_KEYS = Object.freeze([
  'lastVerdict',
  'badScheduledRuns',
  'lastCountedScheduledSlot',
  'alertOpen',
  'pendingResolve',
])
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u

function hasExactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, i) => key === expected[i])
}

/**
 * The persisted alert state is control data, not a cache (Codex R9): an unknown version or a
 * malformed entry must stop the run before any alert side effect, and the stored bytes stay as
 * they are. Only a MISSING key is a fresh start: the argument is the authoritative read itself
 * (`null` = no object), so an existing object whose JSON is `null` is invalid, not fresh (R11).
 */
export function parseVerifyState(read) {
  if (read == null) return { schemaVersion: 1, entries: {} }
  const invalid = (why) =>
    Object.assign(new Error(`alert state invalid: ${why}`), { code: 'STATE_INVALID' })
  const value = read.payload
  if (value == null) throw invalid('null payload')
  if (!hasExactKeys(value, ['schemaVersion', 'entries'])) throw invalid('top-level keys')
  if (value.schemaVersion !== 1) throw invalid(`schemaVersion ${String(value.schemaVersion)}`)
  if (!value.entries || typeof value.entries !== 'object' || Array.isArray(value.entries)) {
    throw invalid('entries')
  }
  const entries = {}
  for (const [date, entry] of Object.entries(value.entries)) {
    if (!ISO_DATE.test(date)) throw invalid(`date ${date}`)
    if (!hasExactKeys(entry, STATE_ENTRY_KEYS)) throw invalid(`entry ${date} keys`)
    if (entry.lastVerdict !== null && !BENCHMARK_VERDICTS.includes(entry.lastVerdict)) {
      throw invalid(`entry ${date} lastVerdict`)
    }
    if (!Number.isInteger(entry.badScheduledRuns) || entry.badScheduledRuns < 0) {
      throw invalid(`entry ${date} badScheduledRuns`)
    }
    if (entry.lastCountedScheduledSlot !== null && !ISO_DATE.test(entry.lastCountedScheduledSlot)) {
      throw invalid(`entry ${date} lastCountedScheduledSlot`)
    }
    if (typeof entry.alertOpen !== 'boolean' || typeof entry.pendingResolve !== 'boolean') {
      throw invalid(`entry ${date} flags`)
    }
    entries[date] = { ...entry }
  }
  return { schemaVersion: 1, entries }
}

function alertDedupeKey(date) {
  return `hpi-benchmark-${date}`
}

function alertBody(outcome) {
  const { verdict } = outcome
  return [
    `storage date: ${verdict.storageDate}`,
    `verdict: ${verdict.verdict}${verdict.reason ? ` (${verdict.reason})` : ''}`,
    `observation: ${verdict.observation ? `${verdict.observation.previousDate} → ${verdict.observation.date}` : 'n/a'}`,
    `benchmark generation: ${verdict.benchmarkGeneration ?? 'n/a'}`,
    `run: ${verdict.runId} at ${verdict.checkedAt}`,
    'A non-verified observation is kept out of vsBenchmark (HPI §2.3 v30/v31).',
  ].join('\n')
}

/**
 * Alert state machine (v31 G6). Returns the next state and the actions taken. `slot` is the
 * Taipei date of a scheduled run; manual runs pass `null` and never advance a counter.
 */
export async function reconcileAlerts({
  state,
  outcomes,
  windowDates,
  slot,
  notify,
  resolve,
  logger,
}) {
  const next = { schemaVersion: 1, entries: { ...(state?.entries || {}) } }
  const actions = []
  let failed = false

  for (const outcome of outcomes) {
    const { date, verdict } = outcome
    const key = alertDedupeKey(date)
    const entry = {
      lastVerdict: null,
      badScheduledRuns: 0,
      lastCountedScheduledSlot: null,
      alertOpen: false,
      pendingResolve: false,
      ...(next.entries[date] || {}),
    }

    if (verdict.verdict === 'verified') {
      entry.badScheduledRuns = 0
      if (entry.alertOpen || entry.pendingResolve) {
        const r = await resolve({
          dedupeKey: key,
          comment: `Recovered: ${date} verified in run ${verdict.runId}.`,
        })
        actions.push({ date, action: 'resolve', ok: r?.ok === true, reason: r?.reason ?? null })
        if (r?.ok === true) {
          entry.alertOpen = false
          entry.pendingResolve = false
        } else {
          entry.pendingResolve = true
          failed = true
        }
      }
    } else {
      if (slot && slot !== entry.lastCountedScheduledSlot) {
        entry.badScheduledRuns += 1
        entry.lastCountedScheduledSlot = slot
      }
      const severity =
        IMMEDIATE[verdict.verdict] ||
        (PERSISTENT.has(verdict.verdict) && entry.badScheduledRuns >= 2 ? 'P2' : null)
      const changed = entry.lastVerdict !== verdict.verdict
      if (severity && (!entry.alertOpen || changed)) {
        const r = await notify({
          severity,
          title: `HPI benchmark lane ${verdict.verdict}: ${date}`,
          body: alertBody(outcome),
          dedupeKey: key,
        })
        actions.push({
          date,
          action: 'notify',
          severity,
          ok: r?.ok === true,
          reason: r?.reason ?? null,
        })
        if (r?.ok === true) entry.alertOpen = true
        else failed = true
      }
    }
    entry.lastVerdict = verdict.verdict
    next.entries[date] = entry
  }

  const inWindow = new Set(windowDates)
  for (const [date, entry] of Object.entries(next.entries)) {
    if (inWindow.has(date)) continue
    if (entry.alertOpen || entry.pendingResolve) {
      const r = await resolve({
        dedupeKey: alertDedupeKey(date),
        comment: `Out of the verification window; no longer affects vsBenchmark.`,
      })
      actions.push({
        date,
        action: 'resolve_out_of_window',
        ok: r?.ok === true,
        reason: r?.reason ?? null,
      })
      if (r?.ok !== true) {
        next.entries[date] = { ...entry, pendingResolve: true }
        failed = true
        continue
      }
    }
    delete next.entries[date]
  }
  if (failed) logger?.warn?.('[verify-benchmark] one or more alerts were not delivered/resolved')
  return { state: next, actions, failed }
}

export async function runBenchmarkLaneVerification({
  now = new Date(),
  scheduled = false,
  runId = `bv-${new Date(now).toISOString().replace(/[:.]/gu, '')}-${randomUUID().slice(0, 8)}`,
  benchmarkStore = benchmarkSnapshotStore,
  verifyStore = benchmarkVerifyStore,
  fetchRaw = (startDate, endDate) =>
    queryFinMindDataset('price', {
      code: BENCHMARK_CODE,
      startDate,
      endDate,
      timeoutMs: RAW_TIMEOUT_MS,
    }),
  calendar = DEFAULT_VERIFIER_CALENDAR,
  notify = notifyAlert,
  resolve = resolveAlert,
  windowDays = VERIFY_WINDOW_DAYS,
  writerEpoch = PRICE_RETURN_WRITER_EPOCH,
  maxAttempts = VERIFY_CAS_ATTEMPTS,
  logger = console,
  options = {},
} = {}) {
  for (const store of [benchmarkStore, verifyStore]) {
    if (!supportsConditionalWrite(store.resolveStoragePolicy(options).primary)) {
      throw Object.assign(new Error('verifier requires a GCS primary'), {
        code: 'AUTHORITY_NOT_GCS',
      })
    }
  }
  const checkedAt = new Date(now).toISOString()
  const today = formatDailySnapshotDate(now)
  const dates = expectedStorageDates(today, windowDays, { writerEpoch })
  const failures = []

  const benchmarks = new Map()
  for (const date of dates) {
    try {
      benchmarks.set(
        date,
        await readAuthoritative(benchmarkStore, getBenchmarkSnapshotStoreKey(date), options)
      )
    } catch (error) {
      failures.push({ date, stage: 'benchmark_read', error: error?.message || String(error) })
    }
  }
  const rawStart = rawWindowStart(dates, calendar, today)
  // no storage date on or after the writer epoch yet → nothing to verify, nothing to fetch
  const raw =
    dates.length > 0 ? await fetchRawRows(fetchRaw, rawStart, today) : { rows: [], skipped: true }

  const context = {
    benchmarkStore,
    verifyStore,
    fetchRaw,
    calendar,
    runId,
    checkedAt,
    options,
    maxAttempts,
  }
  const outcomes = []
  for (const date of dates) {
    if (!benchmarks.has(date)) continue // read failed: no verdict written, run fails closed below
    try {
      outcomes.push(
        await verifyStorageDate({
          date,
          initialBenchmark: benchmarks.get(date),
          initialRaw: raw,
          context,
        })
      )
    } catch (error) {
      failures.push({ date, stage: 'verdict', error: error?.message || String(error) })
    }
  }

  let alertResult = { actions: [], failed: false }
  try {
    const stateRead = await readAuthoritative(verifyStore, BENCHMARK_VERIFY_STATE_KEY, options)
    // validated before any notify/resolve; invalid → throws into alert_state, nothing written
    const state = parseVerifyState(stateRead)
    alertResult = await reconcileAlerts({
      state,
      outcomes,
      windowDates: dates,
      slot: scheduled ? today : null,
      notify,
      resolve,
      logger,
    })
    await casWriteAndReadBack(
      verifyStore,
      BENCHMARK_VERIFY_STATE_KEY,
      alertResult.state,
      stateRead?.versionToken ?? null,
      options
    )
  } catch (error) {
    failures.push({ date: null, stage: 'alert_state', error: error?.message || String(error) })
  }

  const counts = {}
  for (const outcome of outcomes)
    counts[outcome.verdict.verdict] = (counts[outcome.verdict.verdict] || 0) + 1
  const receipt = {
    schemaVersion: 1,
    runId,
    checkedAt,
    scheduled,
    window: { from: dates[0], to: today, days: dates.length },
    rawWindow: {
      from: rawStart,
      to: today,
      ok: !raw.error,
      skipped: raw.skipped === true,
      error: raw.error ? String(raw.error?.message || raw.error) : null,
    },
    counts,
    outcomes: outcomes.map(({ date, verdict, verdictGeneration, attempts }) => ({
      date,
      verdict: verdict.verdict,
      reason: verdict.reason,
      benchmarkGeneration: verdict.benchmarkGeneration,
      verdictGeneration,
      attempts,
    })),
    alerts: alertResult.actions,
    failures,
  }
  try {
    // create-only: a runId is written once
    await casWriteAndReadBack(
      verifyStore,
      getBenchmarkVerifyReceiptKey(runId),
      receipt,
      null,
      options
    )
  } catch (error) {
    failures.push({ date: null, stage: 'receipt', error: error?.message || String(error) })
  }

  const ok = failures.length === 0 && !alertResult.failed
  return { ok, runId, receipt, failures, alertFailed: alertResult.failed }
}

/** Single-flight: re-exec under `flock -n` unless this process already holds the lock. */
function runUnderLock(argv) {
  if (process.env[LOCK_ENV] === '1') return null
  const lockDir = path.join(resolveWorkspaceRoot(import.meta.url, 1), '.tmp', 'locks')
  mkdirSync(lockDir, { recursive: true })
  const lockFile = path.join(lockDir, 'benchmark-lane-verify.lock')
  const script = fileURLToPath(import.meta.url)
  const child = spawnSync('flock', ['-n', lockFile, process.execPath, script, ...argv], {
    stdio: 'inherit',
    env: { ...process.env, [LOCK_ENV]: '1' },
  })
  if (child.error) {
    console.error(`[verify-benchmark] cannot take the single-flight lock: ${child.error.message}`)
    return 1
  }
  return child.status ?? 1
}

async function main(argv = process.argv.slice(2)) {
  const locked = runUnderLock(argv)
  if (locked !== null) {
    process.exitCode = locked
    return
  }
  try {
    const result = await runBenchmarkLaneVerification({ scheduled: argv.includes('--scheduled') })
    console.log(
      JSON.stringify({
        ok: result.ok,
        runId: result.runId,
        counts: result.receipt.counts,
        failures: result.failures.length,
        alertFailed: result.alertFailed,
      })
    )
    process.exitCode = result.ok ? 0 : 1
  } catch (error) {
    console.error('[verify-benchmark] fatal:', error)
    process.exitCode = 1
  }
}

if (isMainModule(import.meta.url)) {
  await main()
}
