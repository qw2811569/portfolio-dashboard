// PD-8 live-API witness: the REAL `scripts/vercel-api-server.mjs` (the process `local.jcv.pd-api` runs on
// 18080) in a child process, real route mapping, real handlers, real governor / caches, observed from
// outside over HTTP. Only the clock and non-loopback transport are replaced (tests/fixtures/pd8/
// live-api-preload.mjs); no FinMind / TWSE / MOPS request leaves the machine, no `.env*` is read
// (DEPLOY_ENV_DIR points at an empty temp dir, VITEST is set). Instants are written in UTC with their
// Asia/Taipei date + weekday.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { buildFixedCalendarEvents } from '../../src/lib/calendarFixedEvents.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const preload = path.join(repoRoot, 'tests/fixtures/pd8/live-api-preload.mjs')

const T = {
  FRI_120000: Date.parse('2026-12-04T04:00:00.000Z'), // 2026-12-04(Fri) 12:00 Asia/Taipei
  SAT_235959: Date.parse('2026-12-05T15:59:59.000Z'), // 2026-12-05(Sat) 23:59:59
  SUN_000000: Date.parse('2026-12-05T16:00:00.000Z'), // 2026-12-06(Sun) 00:00:00
  SUN_030000: Date.parse('2026-12-05T19:00:00.000Z'), // 2026-12-06(Sun) 03:00:00
  SUN_065959: Date.parse('2026-12-05T22:59:59.000Z'), // 2026-12-06(Sun) 06:59:59
  SUN_070000: Date.parse('2026-12-05T23:00:00.000Z'), // 2026-12-06(Sun) 07:00:00
  WED_000000: Date.parse('2026-12-01T16:00:00.000Z'), // 2026-12-02(Wed) 00:00:00
}
const RESUME_AT = '2026-12-05T23:00:00.000Z'

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

const servers = []
afterEach(() => {
  for (const s of servers.splice(0)) s.stop()
})

async function startServer({ clock, finmindMode = 'ok', otherMode = 'fail', flipTo = null } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pd8-live-'))
  const clockFile = path.join(dir, 'clock')
  const logFile = path.join(dir, 'transport.jsonl')
  writeFileSync(clockFile, String(clock))
  writeFileSync(logFile, '')
  const envDir = path.join(dir, 'env')
  const dataDir = path.join(dir, 'data')
  for (const sub of [envDir, dataDir]) rmSync(sub, { recursive: true, force: true })
  const port = await freePort()
  const child = spawn(process.execPath, ['--import', preload, 'scripts/vercel-api-server.mjs'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      VITEST: '1',
      HOST: '127.0.0.1',
      PORT: String(port),
      DEPLOY_ENV_DIR: envDir,
      EXPECTED_REPO_DIR: '',
      FINMIND_CACHE_DIR: path.join(dir, 'finmind-cache'),
      STORAGE_LOCAL_DATA_DIR: dataDir,
      AGENT_BRIDGE_DATA_ROOT: dataDir,
      FINMIND_TOKEN: 'pd8-fixture-token-not-a-secret',
      // manual /api/cron/collect-daily-events (synthetic auth + fixture store token; nothing real)
      CRON_SECRET: 'pd8-cron-fixture',
      PUB_BLOB_READ_WRITE_TOKEN: 'pd8-blob-fixture',
      EVENT_COLLECTION_CODES: '2330,2454',
      BLOB_READ_WRITE_TOKEN: '',
      PD8_CLOCK_FILE: clockFile,
      PD8_LOG_FILE: logFile,
      PD8_FINMIND_MODE: finmindMode,
      PD8_OTHER_MODE: otherMode,
      ...(flipTo ? { PD8_FLIP_TO: String(flipTo) } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (c) => (output += c))
  child.stderr.on('data', (c) => (output += c))
  const base = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 20_000
  for (;;) {
    try {
      const r = await fetch(`${base}/api/__pd8_probe__`)
      if (r.status) break
    } catch {
      /* not listening yet */
    }
    if (Date.now() > deadline || child.exitCode !== null)
      throw new Error(`api server did not start:\n${output}`)
    await new Promise((r) => setTimeout(r, 100))
  }
  const server = {
    base,
    dir,
    dataDir,
    setClock: (ms) => writeFileSync(clockFile, String(ms)),
    transport: () =>
      readFileSync(logFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    finmindCalls: () => server.transport().filter((row) => row.kind === 'finmind').length,
    otherCalls: () => server.transport().filter((row) => row.kind === 'other').length,
    get: async (pathAndQuery, headers = {}) => {
      const r = await fetch(`${base}${pathAndQuery}`, { headers })
      return { status: r.status, body: await r.json().catch(() => null) }
    },
    post: async (pathAndQuery, json) => {
      const r = await fetch(`${base}${pathAndQuery}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(json),
      })
      return { status: r.status, body: await r.json().catch(() => null) }
    },
    output: () => output,
    stop: () => {
      child.kill('SIGTERM')
      rmSync(dir, { recursive: true, force: true })
    },
  }
  servers.push(server)
  return server
}

/** the governor's `[silent-drop]` records as the server logged them (observed from outside the process) */
function silentDropLines(server) {
  return server
    .output()
    .split('\n')
    .filter((line) => line.includes('finmind-governor.queryFinMindDataset'))
}

const REVENUE = '/api/finmind?dataset=revenue&code=2308&start_date=2026-01-01'

describe('/api/finmind over the real API server', () => {
  it.each([
    ['2026-12-05(Sat) 23:59:59', T.SAT_235959, true],
    ['2026-12-06(Sun) 00:00:00', T.SUN_000000, false],
    ['2026-12-06(Sun) 06:59:59', T.SUN_065959, false],
    ['2026-12-06(Sun) 07:00:00', T.SUN_070000, true],
    ['2026-12-02(Wed) 00:00:00', T.WED_000000, true],
  ])(
    '%s Asia/Taipei → FinMind transport %s',
    async (_l, clock, transports) => {
      const s = await startServer({ clock })
      const { status, body } = await s.get(REVENUE)
      expect(status).toBe(200)
      if (transports) {
        expect(s.finmindCalls()).toBeGreaterThan(0)
        expect(body.degradedMeta?.reason).not.toBe('finmind-maintenance')
      } else {
        expect(s.finmindCalls()).toBe(0)
        expect(body).toMatchObject({
          success: true,
          degraded: true,
          data: [],
          degradedMeta: {
            reason: 'finmind-maintenance',
            liveError: 'FinMind 維護中',
            maintenance: true,
            resumeAt: RESUME_AT,
            attempts: 1,
          },
        })
        // no false "no data / latest" claim, not a quota / timeout card
        expect(JSON.stringify(body)).not.toMatch(/quota|api-timeout|upstream unavailable/u)
        expect(silentDropLines(s)).toEqual([])
      }
    },
    40_000
  )

  it('a 503 sent at Sat 23:59:59 whose retry would run after midnight: exactly one FinMind call', async () => {
    const s = await startServer({ clock: T.SAT_235959, finmindMode: '503', flipTo: T.SUN_000000 })
    const { status, body } = await s.get(REVENUE)
    expect(status).toBe(200)
    expect(s.finmindCalls()).toBe(1)
    expect(body.degradedMeta).toMatchObject({ reason: 'finmind-maintenance', resumeAt: RESUME_AT })
    // the real 503 before midnight keeps its silent-drop record; the refused retry adds none
    const drops = silentDropLines(s)
    expect(drops).toHaveLength(1)
    expect(s.output()).toMatch(/reason: 'upstream_error'/u)
    expect(s.output()).not.toMatch(/reason: 'finmind_maintenance'/u)
  }, 40_000)

  it('a real 503 on a weekday keeps the original retry + api-timeout path (positive control)', async () => {
    const s = await startServer({ clock: T.WED_000000, finmindMode: '503' })
    const { body } = await s.get(REVENUE)
    expect(s.finmindCalls()).toBe(3)
    expect(body.degradedMeta).toMatchObject({ reason: 'api-timeout' })
  }, 40_000)

  it('stale last-good rows vs empty cache inside the window; TWSE fallback is still tried', async () => {
    const s = await startServer({ clock: T.FRI_120000 })
    const range = 'start_date=2026-11-23&end_date=2026-11-27'
    const warm = await s.get(`/api/finmind?dataset=price&code=2330&${range}`)
    expect(warm.status).toBe(200)
    expect(warm.body.data.map((row) => row.date).sort()).toEqual(['2026-11-26', '2026-11-27'])
    const finmindBefore = s.finmindCalls()
    expect(finmindBefore).toBeGreaterThan(0)

    s.setClock(T.SUN_030000)
    const otherBefore = s.otherCalls()
    const stale = await s.get(`/api/finmind?dataset=price&code=2330&${range}`)
    expect(s.finmindCalls()).toBe(finmindBefore)
    expect(stale.status).toBe(200)
    expect(stale.body).toMatchObject({ degraded: true })
    // rows keep their own dates (last 2026-11-27); nothing is stamped as today's data
    expect(stale.body.data.map((row) => row.date).sort()).toEqual(['2026-11-26', '2026-11-27'])
    expect(stale.body.degradedMeta).toMatchObject({
      reason: 'finmind-maintenance',
      resumeAt: RESUME_AT,
    })
    // the non-FinMind official fallback (TWSE) was still attempted
    expect(s.otherCalls()).toBeGreaterThan(otherBefore)

    const empty = await s.get(`/api/finmind?dataset=price&code=2454&${range}`)
    expect(s.finmindCalls()).toBe(finmindBefore)
    expect(empty.body).toMatchObject({
      degraded: true,
      data: [],
      degradedMeta: { reason: 'finmind-maintenance', resumeAt: RESUME_AT },
    })
  }, 60_000)
})

describe('compatibility: live page client (src at b556b2b4 == this branch: no src change) consuming the candidate API', () => {
  it('maintenance payload → existing normalizer → existing failure-row builder: no quota/timeout red row, server last-good rows kept with their dates', async () => {
    const s = await startServer({ clock: T.FRI_120000 })
    const range = 'start_date=2026-11-23&end_date=2026-11-27'
    await s.get(`/api/finmind?dataset=price&code=2330&${range}`) // warms the server day-cache
    s.setClock(T.SUN_030000)
    const originalFetch = globalThis.fetch
    globalThis.fetch = (input, init) =>
      originalFetch(String(input).startsWith('/') ? `${s.base}${input}` : input, init)
    try {
      const client = await import('../../src/lib/dataAdapters/finmindClient.js')
      const { finmindFailureReason, buildFinmindFailureRows } =
        await import('../../src/lib/finmindHistory.js')
      const state = await client.fetchFinMindDatasetState(
        'price',
        '2330',
        { startDate: '2026-11-23', endDate: '2026-11-27' },
        { forceFresh: 'unconditional' }
      )
      expect(s.finmindCalls()).toBeGreaterThan(0) // only the Friday warm-up
      const finmindBefore = s.finmindCalls()
      expect(state.data.map((row) => row.date).sort()).toEqual(['2026-11-26', '2026-11-27'])
      expect(state.error?.reason).toBe('finmind-maintenance')
      expect(state.error?.message).toBe('FinMind 維護中')
      expect(finmindFailureReason(state)).toBe('finmind-maintenance')
      // the existing builder only renders quota / timeout / schema rows: maintenance is not a red card
      expect(
        buildFinmindFailureRows([{ code: '2330', finmind: { datasets: { price: state } } }])
      ).toEqual([])
      expect(s.finmindCalls()).toBe(finmindBefore)
    } finally {
      globalThis.fetch = originalFetch
    }
  }, 60_000)
})

describe('mixed-source APIs over the real API server (window: 2026-12-06(Sun) 00:00 Asia/Taipei)', () => {
  it('/api/mops-revenue: MOPS failure stays the reason, FinMind fallback refused with zero transport and labelled', async () => {
    const s = await startServer({ clock: T.SUN_000000, otherMode: 'fail' })
    const { status, body } = await s.get('/api/mops-revenue?stockId=2308&year=2026&month=10')
    expect(status).toBe(200)
    expect(s.finmindCalls()).toBe(0)
    expect(s.otherCalls()).toBeGreaterThan(0) // MOPS itself was asked
    expect(body).toMatchObject({
      available: false,
      degraded: true,
      finmindMaintenance: {
        reason: 'finmind-maintenance',
        label: 'FinMind 維護中',
        resumeAt: RESUME_AT,
      },
    })
    expect(body.revenue).toBeNull() // no fake zero
    expect(String(body.reason)).not.toMatch(/FinMind/u) // the MOPS failure is what is reported
    // no FinMind silent-drop for the refusal (the MOPS drop is recorded quietly by the handler, unchanged)
    expect(silentDropLines(s)).toEqual([])
  }, 40_000)

  it.each([
    ['/api/mops-revenue?stockId=2308&year=2026&month=10'],
    ['/api/mops-announcements?date=20261204&codes=2330'],
  ])(
    'R2 major 2: %s same key 2026-12-06(Sun) 06:59:59 → 07:00:00 resumes exactly at 07:00 (maintenance result not cached)',
    async (route) => {
      const s = await startServer({ clock: T.SUN_065959, otherMode: 'fail' })
      const inWindow = await s.get(route)
      expect(inWindow.body.finmindMaintenance).toMatchObject({ resumeAt: RESUME_AT })
      expect(s.finmindCalls()).toBe(0)
      s.setClock(T.SUN_070000)
      const resumed = await s.get(route)
      expect(s.finmindCalls()).toBeGreaterThan(0)
      expect(resumed.body.finmindMaintenance).toBeUndefined()
    },
    60_000
  )

  it('/api/event-calendar detail: official sources still tried, FinMind zero, labelled, and not cached past 07:00', async () => {
    const s = await startServer({ clock: T.SUN_000000, otherMode: 'empty' })
    const first = await s.get('/api/event-calendar?codes=2330&detail=1&range=30')
    expect(first.status).toBe(200)
    expect(s.finmindCalls()).toBe(0)
    expect(s.otherCalls()).toBeGreaterThan(0)
    expect(first.body).toMatchObject({
      success: true,
      finmindMaintenance: { reason: 'finmind-maintenance', resumeAt: RESUME_AT },
      coverage: { byCode: { 2330: { emptyReason: 'finmind-maintenance' } } },
    })
    s.setClock(T.SUN_070000)
    const after = await s.get('/api/event-calendar?codes=2330&detail=1&range=30')
    expect(s.finmindCalls()).toBeGreaterThan(0)
    expect(after.body.finmindMaintenance).toBeUndefined()
    expect(after.body.coverage.byCode['2330'].emptyReason).toBe('no-finmind-news')
  }, 60_000)

  it('R2 major 4: the calendar keeps the internal MOPS failure and FinMind-maintenance state of each day', async () => {
    const s = await startServer({ clock: T.SUN_000000, otherMode: 'fail' })
    const { body } = await s.get('/api/event-calendar?codes=2330&detail=1&range=10')
    expect(s.finmindCalls()).toBe(0)
    expect(body.sourceStatus?.mops?.days).toBeGreaterThan(0)
    expect(body.sourceStatus.mops.failedDays).toBe(body.sourceStatus.mops.days) // MOPS really failing
    expect(body.sourceStatus.mops.finmindMaintenanceDays).toBe(body.sourceStatus.mops.days)
    expect(body.finmindMaintenance).toMatchObject({ resumeAt: RESUME_AT })
  }, 60_000)

  it('/api/event-calendar full mode: zero FinMind transport and the payload says so', async () => {
    const s = await startServer({ clock: T.SUN_065959, otherMode: 'empty' })
    const { status, body } = await s.get('/api/event-calendar?codes=2330,2454&range=30')
    expect(status).toBe(200)
    expect(s.finmindCalls()).toBe(0)
    expect(body.finmindMaintenance).toMatchObject({ resumeAt: RESUME_AT })
  }, 60_000)
})

describe('/api/chips-overview over the real API server (live price-sanity build → focus-series → FinMind)', () => {
  it.each([
    ['2026-12-06(Sun) 00:00:00', T.SUN_000000, false],
    ['2026-12-02(Wed) 00:00:00', T.WED_000000, true],
  ])(
    '%s Asia/Taipei → FinMind transport %s; official TWSE sources still asked',
    async (_l, clock, transports) => {
      const s = await startServer({ clock, otherMode: 'fail' })
      const { status } = await s.post('/api/chips-overview', { portfolioId: 'me', codes: ['2330'] })
      expect(status).toBeLessThan(500)
      expect(s.otherCalls()).toBeGreaterThan(0)
      if (transports) expect(s.finmindCalls()).toBeGreaterThan(0)
      else expect(s.finmindCalls()).toBe(0)
    },
    60_000
  )
})

describe('R2 blocker 2: manual /api/cron/collect-daily-events over the real API server', () => {
  const AUTH = { authorization: 'Bearer pd8-cron-fixture' }
  it('2026-12-06(Sun) 00:00 Asia/Taipei: zero FinMind news transport, fixed events returned, nothing persisted, no marker', async () => {
    const s = await startServer({ clock: T.SUN_000000 })
    // 固定事件用真實日期算未來 30 天（PD8 只換了維護時鐘），有些月份 30 天內沒有 FOMC 或財報截止日，
    // 數量本來就會是 0。改成跟同一天、同一支產生器比，請求前後各算一次以容忍跨日。
    const fixedBefore = buildFixedCalendarEvents(new Date(), 30).length
    const { status, body } = await s.get('/api/cron/collect-daily-events', AUTH)
    const fixedAfter = buildFixedCalendarEvents(new Date(), 30).length
    expect(s.finmindCalls()).toBe(0)
    expect(status).toBe(200)
    expect(body).toMatchObject({
      ok: true,
      deferred: true,
      finmindCount: 0,
      finmindMaintenance: { reason: 'finmind-maintenance', resumeAt: RESUME_AT },
    })
    expect([fixedBefore, fixedAfter]).toContain(body.fixedCount)
    // no store write and no freshness marker left the process (no non-GET to any storage host)
    expect(s.transport().filter((row) => row.kind === 'other' && row.method !== 'GET')).toEqual([])
  }, 60_000)
  // The weekday control is a unit test (finmind-maintenance-cron.test.js): over HTTP a successful run would
  // write through the blob SDK, which does not use the intercepted fetch.
})

describe('/api/cron/finmind-health over HTTP (manual request on the live host)', () => {
  it('inside the window: 200 維護中, zero user_info transport', async () => {
    const s = await startServer({ clock: T.SUN_000000 })
    const { status, body } = await s.get('/api/cron/finmind-health')
    expect(s.finmindCalls()).toBe(0)
    expect(status).toBe(200)
    expect(body).toMatchObject({ deferred: true, status: 'maintenance', resumeAt: RESUME_AT })
  }, 40_000)

  it('outside the window a real failure is still a 500 (positive control)', async () => {
    const s = await startServer({ clock: T.WED_000000, finmindMode: '503' })
    const { status } = await s.get('/api/cron/finmind-health')
    expect(status).toBe(500)
  }, 40_000)
})
