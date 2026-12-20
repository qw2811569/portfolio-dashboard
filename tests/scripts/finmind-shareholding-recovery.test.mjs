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

async function stitched() {
  const { coalesceShareholdingRequest } = await import('../../api/finmind.js')
  const query = { dataset: 'shareholding', code, start_date: cached, end_date: end, cache_ok: '1' }
  return coalesceShareholdingRequest(
    { method: 'GET', query },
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
  expect(result.errors.map((error) => error.date)).toEqual([last])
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
  const result = await stitched()
  expect(result.rangeCoverage).toEqual({ missingDays: [first, middle], finmindDays: [last] })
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

async function cron() {
  const { buildTrackedStocksSnapshot, writeTrackedStocksSnapshot } =
    await import('../../api/_lib/tracked-stocks.js')
  const stocks = [{ code, name: '測試', type: '股票' }]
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

it('rejects a silent historical hole even when the last day is present', async () => {
  const calls = providers({ gaps: [first] })
  const { exit, receipt, result } = await cron()
  expect(exit).toBe(3)
  expect(calls.finmind).toEqual([[code, first, first]])
  expect(result).toMatchObject({
    warmed: 0,
    degraded: true,
    incomplete: [{ code, missingDays: [first] }],
  })
  expect(fs.existsSync(receipt)).toBe(false)
  expect(fs.existsSync(dayFile(first))).toBe(false)
  expect(read(dayFile(end)).row.foreignShareRatio).toBe(2)
})

it('does not turn two empty upstreams into a confirmed-empty cron receipt', async () => {
  const calls = providers({ empty: true })
  const { exit, receipt, result } = await cron()
  expect(calls.finmind).toHaveLength(1)
  expect(exit).toBe(3)
  expect(result).toMatchObject({ warmed: 0, confirmedEmpty: 0, degraded: true })
  expect(fs.existsSync(receipt)).toBe(false)
})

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
