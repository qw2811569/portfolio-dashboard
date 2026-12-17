// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { buildRelease } from '../../scripts/build-pd-release.mjs'

const script = path.resolve('scripts/prod-check.mjs')
const now = '2026-12-14T01:00:00+08:00'
const ids = `svc-api svc-web page-dashboard page-overview page-holdings close-price target-prices
valuation analyst-reports finmind-day-cache hpi benchmark page-daily page-chips tdcc page-news
news-live morning-note daily-events page-events page-watchlist tracked-stocks page-trade page-log
portfolio-snapshots holdings-evidence corporate-actions finmind-health telemetry ops-health
podcast-snapshot`.split(/\s+/)
let root
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'prod-check-'))
  write('config/.env.local', 'export PD_STORAGE_LOCAL_ONLY="1" # isolated\n')
  write('store/portfolios/active.json', { portfolioIds: ['PRIVATE_MARKER', 'sample'] })
  for (const id of ['PRIVATE_MARKER', 'sample']) {
    write(`store/portfolio-snapshots/portfolios__${id}__snapshots__2026-12-11.json`, {
      date: '2026-12-11',
      totalValue: 0,
    })
    write(`store/tracked-stocks__${id}__latest.json`, {
      updatedAt: '2026-12-12T17:00:00Z',
      stocks: [{ code: 'PRIVATE_MARKER', name: 'PRIVATE_MARKER' }],
    })
  }
  write('store/daily-events/latest.json', {
    generatedAt: '2026-12-11',
    events: ['PRIVATE_MARKER'],
  })
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

function write(rel, value, at = now) {
  const file = path.join(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  fs.utimesSync(file, new Date(at), new Date(at))
}

function digest() {
  const hash = createHash('sha256')
  for (const name of fs.readdirSync(root, { recursive: true }).sort()) {
    const file = path.join(root, name)
    hash.update(name)
    const stat = fs.lstatSync(file)
    hash.update(String(stat.mode))
    if (stat.isFile()) hash.update(fs.readFileSync(file))
  }
  return hash.digest('hex')
}

const storePages = ['page-holdings', 'page-events', 'page-watchlist']
const brokenStores = `
  import { registerHooks } from 'node:module'
  const fail = (...args) => {
    const { logger } = args.at(-1)
    for (const level of ['info', 'warn', 'error', 'debug']) logger[level]('PRIVATE_MARKER')
    console.warn('PRIVATE_MARKER from SDK')
    throw Object.assign(new Error('PRIVATE_MARKER/path'), { code: 'EACCES' })
  }
  const replacements = {
    'portfolio-snapshots-store.js': 'export const listPortfolioSnapshotKeys = ' + fail,
    'daily-events-store.js': 'export const readDailyEventsSnapshot = ' + fail,
    'tracked-stocks-store.js': 'export const readTrackedStocks = ' + fail,
    'snapshot-portfolios.js': 'export const loadActivePortfolioIds = () => ["PRIVATE_MARKER"]',
  }
  registerHooks({
    load(url, context, next) {
      const source = replacements[url.split('/').at(-1)]
      return source ? { format: 'module', source, shortCircuit: true } : next(url, context)
    },
  })
`

// Only synthetic data and an isolated deployment directory reach the CLI.
function run(
  at = now,
  health = { ok: true, apiRoot: path.resolve('api') },
  entry = script,
  webStatus = 200,
  preload = '',
  {
    data = path.join(root, 'data'),
    storeEnv = {
      DEPLOY_ENV_DIR: path.join(root, 'config'),
      STORAGE_LOCAL_DATA_DIR: path.join(root, 'store'),
    },
    timeout = 6000,
  } = {}
) {
  const mock = `${preload}
    const called = new Set()
    globalThis.fetch = async (url, opts) => {
      if (called.has(url) || (opts.method ?? 'GET') !== 'GET' || opts.redirect !== 'error' ||
          !opts.signal || opts.credentials !== 'omit' || opts.headers || opts.body) process.exit(9)
      called.add(url)
      if (url === 'http://127.0.0.1:3002/') {
        const status = ${JSON.stringify(webStatus)}
        if (!status) throw new Error('offline')
        return new Response('PRIVATE_MARKER', {status})
      }
      if (url !== 'http://127.0.0.1:3000/healthz') process.exit(9)
      return Response.json(${JSON.stringify(health)})
    }`
  return spawnSync(
    process.execPath,
    [
      '--import',
      'data:text/javascript,' + encodeURIComponent(mock),
      entry,
      ...(data === null ? [] : ['--data-dir', data]),
      '--log-dir',
      path.join(root, 'logs'),
      '--now',
      at,
    ],
    {
      cwd: '/',
      env: {
        HOME: root,
        PATH: '/usr/bin:/bin',
        TZ: 'Asia/Taipei',
        LANG: 'en_US.UTF-8',
        ...storeEnv,
      },
      encoding: 'utf8',
      timeout,
    }
  )
}

function check(...args) {
  const { status, stdout, stderr } = run(...args)
  expect(status, stderr).toBe(0)
  expect(stderr).toBe('')
  expect(Buffer.byteLength(stdout)).toBeLessThanOrEqual(64 * 1024)
  expect(stdout).not.toContain('PRIVATE_MARKER')
  const report = JSON.parse(stdout)
  expect(report).toMatchObject({ schema: 'jcv.prod-check/v1', repo: 'portfolio-dashboard' })
  expect(Date.parse(report.checked_at)).toBe(Date.parse(args[0] ?? now))
  expect(report.items.map((i) => i.id).sort()).toEqual([...ids].sort())
  for (const item of report.items) {
    expect(item.id).toMatch(/^[a-z0-9-]{1,40}$/)
    expect(item.name).toMatch(/^.{1,30}$/u)
    expect(['empty', 'stale', 'log_error', 'read_error', 'ok']).toContain(item.status)
    expect(item.detail).toMatch(/^.{0,200}$/u)
    for (const value of [item.latest, item.expected]) {
      if (value !== null) expect(value).toMatch(/^\d{4}-\d\d-\d\d$/)
    }
  }
  return Object.fromEntries(report.items.map((i) => [i.id, i]))
}

it('rejects all three failed store reads even when API health is green', () => {
  const items = check(now, undefined, script, 200, brokenStores)
  expect(items['svc-api'].status).toBe('ok')
  expect(storePages.map((id) => items[id].status)).toEqual(Array(3).fill('read_error'))
  for (const id of storePages) expect(items[id].detail).toBe('EACCES')
})

it('waits for the last IPC message between exit and close', () => {
  const preload = `
    import cp from 'node:child_process'
    import { EventEmitter } from 'node:events'
    import { syncBuiltinESMExports } from 'node:module'
    cp.fork = () => {
      const child = new EventEmitter()
      const send = id => child.emit('message', { id, result: { latest: '2026-12-11', reads: [] } })
      setImmediate(() => {
        send('page-holdings')
        send('page-events')
        child.emit('exit', 0, null)
        setImmediate(() => {
          send('page-watchlist')
          child.emit('close', 0, null)
        })
      })
      return child
    }
    syncBuiltinESMExports()
  `
  const items = check(now, undefined, script, 200, preload)
  for (const id of storePages) expect(items[id].latest).toBe('2026-12-11')
})

it('keeps the main report available if importing the env loader fails', () => {
  const preload = `
    import { registerHooks } from 'node:module'
    registerHooks({
      load(url, context, next) {
        if (url.endsWith('/vercel-api-server-runtime.mjs')) throw new RangeError('PRIVATE_MARKER')
        return next(url, context)
      },
    })
  `
  const items = check(now, undefined, script, 200, preload)
  expect(items['svc-api'].status).toBe('ok')
  for (const id of storePages)
    expect(items[id]).toMatchObject({ status: 'read_error', detail: 'RangeError' })
})

function scheduledEnv(omit, extra = {}) {
  const variables = {
    DEPLOY_ENV_DIR: path.join(root, 'config'),
    STORAGE_LOCAL_DATA_DIR: path.join(root, 'store'),
    ...extra,
  }
  const entries = Object.entries(variables)
    .filter(([key]) => key !== omit)
    .map(([key, value]) => `<key>${key}</key><string>${value}</string>`)
    .join('')
  write(
    'launch/PRIVATE_MARKER.plist',
    `<?xml version="1.0" encoding="UTF-8"?>
    <plist version="1.0"><dict><key>EnvironmentVariables</key><dict>${entries}</dict></dict></plist>`
  )
  return {
    PD_PROD_CHECK_DEFAULT_DATA_DIR: path.join(root, 'scheduled-data'),
    PD_PROD_CHECK_API_PLIST: path.join(root, 'launch/PRIVATE_MARKER.plist'),
  }
}

it.runIf(process.platform === 'darwin')('reads the default data path with or without a trailing slash via plutil', () => {
  const storeEnv = scheduledEnv()
  const before = digest()
  for (const data of [null, storeEnv.PD_PROD_CHECK_DEFAULT_DATA_DIR + '/']) {
    const items = check(now, undefined, script, 200, '', { data, storeEnv })
    for (const id of storePages) expect(items[id].status).toBe('ok')
  }
  expect(digest()).toBe(before)
})

it.runIf(process.platform === 'darwin')('fails closed if either plist directory is absent', () => {
  for (const key of ['DEPLOY_ENV_DIR', 'STORAGE_LOCAL_DATA_DIR']) {
    const storeEnv = scheduledEnv(key)
    const items = check(now, undefined, script, 200, '', { data: null, storeEnv })
    expect(items['svc-api'].status).toBe('ok')
    for (const id of storePages) expect(items[id].status).toBe('read_error')
  }
})

it.runIf(process.platform === 'darwin')('requires a primary when the plist omits NODE_ENV', () => {
  write('config/.env.local', 'PD_STORAGE_LOCAL_ONLY=0\n')
  const items = check(now, undefined, script, 200, '', { data: null, storeEnv: scheduledEnv() })
  for (const id of storePages)
    expect(items[id]).toMatchObject({
      status: 'read_error',
      detail: 'STORAGE_PRIMARY_NOT_CONFIGURED',
    })
})

it.runIf(process.platform === 'darwin')('applies a plist storage override before dotenv', () => {
  // Invalid primaries keep the negative control offline even without local-only mode.
  write('config/.env.local', [
    'PD_STORAGE_LOCAL_ONLY=0',
    'STORAGE_PRIMARY_PORTFOLIO_HOLDINGS=invalid',
    'STORAGE_PRIMARY_DAILY_EVENTS=invalid',
  ].join('\n'))
  const preload = `
    import path from 'node:path'
    if (process.send && process.env.HOME !== path.dirname(process.env.DEPLOY_ENV_DIR)) process.exit(8)
    if (process.send && process.env.TZ !== 'Asia/Taipei') process.exit(8)
  `
  const probe = (extra) =>
    check(now, undefined, script, 200, preload, { data: null, storeEnv: scheduledEnv(undefined, extra) })
  const baseline = probe({})
  const local = probe({ PD_STORAGE_LOCAL_ONLY: '1' })
  for (const id of storePages) {
    expect(baseline[id].status).toBe('read_error')
    expect(local[id].status).toBe('ok')
  }
})

it.runIf(process.platform === 'darwin')('keeps arbitrary plist values out of output and diagnostics', () => {
  const extra = {
    HOME: path.join(root, 'synthetic-home'),
    NODE_ENV: 'test',
    TZ: 'UTC',
    FUTURE_SETTING: 'SYNTHETIC_SETTING_VALUE',
  }
  const storeEnv = scheduledEnv(undefined, extra)
  const preload = `
    import { registerHooks } from 'node:module'
    import path from 'node:path'
    registerHooks({
      load(url, context, next) {
        if (!url.endsWith('/vercel-api-server-runtime.mjs')) return next(url, context)
        const { HOME, FUTURE_SETTING, DEPLOY_ENV_DIR } = process.env
        if (!FUTURE_SETTING || HOME !== path.join(DEPLOY_ENV_DIR, '..', 'synthetic-home')) process.exit(8)
        if (process.env.NODE_ENV !== 'test' || process.env.TZ !== 'UTC') process.exit(8)
        console.warn(HOME, FUTURE_SETTING)
        throw Object.assign(new RangeError(FUTURE_SETTING), { code: FUTURE_SETTING })
      },
    })
  `
  const before = digest()
  const { status, stdout, stderr } = run(now, undefined, script, 200, preload, { data: null, storeEnv })
  expect(status).toBe(0)
  expect(stderr).toBe('')
  for (const value of [root, extra.FUTURE_SETTING]) expect(stdout).not.toContain(value)
  const pages = JSON.parse(stdout).items.filter(({ id }) => storePages.includes(id))
  expect(pages.map(({ status, detail }) => [status, detail])).toEqual(
    storePages.map(() => ['read_error', 'RangeError'])
  )
  expect(digest()).toBe(before)
})

it.runIf(process.platform === 'darwin')('rejects relative plist paths and write grants', () => {
  for (const extra of [
    { DEPLOY_ENV_DIR: 'relative' },
    { STORAGE_LOCAL_DATA_DIR: 'relative' },
    { NODE_OPTIONS: '--allow-fs-write=' + path.join(root, 'unused') },
  ]) {
    const storeEnv = scheduledEnv(undefined, extra)
    const items = check(now, undefined, script, 200, '', { data: null, storeEnv })
    for (const id of storePages) expect(items[id].status).toBe('read_error')
  }
})

it('does not consult the plist for a non-default data directory without DEPLOY_ENV_DIR', () => {
  const preload = `
    import cp from 'node:child_process'
    import { syncBuiltinESMExports } from 'node:module'
    cp.execFile = cp.execFileSync = () => process.exit(8)
    syncBuiltinESMExports()
  `
  const items = check(now, undefined, script, 200, preload, { storeEnv: scheduledEnv() })
  for (const id of storePages) expect(items[id].status).toBe('read_error')
})

it('rejects write permission before loading the stores', () => {
  const preload = `
    if (!process.send) process.execArgv.push('--allow-fs-write=' + process.env.HOME + '/unused')
  `
  const items = check(now, undefined, script, 200, preload)
  for (const id of storePages)
    expect(items[id]).toMatchObject({ status: 'read_error', detail: 'Error' })
})

it('flushes all three replies without waiting for a lingering SDK timer', () => {
  const preload = `
    if (process.send) {
      setInterval(() => {}, 60000)
      const send = process.send.bind(process)
      process.send = (message, callback) => setTimeout(() => send(message, callback), 30)
    }
  `
  const items = check(now, undefined, script, 200, preload)
  for (const id of storePages) expect(items[id].status).toBe('ok')
})

it('keeps completed reads when a hung reader is killed at the deadline', () => {
  const preload = `
    import { registerHooks } from 'node:module'
    registerHooks({
      load(url, context, next) {
        if (!url.endsWith('/daily-events-store.js')) return next(url, context)
        const source = 'export function readDailyEventsSnapshot() { return new Promise(r => setTimeout(r, 60000)) }'
        return { source, format: 'module', shortCircuit: true }
      },
    })
  `
  const items = check(now, undefined, script, 200, preload, { timeout: 16000 })
  expect(items['page-events']).toMatchObject({ status: 'read_error', detail: 'ETIMEDOUT' })
  expect(items['page-holdings'].status).toBe('ok')
  expect(items['page-watchlist'].status).toBe('ok')
}, 20000)

it('never prints error messages, SDK warnings or paths, even alongside log errors', () => {
  write('logs/pd-api.err.log', '[twse] failed')
  const result = run(now, undefined, script, 200, brokenStores)
  expect(result.status).toBe(0)
  expect(result.stderr).toBe('')
  expect(result.stdout).not.toContain('PRIVATE_MARKER')
  const items = JSON.parse(result.stdout).items.filter(({ id }) => storePages.includes(id))
  expect(items.map((item) => item.detail)).toEqual(Array(3).fill('EACCES'))
})

it('reads every active portfolio from the API stores and returns only anonymous summaries', () => {
  const first = 'store/portfolio-snapshots/portfolios__PRIVATE_MARKER__snapshots__'
  write(first + '2026-12-01.json', {})
  write(first + '2026-12-15.json', {})
  write(first + '2026-12-12.json', { date: '2026-12-12', totalValue: 1 })
  write('store/tracked-stocks__sample__latest.json', { lastSyncedAt: '2026-12-10', stocks: [] })
  const before = digest()
  const items = check()
  expect(digest()).toBe(before)
  expect(items['page-holdings'].name).toBe('持倉頁（每日持倉快照讀取）')
  expect(items['page-events'].name).toBe('事件頁（每日自動事件快照讀取）')
  const summary = (file, latest, count) => ({
    latest,
    count,
    sha256: createHash('sha256')
      .update(fs.readFileSync(path.join(root, file)))
      .digest('hex')
      .slice(0, 12),
  })
  const expected = [
    [
      summary(first + '2026-12-12.json', '2026-12-12', 3),
      summary('store/portfolio-snapshots/portfolios__sample__snapshots__2026-12-11.json', '2026-12-11', 1),
    ],
    [summary('store/daily-events/latest.json', '2026-12-11', 1)],
    [
      summary('store/tracked-stocks__PRIVATE_MARKER__latest.json', '2026-12-13', 1),
      summary('store/tracked-stocks__sample__latest.json', '2026-12-10', 0),
    ],
  ]
  storePages.forEach((id, i) => {
    expect(items[id]).toEqual({
      id,
      name: expect.any(String),
      status: 'ok',
      latest: expected[i][0].latest,
      expected: null,
      detail: '',
      reads: expected[i],
    })
  })
})

it('reports only the store error code when production has no primary configured', () => {
  write('config/.env.local', 'PD_STORAGE_LOCAL_ONLY=0\n')
  const items = check()
  for (const id of storePages)
    expect(items[id]).toMatchObject({
      status: 'read_error',
      detail: 'STORAGE_PRIMARY_NOT_CONFIGURED',
    })
})

it('fails closed on missing configuration, absent snapshots and malformed payloads', () => {
  const key = 'store/portfolio-snapshots/portfolios__sample__snapshots__2026-12-11.json'
  fs.unlinkSync(path.join(root, key))
  write('store/tracked-stocks__sample__latest.json', { updatedAt: '2026-12-11', stocks: [null] })
  const partial = check()
  expect(partial['page-holdings'].status).not.toBe('ok')
  expect(partial['page-watchlist'].status).not.toBe('ok')
  expect(partial['page-events'].status).toBe('ok')
  write('store/daily-events/latest.json', { generatedAt: '2026-12-11' })
  expect(check()['page-events'].status).not.toBe('ok')
  fs.unlinkSync(path.join(root, 'config/.env.local'))
  const missing = check()
  for (const id of storePages) expect(missing[id].status).toBe('read_error')
})

it('prevents remote snapshot promotion and shadow metrics in the read-only child', () => {
  write('config/.env.local', [
    'STORAGE_PRIMARY_PORTFOLIO_HOLDINGS=local',
    'STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS=gcs',
    'STORAGE_PRIMARY_DAILY_EVENTS=local',
    'STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS=local',
    'STORAGE_SHADOW_WRITE_PORTFOLIO_SNAPSHOTS=true',
    'STORAGE_SHADOW_READ_DAILY_EVENTS=true',
    'GCS_BUCKET_PRIVATE=PRIVATE_MARKER',
    'GCS_BUCKET_PUBLIC=PRIVATE_MARKER',
  ].join('\n'))
  // Substitute only the remote transport. Exercise real hybrid-store promotion.
  const preload = `
    import { registerHooks } from 'node:module'
    registerHooks({
      load(url, context, next) {
        if (!url.endsWith('/gcs-storage.js')) return next(url, context)
        const source = 'export * from ' + JSON.stringify(url + '?original') +
          ';export const gcsListPrefix = (_, prefix) => ({ items: [{key: prefix + "2026-12-13.json"}] });' +
          'export const gcsRead = () => ({ body: Buffer.from(JSON.stringify({date:"2026-12-13"})) });'
        return { source, format: 'module', shortCircuit: true }
      },
    })
    if (process.send && process.permission?.has('fs.write', process.env.STORAGE_LOCAL_DATA_DIR) !== false)
      process.exit(8)
  `
  const before = digest()
  const items = check(now, undefined, script, 200, preload)
  expect(items['page-holdings']).toMatchObject({ status: 'ok', latest: '2026-12-13' })
  expect(digest()).toBe(before)
})

const servicePages = [
  'page-dashboard',
  'page-overview',
  'page-holdings',
  'news-live',
  'page-events',
  'page-watchlist',
  'page-trade',
  'page-log',
]

it.each(['missing', 'empty'])('reports healthy services with %s error logs', (state) => {
  if (state === 'empty') {
    write('logs/pd-api.err.log', '')
    write('logs/local-preview-3002.err.log', '')
  }
  const items = check(now, undefined, script, state === 'empty' ? 401 : 200)
  for (const id of [...servicePages, 'svc-api', 'svc-web']) expect(items[id].status, id).toBe('ok')
  expect(items['page-chips'].status).toBe('empty')
})

it('propagates API failures to dependent pages and checks web independently', () => {
  write('logs/pd-api.err.log', '[trade-audit] failed')
  write('logs/local-preview-3002.err.log', '{"event":"listening"}')
  const healthy = check(now, { ok: true, releasePath: process.cwd() }, script, 401)
  expect(healthy['svc-api'].status).toBe('ok')
  expect(healthy['page-log'].status).toBe('log_error')
  expect(healthy['page-dashboard'].status).toBe('ok')
  const offline = check(now, { ok: false }, script, 0)
  const wrong = check(
    now,
    { ok: true, releasePath: '/PRIVATE_MARKER', apiRoot: path.resolve('api') },
    script,
    503
  )
  for (const id of ['svc-api', ...servicePages]) {
    expect(offline[id].status, id).toBe('empty')
    expect(wrong[id].status, id).toBe('stale')
  }
  expect(offline['svc-web'].status).toBe('empty')
  expect(wrong['svc-web'].status).toBe('empty')
  expect(check(now, { ok: false })['svc-web'].status).toBe('ok')
})

it('holds the prior TDCC week until Saturday evening in Taipei', () => {
  write('data/tdcc-large-holder/tdcc-large-holder-snapshot.json', {
    updatedAt: '2026-12-06',
    snapshots: [{ asOf: '2026-12-04' }],
  })
  for (const time of ['08:00', '22:59']) {
    expect(check('2026-12-12T' + time + ':00+08:00').tdcc).toMatchObject({
      expected: '2026-12-05',
      status: 'ok',
    })
  }
  expect(check('2026-12-12T23:00:00+08:00').tdcc).toMatchObject({
    expected: '2026-12-12',
    status: 'stale',
  })
})

it('ignores future days before selecting the latest file, field, row or report', () => {
  for (const date of ['2026-12-01', '2026-12-15']) {
    write('data/chips-snapshot/' + date + '.json', {})
    write('data/corporate-actions/market/' + date + '/index.json', {})
    write('data/valuation/' + date + '.json', { computedAt: date })
  }
  write('data/analysis-history-index.json', {
    reports: [{ expectedMarketDate: '2026-12-15' }, { expectedMarketDate: '2026-12-01' }],
  })
  write('data/news-feed/latest.json', { collectedAt: '2026-12-14T16:00:00Z' })
  write('.tmp/server-health/latest.md', 'report', '2026-12-15')
  const items = check()
  for (const id of ['page-chips', 'corporate-actions', 'valuation', 'page-daily']) {
    expect(items[id], id).toMatchObject({ latest: '2026-12-01', status: 'stale' })
  }
  expect(items['page-news'].latest).toBeNull()
  expect(items['ops-health'].latest).toBeNull()
})

it('ignores info with matching tags and retains failures across same-PID warnings', () => {
  write('data/close-price/2026-12-11.json', {})
  write('data/analyst-reports/a.json', { fetchedAt: '2026-12-11' })
  write('data/snapshot/morning-note/2026-12-11.json', {})
  write(
    'logs/pd-api.err.log',
    `(node:2) warning
[close-price] failed
(node:2) [DEP0040] warning
[morning-note] info cache filled
[analyst-reports] warning: using cache`
  )
  const items = check()
  expect(items['morning-note'].status).toBe('ok')
  expect(items['analyst-reports'].status).toBe('ok')
  expect(items['close-price'].status).toBe('log_error')
})

it('uses API startup to exclude untimed entries but retains dated errors from the past week', () => {
  write(
    'logs/pd-api.err.log',
    `[trade-audit] failed
2026-12-12T09:00:00+08:00 [twse] failed`,
    '2026-12-12T10:00:00+08:00'
  )
  const items = check(now, {
    ok: true,
    releasePath: process.cwd(),
    apiRoot: path.resolve('api'),
    startedAt: '2026-12-13T08:00:00+08:00',
  })
  expect(items['page-log'].status).toBe('ok')
  expect(items['page-holdings'].status).toBe('log_error')
})

it('runs read-only from / with minimal env, checks every item and prioritizes empty > stale > log_error', () => {
  write('data/chips-snapshot/2026-11-27.json', {})
  write('data/chips-snapshot/2026-12-11.json', '')
  write('data/close-price/2026-12-11.json', {})
  write('data/news-feed/latest.json', { collectedAt: '2026-12-10T17:30:00Z' })
  write('data/valuation/PRIVATE_MARKER.json', 'broken')
  write('data/analysis-history-index.json', {
    reports: [{ expectedMarketDate: '2026-12-11' }, { expectedMarketDate: '2026-11-29' }],
  })
  write('data/target-prices/a.json', { collectedAt: '2026-12-11' })
  write('data/target-prices/b.json', { collectedAt: '2026-10-01' })
  write('data/analyst-reports/a.json', { fetchedAt: '2026-12-11' })
  write('data/daily-events/latest.json', { generatedAt: '2026-12-11' })
  write('data/finmind-health/finmind-tier-health.json', { updatedAt: '2026-12-13' })
  write('data/tracked-stocks__PRIVATE_MARKER__latest.json', { updatedAt: '2024-01-03' })
  write('data/telemetry-events.json', { entries: [{ receivedAt: '2024-01-02' }] })
  write('data/tdcc-large-holder/tdcc-large-holder-snapshot.json', {
    updatedAt: '2026-12-13',
    snapshots: [{ asOf: '2026-12-11' }, { asOf: '2026-12-04' }],
  })
  for (const dir of ['holdings-evidence/portfolios/a', 'snapshot/morning-note'])
    write('data/' + dir + '/2026-12-11.json', {})
  for (const dir of [
    'portfolio-snapshots/a',
    'holdings-price-index-shadow/a',
    'benchmark-verify',
    'benchmark-snapshots',
  ])
    write('data/' + dir + '/2026-12-13.json', {})
  write('data/corporate-actions/market/2026-12-11/index.json', {})
  write('.tmp/server-health/latest.md', 'healthy', '2026-12-13')
  write(
    'logs/pd-api.err.log',
    `[chips-overview] exact snapshot read failed PRIVATE_MARKER
[valuation] failed
[close-price] failed
[target-prices] failed for PRIVATE_MARKER: Could not load the default credentials
    at PRIVATE_MARKER`
  )
  const before = digest()
  const items = check()
  expect(digest()).toBe(before)
  expect(items['page-chips']).toMatchObject({
    latest: '2026-11-27',
    expected: '2026-12-11',
    status: 'stale',
  })
  expect(items.valuation.status).toBe('empty')
  expect(items['target-prices']).toMatchObject({ status: 'log_error', latest: '2026-12-11' })
  expect(items['close-price'].status).toBe('log_error')
  expect(items['page-news'].latest).toBe('2026-12-11')
  expect(items.tdcc.detail).toContain('2026-12-11')
  for (const id of [
    'svc-api',
    'page-news',
    'page-daily',
    'tracked-stocks',
    'telemetry',
    'tdcc',
    'analyst-reports',
    'finmind-health',
    'daily-events',
    'morning-note',
    'holdings-evidence',
    'portfolio-snapshots',
    'hpi',
    'benchmark',
    'ops-health',
    'corporate-actions',
    'podcast-snapshot',
  ])
    expect(items[id].status, id).toBe('ok')
})

it('uses Taipei cutoffs, the weekend, annual holidays and the Saturday TDCC schedule', () => {
  const before = check('2026-12-14T14:59:59Z')
  expect(before['page-chips'].expected).toBe('2026-12-11')
  expect(before['page-daily'].expected).toBe('2026-12-14')
  expect(before.tdcc.expected).toBe('2026-12-12')
  expect(check('2026-12-14T15:00:00Z')['page-chips'].expected).toBe('2026-12-14')
  const holiday = check('2026-12-26T08:00:00+08:00')
  expect(holiday['close-price'].expected).toBe('2026-12-24')
  expect(holiday.valuation.expected).toBe('2026-12-26')
  expect(check('2026-12-14T06:59:59+08:00').valuation.expected).toBe('2026-12-13')
})

it('counts tagged events once, checks timestamps and log mtime, and forgets earlier untimed processes', () => {
  write('data/chips-snapshot/2026-12-11.json', {})
  write('data/news-feed/latest.json', { collectedAt: '2026-12-11' })
  write(
    'logs/pd-api.err.log',
    `[news-feed] failed
(node:2) [DEP0040] warning
2026-12-01T00:00:00Z [news-feed] failed
    at [news-feed] failed
[chips-overview] probe
Error: Could not load the default credentials
[unknown] Could not load the default credentials
[2026-12-11T00:00:00Z] [chips-overview] read failed
Error: Could not load the default credentials`
  )
  write(
    'logs/local-preview-3002.err.log',
    JSON.stringify({ at: '2026-12-13T08:00:00Z', event: 'proxy-error' })
  )
  const items = check()
  expect(items['page-news'].status).toBe('ok')
  expect(items['page-chips'].status).toBe('log_error')
  expect(items['page-chips'].detail).toContain('2 次')
  expect(items['svc-web'].status).toBe('log_error')
  write('logs/pd-api.err.log', '[chips-overview] failed', '2026-12-06')
  expect(check()['page-chips'].status).toBe('ok')
})

it('does not hide a stale or missing dataset behind a fresh one', () => {
  for (const dataset of ['price', 'institutional', 'margin', 'valuation'])
    write('data/finmind-cache/day/' + dataset + '/x/2026-12-11.json', {})
  expect(check()['finmind-day-cache'].status).toBe('empty')
  write('data/finmind-cache/day/shareholding/x/2026-12-10.json', {})
  expect(check()['finmind-day-cache']).toMatchObject({ latest: '2026-12-10', status: 'stale' })
})

it('fails a bad invocation, but reports a wrong API release and missing data with exit zero', () => {
  expect(run('not-a-date').status).not.toBe(0)
  expect(check(now, { ok: true, apiRoot: '/PRIVATE_MARKER/api' })['svc-api'].status).toBe('stale')
  expect(check(now, { ok: false })['svc-api'].status).toBe('empty')
})

it('runs from a current symlink to a packaged release without installed dependencies', () => {
  write('dist/index.html', '<title>test</title>')
  const { releaseDir } = buildRelease({
    sourceRoot: process.cwd(),
    outRoot: path.join(root, 'releases'),
    sha: 'a'.repeat(40),
    dist: path.join(root, 'dist'),
    skipBuild: true,
    skipInstall: true,
    noPrivateOverlay: true,
    allowDirty: true,
  })
  const current = path.join(root, 'current')
  fs.symlinkSync(releaseDir, current)
  const health = { ok: true, apiRoot: path.join(fs.realpathSync(releaseDir), 'api') }
  const items = check(now, health, path.join(current, 'scripts/prod-check.mjs'))
  expect(items['svc-api'].status).toBe('ok')
  expect(items['page-chips'].status).toBe('empty')
})

it('reads the stored telemetry array and associates API errors only with their tagged item', () => {
  write('data/telemetry-events.json', [{ receivedAt: '2026-12-02' }, { receivedAt: '2026-12-03' }])
  write('data/tracked-stocks__sample__latest.json', { updatedAt: '2026-07-01' })
  write('data/valuation/a.json', { computedAt: '2026-12-13' })
  write(
    'logs/pd-api.err.log',
    `[api/telemetry] rejected reason=PRIVATE_MARKER
[api/tracked-stocks] sync failed
[valuation] normal
(Use node --trace-deprecation to find the source of this warning)`
  )
  const items = check()
  expect(items.telemetry).toMatchObject({
    latest: '2026-12-03',
    expected: null,
    status: 'log_error',
  })
  expect(items['tracked-stocks'].status).toBe('log_error')
  expect(items.valuation.status).toBe('ok')
})

it('ignores backups, invalid dates, symlinks and empty reports', () => {
  write('data/chips-snapshot/backup-2026-12-11.json', {})
  write('data/chips-snapshot/2026-12-32.json', {})
  write('data/chips-snapshot/2026-12-11.json.tombstone', {})
  write('data/close-price/2026-12-11.json', {})
  fs.symlinkSync(
    '../close-price/2026-12-11.json',
    path.join(root, 'data/chips-snapshot/2026-12-11.json')
  )
  write('.tmp/server-health/latest.md', '')
  const items = check()
  expect(items['page-chips'].status).toBe('empty')
  expect(items['ops-health'].status).toBe('empty')
})
