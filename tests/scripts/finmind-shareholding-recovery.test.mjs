// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runCron } from '../../scripts/cron/run-cron.mjs'

const code = '0000'
const job = 'warm-finmind-dataset@shareholding'
const now = new Date('2026-12-18T14:00:00Z')
const [cached, first, middle, last, end] = [
  '2026-11-23',
  '2026-11-24',
  '2026-11-25',
  '2026-11-26',
  '2026-11-27',
]
let root
let cache
const dayFile = (date) => path.join(cache, 'day', 'shareholding', code, date + '.json')
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-shareholding-'))
  cache = path.join(root, 'finmind-cache')
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
  vi.stubEnv('WORKSPACE_ROOT', root)
  vi.stubEnv('FINMIND_CACHE_DIR', '')
  vi.stubEnv('VITE_SHAREHOLDING_SOURCE', 'official-first')
  const { writeDayCacheRange } = await import('../../api/_lib/finmind-day-cache.js')
  await writeDayCacheRange(cache, 'shareholding', code, {
    startDate: cached,
    endDate: cached,
    rows: [{ date: cached, foreignShareRatio: 1 }],
  })
  vi.setSystemTime(new Date('2026-12-18T14:01:00Z'))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

// Exercise both official parsers and the real FinMind governor. No network passthrough.
function providers({
  listed = false,
  gaps = [],
  fail = [],
  fill = [],
  empty = false,
  rows,
  quota = false,
} = {}) {
  const calls = { twse: [], tpex: [], finmind: [] }
  vi.stubGlobal('fetch', async (input) => {
    const params = new URL(input).searchParams
    if (params.get('dataset') === 'TaiwanStockShareholding') {
      calls.finmind.push([params.get('data_id'), params.get('start_date'), params.get('end_date')])
      if (quota) return new Response('', { status: 429 })
      const data =
        rows ?? fill.map((date) => ({ date, stock_id: code, ForeignInvestmentSharesRatio: 3 }))
      return Response.json({ status: 200, msg: 'success', data })
    }
    const otc = params.has('d')
    const raw = params.get(otc ? 'd' : 'date')
    if (!raw) throw new Error('unexpected dataset')
    const [year, month, day] = raw.split('/')
    const date = otc
      ? `${Number(year) + 1911}-${month}-${day}`
      : `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}`
    calls[otc ? 'tpex' : 'twse'].push(date)
    if (otc && fail.includes(date)) throw new Error('offline')
    const found = !empty && listed !== otc && !gaps.includes(date)
    const row = [...(otc ? ['', code, '測試'] : [code, '測試', '']), 100, 98, 2, 98, 2, 100]
    const table = { date: raw, data: found ? [row] : [] }
    return Response.json(otc ? { tables: [table] } : { stat: 'OK', ...table })
  })
  return calls
}

async function requestRange(overrides = {}) {
  const { coalesceShareholdingRequest } = await import('../../api/finmind.js')
  const query = { dataset: 'shareholding', code, start_date: cached, end_date: end }
  return coalesceShareholdingRequest(
    { method: 'GET', query: { ...query, ...overrides } },
    { setHeader() {}, status: (status) => ({ json: (body) => ({ status, ...body }) }) }
  )
}

it('keeps exact-range hits on cache_ok even if an older official response has a gap', async () => {
  const fetchedAt = now.toISOString()
  const data = [cached, middle, last, end].map((date) => ({ date, foreignShareRatio: 1 }))
  const payload = {
    dataset: 'shareholding',
    code,
    startDate: cached,
    endDate: end,
    success: true,
    source: 'official-shareholding',
    fetchedAt,
    count: data.length,
    data,
    provenance: {
      source: 'tpex',
      freshness: 'live',
      fallbackReason: null,
      preliminary: false,
      fetchedAt,
    },
  }
  const file = path.join(cache, `api-shareholding-${code}-${cached}-${end}.json`)
  fs.writeFileSync(file, JSON.stringify({ ts: now.getTime(), payload }))
  const calls = providers({ gaps: [first], fill: [first] })
  const result = await requestRange({ cache_ok: '1' })
  expect(result.cacheHit).toBe(true)
  expect(result.data).toEqual(data)
  expect(calls).toEqual({ twse: [], tpex: [], finmind: [] })
})

it('does not spend FinMind quota on a historical hole during repeated pre-publication reads', async () => {
  vi.setSystemTime(new Date('2026-11-27T12:00:00+08:00'))
  const calls = providers({ gaps: [middle, end], quota: true })
  const before = read(dayFile(cached))
  for (let i = 0; i < 2; i++) {
    const result = await requestRange({ cache_ok: '1' })
    expect(result.source).toBe('shareholding-cache-stitched')
    expect(result.data.map((row) => row.date)).toEqual([cached, first, last])
    expect(result.rangeCoverage).toEqual({ missingDays: [middle, end] })
    expect(result.provenance.freshness).toBe('fallback')
    expect(result.degradedMeta).toBeUndefined()
  }
  expect(calls.finmind).toEqual([])
  expect(read(dayFile(cached))).toEqual(before)
})

it('keeps the full FinMind query and exact replay beyond the official cap with a cached day', async () => {
  const start = '2026-08-24'
  const query = { cache_ok: '1', start_date: start }
  const calls = providers({ fill: [start, cached, end] })
  const result = await requestRange(query)
  expect(result.source).toBe('finmind')
  expect(result.data.map((row) => row.date)).toEqual([end, cached, start])
  expect(result.rangeCoverage).toBeUndefined()
  const replay = await requestRange(query)
  expect(replay.cacheHit).toBe(true)
  expect(replay.data).toEqual(result.data)
  expect(calls).toEqual({ twse: [], tpex: [], finmind: [[code, start, end]] })
})

it('fills only fresh OTC gaps in one span and preserves intervening official rows', async () => {
  const calls = providers({ gaps: [first], fail: [last], fill: [first, middle, last] })
  const result = await requestRange()
  expect(calls.finmind).toEqual([[code, first, last]])
  expect(calls.tpex.sort()).toEqual([cached, first, middle, last, end])
  expect(result).toMatchObject({ status: 200, errors: [], rangeCoverage: { missingDays: [] } })
  expect(result.data.map((row) => row.date)).toEqual([cached, first, middle, last, end])
  expect(
    [cached, first, middle, last, end].map((d) => read(dayFile(d)).row.foreignShareRatio)
  ).toEqual([2, 3, 2, 3, 2])
})

it('reports only the unresolved historical gap after a partial fresh FinMind reply', async () => {
  const calls = providers({ gaps: [first, last], fill: [first] })
  const result = await requestRange()
  expect(calls.finmind).toEqual([[code, first, last]])
  expect(result.rangeCoverage.missingDays).toEqual([last])
  expect(result.rangeCoverage.providerMissingDays).toEqual([last])
  expect(result.errors).toEqual([])
  expect(result.provenance.freshness).toBe('live')
  expect(read(dayFile(first)).row.foreignShareRatio).toBe(3)
  expect(fs.existsSync(dayFile(last))).toBe(false)
})

it('rejects foreign codes and missing levels, but preserves a zero share ratio', async () => {
  providers({
    gaps: [first, middle, last],
    rows: [
      { date: first, stock_id: 'ZZ01', ForeignInvestmentSharesRatio: 4 },
      { date: middle, stock_id: code, ForeignInvestmentSharesRatio: null },
      { date: last, stock_id: code, ForeignInvestmentSharesRatio: 0 },
    ],
  })
  const result = await requestRange()
  expect(result.rangeCoverage).toMatchObject({ missingDays: [first, middle], finmindDays: [last] })
  expect(read(dayFile(last)).row.foreignShareRatio).toBe(0)
  expect(fs.existsSync(dayFile(first))).toBe(false)
  expect(fs.existsSync(dayFile(middle))).toBe(false)
})

it('keeps positive OTC rows on quota exhaustion without another full-range fallback', async () => {
  const calls = providers({ gaps: [first], quota: true })
  const result = await requestRange()
  expect(calls.finmind).toEqual([[code, first, first]])
  expect(result.errors).toEqual([{ date: first, reason: 'quota-exceeded' }])
  expect(result.provenance.freshness).toBe('fallback')
  expect(result.degraded).toBe(true)
  expect(result.degradedMeta.reason).toBe('quota-exceeded')
  expect(read(dayFile(end)).row.foreignShareRatio).toBe(2)
  expect(fs.existsSync(dayFile(first))).toBe(false)
})

it('propagates a rejected OTC range after clean listed misses and recovers via FinMind', async () => {
  const calls = providers({ fill: [cached, first, middle, last, end] })
  // Day failures settle into errors[]. Force rejection of the entire second range instead.
  const utils = await import('../../src/lib/dataAdapters/twseOfficialUtils.js')
  const enumerate = utils.enumerateCalendarDaysIso
  vi.spyOn(utils, 'enumerateCalendarDaysIso')
    .mockImplementationOnce(enumerate)
    .mockImplementationOnce(() => {
      throw new Error('OTC range failed')
    })
  const result = await requestRange()
  expect(calls.twse.sort()).toEqual([cached, first, middle, last, end])
  expect(calls.finmind).toEqual([[code, cached, end]])
  expect(result.provenance.fallbackReason).toBe('tpex-failed')
  expect(result.data).toHaveLength(5)
})

async function cron(stockCode = code) {
  const { buildTrackedStocksSnapshot, writeTrackedStocksSnapshot } =
    await import('../../api/_lib/tracked-stocks.js')
  const stocks = [{ code: stockCode, name: '測試', type: '股票' }]
  const snapshot = buildTrackedStocksSnapshot({ portfolioId: 'me', stocks, now })
  await writeTrackedStocksSnapshot('me', snapshot)
  const warmer = await import('../../api/cron/warm-finmind-dataset.js')
  const run = vi.spyOn(warmer, 'runWarmer')
  const exit = await runCron([job, '--date', end], { now })
  const receipt = path.join(root, 'cron-runs', job, end + '.json')
  expect(run).toHaveBeenCalledOnce()
  return { exit, receipt, result: await run.mock.results[0].value }
}

it('writes the repaired historical day and success receipt on a fresh OTC cron run', async () => {
  const calls = providers({ fail: [first], fill: [first] })
  const { exit, receipt, result } = await cron()
  expect(calls.finmind).toEqual([[code, first, first]])
  expect(result).toMatchObject({ warmed: 1, incomplete: [], degraded: false })
  expect(exit).toBe(0)
  expect(read(receipt)).toMatchObject({ job, day: end, ok: true })
  expect(read(dayFile(first)).row.foreignShareRatio).toBe(3)
  expect(read(dayFile(end)).row.foreignShareRatio).toBe(2)
})

it('records an older absence without blocking a fresh cron receipt', async () => {
  const calls = providers({ gaps: [first] })
  const { exit, receipt, result } = await cron()
  expect(exit).toBe(0)
  expect(calls.finmind).toEqual([[code, first, first]])
  expect(result).toMatchObject({
    warmed: 1,
    degraded: false,
    coverageGaps: [{ code, missingDays: [first] }],
  })
  expect(read(receipt).ok).toBe(true)
  expect(fs.existsSync(dayFile(first))).toBe(false)
  expect(read(dayFile(end)).row.foreignShareRatio).toBe(2)
})

it.each([
  ['missing latest trading day', { gaps: [end] }],
  ['historical query failed', { gaps: [first], quota: true }],
])('withholds the receipt on %s', async (_, options) => {
  const calls = providers(options)
  const { result, receipt, exit } = await cron()
  expect(calls.finmind).toHaveLength(1)
  expect(exit).toBe(3)
  expect(result).toMatchObject({ warmed: 0, degraded: true })
  expect(fs.existsSync(receipt)).toBe(false)
})

const etf = 'ZZETF'

it.each([true, false])('uses the full FinMind range for an ETF, empty=%s', async (empty) => {
  const calls = providers({
    rows: empty ? [] : [{ date: end, stock_id: etf, ForeignInvestmentSharesRatio: 2 }],
  })
  const { result, receipt, exit } = await cron(etf)
  expect(calls.twse).toEqual([])
  expect(calls.tpex).toEqual([])
  expect(calls.finmind).toEqual([[etf, result.range.startDate, end]])
  expect(result.confirmedEmpty).toBe(empty ? 1 : 0)
  expect(result.warmed).toBe(empty ? 0 : 1)
  expect(exit).toBe(0)
  expect(read(receipt).ok).toBe(true)
})

it('rejects null levels even when the two gaps span the whole interval', async () => {
  const calls = providers({
    gaps: [first, end],
    rows: [first, end].map((date) => ({
      date,
      stock_id: code,
      ForeignInvestmentShares: null,
      ForeignInvestmentSharesRatio: null,
    })),
  })
  const result = await requestRange({ start_date: first })
  expect(calls.finmind).toEqual([[code, first, end]])
  expect(result.rangeCoverage.missingDays).toEqual([first, end])
  expect(result.errors).toEqual([{ date: end, reason: 'shareholding-missing' }])
  expect(result.provenance.freshness).toBe('fallback')
  expect(fs.existsSync(dayFile(first))).toBe(false)
  expect(fs.existsSync(dayFile(end))).toBe(false)
})

it.each([true, false])(
  'keeps official provenance on an empty supplement, listed=%s',
  async (listed) => {
    const calls = providers({ listed, gaps: [middle] })
    const query = { start_date: first }
    const result = await requestRange(query)
    expect(result.source).toBe('official-shareholding')
    expect(result.provenance.source).toBe(listed ? 'twse' : 'tpex')
    expect(result.rangeCoverage.providerMissingDays).toEqual([middle])
    expect(result.errors).toEqual([])
    expect(calls.finmind).toEqual([[code, middle, middle]])
  }
)

it('keeps available rows and the Sunday maintenance resume time', async () => {
  const { __setFinMindMaintenanceClockForTests } =
    await import('../../api/_lib/finmind-maintenance.js')
  vi.setSystemTime(new Date('2026-12-20T01:00:00+08:00'))
  __setFinMindMaintenanceClockForTests(() => Date.now())
  const calls = providers({ fail: [first] })
  const result = await requestRange()
  expect(calls.finmind).toEqual([])
  expect(result.data.map((row) => row.date)).toEqual([cached, middle, last, end])
  expect(result.degraded).toBe(true)
  expect(result.degradedMeta).toMatchObject({
    maintenance: true,
    reason: 'finmind-maintenance',
    resumeAt: '2026-12-19T23:00:00.000Z',
  })
})

it('repairs a fresh failure without requesting a closed weekday from FinMind', async () => {
  const holiday = '2026-09-25'
  const date = '2026-09-24'
  const calls = providers({ fail: [date], gaps: [holiday], fill: [date] })
  const query = { start_date: '2026-09-23', end_date: holiday }
  const live = await requestRange(query)
  expect(live.rangeCoverage).toMatchObject({ missingDays: [holiday], finmindDays: [date] })
  expect(calls.finmind).toEqual([[code, date, date]])
  expect(calls.twse).toHaveLength(3)
  expect(calls.tpex).toHaveLength(3)
})

it('requires Friday when a requested range ends on the weekend', async () => {
  providers({ gaps: [end] })
  const result = await requestRange({ end_date: '2026-11-29' })
  expect(result.errors).toEqual([{ date: end, reason: 'shareholding-missing' }])
  expect(result.provenance.freshness).toBe('fallback')
})

// Start on Sunday so a full query differs from even the widest weekday fill.
// Each expectation is [degraded, confirmedEmpty] for rows, empty, then 429.
const ok = [false, false]
const absent = [false, true]
const bad = [true, false]
for (const [id, official, route, expected] of [
  ['A', 'rows', 'fill', [ok, ok, bad]],
  ['B', 'empty', 'full', [ok, absent, bad]],
  ['C', 'error', 'full', [ok, bad, bad]],
]) {
  for (const [index, reply] of ['rows', 'empty', '429'].entries()) {
    it(`${id}${index + 1} fresh official=${official}, FinMind=${reply}`, async () => {
      const start = '2026-11-22'
      const full = route === 'full'
      const fill = full ? [cached, first, middle, last, end] : [middle]
      const calls = providers({
        empty: official !== 'rows',
        gaps: [middle],
        fail: official === 'error' ? [middle] : [],
        fill: reply === 'rows' ? fill : [],
        quota: reply === '429',
      })
      const result = await requestRange({ start_date: start })
      expect(calls.finmind).toEqual([[code, full ? start : fill[0], fill.at(-1)]])
      const [degraded, confirmedEmpty] = expected[index]
      expect(result.degraded === true || result.provenance.freshness === 'fallback').toBe(degraded)
      const { classifyFinMindWarmResult } = await import('../../api/_lib/finmind-warm-result.js')
      const outcome = classifyFinMindWarmResult(result, {
        dataset: 'shareholding',
        code,
        startDate: start,
        endDate: end,
        now,
      })
      expect(outcome.status === 'confirmed-empty').toBe(confirmedEmpty)
      expect(outcome.complete).toBe(!degraded)
      if (reply === 'rows') expect(result.data).toHaveLength(5)
      if (reply === 'empty' && official === 'error') {
        expect(result.errors.map((error) => error.date)).toContain(middle)
        expect(result.rangeCoverage.providerMissingDays ?? []).not.toContain(middle)
      }
      if (reply === 'empty' && official === 'rows')
        expect(result.rangeCoverage.providerMissingDays).toEqual([middle])
    })
  }
}

it('confirms a clean four-digit empty query through the cron receipt', async () => {
  const calls = providers({ empty: true })
  const { exit, receipt, result } = await cron()
  expect(calls.finmind).toEqual([[code, result.range.startDate, end]])
  expect(exit).toBe(0)
  expect(result).toMatchObject({ warmed: 0, confirmedEmpty: 1, degraded: false })
  expect(read(receipt).ok).toBe(true)
})

it.each([false, true])(
  'blocks cron when an older official failure stays unfilled, empty=%s',
  async (empty) => {
    const calls = providers({ empty, fail: [first] })
    const { exit, receipt, result } = await cron()
    expect(calls.finmind).toEqual([
      [code, empty ? result.range.startDate : first, empty ? end : first],
    ])
    expect(exit).toBe(3)
    expect(result).toMatchObject({ warmed: 0, confirmedEmpty: 0, degraded: true })
    expect(fs.existsSync(receipt)).toBe(false)
    if (!empty) expect(read(dayFile(end)).row.foreignShareRatio).toBe(2)
  }
)

it('keeps complete listed cron reads official-only', async () => {
  const calls = providers({ listed: true })
  const { exit, receipt } = await cron()
  expect(exit).toBe(0)
  expect(read(receipt).ok).toBe(true)
  expect(calls.twse).toContain(end)
  expect(calls.twse).toHaveLength(65)
  expect(calls.tpex).toEqual([])
  expect(calls.finmind).toEqual([])
})

async function cronOn(day, runNow, { stockCode = code, seedTracked = true } = {}) {
  vi.setSystemTime(runNow)
  if (seedTracked) {
    const { buildTrackedStocksSnapshot, writeTrackedStocksSnapshot } =
      await import('../../api/_lib/tracked-stocks.js')
    const stocks = [{ code: stockCode, name: '測試', type: '股票' }]
    const snapshot = buildTrackedStocksSnapshot({ portfolioId: 'me', stocks, now: runNow })
    await writeTrackedStocksSnapshot('me', snapshot)
  }
  const warmer = await import('../../api/cron/warm-finmind-dataset.js')
  const run = vi.spyOn(warmer, 'runWarmer')
  run.mockClear()
  const exit = await runCron([job, '--date', day], { now: runNow })
  const receipt = path.join(root, 'cron-runs', job, day + '.json')
  return { exit, receipt, result: run.mock.results[0] ? await run.mock.results[0].value : null }
}

it('does not degrade or spend FinMind quota when 2026-02-12 settlement-only week has no data', async () => {
  vi.setSystemTime(new Date('2026-02-13T22:00:00+08:00'))
  const calls = providers({
    gaps: ['2026-02-12', '2026-02-13'],
    fail: ['2026-02-12', '2026-02-13'],
  })
  const live = await requestRange({ start_date: '2026-02-09', end_date: '2026-02-13' })
  expect(live.errors).toEqual([])
  expect(live.degraded).not.toBe(true)
  expect(live.provenance.freshness).toBe('live')
  expect(live.rangeCoverage.missingDays).toEqual(['2026-02-12', '2026-02-13'])
  expect(calls.finmind).toEqual([])
  expect(calls.tpex).toContain('2026-02-12')
  expect(calls.tpex).toContain('2026-02-13')

  const postHolidayCalls = providers({
    gaps: ['2026-02-12', '2026-02-13', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20'],
    fail: ['2026-02-12', '2026-02-13'],
  })
  const { exit, receipt, result } = await cronOn(
    '2026-02-23',
    new Date('2026-02-23T22:00:00+08:00')
  )
  expect(exit).toBe(0)
  expect(result).toMatchObject({ warmed: 1, degraded: false, incomplete: [] })
  expect(read(receipt).ok).toBe(true)
  expect(postHolidayCalls.finmind).toEqual([])
})

it('handles 2027-02-03 through 2027-02-11 without degrading on missing settlement-only days', async () => {
  const skipRun = await cronOn('2027-02-03', new Date('2027-02-03T22:00:00+08:00'))
  expect(skipRun.exit).toBe(0)
  expect(skipRun.result).toBeNull()

  vi.setSystemTime(new Date('2027-02-03T22:00:00+08:00'))
  const midCalls = providers({
    gaps: ['2027-02-02', '2027-02-03'],
    fail: ['2027-02-02', '2027-02-03'],
  })
  const mid = await requestRange({ start_date: '2027-01-29', end_date: '2027-02-03' })
  expect(mid.errors).toEqual([])
  expect(mid.degraded).not.toBe(true)
  expect(mid.provenance.freshness).toBe('live')
  expect(midCalls.finmind).toEqual([])

  const reopenCalls = providers({
    gaps: ['2027-02-02', '2027-02-03', '2027-02-04', '2027-02-05', '2027-02-08', '2027-02-09', '2027-02-10'],
    fail: ['2027-02-02', '2027-02-03'],
  })
  const { exit, receipt, result } = await cronOn(
    '2027-02-11',
    new Date('2027-02-11T22:00:00+08:00'),
    { seedTracked: false }
  )
  expect(exit).toBe(0)
  expect(result).toMatchObject({ warmed: 1, degraded: false, incomplete: [] })
  expect(read(receipt).ok).toBe(true)
  expect(reopenCalls.finmind).toEqual([])
})

it('原本就對、不能弄壞: still collects and caches shareholding rows published on settlement-only days', async () => {
  const reopenCalls = providers({
    gaps: ['2027-02-04', '2027-02-05', '2027-02-08', '2027-02-09', '2027-02-10'],
  })
  const { exit, receipt, result } = await cronOn(
    '2027-02-11',
    new Date('2027-02-11T22:00:00+08:00')
  )
  expect(exit).toBe(0)
  expect(result).toMatchObject({ warmed: 1, degraded: false })
  expect(read(receipt).ok).toBe(true)
  expect(reopenCalls.tpex).toContain('2027-02-02')
  expect(reopenCalls.tpex).toContain('2027-02-03')
  expect(read(dayFile('2027-02-02')).row.foreignShareRatio).toBe(2)
  expect(read(dayFile('2027-02-03')).row.foreignShareRatio).toBe(2)
})

it('原本就對、不能弄壞: keeps a settlement-only row returned inside an already-needed FinMind recovery span', async () => {
  vi.setSystemTime(new Date('2027-02-11T22:00:00+08:00'))
  const calls = providers({
    gaps: ['2027-02-01', '2027-02-02', '2027-02-03', '2027-02-04', '2027-02-05', '2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11'],
    fill: ['2027-02-01', '2027-02-03', '2027-02-11'],
  })
  const result = await requestRange({ start_date: '2027-01-29', end_date: '2027-02-11' })
  expect(calls.finmind).toEqual([[code, '2027-02-01', '2027-02-11']])
  expect(result.errors).toEqual([])
  expect(result.data.map((row) => row.date)).toContain('2027-02-03')
  expect(read(dayFile('2027-02-03')).row.foreignShareRatio).toBe(3)
})

it('drops closed-holiday rows returned inside a FinMind recovery span while keeping settlement-only rows', async () => {
  vi.setSystemTime(new Date('2027-02-11T22:00:00+08:00'))
  const calls = providers({
    gaps: [
      '2027-02-01',
      '2027-02-02',
      '2027-02-03',
      '2027-02-04',
      '2027-02-05',
      '2027-02-08',
      '2027-02-09',
      '2027-02-10',
      '2027-02-11',
    ],
    fill: ['2027-02-01', '2027-02-03', '2027-02-04', '2027-02-11'],
  })
  const result = await requestRange({ start_date: '2027-01-29', end_date: '2027-02-11' })
  expect(calls.finmind).toEqual([[code, '2027-02-01', '2027-02-11']])
  expect(result.errors).toEqual([])
  expect(result.data.map((row) => row.date)).toContain('2027-02-03')
  expect(result.data.map((row) => row.date)).not.toContain('2027-02-04')
  expect(read(dayFile('2027-02-03')).row.foreignShareRatio).toBe(3)
  expect(fs.existsSync(dayFile('2027-02-04'))).toBe(false)
})
