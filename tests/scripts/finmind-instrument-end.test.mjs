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
    return Response.json({ status: 200, msg: 'success', ...evidence(dataset) })
  })
  const { buildTrackedStocksSnapshot, writeTrackedStocksSnapshot } =
    await import('../../api/_lib/tracked-stocks.js')
  const stocks = codes.map((code) => ({ code, name: '測試', type: '股票' }))
  const snapshot = buildTrackedStocksSnapshot({ portfolioId: 'me', stocks, now })
  await writeTrackedStocksSnapshot('me', snapshot)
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
  const cached = (code) =>
    fs.existsSync(path.join(root, 'finmind-cache/day/price', code, day + '.json'))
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
  [
    'read failure',
    () => {
      throw new Error('offline')
    },
  ],
  [
    'reissued',
    () => ({ data: [{ ...ended, date: '2026-11-25', end_date: '2027-05-24' }, ended] }),
  ],
]) {
  it('keeps the missing price blocking the day for ' + label, async () => {
    const { exit, requests } = await replay([warrant], evidence)
    assert.equal(exit, 3)
    assert.deepEqual(requests, [{ dataset: summary }])
    assert.equal(fs.existsSync(receipt), false)
  })
}

it('keeps the seven gaps visible alongside two provider empties and one ended issue', async () => {
  const { runWarmer } = await import('../../api/cron/warm-finmind-dataset.js')
  const normal = Array.from({ length: 19 }, (_, i) => String(9700 + i))
  const empty = ['9800', '9801']
  const future = { ...ended, date: '2026-12-01', end_date: '2027-05-31' }
  vi.stubGlobal('fetch', async () =>
    Response.json({ status: 200, msg: 'success', data: [future, ended] })
  )
  const result = await runWarmer({
    dataset: 'price',
    codes: [...normal, ...empty, warrant],
    origin: 'https://fixture.invalid',
    now: new Date(day + 'T22:00:00+08:00'),
    perStockPauseMs: 0,
    fetchImpl: async (url) => {
      const body = warmFixture(url, { weekdaysOnly: true })
      const { code, dataset, startDate, endDate } = body
      if (code === warrant) body.data = body.data.filter((row) => row.date < '2026-11-20')
      if (empty.includes(code)) {
        body.data = []
        body.absence = {
          kind: 'provider-reported-empty',
          source: 'finmind',
          httpStatus: 200,
          providerStatus: 200,
          count: 0,
          fetchedAt: now.toISOString(),
          code,
          dataset,
          startDate,
          endDate,
        }
      }
      return Response.json(body)
    },
  })
  assert.equal(result.warmed, 19)
  assert.equal(result.confirmedEmpty, 3)
  assert.equal(result.degraded, false)
  assert.deepEqual(result.coverageGaps, [
    {
      code: warrant,
      missingDays: [
        '2026-11-20',
        '2026-11-23',
        '2026-11-24',
        '2026-11-25',
        '2026-11-26',
        '2026-11-27',
        day,
      ],
    },
  ])
  const reasons = new Map(result.confirmedEmptyEvidence.map(({ code, reason }) => [code, reason]))
  assert.equal(reasons.get(warrant), 'instrument-ended')
  for (const code of empty) assert.equal(reasons.get(code), 'provider-reported-empty')
})

for (const [label, active, expected] of [
  ['delisted', false, 0],
  ['still listed on another market', true, 3],
]) {
  it('checks stock delisting against the security registry when ' + label, async () => {
    const code = '9901'
    const { exit, requests } = await replay(
      [code],
      (dataset) => ({
        data: [
          {
            stock_id: code,
            date: dataset === 'TaiwanStockDelisting' ? '2026-11-23' : active ? day : '2026-11-19',
          },
        ],
      }),
      code
    )
    assert.equal(exit, expected)
    assert.deepEqual(requests, [{ dataset: 'TaiwanStockDelisting' }, { dataset: 'TaiwanStockInfo' }])
    if (!active) {
      assert.deepEqual(JSON.parse(fs.readFileSync(receipt, 'utf8')).confirmedEmptyEvidence, [
        {
          code,
          reason: 'instrument-ended',
          source: 'TaiwanStockDelisting',
          delistingDate: '2026-11-23',
        },
      ])
    }
  })
}
