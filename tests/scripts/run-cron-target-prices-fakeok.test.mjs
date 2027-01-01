// @vitest-environment node
// PD-104 U1: collect-target-prices must not write an empty snapshot or mark success
// when every attempted target-price source fails. Driven end-to-end through run-cron.mjs
// with real local stores, real internalFetch, and real runAnalystReportsPipeline.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runCron } from '../../scripts/cron/run-cron.mjs'
import {
  buildTrackedStocksSnapshot,
  writeTrackedStocksSnapshot,
} from '../../api/_lib/tracked-stocks.js'
import { readTargetPriceSnapshot } from '../../api/_lib/target-prices-store.js'
import { readAnalystReportsSnapshot } from '../../api/_lib/analyst-reports-store.js'
import { readLastSuccess } from '../../api/_lib/last-success-store.js'

const DAY_PRIOR = '2026-12-30'
const DAY_EVENT = '2026-12-31'
const DAY_CLOSED = '2026-12-26' // Saturday
const NOW_PRIOR = new Date(`${DAY_PRIOR}T17:30:00+08:00`)
const NOW_EVENT = new Date(`${DAY_EVENT}T17:30:00+08:00`)
const NOW_CLOSED = new Date(`${DAY_CLOSED}T17:30:00+08:00`)

const STOCKS = [
  { code: '2330', name: '台積電', type: '股票' },
  { code: '2454', name: '聯發科', type: '股票' },
]

const GOOGLE_SEARCH_PREFIX = 'https://news.google.com/rss/search?'
const CNYES_API_PREFIX = 'https://marketinfo.api.cnyes.com/'
const CMONEY_PREFIX = 'https://www.cmoney.tw/'
const GEMINI_API_PREFIX = 'https://generativelanguage.googleapis.com/'

const EMPTY_RSS_XML =
  '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Google News</title></channel></rss>'

function rssWithTargetXml(code, name, target, pubDate = 'Wed, 30 Dec 2026 02:00:00 GMT') {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Google News</title><item><title>${code} ${name} 目標價上看 ${target} 元</title><link>https://example.test/news/${code}-${target}</link><pubDate>${pubDate}</pubDate><description>${name}(${code}) 券商維持買進，目標價上看 ${target} 元</description><source>經濟日報</source></item></channel></rss>`
}

function cnyesAggregateResponse(code, { median, mean, low, high, count, rateDate }) {
  return new Response(
    JSON.stringify({
      statusCode: 200,
      data: {
        symbolId: `TWS:${code}:STOCK`,
        rateDate,
        feMedian: median,
        feMean: mean,
        feLow: low,
        feHigh: high,
        numEst: count,
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  )
}

function xmlResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/rss+xml; charset=utf-8' },
  })
}

function detectCodeFromUrl(url) {
  if (url.includes('2330')) return '2330'
  if (url.includes('2454')) return '2454'
  return null
}

function installFetchRouter(handlers) {
  const fetchSpy = vi.fn(async (input, init) => {
    const url = String(input)
    const code = detectCodeFromUrl(url)
    if (url.startsWith(GOOGLE_SEARCH_PREFIX)) {
      return handlers.rss(code, url, init)
    }
    if (url.startsWith(CNYES_API_PREFIX)) {
      return handlers.cnyes(code, url, init)
    }
    if (url.startsWith(CMONEY_PREFIX) && handlers.cmoney) {
      return handlers.cmoney(code, url, init)
    }
    if (url.startsWith(GEMINI_API_PREFIX) && handlers.gemini) {
      return handlers.gemini(code, url, init)
    }
    throw new Error(`unexpected external fetch: ${url}`)
  })
  vi.stubGlobal('fetch', fetchSpy)
  return fetchSpy
}

async function setupWorkspace(root, now) {
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
  vi.stubEnv('WORKSPACE_ROOT', root)
  vi.stubEnv('USE_GEMINI_GROUNDING', '')
  vi.stubEnv('USE_CMONEY_NOTES', '')
  vi.stubEnv('AI_API_KEY', '')
  vi.stubEnv('ANTHROPIC_API_KEY', '')
  vi.stubEnv('GEMINI_API_KEY', '')
  vi.stubEnv('BRIDGE_BASE_URL', '')
  vi.stubEnv('BRIDGE_INTERNAL_TOKEN', '')

  await writeTrackedStocksSnapshot(
    'me',
    buildTrackedStocksSnapshot({
      portfolioId: 'me',
      stocks: STOCKS,
      now,
    })
  )
}

function healthyHandlersForDay(day, targetDelta = 0) {
  const pubDate =
    day === DAY_PRIOR ? 'Wed, 30 Dec 2026 02:00:00 GMT' : 'Thu, 31 Dec 2026 02:00:00 GMT'
  return {
    rss: (code) => {
      if (code === '2330')
        return xmlResponse(rssWithTargetXml('2330', '台積電', 1500 + targetDelta, pubDate))
      if (code === '2454')
        return xmlResponse(rssWithTargetXml('2454', '聯發科', 1800 + targetDelta, pubDate))
      return xmlResponse(EMPTY_RSS_XML)
    },
    cnyes: (code) => {
      if (code === '2330') {
        return cnyesAggregateResponse('2330', {
          median: 1520 + targetDelta,
          mean: 1530 + targetDelta,
          low: 1300,
          high: 1800,
          count: 20,
          rateDate: day,
        })
      }
      if (code === '2454') {
        return cnyesAggregateResponse('2454', {
          median: 1820 + targetDelta,
          mean: 1830 + targetDelta,
          low: 1500,
          high: 2100,
          count: 15,
          rateDate: day,
        })
      }
      return new Response('', { status: 404 })
    },
  }
}

async function seedPriorGoodDay(root) {
  await setupWorkspace(root, NOW_PRIOR)
  vi.setSystemTime(NOW_PRIOR)
  installFetchRouter(healthyHandlersForDay(DAY_PRIOR, 0))
  const exitCode = await runCron(['collect-target-prices'], { now: NOW_PRIOR })
  expect(exitCode).toBe(0)
}

function readRawFile(root, rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

function receiptPath(root, day) {
  return path.join(root, 'cron-runs', 'collect-target-prices', `${day}.json`)
}

describe('PD-104 U1: collect-target-prices via run-cron.mjs', () => {
  const roots = []
  let warnSpy
  let errorSpy

  function createRoot() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-target-fakeok-'))
    roots.push(dir)
    return dir
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    warnSpy.mockRestore()
    errorSpy.mockRestore()
    while (roots.length) {
      fs.rmSync(roots.pop(), { recursive: true, force: true })
    }
  })

  it('1) all sources fail (RSS HTTP 503 + Cnyes 503): exit 3, no receipt, failure marker, prior snapshots untouched', async () => {
    const root = createRoot()
    await seedPriorGoodDay(root)

    const beforeTp2330 = readRawFile(root, 'target-prices/2330.json')
    const beforeTp2454 = readRawFile(root, 'target-prices/2454.json')
    const beforeAr2330 = readRawFile(root, 'analyst-reports/2330.json')
    const beforeAr2454 = readRawFile(root, 'analyst-reports/2454.json')
    const beforeMarker = await readLastSuccess('collect-target-prices', null, {
      accessOverride: 'private',
    })

    vi.setSystemTime(NOW_EVENT)
    installFetchRouter({
      rss: () => new Response('upstream unavailable', { status: 503 }),
      cnyes: () => new Response('upstream unavailable', { status: 503 }),
    })

    const exitCode = await runCron(['collect-target-prices'], { now: NOW_EVENT })

    expect(exitCode).toBe(3)
    expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(false)
    expect(readRawFile(root, 'target-prices/2330.json')).toBe(beforeTp2330)
    expect(readRawFile(root, 'target-prices/2454.json')).toBe(beforeTp2454)
    expect(readRawFile(root, 'analyst-reports/2330.json')).toBe(beforeAr2330)
    expect(readRawFile(root, 'analyst-reports/2454.json')).toBe(beforeAr2454)

    const marker = await readLastSuccess('collect-target-prices', null, {
      accessOverride: 'private',
    })
    expect(marker).toMatchObject({
      lastAttemptStatus: 'failed',
      lastSuccessAt: beforeMarker.lastSuccessAt,
    })
  })

  it('1b) all sources time out (RSS 3/3 timeout + Cnyes timeout): exit 3, no receipt, prior snapshots untouched', async () => {
    const root = createRoot()
    await seedPriorGoodDay(root)

    const beforeTp2330 = readRawFile(root, 'target-prices/2330.json')
    const beforeAr2330 = readRawFile(root, 'analyst-reports/2330.json')

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(NOW_EVENT)
    const hangOnSignal = (_code, _url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted', 'AbortError'))
        )
      })
    installFetchRouter({
      rss: hangOnSignal,
      cnyes: hangOnSignal,
    })

    let settled = false
    const pending = runCron(['collect-target-prices'], { now: NOW_EVENT }).finally(() => {
      settled = true
    })
    // Yield to real fs I/O via setImmediate between fake timer steps until runCron settles.
    while (!settled) {
      await new Promise((resolve) => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(1000)
    }
    const exitCode = await pending

    expect(exitCode).toBe(3)
    expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(false)
    expect(readRawFile(root, 'target-prices/2330.json')).toBe(beforeTp2330)
    expect(readRawFile(root, 'analyst-reports/2330.json')).toBe(beforeAr2330)
  })

  it('2) partial failure (2330 ok, 2454 all sources fail): 2330 updates, 2454 prior untouched, exit 3 per jobs.mjs', async () => {
    const root = createRoot()
    await seedPriorGoodDay(root)

    const beforeTp2454 = readRawFile(root, 'target-prices/2454.json')
    const beforeAr2454 = readRawFile(root, 'analyst-reports/2454.json')
    const beforeMarker = await readLastSuccess('collect-target-prices', null, {
      accessOverride: 'private',
    })

    vi.setSystemTime(NOW_EVENT)
    const healthy = healthyHandlersForDay(DAY_EVENT, 50)
    installFetchRouter({
      rss: (code, url, init) =>
        code === '2330'
          ? healthy.rss(code, url, init)
          : new Response('<html>consent</html>', { status: 200 }),
      cnyes: (code, url, init) =>
        code === '2330'
          ? healthy.cnyes(code, url, init)
          : Promise.reject(new TypeError('fetch failed')),
    })

    const exitCode = await runCron(['collect-target-prices'], { now: NOW_EVENT })

    expect(exitCode).toBe(3)
    expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(false)

    // 2330 updated to day 2's fresh target
    const tp2330 = await readTargetPriceSnapshot('2330')
    expect(tp2330.targets.reports[0].target).toBe(1550)

    // 2454 kept day 1's snapshot untouched
    expect(readRawFile(root, 'target-prices/2454.json')).toBe(beforeTp2454)
    expect(readRawFile(root, 'analyst-reports/2454.json')).toBe(beforeAr2454)

    const marker = await readLastSuccess('collect-target-prices', null, {
      accessOverride: 'private',
    })
    expect(marker).toMatchObject({
      lastAttemptStatus: 'failed',
      lastSuccessAt: beforeMarker.lastSuccessAt,
    })
  })

  it('3) truly no new reports (RSS valid empty search, Cnyes 503): exit 0, writes receipt and success marker', async () => {
    const root = createRoot()
    await seedPriorGoodDay(root)

    vi.setSystemTime(NOW_EVENT)
    installFetchRouter({
      rss: () => xmlResponse(EMPTY_RSS_XML),
      cnyes: () => new Response('down', { status: 503 }),
    })

    const exitCode = await runCron(['collect-target-prices'], { now: NOW_EVENT })

    expect(exitCode).toBe(0)
    expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(true)

    const tp2330 = await readTargetPriceSnapshot('2330')
    expect(tp2330.targets.reports).toEqual([])
    expect(tp2330.targets.coverageState).toBe('none')

    const ar2330 = await readAnalystReportsSnapshot('2330')
    expect(ar2330.rssSourceHealth.failed).toEqual([])
    expect(ar2330.rssSourceHealth.sources.map((s) => s.outcome)).toEqual([
      'empty',
      'empty',
      'empty',
    ])

    const marker = await readLastSuccess('collect-target-prices', null, {
      accessOverride: 'private',
    })
    expect(marker).toMatchObject({
      lastAttemptStatus: 'success',
      lastSuccessAt: NOW_EVENT.toISOString(),
    })
  })

  it('3b) RSS all failed but Cnyes responds with aggregate: exit 0 and writes aggregate snapshot', async () => {
    const root = createRoot()
    await seedPriorGoodDay(root)

    vi.setSystemTime(NOW_EVENT)
    const healthy = healthyHandlersForDay(DAY_EVENT, 20)
    installFetchRouter({
      rss: () => new Response('rss down', { status: 503 }),
      cnyes: healthy.cnyes,
    })

    const exitCode = await runCron(['collect-target-prices'], { now: NOW_EVENT })

    expect(exitCode).toBe(0)
    expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(true)
    const tp2330 = await readTargetPriceSnapshot('2330')
    expect(tp2330.targets.coverageState).toBe('aggregate-only')
    expect(tp2330.targets.aggregate.medianTarget).toBe(1540)
  })

  it('4) normal run & closed day: normal trading day succeeds (exit 0); Saturday skips without writes', async () => {
    const root = createRoot()
    await setupWorkspace(root, NOW_CLOSED)
    vi.setSystemTime(NOW_CLOSED)
    const fetchSpy = installFetchRouter({
      rss: () => new Response('should not fetch', { status: 500 }),
      cnyes: () => new Response('should not fetch', { status: 500 }),
    })

    expect(await runCron(['collect-target-prices'], { now: NOW_CLOSED })).toBe(0)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(fs.existsSync(receiptPath(root, DAY_CLOSED))).toBe(false)

    // Normal trading day
    vi.setSystemTime(NOW_EVENT)
    installFetchRouter(healthyHandlersForDay(DAY_EVENT, 0))
    expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(0)
    expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(true)
    const tp2330 = await readTargetPriceSnapshot('2330')
    expect(tp2330.targets.reports[0].target).toBe(1500)
    expect(tp2330.targets.aggregate.medianTarget).toBe(1520)
  })

  it('5) fail once then run normally produces identical state to running normally once from scratch', async () => {
    const rootFailRecover = createRoot()
    await seedPriorGoodDay(rootFailRecover)

    vi.setSystemTime(NOW_EVENT)
    installFetchRouter({
      rss: () => new Response('rss down', { status: 503 }),
      cnyes: () => new Response('cnyes down', { status: 503 }),
    })
    expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(3)
    expect(fs.existsSync(receiptPath(rootFailRecover, DAY_EVENT))).toBe(false)

    // Now sources recover at the same timestamp
    installFetchRouter(healthyHandlersForDay(DAY_EVENT, 80))
    expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(0)

    // Control: fresh workspace with same day-1 seed, running day-2 normally once
    const rootClean = createRoot()
    await seedPriorGoodDay(rootClean)

    vi.setSystemTime(NOW_EVENT)
    installFetchRouter(healthyHandlersForDay(DAY_EVENT, 80))
    expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(0)

    for (const rel of [
      'target-prices/2330.json',
      'target-prices/2454.json',
      'analyst-reports/2330.json',
      'analyst-reports/2454.json',
      `cron-runs/collect-target-prices/${DAY_EVENT}.json`,
      'last-success-collect-target-prices.json',
    ]) {
      expect(JSON.parse(readRawFile(rootFailRecover, rel))).toEqual(
        JSON.parse(readRawFile(rootClean, rel))
      )
    }
  })

  it('6) HTTP handler returns 503 without overwriting analyst-reports when all sources fail', async () => {
    const root = createRoot()
    await seedPriorGoodDay(root)
    const beforeAr2330 = readRawFile(root, 'analyst-reports/2330.json')

    vi.setSystemTime(NOW_EVENT)
    installFetchRouter({
      rss: () => new Response('rss down', { status: 503 }),
      cnyes: () => new Response('cnyes down', { status: 503 }),
    })

    const { default: handler } = await import('../../api/analyst-reports.js')
    const res = {
      statusCode: 200,
      payload: null,
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v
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

    await handler(
      { method: 'POST', query: { refresh: '1' }, body: { code: '2330', name: '台積電' } },
      res
    )

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({ ok: false, code: 'ALL_TARGET_SOURCES_FAILED' })
    expect(readRawFile(root, 'analyst-reports/2330.json')).toBe(beforeAr2330)
  })

  it.each([
    [
      'HTTP 200 HTML error page',
      () =>
        new Response('<html><body>502 Bad Gateway</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    ],
    [
      'HTTP 200 body connection drop mid-read',
      () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new TypeError('terminated')
        },
      }),
    ],
    [
      'HTTP 200 wrong JSON shape (missing data)',
      () =>
        new Response(JSON.stringify({ error: 'rate limit' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ],
    [
      'HTTP 200 wrong JSON shape (data is array)',
      () =>
        new Response(JSON.stringify({ statusCode: 200, data: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ],
    [
      'HTTP 200 wrong JSON shape (statusCode 500)',
      () =>
        new Response(JSON.stringify({ statusCode: 500, data: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ],
    [
      'HTTP 200 inner malformed field ({numEst:4, feMedian:{value:100}})',
      () =>
        new Response(
          JSON.stringify({ statusCode: 200, data: { numEst: 4, feMedian: { value: 100 } } }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        ),
    ],
    [
      'HTTP 200 coerced boolean feMean (feMean: true)',
      () =>
        new Response(
          JSON.stringify({
            statusCode: 200,
            data: { numEst: 4, feMean: true, rateDate: DAY_EVENT },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        ),
    ],
    [
      'HTTP 200 coerced array feMean (feMean: [100])',
      () =>
        new Response(
          JSON.stringify({
            statusCode: 200,
            data: { numEst: 4, feMean: [100], rateDate: DAY_EVENT },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        ),
    ],
    [
      // R2 rule change (not a relaxation): when all 3 RSS queries fail, even a legitimate Cnyes 404
      // cannot corroborate an empty snapshot, so it fails closed and keeps prior snapshots intact.
      'legitimate HTTP 404 (no_target_data) with all 3 RSS down',
      () => new Response('', { status: 404 }),
    ],
  ])(
    '7) Major 1: 3/3 RSS down + Cnyes %s -> exit 3, old files untouched, then recover matches clean run',
    async (_label, makeCnyesResp) => {
      const rootFailRecover = createRoot()
      await seedPriorGoodDay(rootFailRecover)

      const beforeTp2330 = readRawFile(rootFailRecover, 'target-prices/2330.json')
      const beforeAr2330 = readRawFile(rootFailRecover, 'analyst-reports/2330.json')
      const beforeTp2454 = readRawFile(rootFailRecover, 'target-prices/2454.json')
      const beforeAr2454 = readRawFile(rootFailRecover, 'analyst-reports/2454.json')
      const beforeMarker = await readLastSuccess('collect-target-prices', null, {
        accessOverride: 'private',
      })

      vi.setSystemTime(NOW_EVENT)
      installFetchRouter({
        rss: () => new Response('rss down', { status: 503 }),
        cnyes: makeCnyesResp,
      })

      expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(3)
      expect(fs.existsSync(receiptPath(rootFailRecover, DAY_EVENT))).toBe(false)
      expect(readRawFile(rootFailRecover, 'target-prices/2330.json')).toBe(beforeTp2330)
      expect(readRawFile(rootFailRecover, 'analyst-reports/2330.json')).toBe(beforeAr2330)
      expect(readRawFile(rootFailRecover, 'target-prices/2454.json')).toBe(beforeTp2454)
      expect(readRawFile(rootFailRecover, 'analyst-reports/2454.json')).toBe(beforeAr2454)
      expect(
        await readLastSuccess('collect-target-prices', null, { accessOverride: 'private' })
      ).toMatchObject({
        lastAttemptStatus: 'failed',
        lastSuccessAt: beforeMarker.lastSuccessAt,
      })

      // 2nd run recovers cleanly and matches a single clean run from the same initial state
      installFetchRouter(healthyHandlersForDay(DAY_EVENT, 60))
      expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(0)

      const rootClean = createRoot()
      await seedPriorGoodDay(rootClean)
      vi.setSystemTime(NOW_EVENT)
      installFetchRouter(healthyHandlersForDay(DAY_EVENT, 60))
      expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(0)

      for (const rel of [
        'target-prices/2330.json',
        'target-prices/2454.json',
        'analyst-reports/2330.json',
        'analyst-reports/2454.json',
        `cron-runs/collect-target-prices/${DAY_EVENT}.json`,
        'last-success-collect-target-prices.json',
      ]) {
        expect(JSON.parse(readRawFile(rootFailRecover, rel))).toEqual(
          JSON.parse(readRawFile(rootClean, rel))
        )
      }
    }
  )

  it('7b) Major 1: 3/3 RSS down + Cnyes HTTP 200 body read timeout -> exit 3, old files untouched, then recover matches clean run', async () => {
    const rootFailRecover = createRoot()
    await seedPriorGoodDay(rootFailRecover)

    const beforeTp2330 = readRawFile(rootFailRecover, 'target-prices/2330.json')
    const beforeAr2330 = readRawFile(rootFailRecover, 'analyst-reports/2330.json')

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(NOW_EVENT)
    installFetchRouter({
      rss: () => new Response('rss down', { status: 503 }),
      cnyes: (_code, _url, init) => ({
        ok: true,
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted', 'AbortError'))
            )
          }),
      }),
    })

    let settled = false
    const pending = runCron(['collect-target-prices'], { now: NOW_EVENT }).finally(() => {
      settled = true
    })
    while (!settled) {
      await new Promise((resolve) => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(await pending).toBe(3)
    expect(fs.existsSync(receiptPath(rootFailRecover, DAY_EVENT))).toBe(false)
    expect(readRawFile(rootFailRecover, 'target-prices/2330.json')).toBe(beforeTp2330)
    expect(readRawFile(rootFailRecover, 'analyst-reports/2330.json')).toBe(beforeAr2330)

    // Switch back to Date-only fake timers for clean recovery comparison
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW_EVENT)
    installFetchRouter(healthyHandlersForDay(DAY_EVENT, 60))
    expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(0)

    const rootClean = createRoot()
    await seedPriorGoodDay(rootClean)
    vi.setSystemTime(NOW_EVENT)
    installFetchRouter(healthyHandlersForDay(DAY_EVENT, 60))
    expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(0)

    for (const rel of [
      'target-prices/2330.json',
      'target-prices/2454.json',
      'analyst-reports/2330.json',
      'analyst-reports/2454.json',
      `cron-runs/collect-target-prices/${DAY_EVENT}.json`,
      'last-success-collect-target-prices.json',
    ]) {
      expect(JSON.parse(readRawFile(rootFailRecover, rel))).toEqual(
        JSON.parse(readRawFile(rootClean, rel))
      )
    }
  })

  it.each([
    ['unparseable prose', '抱歉目前無法查詢'],
    ['missing reports key', '{"status":"ok"}'],
    ['inner malformed row ({"reports":[null]})', '{"reports":[null]}'],
  ])(
    '8) Major 1: 3/3 RSS down + Cnyes 503 + Gemini %s -> exit 3, old files untouched',
    async (_label, geminiText) => {
      const root = createRoot()
      await seedPriorGoodDay(root)
      const beforeTp2330 = readRawFile(root, 'target-prices/2330.json')
      const beforeAr2330 = readRawFile(root, 'analyst-reports/2330.json')

      vi.stubEnv('USE_GEMINI_GROUNDING', '1')
      vi.stubEnv('GEMINI_API_KEY', 'fixture-gemini-key')
      vi.setSystemTime(NOW_EVENT)
      installFetchRouter({
        rss: () => new Response('rss down', { status: 503 }),
        cnyes: () => new Response('cnyes down', { status: 503 }),
        gemini: () =>
          new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text: geminiText }] } }] }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          ),
      })

      expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(3)
      expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(false)
      expect(readRawFile(root, 'target-prices/2330.json')).toBe(beforeTp2330)
      expect(readRawFile(root, 'analyst-reports/2330.json')).toBe(beforeAr2330)
    }
  )

  // R2 rule change (strictening, not relaxation): when all 3 RSS queries fail, a non-RSS source
  // returning an empty result ({"reports":[]}) no longer counts as success because there is no
  // healthy RSS signal to corroborate it and no positive target price was obtained.
  it('8b) R2 rule: Gemini valid empty {"reports":[]} while 3/3 RSS & Cnyes fail -> exit 3, old files untouched', async () => {
    const root = createRoot()
    await seedPriorGoodDay(root)
    const beforeTp2330 = readRawFile(root, 'target-prices/2330.json')
    const beforeAr2330 = readRawFile(root, 'analyst-reports/2330.json')

    vi.stubEnv('USE_GEMINI_GROUNDING', '1')
    vi.stubEnv('GEMINI_API_KEY', 'fixture-gemini-key')
    vi.setSystemTime(NOW_EVENT)
    installFetchRouter({
      rss: () => new Response('rss down', { status: 503 }),
      cnyes: () => new Response('cnyes down', { status: 503 }),
      gemini: () =>
        new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"reports":[]}' }] } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        ),
    })

    expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(3)
    expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(false)
    expect(readRawFile(root, 'target-prices/2330.json')).toBe(beforeTp2330)
    expect(readRawFile(root, 'analyst-reports/2330.json')).toBe(beforeAr2330)
  })

  it.each([
    ['HTML error page missing notedatalist', '<html><body>Maintenance</body></html>'],
    ['broken JSON in notedatalist', '<script>var notedatalist = [broken] || [];</script>'],
  ])(
    '9) Major 1: 3/3 RSS down + Cnyes 503 + CMoney %s -> exit 3, old files untouched',
    async (_label, cmoneyHtml) => {
      const root = createRoot()
      await seedPriorGoodDay(root)
      const beforeTp2330 = readRawFile(root, 'target-prices/2330.json')
      const beforeAr2330 = readRawFile(root, 'analyst-reports/2330.json')

      vi.stubEnv('USE_CMONEY_NOTES', '1')
      vi.setSystemTime(NOW_EVENT)
      installFetchRouter({
        rss: () => new Response('rss down', { status: 503 }),
        cnyes: () => new Response('cnyes down', { status: 503 }),
        cmoney: () =>
          new Response(cmoneyHtml, { status: 200, headers: { 'content-type': 'text/html' } }),
      })

      expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(3)
      expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(false)
      expect(readRawFile(root, 'target-prices/2330.json')).toBe(beforeTp2330)
      expect(readRawFile(root, 'analyst-reports/2330.json')).toBe(beforeAr2330)
    }
  )

  it('9c) R2 inner corruption: CMoney tag list matches stock but article page is HTML maintenance page -> exit 3, old files untouched', async () => {
    const root = createRoot()
    await seedPriorGoodDay(root)
    const beforeTp2330 = readRawFile(root, 'target-prices/2330.json')
    const beforeAr2330 = readRawFile(root, 'analyst-reports/2330.json')

    vi.stubEnv('USE_CMONEY_NOTES', '1')
    vi.setSystemTime(NOW_EVENT)
    installFetchRouter({
      rss: () => new Response('rss down', { status: 503 }),
      cnyes: () => new Response('cnyes down', { status: 503 }),
      cmoney: (_code, url) => {
        if (url.includes('?tag=')) {
          return new Response(
            '<script>var notedatalist = [["https://www.cmoney.tw/notes/note-detail.aspx?nid=1","1：台積電(2330) 報告"],["https://www.cmoney.tw/notes/note-detail.aspx?nid=2","2：聯發科(2454) 報告"]] || [];</script>',
            { status: 200, headers: { 'content-type': 'text/html' } }
          )
        }
        return new Response('<html><body><h1>系統維護中</h1></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        })
      },
    })

    expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(3)
    expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(false)
    expect(readRawFile(root, 'target-prices/2330.json')).toBe(beforeTp2330)
    expect(readRawFile(root, 'analyst-reports/2330.json')).toBe(beforeAr2330)
  })

  // R2 rule change (strictening, not relaxation): when all 3 RSS queries fail, a CMoney list
  // without this stock yields no positive target price and cannot corroborate an empty snapshot.
  it('9b) R2 rule: CMoney valid notedatalist without this stock while 3/3 RSS & Cnyes fail -> exit 3, old files untouched', async () => {
    const root = createRoot()
    await seedPriorGoodDay(root)
    const beforeTp2330 = readRawFile(root, 'target-prices/2330.json')
    const beforeAr2330 = readRawFile(root, 'analyst-reports/2330.json')

    vi.stubEnv('USE_CMONEY_NOTES', '1')
    vi.setSystemTime(NOW_EVENT)
    installFetchRouter({
      rss: () => new Response('rss down', { status: 503 }),
      cnyes: () => new Response('cnyes down', { status: 503 }),
      cmoney: () =>
        new Response(
          '<script>var notedatalist = [["https://www.cmoney.tw/notes/note-detail.aspx?nid=1","1：其他股(1101) 報告"]] || [];</script>',
          { status: 200, headers: { 'content-type': 'text/html' } }
        ),
    })

    expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(3)
    expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(false)
    expect(readRawFile(root, 'target-prices/2330.json')).toBe(beforeTp2330)
    expect(readRawFile(root, 'analyst-reports/2330.json')).toBe(beforeAr2330)
  })

  it.each([
    ['1 of 3 RSS queries fails', 1],
    ['2 of 3 RSS queries fail', 2],
  ])(
    '10) Minor 1: same stock %s while Cnyes also fails 503 -> exit 0, writes receipt and success marker',
    async (_label, failCount) => {
      const root = createRoot()
      await seedPriorGoodDay(root)

      vi.setSystemTime(NOW_EVENT)
      const rssCallsByCode = new Map()
      installFetchRouter({
        rss: (code) => {
          const seen = (rssCallsByCode.get(code) || 0) + 1
          rssCallsByCode.set(code, seen)
          if (seen <= failCount) return new Response('rss 503', { status: 503 })
          return xmlResponse(EMPTY_RSS_XML)
        },
        cnyes: () => new Response('cnyes 503', { status: 503 }),
      })

      expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(0)
      expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(true)

      const ar2330 = await readAnalystReportsSnapshot('2330')
      expect(ar2330.rssSourceHealth.sources).toHaveLength(3)
      expect(ar2330.rssSourceHealth.failed).toHaveLength(failCount)

      const marker = await readLastSuccess('collect-target-prices', null, {
        accessOverride: 'private',
      })
      expect(marker).toMatchObject({
        lastAttemptStatus: 'success',
        lastSuccessAt: NOW_EVENT.toISOString(),
      })
    }
  )

  it.each([
    ['numeric feMean: 100', 100, 100],
    ['formatted string feMean: "1,080"', '1,080', 1080],
  ])(
    '7c) R3 control: 3/3 RSS down + Cnyes %s -> exit 0, writes aggregate and receipt',
    async (_label, rawFeMean, expectedMean) => {
      const root = createRoot()
      await seedPriorGoodDay(root)

      vi.setSystemTime(NOW_EVENT)
      installFetchRouter({
        rss: () => new Response('rss down', { status: 503 }),
        cnyes: () =>
          new Response(
            JSON.stringify({
              statusCode: 200,
              data: { numEst: 4, feMean: rawFeMean, rateDate: DAY_EVENT },
            }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }
          ),
      })

      expect(await runCron(['collect-target-prices'], { now: NOW_EVENT })).toBe(0)
      expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(true)

      const tp2330 = await readTargetPriceSnapshot('2330')
      expect(tp2330.targets.aggregate.meanTarget).toBe(expectedMean)

      const marker = await readLastSuccess('collect-target-prices', null, {
        accessOverride: 'private',
      })
      expect(marker).toMatchObject({
        lastAttemptStatus: 'success',
        lastSuccessAt: NOW_EVENT.toISOString(),
      })
    }
  )

  it('11) R3 Minor 2: missing rssSourceHealth fails closed unless a usable target price exists', async () => {
    const { assertAnalystSourcesAvailable, ALL_TARGET_SOURCES_FAILED_CODE } =
      await import('../../api/analyst-reports.js')

    expect(() => assertAnalystSourcesAvailable({ items: [] }, '2330')).toThrow(
      expect.objectContaining({ code: ALL_TARGET_SOURCES_FAILED_CODE, status: 503 })
    )
    expect(
      assertAnalystSourcesAvailable(
        { items: [], aggregate: { meanTarget: 1080, firmsCount: 4 } },
        '2330'
      )
    ).toMatchObject({ aggregate: { meanTarget: 1080 } })
  })
})
