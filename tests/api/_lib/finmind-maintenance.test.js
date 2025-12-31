// PD-8: FinMind Sunday [00:00, 07:00) Asia/Taipei maintenance window — shared clock rule and every
// FinMind I/O entry that lives in api/_lib + src/lib (governor, /api/finmind route, browser/server client,
// valuation adapter retry). Transport is an intercepting fetch; nothing reaches the real FinMind.
// Every instant is written as UTC with its Asia/Taipei date + weekday beside it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  FINMIND_MAINTENANCE_CODE,
  FINMIND_MAINTENANCE_REASON,
  __setFinMindMaintenanceClockForTests,
  assertFinMindAvailable,
  getFinMindMaintenanceState,
  isFinMindMaintenanceError,
  isFinMindMaintenanceWindow,
} from '../../../api/_lib/finmind-maintenance.js'
import { _resetRetrySpacingForTest } from '../../../api/_lib/retry-with-backoff.js'

const { recordSilentDropMock } = vi.hoisted(() => ({
  recordSilentDropMock: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../../../api/_lib/silentDropLog.js', () => ({ recordSilentDrop: recordSilentDropMock }))

const T = {
  // 2026-12-05(Sat) 23:59:59 Asia/Taipei
  SAT_235959: Date.parse('2026-12-05T15:59:59.000Z'),
  // 2026-12-06(Sun) 00:00:00 Asia/Taipei
  SUN_000000: Date.parse('2026-12-05T16:00:00.000Z'),
  // 2026-12-06(Sun) 03:00:00 Asia/Taipei
  SUN_030000: Date.parse('2026-12-05T19:00:00.000Z'),
  // 2026-12-06(Sun) 06:59:59 Asia/Taipei
  SUN_065959: Date.parse('2026-12-05T22:59:59.000Z'),
  // 2026-12-06(Sun) 07:00:00 Asia/Taipei
  SUN_070000: Date.parse('2026-12-05T23:00:00.000Z'),
  // 2026-12-06(Sun) 10:00:00 Asia/Taipei — UTC calendar day is Sunday too, Taipei is past the window
  SUN_100000: Date.parse('2026-12-06T02:00:00.000Z'),
  // 2026-12-07(Mon) 04:00:00 Asia/Taipei — UTC calendar day is still Sunday 2026-12-06
  MON_040000: Date.parse('2026-12-06T20:00:00.000Z'),
  // 2026-12-02(Wed) 00:00:00 Asia/Taipei
  WED_000000: Date.parse('2026-12-01T16:00:00.000Z'),
  // 2026-12-02(Wed) 06:59:59 Asia/Taipei
  WED_065959: Date.parse('2026-12-01T22:59:59.000Z'),
  // 2026-12-05(Sat) 00:00:00 Asia/Taipei
  SAT_000000: Date.parse('2026-12-04T16:00:00.000Z'),
}
const RESUME_AT = '2026-12-05T23:00:00.000Z' // 2026-12-06(Sun) 07:00:00 Asia/Taipei

function mutableClock(start) {
  let current = start
  const clock = () => current
  clock.set = (value) => {
    current = value
  }
  return clock
}

function finmindOk(rows = [{ date: '2026-12-04', stock_id: '2330', close: 1000 }]) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ status: 200, msg: 'success', data: rows }),
    text: async () => '',
  }
}
function finmind503() {
  return {
    ok: false,
    status: 503,
    json: async () => ({ status: 503, msg: 'unavailable' }),
    text: async () => 'unavailable',
  }
}

describe('shared clock rule (Node Intl, Asia/Taipei)', () => {
  it.each([
    ['2026-12-05(Sat) 23:59:59', T.SAT_235959, false],
    ['2026-12-06(Sun) 00:00:00', T.SUN_000000, true],
    ['2026-12-06(Sun) 03:00:00', T.SUN_030000, true],
    ['2026-12-06(Sun) 06:59:59', T.SUN_065959, true],
    ['2026-12-06(Sun) 07:00:00', T.SUN_070000, false],
    ['2026-12-06(Sun) 10:00:00 (UTC also Sunday)', T.SUN_100000, false],
    ['2026-12-07(Mon) 04:00:00 (UTC still Sunday)', T.MON_040000, false],
    ['2026-12-02(Wed) 00:00:00', T.WED_000000, false],
    ['2026-12-02(Wed) 06:59:59', T.WED_065959, false],
    ['2026-12-05(Sat) 00:00:00', T.SAT_000000, false],
  ])('%s Asia/Taipei → window %s', (_label, at, active) => {
    expect(isFinMindMaintenanceWindow(at)).toBe(active)
    expect(isFinMindMaintenanceWindow(new Date(at))).toBe(active)
    expect(isFinMindMaintenanceWindow(new Date(at).toISOString())).toBe(active)
  })

  it('reports the Taipei date, weekday and the 07:00 resume instant', () => {
    expect(getFinMindMaintenanceState(T.SUN_000000)).toEqual({
      active: true,
      timeZone: 'Asia/Taipei',
      checkedAt: '2026-12-05T16:00:00.000Z',
      taipeiDate: '2026-12-06',
      taipeiWeekday: 'Sun',
      startsAt: '2026-12-05T16:00:00.000Z',
      endsAt: RESUME_AT,
      resumeAt: RESUME_AT,
    })
    expect(getFinMindMaintenanceState(T.SAT_235959)).toMatchObject({
      active: false,
      taipeiDate: '2026-12-05',
      taipeiWeekday: 'Sat',
      resumeAt: null,
    })
  })

  it('assertFinMindAvailable throws a typed, non-quota, non-timeout error only inside the window', () => {
    expect(() => assertFinMindAvailable(T.SAT_235959)).not.toThrow()
    expect(() => assertFinMindAvailable(T.SUN_070000)).not.toThrow()
    let caught
    try {
      assertFinMindAvailable(T.SUN_065959, { context: 'unit' })
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({
      name: 'FinMindApiError',
      name: 'FinMindMaintenanceError',
      maintenance: true,
      status: 503,
      resumeAt: RESUME_AT,
    })
    expect(isFinMindMaintenanceError(caught)).toBe(true)
    // not an upstream status / quota / contract code: no `code` at all
    expect(caught.code).toBeUndefined()
    expect(caught.message).toContain(`[${FINMIND_MAINTENANCE_CODE}]`)
    expect(String(caught.message)).not.toMatch(/timeout|abort|rate limit|quota|upper limit/i)
  })

  it('the default clock follows the test seam and restores to Date.now()', () => {
    __setFinMindMaintenanceClockForTests(() => T.SUN_030000)
    expect(isFinMindMaintenanceWindow()).toBe(true)
    __setFinMindMaintenanceClockForTests(null)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(T.SUN_030000)
      expect(isFinMindMaintenanceWindow()).toBe(true)
      vi.setSystemTime(T.SUN_070000)
      expect(isFinMindMaintenanceWindow()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the single FinMind transport (api/_lib/finmind-transport.js)', () => {
  it.each([
    ['2026-12-05(Sat) 23:59:59', T.SAT_235959, 1],
    ['2026-12-06(Sun) 00:00:00', T.SUN_000000, 0],
    ['2026-12-06(Sun) 06:59:59', T.SUN_065959, 0],
    ['2026-12-06(Sun) 07:00:00', T.SUN_070000, 1],
    ['2026-12-02(Wed) 00:00:00', T.WED_000000, 1],
  ])('%s Asia/Taipei → %i transport call(s)', async (_l, at, calls) => {
    const { sendFinMindRequest } = await import('../../../api/_lib/finmind-transport.js')
    const fetchImpl = vi.fn(async () => finmindOk())
    const run = sendFinMindRequest(
      fetchImpl,
      'https://api.finmindtrade.com/api/v4/data?x=1',
      {},
      {
        clock: () => at,
      }
    )
    if (calls) await expect(run).resolves.toBeTruthy()
    else
      await expect(run).rejects.toMatchObject({
        name: 'FinMindMaintenanceError',
        resumeAt: RESUME_AT,
      })
    expect(fetchImpl).toHaveBeenCalledTimes(calls)
  })
})

describe('R2 blocker 3: governor / health — the clock crosses midnight at the moment of sending', () => {
  // The governor and health both build their timeout signal (AbortSignal.timeout) as the LAST step before
  // the fetch. The test flips the wall clock from Sat 23:59:59.999 to Sun 00:00:00 exactly there: a check
  // made any earlier (route preflight / top of function) would have passed and sent the request.
  const SAT_LAST_MS = Date.parse('2026-12-05T15:59:59.999Z')
  let now
  let originalTimeout
  beforeEach(() => {
    now = SAT_LAST_MS
    __setFinMindMaintenanceClockForTests(() => now)
    originalTimeout = AbortSignal.timeout
    AbortSignal.timeout = (ms) => {
      now = T.SUN_000000
      return originalTimeout.call(AbortSignal, ms)
    }
  })
  afterEach(() => {
    AbortSignal.timeout = originalTimeout
  })

  it('governor queryFinMindDataset: zero transport, typed refusal, no silent-drop record', async () => {
    recordSilentDropMock.mockClear()
    vi.resetModules()
    const { queryFinMindDataset } = await import('../../../api/_lib/finmind-governor.js')
    const fetchImpl = vi.fn(async () => finmindOk())
    await expect(queryFinMindDataset('price', { code: '2330', fetchImpl })).rejects.toMatchObject({
      name: 'FinMindMaintenanceError',
      resumeAt: RESUME_AT,
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(recordSilentDropMock).not.toHaveBeenCalled()
  })

  it('health fetchFinMindUserInfo: zero user_info transport', async () => {
    const { fetchFinMindUserInfo } = await import('../../../api/cron/finmind-health.js')
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({}) }))
    await expect(fetchFinMindUserInfo({ token: 'fixture', fetchImpl })).rejects.toMatchObject({
      name: 'FinMindMaintenanceError',
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('controls: without the crossing (clock stays Sat 23:59:59.999) both send once', async () => {
    AbortSignal.timeout = originalTimeout
    vi.resetModules()
    const { queryFinMindDataset } = await import('../../../api/_lib/finmind-governor.js')
    const governorFetch = vi.fn(async () => finmindOk())
    await queryFinMindDataset('price', { code: '2330', fetchImpl: governorFetch })
    expect(governorFetch).toHaveBeenCalledTimes(1)
    const { fetchFinMindUserInfo } = await import('../../../api/cron/finmind-health.js')
    const healthFetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }))
    await fetchFinMindUserInfo({ token: 'fixture', fetchImpl: healthFetch })
    expect(healthFetch).toHaveBeenCalledTimes(1)
  })
})

describe('test clock seam is confined to test processes (R1 minor #7)', () => {
  it('outside a test process the setter throws and a globalThis override is ignored', async () => {
    const { spawnSync } = await import('node:child_process')
    const path = await import('node:path')
    const { fileURLToPath, pathToFileURL } = await import('node:url')
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
    const moduleUrl = pathToFileURL(path.join(repoRoot, 'api/_lib/finmind-maintenance.js')).href
    const env = { ...process.env }
    delete env.VITEST
    delete env.VITEST_WORKER_ID
    delete env.VITEST_POOL_ID
    env.NODE_ENV = 'production'
    const script = `
      globalThis[Symbol.for('jcv.finmindMaintenance.defaultClock')] = () => ${T.SUN_000000};
      const m = await import(${JSON.stringify(moduleUrl)});
      let threw = false;
      try { m.__setFinMindMaintenanceClockForTests(() => 0) } catch { threw = true }
      console.log(JSON.stringify({ threw, overrideIgnored: m.finmindMaintenanceNow() !== ${T.SUN_000000} }))`
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env,
      encoding: 'utf8',
    })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toEqual({ threw: true, overrideIgnored: true })
  })
})

describe('/api/finmind route · maintenance is a labelled degraded response, never api-timeout / quota / 500', () => {
  const originalFetch = global.fetch
  const finmindCalls = () =>
    global.fetch.mock.calls.filter(([input]) => String(input).includes('api.finmindtrade.com'))

  function res() {
    return {
      statusCode: 200,
      payload: null,
      headers: {},
      setHeader(key, value) {
        this.headers[key] = value
      },
      status(code) {
        this.statusCode = code
        return this
      },
      json(payload) {
        this.payload = payload
        return payload
      },
      end() {},
    }
  }
  async function request() {
    vi.resetModules()
    const { default: handler } = await import('../../../api/finmind.js')
    const out = res()
    await handler(
      { method: 'GET', query: { dataset: 'revenue', code: '2308', start_date: '2026-01-01' } },
      out
    )
    return out
  }

  beforeEach(() => {
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
    recordSilentDropMock.mockClear()
  })
  afterEach(() => {
    global.fetch = originalFetch
    _resetRetrySpacingForTest()
    delete process.env.BLOB_READ_WRITE_TOKEN
  })

  it.each([
    ['2026-12-06(Sun) 00:00:00', T.SUN_000000],
    ['2026-12-06(Sun) 06:59:59', T.SUN_065959],
  ])('%s Asia/Taipei: zero FinMind transport, 200 degraded finmind-maintenance', async (_l, at) => {
    __setFinMindMaintenanceClockForTests(() => at)
    global.fetch = vi.fn(async () => finmindOk())
    const out = await request()
    expect(finmindCalls()).toHaveLength(0)
    expect(out.statusCode).toBe(200)
    expect(out.payload).toMatchObject({
      success: true,
      degraded: true,
      count: 0,
      data: [],
      degradedMeta: {
        reason: FINMIND_MAINTENANCE_REASON,
        liveError: 'FinMind 維護中',
        attempts: 1,
        maintenance: true,
        resumeAt: RESUME_AT,
      },
    })
    expect(out.payload.degradedMeta.reason).not.toMatch(/timeout|quota/)
    expect(recordSilentDropMock).not.toHaveBeenCalled()
  })

  it('a 503 at Sat 23:59:59 whose retry would land at Sun 00:00 is not retried upstream', async () => {
    let now = T.SAT_235959
    __setFinMindMaintenanceClockForTests(() => now)
    global.fetch = vi.fn(async (input) => {
      if (String(input).includes('api.finmindtrade.com')) now = T.SUN_000000
      return finmind503()
    })
    const out = await request()
    expect(finmindCalls()).toHaveLength(1)
    expect(out.statusCode).toBe(200)
    expect(out.payload.degradedMeta).toMatchObject({ reason: FINMIND_MAINTENANCE_REASON })
  }, 20_000)

  it('2026-12-06(Sun) 07:00:00 Asia/Taipei: FinMind resumes and the route serves live rows', async () => {
    __setFinMindMaintenanceClockForTests(() => T.SUN_070000)
    global.fetch = vi.fn(async () =>
      finmindOk([
        {
          date: '2026-11-10',
          stock_id: '2308',
          revenue: 1000,
          revenue_month: 10,
          revenue_year: 2026,
        },
      ])
    )
    const out = await request()
    expect(finmindCalls().length).toBeGreaterThanOrEqual(1)
    expect(out.statusCode).toBe(200)
    expect(out.payload?.degradedMeta?.reason).not.toBe(FINMIND_MAINTENANCE_REASON)
  })

  it('a real payload 503 outside the window keeps the original api-timeout path (3 attempts)', async () => {
    __setFinMindMaintenanceClockForTests(() => T.WED_000000)
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 503, msg: 'unavailable' }),
      text: async () => '',
    }))
    const out = await request()
    expect(out.payload.degradedMeta).toMatchObject({ reason: 'api-timeout', attempts: 3 })
    expect(finmindCalls()).toHaveLength(3)
  }, 20_000)
})
