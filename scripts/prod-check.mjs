// Read-only ha-pending probe. Keep imports independent of the API, user data and env loaders.
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { isMarketHoliday } from '../src/lib/twse-holidays.js'

const runtime = '/Volumes/JCV-Projects/runtime/portfolio-dashboard'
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

function dateOf(value) {
  const ms = timestamp(value)
  return Number.isFinite(ms) ? day(ms) : null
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
  const saturday = now - ((weekday(now) + 1) % 7) * dayMs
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

function newestFile(dir, depth = 0, includeFolders = false) {
  let latest = null
  for (const file of files(dir, depth)) {
    // Flat stores join key segments with "__". Ignore backups and tombstones.
    const name = includeFolders ? path.relative(dir, file) : path.basename(file)
    const date = includeFolders
      ? name.match(/(?:^|\/|__)(\d{4}-\d\d-\d\d)(?:\/|__|\.json$)/)?.[1]
      : name.match(/(?:^|__)(\d{4}-\d\d-\d\d)\.json$/)?.[1]
    if (date && (!latest || date > latest) && dateOf(date) && nonempty(file)) latest = date
  }
  return latest
}

function newestField(dir, field, pattern) {
  let latest = null
  for (const file of files(dir)) {
    if (pattern && !pattern.test(path.basename(file))) continue
    latest = maxDate([latest, dateOf(json(file)?.[field])])
  }
  return latest
}

function newestRow(rows, field) {
  return Array.isArray(rows) ? maxDate(rows.map((row) => dateOf(row?.[field]))) : null
}

async function health() {
  try {
    const response = await fetch('http://127.0.0.1:3000/healthz', {
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
    })
    if (response.status !== 200) return 'empty'
    const body = await response.json()
    if (body?.ok !== true || !body.apiRoot) return 'empty'
    // Node resolves the current symlink before loading this module. The server reports <release>/api.
    const release = path.dirname(import.meta.dirname)
    return body.apiRoot === path.join(release, 'api') || body.apiRoot === release ? 'ok' : 'stale'
  } catch {
    return 'empty'
  }
}

// Match only known tags. Never copy a tag, path, identifier or message from the input to stdout.
const rules = [
  ['page-chips', 'chips-overview', /failed/i],
  ['tdcc', 'tdcc-*'],
  ['close-price', 'close-price'],
  ['holdings-evidence', 'holdings-evidence', /failed|error/i],
  ['page-news', 'news-feed', /failed/i],
  ['target-prices', 'target-prices', /failed/i],
  ['analyst-reports', 'analyst-reports'],
  ['valuation', 'valuation', /failed/i],
  ['morning-note', 'morning-note'],
  ['daily-events', 'daily-events*'],
  ['page-daily', 'generate-daily-analysis'],
  ['page-daily', 'analysis-history*'],
  ['portfolio-snapshots', 'snapshot-portfolios'],
  ['hpi', 'holdings-price-index'],
  ['benchmark', 'benchmark*', /failed|error/i],
  ['corporate-actions', 'corporate-action*', /failed|error/i],
  ['finmind-health', 'finmind-health'],
  ['finmind-day-cache', 'finmind'],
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
  let event
  for await (const raw of lines) {
    const prefix = raw.match(
      /^\[?(\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?)\]?\s+/
    )
    const line = raw.slice(prefix?.[0].length ?? 0)
    let time = prefix ? timestamp(prefix[1]) : null
    if (/^\(node:\d+\)/.test(line)) {
      event = null
      untimed = {}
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
      event = { tag: rule.tag, counts, failed: !rule.pattern || rule.pattern.test(line) }
    }
    // A credentials error can be on the next stack line. Charge its event only once.
    if (event && (event.failed || line.includes('Could not load the default credentials'))) {
      event.counts[event.tag] = (event.counts[event.tag] ?? 0) + 1
      event = null
    }
  }
  return { dated, untimed }
}

async function check(data, logs, now) {
  const { market, daily, saturday, weekEnd } = schedule(now)
  const apiLog = path.join(logs, 'pd-api.err.log')
  const webLog = path.join(logs, 'local-preview-3002.err.log')
  const [api, errors, proxy] = await Promise.all([
    health(),
    logCounts(apiLog, now),
    logCounts(webLog, now, true),
  ])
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
    add(id, name, null, null, '僅查服務紀錄，未登入', nonempty(apiLog) ? 'ok' : 'empty', sources)
  }
  const file = (rel) => path.join(data, rel)
  const field = (rel, key) => dateOf(json(file(rel))?.[key])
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
  add('svc-web', '網頁與 API 轉接', null, null, '僅查轉接紀錄', nonempty(webLog) ? 'ok' : 'empty')
  page('page-dashboard', '看板', 'page-holdings', 'morning-note', 'hpi')
  page('page-overview', '多組合總覽', 'page-holdings', 'morning-note', 'hpi')
  page('page-holdings', '持倉列表', 'page-holdings', 'finmind-day-cache')
  add('close-price', '官方收盤價', newestFile(file('close-price')), close)
  add('target-prices', '個股目標價', newestField(file('target-prices'), 'collectedAt'), targets)
  add('valuation', '個股估值', newestField(file('valuation'), 'computedAt'), daily('07:00'))
  add('analyst-reports', '分析師報告', newestField(file('analyst-reports'), 'fetchedAt'), targets)

  const datasets = ['price', 'institutional', 'margin', 'valuation', 'shareholding']
  const dates = datasets.map((key) => newestFile(file('finmind-cache/day/' + key), 1))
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
    newestFile(file('holdings-price-index-shadow'), Infinity),
    daily('04:30')
  )
  add(
    'benchmark',
    '大盤比較快照與驗證',
    maxDate(
      ['benchmark-snapshots', 'benchmark-verify'].map((dir) => newestFile(file(dir), Infinity))
    ),
    daily('05:30')
  )
  const reports = json(file('analysis-history-index.json'))?.reports
  add('page-daily', '收盤分析', newestRow(reports, 'expectedMarketDate'), market('22:30'))
  add('page-chips', '籌碼頁', newestFile(file('chips-snapshot')), close)
  const tdcc = json(file('tdcc-large-holder/tdcc-large-holder-snapshot.json'))
  const asOf = newestRow(tdcc?.snapshots, 'asOf')
  const updated = dateOf(tdcc?.updatedAt)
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
  add('morning-note', '晨報', newestFile(file('snapshot/morning-note')), market('09:30'))
  add(
    'daily-events',
    '每日自動事件',
    field('daily-events/latest.json', 'generatedAt'),
    market('17:00')
  )
  page('page-events', '手動事件追蹤', 'page-holdings', 'news-live')
  page('page-watchlist', '觀察股', 'page-holdings', 'tracked-stocks')
  add(
    'tracked-stocks',
    '追蹤清單同步',
    newestField(data, 'updatedAt', /^tracked-stocks__.+__latest\.json$/),
    null
  )
  page('page-trade', '上傳成交', 'page-trade', 'page-log')
  page('page-log', '交易日誌', 'page-log')
  add(
    'portfolio-snapshots',
    '每日持倉快照',
    newestFile(file('portfolio-snapshots'), Infinity),
    daily('04:00')
  )
  add(
    'holdings-evidence',
    '持倉收盤證據',
    newestFile(file('holdings-evidence/portfolios'), 1),
    close
  )
  add(
    'corporate-actions',
    '公司行動預告',
    newestFile(file('corporate-actions'), Infinity, true),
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
  add('telemetry', '前端錯誤回報', newestRow(entries, 'receivedAt'), null)
  const report = nonempty(path.join(data, '../.tmp/server-health/latest.md'))
  add('ops-health', '伺服器健康報告', report ? day(report.mtimeMs) : null, daily('03:00'))
  add('podcast-snapshot', '盤後節目快照', null, null, '歸 Podcast', 'ok')
  return {
    schema: 'jcv.prod-check/v1',
    repo: 'portfolio-dashboard',
    checked_at: taipei(now),
    items,
  }
}

try {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string', default: path.join(runtime, 'data') },
      'log-dir': { type: 'string', default: path.join(runtime, 'logs') },
      now: { type: 'string' },
    },
  })
  const now = values.now === undefined ? Date.now() : timestamp(values.now)
  if (!Number.isFinite(now) || !values['data-dir'] || !values['log-dir']) throw new Error()
  const output = JSON.stringify(await check(values['data-dir'], values['log-dir'], now)) + '\n'
  if (Buffer.byteLength(output) > 64 * 1024) throw new Error()
  process.stdout.write(output)
} catch {
  console.error('prod-check failed')
  process.exitCode = 1
}
