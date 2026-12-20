// Keep SDK imports, credentials and diagnostics in the read-only child.
import { execFile, fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs, promisify } from 'node:util'
import { isMarketHoliday } from '../src/lib/twse-holidays.js'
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

// Match only known tags. Never copy a tag, path, identifier or message from the input to stdout.
const failure = /failed|failure|error|unavailable|timed?[- ]?out|exception|rejected|degraded/i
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
  ['finmind-day-cache', 'finmind', failure],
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
      const rule = rules.find(({ tag: key }) =>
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
      const { readTrackedStocksListShape } = await import('../api/_lib/tracked-stocks-grammar.js')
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

// Start local reads alongside the health, log and isolated store probes. Publish
// a value only after the entire item is known (null means completed but empty).
async function readData(data, today, values) {
  const file = (rel) => path.join(data, rel)
  const field = async (rel, key) => dateOf((await json(file(rel)))?.[key], today)
  const newest = (dir, levels) => newestFile(today, file(dir), levels)
  const readers = {
    'close-price': () => newest('close-price'),
    'target-prices': () => newestField(today, file('target-prices'), 'collectedAt'),
    valuation: () => newestField(today, file('valuation'), 'computedAt'),
    'analyst-reports': () => newestField(today, file('analyst-reports'), 'fetchedAt'),
    'finmind-day-cache': async () => {
      const dates = await Promise.all(
        datasets.map((key) => newest('finmind-cache/day/' + key, ['*']))
      )
      return {
        latest: dates.includes(null) ? null : [...dates].sort()[0],
        detail: datasets.map((key, i) => key + ' ' + (dates[i] ?? '無')).join('，'),
      }
    },
    hpi: () => newestHead(today, file('holdings-price-index-shadow/portfolios')),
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
      return maxDate(
        rows.map((row) =>
          dateOf(row?.finmindConfirmation?.expectedMarketDate ?? row?.expectedMarketDate, today)
        )
      )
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
    'morning-note': () => newest('snapshot/morning-note'),
    'daily-events': () => field('daily-events/latest.json', 'generatedAt'),
    'tracked-stocks': () =>
      newestField(today, data, 'updatedAt', /^tracked-stocks__.+__latest\.json$/),
    'portfolio-snapshots': () => newest('portfolio-snapshots', ['*', '*', 'snapshots']),
    'holdings-evidence': () => newest('holdings-evidence/portfolios', ['*']),
    'corporate-actions': () =>
      newestFile(today, file('corporate-actions'), ['*', '*', '*', '*'], true),
    'finmind-health': () => field('finmind-health/finmind-tier-health.json', 'updatedAt'),
    telemetry: async () => {
      const telemetry = await json(file('telemetry-events.json'))
      return newestRow(
        today,
        Array.isArray(telemetry) ? telemetry : telemetry?.entries,
        'receivedAt'
      )
    },
    'ops-health': async () => {
      const report = await nonempty(file('server-health/latest.md'))
      return report && day(report.mtimeMs) <= today ? day(report.mtimeMs) : null
    },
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
        probeInto('proxy', logCounts(webLog, now, true)),
        probeStores(data, today, stores),
        readData(data, today, values),
      ]),
    ])
  } finally {
    clearTimeout(timer)
  }
  const { healthz, web, errors, proxy } = probes
  const api = healthz?.status
  // A log last written before startup cannot contain untimed events from this process.
  if (errors?.mtime < healthz?.startedAt) errors.untimed = {}
  const dated = { ...errors?.dated, ...proxy?.dated }
  const untimed = { ...errors?.untimed, ...proxy?.untimed }
  const items = []
  function add(id, name, latest, expected, detail = '', status = null, sources = [id]) {
    const needsLog = rules.some((rule) => sources.includes(rule.id))
    if (
      latest === undefined ||
      (id === 'svc-web' && (!web || !proxy)) ||
      (id === 'svc-api' && !api) ||
      (needsLog && (!errors || !healthz))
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
  add('finmind-day-cache', '個股日快取', cache?.latest, warm, cache?.detail)
  add('hpi', '持倉報酬指數', values.hpi, due('holdings-price-index'))
  const benchmark = due('daily-snapshot', 'benchmark-lane-verify')
  add('benchmark', '大盤比較快照與驗證', values.benchmark, benchmark)
  const analysis = due('generate-daily-analysis', 'confirm-daily-report')
  add('page-daily', '收盤分析', values['page-daily'], analysis)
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
  add('morning-note', '晨報', values['morning-note'], due('morning-note'))
  add('daily-events', '每日自動事件', values['daily-events'], due('collect-daily-events'))
  page('page-events', '事件頁（每日自動事件快照讀取）', 'page-holdings', 'news-live')
  page('page-watchlist', '觀察股', 'page-holdings', 'tracked-stocks')
  add('tracked-stocks', '追蹤清單同步', values['tracked-stocks'], null)
  page('page-trade', '上傳成交', 'page-trade', 'page-log')
  page('page-log', '交易日誌', 'page-log')
  add('portfolio-snapshots', '每日持倉快照', values['portfolio-snapshots'], due('daily-snapshot'))
  add('holdings-evidence', '持倉收盤證據', values['holdings-evidence'], close)
  const actions = due('collect-corporate-action-preannouncements')
  add('corporate-actions', '公司行動預告', values['corporate-actions'], actions)
  add('finmind-health', '資料額度與等級', values['finmind-health'], due('finmind-health'))
  add('telemetry', '前端錯誤回報', values.telemetry, null)
  add('ops-health', '伺服器健康報告', values['ops-health'], due('server-health'))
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
