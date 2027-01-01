#!/usr/bin/env node
// @ts-check

// HPI §2.3 v31 (PR-HPI-3g): daily verifier of the benchmark raw price-return lane.
// Decision: docs/decisions/2026-09-09-holdings-price-index.md §2.3 v30 (3g contract) + v31 G1–G7.
//
// One run, holding the single-flight lock the whole time:
//   read every expected storage date's benchmark key → one raw fetch → classify each date →
//   CAS the verdict (re-verify with fresh reads when the key moved) → read it back →
//   CAS the alert state, sending / resolving alerts → create-only receipt → exit 0 only if all
//   of that persisted and no mismatch was found. Delivery failures are retried independently.

import { localOnly, isLocalVersion, supportsConditionalWrite } from '../api/_lib/local-authority.js'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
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
import { notifyAlert, resolveAlert, resolveTelegramConfig } from './notify-alert.mjs'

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
const UNVERIFIED_RAW_REASONS = Object.freeze(new Set(['fetch_failed', 'raw_endpoint_missing']))

/**
 * Single source of truth for outcomes where verification lacked required raw
 * prices (throw, empty `data: []`, or missing endpoint date). Shared by
 * `reconcileAlerts` (skip alert accumulation) and `runBenchmarkLaneVerification`
 * (`ok = false`). Complete raw prices that mismatch stay outside this set.
 */
function isUnverifiedRawOutcome(verdict) {
  return (
    verdict?.verdict === 'source_unverifiable' &&
    UNVERIFIED_RAW_REASONS.has(verdict.reason)
  )
}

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

// run-cron has already loaded .env.local without overriding inherited settings.
// Only the scheduled benchmark job opts in. Keep the fallback out of process.env.
export async function loadBenchmarkTelegramEnv(env) {
  const telegram = {
    TELEGRAM_BOT_TOKEN: env.TELEGRAM_BOT_TOKEN,
    TELEGRAM_CHAT_ID: env.TELEGRAM_CHAT_ID,
    TELEGRAM_API_BASE: env.TELEGRAM_API_BASE,
  }
  if (
    resolveTelegramConfig(telegram).configured ||
    env.LOAD_LOCAL_DOTENV !== '1' ||
    !path.isAbsolute(env.DEPLOY_ENV_DIR || '')
  )
    return telegram

  try {
    const text = await readFile(path.join(env.DEPLOY_ENV_DIR, 'portfolio-runtime.env'), 'utf8')
    for (const raw of text.split('\n')) {
      const match = raw.trim().match(/^(TELEGRAM_BOT_TOKEN|TELEGRAM_CHAT_ID)=(.*)$/u)
      if (!match || telegram[match[1]]?.trim()) continue
      const value = match[2].trim()
      telegram[match[1]] = value.replace(/^(['"])(.*)\1$/u, '$2')
    }
  } catch {
    // Never log file contents or the exception. The verifier warns once per run.
  }
  return telegram
}

function alertDedupeKey(date) {
  return `hpi-benchmark-${date}`
}

// Per-date state owns deduplication. A shared file marker for a whole batch could
// suppress a later change, and this job must never fall back to GitHub.
function telegramOnly(send, source = process.env) {
  return (input) => {
    const { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_API_BASE } = source
    const env = { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_API_BASE }
    if (!resolveTelegramConfig(env).configured) {
      return { ok: false, reason: 'telegram_not_configured' }
    }
    // One safe warning per run below, even if both sends fail.
    return send(input, { env, logger: {} })
  }
}

function dateRanges(dates) {
  const ranges = []
  for (const date of dates.sort()) {
    const last = ranges.at(-1)
    if (last && shiftDate(last.to, 1) === date) last.to = date
    else ranges.push({ from: date, to: date })
  }
  return ranges.map(({ from, to }) => (from === to ? from : `${from} – ${to}`)).join(', ')
}

function batchSummary(batch) {
  const groups = new Map()
  for (const { date, kind } of batch) {
    if (!groups.has(kind)) groups.set(kind, [])
    groups.get(kind).push(date)
  }
  return [...groups]
    .map(([kind, dates]) => `${kind}: ${dates.length} 天（${dateRanges(dates)}）`)
    .join('\n')
}

async function deliver(send, input) {
  try {
    const result = await send(input)
    if (result?.ok === true) return { ok: true, reason: null }
    return { ok: false, reason: result?.reason ?? 'telegram_send_failed' }
  } catch {
    return { ok: false, reason: 'telegram_send_failed' }
  }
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
  const notifications = []
  const recoveries = []

  for (const outcome of outcomes) {
    const { date, verdict } = outcome
    // Missing raw prices (fetch error, empty response, or missing endpoint date)
    // mean this run could not verify `date` — do not count it toward consecutive
    // abnormal runs (`badScheduledRuns`), open alerts, or disturb existing state.
    if (isUnverifiedRawOutcome(verdict)) {
      continue
    }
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
        recoveries.push({ date, action: 'resolve', kind: 'verified' })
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
        notifications.push({ date, severity, kind: verdict.verdict })
      }
    }
    entry.lastVerdict = verdict.verdict
    next.entries[date] = entry
  }

  const inWindow = new Set(windowDates)
  for (const [date, entry] of Object.entries(next.entries)) {
    if (inWindow.has(date)) continue
    if (entry.alertOpen || entry.pendingResolve) {
      recoveries.push({ date, action: 'resolve_out_of_window', kind: 'out_of_window' })
    } else {
      delete next.entries[date]
    }
  }

  if (notifications.length) {
    const result = await deliver(notify, {
      severity: notifications.some((item) => item.severity === 'P1') ? 'P1' : 'P2',
      title: `HPI 大盤驗證異常（${notifications.length} 天）`,
      body: batchSummary(notifications),
      dedupeKey: alertDedupeKey(notifications[0].date),
    })
    for (const { date, severity } of notifications) {
      const entry = next.entries[date]
      actions.push({ date, action: 'notify', severity, ...result })
      // Retry a changed verdict even if an earlier alert was delivered. Keep
      // that earlier recovery obligation if verification succeeds before retry.
      entry.pendingResolve = !result.ok && (entry.alertOpen || entry.pendingResolve)
      entry.alertOpen = result.ok
    }
  }

  if (recoveries.length) {
    const result = await deliver(resolve, {
      dedupeKey: alertDedupeKey(recoveries[0].date),
      comment: `HPI 大盤驗證解除（${recoveries.length} 天）\n${batchSummary(recoveries)}`,
    })
    for (const { date, action } of recoveries) {
      actions.push({ date, action, ...result })
      if (result.ok && action === 'resolve_out_of_window') {
        delete next.entries[date]
      } else {
        const entry = next.entries[date]
        next.entries[date] = {
          ...entry,
          alertOpen: !result.ok && entry.alertOpen,
          pendingResolve: !result.ok,
        }
      }
    }
  }

  const failed = actions.some((action) => !action.ok)
  if (failed) {
    const missing = actions.some((action) => action.reason === 'telegram_not_configured')
    logger?.warn?.(
      missing
        ? '[verify-benchmark] Telegram not configured'
        : '[verify-benchmark] Telegram delivery failed'
    )
  }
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
  telegramEnv = undefined,
  notify = telegramOnly(notifyAlert, telegramEnv),
  resolve = telegramOnly(resolveAlert, telegramEnv),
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

  if (telegramEnv && !alertResult.failed && !resolveTelegramConfig(telegramEnv).configured) {
    logger?.warn?.('[verify-benchmark] Telegram not configured')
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

  const hasUnverifiedRaw =
    Boolean(raw.error) || outcomes.some((outcome) => isUnverifiedRawOutcome(outcome.verdict))
  const ok = failures.length === 0 && !counts.mismatch && !hasUnverifiedRaw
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
