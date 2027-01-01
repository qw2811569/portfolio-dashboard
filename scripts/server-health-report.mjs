#!/usr/bin/env node

import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isMainModule } from './lib/is-main-module.mjs'
import { fileURLToPath } from 'node:url'
import { notifyAlert } from './notify-alert.mjs'
import { parseRetentionDays } from '../api/_lib/retention-days.js'
import {
  countElapsedCalendarDays,
  countElapsedWeekdays,
  getLastSuccessBlobKey,
  readLastSuccessMarker,
} from '../src/lib/cronLastSuccess.js'
import {
  HOLIDAY_CALENDAR_COVERED_THROUGH,
  isHolidayCalendarStale,
} from '../src/lib/twse-holidays.js'
import {
  FOMC_ANCHORS_COVERED_THROUGH,
  isFomcCalendarStale,
} from '../src/lib/calendarFixedEvents.js'
import { hostOverrideOf, resolveGithubToken, TARGET_HOST } from './lib/github-token.mjs'
import { resolveLastTradingDayKey } from '../src/lib/market.js'
import { formatTaipeiDate } from '../src/lib/datetime.js'
import { provenClosedMarketStatus } from '../api/_lib/chips/market-closed-day.js'
import { evaluateDailySnapshotManifest } from '../api/_lib/daily-snapshot.js'

const moduleUrl = new URL(import.meta.url)
const DEFAULT_SYSTEMD_TIMER_DIR =
  moduleUrl.protocol === 'file:'
    ? fileURLToPath(new URL('../deploy/systemd/', moduleUrl))
    : path.resolve(process.cwd(), 'deploy/systemd')

export function discoverRequiredTimers(timerDir = DEFAULT_SYSTEMD_TIMER_DIR) {
  const timers = readdirSync(timerDir, { withFileTypes: true })
    .filter(
      (entry) => (entry.isFile() || entry.isSymbolicLink()) && /^jcv-.+\.timer$/u.test(entry.name)
    )
    .map((entry) => entry.name.slice(0, -'.timer'.length))
    .sort((left, right) => left.localeCompare(right))

  if (timers.length === 0) {
    throw new Error(
      `[server-health] no jcv-*.timer files found in ${timerDir}; refusing to report healthy with empty registry`
    )
  }

  return timers
}

// deploy/systemd is the canonical registry. Adding a jcv-*.timer file automatically
// enrolls the unit in both the installed-timer and failed-journal health gates.
export const REQUIRED_TIMERS = Object.freeze(existsSync(DEFAULT_SYSTEMD_TIMER_DIR) ? discoverRequiredTimers() : [])

const warmMarkerJobs = ['price', 'institutional', 'margin', 'valuation', 'shareholding'].map(
  dataset => ({ job: 'warm-finmind-' + dataset, cadence: 'trading', access: 'private' })
)

export const CRON_MARKER_JOBS = Object.freeze([
  ...warmMarkerJobs,
  { job: 'compute-valuations', cadence: 'daily', maxDayGap: 1, access: 'private' },
  { job: 'collect-daily-events', cadence: 'weekday-daily', maxWeekdayGap: 1, access: 'public' },
  { job: 'collect-target-prices', cadence: 'weekday-daily', maxWeekdayGap: 1, access: 'private' },
  { job: 'collect-close', cadence: 'weekday-daily', maxWeekdayGap: 1, access: 'private' },
  { job: 'collect-chips', cadence: 'weekday-daily', maxWeekdayGap: 1, access: 'private' },
  {
    job: 'chips-correctness-gate',
    cadence: 'weekday-daily',
    maxWeekdayGap: 1,
    access: 'private',
  },
  { job: 'collect-news', cadence: 'weekday-daily', maxWeekdayGap: 1, access: 'public' },
  { job: 'confirm-daily-report', cadence: 'weekday-daily', maxWeekdayGap: 1, access: 'private' },
  { job: 'daily-snapshot', cadence: 'daily', maxDayGap: 1, access: 'private' },
  // Separate lane from `daily-snapshot` on purpose. The snapshot worker writes the
  // artifact lane's marker even when canonical portfolio pricing fails, so the outer
  // green marker hid an all-day pricing outage. The producer
  // (`agent-bridge-standalone/workers/snapshot-worker.mjs`) states the gap in its own
  // comment — "NOTHING CONSUMES IT YET" — and names this registry as the missing reader.
  { job: 'snapshot-portfolios', cadence: 'daily', maxDayGap: 1, access: 'private' },
  { job: 'morning-note', cadence: 'weekday-daily', maxWeekdayGap: 1, access: 'private' },
  // PR-HPI-2b: the preannouncement archive runs Mon–Fri 07:30 Asia/Taipei; a silent timer must show up here
  { job: 'collect-corporate-action-preannouncements', cadence: 'weekday-daily', maxWeekdayGap: 1, access: 'private' },
])

const JOURNAL_FAILURE_TIMERS = Object.freeze(
  REQUIRED_TIMERS.filter((timer) => timer !== 'jcv-server-health')
)

const DEFAULT_API_ORIGIN = 'http://127.0.0.1:3000'
const DEFAULT_PUBLIC_ORIGIN = 'http://34.80.207.76'
const DEFAULT_OUTPUT_DIR = path.resolve(process.cwd(), '.tmp/server-health')
const DEFAULT_DATA_DIR = path.resolve(process.cwd(), 'data')
const DEFAULT_FINMIND_CACHE_DIR = path.resolve(DEFAULT_DATA_DIR, 'finmind-cache')
const DEFAULT_RESEARCH_DIR = path.resolve(DEFAULT_DATA_DIR, 'research')
const DEFAULT_CHIPS_CORRECTNESS_ARTIFACT = path.resolve(
  process.cwd(),
  '.tmp/chips-correctness/latest.json'
)
const RECENT_CHIPS_REPORTS = 5
const CHIPS_CORRECTNESS_STALE_AFTER_MS = 2 * 24 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 10_000
const DATA_DISK_WARN_FULL_PERCENT = 90
const DATA_DISK_ALERT_FULL_PERCENT = 92
const JOURNAL_FAILURE_PATTERNS = Object.freeze([
  /\b(?:Failed with result|Main process exited|fatal error|handler failed|failed:|failed because|timed out|timeout)\b/iu,
  /\bHTTP\s+500\b/iu,
  /\bstatus=500\b/iu,
  /(?:^|[\s,;:])500(?:[\s,;:]|$)/u,
])

function normalizeOrigin(value, fallback) {
  return String(value || fallback).replace(/\/+$/u, '')
}

function getTaipeiDateKey(value) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value)
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${byType.year}-${byType.month}-${byType.day}`
}

function buildInternalHeaders() {
  const token = String(
    process.env.BRIDGE_INTERNAL_TOKEN || process.env.BRIDGE_AUTH_TOKEN || ''
  ).trim()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

export function execCommandText(command, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        encoding: 'utf8',
        timeout: options.timeoutMs || FETCH_TIMEOUT_MS,
        maxBuffer: options.maxBuffer || 1024 * 1024 * 10,
      },
      (error, stdout = '', stderr = '') => {
        resolve({
          ok: !error,
          exitCode: typeof error?.code === 'number' ? error.code : error ? 1 : 0,
          stdout,
          stderr,
          error: error?.message || null,
        })
      }
    )
  })
}

function addCheck(checks, { id, label, ok, details = {}, severity = 'error', status }) {
  const resolvedStatus = status || (ok ? 'pass' : severity === 'warn' ? 'warn' : 'fail')
  checks.push({
    id,
    label,
    status: resolvedStatus,
    severity,
    details,
  })
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function parseTimeMs(value) {
  const ms = new Date(value).getTime()
  return Number.isFinite(ms) ? ms : null
}

function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size >= 10 || index === 0 ? size.toFixed(0) : size.toFixed(1)} ${units[index]}`
}

async function measureDirectorySize(rootPath, options = {}) {
  const readDir = options.readdir || readdir
  const statImpl = options.stat || stat
  let totalBytes = 0
  let fileCount = 0
  let errorCount = 0

  async function walk(targetPath) {
    let entries
    try {
      entries = await readDir(targetPath, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') return
      errorCount += 1
      return
    }

    for (const entry of entries) {
      const childPath = path.join(targetPath, entry.name)
      if (entry.isDirectory()) {
        await walk(childPath)
        continue
      }
      if (!entry.isFile()) continue
      try {
        const meta = await statImpl(childPath)
        if (meta.isFile()) {
          fileCount += 1
          totalBytes += meta.size
        }
      } catch {
        errorCount += 1
      }
    }
  }

  await walk(rootPath)
  return { path: rootPath, totalBytes, humanBytes: formatBytes(totalBytes), fileCount, errorCount }
}

async function readDataFilesystemUsage(dataDir, options = {}) {
  const statfsImpl = options.statfs || fsPromises.statfs
  if (typeof statfsImpl !== 'function') {
    return { available: false, reason: 'statfs-unavailable', path: dataDir }
  }

  try {
    const fsStats = await statfsImpl(dataDir)
    const blockSize = Number(fsStats.bsize || fsStats.frsize || 0)
    const totalBlocks = Number(fsStats.blocks)
    const availableBlocks = Number(fsStats.bavail ?? fsStats.bfree)
    if (
      !Number.isFinite(blockSize) ||
      !Number.isFinite(totalBlocks) ||
      !Number.isFinite(availableBlocks) ||
      totalBlocks <= 0
    ) {
      return { available: false, reason: 'statfs-invalid', path: dataDir }
    }
    const totalBytes = totalBlocks * blockSize
    const freeBytes = Math.max(0, availableBlocks * blockSize)
    const usedBytes = Math.max(0, totalBytes - freeBytes)
    const fullPercent = Number(((usedBytes / totalBytes) * 100).toFixed(2))
    const freePercent = Number((100 - fullPercent).toFixed(2))
    return {
      available: true,
      path: dataDir,
      totalBytes,
      usedBytes,
      freeBytes,
      fullPercent,
      freePercent,
      totalHuman: formatBytes(totalBytes),
      freeHuman: formatBytes(freeBytes),
    }
  } catch (error) {
    return {
      available: false,
      reason: error?.code || 'statfs-failed',
      path: dataDir,
      error: error?.message || String(error),
    }
  }
}

function summarizeChipsCorrectnessReport(report) {
  return {
    generatedAt: report?.generatedAt || null,
    targetDate: report?.targetDate || null,
    newestSnapshotDate: report?.newestSnapshotDate || null,
    ran: typeof report?.ran === 'boolean' ? report.ran : null,
    dryRun: typeof report?.dryRun === 'boolean' ? report.dryRun : null,
    // Per-half promotion state — the reconcile half can page P1 while `dryRun` is still true.
    reconcileDryRun: typeof report?.reconcileDryRun === 'boolean' ? report.reconcileDryRun : null,
    // A due P1 that silently did not deliver (missing token / gh CLI) — surface it so a
    // broken alert path is visible in the daily health report, not just green-and-silent.
    reconcileAlertUndelivered:
      report?.reconcileAlert?.attempted === true && report.reconcileAlert.delivered !== true
        ? report.reconcileAlert.reason || 'unknown'
        : null,
    realMutationCount: Number.isFinite(report?.realMutationCount)
      ? report.realMutationCount
      : null,
    skipReason: report?.skipReason || null,
  }
}

function isNoTodaySnapshotSkip(report) {
  return report?.ran === false && report?.skipReason === 'no_today_snapshot'
}

// A closed day owes no snapshot, whatever its report says: as the latest report it must not
// clear a degrade, and between two reports it must not separate them.
function isClosedDayReport(report) {
  return provenClosedMarketStatus(report?.targetDate) !== null
}

function hasConsecutiveNoTodaySnapshotSkip(report, recentReports = []) {
  if (!isNoTodaySnapshotSkip(report) && !isClosedDayReport(report)) return false
  const byTargetDate = new Map()
  for (const candidate of [...recentReports, report]) {
    const targetDate = String(candidate?.targetDate || '').trim()
    if (targetDate) byTargetDate.set(targetDate, candidate) // the latest report wins its day
  }
  const owed = [...byTargetDate.entries()]
    .filter(([, candidate]) => !isClosedDayReport(candidate))
    .sort(([left], [right]) => right.localeCompare(left))
    .slice(0, 2)
  return owed.length === 2 && owed.every(([, candidate]) => isNoTodaySnapshotSkip(candidate))
}

async function defaultReadChipsCorrectnessArtifact(artifactPath) {
  const [raw, artifactStat] = await Promise.all([
    readFile(artifactPath, 'utf8'),
    stat(artifactPath),
  ])
  const report = parseJson(raw)
  if (!report) throw new Error('invalid chips correctness artifact JSON')

  const dir = path.dirname(artifactPath)
  let recentReports = []
  try {
    const datedNames = (await readdir(dir))
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/u.test(name))
      .sort()
      .reverse()
    // Closed days do not use up the window: a long holiday is more than five of them.
    let judged = 0
    for (const name of datedNames) {
      const recent = parseJson(await readFile(path.join(dir, name), 'utf8'))
      if (!recent) continue
      recentReports.push(recent)
      if (!isClosedDayReport(recent)) judged += 1
      if (judged >= RECENT_CHIPS_REPORTS) break
    }
  } catch {
    recentReports = []
  }

  return {
    path: artifactPath,
    modifiedAt: artifactStat.mtime,
    report,
    recentReports,
  }
}

async function readResponseBody(response) {
  if (typeof response.text === 'function') return response.text()
  if (typeof response.json === 'function') return JSON.stringify(await response.json())
  return ''
}

function fetchOptions(headers = {}) {
  const options = {
    cache: 'no-store',
    redirect: 'manual',
    headers,
  }
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    options.signal = AbortSignal.timeout(FETCH_TIMEOUT_MS)
  }
  return options
}

async function fetchJson(url, { fetchImpl, headers = {} }) {
  const response = await fetchImpl(url, fetchOptions(headers))
  const text = await readResponseBody(response)
  return {
    ok: response.ok,
    status: response.status,
    contentType: response.headers?.get?.('content-type') || '',
    json: parseJson(text),
    text: text.slice(0, 240),
  }
}

async function fetchStatus(url, { fetchImpl }) {
  const response = await fetchImpl(url, fetchOptions())
  const text = await readResponseBody(response)
  return {
    ok: response.status >= 200 && response.status < 400,
    status: response.status,
    contentType: response.headers?.get?.('content-type') || '',
    wwwAuthenticate: response.headers?.get?.('www-authenticate') || '',
    text: text.slice(0, 120),
  }
}

// Rebuild from known numeric fields only. Legacy private markers can contain
// arbitrary provider errors, paths and identifiers, even inside reason.
function readWarmGaps(reason) {
  const valid = value => Number.isSafeInteger(value) && value >= 0
  const gaps = {}
  for (const key of ['unknownEmpty', 'incomplete', 'coverageGaps']) {
    const group = reason?.[key]
    if (!valid(group?.count) || !Array.isArray(group.missingDays) ||
      group.missingDays.length !== group.count ||
      !group.missingDays.every(value => value === null || valid(value))) return null
    gaps[key] = { count: group.count, missingDays: group.missingDays }
  }
  for (const key of ['failures', 'deferred', 'cacheMissing']) {
    if (!valid(reason[key])) return null
    gaps[key] = reason[key]
  }
  return gaps
}

function evaluateWarmMarker(marker, now) {
  if (marker.lastAttemptStatus && marker.lastAttemptStatus !== 'success') {
    return { ok: false, reason: 'last_attempt_failed', gaps: readWarmGaps(marker.reason) }
  }
  const time = typeof marker.lastSuccessAt === 'string' ? Date.parse(marker.lastSuccessAt) : NaN
  if (!Number.isFinite(time) || time > now.getTime()) {
    return { ok: false, reason: 'missing_last_success' }
  }
  // The nightly audit covers yesterday. A weekday holiday cannot make a
  // Thursday marker late on the following Monday morning.
  const yesterday = formatTaipeiDate(new Date(now.getTime() - 86400000))
  const expected = resolveLastTradingDayKey(yesterday)
  const lastSuccess = new Date(time)
  const ok = formatTaipeiDate(lastSuccess) >= expected
  return { ok, reason: ok ? 'fresh' : 'stale_marker', expected, lastSuccessAt: lastSuccess.toISOString() }
}

function evaluateCronMarker(marker, config, now) {
  if (!marker) return { ok: false, reason: 'missing_marker' }
  if (config.cadence === 'trading') return evaluateWarmMarker(marker, now)

  const lastAttemptStatus = String(marker.lastAttemptStatus || '').trim()
  if (lastAttemptStatus && lastAttemptStatus !== 'success') {
    return {
      ok: false,
      reason: 'last_attempt_failed',
      lastSuccessAt: marker.lastSuccessAt || null,
      lastAttemptAt: marker.lastAttemptAt || null,
      error: marker.error || null,
    }
  }

  const lastSuccessAt = String(marker.lastSuccessAt || '').trim()
  if (!lastSuccessAt || Number.isNaN(new Date(lastSuccessAt).getTime())) {
    return { ok: false, reason: 'missing_last_success', lastSuccessAt: lastSuccessAt || null }
  }

  const elapsedWeekdays = countElapsedWeekdays(lastSuccessAt, now)
  const elapsedDays = countElapsedCalendarDays(lastSuccessAt, now)
  const isDaily = config.cadence === 'daily'
  const late = isDaily
    ? elapsedDays > (config.maxDayGap ?? 1)
    : elapsedWeekdays > (config.maxWeekdayGap ?? 1)

  return {
    ok: !late,
    reason: late ? 'stale_marker' : 'fresh',
    lastSuccessAt,
    lastAttemptAt: marker.lastAttemptAt || null,
    elapsedWeekdays,
    elapsedDays,
    maxWeekdayGap: config.maxWeekdayGap ?? null,
    maxDayGap: config.maxDayGap ?? null,
  }
}

function isFailureJournalLine(line) {
  return JOURNAL_FAILURE_PATTERNS.some((pattern) => pattern.test(String(line || '')))
}

function isServerHealthJournalLine(line) {
  return /\bjcv-server-health(?:\.service)?\b|JCV Server Health|recent jcv journal has no failed\/timeout\/500 entries/iu.test(
    String(line || '')
  )
}

function extractJournalServiceUnit(line) {
  // The `@instance` segment is not optional decoration: five of the required
  // timers are template instances, and a line this fails to attribute is
  // counted as a failure unconditionally by the caller.
  const match = String(line || '').match(/\b(jcv-[a-z0-9-]+(?:@[^\s:]+)?\.service)\b/iu)
  return match ? match[1] : ''
}

async function readUnitFailureStates(runCommand) {
  const units = JOURNAL_FAILURE_TIMERS.map((timer) => `${timer}.service`)
  const result = await runCommand('systemctl', ['is-failed', ...units])
  const states = String(result.stdout || '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
  return new Map(units.map((unit, index) => [unit, states[index] || 'unknown']))
}

/**
 * Control-plane health, measured by things a crash loop cannot fake.
 *
 * The old `checkPm2` asserted `status === 'online'` and nothing else. During the
 * 2026-07-20 outage the API was restarting ~3.4 times per second, so a process
 * genuinely existed at every sampling instant and this line reported `[PASS]`
 * for 32 days. The report as a whole was FAIL — the HTTP checks caught it — but
 * a line that actively says "fine" about the exact thing that is broken teaches
 * the reader to discount the whole report.
 *
 * Two signals replace the one that lied, and they are independent on purpose:
 * a crash loop trips restart velocity, a deleted release trips the pin check,
 * and either one alone is enough. `status` and `cwd` stay in details for the
 * human reading `latest.md`, but no longer decide the verdict.
 *
 * Restart velocity needs a previous sample, kept in
 * `.tmp/server-health/pm2-watch.json`. A counter going backwards means the entry
 * was recreated, so the baseline is rewritten instead of judged.
 */
const PM2_RESTART_FAIL_PER_DAY = 60
const PM2_RESTART_WARN_PER_DAY = 20

export function evaluateRestartVelocity(previous, current, elapsedMs) {
  if (!previous || !Number.isFinite(previous.restarts)) return { verdict: 'baseline' }
  if (!Number.isFinite(current) || !Number.isFinite(elapsedMs) || elapsedMs <= 0) {
    return { verdict: 'baseline' }
  }
  const delta = current - previous.restarts
  // Backwards means the PM2 entry was deleted and recreated; that is a new
  // baseline, not a healthy or unhealthy rate.
  if (delta < 0) return { verdict: 'baseline' }
  const perDay = (delta / elapsedMs) * 86_400_000
  if (perDay >= PM2_RESTART_FAIL_PER_DAY) return { verdict: 'fail', perDay, delta }
  if (perDay >= PM2_RESTART_WARN_PER_DAY) return { verdict: 'warn', perDay, delta }
  return { verdict: 'ok', perDay, delta }
}

async function checkPm2(
  checks,
  { runCommand, pm2Name, watchStatePath, now = new Date(), pinExistsImpl = existsSync }
) {
  const result = await runCommand('pm2', ['jlist'])
  const list = parseJson(result.stdout)
  const app = Array.isArray(list) ? list.find((item) => item?.name === pm2Name) : null
  const env = app?.pm2_env || {}
  const status = env.status || null
  const restarts = Number(env.restart_time)

  let previous = null
  if (watchStatePath) {
    try {
      previous = parseJson(readFileSync(watchStatePath, 'utf8'))?.[pm2Name] || null
    } catch {
      // First run, or the state file was removed. Either way there is no
      // previous sample to compare against; velocity falls back to baseline.
    }
  }
  const elapsedMs = previous?.at ? now.getTime() - Date.parse(previous.at) : NaN
  const velocity = evaluateRestartVelocity(previous, restarts, elapsedMs)

  // A pinned release that no longer exists is the failure that started the
  // outage; it is observable directly rather than inferred from symptoms.
  const pinPaths = [env.pm_cwd, env.EXPECTED_REPO_DIR, env.DEPLOY_REPO_DIR].filter(Boolean)
  const deadPins = pinPaths.filter((dir) => !pinExistsImpl(dir))

  addCheck(checks, {
    id: 'pm2-api-online',
    label: `pm2 ${pm2Name} control plane is healthy`,
    ok: result.ok && status === 'online' && velocity.verdict !== 'fail' && deadPins.length === 0,
    details: {
      commandOk: result.ok,
      status,
      restarts: Number.isFinite(restarts) ? restarts : null,
      restartVelocity: velocity,
      deadPins,
      cwd: env.pm_cwd || null,
      script: env.pm_exec_path || null,
      error: result.error,
      stderr: result.stderr.slice(0, 240),
    },
  })

  if (watchStatePath && Number.isFinite(restarts)) {
    try {
      let existing = {}
      try {
        existing = parseJson(readFileSync(watchStatePath, 'utf8')) || {}
      } catch {
        existing = {}
      }
      existing[pm2Name] = { restarts, at: now.toISOString() }
      mkdirSync(path.dirname(watchStatePath), { recursive: true })
      writeFileSync(watchStatePath, `${JSON.stringify(existing, null, 2)}\n`)
    } catch {
      // Sampling state is best-effort: losing it costs one round of velocity
      // data, never the run.
    }
  }
}

async function checkHttp(checks, { apiOrigin, publicOrigin, fetchImpl, headers }) {
  for (const item of [
    {
      id: 'api-healthz',
      label: 'loopback API /healthz returns JSON ok',
      url: `${apiOrigin}/healthz`,
    },
    {
      id: 'public-healthz',
      label: 'public /healthz reaches API JSON',
      url: `${publicOrigin}/healthz`,
    },
  ]) {
    try {
      const result = await fetchJson(item.url, { fetchImpl, headers })
      addCheck(checks, {
        id: item.id,
        label: item.label,
        ok: result.ok && result.json?.ok === true,
        details: result,
      })
    } catch (error) {
      addCheck(checks, {
        id: item.id,
        label: item.label,
        ok: false,
        details: { url: item.url, error: error?.message || String(error) },
      })
    }
  }

  try {
    const result = await fetchStatus(`${publicOrigin}/`, { fetchImpl })
    // A Basic-auth challenge is the intended state, not a failure. The
    // 2026-07-17 login incident was fixed precisely by putting `location /`
    // behind Basic auth, so an unauthenticated probe MUST get 401 with a
    // WWW-Authenticate header. Treating that as a failure printed a permanent
    // red line for the protection working — and a report that always has a red
    // line teaches the reader to skim past all of them, which is how the
    // 2026-07-20 outage stayed unnoticed for 32 days.
    //
    // A bare 401 without the challenge header is still a failure: that is not
    // nginx asking for credentials, it is something else refusing the request.
    const challenge = result.wwwAuthenticate || ''
    const isAuthChallenge = result.status === 401 && /^basic/i.test(challenge.trim())
    addCheck(checks, {
      id: 'nginx-root',
      label: 'nginx public root responds',
      ok: result.ok || isAuthChallenge,
      details: { ...result, authChallenge: isAuthChallenge },
    })
  } catch (error) {
    addCheck(checks, {
      id: 'nginx-root',
      label: 'nginx public root responds',
      ok: false,
      details: { url: `${publicOrigin}/`, error: error?.message || String(error) },
    })
  }
}

async function checkTimers(checks, { runCommand }) {
  if (!REQUIRED_TIMERS.length) throw new Error('missing systemd timer registry')
  const result = await runCommand('systemctl', [
    'list-timers',
    '--all',
    '--no-pager',
    '--plain',
    'jcv-*',
  ])
  const missing = REQUIRED_TIMERS.filter((timer) => !result.stdout.includes(`${timer}.timer`))

  addCheck(checks, {
    id: 'systemd-jcv-timers',
    label: 'systemd has all required jcv timers',
    ok: result.ok && missing.length === 0,
    details: {
      missing,
      commandOk: result.ok,
      stderr: result.stderr.slice(0, 240),
    },
  })
}

async function checkCronMarkers(checks, { readMarker, now }, jobs = CRON_MARKER_JOBS) {
  for (const config of jobs) {
    const warm = config.cadence === 'trading'
    try {
      const marker = await readMarker(config.job, { access: config.access, logger: warm ? { warn() {} } : console })
      const evaluation = evaluateCronMarker(marker, config, now)
      addCheck(checks, {
        id: `cron-marker-${config.job}`,
        label: warm ? `${config.job} ${evaluation.reason}` : `${config.job} last-success marker is fresh`,
        ok: evaluation.ok,
        details: evaluation,
      })
    } catch (error) {
      addCheck(checks, {
        id: `cron-marker-${config.job}`,
        label: `${config.job} last-success marker is readable`,
        ok: false,
        details: warm ? { reason: 'unreadable_marker' } : { error: error?.message || String(error), code: error?.code || null },
      })
    }
  }
}

async function notifyDiskPressure(details, now) {
  if (!details?.filesystem?.available) return { notified: false }
  if (Number(details.filesystem.fullPercent) < DATA_DISK_ALERT_FULL_PERCENT) {
    return { notified: false }
  }

  try {
    await notifyAlert({
      title: `data disk ${details.filesystem.fullPercent.toFixed(1)}% full`,
      body: [
        `Data path: ${details.filesystem.path}`,
        `Full:      ${details.filesystem.fullPercent}%`,
        `Free:      ${details.filesystem.freeHuman} (${details.filesystem.freePercent}%)`,
        `Total:     ${details.filesystem.totalHuman}`,
        '',
        `finmind-cache: ${details.sizes.finmindCache.humanBytes} (${details.sizes.finmindCache.fileCount} files)`,
        `research:      ${details.sizes.research.humanBytes} (${details.sizes.research.fileCount} files)`,
      ].join('\n'),
      severity: 'P1',
      source: 'server-health',
      topic: 'data-disk-pressure',
      dedupeKey: `data-disk-pressure-${getTaipeiDateKey(now)}`,
      labels: ['ops-alert', 'P1', 'server-health', 'data-disk-pressure'],
    })
    return { notified: true }
  } catch (error) {
    const notifyError = error?.message || String(error)
    console.warn(`[server-health] data disk notify failed: ${notifyError}`)
    return { notified: false, notifyError }
  }
}

// ROOT-C gate: alert ~60 days BEFORE the hardcoded TWSE holiday calendar runs
// out, so a human adds next year's dates before isMarketHoliday() silently starts
// returning false (which makes isTradingDay treat next year's holidays as trading days
// and freshness over-age across the next LNY). Within 60 days → warn-row + a P2
// notifyAlert (a WARN report row alone never pages — summarize() only flags
// status==='fail', so the pre-expiry heads-up MUST have its own delivery path, per
// Codex #595 review). Past the coverage end → error-row + P1 (the bomb is firing).
export async function checkHolidayCalendarCoverage(checks, { now, notify = notifyAlert }) {
  const todayKey = getTaipeiDateKey(now)
  const stale = isHolidayCalendarStale(todayKey)
  const pastCoverage = todayKey > HOLIDAY_CALENDAR_COVERED_THROUGH
  // dedupeKey carries severity so a warn→past escalation is NOT suppressed as a dup.
  const dedupeKey = `holiday-calendar-${pastCoverage ? 'past' : 'warn'}-${todayKey.slice(0, 7)}`
  const action = stale
    ? 'Add next year TWSE holidays to src/lib/twse-holidays.js and bump HOLIDAY_CALENDAR_COVERED_THROUGH (TWSE publishes ~late in the year).'
    : 'ok'
  addCheck(checks, {
    id: 'holiday-calendar-coverage',
    label: `TWSE holiday calendar covers through ${HOLIDAY_CALENDAR_COVERED_THROUGH}`,
    ok: !stale,
    severity: pastCoverage ? 'error' : 'warn',
    details: { today: todayKey, coveredThrough: HOLIDAY_CALENDAR_COVERED_THROUGH, pastCoverage, action, dedupeKey },
  })

  if (!stale) return { notified: false }
  const severity = pastCoverage ? 'P1' : 'P2'
  try {
    await notify({
      title: pastCoverage
        ? `TWSE holiday calendar EXPIRED (covered only through ${HOLIDAY_CALENDAR_COVERED_THROUGH})`
        : `TWSE holiday calendar runs out ${HOLIDAY_CALENDAR_COVERED_THROUGH} (<60 days)`,
      body: [
        `Today (Taipei): ${todayKey}`,
        `Covered through: ${HOLIDAY_CALENDAR_COVERED_THROUGH}`,
        pastCoverage
          ? 'isMarketHoliday() now returns false for every uncovered holiday → isTradingDay treats them as trading days and freshness over-ages. FIX NOW.'
          : 'Add next year holidays before coverage ends, else the calendar silently fails at year boundary.',
        action,
      ].join('\n'),
      severity,
      source: 'server-health',
      topic: 'holiday-calendar-coverage',
      dedupeKey,
      labels: ['ops-alert', severity, 'server-health', 'holiday-calendar-coverage'],
    })
    return { notified: true }
  } catch (error) {
    const notifyError = error?.message || String(error)
    console.warn(`[server-health] holiday calendar notify failed: ${notifyError}`)
    return { notified: false, notifyError }
  }
}

// Same silent-exhaustion class as the holiday calendar (above), for the hardcoded Fed
// FOMC schedule in src/lib/calendarFixedEvents.js. Past the last anchor year, buildFomcEvents()
// emits no 'FOMC 利率決議' events into the event-calendar API + daily-events cron with no
// signal. Warn ~60 days before coverage ends → warn-row + P2; past the coverage end → error-row
// + P1. Pre-expiry heads-up needs its own delivery path (status stays 'ok' until stale).
export async function checkFomcCalendarCoverage(checks, { now, notify = notifyAlert }) {
  const todayKey = getTaipeiDateKey(now)
  const stale = isFomcCalendarStale(todayKey)
  const pastCoverage = todayKey > FOMC_ANCHORS_COVERED_THROUGH
  // dedupeKey carries severity so a warn→past escalation is NOT suppressed as a dup.
  const dedupeKey = `fomc-calendar-${pastCoverage ? 'past' : 'warn'}-${todayKey.slice(0, 7)}`
  const action = stale
    ? 'Add the next Fed schedule to FOMC_ANCHORS_BY_YEAR in src/lib/calendarFixedEvents.js and bump FOMC_ANCHORS_COVERED_THROUGH (federalreserve.gov/monetarypolicy/fomccalendars.htm).'
    : 'ok'
  addCheck(checks, {
    id: 'fomc-calendar-coverage',
    label: `FOMC calendar covers through ${FOMC_ANCHORS_COVERED_THROUGH}`,
    ok: !stale,
    severity: pastCoverage ? 'error' : 'warn',
    details: { today: todayKey, coveredThrough: FOMC_ANCHORS_COVERED_THROUGH, pastCoverage, action, dedupeKey },
  })

  if (!stale) return { notified: false }
  const severity = pastCoverage ? 'P1' : 'P2'
  try {
    await notify({
      title: pastCoverage
        ? `FOMC calendar EXPIRED (covered only through ${FOMC_ANCHORS_COVERED_THROUGH})`
        : `FOMC calendar runs out ${FOMC_ANCHORS_COVERED_THROUGH} (<60 days)`,
      body: [
        `Today (Taipei): ${todayKey}`,
        `Covered through: ${FOMC_ANCHORS_COVERED_THROUGH}`,
        pastCoverage
          ? 'buildFomcEvents() now emits NO FOMC events → 利率決議 silently missing from event-calendar + daily-events cron. FIX NOW.'
          : 'Add the next Fed schedule before coverage ends, else FOMC events silently drop at year boundary.',
        action,
      ].join('\n'),
      severity,
      source: 'server-health',
      topic: 'fomc-calendar-coverage',
      dedupeKey,
      labels: ['ops-alert', severity, 'server-health', 'fomc-calendar-coverage'],
    })
    return { notified: true }
  } catch (error) {
    const notifyError = error?.message || String(error)
    console.warn(`[server-health] FOMC calendar notify failed: ${notifyError}`)
    return { notified: false, notifyError }
  }
}

async function checkDataDisk(checks, options) {
  const dataDir = path.resolve(options.dataDir || process.env.SERVER_HEALTH_DATA_DIR || DEFAULT_DATA_DIR)
  const finmindCacheDir = path.resolve(
    options.finmindCacheDir || process.env.FINMIND_CACHE_DIR || DEFAULT_FINMIND_CACHE_DIR
  )
  const researchDir = path.resolve(
    options.researchDir || process.env.SERVER_HEALTH_RESEARCH_DIR || DEFAULT_RESEARCH_DIR
  )
  const sizeOptions = { readdir: options.readdir, stat: options.stat }
  const [filesystem, finmindCache, research] = await Promise.all([
    readDataFilesystemUsage(dataDir, { statfs: options.statfs }),
    measureDirectorySize(finmindCacheDir, sizeOptions),
    measureDirectorySize(researchDir, sizeOptions),
  ])

  const details = {
    warnFullPercent: DATA_DISK_WARN_FULL_PERCENT,
    alertFullPercent: DATA_DISK_ALERT_FULL_PERCENT,
    filesystem,
    sizes: {
      finmindCache,
      research,
    },
  }

  const fullPercent = filesystem.available ? Number(filesystem.fullPercent) : 0
  const status =
    !filesystem.available || fullPercent >= DATA_DISK_WARN_FULL_PERCENT ? 'warn' : 'pass'
  addCheck(checks, {
    id: 'data-disk-free-space',
    label: 'data partition free space and cache sizes',
    ok: status === 'pass',
    status,
    severity: status === 'warn' ? 'warn' : 'info',
    details,
  })

  const notifyResult = await notifyDiskPressure(details, options.now)
  if (notifyResult?.notifyError) {
    addCheck(checks, {
      id: 'data-disk-notify-delivery',
      label: 'data disk pressure alert delivery works',
      ok: false,
      details: {
        topic: 'data-disk-pressure',
        error: notifyResult.notifyError,
      },
    })
  }
}

async function checkChipsCorrectnessArtifact(checks, { artifactPath, readArtifact, now }) {
  let artifact
  try {
    artifact = await readArtifact(artifactPath)
  } catch (error) {
    addCheck(checks, {
      id: 'chips-correctness-artifact',
      label: 'chips correctness gate artifact is fresh',
      ok: false,
      details: {
        path: artifactPath,
        freshness: 'missing',
        error: error?.message || String(error),
        code: error?.code || null,
      },
    })
    return
  }

  const report = artifact?.report
  if (!report || typeof report !== 'object') {
    addCheck(checks, {
      id: 'chips-correctness-artifact',
      label: 'chips correctness gate artifact is fresh',
      ok: false,
      details: {
        path: artifact?.path || artifactPath,
        freshness: 'invalid',
      },
    })
    return
  }

  const modifiedAtMs =
    parseTimeMs(artifact.modifiedAt) ?? parseTimeMs(report.generatedAt) ?? Number.NEGATIVE_INFINITY
  const ageMs = now.getTime() - modifiedAtMs
  const stale = !Number.isFinite(ageMs) || ageMs > CHIPS_CORRECTNESS_STALE_AFTER_MS
  const consecutiveNoTodaySnapshot = hasConsecutiveNoTodaySnapshotSkip(
    report,
    artifact.recentReports
  )
  const freshness = stale ? 'stale' : consecutiveNoTodaySnapshot ? 'degraded' : 'fresh'

  addCheck(checks, {
    id: 'chips-correctness-artifact',
    label: 'chips correctness gate artifact is fresh',
    ok: freshness === 'fresh',
    details: {
      path: artifact?.path || artifactPath,
      freshness,
      staleAfterHours: CHIPS_CORRECTNESS_STALE_AFTER_MS / 3600000,
      ageHours: Number.isFinite(ageMs) ? Number((ageMs / 3600000).toFixed(2)) : null,
      modifiedAt: Number.isFinite(modifiedAtMs) ? new Date(modifiedAtMs).toISOString() : null,
      consecutiveNoTodaySnapshot,
      ...summarizeChipsCorrectnessReport(report),
    },
  })
}

async function checkDailyProducts(checks, { apiOrigin, fetchImpl, headers }) {
  const endpoints = [
    {
      id: 'daily-snapshot-status',
      label: 'daily snapshot status is fresh',
      url: `${apiOrigin}/api/daily-snapshot-status?portfolioId=me`,
      ok: (payload) => payload?.ok === true && payload?.stale !== true,
    },
    {
      id: 'morning-note-status',
      label: 'morning note has usable snapshot output',
      url: `${apiOrigin}/api/morning-note?portfolioId=me`,
      ok: (payload) =>
        payload?.ok === true && payload?.snapshotStatus !== 'failed' && payload?.isFallback !== true,
    },
  ]

  for (const endpoint of endpoints) {
    try {
      const result = await fetchJson(endpoint.url, { fetchImpl, headers })
      addCheck(checks, {
        id: endpoint.id,
        label: endpoint.label,
        ok: result.ok && endpoint.ok(result.json),
        details: result,
      })
    } catch (error) {
      addCheck(checks, {
        id: endpoint.id,
        label: endpoint.label,
        ok: false,
        details: { url: endpoint.url, error: error?.message || String(error) },
      })
    }
  }
}

const GITHUB_TOKEN_WARN_DAYS = 14

// operator-facing 承諾範圍。只寫在 source 註解裡不算數——看報告的人看不到註解。
// 2026-08-23 複審：本格只打 `/rate_limit`，那個 endpoint 對 fine-grained token 不需要
// permission；真正的告警要 issue create／comment（需 Issues write）。所以綠燈不保證送得出去。
const VERIFIED_SCOPE = Object.freeze({
  verified: 'presence + authentication + expiry + routing-parity',
  notVerified: 'issues:write —— 綠燈不保證告警真的建得起 issue',
})

/**
 * GitHub PAT 到期監看。
 *
 * ops alert 鏈 (`scripts/notify-alert.mjs:423`) 在 `GITHUB_TOKEN` 缺席時直接
 * `{ skipped: true, reason: 'missing_github_token' }` 回傳——**沒有任何噪音**。
 * 那正是「declared but unwired」：告警機制在，但它從頭到尾沒有能力送出任何一則。
 * token 過期會製造完全相同的靜默，而且是在幾個月後、沒人記得的時候。
 *
 * 刻意的循環揭露：這一格自己不能靠 ops alert 送出去（要送的東西壞了正是它在查的），
 * 只落在健康報告檔面上。這是設計，不是遺漏。
 *
 * **這一格 PASS 只保證四件事**：token 存在於 notify-alert 讀的那個變數、能通過 GitHub 認證、
 * 未過期、且「這裡驗的那把 byte-exact 等於子行程 `gh` 會用的那把」（routing parity）。
 * **不保證它有 Issues write 權限**——本格只打 `/rate_limit`，該 endpoint 對 fine-grained token
 * 不需要 permission，而真正的 notify 要 issue create／comment。要那個保證得另做 write canary。
 *
 * GitHub 對 fine-grained / classic PAT 的已認證 REST 回應會帶
 * `github-authentication-token-expiration` header；沒有這個 header 代表該 token 不會過期。
 */
export async function checkGithubTokenExpiry(checks, { fetchImpl, env, now }) {
  // 與 notify-alert 共用 `scripts/lib/github-token.mjs`，兩邊不可能對「哪個變數算數」有不同認知。
  // 兩個實際壞法都在那支模組的 docblock 裡：只設 GH_TOKEN（gate 過不了、告警仍 skip），
  // 以及兩個都設但值不同（lane 驗 A、`gh` 用 B —— `gh` 的優先序是 GH_TOKEN > GITHUB_TOKEN）。
  const resolved = resolveGithubToken(env)
  const token = resolved.gate
  const hostOverride = hostOverrideOf(env)
  if (hostOverride) {
    addCheck(checks, {
      id: 'github-token',
      label: 'GitHub token（ops alert 鏈的鑰匙）',
      ok: false,
      severity: 'warn',
      details: {
        reason: 'unsupported_host',
        impact:
          `GH_HOST 被設成 ${hostOverride}，但子行程一律被 pin 回 ${TARGET_HOST}` +
          '（`githubChildEnv()` 覆寫 GH_HOST 並清空 enterprise 變數），所以告警不會送錯地方。' +
          '報這一條是因為這個設定會誤導 operator：它看起來生效，其實被忽略。清掉它。',
      },
    })
    return
  }
  if (resolved.conflict) {
    addCheck(checks, {
      id: 'github-token',
      label: 'GitHub token（ops alert 鏈的鑰匙）',
      ok: false,
      severity: 'warn',
      details: {
        reason: 'conflicting_tokens',
        impact:
          'GITHUB_TOKEN 與 GH_TOKEN 都有值且不同。子行程的兩個變數會被統一成 GITHUB_TOKEN 那把' +
          '（`githubChildEnv()`），所以**你設的 GH_TOKEN 不會被使用**——告警不會壞，但會誤導。' +
          '清掉 GH_TOKEN，或讓兩者相同。',
        ignoredSource: resolved.rawWinnerSource,
      },
    })
    return
  }
  if (resolved.misplaced) {
    addCheck(checks, {
      id: 'github-token',
      label: 'GitHub token（ops alert 鏈的鑰匙）',
      ok: false,
      severity: 'error',
      details: {
        reason: 'wrong_env_var',
        impact:
          '只設了 GH_TOKEN。notify-alert 只讀 GITHUB_TOKEN（scripts/notify-alert.mjs:419），' +
          '所以告警仍會 skipped:missing_github_token。把值改設到 GITHUB_TOKEN。',
      },
    })
    return
  }
  if (!token) {
    addCheck(checks, {
      id: 'github-token',
      label: 'GitHub token（ops alert 鏈的鑰匙）',
      ok: false,
      severity: 'error',
      details: {
        reason: 'missing',
        impact:
          'notify-alert 會一路 skipped:missing_github_token —— 所有 ops 告警靜默丟棄，不會有任何錯誤訊息',
      },
    })
    return
  }

  let response = null
  try {
    response = await fetchImpl('https://api.github.com/rate_limit', {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'jcv-server-health',
      },
    })
  } catch (error) {
    addCheck(checks, {
      id: 'github-token',
      label: 'GitHub token（ops alert 鏈的鑰匙）',
      ok: false,
      severity: 'warn',
      details: { reason: 'probe_failed', error: String(error?.message || error) },
    })
    return
  }

  if (!response?.ok) {
    // 401/403 = token 已失效或權限被撤，跟過期一樣讓整條鏈靜默，所以是 fail 不是 warn。
    addCheck(checks, {
      id: 'github-token',
      label: 'GitHub token（ops alert 鏈的鑰匙）',
      ok: false,
      severity: 'error',
      details: { reason: 'rejected', httpStatus: response?.status ?? null },
    })
    return
  }

  const raw = response.headers?.get?.('github-authentication-token-expiration') || ''
  if (!raw.trim()) {
    addCheck(checks, {
      id: 'github-token',
      label: 'GitHub token（ops alert 鏈的鑰匙）',
      ok: true,
      details: {
        expiresAt: null,
        note: 'GitHub 未回傳到期 header —— 此 token 不會過期',
        ...VERIFIED_SCOPE,
      },
    })
    return
  }

  // header 形如 `2027-08-23 05:00:00 UTC`，Date 不吃這個字面量，先正規化成 ISO。
  const iso = raw.trim().replace(' UTC', 'Z').replace(' ', 'T')
  const expiresMs = parseTimeMs(iso)
  if (expiresMs === null) {
    addCheck(checks, {
      id: 'github-token',
      label: 'GitHub token（ops alert 鏈的鑰匙）',
      ok: false,
      severity: 'warn',
      details: { reason: 'unparseable_expiry', header: raw.trim() },
    })
    return
  }

  const daysLeft = Math.floor((expiresMs - now.getTime()) / 86400000)
  const details = {
    expiresAt: new Date(expiresMs).toISOString(),
    daysLeft,
    ...VERIFIED_SCOPE,
  }
  if (daysLeft < 0) {
    addCheck(checks, { id: 'github-token', label: 'GitHub token（ops alert 鏈的鑰匙）', ok: false, severity: 'error', details })
    return
  }
  if (daysLeft < GITHUB_TOKEN_WARN_DAYS) {
    addCheck(checks, { id: 'github-token', label: 'GitHub token（ops alert 鏈的鑰匙）', ok: false, severity: 'warn', details })
    return
  }
  addCheck(checks, { id: 'github-token', label: 'GitHub token（ops alert 鏈的鑰匙）', ok: true, details })
}

async function checkJournal(checks, { runCommand }) {
  const unitArgs = JOURNAL_FAILURE_TIMERS.flatMap((timer) => ['-u', `${timer}.service`])
  const unitFailureStates = await readUnitFailureStates(runCommand)
  // `--output=with-unit` replaces the syslog identifier with the owning unit, so
  // a line logged by a child process (`curl[1388759]: curl: (22) ...`) is still
  // attributable. Without it the unit has to be guessed from the message text,
  // and an unattributable line counts as a failure unconditionally — a recovered
  // unit would stay red on its own stderr. On a journalctl too old to know the
  // flag the command fails, which fails this check closed.
  const result = await runCommand('journalctl', [
    '--since',
    '24 hours ago',
    '--no-pager',
    '--output=with-unit',
    ...unitArgs,
  ])
  const failureLines = String(result.stdout || '')
    .split(/\r?\n/u)
    .filter((line) => !isServerHealthJournalLine(line))
    .filter((line) => isFailureJournalLine(line))

  const matches = failureLines
    .filter((line) => {
      const unit = extractJournalServiceUnit(line)
      if (!unit) return true
      return unitFailureStates.get(unit) === 'failed'
    })
    .slice(0, 20)
  const recoveredMatches = failureLines
    .filter((line) => {
      const unit = extractJournalServiceUnit(line)
      return unit && unitFailureStates.get(unit) !== 'failed'
    })
    .slice(0, 20)

  addCheck(checks, {
    id: 'journal-24h',
    label: 'recent jcv journal has no failed/timeout/500 entries',
    ok: result.ok && matches.length === 0,
    details: {
      commandOk: result.ok,
      matches,
      recoveredMatches,
      stderr: result.stderr.slice(0, 240),
    },
  })
}

const WEBHOOK_DEPLOY_STALE_CRITICAL_HOURS = 12
const WEBHOOK_DEPLOY_STALE_RETRY_DELAYS_MS = Object.freeze([15_000, 30_000, 60_000])
const WEBHOOK_DEPLOY_REPO_SLUG = 'qw2811569/portfolio-dashboard'

function defaultSleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchHealthzCommit({ apiOrigin, fetchImpl, headers }) {
  const response = await fetchImpl(`${apiOrigin}/healthz`, { headers })
  if (!response.ok) throw new Error(`/healthz responded ${response.status}`)
  const data = await response.json()
  const commit = data?.gitCommit
  if (!commit || typeof commit !== 'string') throw new Error('/healthz missing gitCommit')
  return commit
}

async function fetchGithubMainSha({ fetchImpl, repoSlug }) {
  const response = await fetchImpl(`https://api.github.com/repos/${repoSlug}/git/refs/heads/main`)
  if (!response.ok) throw new Error(`GitHub API refs/heads/main ${response.status}`)
  const data = await response.json()
  const sha = data?.object?.sha
  if (!sha || typeof sha !== 'string') throw new Error('GitHub refs/heads/main missing sha')
  return sha
}

async function fetchGithubCommitDate({ fetchImpl, repoSlug, sha }) {
  const response = await fetchImpl(`https://api.github.com/repos/${repoSlug}/commits/${sha}`)
  if (!response.ok) throw new Error(`GitHub API commits/${sha.slice(0, 8)} ${response.status}`)
  const data = await response.json()
  const dateStr = data?.commit?.committer?.date
  if (!dateStr) throw new Error('GitHub commit missing committer.date')
  return new Date(dateStr)
}

function sameCommit(a, b) {
  if (!a || !b) return false
  const short = Math.min(a.length, b.length)
  return a.slice(0, short) === b.slice(0, short)
}

async function probeWebhookDeployFreshness({ apiOrigin, fetchImpl, headers, repoSlug, now }) {
  // Tag transport-level local failures so the caller can tell "our own API is
  // down" (fail) apart from "GitHub is unreachable" or "API answered but the
  // field is missing" (warn). Without this split, the 2026-07-20 crash loop —
  // where every probe threw ECONNREFUSED for a month — was recorded ok:true by
  // the one check meant to notice a stalled deploy.
  let localCommit
  try {
    localCommit = await fetchHealthzCommit({ apiOrigin, fetchImpl, headers })
  } catch (error) {
    if (!/missing gitCommit/i.test(error?.message || '')) {
      try {
        error.localApiDown = true
      } catch {
        // frozen/exotic error object — fall through, warn is the safe default
      }
    }
    throw error
  }
  const githubMain = await fetchGithubMainSha({ fetchImpl, repoSlug })
  if (sameCommit(localCommit, githubMain)) {
    return { healthy: true, severity: 'info', localCommit, githubMain, stalenessHours: 0 }
  }
  const mainDate = await fetchGithubCommitDate({ fetchImpl, repoSlug, sha: githubMain })
  const stalenessMs = now.getTime() - mainDate.getTime()
  const stalenessHours = Math.max(0, stalenessMs / 3600000)
  const healthy = stalenessHours < WEBHOOK_DEPLOY_STALE_CRITICAL_HOURS
  return {
    healthy,
    severity: healthy ? 'info' : 'critical',
    stalenessHours: Number(stalenessHours.toFixed(2)),
    localCommit,
    githubMain,
    mainCommitAt: mainDate.toISOString(),
  }
}

async function withWebhookProbeRetry(probeFn, { delays, sleepMs }) {
  let lastResult = null
  let lastError = null
  const maxAttempts = delays.length + 1
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const result = await probeFn()
      if (result.healthy) return result
      lastResult = result
    } catch (error) {
      lastError = error
    }
    if (attempt < delays.length) {
      await sleepMs(delays[attempt])
    }
  }
  if (lastResult) return lastResult
  throw lastError ?? new Error('webhook probe failed without diagnostic')
}

async function checkWebhookDeployFreshness(
  checks,
  { apiOrigin, fetchImpl, headers, now, sleepMs = defaultSleepMs, retryDelays, repoSlug }
) {
  const delays = retryDelays ?? WEBHOOK_DEPLOY_STALE_RETRY_DELAYS_MS
  const slug = repoSlug ?? WEBHOOK_DEPLOY_REPO_SLUG

  let result
  try {
    result = await withWebhookProbeRetry(
      () => probeWebhookDeployFreshness({ apiOrigin, fetchImpl, headers, repoSlug: slug, now }),
      { delays, sleepMs }
    )
  } catch (error) {
    // FAIL, not a warn-shaped pass. This check exists to notice that auto-deploy
    // has stalled; the probe throwing IS the loudest form of that. On 2026-07-20
    // jcv-api entered a crash loop and every probe here threw for a month, so
    // this branch reported ok:true the entire time — the one check designed to
    // catch a stalled deploy was the one hiding it. The retry wrapper above has
    // already absorbed transient failures before we reach here.
    const localApiDown = Boolean(error?.localApiDown)
    addCheck(checks, {
      id: 'webhook-deploy-freshness',
      label: 'webhook auto-deploy stays in sync with main',
      // Only our own API being unreachable is a failure here. A GitHub outage or
      // a degraded-but-answering /healthz stays a warn — those do not mean the
      // deploy chain stalled, and firing on them would train the reader to
      // ignore this line.
      ok: !localApiDown,
      details: {
        probeFailed: true,
        localApiDown,
        warn: !localApiDown,
        error: error?.message || String(error),
        ...(localApiDown
          ? { note: 'local /healthz unreachable after retries — deploy chain cannot be verified' }
          : {}),
      },
    })
    return null
  }

  addCheck(checks, {
    id: 'webhook-deploy-freshness',
    label: 'webhook auto-deploy stays in sync with main',
    ok: result.healthy,
    details: {
      severity: result.severity,
      stalenessHours: result.stalenessHours,
      localCommit: result.localCommit?.slice(0, 12) ?? null,
      githubMain: result.githubMain?.slice(0, 12) ?? null,
      mainCommitAt: result.mainCommitAt ?? null,
      thresholdHours: WEBHOOK_DEPLOY_STALE_CRITICAL_HOURS,
    },
  })
  return result
}

async function notifyWebhookDeployStale(result, now) {
  if (!result || result.healthy) return
  try {
    await notifyAlert({
      title: `webhook auto-deploy ${result.stalenessHours.toFixed(1)}h behind main`,
      body: [
        `VM /healthz gitCommit: ${result.localCommit?.slice(0, 12) ?? 'unknown'}`,
        `GitHub main HEAD:    ${result.githubMain?.slice(0, 12) ?? 'unknown'}`,
        `main commit at:      ${result.mainCommitAt ?? 'unknown'}`,
        `Threshold:           ${WEBHOOK_DEPLOY_STALE_CRITICAL_HOURS}h`,
        '',
        'Diagnostics runbook: docs/runbooks/webhook-deploy-diagnostics.md',
      ].join('\n'),
      severity: 'P1',
      source: 'server-health',
      topic: 'webhook-deploy-stale',
      dedupeKey: `webhook-deploy-stale-${result.githubMain?.slice(0, 12) ?? 'unknown'}-${getTaipeiDateKey(now)}`,
      labels: ['ops-alert', 'P1', 'server-health', 'webhook-deploy-stale'],
    })
  } catch (error) {
    console.warn(`[server-health] webhook stale notify failed: ${error.message}`)
  }
}

function summarize(checks) {
  const failed = checks.filter((check) => check.status === 'fail')
  return {
    ok: failed.length === 0,
    total: checks.length,
    passed: checks.length - failed.length,
    failed: failed.length,
  }
}

export function renderMarkdownReport(report) {
  const status = report.ok ? 'PASS' : 'FAIL'
  const lines = [
    `# JCV Server Health`,
    '',
    `Status: ${status}`,
    `Generated: ${report.generatedAt}`,
    `Checks: ${report.summary.passed}/${report.summary.total} passed`,
    '',
  ]

  for (const check of report.checks) {
    const mark = check.status === 'pass' ? 'PASS' : check.status === 'warn' ? 'WARN' : 'FAIL'
    lines.push(`- [${mark}] ${check.label}`)
    if (check.id?.startsWith('cron-marker-warm-finmind-') && check.details?.gaps) {
      const gaps = check.details.gaps
      for (const key of ['unknownEmpty', 'incomplete', 'coverageGaps']) {
        const { count, missingDays } = gaps[key]
        const days = missingDays.map(n => n === null ? '未知' : n + ' 天')
        lines.push(`  ${key} ${count} 檔` + (count ? '，缺 ' + days.join('、') : ''))
      }
      lines.push(`  失敗 ${gaps.failures} 檔，延後 ${gaps.deferred} 檔，未寫入 ${gaps.cacheMissing} 檔`)
    }
    if (check.id === 'data-disk-free-space') {
      const filesystem = check.details?.filesystem || {}
      const sizes = check.details?.sizes || {}
      if (filesystem.available) {
        lines.push(
          `  df data: ${filesystem.fullPercent}% full, ${filesystem.freeHuman} free of ${filesystem.totalHuman}`
        )
      } else {
        lines.push(`  df data: unavailable (${filesystem.reason || 'unknown'})`)
      }
      lines.push(
        `  cache-size finmind-cache: ${sizes.finmindCache?.humanBytes || '0 B'}; research: ${
          sizes.research?.humanBytes || '0 B'
        }`
      )
    }
  }

  lines.push('')
  return lines.join('\n')
}

async function writeReports(report, outputDir) {
  const dateKey = getTaipeiDateKey(new Date(report.generatedAt))
  await mkdir(outputDir, { recursive: true })
  const jsonPath = path.join(outputDir, `${dateKey}.json`)
  const mdPath = path.join(outputDir, 'latest.md')
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  await writeFile(mdPath, renderMarkdownReport(report), 'utf8')
  const retentionDays = parseRetentionDays(process.env.SERVER_HEALTH_RETENTION_DAYS, 90, {
    allowZero: false,
  })
  await pruneOldDatedReports(outputDir, retentionDays, report.generatedAt)
  return { jsonPath, mdPath }
}

function isFailedServerHealthReport(report) {
  if (report?.summary && Object.hasOwn(report.summary, 'ok')) {
    return report.summary.ok === false
  }
  return report?.ok === false
}

export async function computeServerHealthStreak(outputDir, now, options = {}) {
  const readFileImpl = options.readFile || readFile
  const logger = options.logger || console
  const failDates = []

  for (let daysAgo = 0; daysAgo < 7; daysAgo += 1) {
    const date = new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000)
    const dateKey = getTaipeiDateKey(date)
    let raw
    try {
      raw = await readFileImpl(path.join(outputDir, `${dateKey}.json`), 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        logger.warn?.(`[server-health] streak read failed for ${dateKey}: ${error.message}`)
      }
      break
    }

    let report
    try {
      report = JSON.parse(raw)
    } catch (error) {
      logger.warn?.(`[server-health] streak parse failed for ${dateKey}: ${error.message}`)
      break
    }

    if (!isFailedServerHealthReport(report)) break
    failDates.push(dateKey)
  }

  return {
    failStreak: failDates.length,
    lastFailDate: failDates[0] || null,
    firstFailDate: failDates.at(-1) || null,
    dates: [...failDates].reverse(),
  }
}

function renderServerHealthAlertBody(report, streak, output) {
  const failedChecks = report.checks
    .filter((check) => check.status === 'fail')
    .slice(0, 20)
    .map((check) => `- ${check.id}: ${check.label}`)

  return [
    '## Summary',
    '',
    `- Generated: ${report.generatedAt}`,
    `- Fail streak: ${streak.failStreak} days (${streak.dates.join(', ')})`,
    `- Checks: ${report.summary.passed}/${report.summary.total} passed`,
    '',
    '## Evidence',
    '',
    `- JSON report: ${output?.jsonPath || '(writeFiles=false)'}`,
    `- Markdown report: ${output?.mdPath || '(writeFiles=false)'}`,
    '',
    '## Failed checks',
    '',
    ...(failedChecks.length ? failedChecks : ['- none listed']),
    '',
    '## Recommendation',
    '',
    '- Inspect the failing VM health checks, repair the underlying service or cron path, and rerun server-health.',
  ].join('\n')
}

async function notifyServerHealthStreak(report, outputDir, output, now) {
  if (report.ok || !output) return

  const streak = await computeServerHealthStreak(outputDir, now)
  if (streak.failStreak < 3) return

  const severity = streak.failStreak >= 7 ? 'P0' : 'P1'
  try {
    await notifyAlert({
      title: `server-health failing for ${streak.failStreak} consecutive days`,
      body: renderServerHealthAlertBody(report, streak, output),
      severity,
      source: 'server-health',
      topic: 'streak',
      failureMessage: report.checks
        .filter((check) => check.status === 'fail')
        .map((check) => `${check.id}:${check.label}`)
        .join('\n'),
      dedupeKey: `server-health-streak-${getTaipeiDateKey(now).slice(0, 7)}`,
      labels: ['ops-alert', severity, 'server-health'],
    })
  } catch (error) {
    console.warn(`[server-health] notify failed: ${error.message}`)
  }
}

async function pruneOldDatedReports(outputDir, retentionDays, now, logger = console) {
  const cutoffMs = new Date(now).getTime() - retentionDays * 24 * 60 * 60 * 1000
  let entries
  try {
    entries = await readdir(outputDir)
  } catch (error) {
    if (error?.code === 'ENOENT') return { pruned: 0 }
    logger.warn?.(`[server-health] retention scan failed: ${error.message}`)
    return { pruned: 0 }
  }

  const datedPattern = /^(\d{4}-\d{2}-\d{2})\.(json|md)$/u
  let pruned = 0
  for (const name of entries) {
    const match = name.match(datedPattern)
    if (!match) continue
    const fileDate = new Date(`${match[1]}T00:00:00Z`).getTime()
    if (!Number.isFinite(fileDate) || fileDate >= cutoffMs) continue
    try {
      await unlink(path.join(outputDir, name))
      pruned += 1
    } catch (error) {
      logger.warn?.(`[server-health] could not unlink ${name}: ${error.message}`)
    }
  }

  return { pruned }
}

// A later collect-chips run publishes the snapshot without rerunning the
// correctness gate. Only recover a missing-day skip, never a failed gate.
async function backfilledChipsLabel(root, market, gate) {
  if (
    gate.targetDate !== market || gate.ran !== false ||
    gate.status !== 'live' || gate.skipReason !== 'no_today_snapshot'
  ) return null

  const file = path.join(root, 'chips-snapshot', market + '.json')
  const snapshot = JSON.parse(await readFile(file, 'utf8'))
  const codes = snapshot.meta?.coreUniverseCodes
  const collection = snapshot.meta?.localCollection
  if (
    snapshot.date !== market || !['clean', 'degraded'].includes(collection) ||
    !Array.isArray(codes) || !codes.length
  ) return null
  const { isDayCompleteForRequest } = await import('../api/_lib/chips/holdings-day-reader.js')
  if (!codes.every(code => isDayCompleteForRequest(snapshot.holdings?.[code], code, market)))
    return null
  const note = collection === 'degraded' ? '（收集降級）' : ''
  return `chips 核心資料已補齊${note}，正確性檢查因當時缺快照而未執行`
}

function isNonNegativeFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function formatStuckPreliminaryDetail(rows) {
  const rowWithCoverage = (Array.isArray(rows) ? rows : []).find((row) => {
    const cov = row?.dataCoverage
    return (
      cov &&
      isNonNegativeFiniteNumber(cov.closeCoveredCount) &&
      isNonNegativeFiniteNumber(cov.closeExpectedCount) &&
      isNonNegativeFiniteNumber(cov.chipsCoveredCount) &&
      isNonNegativeFiniteNumber(cov.chipsExpectedCount)
    )
  })
  if (!rowWithCoverage) return '收盤分析停在收盤版，22:55 沒有補成確認版'
  const cov = rowWithCoverage.dataCoverage
  return `收盤分析停在收盤版（收盤 ${cov.closeCoveredCount}/${cov.closeExpectedCount} 檔、籌碼 ${cov.chipsCoveredCount}/${cov.chipsExpectedCount} 檔），22:55 沒有補成確認版`
}

// Local releases have no systemd registry, PM2, journal or VM webhook.
// The night audit checks the last completed Taipei day, including weekends.
async function localHealth(root, now, outputDir, writeFiles) {
  const checks = []
  const cursor = new Date(formatTaipeiDate(now) + 'T00:00:00Z')
  cursor.setUTCDate(cursor.getUTCDate() - 1)
  const yesterday = cursor.toISOString().slice(0, 10)
  const market = resolveLastTradingDayKey(yesterday)
  const expected = [
    ['close-price', 'close-price/' + market + '.json', value => value.date === market],
    ['daily-snapshot', 'snapshot/daily-manifest/' + yesterday + '.json', value => evaluateDailySnapshotManifest(value, yesterday).ok],
    ['daily-analysis', 'analysis-history-index.json', value => value.reports?.some(row =>
      row &&
      row._diagnosticOnly !== true &&
      (row.finmindConfirmation?.expectedMarketDate ??
        row.fixedMarketNote?.dataDate ??
        row.expectedMarketDate ??
        row.marketDate ??
        (typeof row.date === 'string' ? row.date.replaceAll('/', '-') : null)) === market &&
      ['succeeded','partial'].includes(row.analysisStatus))],
    ['morning-note', 'snapshot/morning-note/' + market + '.json', value => {
      if (value?.marketDate !== market || value?.status === 'failed') return false
      if (!value?.portfolios || typeof value.portfolios !== 'object' || Array.isArray(value.portfolios))
        return false
      const ownerNote = value.portfolios.me
      if (!ownerNote || typeof ownerNote !== 'object' || Array.isArray(ownerNote)) return false
      if (['failed', 'missing'].includes(String(ownerNote.staleStatus || '').trim())) return false
      if (Array.isArray(ownerNote.blocks) && ownerNote.blocks.length > 0) return true
      if (
        [ownerNote.headline, ownerNote.summary, ownerNote.lead].some(
          text => typeof text === 'string' && text.trim()
        )
      )
        return true
      return Boolean(
        ownerNote.sections &&
        typeof ownerNote.sections === 'object' &&
        !Array.isArray(ownerNote.sections) &&
        Object.values(ownerNote.sections).some(rows =>
          Array.isArray(rows)
            ? rows.length > 0
            : Boolean(rows && typeof rows === 'object' && Object.keys(rows).length > 0)
        )
      )
    }],
    ['news', 'news-feed/latest.json', value => isCurrent(value.collectedAt, market)],
    // A fresh snapshot that covers 0 stocks, or whose every fetch failed, is not a healthy product.
    ['events', 'daily-events/latest.json', value => isCurrent(value.generatedAt, market) &&
      value.stockCodes?.length > 0 &&
      !(value.stats?.finmindAttempted > 0 && value.stats.finmindFailed >= value.stats.finmindAttempted)],
    [
      'finmind',
      'finmind-health/finmind-tier-health.json',
      (value) =>
        isCurrent(value.updatedAt, yesterday) && !value.markers?.['finmind-health-check-failed'],
    ],
    ['chips', 'chips-correctness/latest.json', value => value.targetDate === market && value.ran && value.status !== 'degraded'],
  ]
  function isCurrent(stamp, date) {
    const time = Date.parse(stamp)
    return Number.isFinite(time) && time <= now.getTime() && formatTaipeiDate(new Date(time)) >= date
  }
  async function readDailySnapshotAttemptForDay(targetDay) {
    try {
      const marker = JSON.parse(
        await readFile(path.join(root, getLastSuccessBlobKey('daily-snapshot')), 'utf8')
      )
      const attemptMs = Date.parse(String(marker?.lastAttemptAt || '').trim())
      if (!Number.isFinite(attemptMs)) return null
      if (formatTaipeiDate(new Date(attemptMs)) !== targetDay) return null
      return {
        status: String(marker?.lastAttemptStatus || '').trim(),
        reason:
          typeof marker?.reason === 'string' && marker.reason.trim() ? marker.reason.trim() : null,
      }
    } catch {
      return null
    }
  }
  for (const [id, key, validate] of expected) {
    let ok = false
    let label = id
    const details = { market, yesterday }
    const dayAttempt = id === 'daily-snapshot' ? await readDailySnapshotAttemptForDay(yesterday) : null
    try {
      const value = JSON.parse(await readFile(path.join(root, key), 'utf8'))
      if (id === 'daily-snapshot') {
        const outcome = evaluateDailySnapshotManifest(value, yesterday)
        if (!outcome.ok) {
          ok = false
          if (outcome.reason) {
            label = `${id} (${outcome.reason})`
            details.reason = outcome.reason
            details.reasons = outcome.reasons
          }
        } else if (dayAttempt?.status === 'failed') {
          ok = false
          const failReason = dayAttempt.reason || 'last_attempt_failed'
          label = `${id} (${failReason})`
          details.reason = failReason
        } else {
          ok = true
        }
      } else if (id === 'daily-analysis') {
        const validRows = (Array.isArray(value.reports) ? value.reports : []).filter(
          (row) =>
            row &&
            row._diagnosticOnly !== true &&
            (row.finmindConfirmation?.expectedMarketDate ??
              row.fixedMarketNote?.dataDate ??
              row.expectedMarketDate ??
              row.marketDate ??
              (typeof row.date === 'string' ? row.date.replaceAll('/', '-') : null)) === market &&
            ['succeeded', 'partial'].includes(row.analysisStatus)
        )
        const stuckPreliminary =
          validRows.length > 0 && validRows.every((row) => row.analysisStage === 't0-preliminary')
        ok = validRows.length > 0 && !stuckPreliminary
        if (stuckPreliminary) label = formatStuckPreliminaryDetail(validRows)
      } else {
        ok = Boolean(validate(value))
      }
      if (id === 'chips' && !ok) {
        const backfilledLabel = await backfilledChipsLabel(root, market, value)
        if (backfilledLabel) {
          addCheck(checks, { id, label: backfilledLabel, ok: false, severity: 'warn', details })
          continue
        }
      }
    } catch {
      // Missing or unreadable is a failed check. Never copy private payloads to reports.
      if (id === 'daily-snapshot') {
        const missingReason =
          dayAttempt?.status === 'failed' && dayAttempt.reason
            ? dayAttempt.reason
            : 'manifest_missing'
        label = `${id} (${missingReason})`
        details.reason = missingReason
      }
    }
    addCheck(checks, { id, label, ok, details })
  }
  await checkCronMarkers(checks, {
    now,
    readMarker: async job => {
      try {
        return JSON.parse(await readFile(path.join(root, getLastSuccessBlobKey(job)), 'utf8'))
      } catch (error) {
        if (error.code === 'ENOENT') return null
        throw error
      }
    },
  }, warmMarkerJobs)
  const summary = summarize(checks)
  const report = {ok:summary.ok, generatedAt:now.toISOString(),apiOrigin:'local',publicOrigin:'local',summary,checks}
  const output = writeFiles === false ? null : await writeReports(report, outputDir)
  return {report, output, exitCode:report.ok ? 0 : 1}
}

export async function runServerHealthReport(options = {}) {
  const now = options.now || new Date()
  const checks = []
  const apiOrigin = normalizeOrigin(
    options.apiOrigin || process.env.JCV_API_ORIGIN,
    DEFAULT_API_ORIGIN
  )
  const publicOrigin = normalizeOrigin(
    options.publicOrigin || process.env.JCV_PUBLIC_ORIGIN,
    DEFAULT_PUBLIC_ORIGIN
  )
  const outputDir = path.resolve(
    options.outputDir || process.env.SERVER_HEALTH_OUTPUT_DIR || DEFAULT_OUTPUT_DIR
  )
  if (options.localRoot) return localHealth(options.localRoot, now, outputDir, options.writeFiles)
  const fetchImpl = options.fetchImpl || fetch
  const runCommand = options.runCommand || execCommandText
  const readMarker = options.readMarker || readLastSuccessMarker
  const chipsCorrectnessArtifactPath = path.resolve(
    options.chipsCorrectnessArtifactPath ||
      process.env.CHIPS_CORRECTNESS_ARTIFACT_PATH ||
      DEFAULT_CHIPS_CORRECTNESS_ARTIFACT
  )
  const readChipsCorrectnessArtifact =
    options.readChipsCorrectnessArtifact || defaultReadChipsCorrectnessArtifact
  const headers = buildInternalHeaders()
  const pm2Name = String(options.pm2Name || process.env.JCV_PM2_API_NAME || 'jcv-api').trim()

  await checkPm2(checks, {
    runCommand,
    pm2Name,
    watchStatePath: path.join(
      String(options.outputDir || DEFAULT_OUTPUT_DIR),
      'pm2-watch.json'
    ),
    now,
    pinExistsImpl: options.pm2PinExistsImpl,
  })
  await checkHttp(checks, { apiOrigin, publicOrigin, fetchImpl, headers })
  await checkTimers(checks, { runCommand })
  await checkCronMarkers(checks, { readMarker, now })
  await checkHolidayCalendarCoverage(checks, { now })
  await checkFomcCalendarCoverage(checks, { now })
  await checkDataDisk(checks, {
    now,
    dataDir: options.dataDir,
    finmindCacheDir: options.finmindCacheDir,
    researchDir: options.researchDir,
    statfs: options.statfs,
    readdir: options.readdir,
    stat: options.stat,
  })
  await checkChipsCorrectnessArtifact(checks, {
    artifactPath: chipsCorrectnessArtifactPath,
    readArtifact: readChipsCorrectnessArtifact,
    now,
  })
  await checkDailyProducts(checks, { apiOrigin, fetchImpl, headers })
  await checkJournal(checks, { runCommand })
  await checkGithubTokenExpiry(checks, { fetchImpl, env: options.env || process.env, now })
  const webhookProbeResult = await checkWebhookDeployFreshness(checks, {
    apiOrigin,
    fetchImpl,
    headers,
    now,
    sleepMs: options.sleepMs,
    retryDelays: options.webhookRetryDelaysMs,
    repoSlug: options.webhookRepoSlug,
  })

  const summary = summarize(checks)
  const report = {
    ok: summary.ok,
    generatedAt: now.toISOString(),
    apiOrigin,
    publicOrigin,
    summary,
    checks,
  }
  const output = options.writeFiles === false ? null : await writeReports(report, outputDir)
  await notifyServerHealthStreak(report, outputDir, output, now)
  await notifyWebhookDeployStale(webhookProbeResult, now)

  return {
    report,
    output,
    exitCode: report.ok ? 0 : 1,
  }
}

async function main() {
  const result = await runServerHealthReport()
  console.log(renderMarkdownReport(result.report).trim())
  if (result.output) {
    console.log(`JSON: ${result.output.jsonPath}`)
    console.log(`Markdown: ${result.output.mdPath}`)
  }
  process.exitCode = result.exitCode
}

if (isMainModule(import.meta.url)) {
  main().catch((error) => {
    console.error('[server-health] failed:', error)
    process.exitCode = 1
  })
}
