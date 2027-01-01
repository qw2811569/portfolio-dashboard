// @vitest-environment node
// #900 R1: real handler, governor, transforms and official adapters; only HTTP is fixture-backed.
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { signAuthClaim } from '../../api/_lib/portfolio-policy.js'
import { writeDayCacheRange } from '../../api/_lib/finmind-day-cache.js'
import { T86_FIELDS } from '../fixtures/twse-t86.js'
import { marginPayload } from '../fixtures/twse-margin.js'

vi.mock('../../api/_lib/local-env.js', () => ({ loadLocalEnvIfPresent() {} }))

const NOW = '2026-10-17T04:00:00.000Z'
const START = '2026-10-12'
const END = '2026-10-13'
const datasets = [
  'price',
  'adjustedPrice',
  'institutional',
  'margin',
  'valuation',
  'financials',
  'balanceSheet',
  'cashFlow',
  'dividend',
  'dividendResult',
  'capitalReductionReferencePrice',
  'revenue',
  'shareholding',
  'news',
  'risk',
]
const official = new Set(['institutional', 'margin', 'valuation', 'shareholding', 'risk'])
const daily = new Set(['price', 'institutional', 'margin', 'valuation', 'shareholding'])
let cacheDir, handler, cookie, calls
const receipts = []
function record(receipt) {
  receipts.push(receipt)
}
afterAll(async () => {
  if (process.env.CACHEABILITY_RECEIPT)
    await writeFile(process.env.CACHEABILITY_RECEIPT, JSON.stringify(receipts, null, 2))
})

function response(payload) {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }
}
function finmindRows() {
  return [START, END].map((date) => ({
    date,
    stock_id: '2330',
    open: 10,
    max: 11,
    min: 9,
    close: 10,
    Trading_Volume: 100,
    type: 'Revenue',
    value: 100,
    revenue: 100,
    revenue_year: 2026,
    revenue_month: 9,
    CashEarningsDistribution: 1,
    StockEarningsDistribution: 0,
    title: 'fixture news',
    source: 'fixture',
  }))
}
function installHttp(dataset) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) => {
      const url = new URL(String(input))
      calls.push(`${url.hostname}${url.pathname}`)
      if (url.hostname === 'api.finmindtrade.com')
        return response({ status: 200, msg: 'success', data: finmindRows() })
      const date = url.searchParams.get('date') || START.replaceAll('-', '')
      if (url.hostname === 'www.tpex.org.tw') {
        const compact = date.replaceAll('/', '')
        const rocDate = `115/${compact.slice(4, 6)}/${compact.slice(6, 8)}`
        if (url.pathname.endsWith('/insti/dailyTrade'))
          return response({
            stat: 'ok',
            tables: [{ date: rocDate, data: [['2330', 'fixture', ...Array(23).fill('10')]] }],
          })
        if (url.pathname.endsWith('/margin/balance'))
          return response({
            stat: 'ok',
            tables: [{ date: rocDate, data: [['2330', 'fixture', ...Array(18).fill('10')]] }],
          })
        if (url.pathname.endsWith('/afterTrading/peQryDate'))
          return response({
            stat: 'ok',
            tables: [
              {
                date: rocDate,
                data: [['2330', 'fixture', '18.2', '4.5', '114', '3.1', '2.2', '114Q4']],
              },
            ],
          })
        if (url.pathname.endsWith('/qfii_result.php'))
          return response({
            stat: 'ok',
            tables: [
              {
                date: url.searchParams.get('d'),
                data: [['52', '2330', 'fixture', '100', '80', '20', '80%', '20%', '100%', '']],
              },
            ],
          })
        if (url.pathname.endsWith('/tpex_trading_warning_information'))
          return response([
            {
              Date: '1151017',
              SecuritiesCompanyCode: '2330',
              CompanyName: 'fixture',
              TradingInfoForAttention: 'fixture',
            },
          ])
        if (
          url.pathname.endsWith('/tpex_disposal_information') ||
          url.pathname.endsWith('/tpex_cmode')
        )
          return response([])
      }
      if (url.pathname === '/exchangeReport/STOCK_DAY') return response({ stat: 'OK', data: [] })
      if (url.pathname === '/rwd/zh/fund/T86')
        return response({
          stat: 'OK',
          date,
          fields: T86_FIELDS,
          data: [
            [
              '2330',
              'fixture',
              '1000',
              '900',
              '100',
              '40',
              '10',
              '30',
              '50',
              '70',
              '-20',
              '30',
              '20',
              '5',
              '15',
              '25',
              '10',
              '15',
              '110',
            ],
          ],
        })
      if (url.pathname === '/exchangeReport/MI_MARGN') return response(marginPayload(date))
      if (url.pathname === '/fund/MI_QFIIS')
        return response({
          stat: 'OK',
          date,
          data: [['2330', 'fixture', '', '100', '20', '80', '20', '80', '100', '', '', '']],
        })
      if (url.pathname.includes('BWIBBU_ALL'))
        return response([
          {
            Date: date,
            Code: '2330',
            Name: 'fixture',
            PEratio: '25',
            PBratio: '6',
            DividendYield: '2',
          },
        ])
      if (url.pathname === '/v1/announcement/notice')
        return response([
          {
            Date: '1151017',
            Code: '2330',
            Name: 'fixture',
            NumberOfAnnouncement: '1',
            TradingInfoForAttention: 'fixture',
          },
        ])
      if (['/v1/announcement/punish', '/v1/announcement/measures'].includes(url.pathname))
        return response([])
      throw new Error(`unexpected fixture HTTP for ${dataset}: ${url.hostname}${url.pathname}`)
    })
  )
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  cacheDir = await mkdtemp(path.join(tmpdir(), 'finmind-cacheability-'))
  vi.stubEnv('FINMIND_CACHE_DIR', cacheDir)
  vi.stubEnv('FINMIND_TOKEN', '')
  vi.stubEnv('VITE_SHAREHOLDING_SOURCE', 'official-first')
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('APP_ENV', 'production')
  vi.stubEnv('PORTFOLIO_AUTH_SECRET', 'synthetic-900-cacheability-secret')
  cookie = `pf_auth_claim=${encodeURIComponent(signAuthClaim({ userId: 'retail-900', role: 'user' }))}`
  calls = []
  vi.resetModules()
  handler = (await import('../../api/finmind.js')).default
})
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(cacheDir, { recursive: true, force: true })
})
// Re-import before replay so upstream adapter singleflight/TTL caches cannot mask disk misses.
async function reloadHandler() {
  vi.resetModules()
  handler = (await import('../../api/finmind.js')).default
}
async function request(dataset, endDate, extra = {}) {
  const res = {
    statusCode: 200,
    setHeader() {},
    status(value) {
      this.statusCode = value
      return this
    },
    json(value) {
      this.payload = value
      return this
    },
  }
  await handler(
    {
      method: 'GET',
      headers: { host: 'dashboard.example.test', cookie },
      query: {
        dataset,
        code: '2330',
        market: 'listed',
        start_date: START,
        end_date: endDate,
        cache_ok: '1',
        ...extra,
      },
    },
    res
  )
  expect(res.statusCode).toBe(200)
  expect(res.payload).toMatchObject({ success: true })
  expect(res.payload.count).toBeGreaterThan(0)
  return res.payload
}

it('fixture dataset inventory equals the handler advertised transforms', async () => {
  const res = {
    status() {
      return this
    },
    json(value) {
      this.payload = value
    },
    setHeader() {},
  }
  await handler(
    { method: 'GET', headers: { host: 'dashboard.example.test', cookie }, query: {} },
    res
  )
  expect([...res.payload.available].sort()).toEqual([...datasets].sort())
})

it.each([...official])(
  '%s TPEx normal producer remains cacheable without provenance relaxation',
  async (dataset) => {
    installHttp(dataset)
    const endDate = ['valuation', 'risk'].includes(dataset) ? START : END
    const cold = await request(dataset, endDate, { market: 'otc' })
    const range = await readFile(
      path.join(cacheDir, `api-${dataset}-2330-${START}-${endDate}.json`),
      'utf8'
    ).then(
      () => true,
      () => false
    )
    const days = await readdir(path.join(cacheDir, 'day', dataset, '2330')).catch(() => [])
    const first = calls.length
    await reloadHandler()
    const warm = await request(dataset, endDate, { market: 'otc' })
    const repeat = calls.length - first
    record({
      dataset: `${dataset}-tpex`,
      range,
      day: days.length > 0,
      first,
      repeat,
      provenance: cold.provenance,
    })
    expect(cold.source).toBe(`official-${dataset}`)
    expect(cold.provenance).toMatchObject({
      source: 'tpex',
      freshness: 'live',
      preliminary: false,
      fallbackReason: null,
    })
    expect(range).toBe(true)
    expect(days.length > 0).toBe(daily.has(dataset))
    expect(repeat).toBeLessThanOrEqual(0)
    expect(warm.cacheHit).toBe(true)
  }
)

it.each(datasets)(
  '%s normal producer writes range/day caches and repeat costs no more than pre-PR1 (0)',
  async (dataset) => {
    installHttp(dataset)
    const endDate = ['valuation', 'risk'].includes(dataset) ? START : END
    const cold = await request(dataset, endDate)
    const filename = path.join(cacheDir, `api-${dataset}-2330-${START}-${endDate}.json`)
    const range = await readFile(filename, 'utf8').then(
      () => true,
      () => false
    )
    const days = await readdir(path.join(cacheDir, 'day', dataset, '2330')).catch(() => [])
    const first = calls.length
    await reloadHandler()
    const warm = await request(dataset, endDate)
    const repeat = calls.length - first
    record({ dataset, range, day: days.length > 0, first, repeat, provenance: cold.provenance })
    expect(cold.source).toBe(official.has(dataset) ? `official-${dataset}` : 'finmind')
    expect(cold.provenance).toMatchObject({
      source: official.has(dataset) ? 'twse' : 'finmind',
      freshness: 'live',
      preliminary: false,
      fallbackReason: null,
    })
    expect(range).toBe(true)
    expect(days.length > 0).toBe(daily.has(dataset))
    expect(repeat).toBeLessThanOrEqual(0)
    expect(warm.cacheHit).toBe(true)
  }
)

it.each([false, true])(
  'shareholding complete stitched producer (range-only replay=%s) remains cacheable',
  async (rangeOnly) => {
    installHttp('shareholding')
    await writeDayCacheRange(cacheDir, 'shareholding', '2330', {
      startDate: START,
      endDate: START,
      now: new Date(NOW),
      rows: [{ date: START, foreignShareRatio: 20 }],
    })
    const cold = await request('shareholding', END)
    expect(cold.source).toBe('shareholding-cache-stitched')
    expect(cold.errors).toEqual([])
    expect(cold.rangeCoverage).toEqual({ missingDays: [] })
    const filename = path.join(cacheDir, `api-shareholding-2330-${START}-${END}.json`)
    const range = await readFile(filename, 'utf8').then(
      () => true,
      () => false
    )
    const first = calls.length
    if (rangeOnly) await rm(path.join(cacheDir, 'day'), { recursive: true })
    await reloadHandler()
    const warm = await request('shareholding', END)
    const repeat = calls.length - first
    record({
      dataset: 'shareholding-stitched',
      rangeOnly,
      range,
      day: true,
      first,
      repeat,
      provenance: cold.provenance,
    })
    expect(repeat).toBeLessThanOrEqual(0)
    expect(range).toBe(true)
    expect(warm.cacheHit).toBe(true)
    if (rangeOnly) {
      expect(warm.errors).toEqual([])
      expect(warm.rangeCoverage).toEqual({ missingDays: [] })
    }
  }
)

it('margin complete official range also replays when day-cache is unavailable', async () => {
  installHttp('margin')
  const cold = await request('margin', END)
  expect(cold.errors).toEqual([])
  expect(cold.rangeCoverage.succeeded).toEqual([START, END])
  const first = calls.length
  await rm(path.join(cacheDir, 'day'), { recursive: true })
  await reloadHandler()
  const warm = await request('margin', END)
  const repeat = calls.length - first
  record({
    dataset: 'margin-range-only',
    rangeOnly: true,
    first,
    repeat,
    provenance: cold.provenance,
  })
  expect(repeat).toBeLessThanOrEqual(0)
  expect(warm.cacheHit).toBe(true)
  expect(warm.errors).toEqual([])
  expect(warm.rangeCoverage).toEqual(cold.rangeCoverage)
})

const invalidCoverage = [
  [
    'nonempty errors',
    (p) => {
      p.errors = [{ date: START, reason: 'timeout' }]
    },
  ],
  [
    'missing errors',
    (p) => {
      delete p.errors
    },
  ],
  [
    'null coverage',
    (p) => {
      p.rangeCoverage = null
    },
  ],
  [
    'unknown extension',
    (p) => {
      p.rangeCoverage.extension = 'DO_NOT_SPREAD'
    },
  ],
  [
    'private key',
    (p) => {
      p.rangeCoverage.portfolioId = 'PRIVATE'
    },
  ],
  [
    'bad fetchedAt',
    (p) => {
      p.fetchedAt = 'invalid'
    },
  ],
  [
    'preliminary',
    (p) => {
      p.provenance.preliminary = true
    },
  ],
  [
    'fallback freshness',
    (p) => {
      p.provenance.freshness = 'fallback'
    },
  ],
  [
    'wrong provider',
    (p) => {
      p.provenance.source = 'finmind'
    },
  ],
  [
    'wrong dataset',
    (p) => {
      p.dataset = 'revenue'
    },
  ],
]
const marginInvalid = [
  ...invalidCoverage,
  [
    'wrong official provider',
    (p) => {
      p.provenance.source = 'tpex'
    },
  ],
  [
    'missing day',
    (p) => {
      p.rangeCoverage.succeeded.pop()
    },
  ],
  [
    'duplicate day',
    (p) => {
      p.rangeCoverage.attempted[1] = START
    },
  ],
  [
    'wrong date type',
    (p) => {
      p.rangeCoverage.requestedDays[0] = {}
    },
  ],
  [
    'failed day',
    (p) => {
      p.rangeCoverage.failed.push(START)
    },
  ],
  [
    'not attempted day',
    (p) => {
      p.rangeCoverage.notAttempted.push(START)
    },
  ],
  [
    'failfast',
    (p) => {
      p.rangeCoverage.stopReason = 'failfast'
    },
  ],
  [
    'cap signal even null',
    (p) => {
      p.rangeCoverage.notAttemptedByCap = null
    },
  ],
]
const stitchedInvalid = [
  ...invalidCoverage,
  [
    'missing day',
    (p) => {
      p.rangeCoverage.missingDays.push(END)
    },
  ],
  [
    'missing list',
    (p) => {
      delete p.rangeCoverage.missingDays
    },
  ],
  [
    'live stitched',
    (p) => {
      p.provenance.freshness = 'live'
    },
  ],
  [
    'official disguised as stitched',
    (p) => {
      p.source = 'official-shareholding'
    },
  ],
]
for (const [dataset, cases] of [
  ['margin', marginInvalid],
  ['shareholding', stitchedInvalid],
]) {
  it.each(cases)(`${dataset} rejects %s coverage before range replay`, async (_label, mutate) => {
    installHttp(dataset)
    if (dataset === 'shareholding')
      await writeDayCacheRange(cacheDir, dataset, '2330', {
        startDate: START,
        endDate: START,
        now: new Date(NOW),
        rows: [{ date: START, foreignShareRatio: 20 }],
      })
    await request(dataset, END)
    const filename = path.join(cacheDir, `api-${dataset}-2330-${START}-${END}.json`)
    const cached = JSON.parse(await readFile(filename, 'utf8'))
    mutate(cached.payload)
    await writeFile(filename, JSON.stringify(cached))
    await rm(path.join(cacheDir, 'day'), { recursive: true })
    const first = calls.length
    await reloadHandler()
    const warm = await request(dataset, END)
    expect(warm.cacheHit).not.toBe(true)
    expect(calls.length).toBeGreaterThan(first)
    expect(JSON.stringify(warm)).not.toMatch(/PRIVATE|DO_NOT_SPREAD/)
  })
}

it('PD-102 T5: writes server cache payload atomically via writeJsonFile without leaving temp files or corrupting prior cache on failure', async () => {
  installHttp('price')
  const writeJsonCalls = []
  let failNextWrite = false
  let injectedFailureConsumed = false
  vi.doMock('../../api/_lib/local-json-store.js', async (importOriginal) => {
    const actual = await importOriginal()
    return {
      ...actual,
      writeJsonFile: async (...args) => {
        writeJsonCalls.push(args)
        if (failNextWrite && args[0] === filename) {
          failNextWrite = false
          injectedFailureConsumed = true
          throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
        }
        return actual.writeJsonFile(...args)
      },
    }
  })
  const filename = path.join(cacheDir, `api-price-2330-${START}-${END}.json`)
  try {
    await reloadHandler()
    const first = await request('price', END)
    expect(first.success).toBe(true)

    expect(writeJsonCalls).toEqual(
      expect.arrayContaining([
        [
          filename,
          expect.objectContaining({
            payload: expect.objectContaining({ dataset: 'price', code: '2330' }),
          }),
          expect.any(Object),
        ],
      ])
    )
    const files = await readdir(cacheDir)
    expect(files.some((name) => name.endsWith('.tmp'))).toBe(false)
    const validContent = await readFile(filename, 'utf8')
    expect(JSON.parse(validContent).payload.code).toBe('2330')

    // Expire the server cache TTL (8 days > stale window) and re-sign the auth cookie
    // for the new clock so the second request clears auth, re-fetches from upstream,
    // reaches writeJsonFile for the same cache file, and fails mid-write.
    failNextWrite = true
    vi.setSystemTime(new Date(Date.parse(NOW) + 8 * 24 * 60 * 60 * 1000))
    cookie = `pf_auth_claim=${encodeURIComponent(signAuthClaim({ userId: 'retail-900', role: 'user' }))}`
    await rm(path.join(cacheDir, 'day'), { recursive: true })
    const callsBefore = calls.length
    await reloadHandler()
    const second = await request('price', END)
    expect(second.success).toBe(true)
    expect(second.cacheHit).not.toBe(true)
    expect(calls.length).toBeGreaterThan(callsBefore)
    expect(injectedFailureConsumed).toBe(true)
    expect(await readFile(filename, 'utf8')).toBe(validContent)
  } finally {
    vi.doUnmock('../../api/_lib/local-json-store.js')
  }
})
