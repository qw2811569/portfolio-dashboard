// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { resolveDegradedFreshness } from '../../src/lib/freshness.js'
import { completeFixture } from '../fixtures/chips-complete-day.js'
import { buildRelease } from '../../scripts/build-pd-release.mjs'
import { schedule } from '../../scripts/cron/schedule.mjs'

const script = path.resolve('scripts/prod-check.mjs')
const now = '2026-12-14T01:00:00+08:00'
const validMorningNote = (marketDate) => ({
  marketDate,
  status: 'fresh',
  portfolios: {
    me: {
      format: 'fixed-blocks',
      staleStatus: 'fresh',
      blocks: [{ id: 'summary', type: 'summary', text: '1/1 檔有報價。' }],
    },
  },
})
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
// Removing the 21k-file synthetic tree on a busy disk can exceed Vitest's 10s hook limit.
afterEach(() => fs.rmSync(root, { recursive: true, force: true }), 120000)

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

it.each([
  ['2026-12-06', '2026-12-06', 'ok'],
  ['2026-12-05', '2026-12-05', 'stale'],
  ['2026-12-20', '2026-12-05', 'stale'],
  ['2026-12-05', '2026-12-06', 'stale'],
])('TDCC updated %s with data as of %s is %s at the weekly age limit', (updatedAt, asOf, status) => {
  const at = '2026-12-20T23:59:59+08:00'
  const { action } = resolveDegradedFreshness({
    storeType: 'weekly',
    payload: { asOf },
    sidecar: { updatedAt },
    now: at,
  })
  expect(action).toBe(status === 'stale' ? 'reject' : 'serve')
  write('data/tdcc-large-holder/tdcc-large-holder-snapshot.json', {
    updatedAt,
    snapshots: [{ asOf }],
  })
  expect(check(at).tdcc).toMatchObject({
    expected: null,
    latest: updatedAt,
    status,
  })
})

it('reads ops-health from the local job output, ignoring the VM report', () => {
  write('.tmp/server-health/latest.md', 'old', '2026-12-01')
  write('data/server-health/latest.md', 'fresh', '2026-12-13')
  expect(check()['ops-health']).toMatchObject({ latest: '2026-12-13', status: 'ok' })
})

it('uses the confirmed market day for page-daily ahead of the legacy field', () => {
  write('data/analysis-history-index.json', {
    reports: [
      {
        expectedMarketDate: '2026-12-01',
        finmindConfirmation: { expectedMarketDate: '2026-12-11' },
      },
      { finmindConfirmation: { expectedMarketDate: '2026-12-15' } },
    ],
  })
  expect(check()['page-daily']).toMatchObject({ latest: '2026-12-11', status: 'ok' })
})

it('accepts fixed-format closing reports for page-daily, ignores failed/diagnostic, and skips holidays', () => {
  write('data/analysis-history-index.json', {
    reports: [
      {
        reportFormat: 'fixed',
        fixedMarketNote: { dataDate: '2026-12-11' },
        analysisStatus: 'succeeded',
      },
      {
        reportFormat: 'fixed',
        fixedMarketNote: { dataDate: '2026-12-15' },
        analysisStatus: 'failed',
        _diagnosticOnly: true,
      },
    ],
  })
  expect(check()['page-daily']).toMatchObject({ latest: '2026-12-11', status: 'ok' })

  write('data/analysis-history-index.json', {
    reports: [
      {
        reportFormat: 'fixed',
        fixedMarketNote: { dataDate: '2026-12-10' },
        analysisStatus: 'succeeded',
      },
    ],
  })
  expect(check()['page-daily']).toMatchObject({ latest: '2026-12-10', status: 'stale' })

  write('data/analysis-history-index.json', {
    reports: [
      {
        reportFormat: 'fixed',
        fixedMarketNote: { dataDate: '2026-12-24' },
        analysisStatus: 'succeeded',
      },
    ],
  })
  expect(check('2026-12-25T23:00:00+08:00')['page-daily']).toMatchObject({
    expected: '2026-12-24',
    latest: '2026-12-24',
    status: 'ok',
  })

  write('data/analysis-history-index.json', {
    reports: [
      {
        reportFormat: 'fixed',
        fixedMarketNote: { dataDate: '2026-12-31' },
        analysisStatus: 'succeeded',
      },
    ],
  })
  expect(check('2027-01-01T23:00:00+08:00')['page-daily']).toMatchObject({
    expected: '2026-12-31',
    latest: '2026-12-31',
    status: 'ok',
  })

  // Stuck at t0-preliminary after 23:10 -> stale with explicit message
  write('data/analysis-history-index.json', {
    reports: [
      {
        reportFormat: 'fixed',
        fixedMarketNote: { dataDate: '2026-12-24' },
        analysisStage: 't0-preliminary',
        analysisStatus: 'partial',
      },
    ],
  })
  expect(check('2026-12-24T23:05:00+08:00')['page-daily']).toMatchObject({
    latest: '2026-12-24',
    status: 'ok',
  })
  expect(check('2026-12-24T23:15:00+08:00')['page-daily']).toMatchObject({
    latest: '2026-12-24',
    status: 'stale',
    detail: '收盤分析停在收盤版，22:55 沒有補成確認版',
  })
  expect(check('2026-12-25T23:30:00+08:00')['page-daily']).toMatchObject({
    latest: '2026-12-24',
    status: 'stale',
    detail: '收盤分析停在收盤版，22:55 沒有補成確認版',
  })

  // Stuck with dataCoverage counts -> report exact close/chips counts
  write('data/analysis-history-index.json', {
    reports: [
      {
        reportFormat: 'fixed',
        fixedMarketNote: { dataDate: '2026-12-24' },
        analysisStage: 't0-preliminary',
        analysisStatus: 'partial',
        dataCoverage: {
          closeCoveredCount: 17,
          closeExpectedCount: 17,
          chipsCoveredCount: 15,
          chipsExpectedCount: 16,
        },
      },
    ],
  })
  expect(check('2026-12-24T23:15:00+08:00')['page-daily']).toMatchObject({
    latest: '2026-12-24',
    status: 'stale',
    detail: '收盤分析停在收盤版（收盤 17/17 檔、籌碼 15/16 檔），22:55 沒有補成確認版',
  })
})

it('reads hpi only from current canonical heads, even with a newer retired observation', () => {
  const base = 'data/holdings-price-index/portfolios/'
  write(base + 'x/generations/retired/observations/2026-12-11.json', {})
  expect(check().hpi.status).toBe('empty')
  write(base + 'x/heads/current.json', { latestObservationDate: '2026-12-10' })
  write(base + 'y/heads/current.json', { latestObservationDate: '2026-12-15' })
  expect(check().hpi).toMatchObject({ latest: '2026-12-10', status: 'stale' })
  write(base + 'y/heads/current.json', { latestObservationDate: '2026-12-11' })
  for (const at of [now, '2026-12-16T00:04:59+08:00']) {
    expect(check(at).hpi).toMatchObject({
      latest: '2026-12-11',
      expected: '2026-12-11',
      status: 'ok',
    })
  }
  expect(check('2026-12-16T00:05:00+08:00').hpi).toMatchObject({
    expected: '2026-12-14',
    status: 'stale',
  })
})

it('Q-T5: hpi expected date is the trading day before due(holdings-price-index)', () => {
  write('data/holdings-price-index/portfolios/a/heads/current.json', {
    latestObservationDate: '2026-12-31',
  })
  expect(check('2027-01-05T10:00:00+08:00').hpi).toMatchObject({
    latest: '2026-12-31',
    expected: '2026-12-31',
    status: 'ok',
  })
  expect(check('2027-01-06T00:04:00+08:00').hpi).toMatchObject({
    latest: '2026-12-31',
    expected: '2026-12-31',
    status: 'ok',
  })
  expect(check('2027-01-06T00:06:00+08:00').hpi).toMatchObject({
    latest: '2026-12-31',
    expected: '2027-01-04',
    status: 'stale',
  })
})

function webLog(...records) {
  write('logs/local-preview-3002.err.log', records.map((row) => JSON.stringify(row)).join('\n'))
}

it('discounts proxy resets only around switches between releases over seven days', () => {
  const listening = (at, sha) => ({
    event: 'listening',
    at,
    root: path.join(root, 'releases', sha.repeat(40), 'dist'),
  })
  const reset = (at) => ({ event: 'proxy-error', at, code: 'ECONNRESET' })
  const events = [
    listening('2026-12-01T00:00:00Z', 'a'),
    reset('2026-12-10T12:00:00Z'),
    listening('2026-12-10T12:00:30Z', 'b'),
    { event: 'proxy-error', at: '2026-12-10T12:00:39Z', code: 'ECONNREFUSED' },
    reset('2026-12-12T12:00:00Z'),
    listening('2026-12-12T12:00:01Z', 'c'),
  ]
  webLog(...events)
  expect(check()['svc-web'].status).toBe('ok')
  webLog(...events, { event: 'proxy-error', at: '2026-12-12T12:00:42Z', code: 'ECONNREFUSED' })
  expect(check()['svc-web'].status).toBe('log_error')
  webLog(...events, reset('2026-12-12T13:00:00Z'), listening('2026-12-12T13:00:01Z', 'c'))
  expect(check()['svc-web']).toMatchObject({
    status: 'log_error',
    detail: expect.stringContaining('1 次'),
  })
})

it('keeps a proxy reset outside the switch window even after 24 hours', () => {
  const release = 'releases/' + 'a'.repeat(40)
  write(release + '/dist/release-manifest.json', { targetSha: 'a'.repeat(40) })
  const current = path.join(root, 'current')
  fs.symlinkSync(release, current)
  const switchTime = new Date('2026-12-11T12:00:00Z')
  fs.lutimesSync(current, switchTime, switchTime)
  const reset = { event: 'proxy-error', code: 'ECONNRESET', at: '2026-12-11T12:00:00.300Z' }
  webLog({ ...reset, at: '2026-12-11T12:02:00Z' })
  expect(check()['svc-web'].status).toBe('log_error')
  const refused = { ...reset, code: 'ECONNREFUSED', at: '2026-12-11T12:00:39Z' }
  webLog(reset, refused)
  expect(check()['svc-web'].status).toBe('ok')
  webLog({ ...refused, at: '2026-12-11T12:00:41Z' })
  expect(check()['svc-web'].status).toBe('log_error')
  webLog(reset, { ...reset, code: 'EPROTO' }, { ...reset, at: undefined })
  expect(check()['svc-web']).toMatchObject({
    status: 'log_error',
    detail: expect.stringContaining('2 次'),
  })
})

it('reports a fully backfilled chips day without claiming the skipped gate ran', () => {
  const date = '2026-12-18'
  const gate = { targetDate: date, ran: false, status: 'live', skipReason: 'no_today_snapshot' }
  const codes = ['9998', '9999']
  const snapshot = {
    date,
    meta: { localCollection: 'clean', coreUniverseCodes: codes },
    holdings: Object.fromEntries(
      codes.map((code) => [code, completeFixture({ code, inst: 1, margin: 2 }, date)])
    ),
  }
  const clock = `const Native = Date
    globalThis.Date = class extends Native {
      constructor(...args) { super(...(args.length ? args : ['2026-12-19T02:00:00+08:00'])) }
    }
    globalThis.fetch = () => process.exit(9)`
  write('data/close-price/' + date + '.json', { date })
  write('data/snapshot/daily-manifest/' + date + '.json', { snapshotDate: date })
  write('data/analysis-history-index.json', {
    reports: [{ finmindConfirmation: { expectedMarketDate: date }, analysisStatus: 'succeeded' }],
  })
  write('data/snapshot/morning-note/' + date + '.json', validMorningNote(date))
  write('data/news-feed/latest.json', { collectedAt: date })
  write('data/daily-events/latest.json', { generatedAt: date, stockCodes: ['9999'] })
  write('data/finmind-health/finmind-tier-health.json', { updatedAt: date })
  for (const dataset of warmKeys)
    write('data/last-success-warm-finmind-' + dataset + '.json', { lastSuccessAt: date + 'T12:00:00Z' })
  function chips() {
    const { status, stderr } = spawnSync(
      process.execPath,
      [
        '--import',
        'data:text/javascript,' + encodeURIComponent(clock),
        'scripts/cron/run-cron.mjs',
        'server-health',
      ],
      {
        env: {
          HOME: root,
          PD_STORAGE_LOCAL_ONLY: '1',
          STORAGE_LOCAL_DATA_DIR: path.join(root, 'data'),
        },
        encoding: 'utf8',
        timeout: 6000,
      }
    )
    expect([0, 3], stderr).toContain(status)
    const file = path.join(root, 'data/server-health/2026-12-19.json')
    const report = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(
      report.checks.filter((item) => item.id !== 'chips').every((item) => item.status === 'pass')
    ).toBe(true)
    return { exit: status, ...report.checks.find((item) => item.id === 'chips') }
  }
  write('data/chips-correctness/latest.json', gate)
  write('data/chips-snapshot/' + date + '.json', {
    ...snapshot,
    holdings: { 9998: snapshot.holdings['9998'] },
  })
  expect(chips().status).toBe('fail')
  write('data/chips-snapshot/' + date + '.json', snapshot)
  for (const failed of [
    { ...gate, ran: true, status: 'degraded' },
    { ...gate, skipReason: 'baseline_read_unavailable' },
    { ...gate, targetDate: '2026-12-17' },
  ]) {
    write('data/chips-correctness/latest.json', failed)
    expect(chips()).toMatchObject({ exit: 3, status: 'fail' })
  }
  write('data/chips-correctness/latest.json', gate)
  expect(chips()).toMatchObject({ exit: 0, status: 'warn', label: expect.stringContaining('已補') })
  expect(fs.readFileSync(path.join(root, 'data/server-health/latest.md'), 'utf8')).toContain(
    '[WARN] chips'
  )
  fs.unlinkSync(path.join(root, 'data/cron-runs/server-health/2026-12-19.json'))
  snapshot.meta.localCollection = 'degraded'
  write('data/chips-snapshot/' + date + '.json', snapshot)
  expect(chips()).toMatchObject({ exit: 0, status: 'warn', label: expect.stringContaining('收集降級') })
}, 30000)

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
  write('data/server-health/latest.md', 'report', '2026-12-15')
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
  write('data/snapshot/morning-note/2026-12-11.json', validMorningNote('2026-12-11'))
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

it('judges fixed-format morning notes by status, content, and freshness', () => {
  write('data/snapshot/morning-note/2026-12-11.json', {
    marketDate: '2026-12-11',
    status: 'fresh',
    portfolios: {
      me: {
        format: 'fixed-blocks',
        staleStatus: 'fresh',
        blocks: [{ id: 'summary', type: 'summary', text: '2/2 檔有報價。' }],
      },
    },
  })
  expect(check()['morning-note']).toMatchObject({ latest: '2026-12-11', status: 'ok' })

  write('data/snapshot/morning-note/2026-12-11.json', {
    marketDate: '2026-12-11',
    status: 'failed',
    portfolios: { me: { staleStatus: 'failed', blocks: [] } },
  })
  expect(check()['morning-note']).toMatchObject({ latest: '2026-12-11', status: 'empty' })

  write('data/snapshot/morning-note/2026-12-11.json', {})
  expect(check()['morning-note']).toMatchObject({ latest: '2026-12-11', status: 'empty' })

  write('data/snapshot/morning-note/2026-12-11.json', {
    marketDate: '2026-12-11',
    status: 'fresh',
  })
  expect(check()['morning-note']).toMatchObject({ latest: '2026-12-11', status: 'empty' })

  write('data/snapshot/morning-note/2026-12-11.json', {
    marketDate: '2026-12-11',
    status: 'fresh',
    portfolios: {
      me: { staleStatus: 'failed', blocks: [] },
      second: {
        format: 'fixed-blocks',
        staleStatus: 'fresh',
        blocks: [{ id: 'summary', type: 'summary', text: '1/1 檔有報價。' }],
      },
    },
  })
  expect(check()['morning-note']).toMatchObject({ latest: '2026-12-11', status: 'empty' })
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
  write('data/daily-events/latest.json', { generatedAt: '2026-12-11', stockCodes: ['9999'] })
  write('data/finmind-health/finmind-tier-health.json', { updatedAt: '2026-12-13' })
  write('data/tracked-stocks__PRIVATE_MARKER__latest.json', { updatedAt: '2024-01-03' })
  write('data/telemetry-events.json', { entries: [{ receivedAt: '2024-01-02' }] })
  write('data/tdcc-large-holder/tdcc-large-holder-snapshot.json', {
    updatedAt: '2026-12-13',
    snapshots: [{ asOf: '2026-12-11' }, { asOf: '2026-12-04' }],
  })
  write('data/holdings-evidence/portfolios/a/2026-12-11.json', {})
  write('data/snapshot/morning-note/2026-12-11.json', validMorningNote('2026-12-11'))
  for (const dir of ['portfolio-snapshots/a', 'benchmark-verify', 'benchmark-snapshots'])
    write('data/' + dir + '/2026-12-13.json', {})
  write('data/corporate-actions/market/2026-12-11/index.json', {})
  write('data/holdings-price-index/portfolios/a/heads/current.json', {
    latestObservationDate: '2026-12-11',
  })
  write('data/server-health/latest.md', 'healthy', '2026-12-13')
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

it('judges daily events by the roster and the fetches, not by a fresh file', () => {
  const saved = (value) => {
    write('data/daily-events/latest.json', { generatedAt: '2026-12-11', ...value })
    return check()['daily-events']
  }
  expect(saved({ stockCodes: [] })).toMatchObject({
    status: 'empty',
    latest: '2026-12-11',
    detail: '收集 0 檔，追蹤清單沒有讀到',
  })
  expect(
    saved({ stockCodes: ['9999'], stats: { finmindAttempted: 1, finmindFailed: 1 } })
  ).toMatchObject({ status: 'empty', detail: '個股新聞全數抓取失敗' })
  expect(
    saved({ stockCodes: ['9999'], stats: { finmindAttempted: 1, finmindFailed: 0 } })
  ).toMatchObject({ status: 'ok', detail: '' })
  expect(
    saved({
      stockCodes: ['9999'],
      stats: { finmindAttempted: 1, finmindFailed: 0 },
      sourceStatus: {
        'dgbas-calendar': { status: 'failed' },
        'mof-calendar': { status: 'failed' },
        'cbc-news': { status: 'ok' },
        'unknown-raw-key': { status: 'failed' },
      },
    })
  ).toMatchObject({ status: 'ok', detail: '部分來源沒抓到：主計總處、財政部' })
})

it('uses Taipei cutoffs, the weekend and annual holidays', () => {
  const before = check('2026-12-14T14:44:59Z')
  expect(before['page-chips'].expected).toBe('2026-12-11')
  expect(before['page-daily'].expected).toBe('2026-12-11')
  expect(check('2026-12-14T14:45:00Z')['page-chips'].expected).toBe('2026-12-14')
  const holiday = check('2026-12-26T08:15:00+08:00')
  expect(holiday['close-price'].expected).toBe('2026-12-24')
  expect(holiday.valuation.expected).toBe('2026-12-26')
  expect(check('2026-12-14T08:14:59+08:00').valuation.expected).toBe('2026-12-13')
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

const warmKeys = ['price', 'institutional', 'margin', 'valuation', 'shareholding']
const expectedDay = '2026-12-11'
// Start, limit and grace come from the schedule: a moved job must not break these cases.
function warmDue(dataset, offsetMs = 0) {
  const { time, limitMinutes } = schedule.find(({ job }) => job === 'warm-finmind-dataset@' + dataset)
  const start = Date.parse('2026-12-14T' + time + ':00+08:00')
  return new Date(start + (limitMinutes + 15) * 60000 + offsetMs).toISOString()
}
function cacheRow(dataset, code, date) {
  write(`data/finmind-cache/day/${dataset}/${code}/${date}.json`, {
    dataset, code, date, row: { date }, ts: Date.parse(date),
  })
}
function warmTree(skip, lastDay) {
  const stocks = ['ALPHA_TEST', 'BETA_TEST', 'PRIVATE_MARKER'].map(code => ({ code, name: code }))
  write('data/portfolios/active.json', { portfolioIds: ['one', 'two'] })
  write('data/tracked-stocks__one__latest.json', { stocks: stocks.slice(0, 2) })
  write('data/tracked-stocks__two__latest.json', { stocks: stocks.slice(1) })
  write('data/tracked-stocks__retired__latest.json', { stocks: [{ code: 'OLD', name: 'OLD' }] })
  for (const dataset of warmKeys) {
    for (const { code } of stocks) {
      const date = dataset === skip && code === 'PRIVATE_MARKER' ? lastDay : expectedDay
      if (date) cacheRow(dataset, code, date)
    }
  }
}

it('warm health catches one tracked stock fifteen trading days behind fresh peers', () => {
  warmTree('shareholding', '2026-11-20')
  const item = check()['finmind-day-cache']
  expect(item.status).toBe('stale')
  expect(item.detail).toMatch(/shareholding.*1 檔.*15 個交易日/)
  expect(item.detail).not.toMatch(/ALPHA_TEST|BETA_TEST/)
})

it('warm health flags one missing stock as soon as its dataset is due', () => {
  warmTree()
  for (const code of ['ALPHA_TEST', 'BETA_TEST']) cacheRow('price', code, '2026-12-14')
  expect(check(warmDue('price', -1000))['finmind-day-cache'].status).toBe('ok')
  expect(check(warmDue('price'))['finmind-day-cache']).toMatchObject({
    status: 'stale',
    detail: 'price 1 檔最多落後 1 個交易日',
  })
})

it('warm health flags all tracked stocks missing the latest day after the deadlines', () => {
  warmTree()
  const item = check(warmKeys.map(key => warmDue(key)).sort().at(-1))['finmind-day-cache']
  expect(item.status).toBe('stale')
  for (const dataset of warmKeys)
    expect(item.detail).toContain(dataset + ' 3 檔最多落後 1 個交易日')
})

it('warm health accepts a holiday weekend and refuses a null row as proof of freshness', () => {
  write('data/portfolios__active.json', { activePortfolioIds: ['one'] })
  write('data/tracked-stocks__one__latest.json', {
    stocks: [{ code: 'PRIVATE_MARKER', name: 'synthetic' }],
  })
  for (const dataset of warmKeys) cacheRow(dataset, 'PRIVATE_MARKER', '2026-12-24')
  for (const dataset of ['price', 'institutional', 'shareholding'])
    cacheRow(dataset, 'PRIVATE_MARKER', '2026-12-28')
  write('data/finmind-cache/day/valuation/PRIVATE_MARKER/2026-12-28.json', {
    date: '2026-12-28', code: 'PRIVATE_MARKER', dataset: 'valuation', row: null,
  })
  expect(check('2026-12-28T20:19:59+08:00')['finmind-day-cache'].status).toBe('ok')
  expect(check('2026-12-28T20:20:00+08:00')['finmind-day-cache']).toMatchObject({
    status: 'stale',
    detail: 'valuation 1 檔最多落後 1 個交易日',
  })
})

it('warm health skips a whole dataset only with evidence for every tracked stock', () => {
  const code = 'PRIVATE_MARKER'
  write('data/tracked-stocks__me__latest.json', { stocks: [{ code, name: 'synthetic' }] })
  for (const dataset of warmKeys.filter(key => key !== 'institutional'))
    cacheRow(dataset, code, expectedDay)
  const job = 'warm-finmind-dataset@institutional'
  write(`data/cron-runs/${job}/${expectedDay}.json`, {
    job, day: expectedDay, ok: true,
    confirmedEmptyEvidence: [{ code, reason: 'provider-reported-empty' }],
  })
  expect(check()['finmind-day-cache'].status).toBe('ok')
})

it('warm health counts missing files unless matching confirmed evidence covers this day', () => {
  warmTree('margin')
  const job = 'warm-finmind-dataset@margin'
  const receipt = { job, day: expectedDay, ok: true,
    confirmedEmptyEvidence: [{ code: 'PRIVATE_MARKER', reason: 'not-applicable' }] }
  const file = `data/cron-runs/${job}/${expectedDay}.json`
  write(file, { ...receipt, day: '2026-12-10' })
  expect(check()['finmind-day-cache'].status).toBe('stale')
  write(file, receipt)
  expect(check()['finmind-day-cache'].status).toBe('ok')
  write(file, { ...receipt, ok: false })
  expect(check()['finmind-day-cache'].status).toBe('stale')
})

function deferredLog(job, ...args) {
  // Sunday maintenance returns exit 3 before any worker runs.
  const preload = `
    const Native = Date
    globalThis.Date = class extends Native {
      constructor(...args) { super(...(args.length ? args : ['2026-12-13T02:00:00+08:00'])) }
    }
    globalThis.fetch = () => process.exit(9)`
  const { status, stderr } = spawnSync(
    process.execPath,
    ['--import', 'data:text/javascript,' + encodeURIComponent(preload),
      'scripts/cron/run-cron.mjs', job, ...args],
    {
      env: { HOME: root, PD_STORAGE_LOCAL_ONLY: '1', STORAGE_LOCAL_DATA_DIR: path.join(root, 'data') },
      encoding: 'utf8',
      timeout: 6000,
    }
  )
  expect(status, stderr).toBe(3)
  expect(stderr).toContain(`[cron:${job}] daily job: incomplete or deferred`)
  return stderr
}

it('warm health attributes exit 3 only to the tagged job and ignores old untagged lines', () => {
  warmTree()
  write('data/server-health/latest.md', 'report', '2026-12-13')
  write('data/valuation/sample.json', { computedAt: '2026-12-13' })
  write('logs/cron-compute-valuations.err.log', [
    'daily job: incomplete or deferred',
    deferredLog('compute-valuations'),
  ].join('\n'))
  write('logs/cron-server-health.err.log', '[cron:server-health] daily job: incomplete or deferred')
  write('logs/cron-deep-scan.err.log', '[cron:deep-scan] daily job: incomplete or deferred')
  const other = check()
  expect(other.valuation.status).toBe('log_error')
  expect(other['ops-health'].status).toBe('ok')
  expect(other['finmind-day-cache'].status).toBe('ok')
  fs.unlinkSync(path.join(root, 'logs/cron-compute-valuations.err.log'))
  write('logs/cron-warm-finmind-dataset-price.err.log', deferredLog('warm-finmind-dataset@price', '--date', expectedDay))
  const warm = check()
  expect(warm['finmind-day-cache'].status).toBe('log_error')
  expect(warm.valuation.status).toBe('ok')
  expect(warm['ops-health'].status).toBe('ok')
  write('logs/cron-server-health.err.log', '[cron:server-health] daily job: worker or storage failed')
  expect(check()['ops-health'].status).toBe('log_error')
})

it('reads cron-*.err.log per job and ignores cron:* lines in pd-api.err.log', () => {
  warmTree()
  write('data/valuation/sample.json', { computedAt: '2026-12-13' })
  write('logs/pd-api.err.log', '[cron:compute-valuations] daily job: worker or storage failed')
  expect(check().valuation.status).toBe('ok')
  write(
    'logs/cron-compute-valuations.err.log',
    '2026-12-13T07:16:00+08:00 [cron:compute-valuations] daily job: worker or storage failed'
  )
  write(
    'logs/cron-warm-finmind-dataset-price.err.log',
    '2026-12-13T17:50:00+08:00 [cron:warm-finmind-dataset@price] daily job: incomplete or deferred'
  )
  const items = check()
  expect(items.valuation.status).toBe('log_error')
  expect(items['finmind-day-cache'].status).toBe('log_error')
})

it('reads only the latest run segment of each cron-*.err.log', () => {
  warmTree()
  write('data/valuation/sample.json', { computedAt: '2026-12-13' })
  write('data/server-health/latest.md', 'report', '2026-12-13')
  write(
    'logs/cron-compute-valuations.err.log',
    [
      '2026-12-11T07:16:00+08:00 [cron:compute-valuations] daily job: worker or storage failed',
      '2026-12-12T07:15:05+08:00 compute-valuations warn DeprecationWarning DEP0040',
    ].join('\n')
  )
  write('data/cron-runs/compute-valuations/2026-12-12.json', {
    job: 'compute-valuations',
    day: '2026-12-12',
    ok: true,
    finishedAt: '2026-12-12T07:16:00+08:00',
  })
  write(
    'logs/cron-warm-finmind-dataset-price.err.log',
    [
      '2026-12-11T17:50:00+08:00 [cron:warm-finmind-dataset@price] daily job: incomplete or deferred',
      '2026-12-12T17:50:00+08:00 [cron:warm-finmind-dataset@price] daily job: incomplete or deferred',
    ].join('\n')
  )
  write(
    'logs/cron-server-health.err.log',
    [
      '2026-12-11T02:01:00+08:00 [cron:server-health] daily job: worker or storage failed',
      '2026-12-12T02:01:00+08:00 [cron:server-health] daily job: incomplete or deferred',
    ].join('\n')
  )
  const items = check()
  expect(items.valuation.status).toBe('ok')
  expect(items['ops-health'].status).toBe('ok')
  expect(items['finmind-day-cache'].status).toBe('log_error')
  expect(items['finmind-day-cache'].detail).toContain('1 次')
})

it('retains prior cron failure when a later run is busy or exits without completing', () => {
  write('data/valuation/sample.json', { computedAt: '2026-12-13' })
  write('data/snapshot/morning-note/2026-12-11.json', validMorningNote('2026-12-11'))
  write(
    'logs/cron-compute-valuations.err.log',
    [
      '2026-12-11T07:16:00+08:00 [cron:compute-valuations] daily job: worker or storage failed',
      '2026-12-12T07:15:02+08:00 [cron:compute-valuations] daily job: busy',
    ].join('\n')
  )
  write(
    'logs/cron-morning-note.err.log',
    [
      '2026-12-11T08:31:00+08:00 [cron:morning-note] daily job: worker or storage failed',
      '2026-12-12T08:30:05+08:00 morning-note warn DeprecationWarning DEP0040',
    ].join('\n')
  )
  const items = check()
  expect(items.valuation.status).toBe('log_error')
  expect(items['morning-note'].status).toBe('log_error')
})

it('clears an old cron error when a newer run completed silently', () => {
  write('data/valuation/sample.json', { computedAt: '2026-12-13' })
  write('data/snapshot/morning-note/2026-12-11.json', validMorningNote('2026-12-11'))
  write(
    'logs/cron-compute-valuations.err.log',
    '2026-12-11T07:16:00+08:00 [cron:compute-valuations] daily job: worker or storage failed\n'
  )
  write('data/cron-runs/compute-valuations/2026-12-12.json', {
    job: 'compute-valuations',
    day: '2026-12-12',
    ok: true,
    finishedAt: '2026-12-12T07:18:00+08:00',
  })
  write(
    'logs/cron-morning-note.err.log',
    '2026-12-11T08:31:00+08:00 [cron:morning-note] daily job: worker or storage failed\n',
    '2026-12-11T08:31:00+08:00'
  )
  write(
    'logs/cron-morning-note.out.log',
    'morning-note 2026-12-12 completed\n',
    '2026-12-12T08:32:00+08:00'
  )
  const cleared = check()
  expect(cleared.valuation.status).toBe('ok')
  expect(cleared['morning-note'].status).toBe('ok')

  write(
    'logs/cron-compute-valuations.err.log',
    [
      '2026-12-11T07:16:00+08:00 [cron:compute-valuations] daily job: worker or storage failed',
      '2026-12-13T07:16:00+08:00 [cron:compute-valuations] daily job: worker or storage failed',
    ].join('\n')
  )
  expect(check().valuation.status).toBe('log_error')
})

it('counts untagged daily job failures in cron-*.err.log while keeping audit exit 3 non-failing and ignoring foreign tags', () => {
  warmTree()
  write('data/valuation/sample.json', { computedAt: '2026-12-13' })
  write('data/server-health/latest.md', 'report', '2026-12-13')
  write('data/snapshot/morning-note/2026-12-11.json', validMorningNote('2026-12-11'))
  write(
    'logs/cron-compute-valuations.err.log',
    '2026-12-13T07:16:00+08:00 daily job: worker or storage failed\n'
  )
  write(
    'logs/cron-warm-finmind-dataset-price.err.log',
    '2026-12-13T17:50:00+08:00 daily job: incomplete or deferred\n'
  )
  write(
    'logs/cron-server-health.err.log',
    [
      '2026-12-11T02:01:00+08:00 daily job: worker or storage failed',
      '2026-12-12T02:01:00+08:00 daily job: incomplete or deferred',
    ].join('\n')
  )
  write(
    'logs/cron-morning-note.err.log',
    '2026-12-13T08:31:00+08:00 [cron:other-job] daily job: worker or storage failed\n'
  )
  write('logs/pd-api.err.log', 'daily job: worker or storage failed\n')
  const items = check()
  expect(items.valuation.status).toBe('log_error')
  expect(items['finmind-day-cache'].status).toBe('log_error')
  expect(items['ops-health'].status).toBe('ok')
  expect(items['morning-note'].status).toBe('ok')
})

it('does not let an older-day backfill completion in cron-*.out.log clear a newer failure', () => {
  write('data/snapshot/morning-note/2026-12-11.json', validMorningNote('2026-12-11'))
  write(
    'logs/cron-morning-note.err.log',
    '2026-12-13T08:31:00+08:00 [cron:morning-note] daily job: worker or storage failed\n',
    '2026-12-13T08:31:00+08:00'
  )
  write(
    'logs/cron-morning-note.out.log',
    'morning-note 2026-12-08 completed\n',
    '2026-12-13T09:00:00+08:00'
  )
  expect(check()['morning-note'].status).toBe('log_error')
  write(
    'logs/cron-morning-note.out.log',
    'morning-note 2026-12-13 completed\n',
    '2026-12-13T09:05:00+08:00'
  )
  expect(check()['morning-note'].status).toBe('ok')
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
  write('data/server-health/latest.md', '')
  const items = check()
  expect(items['page-chips'].status).toBe('empty')
  expect(items['ops-health'].status).toBe('empty')
})

// Count actual entries returned, metadata lookups and file reads, including the
// permission child. Only the test parent writes the counters, outside stdout.
const measureIO = `
  import fs from 'node:fs'
  import cp from 'node:child_process'
  import { syncBuiltinESMExports } from 'node:module'
  const home = process.env.HOME
  const rows = {}
  function measure(name, file) {
    if (typeof file !== 'string' || !file.startsWith(home + '/')) return
    const [dir, part] = file.slice(home.length + 1).split('/')
    const key = process.send ? 'stores' : dir === 'data' ? part || 'root' : dir === 'logs' ? part : dir
    const row = rows[key] ??= { entries: 0, stats: 0, reads: 0, start: performance.now() }
    if (name.includes('stat')) row.stats++
    if (name.includes('readFile') || name === 'createReadStream') row.reads++
    return value => {
      if (name.startsWith('readdir')) row.entries += value?.length ?? 0
      row.ms = +(performance.now() - row.start).toFixed(3)
    }
  }
  for (const name of ['readdirSync', 'lstatSync', 'statSync', 'readFileSync', 'createReadStream']) {
    const original = fs[name]
    fs[name] = (...args) => {
      const record = measure(name, args[0])
      const result = original(...args)
      if (name === 'createReadStream') result.on('end', () => record?.(result))
      else record?.(result)
      return result
    }
  }
  for (const name of ['readdir', 'lstat', 'stat', 'readFile']) {
    const original = fs.promises[name]
    fs.promises[name] = async (...args) => {
      const record = measure(name, args[0])
      let result
      try { return result = await original(...args) } finally { record?.(result) }
    }
  }
  if (process.send) {
    const send = process.send.bind(process)
    process.send = (message, cb) => send({ ...message, io: rows.stores }, cb)
  } else {
    queueMicrotask(() => {
      const fetch = globalThis.fetch
      globalThis.fetch = async (...args) => {
        const start = performance.now()
        const response = await fetch(...args)
        const key = args[0].endsWith('healthz') ? 'api' : 'web'
        rows[key] = { entries: 0, stats: 0, reads: 0, ms: +(performance.now() - start).toFixed(3) }
        return response
      }
    })
    const fork = cp.fork
    cp.fork = (...args) => {
      const start = performance.now()
      rows.stores = { entries: 0, stats: 0, reads: 0 }
      const child = fork(...args)
      child.on('message', ({io}) => { rows.stores = io })
      child.on('close', () => { rows.stores.ms = +(performance.now() - start).toFixed(3) })
      return child
    }
    process.on('exit', () => fs.writeFileSync(home + '/counts.json', JSON.stringify(rows)))
  }
  syncBuiltinESMExports()
`

it('bounds directory entries, stats and reads on a large synthetic data tree', () => {
  // All bulk files are nonempty. Hard links keep the fixture cheap to create.
  write('bulk', {})
  const dirs = new Set()
  function bulk(rel) {
    const dest = path.join(root, 'data', rel)
    const dir = path.dirname(dest)
    if (!dirs.has(dir)) {
      fs.mkdirSync(dir, { recursive: true })
      dirs.add(dir)
    }
    fs.linkSync(path.join(root, 'bulk'), dest)
  }
  const date = (i) => new Date(Date.parse('2026-12-13') - i * 86400000).toISOString().slice(0, 10)
  const hash = (i) => i.toString(16).padStart(64, '0')
  for (let i = 0; i < 10000; i++)
    bulk('corporate-actions/corporate-action-raw/' + hash(i) + '.json')
  for (let i = 0; i < 2500; i++) {
    const prefix =
      'corporate-actions/corporate-action-manifests/twse/x' + i + '/2026-01-01_2026-12-13/official/'
    bulk(prefix + 'head.json')
    bulk(prefix + 'v1.json')
  }
  for (let i = 0; i < 200; i++) {
    const prefix = 'corporate-actions/corporate-action-preannouncements/twse/table/' + date(i) + '/'
    bulk(prefix + 'index.json')
    bulk(prefix + hash(i) + '.json')
  }
  const datasets = ['price', 'institutional', 'margin', 'valuation', 'shareholding']
  for (let i = 0; i < 3323; i++)
    bulk(
      'finmind-cache/day/' +
        datasets[i % 5] +
        '/x' +
        (i % 50) +
        '/' +
        date(Math.floor(i / 50)) +
        '.json'
    )
  for (const [dir, count] of Object.entries({
    'holdings-price-index/portfolios/x/generations/': 604,
    'holdings-backup': 446,
    'benchmark-verify': 327,
    'silent-drop-log': 285,
    'close-price': 189,
    'portfolio-snapshots': 187,
    'benchmark-snapshots': 182,
    'analysis-history': 154,
  })) {
    const prefix = dir.endsWith('/') ? dir + hash(0) + '/observations/' : dir + '/'
    for (let i = 0; i < count; i++) bulk(prefix + date(i) + '.json')
  }
  for (const [file, key] of Object.entries({
    'valuation/a': 'computedAt',
    'target-prices/a': 'collectedAt',
    'analyst-reports/a': 'fetchedAt',
    'news-feed/latest': 'collectedAt',
    'finmind-health/finmind-tier-health': 'updatedAt',
    'tracked-stocks__sample__latest': 'updatedAt',
  }))
    write('data/' + file + '.json', { [key]: date(0) })
  write('data/daily-events/latest.json', { generatedAt: date(0), stockCodes: ['x'] })
  write('data/analysis-history-index.json', { reports: [{ expectedMarketDate: date(0) }] })
  write('data/telemetry-events.json', [{ receivedAt: date(0) }])
  write('data/tdcc-large-holder/tdcc-large-holder-snapshot.json', {
    updatedAt: date(0),
    snapshots: [{ asOf: date(2) }],
  })
  for (const dir of ['holdings-evidence/portfolios/x', 'chips-snapshot'])
    bulk(dir + '/' + date(2) + '.json')
  write('data/snapshot/morning-note/' + date(2) + '.json', validMorningNote(date(2)))
  write('data/holdings-price-index/portfolios/x/heads/current.json', {
    latestObservationDate: date(2),
  })
  write('data/server-health/latest.md', 'ok')
  write('logs/pd-api.err.log', '[valuation] failed')
  write('logs/local-preview-3002.err.log', '{"event":"listening"}')
  const start = performance.now()
  const { status, stdout, stderr } = run(now, undefined, script, 200, measureIO, { timeout: 30000 })
  expect(status, stderr).toBe(0)
  const rows = JSON.parse(fs.readFileSync(path.join(root, 'counts.json'), 'utf8'))
  const total = (key) => Object.values(rows).reduce((sum, row) => sum + row[key], 0)
  const digest = createHash('sha256').update(stdout).digest('hex')
  console.log(
    JSON.stringify({
      ms: performance.now() - start,
      entries: total('entries'),
      stats: total('stats'),
      reads: total('reads'),
      digest,
      rows,
    })
  )
  for (const item of JSON.parse(stdout).items) expect(item.status, item.id).not.toBe('read_error')
  // Derived from the verified main golden. The timestamp-only fixture has no usable
  // roster, so only finmind-day-cache changes to status "empty" and detail "缺追蹤清單".
  expect(digest).toBe('61030ee996d0ab517cc8e6d7c863519be307a16f347ba75900e8c48edd73df05')
  expect(rows.stores.reads).toBeGreaterThan(0)
  expect(rows['corporate-actions'].entries).toBeLessThan(220)
  expect(total('entries')).toBeLessThan(5300)
  expect(total('stats')).toBeLessThan(150)
  expect(total('reads')).toBeLessThanOrEqual(32)
}, 180000)

it('checks dated folders and flattened keys newest first without accepting an empty latest', () => {
  for (const file of [
    'corporate-actions/corporate-action-preannouncements/twse/table/2026-12-13/index.json',
    'portfolio-snapshots/portfolios__x__snapshots__2026-12-13.json',
  ]) {
    write('data/' + file, {})
    write('data/' + file.replace('12-13', '12-14'), '')
  }
  write('data/corporate-actions/market__2026-12-12__index.json', {})
  write('data/corporate-actions/market/2026-12-14/supersessions/index.json', {})
  write('data/corporate-actions/market/2026-12-14/.hidden.json', {})
  const items = check()
  for (const id of ['corporate-actions', 'portfolio-snapshots'])
    expect(items[id].latest).toBe('2026-12-13')
  write('data/corporate-actions/market__2026-12-14__index.json', {})
  expect(check()['corporate-actions'].latest).toBe('2026-12-14')
})

it('reports completed items and times out a stuck directory and remaining reads', () => {
  write('data/close-price/2026-12-11.json', {})
  write('data/valuation/a.json', { computedAt: '2026-12-11' })
  write('data/telemetry-events.json', [])
  const preload = `
    import fs from 'node:fs'
    if (!process.send) {
      const read = fs.promises.readdir
      fs.promises.readdir = (dir, ...args) => {
        if (dir.endsWith('/valuation')) return new Promise(resolve => setTimeout(resolve, 60000))
        return read(dir, ...args)
      }
    }
  `
  const items = check(now, undefined, script, 200, preload, { timeout: 16000 })
  expect(items['close-price'].status).toBe('ok')
  expect(items['page-events'].status).toBe('ok')
  for (const id of ['valuation', 'analyst-reports', 'telemetry', 'ops-health'])
    expect(items[id]).toMatchObject({ status: 'read_error', detail: 'ETIMEDOUT', latest: null })
}, 20000)

it('Test 6: warns when tracked-stocks is older than holdings and missing codes, without printing any code', () => {
  write('data/tracked-stocks__me__latest.json', {
    updatedAt: '2026-12-10T10:00:00+08:00',
    stocks: [{ code: '2330', name: '台積電', type: '股票' }],
  })
  write(
    'data/holdings.json',
    [
      { code: '2330', name: '台積電', qty: 10 },
      { code: 'PRIVATE_MARKER', name: '秘密股', qty: 5 },
      { code: '2454', name: '已賣出', qty: 0 },
      { code: '2881', name: '字串數量', qty: '1,000' },
      { code: '2882', name: '字串零', qty: '0' },
      { code: '2883', name: '壞字串', qty: '1,000abc' },
    ],
    '2026-12-13T12:00:00+08:00'
  )
  const { status, stdout, stderr } = run()
  expect(status, stderr).toBe(0)
  expect(stdout).not.toContain('PRIVATE_MARKER')
  expect(stdout).not.toContain('2330')
  expect(stdout).not.toContain('2454')
  expect(stdout).not.toContain('2881')
  expect(stdout).not.toContain('2882')
  expect(stdout).not.toContain('2883')
  const tracked = JSON.parse(stdout).items.find((item) => item.id === 'tracked-stocks')
  expect(tracked).toMatchObject({
    status: 'stale',
    latest: '2026-12-10',
    expected: '2026-12-13',
  })
  expect(tracked.detail).toContain('少 2 檔')

  // All active holdings covered (sold-out qty:0 / '0' and invalid '1,000abc' ignored) -> ok
  write('data/tracked-stocks__me__latest.json', {
    updatedAt: '2026-12-10T10:00:00+08:00',
    stocks: [
      { code: '2330', name: '台積電', type: '股票' },
      { code: 'PRIVATE_MARKER', name: '秘密股', type: '股票' },
      { code: '2881', name: '字串數量', type: '股票' },
    ],
  })
  expect(check()['tracked-stocks']).toMatchObject({ status: 'ok', detail: '', expected: null })

  // Roster newer than holdings even when missing a code -> ok
  write('data/tracked-stocks__me__latest.json', {
    updatedAt: '2026-12-14T00:30:00+08:00',
    stocks: [{ code: '2330', name: '台積電', type: '股票' }],
  })
  expect(check()['tracked-stocks']).toMatchObject({ status: 'ok', detail: '', expected: null })

  // Non-owner portfolio holdings under portfolios/<pid>/holdings/latest.json
  write('data/tracked-stocks__sample__latest.json', {
    updatedAt: '2026-12-10T10:00:00+08:00',
    stocks: [{ code: '2330', name: '台積電', type: '股票' }],
  })
  write(
    'data/portfolios/sample/holdings/latest.json',
    {
      updatedAt: '2026-12-12T10:00:00+08:00',
      holdings: [
        { code: '2330', name: '台積電', qty: 1 },
        { code: '2317', name: '鴻海', qty: 2 },
      ],
    },
    '2026-12-12T10:00:00+08:00'
  )
  const nonOwner = check()['tracked-stocks']
  expect(nonOwner).toMatchObject({
    status: 'stale',
    expected: '2026-12-12',
  })
  expect(nonOwner.detail).toContain('少 1 檔')
  expect(nonOwner.detail).not.toContain('2317')
})

it('accepts collect-close completed with missing close-price count suffix while rejecting other suffixes', () => {
  write('data/close-price/2026-12-11.json', { date: '2026-12-11' })
  write(
    'logs/cron-collect-close.err.log',
    '2026-12-11T16:25:00+08:00 [cron:collect-close] daily job: worker or storage failed\n',
    '2026-12-11T16:25:00+08:00'
  )

  write(
    'logs/cron-collect-close.out.log',
    'collect-close 2026-12-12 completed (2 檔今天沒有收盤價)\n',
    '2026-12-12T16:25:00+08:00'
  )
  expect(check()['close-price'].status).toBe('ok')

  write(
    'logs/cron-collect-close.out.log',
    'collect-close 2026-12-12 completed with errors\n',
    '2026-12-12T16:26:00+08:00'
  )
  expect(check()['close-price'].status).toBe('log_error')

  write(
    'logs/cron-collect-close.out.log',
    'collect-close 2026-12-12 completed (abc 檔今天沒有收盤價)\n',
    '2026-12-12T16:27:00+08:00'
  )
  expect(check()['close-price'].status).toBe('log_error')
})
