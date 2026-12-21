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

async function stitched(overrides = {}) {
  const { coalesceShareholdingRequest } = await import('../../api/finmind.js')
  const query = { dataset: 'shareholding', code, start_date: cached, end_date: end, cache_ok: '1' }
  return coalesceShareholdingRequest(
    { method: 'GET', query: { ...query, ...overrides } },
    { setHeader() {}, status: (status) => ({ json: (body) => ({ status, ...body }) }) }
  )
}

it('repairs a silent gap even when an old exact-range cache claims live official data', async () => {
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
  const result = await stitched()
  expect(calls.finmind).toEqual([[code, first, first]])
  expect(result.data).toHaveLength(5)
  expect(read(dayFile(first)).row.foreignShareRatio).toBe(3)
})

it('fills only OTC gaps in one span, preserving official rows and the cached timestamp', async () => {
  const before = read(dayFile(cached))
  const calls = providers({ gaps: [first], fail: [last], fill: [first, middle, last] })
  const result = await stitched()
  expect(calls.finmind).toEqual([[code, first, last]])
  expect(calls.tpex.sort()).toEqual([first, middle, last, end])
  expect(result).toMatchObject({ status: 200, errors: [], rangeCoverage: { missingDays: [] } })
  expect(result.data.map((row) => row.date)).toEqual([cached, first, middle, last, end])
  expect(read(dayFile(cached))).toEqual(before)
  expect(
    [cached, first, middle, last, end].map((d) => read(dayFile(d)).row.foreignShareRatio)
  ).toEqual([1, 3, 2, 3, 2])
})

it('retains good days and reports only the unresolved gap after a partial FinMind reply', async () => {
  const calls = providers({ gaps: [first, last], fill: [first] })
  const result = await stitched()
  expect(calls.finmind).toEqual([[code, first, last]])
  expect(result.rangeCoverage.missingDays).toEqual([last])
  expect(result.rangeCoverage.providerMissingDays).toEqual([last])
  expect(result.errors).toEqual([])
  expect(result.provenance.freshness).toBe('cached')
  expect(read(dayFile(first)).row.foreignShareRatio).toBe(3)
  expect(fs.existsSync(dayFile(last))).toBe(false)
  const replay = await stitched()
  expect(replay.cacheHit).toBe(true)
  expect(replay.rangeCoverage).toEqual(result.rangeCoverage)
  expect(calls.finmind).toHaveLength(1)
  expect(calls.tpex).toHaveLength(4)
  vi.setSystemTime(new Date('2026-12-18T21:00:00Z'))
  await stitched()
  expect(calls.finmind.at(-1)).toEqual([code, last, last])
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
  const result = await stitched()
  expect(result.rangeCoverage).toMatchObject({ missingDays: [first, middle], finmindDays: [last] })
  expect(read(dayFile(last)).row.foreignShareRatio).toBe(0)
  expect(fs.existsSync(dayFile(first))).toBe(false)
  expect(fs.existsSync(dayFile(middle))).toBe(false)
})

it('keeps positive OTC rows on quota exhaustion without another full-range fallback', async () => {
  const calls = providers({ gaps: [first], quota: true })
  const result = await stitched()
  expect(calls.finmind).toEqual([[code, first, first]])
  expect(result.errors).toEqual([{ date: first, reason: 'quota-exceeded' }])
  expect(result.provenance.freshness).toBe('fallback')
  expect(result.degraded).toBe(true)
  expect(result.degradedMeta.reason).toBe('quota-exceeded')
  expect(read(dayFile(end)).row.foreignShareRatio).toBe(2)
  expect(fs.existsSync(dayFile(first))).toBe(false)
})

it('keeps the cached day when every uncached OTC lookup fails', async () => {
  const calls = providers({ fail: [first, middle, last, end], fill: [first, middle, last, end] })
  const result = await stitched()
  expect(calls.finmind).toEqual([[code, first, end]])
  expect(result.data.map((row) => row.date)).toEqual([cached, first, middle, last, end])
  expect(result.provenance.fallbackReason).toBe('tpex-failed')
})

it('propagates a rejected OTC range after clean listed misses and recovers via FinMind', async () => {
  const calls = providers({ fill: [first, middle, last, end] })
  // Day failures settle into errors[]. Force rejection of the entire second range instead.
  const utils = await import('../../src/lib/dataAdapters/twseOfficialUtils.js')
  const enumerate = utils.enumerateCalendarDaysIso
  vi.spyOn(utils, 'enumerateCalendarDaysIso')
    .mockImplementationOnce(enumerate)
    .mockImplementationOnce(() => {
      throw new Error('OTC range failed')
    })
  const result = await stitched()
  expect(calls.twse.sort()).toEqual([first, middle, last, end])
  expect(calls.finmind).toEqual([[code, first, end]])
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

async function seedEtf(date) {
  const { writeDayCacheRange } = await import('../../api/_lib/finmind-day-cache.js')
  const row = { date, foreignShareRatio: 1 }
  await writeDayCacheRange(cache, 'shareholding', etf, {
    startDate: date,
    endDate: date,
    rows: [row],
  })
  return row
}

it('keeps the ETF history on 429 and only requests its uncovered days', async () => {
  const row = await seedEtf(cached)
  const calls = providers({ quota: true })
  const result = await stitched({ code: etf })
  expect(calls).toEqual({ twse: [], tpex: [], finmind: [[etf, first, end]] })
  expect(result).toMatchObject({
    count: 1,
    data: [row],
    degraded: true,
    degradedMeta: { reason: 'quota-exceeded' },
    rangeCoverage: { missingDays: [first, middle, last, end] },
  })
})

it('does not requery an ETF before publication despite closed weekday gaps', async () => {
  vi.setSystemTime(new Date('2026-09-29T12:00:00+08:00'))
  const row = await seedEtf('2026-09-24')
  const calls = providers()
  const query = { code: etf, start_date: row.date, end_date: '2026-09-29' }
  for (let i = 0; i < 2; i++) {
    const result = await stitched(query)
    expect(result.data).toEqual([row])
    expect(result.provenance.freshness).toBe('cached')
    expect(result.errors).toEqual([])
  }
  expect(calls).toEqual({ twse: [], tpex: [], finmind: [] })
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
  const result = await stitched({ start_date: first })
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
    const result = await stitched(query)
    expect(result.source).toBe('official-shareholding')
    expect(result.provenance.source).toBe(listed ? 'twse' : 'tpex')
    expect(result.rangeCoverage.providerMissingDays).toEqual([middle])
    expect(result.errors).toEqual([])
    const replay = await stitched(query)
    expect(replay.cacheHit).toBe(true)
    expect(replay.provenance.source).toBe(result.provenance.source)
    expect(calls.finmind).toEqual([[code, middle, middle]])
  }
)

it('keeps available rows and the Sunday maintenance resume time', async () => {
  const { __setFinMindMaintenanceClockForTests } =
    await import('../../api/_lib/finmind-maintenance.js')
  vi.setSystemTime(new Date('2026-12-20T01:00:00+08:00'))
  __setFinMindMaintenanceClockForTests(() => Date.now())
  const calls = providers({ fail: [first] })
  const result = await stitched()
  expect(calls.finmind).toEqual([])
  expect(result.data.map((row) => row.date)).toEqual([cached, middle, last, end])
  expect(result.degraded).toBe(true)
  expect(result.degradedMeta).toMatchObject({
    maintenance: true,
    reason: 'finmind-maintenance',
    resumeAt: '2026-12-19T23:00:00.000Z',
  })
})

it('replays a fresh repair across a closed weekday without another upstream read', async () => {
  const holiday = '2026-09-25'
  const date = '2026-09-24'
  const calls = providers({ fail: [date], gaps: [holiday], fill: [date] })
  const query = { start_date: '2026-09-23', end_date: holiday }
  const live = await stitched(query)
  expect(live.rangeCoverage).toMatchObject({ missingDays: [holiday], finmindDays: [date] })
  const replay = await stitched(query)
  expect(replay.cacheHit).toBe(true)
  expect(replay.rangeCoverage).toEqual(live.rangeCoverage)
  expect(calls.finmind).toEqual([[code, date, date]])
  expect(calls.twse).toHaveLength(3)
  expect(calls.tpex).toHaveLength(3)
})

it('requires Friday when a requested range ends on the weekend', async () => {
  providers({ gaps: [end] })
  const result = await stitched({ end_date: '2026-11-29' })
  expect(result.errors).toEqual([{ date: end, reason: 'shareholding-missing' }])
  expect(result.provenance.freshness).toBe('fallback')
})

// Start on Sunday so a full query differs from even the widest weekday fill.
// Each expectation is [degraded, confirmedEmpty] for rows, empty, then 429.
const ok = [false, false]
const absent = [false, true]
const bad = [true, false]
for (const [id, cacheOk, official, route, expected] of [
  ['A', false, 'rows', 'fill', [ok, ok, bad]],
  ['B', false, 'empty', 'full', [ok, absent, bad]],
  ['C', false, 'error', 'full', [ok, bad, bad]],
  ['D', true, 'rows', 'fill', [ok, ok, bad]],
  ['E', true, 'empty', 'fill', [ok, bad, bad]],
  ['F', true, 'error', 'fill', [ok, bad, bad]],
]) {
  for (const [index, reply] of ['rows', 'empty', '429'].entries()) {
    it(`${id}${index + 1} cache=${cacheOk}, official=${official}, FinMind=${reply}`, async () => {
      const start = '2026-11-22'
      const full = route === 'full'
      const fill = full
        ? [cached, first, middle, last, end]
        : official === 'rows'
          ? [middle]
          : [first, middle, last, end]
      const calls = providers({
        empty: official !== 'rows',
        gaps: [middle],
        fail: official === 'error' ? [middle] : [],
        fill: reply === 'rows' ? fill : [],
        quota: reply === '429',
      })
      const result = await stitched({ start_date: start, cache_ok: cacheOk ? '1' : '0' })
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
      if (!cacheOk) expect(outcome.complete).toBe(!degraded)
      if (cacheOk) expect(result.data).toContainEqual({ date: cached, foreignShareRatio: 1 })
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
