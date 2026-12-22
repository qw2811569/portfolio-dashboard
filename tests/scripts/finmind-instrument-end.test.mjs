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

const lastPrice = { date: '2026-11-18', stock_id: warrant, close: 10 }
const expectedEnd = {
  code: warrant,
  reason: 'instrument-ended',
  source: summary,
  lastTradingDay: ended.end_date,
}

async function cachePrice(date) {
  const { writeDayCacheRange } = await import('../../api/_lib/finmind-day-cache.js')
  await writeDayCacheRange(path.join(root, 'finmind-cache'), 'price', warrant, {
    startDate: date,
    endDate: date,
    rows: [{ date, code: warrant, close: 10 }],
  })
}

// Simulate only the dataset response and provider transport. Keep the cron
// completion check, local cache, governor and end-of-trading lookup real.
function nonPriceFixture({
  rows = [],
  price = { data: [lastPrice] },
  issues = [ended],
  extra,
} = {}) {
  const queries = []
  vi.stubGlobal('fetch', async (input) => {
    const params = new URL(input).searchParams
    const dataset = params.get('dataset')
    queries.push(dataset)
    if (dataset === summary) {
      return Response.json({ status: 200, msg: 'success', data: issues })
    }
    if (
      dataset !== 'TaiwanStockPrice' ||
      params.get('data_id') !== warrant ||
      params.get('start_date') > lastPrice.date ||
      params.get('end_date') !== day
    ) {
      throw new Error('unexpected query')
    }
    if (price instanceof Error) throw price
    return Response.json({ status: 200, msg: 'success', ...price })
  })
  const fetchImpl = async (input) => Response.json({ ...warmFixture(input), data: rows, ...extra })
  return { fetchImpl, queries }
}

async function replayNonPrice(dataset, options, code = warrant) {
  const { fetchImpl, queries } = nonPriceFixture(options)
  const transport = await import('../../scripts/cron/in-process.mjs')
  const spy = vi.spyOn(transport, 'internalFetch').mockImplementation(fetchImpl)
  try {
    const { buildTrackedStocksSnapshot, writeTrackedStocksSnapshot } =
      await import('../../api/_lib/tracked-stocks.js')
    const stocks = [{ code, name: '測試', type: '股票' }]
    const snapshot = buildTrackedStocksSnapshot({ portfolioId: 'me', stocks, now })
    await writeTrackedStocksSnapshot('me', snapshot)
    const name = 'warm-finmind-dataset@' + dataset
    const exit = await runCron([name, '--date', day], { now })
    const file = path.join(root, 'cron-runs', name, day + '.json')
    const record = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
    return { exit, record, queries }
  } finally {
    spy.mockRestore()
  }
}

const active = { stock_id: 'ZZWRT', date: '2026-11-02', end_date: '2027-03-31' }
const fallback = {
  provenance: {
    source: 'finmind',
    freshness: 'live',
    fetchedAt: now.toISOString(),
    preliminary: false,
    fallbackReason: 'twse-failed',
  },
}
const notApplicable = {
  code: active.stock_id,
  reason: 'not-applicable',
  source: summary,
  instrumentType: 'warrant',
  listingDate: active.date,
  lastTradingDay: active.end_date,
}

// Keep the actual internal route and official adapter. A non-common code
// takes the adapter's fallback path before any exchange request is sent.
// The price window opens 90 days before the requested day.
const windowStart = '2026-09-01'
const endedOn = (end_date) => ({ ...ended, date: '2023-07-12', end_date })
const fallbackDatasets = {
  margin: 'TaiwanStockMarginPurchaseShortSale',
  institutional: 'TaiwanStockInstitutionalInvestorsBuySell',
}
for (const [dataset, source] of Object.entries(fallbackDatasets)) {
  for (const [label, issues, priceDate, expected] of [
    // A live warrant can have institutional rows. Its empty answer is the provider's word, and only
    // evidence about the instrument itself is written to the receipt.
    ['active', [active], null, dataset === 'margin' ? notApplicable : 'provider-empty'],
    ['expired with price evidence', [ended], lastPrice.date, expectedEnd],
    ['expired without price evidence', [ended], null, null],
    ['expired with a later trade', [ended], day, null],
    [
      'expired before the price window opened',
      [endedOn('2024-01-09'), endedOn('2026-08-31')],
      null,
      { ...expectedEnd, lastTradingDay: '2026-08-31' },
    ],
    ['expired on the first day of the price window', [endedOn(windowStart)], null, null],
    [
      'old, with one issue that ended inside the window',
      [endedOn('2026-08-31'), ended],
      null,
      null,
    ],
    ['not in the warrant table', [], null, null],
  ]) {
    it(`checks the real ${dataset} fallback through cron for a warrant ${label}`, async () => {
      const code = 'ZZWRT1'
      const queries = []
      const opened = []
      vi.stubGlobal('fetch', async (input) => {
        const params = new URL(input).searchParams
        const key = params.get('dataset')
        queries.push(key)
        const data = []
        if (key === summary) data.push(...issues.map((issue) => ({ ...issue, stock_id: code })))
        else if (params.get('data_id') !== code) throw new Error('unexpected code')
        else if (key === 'TaiwanStockPrice') {
          opened.push(params.get('start_date'))
          if (priceDate) data.push({ date: priceDate, stock_id: code, close: 10 })
        } else if (key !== source) throw new Error('unexpected dataset')
        return Response.json({ status: 200, msg: 'success', data })
      })
      const { buildTrackedStocksSnapshot, writeTrackedStocksSnapshot } =
        await import('../../api/_lib/tracked-stocks.js')
      const stocks = [{ code, name: '測試', type: '股票' }]
      const snapshot = buildTrackedStocksSnapshot({ portfolioId: 'me', stocks, now })
      await writeTrackedStocksSnapshot('me', snapshot)
      const name = 'warm-finmind-dataset@' + dataset
      const exit = await runCron([name, '--date', day], { now })
      const file = path.join(root, 'cron-runs', name, day + '.json')
      assert.equal(exit, expected ? 0 : 3)
      const expired = issues.length > 0 && issues[0] !== active
      assert.deepEqual(queries, expired ? [source, summary, 'TaiwanStockPrice'] : [source, summary])
      assert.deepEqual(opened, expired ? [windowStart] : [])
      if (!expected) return assert.equal(fs.existsSync(file), false)
      const recorded = JSON.parse(fs.readFileSync(file, 'utf8')).confirmedEmptyEvidence
      // The receipt may also keep the provider's own empty answer, but must not call the warrant ended.
      if (expected === 'provider-empty')
        return assert.deepEqual(recorded ?? [{ code, reason: 'provider-reported-empty' }], [
          { code, reason: 'provider-reported-empty' },
        ])
      assert.deepEqual(recorded, [{ ...expected, code }])
    })
  }
}

it('records active warrant evidence in the margin cron receipt on an empty fallback', async () => {
  const { exit, record, queries } = await replayNonPrice(
    'margin',
    { issues: [active], extra: fallback },
    active.stock_id
  )
  assert.equal(exit, 0)
  assert.deepEqual(record.confirmedEmptyEvidence, [notApplicable])
  assert.deepEqual(queries, [summary])
})

it('rejects a normal stock on the same empty margin fallback, without a receipt', async () => {
  const { exit, record } = await replayNonPrice(
    'margin',
    { issues: [active], extra: fallback },
    'ZZEQ01'
  )
  assert.equal(exit, 3)
  assert.equal(record, null)
})

async function emptyWarm({
  dataset = 'margin',
  codes = [active.stock_id],
  snapshot = { data: [active] },
  extra = fallback,
} = {}) {
  const { runWarmer, shouldMarkWarmSuccess } = await import('../../api/cron/warm-finmind-dataset.js')
  const queries = []
  vi.stubGlobal('fetch', async (input) => {
    const key = new URL(input).searchParams.get('dataset')
    queries.push(key)
    if (key !== summary || snapshot instanceof Error) throw new Error('offline')
    return Response.json({ status: 200, msg: 'success', ...snapshot })
  })
  const result = await runWarmer({
    dataset,
    codes,
    origin: 'https://fixture.invalid',
    now: new Date(day + 'T22:00:00+08:00'),
    perStockPauseMs: 0,
    fetchImpl: async (input) => {
      const body = warmFixture(input)
      const fields = typeof extra === 'function' ? extra(body) : extra
      return Response.json({ ...body, data: [], ...fields })
    },
  })
  return { result, queries, success: shouldMarkWarmSuccess(result) }
}

it('only excuses a matching margin warrant in a mixed run, sharing a single snapshot', async () => {
  const { result, queries, success } = await emptyWarm({ codes: ['ZZEQ01', active.stock_id] })
  assert.deepEqual(queries, [summary])
  assert.deepEqual(result.confirmedEmptyEvidence, [notApplicable])
  assert.equal(result.confirmedEmpty, 1)
  assert.equal(result.unknownEmpty, 1)
  assert.equal(result.unknowns[0].code, 'ZZEQ01')
  assert.equal(result.degraded, true)
  assert.equal(success, false)
})

it('confirms a warrant fallback without claiming a warmed row or a price gap', async () => {
  const { result, success } = await emptyWarm()
  assert.deepEqual(result.confirmedEmptyEvidence, [notApplicable])
  assert.equal(result.warmed, 0)
  assert.equal(result.unknownEmpty, 0)
  assert.equal(result.degraded, false)
  assert.equal(success, true)
})

it('leaves an unconfirmed non-fallback empty on the existing end-of-trading path', async () => {
  const { result, queries, success } = await emptyWarm({ extra: {} })
  assert.deepEqual(queries, ['TaiwanStockPrice'])
  assert.equal(result.unknownEmpty, 1)
  assert.equal(success, false)
})

for (const withFallback of [false, true]) {
  it('checks exact stock margin evidence with fallback=' + withFallback, async () => {
    const { result, queries, success } = await emptyWarm({
      codes: ['ZZEQ01'],
      extra: ({ code, dataset, startDate, endDate }) => ({
        ...(withFallback ? fallback : {}),
        absence: {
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
        },
      }),
    })
    assert.deepEqual(queries, withFallback ? [summary] : [])
    assert.equal(result.unknownEmpty, withFallback ? 1 : 0)
    assert.deepEqual(
      result.confirmedEmptyEvidence,
      withFallback ? [] : [{ code: 'ZZEQ01', reason: 'provider-reported-empty' }]
    )
    assert.equal(success, !withFallback)
  })
}

it('keeps ordinary stock shareholding gaps unknown', async () => {
  const { result, queries, success } = await emptyWarm({
    dataset: 'shareholding',
    codes: ['ZZEQ', 'XXEQ'],
  })
  assert.deepEqual(queries, [])
  assert.equal(result.unknownEmpty, 2)
  assert.equal(result.confirmedEmpty, 0)
  assert.equal(result.degraded, true)
  assert.equal(success, false)
})

it('uses the issue covering the requested day even when the code has been reused', async () => {
  const prior = { ...active, date: '2026-01-02', end_date: '2026-10-30' }
  const current = { ...active, end_date: day }
  const future = { ...active, date: '2026-12-01' }
  const { result, success } = await emptyWarm({ snapshot: { data: [future, prior, current] } })
  assert.deepEqual(result.confirmedEmptyEvidence, [{ ...notApplicable, lastTradingDay: day }])
  assert.equal(success, true)
})

it('treats identical copies of a warrant record as a single issue', async () => {
  const { result, success } = await emptyWarm({ snapshot: { data: [active, { ...active }] } })
  assert.deepEqual(result.confirmedEmptyEvidence, [notApplicable])
  assert.equal(success, true)
})

for (const extra of [
  { isPartial: true },
  { errors: ['failed'] },
  { rangeCoverage: { stopReason: 'failfast' } },
  { provenance: { ...fallback.provenance, freshness: 'stale' } },
  { code: 'ZZOTHER' },
  { startDate: '2026-01-01' },
  { degraded: true },
]) {
  it('does not excuse an invalid margin response with ' + Object.keys(extra)[0], async () => {
    const { result, queries, success } = await emptyWarm({ extra: { ...fallback, ...extra } })
    assert.deepEqual(queries, [])
    assert.equal(result.confirmedEmpty, 0)
    assert.equal(success, false)
  })
}

for (const [label, snapshot] of [
  ['offline', new Error('offline')],
  ['no match', { data: [] }],
  ['partial', { data: [active], isPartial: true }],
  ['invalid date', { data: [{ ...active, date: '2026-11-31' }] }],
  ['future issue', { data: [{ ...active, date: '2026-12-01' }] }],
  ['ambiguous issue', { data: [active, { ...active, date: '2026-11-03' }] }],
  ['conflicting details', { data: [active, { ...active, stock_name: '另一檔' }] }],
]) {
  it('keeps empty margin unknown when the warrant snapshot is ' + label, async () => {
    const { result, queries, success } = await emptyWarm({ snapshot })
    assert.deepEqual(queries, [summary])
    assert.equal(result.confirmedEmpty, 0)
    assert.equal(result.unknownEmpty, 1)
    assert.equal(success, false)
  })
}

for (const dataset of ['price', 'institutional', 'shareholding', 'valuation']) {
  it(dataset + ' does not inherit the margin exception on an empty fallback', async () => {
    const { result, queries, success } = await emptyWarm({ dataset })
    assert.deepEqual(queries, [])
    assert.equal(result.unknownEmpty, 1)
    assert.equal(success, false)
  })
}

for (const dataset of ['institutional', 'shareholding', 'valuation', 'margin']) {
  it(dataset + ' confirms an unknown empty using the cached price before expiry', async () => {
    await cachePrice(lastPrice.date)
    const { exit, record, queries } = await replayNonPrice(dataset)
    assert.equal(exit, 0)
    assert.deepEqual(record.confirmedEmptyEvidence, [expectedEnd])
    assert.deepEqual(queries, [summary])
  })

  it(dataset + ' confirms a missing day with older rows and a fresh price lookup', async () => {
    const { exit, record, queries } = await replayNonPrice(dataset, {
      rows: [{ date: dataset === 'valuation' ? '2026-03-12' : '2026-11-12', code: warrant }],
    })
    assert.equal(exit, 0)
    assert.deepEqual(record.confirmedEmptyEvidence, [expectedEnd])
    assert.deepEqual(queries, ['TaiwanStockPrice', summary])
  })
}

for (const [label, options] of [
  ['no end evidence', { issues: [] }],
  ['no prices', { price: { data: [] } }],
  ['price error', { price: new Error('offline') }],
  ['partial prices', { price: { data: [lastPrice], isPartial: true } }],
  ['another code', { price: { data: [{ ...lastPrice, stock_id: '099992' }] } }],
  ['later price', { price: { data: [{ ...lastPrice, date: '2026-11-23' }, lastPrice] } }],
  ['reissue', { issues: [ended, { ...ended, date: '2026-11-25', end_date: '2027-05-24' }] }],
  ['older rows without evidence', { rows: [{ date: '2026-11-12' }], issues: [] }],
]) {
  it('keeps the non-price job incomplete for ' + label, async () => {
    const { exit, record } = await replayNonPrice('institutional', options)
    assert.equal(exit, 3)
    assert.equal(record, null)
  })
}

for (const [label, options] of [
  ['partial empty', { extra: { isPartial: true } }],
  ['partial rows', { rows: [{ date: '2026-11-12' }], extra: { errors: ['failed'] } }],
  ['missing write of a returned row', { rows: [{ date: day }] }],
]) {
  it('does not look up an end for ' + label, async () => {
    const { exit, record, queries } = await replayNonPrice('margin', options)
    assert.equal(exit, 3)
    assert.equal(record, null)
    assert.deepEqual(queries, [])
  })
}

it('keeps a cached query-day price blocking the exception', async () => {
  await cachePrice(lastPrice.date)
  await cachePrice(day)
  const { exit, record, queries } = await replayNonPrice('shareholding')
  assert.equal(exit, 3)
  assert.equal(record, null)
  assert.deepEqual(queries, [])
})

it('uses price history beyond the 20-day warm window on a later backfill', async () => {
  await cachePrice(lastPrice.date)
  const { runWarmer } = await import('../../api/cron/warm-finmind-dataset.js')
  const { fetchImpl, queries } = nonPriceFixture()
  const result = await runWarmer({
    dataset: 'institutional',
    codes: [warrant],
    origin: 'https://fixture.invalid',
    now: new Date('2026-12-17T22:00:00+08:00'),
    fetchImpl,
  })
  assert.deepEqual(result.confirmedEmptyEvidence, [expectedEnd])
  assert.deepEqual(queries, [summary])
})

it('memoizes both positive and negative lookups only within one run', async () => {
  const { runWarmer } = await import('../../api/cron/warm-finmind-dataset.js')
  for (const issues of [[], [ended]]) {
    const { fetchImpl, queries } = nonPriceFixture({ issues })
    const result = await runWarmer({
      dataset: 'margin',
      codes: [warrant, warrant],
      origin: 'https://fixture.invalid',
      now: new Date(day + 'T22:00:00+08:00'),
      perStockPauseMs: 0,
      fetchImpl,
    })
    assert.deepEqual(queries, ['TaiwanStockPrice', summary])
    assert.equal(result.confirmedEmpty, issues.length ? 2 : 0)
    assert.equal(result.unknownEmpty, issues.length ? 0 : 2)
  }
})
