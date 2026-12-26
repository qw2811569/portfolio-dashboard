// Keep SDK imports, credentials and diagnostics in the read-only child.
import { execFile, fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs, promisify } from 'node:util'
import { isMarketHoliday } from '../src/lib/twse-holidays.js'
import { toNullableNumber } from '../src/lib/numericUtils.js'
import { readTrackedStocksListShape } from '../api/_lib/tracked-stocks-grammar.js'
import { isHealthyFinMindTier } from '../api/_lib/finmind-tier.js'
import { schedule } from './cron/schedule.mjs'

const runtime = '/Volumes/JCV-Projects/runtime/portfolio-dashboard'
const defaultDataDir = process.env.PD_PROD_CHECK_DEFAULT_DATA_DIR || path.join(runtime, 'data')
const execFileAsync = promisify(execFile)
const dayMs = 86400000
// Keep the offline CLI free of market.js and seed data. The test compares this
// boundary with resolveDegradedFreshness for weekly data.
const weeklyMaxServeDays = 14
const taipei = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 19) + '+08:00'
const day = (ms) => taipei(ms).slice(0, 10)
const maxDate = (values) =>
  values.reduce((best, value) => (value && (!best || value > best) ? value : best), null)

function timestamp(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/.test(value)
  )
    return NaN
  const date = value.slice(0, 10)
  const midnight = Date.parse(date)
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date)
    return NaN
  if (value.length === 10) return Date.parse(date + 'T00:00:00+08:00')
  return Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/.test(value) ? value : value + '+08:00')
}

function completeTimestamp(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)$/.test(value)
  )
    return NaN
  return timestamp(value)
}

function dateOf(value, today) {
  const ms = timestamp(value)
  const date = Number.isFinite(ms) ? day(ms) : null
  return date && date <= today ? date : null
}

const datasets = ['price', 'institutional', 'margin', 'valuation', 'shareholding']
const jobs = new Map(schedule.map((row) => [row.job, row]))

// Shift the instant, not just the clock, so a deadline past midnight still
// belongs to the run's Taipei date. Taipei has no DST.
function expectedDate(now, job) {
  const { time, days, limitMinutes } = jobs.get(job)
  const [hour, minute] = time.split(':').map(Number)
  // Verification has ten minutes of grace to meet the 23:30 reporting window.
  const grace = job === 'benchmark-lane-verify' ? 10 : 15
  let ms = now - (hour * 60 + minute + limitMinutes + grace) * 60000
  const weekday = () => new Date(day(ms)).getUTCDay()
  if (days === 'trading') {
    while ([0, 6].includes(weekday()) || isMarketHoliday(day(ms))) ms -= dayMs
  } else if (days === 'monday') {
    ms -= ((weekday() + 6) % 7) * dayMs
  } else if (days !== 'daily') {
    throw new Error('Invalid schedule')
  }
  return day(ms)
}

function previousTradingDayBefore(dateStr) {
  let ms = Date.parse(dateStr + 'T00:00:00+08:00') - dayMs
  const weekday = () => new Date(day(ms)).getUTCDay()
  while ([0, 6].includes(weekday()) || isMarketHoliday(day(ms))) ms -= dayMs
  return day(ms)
}

function confirmExpectedDate(now) {
  let ms = now - (23 * 60 + 10) * 60000
  const weekday = () => new Date(day(ms)).getUTCDay()
  while ([0, 6].includes(weekday()) || isMarketHoliday(day(ms))) ms -= dayMs
  return day(ms)
}

// A single CLI budget includes module startup. Reserve one second for reporting.
const deadline = 14000
const remaining = () => Math.max(0, Math.ceil(deadline - performance.now()))

async function stat(file) {
  try {
    return await fs.promises.lstat(file)
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
  }
}

async function nonempty(file) {
  const info = await stat(file)
  return info?.isFile() && info.size > 0 ? info : null
}

async function json(file) {
  if (!(await nonempty(file))) return null
  try {
    return JSON.parse(await fs.promises.readFile(file, 'utf8'))
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ENOENT') return null
    throw error
  }
}

async function entries(dir) {
  return fs.promises.readdir(dir, { withFileTypes: true })
}

// List each allowed key level once. '*' represents a variable key segment.
// Flat stores encode segments with "__" and need no subdirectory traversal.
async function newestFile(today, dir, levels = [], actions = false) {
  if (!(await stat(dir))?.isDirectory()) return null
  const candidates = []
  async function list(folder, index) {
    const level = levels[index]
    for (const entry of await entries(folder)) {
      const { name } = entry
      if (name.startsWith('.')) continue
      const nested =
        entry.isDirectory() && (level === '*' || level === name) && name !== 'supersessions'
      if (!nested && !(entry.isFile() && name.endsWith('.json'))) continue
      // Raw objects are keyed by SHA. Manifest keys contain an interval,
      // never a capture date. Only preannouncements have dated folders.
      if (
        actions &&
        folder === dir &&
        nested &&
        (name === 'corporate-action-raw' || name === 'corporate-action-manifests')
      )
        continue
      const date = actions
        ? name.match(/(?:^|__)(\d{4}-\d\d-\d\d)(?:__|\.json$|$)/)?.[1]
        : !nested && name.match(/(?:^|__)(\d{4}-\d\d-\d\d)\.json$/)?.[1]
      if (date) {
        if (date <= today) candidates.push({ date, file: path.join(folder, name), nested })
      } else if (nested) {
        await list(path.join(folder, name), index + 1)
      }
    }
  }
  await list(dir, 0)
  // A newer entry may be empty or invalid. Only stat candidates until one qualifies.
  candidates.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  while (candidates.length) {
    const { date, file, nested } = candidates.pop()
    if (!dateOf(date, today)) continue
    if (!nested) {
      if (await nonempty(file)) return date
    } else {
      for (const entry of await entries(file)) {
        if (
          entry.isFile() &&
          !entry.name.startsWith('.') &&
          entry.name.endsWith('.json') &&
          (await nonempty(path.join(file, entry.name)))
        )
          return date
      }
    }
  }
  return null
}

async function newestField(today, dir, field, pattern) {
  let latest = null
  if (!(await stat(dir))?.isDirectory()) return null
  for (const entry of await entries(dir)) {
    const { name } = entry
    if (!entry.isFile() || name.startsWith('.') || !name.endsWith('.json')) continue
    if (pattern && !pattern.test(name)) continue
    latest = maxDate([latest, dateOf((await json(path.join(dir, name)))?.[field], today)])
    if (latest === today) break
  }
  return latest
}

function newestRow(today, rows, field) {
  return Array.isArray(rows) ? maxDate(rows.map((row) => dateOf(row?.[field], today))) : null
}

async function newestHead(today, dir) {
  if (!(await stat(dir))?.isDirectory()) return null
  let latest = null
  for (const entry of await entries(dir)) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const head = await json(path.join(dir, entry.name, 'heads/current.json'))
    latest = maxDate([latest, dateOf(head?.latestObservationDate, today)])
    if (latest === today) break
  }
  return latest
}

function probe(url) {
  return fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(2000) })
}

async function webHealth() {
  try {
    const response = await probe('http://127.0.0.1:3002/')
    await response.body?.cancel()
    return [200, 401].includes(response.status) ? 'ok' : 'empty'
  } catch {
    return 'empty'
  }
}

async function health() {
  try {
    const response = await probe('http://127.0.0.1:3000/healthz')
    if (response.status !== 200) return { status: 'empty' }
    const body = await response.json()
    if (body?.ok !== true || (!body.releasePath && !body.apiRoot)) return { status: 'empty' }
    // Node resolves current before loading the script. Reject conflicting release identities.
    const release = path.dirname(import.meta.dirname)
    const wrongRelease = body.releasePath != null && body.releasePath !== release
    const wrongRoot =
      body.apiRoot != null && body.apiRoot !== path.join(release, 'api') && body.apiRoot !== release
    return {
      status: wrongRelease || wrongRoot ? 'stale' : 'ok',
      startedAt: timestamp(body.startedAt),
    }
  } catch {
    return { status: 'empty' }
  }
}

const DAILY_EVENT_SOURCE_LABELS = Object.freeze({
  'dgbas-calendar': '主計總處',
  'cbc-board': '央行理監事會',
  'cbc-fx': '央行外匯存底',
  'cbc-news': '央行新聞',
  'fsc-rss': '金管會',
  'mof-calendar': '財政部',
  'twse-ex-rights': '證交所除權息',
  preannouncements: '官方預告',
  'finmind-dividend': 'FinMind 除權息',
  'finmind-capital-reduction': 'FinMind 減資',
  'finmind-news': 'FinMind 新聞',
  mops: '法說會',
})

const SERVER_HEALTH_CHECK_LABELS = new Map([
  ['close-price', '官方收盤價'],
  ['daily-snapshot', '每日持倉快照'],
  ['daily-analysis', '收盤分析'],
  ['morning-note', '晨報'],
  ['news', '持倉新聞'],
  ['events', '每日自動事件'],
  ['finmind', '資料額度與等級'],
  ['chips', '籌碼正確性'],
  ['cron-marker-warm-finmind-price', '股價預熱'],
  ['cron-marker-warm-finmind-institutional', '法人預熱'],
  ['cron-marker-warm-finmind-margin', '融資券預熱'],
  ['cron-marker-warm-finmind-valuation', '估值預熱'],
  ['cron-marker-warm-finmind-shareholding', '外資持股預熱'],
])

function truncateText(text, max, ellipsis = false) {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  return ellipsis ? chars.slice(0, max - 1).join('') + '…' : chars.slice(0, max).join('')
}

async function readOpsHealth(data, today, now) {
  const dir = path.join(data, 'server-health')
  let latestJsonDate = null
  let dirReadError = false
  try {
    if ((await stat(dir))?.isDirectory()) {
      for (const entry of await entries(dir)) {
        if (!entry.isFile()) continue
        const match = entry.name.match(/^(\d{4}-\d\d-\d\d)\.json$/)
        if (!match) continue
        const date = dateOf(match[1], today)
        if (date) latestJsonDate = maxDate([latestJsonDate, date])
      }
    }
  } catch {
    dirReadError = true
  }
  let latestMdDate = null
  let mdReadError = false
  try {
    const mdInfo = await nonempty(path.join(dir, 'latest.md'))
    latestMdDate = mdInfo && day(mdInfo.mtimeMs) <= today ? day(mdInfo.mtimeMs) : null
  } catch {
    mdReadError = true
  }
  const latest = maxDate([latestJsonDate, latestMdDate])
  if (dirReadError || mdReadError) {
    return { latest: latest ?? null, status: 'read_error', detail: '報告讀不到內容' }
  }
  if (!latest) return null

  let parsed
  try {
    parsed = await json(path.join(dir, `${latest}.json`))
  } catch {
    return { latest, status: 'read_error', detail: '報告讀不到內容' }
  }
  const generatedMs = timestamp(parsed?.generatedAt)
  const validChecks =
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    typeof parsed.ok === 'boolean' &&
    parsed.summary &&
    typeof parsed.summary === 'object' &&
    !Array.isArray(parsed.summary) &&
    Number.isFinite(generatedMs) &&
    generatedMs <= now &&
    day(generatedMs) === latest &&
    Array.isArray(parsed.checks) &&
    parsed.checks.length > 0 &&
    parsed.checks.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        typeof item.id === 'string' &&
        item.id.trim().length > 0 &&
        ['pass', 'warn', 'fail'].includes(item.status)
    )
  if (!validChecks) {
    return { latest, status: 'read_error', detail: '報告讀不到內容' }
  }
  const uniqueIds = new Set(parsed.checks.map((item) => item.id.trim()))
  const failed = parsed.checks.filter((item) => item.status === 'fail')
  const warned = parsed.checks.filter((item) => item.status === 'warn')
  const expectedOk = failed.length === 0
  const expectedPassed = parsed.checks.length - failed.length
  const consistent =
    uniqueIds.size === parsed.checks.length &&
    parsed.ok === expectedOk &&
    parsed.summary.ok === expectedOk &&
    parsed.summary.total === parsed.checks.length &&
    parsed.summary.failed === failed.length &&
    parsed.summary.passed === expectedPassed
  if (!consistent) {
    return { latest, status: 'read_error', detail: '報告讀不到內容' }
  }
  const labelOf = (item) =>
    SERVER_HEALTH_CHECK_LABELS.get(item.id) ??
    truncateText(item.id.trim().replace(/\s+/g, ' '), 40)
  const parts = []
  if (failed.length > 0) {
    parts.push(`${parsed.checks.length} 項有 ${failed.length} 項沒過：${failed.map(labelOf).join('、')}`)
  }
  if (warned.length > 0) {
    parts.push(`警告：${warned.map(labelOf).join('、')}`)
  }
  return {
    latest,
    status: failed.length > 0 ? 'stale' : null,
    detail: truncateText(parts.join('；'), 200, true),
  }
}

async function readFinMindHealth(data, today, now) {
  const filePath = path.join(data, 'finmind-health/finmind-tier-health.json')
  let saved
  try {
    if (!(await nonempty(filePath))) return null
    saved = await json(filePath)
  } catch {
    return { latest: null, status: 'read_error', detail: '額度紀錄讀不到內容' }
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    return { latest: null, status: 'read_error', detail: '額度紀錄讀不到內容' }
  }
  const fileDate = dateOf(saved.updatedAt, today)
  const isCheckFailed = (key, marker) =>
    key === 'finmind-health-check-failed' || marker?.key === 'finmind-health-check-failed'
  const successes = []
  const failedEntries = []
  if (saved.markers && typeof saved.markers === 'object' && !Array.isArray(saved.markers)) {
    for (const [key, marker] of Object.entries(saved.markers)) {
      if (isCheckFailed(key, marker)) {
        const ms =
          marker && typeof marker === 'object' && !Array.isArray(marker)
            ? completeTimestamp(marker.checkedAt)
            : NaN
        failedEntries.push(ms)
        continue
      }
      if (!marker || typeof marker !== 'object' || Array.isArray(marker)) continue
      const ms = completeTimestamp(marker.checkedAt)
      if (Number.isFinite(ms) && ms <= now) successes.push({ key, marker, ms })
    }
  }
  const maxSuccessMs = successes.length ? Math.max(...successes.map((entry) => entry.ms)) : null
  if (failedEntries.length > 0) {
    if (failedEntries.some((ms) => !Number.isFinite(ms) || ms > now)) {
      return {
        latest: maxSuccessMs !== null ? day(maxSuccessMs) : fileDate,
        status: 'read_error',
        detail: '額度失敗紀錄的時間讀不懂，要人看',
      }
    }
    const maxFailedMs = Math.max(...failedEntries)
    if (maxSuccessMs === null || maxSuccessMs <= maxFailedMs) {
      return {
        latest: day(maxFailedMs),
        status: 'stale',
        detail: '最近一次額度檢查失敗',
      }
    }
  }
  if (successes.length === 0) {
    if (!fileDate) return null
    return { latest: fileDate, status: 'stale', detail: '等級異常：空白，到期日讀不到' }
  }
  const latestMarkers = successes.filter((entry) => entry.ms === maxSuccessMs)
  const latest = day(maxSuccessMs)
  const tiers = new Set()
  const expiryDays = new Set()
  for (const { marker } of latestMarkers) {
    for (const candidate of [marker.levelTitle, marker.tier]) {
      if (typeof candidate === 'string' && candidate.trim()) {
        tiers.add(candidate.trim().replace(/\s+/g, ' ').slice(0, 40))
      }
    }
    if (typeof marker.expiresAt === 'string' && marker.expiresAt.trim()) {
      const expiryMs = timestamp(marker.expiresAt.trim())
      if (Number.isFinite(expiryMs)) expiryDays.add(day(expiryMs))
    }
  }
  if (tiers.size > 1 || expiryDays.size > 1) {
    return { latest, status: 'read_error', detail: '額度紀錄前後不一致' }
  }
  const tier = [...tiers][0] ?? ''
  const expiryDay = [...expiryDays][0] ?? null
  const daysLeft = expiryDay ? Math.round((Date.parse(expiryDay) - Date.parse(today)) / dayMs) : null
  const tierHealthy = isHealthyFinMindTier(tier)
  const tierText = !tier
    ? '等級異常：空白'
    : tierHealthy
      ? `等級 ${tier}`
      : `等級降級：${tier}`
  const expiryText =
    daysLeft === null
      ? '到期日讀不到'
      : daysLeft < 0
        ? `已到期 ${Math.abs(daysLeft)} 天`
        : `還有 ${daysLeft} 天`
  const expiringSoon = daysLeft !== null && daysLeft <= 14
  return {
    latest,
    status: !tierHealthy || expiringSoon ? 'stale' : null,
    detail: `${tierText}，${expiryText}`,
  }
}

// Match only known tags. Never copy a tag, path, identifier or message from the input to stdout.
const failure = /failed|failure|error|unavailable|timed?[- ]?out|exception|rejected|degraded/i
const warmFailure = new RegExp(failure.source + '|incomplete or deferred', 'i')
const cronFailure = /daily job: (?:incomplete or deferred|worker or storage failed)/i
const rules = [
  ['page-chips', 'chips-overview', /failed/i],
  ['tdcc', 'tdcc-*', failure],
  ['close-price', 'close-price', failure],
  ['holdings-evidence', 'holdings-evidence', /failed|error/i],
  ['page-news', 'news-feed', /failed/i],
  ['target-prices', 'target-prices', /failed/i],
  ['analyst-reports', 'analyst-reports', failure],
  ['valuation', 'valuation', /failed/i],
  ['morning-note', 'morning-note', failure],
  ['daily-events', 'daily-events*', failure],
  ['page-daily', 'generate-daily-analysis', failure],
  ['page-daily', 'analysis-history*', failure],
  ['portfolio-snapshots', 'snapshot-portfolios', failure],
  ['hpi', 'holdings-price-index', failure],
  ['benchmark', 'benchmark*', /failed|error/i],
  ['corporate-actions', 'corporate-action*', /failed|error/i],
  ['finmind-health', 'finmind-health', failure],
  ['finmind-day-cache', 'finmind', warmFailure],
  ['finmind-day-cache', 'warm-finmind-dataset*', warmFailure],
  ['finmind-day-cache', 'cron:warm-finmind-dataset@*', cronFailure],
  ['finmind-health', 'cron:finmind-health', cronFailure],
  ['close-price', 'cron:collect-close', cronFailure],
  ['page-news', 'cron:collect-news', cronFailure],
  ['daily-events', 'cron:collect-daily-events', cronFailure],
  ['target-prices', 'cron:collect-target-prices', cronFailure],
  ['valuation', 'cron:compute-valuations', cronFailure],
  ['page-daily', 'cron:generate-daily-analysis', cronFailure],
  ['page-daily', 'cron:confirm-daily-report', cronFailure],
  ['morning-note', 'cron:morning-note', cronFailure],
  ['portfolio-snapshots', 'cron:daily-snapshot', cronFailure],
  ['benchmark', 'cron:benchmark-lane-verify', cronFailure],
  ['hpi', 'cron:holdings-price-index', cronFailure],
  ['page-chips', 'cron:chips-correctness-gate', cronFailure],
  ['corporate-actions', 'cron:collect-corporate-action-preannouncements', cronFailure],
  // An audit can complete and report unhealthy inputs (exit 3). Only a worker
  // or storage failure implicates the audit itself.
  ['ops-health', 'cron:server-health', /daily job: worker or storage failed/i],
  ['ops-health', 'cron:deep-scan', /daily job: worker or storage failed/i],
  ['tracked-stocks', 'api/tracked-stocks', /sync failed/i],
  ['telemetry', 'api/telemetry', /rejected/i],
  ['page-holdings', 'brain', /failed|error/i],
  ['page-holdings', 'twse', /failed|error/i],
  ['news-live', 'mops-*', /failed|error/i],
  ['news-live', 'twse-announcement', /failed|error/i],
  ['news-live', 'event-calendar', /failed|error/i],
  ['page-trade', 'parse', /failed|error/i],
  ['page-log', 'trade-audit', /failed|error/i],
].map(([id, tag, pattern]) => ({ id, tag, pattern }))

const apiRules = rules.filter((rule) => !rule.tag.startsWith('cron:'))
const cronJobsByLog = new Map(
  schedule
    .filter((row) => !row.separate)
    .map((row) => {
      const rule = rules.find(
        (candidate) =>
          candidate.tag.startsWith('cron:') &&
          (candidate.tag.endsWith('*')
            ? ('cron:' + row.job).startsWith(candidate.tag.slice(0, -1))
            : candidate.tag === 'cron:' + row.job)
      )
      const slug = row.job.replace('@', '-')
      return [
        `cron-${slug}.err.log`,
        {
          job: row.job,
          rule,
          outFile: `cron-${slug}.out.log`,
          limitMinutes: row.limitMinutes,
        },
      ]
    })
    .filter(([, meta]) => Boolean(meta.rule))
)

async function hasNewerCronCompletion({
  job,
  data,
  logs,
  outFile,
  hasOutFile,
  today,
  now,
  errMs,
  hasDatedErr,
}) {
  const errDay = day(errMs)
  const runDir = path.join(data, 'cron-runs', job)
  if ((await stat(runDir))?.isDirectory()) {
    const days = (await entries(runDir))
      .filter((entry) => entry.isFile() && /^\d{4}-\d\d-\d\d\.json$/.test(entry.name))
      .map((entry) => entry.name.slice(0, 10))
      .filter((d) => d <= today && d >= errDay)
      .sort()
    while (days.length) {
      const d = days.pop()
      if (!dateOf(d, today)) continue
      const receipt = await json(path.join(runDir, d + '.json'))
      if (receipt?.ok !== true || receipt.job !== job || receipt.day !== d) continue
      const finishedAt = timestamp(receipt.finishedAt)
      if (Number.isFinite(finishedAt) && finishedAt <= now && finishedAt > errMs) return true
      break
    }
  }
  if (hasOutFile) {
    const outPath = path.join(logs, outFile)
    const outInfo = await nonempty(outPath)
    if (outInfo && outInfo.mtimeMs <= now) {
      const text = await fs.promises.readFile(outPath, 'utf8')
      const last = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .at(-1)
      const prefix = job + ' '
      if (last?.startsWith(prefix) && / (?:completed(?: \(\d+ 檔今天沒有收盤價\))?|already done)$/u.test(last)) {
        const rawDate = last.slice(prefix.length).split(' ', 1)[0]
        const outDay = dateOf(rawDate, today)
        if (
          outDay &&
          outDay >= errDay &&
          ((outInfo.mtimeMs <= now && outInfo.mtimeMs > errMs) || (hasDatedErr && outDay > errDay))
        ) {
          return true
        }
      }
    }
  }
  return false
}

async function cronLogCounts(logs, data, today, now) {
  if (!(await stat(logs))?.isDirectory()) return { dated: {}, untimed: {} }
  const dirEntries = await entries(logs)
  const fileSet = new Set(dirEntries.filter((entry) => entry.isFile()).map((entry) => entry.name))
  const since = now - 7 * dayMs
  const dated = {}
  const untimed = {}
  for (const [errFile, meta] of cronJobsByLog) {
    if (!fileSet.has(errFile)) continue
    const file = path.join(logs, errFile)
    const info = await nonempty(file)
    if (!info || info.mtimeMs < since) continue
    let segment = { dated: 0, untimed: 0, lastErrorTime: null }
    let lastFailed = null
    let prevEnded = false
    let segmentPid = null
    let prevTime = null
    const gapMs = (meta.limitMinutes + 15) * 60_000
    const expectedTag = 'cron:' + meta.job
    const isAuditJob = meta.job === 'server-health' || meta.job === 'deep-scan'
    const lines = createInterface({
      input: fs.createReadStream(file, { end: info.size - 1 }),
      crlfDelay: Infinity,
    })
    for await (const raw of lines) {
      const prefix = raw.match(
        /^\[?(\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?)\]?\s+/
      )
      const line = raw.slice(prefix?.[0].length ?? 0)
      if (!line.trim()) continue
      const time = prefix ? timestamp(prefix[1]) : null
      if (time !== null && (!Number.isFinite(time) || time > now)) continue
      const pid = line.match(/^\(node:(\d+)\)/)?.[1] ?? null
      const newRun =
        prevEnded ||
        (pid && segmentPid && pid !== segmentPid) ||
        (time !== null && prevTime !== null && time - prevTime > gapMs)
      if (newRun) {
        segment = { dated: 0, untimed: 0, lastErrorTime: null }
        segmentPid = pid
        prevEnded = false
      } else if (pid && !segmentPid) {
        segmentPid = pid
      }
      if (time !== null) prevTime = time
      const isTerminal = /^(?:\[cron:[^\]]+\]\s+)?daily job:/i.test(line)
      const tag = line.match(/^\[([^\]]+)\]/)?.[1]
      const matchesJob = tag === expectedTag || (!tag && /^daily job:/i.test(line))
      if (matchesJob) {
        const rest = tag ? line.slice(tag.length + 2) : line
        if (meta.rule.pattern.test(rest) && (time === null || time >= since)) {
          if (time === null) {
            segment.untimed += 1
          } else {
            segment.dated += 1
            segment.lastErrorTime = time
          }
          lastFailed = { ...segment }
        } else if (isAuditJob && /daily job: incomplete or deferred/i.test(rest)) {
          lastFailed = null
        }
      }
      prevEnded = isTerminal
    }
    if (!lastFailed) continue
    const cleared = await hasNewerCronCompletion({
      job: meta.job,
      data,
      logs,
      outFile: meta.outFile,
      hasOutFile: fileSet.has(meta.outFile),
      today,
      now,
      errMs: lastFailed.lastErrorTime ?? info.mtimeMs,
      hasDatedErr: lastFailed.lastErrorTime !== null,
    })
    if (cleared) continue
    if (lastFailed.dated) dated[meta.rule.tag] = (dated[meta.rule.tag] ?? 0) + lastFailed.dated
    if (lastFailed.untimed)
      untimed[meta.rule.tag] = (untimed[meta.rule.tag] ?? 0) + lastFailed.untimed
  }
  return { dated, untimed }
}

// pd-cd replaces current just before restarting API, then web. builtAt can be
// much earlier. Only trust a switch to a matching release under this runtime.
async function currentSwitch(root) {
  try {
    const link = path.join(root, 'current')
    const info = await stat(link)
    if (!info?.isSymbolicLink()) return null
    const target = path.resolve(root, await fs.promises.readlink(link))
    const sha = path.basename(target)
    if (!/^[a-f0-9]{40}$/.test(sha) || path.dirname(target) !== path.join(root, 'releases'))
      return null
    const manifest = await json(path.join(target, 'dist/release-manifest.json'))
    return manifest?.targetSha === sha ? info.mtimeMs : null
  } catch {
    return null // No switch evidence: count the error.
  }
}

async function logCounts(file, now, web = false) {
  const info = await nonempty(file)
  const since = now - 7 * dayMs
  if (!info || info.mtimeMs < since) return { dated: {}, untimed: {} }
  const dated = {}
  let untimed = {}
  const root = path.resolve(file, '../..')
  // Match pd-cd's health-check timeout. Web can start before API routes
  // finish loading, or launchd can delay it after killing the old API.
  const windowMs = 40_000
  let switchedAt, lastRelease, listeningAt
  let pending = []
  const lines = createInterface({
    input: fs.createReadStream(file, { end: info.size - 1 }),
    crlfDelay: Infinity,
  })
  let event, lastPid
  for await (const raw of lines) {
    const prefix = raw.match(
      /^\[?(\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?)\]?\s+/
    )
    const line = raw.slice(prefix?.[0].length ?? 0)
    let time = prefix ? timestamp(prefix[1]) : null
    const pid = line.match(/^\(node:(\d+)\)/)?.[1]
    if (pid) {
      event = null
      if (pid !== lastPid) untimed = {}
      lastPid = pid
      continue
    }
    if (web && line.startsWith('{')) {
      let record
      try {
        record = JSON.parse(line)
      } catch {
        continue
      }
      // For older switches the web log retains the real releases/<sha>/dist
      // path. A same-release restart is not a deployment.
      if (record?.event === 'listening') {
        const at = timestamp(record.at)
        const sha = typeof record.root === 'string' && path.basename(path.dirname(record.root))
        if (at > now) continue
        const release =
          /^[a-f0-9]{40}$/.test(sha) && record.root === path.join(root, 'releases', sha, 'dist')
            ? sha
            : null
        const changed = release && lastRelease && release !== lastRelease && Number.isFinite(at)
        listeningAt = changed ? at : null
        if (changed) {
          const start = Math.max(at - windowMs, switchedAt != null && switchedAt <= at ? switchedAt : 0)
          for (const errorAt of pending) {
            if (start <= errorAt && errorAt <= at) dated['proxy-error']--
          }
        }
        pending = []
        lastRelease = release
        continue
      }
      if (record?.event !== 'proxy-error') continue
      if (record.at) time = timestamp(record.at)
      if (
        (record.code === 'ECONNRESET' || record.code === 'ECONNREFUSED') &&
        Number.isFinite(time) && time >= since && time <= now
      ) {
        if (switchedAt === undefined) switchedAt = await currentSwitch(root)
        const start = Math.max(switchedAt != null && switchedAt <= time ? switchedAt : 0, listeningAt ?? 0)
        if (start && time >= start && time - start <= windowMs) continue
        if (lastRelease) pending.push(time)
      }
    }
    const tag = line.match(/^\[([^\]]+)\]/)?.[1]
    if (tag) event = null
    if (time !== null && !(time >= since && time <= now)) continue
    const counts = time === null ? untimed : dated
    if (web) {
      if (/proxy-error/.test(line)) counts['proxy-error'] = (counts['proxy-error'] ?? 0) + 1
      continue
    }
    if (tag) {
      const rule = apiRules.find(({ tag: key }) =>
        key.endsWith('*') ? tag.startsWith(key.slice(0, -1)) : tag === key
      )
      if (!rule) continue
      event = { tag: rule.tag, counts, failed: rule.pattern.test(line.slice(tag.length + 2)) }
    }
    // A credentials error can be on the next stack line. Charge its event only once.
    if (event && (event.failed || line.includes('Could not load the default credentials'))) {
      event.counts[event.tag] = (event.counts[event.tag] ?? 0) + 1
      event = null
    }
  }
  return { dated, untimed, mtime: info.mtimeMs }
}

const storePages = ['page-holdings', 'page-events', 'page-watchlist']
const errorClasses = new Set([
  'EACCES', 'EPERM', 'ENOENT', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND',
  'ERR_MODULE_NOT_FOUND', 'REMOTE_CORRUPT', 'LOCAL_CORRUPT',
  'AbortError', 'TimeoutError', 'TypeError', 'SyntaxError', 'RangeError', 'ApiError', 'FetchError',
])

function readFailure(error) {
  // An SDK may put arbitrary text even in code/name.
  const detail = [error?.code, error?.name].find((value) => errorClasses.has(value)) ?? 'Error'
  return { status: 'read_error', detail }
}

function summary(payload, latest, count) {
  if (!latest || !Number.isInteger(count)) throw new TypeError()
  const sha256 = createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 12)
  return { latest, count, sha256 }
}

// hybrid-store promotes remote reads to disk. Stop before mkdir and suppress its
// cleanup unlink. Singleton and tracked-stock shadow comparisons can append metrics.
const readOptions = {
  mkdirImpl: async () => {
    throw new Error()
  },
  unlinkImpl: async () => {},
  scheduleBackgroundTask: () => {},
  logger: { info() {}, warn() {}, error() {}, debug() {} },
}

async function readStores(today, send) {
  // Local path resolvers also attempt chmod on read. Never enter them with write access.
  if (!process.permission || process.execArgv.some((arg) => arg.startsWith('--allow-fs-write')))
    throw new Error()
  const repoDir = process.env.DEPLOY_ENV_DIR
  if (!path.isAbsolute(repoDir || '') || !fs.existsSync(path.join(repoDir, '.env.local')))
    throw Object.assign(new Error(), { code: 'ENOENT' })
  const { loadDotEnvLocal } = await import('./vercel-api-server-runtime.mjs')
  loadDotEnvLocal({ repoDir })
  const { PRIMARY_STORE_NOT_CONFIGURED_CODE } = await import('../api/_lib/singleton-store.js')
  errorClasses.add(PRIMARY_STORE_NOT_CONFIGURED_CODE)

  async function portfolios() {
    const { loadActivePortfolioIds } = await import('../api/cron/snapshot-portfolios.js')
    const ids = await loadActivePortfolioIds({ strict: true })
    if (!ids.length) throw new Error()
    return ids
  }
  const active = portfolios()
  const readers = {
    async 'page-holdings'() {
      const ids = await active
      const { listPortfolioSnapshotKeys, readPortfolioSnapshotByKey } =
        await import('../api/_lib/portfolio-snapshots-store.js')
      return Promise.all(
        ids.map(async (id) => {
          const keys = await listPortfolioSnapshotKeys(id, readOptions)
          const prefix = `portfolios/${id}/snapshots/`
          const dates = new Set()
          for (const key of keys) {
            if (!key.startsWith(prefix)) continue
            const date = key.slice(prefix.length).match(/^(\d{4}-\d\d-\d\d)\.json$/)?.[1]
            if (dateOf(date, today)) dates.add(date)
          }
          const latest = maxDate([...dates])
          if (!latest) throw new Error()
          const payload = await readPortfolioSnapshotByKey(prefix + latest + '.json', readOptions)
          if (payload?.date !== latest) throw new TypeError()
          return summary(payload, latest, dates.size)
        })
      )
    },
    async 'page-events'() {
      const { readDailyEventsSnapshot } = await import('../api/_lib/daily-events-store.js')
      const payload = await readDailyEventsSnapshot(readOptions)
      if (!Array.isArray(payload?.events)) throw new TypeError()
      return [summary(payload, dateOf(payload.generatedAt, today), payload.events.length)]
    },
    async 'page-watchlist'() {
      const ids = await active
      const { readTrackedStocks } = await import('../api/_lib/tracked-stocks-store.js')
      return Promise.all(
        ids.map(async (id) => {
          const { payload } = await readTrackedStocks(id, readOptions)
          const list = readTrackedStocksListShape(payload)
          if (list.kind !== 'list') throw new TypeError()
          const latest = dateOf(payload.updatedAt || payload.lastSyncedAt, today)
          return summary(payload, latest, list.stocks.length)
        })
      )
    },
  }
  await Promise.all(
    storePages.map(async (id) => {
      let result
      try {
        const reads = await readers[id]()
        result = { reads, latest: maxDate(reads.map((row) => row.latest)) }
      } catch (error) {
        result = readFailure(error)
      }
      await send({ id, result })
    })
  )
}

async function storeEnvironment(data) {
  const home = os.homedir()
  if (process.env.DEPLOY_ENV_DIR) {
    const storage = process.env.STORAGE_LOCAL_DATA_DIR || path.resolve(data)
    if (!path.isAbsolute(storage)) throw new TypeError()
    return {
      HOME: home,
      TZ: 'Asia/Taipei',
      NODE_ENV: 'production',
      DEPLOY_ENV_DIR: process.env.DEPLOY_ENV_DIR,
      STORAGE_LOCAL_DATA_DIR: storage,
    }
  }
  if (!path.isAbsolute(defaultDataDir) || path.resolve(data) !== path.resolve(defaultDataDir))
    throw new TypeError()

  // Mirror the API's launchd overrides before loadDotEnvLocal. Keep the full
  // dictionary out of argv, diagnostics and the parent process environment.
  const plist =
    process.env.PD_PROD_CHECK_API_PLIST ||
    path.join(home, 'Library/LaunchAgents/local.jcv.pd-api.plist')
  if (!path.isAbsolute(plist)) throw new TypeError()
  const args = ['-extract', 'EnvironmentVariables', 'json', '-o', '-', plist]
  const { stdout } = await execFileAsync('/usr/bin/plutil', args, { timeout: 1000 })
  const env = JSON.parse(stdout)
  if (
    !env ||
    typeof env !== 'object' ||
    Array.isArray(env) ||
    Object.entries(env).some(([key, value]) => !key || key.includes('=') || typeof value !== 'string') ||
    !path.isAbsolute(env.DEPLOY_ENV_DIR || '') ||
    !path.isAbsolute(env.STORAGE_LOCAL_DATA_DIR || '')
  )
    throw new TypeError()
  // NODE_OPTIONS grants do not appear in process.execArgv. Refuse them before fork.
  if (env.NODE_OPTIONS?.replaceAll('_', '-').includes('--allow-fs-write')) throw new Error()
  return { HOME: home, NODE_ENV: 'production', TZ: 'Asia/Taipei', ...env }
}

async function probeStores(data, today, results) {
  let failure = readFailure()
  try {
    const env = await storeEnvironment(data)
    if (!remaining()) return
    const child = fork(import.meta.filename, ['--store-reads', today], {
      cwd: path.dirname(import.meta.dirname),
      env,
      execArgv: [...process.execArgv, '--permission', '--allow-fs-read=*'],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      timeout: Math.max(1, Math.min(10000, remaining() - 100)),
      killSignal: 'SIGKILL',
    })
    child.on('message', ({ id, result }) => {
      if (storePages.includes(id)) results[id] = result
    })
    await new Promise((resolve, reject) => {
      child.once('error', reject)
      // exit can precede the final IPC message. Only fill missing pages after close.
      child.once('close', (_, signal) => {
        if (signal === 'SIGKILL') failure = readFailure({ code: 'ETIMEDOUT' })
        resolve()
      })
    })
  } catch (error) {
    failure = readFailure(error)
  }
  for (const id of storePages) results[id] ??= failure
}

// Mirror the warmer's local registry and exact keys. The SDK path can chmod
// on read, so use the read-only JSON helpers and the shared payload grammar.
async function trackedCodes(data, today) {
  let ids = ['me']
  for (const key of ['portfolios/active.json', 'portfolios__active.json']) {
    const file = path.join(data, key)
    if (!(await stat(file))) continue
    const registry = await json(file)
    ids = registry?.portfolioIds ?? registry?.activePortfolioIds
    if (!Array.isArray(ids)) throw new TypeError()
    break
  }
  const codes = new Set()
  let snapshots
  for (const id of new Set(ids)) {
    if (typeof id !== 'string' || !id.trim() || id.includes('/')) throw new TypeError()
    const file = path.join(data, 'tracked-stocks__' + id.trim() + '__latest.json')
    let payload
    if (await stat(file)) {
      payload = await json(file)
    } else {
      // As in loadTrackedStocksWithFallback, only absence allows a snapshot.
      const dir = path.join(data, 'portfolio-snapshots')
      if (!(await stat(dir))?.isDirectory()) return null
      snapshots ??= await entries(dir)
      const prefix = 'portfolios__' + id.trim() + '__snapshots__'
      const latest = maxDate(snapshots.flatMap(({ name }) => {
        if (!name.startsWith(prefix)) return []
        const date = name.slice(prefix.length).match(/^(\d{4}-\d\d-\d\d)\.json$/)?.[1]
        return dateOf(date, today) ? [date] : []
      }))
      if (!latest) return null
      payload = await json(path.join(dir, prefix + latest + '.json'))
    }
    const list = readTrackedStocksListShape(payload)
    if (list.kind !== 'list') throw new TypeError()
    for (const { code } of list.stocks) codes.add(code)
  }
  return codes.size ? codes : null
}

async function latestWarmRow(dir, dataset, code, today) {
  if (!/^[\w.-]+$/.test(code) || code === '.' || code === '..') return null
  const folder = path.join(dir, code)
  if (!(await stat(folder))?.isDirectory()) return null
  const days = (await entries(folder))
    .filter(entry => entry.isFile() && /^\d{4}-\d\d-\d\d\.json$/.test(entry.name))
    .map(entry => entry.name.slice(0, 10))
    .sort()
  while (days.length) {
    const date = days.pop()
    if (!dateOf(date, today)) continue
    const entry = await json(path.join(folder, date + '.json'))
    if (entry?.code === code && entry.dataset === dataset && entry.date === date &&
      entry.row?.[entry.rowDateField ?? 'date'] === date) return date
  }
  return null
}

function tradingLag(latest, expected) {
  let count = 0
  const end = Date.parse(expected)
  for (let ms = Date.parse(latest) + dayMs; ms <= end; ms += dayMs) {
    const date = new Date(ms)
    if (![0, 6].includes(date.getUTCDay()) && !isMarketHoliday(date.toISOString().slice(0, 10))) count++
  }
  return count
}

async function warmCoverage(data, today, now) {
  const codes = await trackedCodes(data, today)
  if (!codes) {
    // Retain the old dataset dates for diagnosis, but no roster means we
    // cannot certify per-stock health even if every dataset has a fresh file.
    const dates = await Promise.all(datasets.map(key =>
      newestFile(today, path.join(data, 'finmind-cache/day', key), ['*'])))
    const latest = dates.includes(null) ? null : dates.sort()[0]
    const late = datasets.every(key => latest < expectedDate(now, 'warm-finmind-dataset@' + key))
    return { latest, detail: '缺追蹤清單', status: latest && late ? 'stale' : 'empty' }
  }
  const results = await Promise.all(datasets.map(async dataset => {
    const job = 'warm-finmind-dataset@' + dataset
    const expected = expectedDate(now, job)
    const receipt = await json(path.join(data, 'cron-runs', job, expected + '.json'))
    const empty = new Set()
    if (receipt?.ok === true && receipt.job === job && receipt.day === expected &&
      Array.isArray(receipt.confirmedEmptyEvidence)) {
      for (const item of receipt.confirmedEmptyEvidence) {
        if (['not-applicable', 'instrument-ended', 'provider-reported-empty', 'calendar-closed'].includes(item?.reason))
          empty.add(item.code)
      }
    }
    const dir = path.join(data, 'finmind-cache/day', dataset)
    let latest = null, missing = 0, late = 0, worst = 0
    for (const code of codes) {
      if (empty.has(code)) continue
      const date = await latestWarmRow(dir, dataset, code, today)
      if (!date) {
        missing++
        continue
      }
      latest = maxDate([latest, date])
      const lag = tradingLag(date, expected)
      if (lag > 0) {
        late++
        worst = Math.max(worst, lag)
      }
    }
    const detail = []
    if (late) detail.push(`${late} 檔最多落後 ${worst} 個交易日`)
    if (missing) detail.push(`${missing} 檔無日檔`)
    return { latest, late, missing, worst, detail: detail.length ? dataset + ' ' + detail.join('、') : '' }
  }))
  const dates = results.map(row => row.latest).filter(Boolean)
  const problems = results.filter(row => row.detail)
  let detail = problems.map(row => row.detail).join('，')
  if (detail.length > 150) {
    const late = problems.reduce((sum, row) => sum + row.late, 0)
    const missing = problems.reduce((sum, row) => sum + row.missing, 0)
    const worst = Math.max(...problems.map(row => row.worst))
    detail = `${problems.length} 組資料共 ${late} 筆落後，最多 ${worst} 個交易日，${missing} 筆無日檔`
  }
  return {
    latest: dates.sort()[0] ?? null,
    status: problems.length ? 'stale' : 'ok',
    detail,
  }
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

function parsePositiveHoldingQty(value) {
  const normalized = typeof value === 'string' ? value.replace(/,/g, '') : value
  const parsed = toNullableNumber(normalized)
  return parsed != null && parsed > 0
}

async function readHoldingsFileForPortfolio(data, pid) {
  const candidates =
    pid === 'me'
      ? [
          path.join(data, 'holdings.json'),
          path.join(data, 'portfolios/me/holdings/latest.json'),
          path.join(data, 'portfolios__me__holdings__latest.json'),
        ]
      : [
          path.join(data, 'portfolios', pid, 'holdings/latest.json'),
          path.join(data, 'portfolios__' + pid + '__holdings__latest.json'),
        ]
  for (const candidate of candidates) {
    const info = await nonempty(candidate)
    if (!info) continue
    const payload = await json(candidate)
    if (payload !== null) return { info, payload }
  }
  return null
}

// Compare each tracked-stocks roster against its portfolio's holdings file.
// Only warn when the roster is OLDER than the holdings file AND missing at least
// one active holding code. Never emit stock codes, portfolio IDs, or paths.
async function checkTrackedStocksAgainstHoldings(data, today) {
  const pattern = /^tracked-stocks__(.+)__latest\.json$/
  if (!(await stat(data))?.isDirectory()) return null
  let latest = null
  let expected = null
  const missingCodes = new Set()
  for (const entry of await entries(data)) {
    const { name } = entry
    if (!entry.isFile() || name.startsWith('.') || !name.endsWith('.json')) continue
    const match = pattern.exec(name)
    if (!match) continue
    const pid = match[1].trim()
    const payload = await json(path.join(data, name))
    if (!payload || typeof payload !== 'object') continue
    const updatedRaw = payload.updatedAt ?? payload.lastSyncedAt
    latest = maxDate([latest, dateOf(updatedRaw, today)])
    // Preserve exact I/O and golden output for timestamp-only fixtures without a list.
    const list = readTrackedStocksListShape(payload)
    if (list.kind !== 'list') continue
    if (!pid || pid.includes('/')) continue
    const rosterMs = timestamp(updatedRaw)
    if (!Number.isFinite(rosterMs)) continue
    const holdingsEntry = await readHoldingsFileForPortfolio(data, pid)
    if (!holdingsEntry) continue
    const { info, payload: holdingsPayload } = holdingsEntry
    const rows = Array.isArray(holdingsPayload)
      ? holdingsPayload
      : Array.isArray(holdingsPayload?.holdings)
        ? holdingsPayload.holdings
        : Array.isArray(holdingsPayload?.items)
          ? holdingsPayload.items
          : null
    if (!rows) continue
    const holdingsStamp =
      !Array.isArray(holdingsPayload) && holdingsPayload && typeof holdingsPayload === 'object'
        ? (holdingsPayload.updatedAt ??
          holdingsPayload.savedAt ??
          holdingsPayload.lastSyncedAt ??
          holdingsPayload.date)
        : null
    const parsedHoldingsMs = holdingsStamp ? timestamp(holdingsStamp) : NaN
    const holdingsMs = Number.isFinite(parsedHoldingsMs) ? parsedHoldingsMs : info.mtimeMs
    if (!Number.isFinite(holdingsMs) || rosterMs >= holdingsMs) continue
    const rosterCodes = new Set(
      list.stocks
        .map((stock) =>
          String(stock.code || '')
            .trim()
            .toUpperCase()
        )
        .filter(Boolean)
    )
    let pidMissing = false
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const code = String(row.code || '')
        .trim()
        .toUpperCase()
      if (!code) continue
      if (row.qty !== undefined && row.qty !== null && !parsePositiveHoldingQty(row.qty)) continue
      if (!rosterCodes.has(code)) {
        missingCodes.add(code)
        pidMissing = true
      }
    }
    if (pidMissing) {
      expected = maxDate([expected, dateOf(day(holdingsMs), today)])
    }
  }
  return {
    latest,
    expected: missingCodes.size > 0 ? expected : null,
    missingCount: missingCodes.size,
  }
}

// Start local reads alongside the health, log and isolated store probes. Publish
// a value only after the entire item is known (null means completed but empty).
async function readData(data, today, values, now) {
  const file = (rel) => path.join(data, rel)
  const field = async (rel, key) => dateOf((await json(file(rel)))?.[key], today)
  const newest = (dir, levels) => newestFile(today, file(dir), levels)
  const readers = {
    'close-price': () => newest('close-price'),
    'target-prices': () => newestField(today, file('target-prices'), 'collectedAt'),
    valuation: () => newestField(today, file('valuation'), 'computedAt'),
    'analyst-reports': () => newestField(today, file('analyst-reports'), 'fetchedAt'),
    'finmind-day-cache': () => warmCoverage(data, today, now).catch(readFailure),
    hpi: () => newestHead(today, file('holdings-price-index/portfolios')),
    benchmark: async () =>
      maxDate(
        await Promise.all([
          newest('benchmark-snapshots', ['*', 'benchmark']),
          newest('benchmark-verify', ['*', '*', 'receipts']),
        ])
      ),
    'page-daily': async () => {
      const rows = (await json(file('analysis-history-index.json')))?.reports
      if (!Array.isArray(rows)) return null
      const dated = rows
        .filter(
          (row) =>
            row &&
            row._diagnosticOnly !== true &&
            !['failed', 'pending', 'running'].includes(row.analysisStatus)
        )
        .map((row) => ({
          row,
          date: dateOf(
            row?.finmindConfirmation?.expectedMarketDate ??
              row?.fixedMarketNote?.dataDate ??
              row?.expectedMarketDate ??
              row?.marketDate ??
              (typeof row?.date === 'string' ? row.date.replaceAll('/', '-') : undefined),
            today
          ),
        }))
        .filter((item) => Boolean(item.date))
      const latest = maxDate(dated.map((item) => item.date))
      if (!latest) return { latest: null, stuckPreliminary: false }
      const confirmDue = confirmExpectedDate(now)
      const latestRows = dated.filter((item) => item.date === latest).map((item) => item.row)
      const stuckPreliminary =
        latest === confirmDue &&
        latestRows.length > 0 &&
        latestRows.every((row) => row.analysisStage === 't0-preliminary')
      return {
        latest,
        stuckPreliminary,
        stuckDetail: stuckPreliminary ? formatStuckPreliminaryDetail(latestRows) : '',
      }
    },
    'page-chips': () => newest('chips-snapshot'),
    tdcc: async () => {
      const tdcc = await json(file('tdcc-large-holder/tdcc-large-holder-snapshot.json'))
      return {
        latest: dateOf(tdcc?.updatedAt, today),
        asOf: newestRow(today, tdcc?.snapshots, 'asOf'),
      }
    },
    'page-news': () => field('news-feed/latest.json', 'collectedAt'),
    'morning-note': async () => {
      const latest = await newest('snapshot/morning-note')
      if (!latest) return null
      const saved = await json(file(`snapshot/morning-note/${latest}.json`))
      if (!saved || typeof saved !== 'object' || Array.isArray(saved))
        return { latest, status: 'empty', detail: '晨報檔無法讀取' }
      if (saved.status === 'failed') return { latest, status: 'empty', detail: '最新晨報產出失敗' }
      const portfolios = saved.portfolios
      if (!portfolios || typeof portfolios !== 'object' || Array.isArray(portfolios))
        return { latest, status: 'empty', detail: '最新晨報沒有可用內容' }
      const ownerNote = portfolios.me
      const hasUsableOwner = (() => {
        if (!ownerNote || typeof ownerNote !== 'object' || Array.isArray(ownerNote)) return false
        if (['failed', 'missing'].includes(String(ownerNote.staleStatus || '').trim())) return false
        if (Array.isArray(ownerNote.blocks) && ownerNote.blocks.length > 0) return true
        if (
          [ownerNote.headline, ownerNote.summary, ownerNote.lead].some(
            (t) => typeof t === 'string' && t.trim()
          )
        )
          return true
        return Boolean(
          ownerNote.sections &&
          typeof ownerNote.sections === 'object' &&
          !Array.isArray(ownerNote.sections) &&
          Object.values(ownerNote.sections).some((v) =>
            Array.isArray(v)
              ? v.length > 0
              : Boolean(v && typeof v === 'object' && Object.keys(v).length > 0)
          )
        )
      })()
      if (!hasUsableOwner) return { latest, status: 'empty', detail: '最新晨報沒有可用內容' }
      return { latest, status: null, detail: '' }
    },
    'daily-events': async () => {
      const saved = await json(file('daily-events/latest.json'))
      const failedSources = []
      if (saved?.sourceStatus && typeof saved.sourceStatus === 'object' && !Array.isArray(saved.sourceStatus)) {
        for (const [key, entry] of Object.entries(saved.sourceStatus)) {
          if (entry?.status !== 'failed') continue
          const label = DAILY_EVENT_SOURCE_LABELS[key]
          if (label && !failedSources.includes(label)) failedSources.push(label)
        }
      }
      return {
        latest: dateOf(saved?.generatedAt, today),
        stocks: Array.isArray(saved?.stockCodes) ? saved.stockCodes.length : 0,
        outage: saved?.stats?.finmindAttempted > 0 &&
          saved.stats.finmindFailed >= saved.stats.finmindAttempted,
        failedSources,
      }
    },
    'tracked-stocks': () => checkTrackedStocksAgainstHoldings(data, today),
    'portfolio-snapshots': () => newest('portfolio-snapshots', ['*', '*', 'snapshots']),
    'holdings-evidence': () => newest('holdings-evidence/portfolios', ['*']),
    'corporate-actions': () =>
      newestFile(today, file('corporate-actions'), ['*', '*', '*', '*'], true),
    'finmind-health': () => readFinMindHealth(data, today, now),
    telemetry: async () => {
      const telemetry = await json(file('telemetry-events.json'))
      return newestRow(
        today,
        Array.isArray(telemetry) ? telemetry : telemetry?.entries,
        'receivedAt'
      )
    },
    'ops-health': () => readOpsHealth(data, today, now),
  }
  for (const [id, read] of Object.entries(readers)) {
    if (!remaining()) break
    const value = await read()
    if (!remaining()) break
    values[id] = value
  }
}

async function check(data, logs, now) {
  const today = day(now)
  // A shared output isn't due until every producer has had its window.
  const due = (...names) => names.map((name) => expectedDate(now, name)).sort()[0]
  const apiLog = path.join(logs, 'pd-api.err.log')
  const webLog = path.join(logs, 'local-preview-3002.err.log')
  const probes = {}
  const values = {}
  const stores = {}
  let timer
  const budget = new Promise((resolve) => {
    timer = setTimeout(resolve, remaining())
  })
  async function probeInto(key, task) {
    probes[key] = await task
  }
  try {
    await Promise.race([
      budget,
      Promise.all([
        probeInto('healthz', health()),
        probeInto('web', webHealth()),
        probeInto('errors', logCounts(apiLog, now)),
        probeInto('cronErrors', cronLogCounts(logs, data, today, now)),
        probeInto('proxy', logCounts(webLog, now, true)),
        probeStores(data, today, stores),
        readData(data, today, values, now),
      ]),
    ])
  } finally {
    clearTimeout(timer)
  }
  const { healthz, web, errors, cronErrors, proxy } = probes
  const api = healthz?.status
  // A log last written before startup cannot contain untimed events from this process.
  if (errors?.mtime < healthz?.startedAt) errors.untimed = {}
  const dated = { ...errors?.dated, ...cronErrors?.dated, ...proxy?.dated }
  const untimed = { ...errors?.untimed, ...cronErrors?.untimed, ...proxy?.untimed }
  const items = []
  function add(id, name, latest, expected, detail = '', status = null, sources = [id]) {
    const needsLog = rules.some((rule) => sources.includes(rule.id))
    const needsCronLog = rules.some((rule) => rule.tag.startsWith('cron:') && sources.includes(rule.id))
    if (
      latest === undefined ||
      (id === 'svc-web' && (!web || !proxy)) ||
      (id === 'svc-api' && !api) ||
      (needsLog && (!errors || !healthz)) ||
      (needsCronLog && !cronErrors)
    ) {
      items.push({ id, name, status: 'read_error', latest: null, expected, detail: 'ETIMEDOUT' })
      return
    }
    if (!status) {
      if (!latest) status = 'empty'
      else if (expected && latest < expected) status = 'stale'
      else status = 'ok'
    }
    const tags =
      id === 'svc-web'
        ? ['proxy-error']
        : rules
            .filter((rule) => sources.includes(rule.id) && (dated[rule.tag] || untimed[rule.tag]))
            .map((rule) => rule.tag)
    const recent = tags.reduce((sum, key) => sum + (dated[key] ?? 0), 0)
    const legacy = tags.reduce((sum, key) => sum + (untimed[key] ?? 0), 0)
    if (recent || legacy) {
      if (status === 'ok') status = 'log_error'
      const label = tags.join(', ')
      const period = recent && legacy ? '含無時間戳' : legacy ? '本程序啟動後' : '近七天'
      detail = [detail, `[${label}] ${period} ${recent + legacy} 次`].filter(Boolean).join('，')
    }
    detail = truncateText(detail, 200, true)
    items.push({ id, name, status, latest, expected, detail })
  }
  function page(id, name, ...sources) {
    const store = stores[id]
    if (store?.status === 'read_error')
      return add(id, name, null, null, store.detail, store.status, [])
    if (!api || (storePages.includes(id) && !store)) return add(id, name, undefined, null)
    if (store) {
      add(id, name, store.latest, null, '', api, sources)
      if (items.at(-1).status !== 'read_error') items.at(-1).reads = store.reads
      return
    }
    add(id, name, null, null, '檢查 API 健康與錯誤紀錄，未登入', api, sources)
  }
  const close = due('collect-close')
  const targets = due('collect-target-prices')

  add(
    'svc-api',
    '正式 API 服務',
    null,
    null,
    api === 'stale' ? '服務版本不符' : api === 'empty' ? '健康檢查失敗' : '',
    api
  )
  add('svc-web', '網頁與 API 轉接', null, null, web === 'ok' ? '未登入' : '網頁健康檢查失敗', web)
  page('page-dashboard', '看板', 'page-holdings', 'morning-note', 'hpi')
  page('page-overview', '多組合總覽', 'page-holdings', 'morning-note', 'hpi')
  page('page-holdings', '持倉頁（每日持倉快照讀取）', 'page-holdings', 'finmind-day-cache')
  add('close-price', '官方收盤價', values['close-price'], close)
  add('target-prices', '個股目標價', values['target-prices'], targets)
  add('valuation', '個股估值', values.valuation, due('compute-valuations'))
  add('analyst-reports', '分析師報告', values['analyst-reports'], targets)
  const cache = values['finmind-day-cache']
  const warm = due(...datasets.map((key) => 'warm-finmind-dataset@' + key))
  add('finmind-day-cache', '個股日快取', cache ? cache.latest ?? null : undefined, warm, cache?.detail, cache?.status)
  add('hpi', '持倉報酬指數', values.hpi, previousTradingDayBefore(due('holdings-price-index')))
  const benchmark = due('daily-snapshot', 'benchmark-lane-verify')
  add('benchmark', '大盤比較快照與驗證', values.benchmark, benchmark)
  const analysis = due('generate-daily-analysis', 'confirm-daily-report')
  const dailyValue = values['page-daily']
  if (dailyValue?.stuckPreliminary) {
    add(
      'page-daily',
      '收盤分析',
      dailyValue.latest,
      analysis,
      dailyValue.stuckDetail || '收盤分析停在收盤版，22:55 沒有補成確認版',
      'stale'
    )
  } else {
    add(
      'page-daily',
      '收盤分析',
      dailyValue && typeof dailyValue === 'object' ? dailyValue.latest : dailyValue,
      analysis
    )
  }
  add('page-chips', '籌碼頁', values['page-chips'], due('collect-chips'))
  // Chips collection and on-demand reads can reuse the TDCC cache for 24 h.
  // No weekly deadline, but degraded reads reject data past the weekly age limit.
  const { asOf, latest: updated } = values.tdcc ?? {}
  const oldest = day(now - weeklyMaxServeDays * dayMs)
  add(
    'tdcc',
    '大戶持股快取',
    updated,
    null,
    `資料日 ${asOf ?? '無'}，按需更新`,
    !asOf || !updated ? 'empty' : asOf < oldest || updated < oldest ? 'stale' : null
  )
  add('page-news', '持倉新聞', values['page-news'], due('collect-news'))
  page('news-live', '即時公告與事件日曆', 'news-live')
  const morningNote = values['morning-note']
  add(
    'morning-note',
    '晨報',
    morningNote ? morningNote.latest ?? null : morningNote,
    due('morning-note'),
    morningNote?.detail ?? '',
    morningNote?.status ?? null
  )
  // A fresh file can still cover nobody. Judge the roster and the fetches, never the timestamp alone.
  const events = values['daily-events']
  const eventGap = !events?.latest
    ? ''
    : !events.stocks
      ? '收集 0 檔，追蹤清單沒有讀到'
      : events.outage
        ? '個股新聞全數抓取失敗'
        : ''
  const eventDetail = [
    eventGap,
    events?.latest && events.failedSources?.length
      ? `部分來源沒抓到：${events.failedSources.join('、')}`
      : '',
  ]
    .filter(Boolean)
    .join('，')
  add(
    'daily-events',
    '每日自動事件',
    events?.latest,
    due('collect-daily-events'),
    eventDetail,
    eventGap ? 'empty' : null
  )
  page('page-events', '事件頁（每日自動事件快照讀取）', 'page-holdings', 'news-live')
  page('page-watchlist', '觀察股', 'page-holdings', 'tracked-stocks')
  const tracked = values['tracked-stocks']
  const trackedMissing = tracked?.missingCount ?? 0
  add(
    'tracked-stocks',
    '追蹤清單同步',
    tracked && typeof tracked === 'object' ? tracked.latest : tracked,
    trackedMissing > 0 ? tracked.expected : null,
    trackedMissing > 0 ? `追蹤清單比持股檔舊，少 ${trackedMissing} 檔` : '',
    trackedMissing > 0 ? 'stale' : null
  )
  page('page-trade', '上傳成交', 'page-trade', 'page-log')
  page('page-log', '交易日誌', 'page-log')
  add('portfolio-snapshots', '每日持倉快照', values['portfolio-snapshots'], due('daily-snapshot'))
  add('holdings-evidence', '持倉收盤證據', values['holdings-evidence'], close)
  const actions = due('collect-corporate-action-preannouncements')
  add('corporate-actions', '公司行動預告', values['corporate-actions'], actions)
  const finmind = values['finmind-health']
  add(
    'finmind-health',
    '資料額度與等級',
    finmind && typeof finmind === 'object' ? (finmind.latest ?? null) : finmind,
    due('finmind-health'),
    finmind?.detail ?? '',
    finmind?.status ?? null
  )
  add('telemetry', '前端錯誤回報', values.telemetry, null)
  const opsHealth = values['ops-health']
  add(
    'ops-health',
    '伺服器健康報告',
    opsHealth && typeof opsHealth === 'object' ? (opsHealth.latest ?? null) : opsHealth,
    due('server-health'),
    opsHealth?.detail ?? '',
    opsHealth?.status ?? null
  )
  add('podcast-snapshot', '盤後節目快照', null, null, '歸 Podcast', 'ok')
  return {
    schema: 'jcv.prod-check/v1',
    repo: 'portfolio-dashboard',
    checked_at: taipei(now),
    items,
  }
}

async function main() {
  if (process.send && process.argv[2] === '--store-reads') {
    const send = promisify(process.send.bind(process))
    try {
      await readStores(process.argv[3], send)
    } catch (error) {
      await Promise.all(storePages.map((id) => send({ id, result: readFailure(error) })))
    }
    // All send callbacks completed. SDK timers must not hold this child open.
    process.exit(0)
  }
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string', default: defaultDataDir },
      'log-dir': { type: 'string', default: path.join(runtime, 'logs') },
      now: { type: 'string' },
    },
  })
  const now = values.now === undefined ? Date.now() : timestamp(values.now)
  if (!Number.isFinite(now) || !values['data-dir'] || !values['log-dir']) throw new Error()
  const output = JSON.stringify(await check(values['data-dir'], values['log-dir'], now)) + '\n'
  if (Buffer.byteLength(output) > 64 * 1024) throw new Error()
  // Pending I/O must not keep the CLI alive after the budget. Flush the JSON first.
  process.stdout.write(output, () => process.exit(0))
}

try {
  await main()
} catch {
  console.error('prod-check failed')
  process.exitCode = 1
}
