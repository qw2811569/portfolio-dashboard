// Keep SDK imports, credentials and diagnostics in the read-only child.
import { execFile, fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs, promisify } from 'node:util'
import { isMarketHoliday } from '../src/lib/twse-holidays.js'

const runtime = '/Volumes/JCV-Projects/runtime/portfolio-dashboard'
const defaultDataDir = process.env.PD_PROD_CHECK_DEFAULT_DATA_DIR || path.join(runtime, 'data')
const execFileAsync = promisify(execFile)
const dayMs = 86400000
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

// Taipei has no DST. Use the offline calendar directly to avoid loading seed data via market.js.
function schedule(now) {
  const clock = taipei(now).slice(11, 16)
  const weekday = (ms) => new Date(day(ms)).getUTCDay()
  const due = (time) => now - (clock < time ? dayMs : 0)
  function trading(ms) {
    while ([0, 6].includes(weekday(ms)) || isMarketHoliday(day(ms))) ms -= dayMs
    return day(ms)
  }
  // TDCC has a weekly date but no documented hour. Allow Saturday through the chips cutoff.
  const cutoff = due('23:00')
  const saturday = cutoff - ((weekday(cutoff) + 1) % 7) * dayMs
  return {
    market: (time) => trading(due(time)),
    daily: (time) => day(due(time)),
    saturday: day(saturday),
    weekEnd: trading(saturday - dayMs),
  }
}

function stat(file) {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false })
  } catch (error) {
    if (error.code !== 'ENOTDIR') throw error
  }
}

function nonempty(file) {
  const info = stat(file)
  return info?.isFile() && info.size > 0 ? info : null
}

function json(file) {
  if (!nonempty(file)) return null
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ENOENT') return null
    throw error
  }
}

function* files(dir, depth = 0) {
  if (!stat(dir)?.isDirectory()) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const file = path.join(dir, entry.name)
    if (entry.isDirectory() && depth > 0 && entry.name !== 'supersessions')
      yield* files(file, depth - 1)
    if (entry.isFile() && entry.name.endsWith('.json')) yield file
  }
}

function newestFile(today, dir, depth = 0, includeFolders = false) {
  let latest = null
  for (const file of files(dir, depth)) {
    // Flat stores join key segments with "__". Ignore backups and tombstones.
    const name = includeFolders ? path.relative(dir, file) : path.basename(file)
    const date = includeFolders
      ? name.match(/(?:^|\/|__)(\d{4}-\d\d-\d\d)(?:\/|__|\.json$)/)?.[1]
      : name.match(/(?:^|__)(\d{4}-\d\d-\d\d)\.json$/)?.[1]
    if (date && (!latest || date > latest) && dateOf(date, today) && nonempty(file)) latest = date
  }
  return latest
}

function newestField(today, dir, field, pattern) {
  let latest = null
  for (const file of files(dir)) {
    if (pattern && !pattern.test(path.basename(file))) continue
    latest = maxDate([latest, dateOf(json(file)?.[field], today)])
  }
  return latest
}

function newestRow(today, rows, field) {
  return Array.isArray(rows) ? maxDate(rows.map((row) => dateOf(row?.[field], today))) : null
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

async function logCounts(file, now, web = false) {
  const info = nonempty(file)
  const since = now - 7 * dayMs
  if (!info || info.mtimeMs < since) return { dated: {}, untimed: {} }
  const dated = {}
  let untimed = {}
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
      if (record?.event !== 'proxy-error') continue
      if (record.at) time = timestamp(record.at)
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

async function probeStores(data, today) {
  const results = {}
  let failure = readFailure()
  try {
    const child = fork(import.meta.filename, ['--store-reads', today], {
      cwd: path.dirname(import.meta.dirname),
      env: await storeEnvironment(data),
      execArgv: [...process.execArgv, '--permission', '--allow-fs-read=*'],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      timeout: 10000,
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
  return results
}

async function check(data, logs, now) {
  const today = day(now)
  const { market, daily, saturday, weekEnd } = schedule(now)
  const apiLog = path.join(logs, 'pd-api.err.log')
  const webLog = path.join(logs, 'local-preview-3002.err.log')
  const [healthz, web, errors, proxy, stores] = await Promise.all([
    health(),
    webHealth(),
    logCounts(apiLog, now),
    logCounts(webLog, now, true),
    probeStores(data, today),
  ])
  const api = healthz.status
  // A log last written before startup cannot contain untimed events from this process.
  if (errors.mtime < healthz.startedAt) errors.untimed = {}
  const dated = { ...errors.dated, ...proxy.dated }
  const untimed = { ...errors.untimed, ...proxy.untimed }
  const items = []
  function add(id, name, latest, expected, detail = '', status = null, sources = [id]) {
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
    if (store) {
      add(id, name, store.latest, null, '', api, sources)
      items.at(-1).reads = store.reads
      return
    }
    add(id, name, null, null, '檢查 API 健康與錯誤紀錄，未登入', api, sources)
  }
  const file = (rel) => path.join(data, rel)
  const field = (rel, key) => dateOf(json(file(rel))?.[key], today)
  const close = market('23:00')
  const targets = market('18:30')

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
  add('close-price', '官方收盤價', newestFile(today, file('close-price')), close)
  add(
    'target-prices',
    '個股目標價',
    newestField(today, file('target-prices'), 'collectedAt'),
    targets
  )
  add('valuation', '個股估值', newestField(today, file('valuation'), 'computedAt'), daily('07:00'))
  add(
    'analyst-reports',
    '分析師報告',
    newestField(today, file('analyst-reports'), 'fetchedAt'),
    targets
  )

  const datasets = ['price', 'institutional', 'margin', 'valuation', 'shareholding']
  const dates = datasets.map((key) => newestFile(today, file('finmind-cache/day/' + key), 1))
  const oldest = dates.includes(null) ? null : [...dates].sort()[0]
  add(
    'finmind-day-cache',
    '個股日快取',
    oldest,
    market('22:00'),
    datasets.map((key, i) => key + ' ' + (dates[i] ?? '無')).join('，')
  )
  add(
    'hpi',
    '持倉報酬指數',
    newestFile(today, file('holdings-price-index-shadow'), Infinity),
    daily('04:30')
  )
  add(
    'benchmark',
    '大盤比較快照與驗證',
    maxDate(
      ['benchmark-snapshots', 'benchmark-verify'].map((dir) =>
        newestFile(today, file(dir), Infinity)
      )
    ),
    daily('05:30')
  )
  const reports = json(file('analysis-history-index.json'))?.reports
  add('page-daily', '收盤分析', newestRow(today, reports, 'expectedMarketDate'), market('22:30'))
  add('page-chips', '籌碼頁', newestFile(today, file('chips-snapshot')), close)
  const tdcc = json(file('tdcc-large-holder/tdcc-large-holder-snapshot.json'))
  const asOf = newestRow(today, tdcc?.snapshots, 'asOf')
  const updated = dateOf(tdcc?.updatedAt, today)
  add(
    'tdcc',
    '大戶持股快取',
    updated,
    saturday,
    `資料日 ${asOf ?? '無'}，應有 ${weekEnd}`,
    !asOf || !updated ? 'empty' : asOf < weekEnd ? 'stale' : null
  )
  add('page-news', '持倉新聞', field('news-feed/latest.json', 'collectedAt'), market('19:00'))
  page('news-live', '即時公告與事件日曆', 'news-live')
  add('morning-note', '晨報', newestFile(today, file('snapshot/morning-note')), market('09:30'))
  add(
    'daily-events',
    '每日自動事件',
    field('daily-events/latest.json', 'generatedAt'),
    market('17:00')
  )
  page('page-events', '事件頁（每日自動事件快照讀取）', 'page-holdings', 'news-live')
  page('page-watchlist', '觀察股', 'page-holdings', 'tracked-stocks')
  add(
    'tracked-stocks',
    '追蹤清單同步',
    newestField(today, data, 'updatedAt', /^tracked-stocks__.+__latest\.json$/),
    null
  )
  page('page-trade', '上傳成交', 'page-trade', 'page-log')
  page('page-log', '交易日誌', 'page-log')
  add(
    'portfolio-snapshots',
    '每日持倉快照',
    newestFile(today, file('portfolio-snapshots'), Infinity),
    daily('04:00')
  )
  add(
    'holdings-evidence',
    '持倉收盤證據',
    newestFile(today, file('holdings-evidence/portfolios'), 1),
    close
  )
  add(
    'corporate-actions',
    '公司行動預告',
    newestFile(today, file('corporate-actions'), Infinity, true),
    market('08:30')
  )
  add(
    'finmind-health',
    '資料額度與等級',
    field('finmind-health/finmind-tier-health.json', 'updatedAt'),
    daily('07:00')
  )
  const telemetry = json(file('telemetry-events.json'))
  const entries = Array.isArray(telemetry) ? telemetry : telemetry?.entries
  add('telemetry', '前端錯誤回報', newestRow(today, entries, 'receivedAt'), null)
  const report = nonempty(path.join(data, '../.tmp/server-health/latest.md'))
  add(
    'ops-health',
    '伺服器健康報告',
    report && day(report.mtimeMs) <= today ? day(report.mtimeMs) : null,
    daily('03:00')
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
  process.stdout.write(output)
}

try {
  await main()
} catch {
  console.error('prod-check failed')
  process.exitCode = 1
}
