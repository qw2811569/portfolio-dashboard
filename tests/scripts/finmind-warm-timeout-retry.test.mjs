// @vitest-environment node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// Keep runCron in the same fresh module graph as dynamically imported helpers.
async function runWarmCron(job, at = runAt) {
  const { runCron: freshRunCron } = await import('../../scripts/cron/run-cron.mjs')
  return freshRunCron([job], { now: at })
}
import { warmFixture } from '../fixtures/finmind-warm.js'

const day = '2026-12-24'
const runAt = new Date('2026-12-24T21:35:00+08:00')
const warmDatasets = ['price', 'institutional', 'margin', 'valuation', 'shareholding']

let root
let cache
const readonlyDirs = new Set()

const receiptPath = (dataset, targetDay = day) =>
  path.join(root, 'cron-runs', `warm-finmind-dataset@${dataset}`, `${targetDay}.json`)
const dayFile = (dataset, code, targetDay = day) =>
  path.join(cache, 'day', dataset, code, `${targetDay}.json`)
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

async function writeTrackedRoster(codes) {
  const { buildTrackedStocksSnapshot, writeTrackedStocksSnapshot } =
    await import('../../api/_lib/tracked-stocks.js')
  const stocks = codes.map((code) => ({ code, name: `Stock${code}`, type: '股票' }))
  await writeTrackedStocksSnapshot(
    'me',
    buildTrackedStocksSnapshot({ portfolioId: 'me', stocks, now: runAt })
  )
}

const abortTimers = new Set()
const realSetTimeout = globalThis.setTimeout

function fakeDelay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function driveTimers(
  promise,
  { stepMs = 500, maxVirtualMs = 300_000, maxWallMs = 15_000 } = {}
) {
  let settled = false
  let value
  let error
  let hasError = false
  promise.then(
    (v) => {
      value = v
      settled = true
    },
    (e) => {
      error = e
      hasError = true
      settled = true
    }
  )
  const startedWall = performance.now()
  let advancedMs = 0
  while (!settled) {
    if (performance.now() - startedWall > maxWallMs || advancedMs > maxVirtualMs) {
      throw new Error(
        `driveTimers timed out (advancedMs=${advancedMs}, pendingTimers=${vi.getTimerCount()}, abortTimers=${abortTimers.size})`
      )
    }
    // Only fast-forward fake time when a non-abort timer (fakeDelay / warmer pause) is pending,
    // so real disk I/O during fast requests never trips the 30s AbortSignal.timeout prematurely.
    if (vi.getTimerCount() > abortTimers.size) {
      await vi.advanceTimersByTimeAsync(stepMs)
      advancedMs += stepMs
    } else {
      await new Promise((resolve) => realSetTimeout(resolve, 2))
    }
  }
  if (hasError) throw error
  return value
}

function parseOfficialDate(params) {
  const isOtc = params.has('d')
  const raw = params.get(isOtc ? 'd' : 'date')
  if (!raw) return null
  if (isOtc) {
    const [rocYear, month, dd] = raw.split('/')
    return { isOtc: true, raw, date: `${Number(rocYear) + 1911}-${month}-${dd}` }
  }
  return {
    isOtc: false,
    raw,
    date: `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}`,
  }
}

function buildDatasetRows(dataset, code, dates) {
  return dates.map((date) => {
    if (dataset === 'price') {
      return {
        date,
        stock_id: code,
        open: 100,
        max: 101,
        min: 99,
        close: 100,
        spread: 0,
        Trading_Volume: 1000,
      }
    }
    if (dataset === 'institutional') {
      return { date, stock_id: code, name: 'Foreign_Investor', buy: 100, sell: 50 }
    }
    if (dataset === 'margin') {
      return {
        date,
        stock_id: code,
        MarginPurchaseYesterdayBalance: 10,
        ShortSaleYesterdayBalance: 5,
        MarginPurchaseTodayBalance: 12,
        ShortSaleTodayBalance: 4,
      }
    }
    if (dataset === 'valuation') {
      return { date, stock_id: code, PER: 15, PBR: 2, dividend_yield: 3 }
    }
    return {
      date,
      stock_id: code,
      ForeignInvestmentShares: 1000,
      ForeignInvestmentSharesRatio: 12.5,
    }
  })
}

beforeEach(() => {
  vi.resetModules()
  abortTimers.clear()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(runAt)
  // Bridge AbortSignal.timeout to fake timers while preserving the real 30s/6s/8s budgets.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController()
    const id = setTimeout(() => {
      abortTimers.delete(id)
      controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
    }, ms)
    abortTimers.add(id)
    return controller.signal
  })
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-warm-timeout-'))
  cache = path.join(root, 'finmind-cache')
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
  vi.stubEnv('WORKSPACE_ROOT', root)
  vi.stubEnv('FINMIND_CACHE_DIR', '')
  vi.stubEnv('VITE_SHAREHOLDING_SOURCE', 'official-first')
})

afterEach(() => {
  for (const dir of readonlyDirs) {
    try {
      fs.chmodSync(dir, 0o700)
    } catch {
      /* ignore */
    }
  }
  readonlyDirs.clear()
  abortTimers.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

/**
 * Simulate the 2026-12-24 shareholding incident: whichever code runs first in the rotated
 * order is treated as an OTC stock (absent from TWSE, present on TPEx). On its delayed
 * attempt(s), every official day call sleeps `delayMs` (< 6000ms per-day cap, so every day
 * succeeds, while 65 TWSE + 65 TPEx days at concurrency 5 = 26 waves * 1500ms = ~39s > 30s
 * UPSTREAM_FETCH_TIMEOUT_MS). api/finmind.js finishes and writes all day files, then
 * internalFetch throws TimeoutError on init.signal?.throwIfAborted().
 */
function setupShareholdingIncident({
  codes,
  delayAttempts = [1],
  delayCodeFirstAttempt = new Set(),
  delayCodeRetryAttempt = new Set(),
  delayMs = 1500,
  onSecondPass = null,
  onBeforeRetryFetch = null,
  ratioForAttempt = null,
  emptyCodes = new Set(),
  officialFailCodes = new Set(),
  retryMissingTargetDay = false,
} = {}) {
  const attemptsByCode = new Map()
  let firstCode = null
  let activeCode = null

  const recordWarmCall = async (url) => {
    const parsed = new URL(url)
    const code = parsed.searchParams.get('code')
    const count = (attemptsByCode.get(code) || 0) + 1
    attemptsByCode.set(code, count)
    activeCode = code
    if (!firstCode) firstCode = code
    if (onSecondPass && code !== firstCode && count === 1) {
      await onSecondPass(code)
    }
    if (onBeforeRetryFetch && count === 2) {
      await onBeforeRetryFetch(code)
    }
    return { code, count }
  }

  vi.stubGlobal('fetch', async (input) => {
    const url = new URL(String(input))
    const params = url.searchParams
    const dataset = params.get('dataset')
    if (dataset === 'TaiwanStockShareholding') {
      const code = params.get('data_id')
      if (emptyCodes.has(code)) {
        return Response.json({ status: 200, msg: 'success', data: [] })
      }
      const startDate = params.get('start_date')
      const endDate = params.get('end_date')
      const rangeUrl = new URL('https://fixture.invalid')
      rangeUrl.search = new URLSearchParams({
        dataset: 'shareholding',
        code,
        start_date: startDate,
        end_date: endDate,
      }).toString()
      const dates = warmFixture(rangeUrl, { weekdaysOnly: true })
        .data.map((r) => r.date)
        .filter(
          (date) =>
            !(
              retryMissingTargetDay &&
              code === firstCode &&
              (attemptsByCode.get(code) || 1) >= 2 &&
              date === day
            )
        )
      return Response.json({
        status: 200,
        msg: 'success',
        data: buildDatasetRows('shareholding', code, dates),
      })
    }
    const parsed = parseOfficialDate(params)
    if (!parsed) throw new Error(`unexpected request: ${url}`)
    const currentCode = activeCode
    const attempt = currentCode ? attemptsByCode.get(currentCode) || 1 : 1
    const isDelayedFirst =
      (currentCode === firstCode && delayAttempts.includes(attempt)) ||
      (delayCodeFirstAttempt.has(currentCode) && attempt === 1) ||
      (delayCodeRetryAttempt.has(currentCode) && attempt === 2)
    if (isDelayedFirst) {
      await fakeDelay(delayMs)
    }
    if (officialFailCodes.has(currentCode)) {
      return new Response('', { status: 500 })
    }
    // First code is OTC (not in TWSE, present in TPEx); other codes are listed (present in TWSE).
    const isListedMatch = currentCode !== firstCode && !parsed.isOtc
    const isOtcMatch = currentCode === firstCode && parsed.isOtc
    const isMissingToday =
      retryMissingTargetDay && currentCode === firstCode && attempt >= 2 && parsed.date === day
    const found = !emptyCodes.has(currentCode) && (isListedMatch || isOtcMatch) && !isMissingToday
    const foreignShareRatio = ratioForAttempt ? ratioForAttempt(currentCode, attempt) : 2
    const row = [
      ...(parsed.isOtc
        ? ['', currentCode, `Stock${currentCode}`]
        : [currentCode, `Stock${currentCode}`, '']),
      100,
      98,
      2,
      98,
      foreignShareRatio,
      100,
    ]
    const table = { date: parsed.raw, data: found ? [row] : [] }
    return Response.json(parsed.isOtc ? { tables: [table] } : { stat: 'OK', ...table })
  })

  return {
    attemptsByCode,
    getFirstCode: () => firstCode,
    async attachInternalFetchSpy() {
      const transport = await import('../../scripts/cron/in-process.mjs')
      const realInternalFetch = transport.internalFetch
      return vi.spyOn(transport, 'internalFetch').mockImplementation(async (input, init = {}) => {
        const url = new URL(String(input))
        if (url.pathname === '/api/finmind') {
          await recordWarmCall(input)
        }
        return realInternalFetch(input, init)
      })
    },
  }
}

describe('FinMind warmer timeout retry', () => {
  it('reproduces the 12/24 OTC >30s timeout and recovers on single end-of-pass retry with retriedCount: 1', async () => {
    const codes = ['9701', '2330']
    await writeTrackedRoster(codes)
    const harness = setupShareholdingIncident({ codes, delayAttempts: [1], delayMs: 1500 })
    await harness.attachInternalFetchSpy()

    const exit = await driveTimers(runWarmCron('warm-finmind-dataset@shareholding', runAt))

    const firstCode = harness.getFirstCode()
    const otherCode = codes.find((c) => c !== firstCode)
    expect(exit).toBe(0)
    expect(harness.attemptsByCode.get(firstCode)).toBe(2)
    expect(harness.attemptsByCode.get(otherCode)).toBe(1)
    expect(fs.existsSync(dayFile('shareholding', firstCode))).toBe(true)
    expect(fs.existsSync(dayFile('shareholding', otherCode))).toBe(true)
    expect(readJson(receiptPath('shareholding'))).toMatchObject({
      job: 'warm-finmind-dataset@shareholding',
      day,
      ok: true,
      retriedCount: 1,
    })
  })

  it('exits 3 with no receipt when the first stock times out on both initial pass and retry', async () => {
    const codes = ['9701', '2330']
    await writeTrackedRoster(codes)
    const harness = setupShareholdingIncident({ codes, delayAttempts: [1, 2], delayMs: 1500 })
    await harness.attachInternalFetchSpy()

    const exit = await driveTimers(runWarmCron('warm-finmind-dataset@shareholding', runAt))

    const firstCode = harness.getFirstCode()
    expect(exit).toBe(3)
    expect(harness.attemptsByCode.get(firstCode)).toBe(2)
    expect(fs.existsSync(receiptPath('shareholding'))).toBe(false)
    const marker = readJson(path.join(root, 'last-success-warm-finmind-shareholding.json'))
    expect(marker.lastAttemptStatus).toBe('failed')
    expect(marker.reason.failures).toBe(1)
  })

  it('exits 3 when timed-out first shareholding attempt wrote today file but retry is missing today', async () => {
    const codes = ['9701', '2330']
    await writeTrackedRoster(codes)
    const harness = setupShareholdingIncident({
      codes,
      delayAttempts: [1],
      delayMs: 1500,
      retryMissingTargetDay: true,
    })
    await harness.attachInternalFetchSpy()

    const exit = await driveTimers(runWarmCron('warm-finmind-dataset@shareholding', runAt))

    const firstCode = harness.getFirstCode()
    expect(exit).toBe(3)
    // First timed-out attempt really wrote today's day-cache file before internalFetch threw.
    expect(fs.existsSync(dayFile('shareholding', firstCode))).toBe(true)
    expect(harness.attemptsByCode.get(firstCode)).toBe(2)
    expect(fs.existsSync(receiptPath('shareholding'))).toBe(false)
  })

  it.each([
    ['different content (B !== A)', (code, attempt) => (attempt >= 2 ? 7 : 2)],
    ['identical content (B === A)', () => 2],
  ])(
    'exits 3 when timed-out attempt wrote A and retry returns %s but target-day cache write fails',
    async (_label, ratioForAttempt) => {
      const codes = ['9701', '2330']
      await writeTrackedRoster(codes)
      const harness = setupShareholdingIncident({
        codes,
        delayAttempts: [1],
        delayMs: 1500,
        ratioForAttempt,
        onBeforeRetryFetch: (code) => {
          const dir = path.dirname(dayFile('shareholding', code))
          readonlyDirs.add(dir)
          fs.chmodSync(dir, 0o500)
        },
      })
      await harness.attachInternalFetchSpy()

      const exit = await driveTimers(runWarmCron('warm-finmind-dataset@shareholding', runAt))

      const firstCode = harness.getFirstCode()
      expect(exit).toBe(3)
      expect(harness.attemptsByCode.get(firstCode)).toBe(2)
      expect(fs.existsSync(receiptPath('shareholding'))).toBe(false)
      expect(readJson(dayFile('shareholding', firstCode)).row.foreignShareRatio).toBe(2)
      const markerPath = path.join(root, 'last-success-warm-finmind-shareholding.json')
      const markerRaw = fs.readFileSync(markerPath, 'utf8')
      const marker = JSON.parse(markerRaw)
      expect(marker.lastAttemptStatus).toBe('failed')
      expect(marker.reason.cacheMissing).toBe(1)
      expect(markerRaw).not.toContain('9701')
      expect(markerRaw).not.toContain('2330')
    }
  )

  it('exits 3 on non-shareholding dataset when timed-out attempt wrote today file but retry returns older rows only', async () => {
    const codes = ['2330', '2317']
    await writeTrackedRoster(codes)
    const attemptsByCode = new Map()
    let firstCode = null

    vi.stubGlobal('fetch', async (input) => {
      const url = new URL(String(input))
      const code = url.searchParams.get('data_id')
      const startDate = url.searchParams.get('start_date')
      const endDate = url.searchParams.get('end_date')
      const rangeUrl = new URL('https://fixture.invalid')
      rangeUrl.search = new URLSearchParams({
        dataset: 'price',
        code,
        start_date: startDate,
        end_date: endDate,
      }).toString()
      const dates = warmFixture(rangeUrl, { weekdaysOnly: true }).data.map((r) => r.date)
      const attempt = attemptsByCode.get(code) || 1
      const filteredDates =
        code === firstCode && attempt >= 2 ? dates.filter((d) => d !== day) : dates
      return Response.json({
        status: 200,
        msg: 'success',
        data: buildDatasetRows('price', code, filteredDates),
      })
    })

    const transport = await import('../../scripts/cron/in-process.mjs')
    const realInternalFetch = transport.internalFetch
    vi.spyOn(transport, 'internalFetch').mockImplementation(async (input, init = {}) => {
      const url = new URL(String(input))
      if (url.pathname === '/api/finmind') {
        const code = url.searchParams.get('code')
        const count = (attemptsByCode.get(code) || 0) + 1
        attemptsByCode.set(code, count)
        if (!firstCode) firstCode = code
        if (code === firstCode && count === 1) {
          const response = await realInternalFetch(input, {})
          await fakeDelay(31_000)
          init.signal?.throwIfAborted()
          return response
        }
      }
      return realInternalFetch(input, init)
    })

    const exit = await driveTimers(runWarmCron('warm-finmind-dataset@price', runAt))

    expect(exit).toBe(3)
    expect(fs.existsSync(dayFile('price', firstCode))).toBe(true)
    expect(attemptsByCode.get(firstCode)).toBe(2)
    expect(fs.existsSync(receiptPath('price'))).toBe(false)
  })

  it('does not retry non-timeout failures (HTTP 500, malformed JSON, degraded, network error, partial)', async () => {
    const { runWarmer, shouldMarkWarmSuccess } =
      await import('../../api/cron/warm-finmind-dataset.js')
    const cases = [
      ['HTTP 500', async () => ({ ok: false, status: 500 })],
      [
        'malformed 2xx JSON',
        async () => ({
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError('Unexpected token <')
          },
        }),
      ],
      [
        'degraded response',
        async () => ({
          ok: true,
          status: 200,
          json: async () => ({ success: true, degraded: true, data: [] }),
        }),
      ],
      [
        'network error',
        async () => {
          throw new Error('network down')
        },
      ],
      [
        'partial upstream errors',
        async (url) => ({
          ok: true,
          status: 200,
          json: async () => ({
            ...warmFixture(url, { weekdaysOnly: true }),
            errors: [{ date: day, reason: 'http-5xx' }],
          }),
        }),
      ],
    ]

    for (const [label, handler] of cases) {
      const fetchImpl = vi.fn(handler)
      const result = await runWarmer({
        dataset: 'shareholding',
        codes: ['2330'],
        origin: 'https://internal.invalid',
        now: runAt,
        perStockPauseMs: 0,
        fetchImpl,
      })
      expect(fetchImpl, label).toHaveBeenCalledTimes(1)
      expect(result.retriedCount, label).toBeUndefined()
      expect(shouldMarkWarmSuccess(result), label).toBe(false)
    }
  })

  async function seedOtherDatasetsWithRealWriter(codes) {
    const { writeDayCacheRange } = await import('../../api/_lib/finmind-day-cache.js')
    for (const dataset of ['price', 'institutional', 'margin', 'valuation']) {
      for (const code of codes) {
        await writeDayCacheRange(cache, dataset, code, {
          startDate: day,
          endDate: day,
          rows: [{ date: day, close: 100 }],
          now: runAt,
        })
      }
    }
  }

  function runProdCheck() {
    const offline = "globalThis.fetch = async () => { throw new Error('offline') }"
    return spawnSync(
      process.execPath,
      [
        '--import',
        'data:text/javascript,' + encodeURIComponent(offline),
        'scripts/prod-check.mjs',
        '--data-dir',
        root,
        '--log-dir',
        path.join(root, 'logs'),
        '--now',
        `${day}T23:59:00+08:00`,
      ],
      { env: { HOME: root }, encoding: 'utf8', timeout: 16000 }
    )
  }

  it('fails with exit 3 and turns prod-check finmind-day-cache red when one stock is truly empty', async () => {
    const codes = ['2330', '2317']
    await writeTrackedRoster(codes)
    await seedOtherDatasetsWithRealWriter(codes)

    const harness = setupShareholdingIncident({
      codes,
      delayAttempts: [],
      emptyCodes: new Set(['2317']),
      officialFailCodes: new Set(['2317']),
    })
    await harness.attachInternalFetchSpy()

    const exit = await driveTimers(runWarmCron('warm-finmind-dataset@shareholding', runAt))

    expect(exit).toBe(3)
    expect(fs.existsSync(receiptPath('shareholding'))).toBe(false)
    expect(fs.existsSync(dayFile('shareholding', '2317'))).toBe(false)
    expect(fs.existsSync(dayFile('shareholding', '2330'))).toBe(true)

    const { status, stdout, stderr } = runProdCheck()
    expect(status, stderr).toBe(0)
    expect(stdout).not.toContain('2330')
    expect(stdout).not.toContain('2317')
    const item = JSON.parse(stdout).items.find((row) => row.id === 'finmind-day-cache')
    expect(item.status).toBe('stale')
    expect(item.detail).toContain('shareholding 1 檔無日檔')
  })

  it('fails with exit 3 and turns prod-check red when a timed-out stock still lacks valid data on retry', async () => {
    const codes = ['2330', '2317']
    await writeTrackedRoster(codes)
    await seedOtherDatasetsWithRealWriter(codes)

    const harness = setupShareholdingIncident({
      codes,
      delayAttempts: [],
      delayCodeFirstAttempt: new Set(['2317']),
      delayMs: 1500,
      emptyCodes: new Set(['2317']),
      officialFailCodes: new Set(['2317']),
    })
    await harness.attachInternalFetchSpy()

    const exit = await driveTimers(runWarmCron('warm-finmind-dataset@shareholding', runAt))

    expect(harness.attemptsByCode.get('2317')).toBe(2)
    expect(harness.attemptsByCode.get('2330')).toBe(1)
    expect(exit).toBe(3)
    expect(fs.existsSync(receiptPath('shareholding'))).toBe(false)
    expect(fs.existsSync(dayFile('shareholding', '2317'))).toBe(false)
    expect(fs.existsSync(dayFile('shareholding', '2330'))).toBe(true)

    const { status, stdout, stderr } = runProdCheck()
    expect(status, stderr).toBe(0)
    expect(stdout).not.toContain('2330')
    expect(stdout).not.toContain('2317')
    const item = JSON.parse(stdout).items.find((row) => row.id === 'finmind-day-cache')
    expect(item.status).toBe('stale')
    expect(item.detail).toContain('shareholding 1 檔無日檔')
  })

  it('skips retry and exits 3 when the whole-run budget threshold is exceeded', async () => {
    const codes = ['9701', '2330']
    await writeTrackedRoster(codes)
    const harness = setupShareholdingIncident({
      codes,
      delayAttempts: [1],
      delayMs: 1500,
      onSecondPass: () => {
        // Push elapsed time past WARM_RUN_BUDGET_MS - WARM_RUN_RESERVE_MS (1,500,000 ms).
        vi.setSystemTime(Date.now() + 1_501_000)
      },
    })
    await harness.attachInternalFetchSpy()

    const exit = await driveTimers(runWarmCron('warm-finmind-dataset@shareholding', runAt))

    const firstCode = harness.getFirstCode()
    expect(exit).toBe(3)
    expect(harness.attemptsByCode.get(firstCode)).toBe(1)
    expect(fs.existsSync(receiptPath('shareholding'))).toBe(false)
    const marker = readJson(path.join(root, 'last-success-warm-finmind-shareholding.json'))
    expect(marker.lastAttemptStatus).toBe('failed')
    expect(marker.reason.failures).toBe(1)
  })

  it('omits retriedCount from the receipt on a clean run without timeouts', async () => {
    const codes = ['9701', '2330']
    await writeTrackedRoster(codes)
    const harness = setupShareholdingIncident({ codes, delayAttempts: [] })
    await harness.attachInternalFetchSpy()

    const exit = await driveTimers(runWarmCron('warm-finmind-dataset@shareholding', runAt))

    expect(exit).toBe(0)
    const receipt = readJson(receiptPath('shareholding'))
    expect(receipt).toMatchObject({ job: 'warm-finmind-dataset@shareholding', day, ok: true })
    expect(Object.hasOwn(receipt, 'retriedCount')).toBe(false)
  })

  it('retries each of three timed-out stocks once and exits 3 with failures: 1 when one fails again', async () => {
    const codes = ['2330', '2317', '2454']
    await writeTrackedRoster(codes)
    const harness = setupShareholdingIncident({
      codes,
      delayAttempts: [],
      delayCodeFirstAttempt: new Set(codes),
      delayCodeRetryAttempt: new Set(['2454']),
      // Listed stocks only query TWSE (13 waves at concurrency 5): 13 * 3000ms = 39s > 30s.
      delayMs: 3000,
    })
    await harness.attachInternalFetchSpy()

    const exit = await driveTimers(runWarmCron('warm-finmind-dataset@shareholding', runAt))

    expect(exit).toBe(3)
    for (const code of codes) {
      expect(harness.attemptsByCode.get(code), code).toBe(2)
    }
    expect(fs.existsSync(receiptPath('shareholding'))).toBe(false)
    const marker = readJson(path.join(root, 'last-success-warm-finmind-shareholding.json'))
    expect(marker.lastAttemptStatus).toBe('failed')
    expect(marker.reason.failures).toBe(1)
  })

  it.each(warmDatasets)(
    'retries a timed-out first stock once for %s and writes retriedCount: 1',
    async (dataset) => {
      // margin's publish uncertainty window ends at 22:00 TPE (scheduled at 22:05).
      const datasetRunAt = dataset === 'margin' ? new Date('2026-12-24T22:05:00+08:00') : runAt
      vi.setSystemTime(datasetRunAt)
      const codes = ['2330', '2317']
      await writeTrackedRoster(codes)
      const attemptsByCode = new Map()
      let firstCode = null
      let activeCode = null

      vi.stubGlobal('fetch', async (input) => {
        const url = new URL(String(input))
        const params = url.searchParams
        if (params.has('dataset')) {
          const code = params.get('data_id')
          const startDate = params.get('start_date')
          const endDate = params.get('end_date')
          const rangeUrl = new URL('https://fixture.invalid')
          rangeUrl.search = new URLSearchParams({
            dataset,
            code,
            start_date: startDate,
            end_date: endDate,
          }).toString()
          const dates = warmFixture(rangeUrl, { weekdaysOnly: true }).data.map((r) => r.date)
          return Response.json({
            status: 200,
            msg: 'success',
            data: buildDatasetRows(dataset, code, dates),
          })
        }
        if (url.pathname.includes('MI_MARGN')) {
          // Exact TWSE MI_MARGN no-data shape so margin falls through cleanly to FinMind.
          return Response.json({ stat: '很抱歉，沒有符合條件的資料' })
        }
        if (url.pathname.includes('margin/balance')) {
          return Response.json({ tables: [{ data: [] }] })
        }
        const parsed = parseOfficialDate(params)
        if (!parsed) throw new Error(`unexpected request: ${url}`)
        const currentCode = activeCode
        const table = {
          date: parsed.raw,
          data:
            dataset === 'shareholding' && !parsed.isOtc
              ? [[currentCode, `Stock${currentCode}`, '', 100, 98, 2, 98, 2, 100]]
              : [],
        }
        return Response.json(parsed.isOtc ? { tables: [table] } : { stat: 'OK', ...table })
      })

      const transport = await import('../../scripts/cron/in-process.mjs')
      const realInternalFetch = transport.internalFetch
      vi.spyOn(transport, 'internalFetch').mockImplementation(async (input, init = {}) => {
        const url = new URL(String(input))
        if (url.pathname === '/api/finmind') {
          const code = url.searchParams.get('code')
          const count = (attemptsByCode.get(code) || 0) + 1
          attemptsByCode.set(code, count)
          activeCode = code
          if (!firstCode) firstCode = code
          if (code === firstCode && count === 1) {
            const response = await realInternalFetch(input, {})
            await fakeDelay(31_000)
            init.signal?.throwIfAborted()
            return response
          }
        }
        return realInternalFetch(input, init)
      })

      const exit = await driveTimers(runWarmCron(`warm-finmind-dataset@${dataset}`, datasetRunAt))

      expect(exit).toBe(0)
      expect(attemptsByCode.get(firstCode)).toBe(2)
      expect(readJson(receiptPath(dataset))).toMatchObject({
        job: `warm-finmind-dataset@${dataset}`,
        day,
        ok: true,
        retriedCount: 1,
      })
    }
  )
})

describe('shareholding warrant empty responses', () => {
  it.each([
    ['unexpired warrant', '099991', { date: '2026-11-02', end_date: '2027-03-31' }],
    ['expired warrant', '099992', { date: '2026-05-19', end_date: '2026-11-19' }],
  ])(
    'passes via provider-reported-empty for %s when official and FinMind are empty',
    async (_label, code, issue) => {
      await writeTrackedRoster([code])
      const queries = []
      vi.stubGlobal('fetch', async (input) => {
        const url = new URL(String(input))
        const dataset = url.searchParams.get('dataset')
        queries.push(dataset)
        if (dataset === 'TaiwanStockInfoWithWarrantSummary') {
          return Response.json({
            status: 200,
            msg: 'success',
            data: [{ stock_id: code, ...issue }],
          })
        }
        if (dataset === 'TaiwanStockShareholding') {
          return Response.json({ status: 200, msg: 'success', data: [] })
        }
        throw new Error(`unexpected request: ${url}`)
      })

      const exit = await driveTimers(runWarmCron('warm-finmind-dataset@shareholding', runAt))

      expect(exit).toBe(0)
      expect(queries).toEqual(['TaiwanStockShareholding'])
      const receipt = readJson(receiptPath('shareholding'))
      expect(receipt).toMatchObject({
        job: 'warm-finmind-dataset@shareholding',
        day,
        ok: true,
        confirmedEmptyEvidence: [{ code, reason: 'provider-reported-empty' }],
      })
      expect(Object.hasOwn(receipt, 'retriedCount')).toBe(false)
    }
  )
})

describe('shareholding warmer on non-trading days', () => {
  it.each([
    ['Christmas holiday', new Date('2026-12-25T21:35:00+08:00')],
    ['New Year holiday', new Date('2027-01-01T21:35:00+08:00')],
    ['weekend', new Date('2026-12-26T21:35:00+08:00')],
  ])('skips without fetching or writing a receipt on %s', async (_label, at) => {
    const fetchSpy = vi.fn(() => {
      throw new Error('must not fetch on closed day')
    })
    vi.stubGlobal('fetch', fetchSpy)
    const exit = await runWarmCron('warm-finmind-dataset@shareholding', at)
    expect(exit).toBe(0)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(fs.existsSync(path.join(root, 'cron-runs'))).toBe(false)
  })
})
