// @vitest-environment node
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, it, vi } from 'vitest'
import { runCron } from '../../scripts/cron/run-cron.mjs'
import { warmFixture } from '../fixtures/finmind-warm.js'

const day = '2026-11-30'
const now = new Date('2026-12-18T14:00:00Z')
const job = 'warm-finmind-dataset@price'
const warrant = '099991'
const ended = { stock_id: warrant, date: '2026-05-19', end_date: '2026-11-19' }
const summary = 'TaiwanStockInfoWithWarrantSummary'
let root
let receipt

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-ended-'))
  receipt = path.join(root, 'cron-runs', job, day + '.json')
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
  vi.stubEnv('FINMIND_CACHE_DIR', '')
  vi.stubEnv('WORKSPACE_ROOT', root)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

async function replay(codes, evidence, gapCode = warrant) {
  const requests = []
  const prices = []
  vi.stubGlobal('fetch', async (input) => {
    const url = new URL(input)
    const dataset = url.searchParams.get('dataset')
    const code = url.searchParams.get('data_id')
    if (dataset === 'TaiwanStockPrice') {
      prices.push(code)
      const data = warmFixture(url, { weekdaysOnly: true }).data
        .filter(({ date }) => code !== gapCode || date < '2026-11-20')
        .map(({ date }) => ({ date, stock_id: code, close: 10 }))
      return Response.json({ status: 200, msg: 'success', data })
    }
    requests.push(Object.fromEntries(url.searchParams))
    return Response.json({ status: 200, msg: 'success', ...evidence() })
  })
  const { buildTrackedStocksSnapshot, writeTrackedStocksSnapshot } =
    await import('../../api/_lib/tracked-stocks.js')
  const stocks = codes.map((code) => ({ code, name: '測試', type: '股票' }))
  await writeTrackedStocksSnapshot('me', buildTrackedStocksSnapshot({ portfolioId: 'me', stocks, now }))
  const exit = await runCron([job, '--date', day], { now })
  assert.deepEqual(prices.sort(), [...codes].sort())
  const { readLastSuccess } = await import('../../api/_lib/last-success-store.js')
  assert.equal(await readLastSuccess('warm-finmind-price', null), null)
  return { exit, requests }
}

it('backfills 21 normal codes and a warrant missing every trading day from Nov 20', async () => {
  const normal = Array.from({ length: 21 }, (_, i) => String(9700 + i))
  const { exit, requests } = await replay([...normal, warrant], () => ({ data: [ended] }))
  assert.equal(exit, 0)
  assert.deepEqual(requests, [{ dataset: summary }])
  assert.deepEqual(JSON.parse(fs.readFileSync(receipt, 'utf8')).confirmedEmptyEvidence, [
    { code: warrant, reason: 'instrument-ended', source: summary, lastTradingDay: '2026-11-19' },
  ])
  const cached = (code) => fs.existsSync(path.join(root, 'finmind-cache/day/price', code, day + '.json'))
  assert.ok(normal.every(cached))
  assert.equal(cached(warrant), false)
}, 30000)

for (const [label, evidence] of [
  ['no evidence', () => ({ data: [] })],
  ['different code', () => ({ data: [{ ...ended, stock_id: '099992' }] })],
  ['last trading day itself', () => ({ data: [{ ...ended, end_date: day }] })],
  ['still active', () => ({ data: [{ ...ended, end_date: '2026-12-01' }] })],
  ['impossible date', () => ({ data: [{ ...ended, end_date: '2026-11-00' }] })],
  ['later price contradicts end', () => ({ data: [{ ...ended, end_date: '2026-11-18' }] })],
  ['partial response', () => ({ data: [ended], isPartial: true })],
  ['provider error', () => ({ data: [ended], status: 503 })],
  ['read failure', () => { throw new Error('offline') }],
  ['reissued', () => ({
    data: [{ ...ended, date: '2026-11-25', end_date: '2027-05-24' }, ended],
  })],
]) {
  it('keeps the missing price blocking the day for ' + label, async () => {
    const { exit, requests } = await replay([warrant], evidence)
    assert.equal(exit, 3)
    assert.deepEqual(requests, [{ dataset: summary }])
    assert.equal(fs.existsSync(receipt), false)
  })
}
