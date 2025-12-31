// @vitest-environment node
// Only HTTP/storage writes are doubled; producer and snapshot pricing are real.
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { fetchAllStockDailyPrices, fetchValuationMetrics } from '../../api/_lib/twse-market-data.js'
import { _resetRetrySpacingForTest } from '../../api/_lib/retry-with-backoff.js'
import { priceFields, priceRow } from '../fixtures/twse-prices.js'

const { ledger, marker } = vi.hoisted(() => ({ ledger: vi.fn(), marker: vi.fn() }))
vi.mock('../../api/_lib/silentDropLog.js', () => ({ recordSilentDrop: ledger }))
vi.mock('../../src/lib/cronLastSuccess.js', () => ({ markCronOutcome: marker }))
import {
  resolveSnapshotQuotes,
  buildPortfolioSnapshot,
  snapshotPortfolios,
} from '../../api/cron/snapshot-portfolios.js'

const noWait = { maxAttempts: 1, minSpacingMs: 0 }
const reply = (payload) => ({ ok: true, status: 200, json: async () => payload })
const read = (payload, options = {}, date = '2026-10-07') =>
  fetchAllStockDailyPrices(date, {
    fetchImpl: async () => reply(payload),
    retryOptions: noWait,
    ...options,
  })
const shape = { name: 'ShapeMismatchError', reason: 'shape-mismatch', code: 'shape_mismatch' }
beforeEach(() => {
  vi.clearAllMocks()
  _resetRetrySpacingForTest()
})
afterEach(() => {
  vi.restoreAllMocks()
  _resetRetrySpacingForTest()
})

it('price-normal: full normalization, extra metadata and non-four-digit ASCII code', async () => {
  const [row] = await read([priceRow({ Code: ' 006208A ', extra: true })])
  expect(row).toEqual({
    code: '006208A',
    name: '示例',
    shortName: '示例',
    date: '2026-10-07',
    tradeVolume: 1000,
    tradeValue: 2000,
    openingPrice: 10,
    highestPrice: 12,
    lowestPrice: 9,
    closingPrice: 11.5,
    change: 1.5,
    transactions: 20,
  })
})
it.each(['', '--', '---', '0', ' 1,234.50 ', '0.01'])(
  'price-close-valid: %j preserves unknown/zero',
  async (ClosingPrice) => {
    const recorder = vi.fn()
    const [row] = await read([priceRow({ ClosingPrice })], { silentDropRecorder: recorder })
    expect(row.closingPrice).toBe(
      ['', '--', '---'].includes(ClosingPrice)
        ? null
        : Number(ClosingPrice.replace(/,/g, '').trim())
    )
    expect(recorder).not.toHaveBeenCalled()
  }
)
it.each(['1151007', '115/10/07', '20261007', '2026-10-07', '99/01/01', '1130229'])(
  'price-date-valid: %s',
  async (Date) => {
    const result = await fetchAllStockDailyPrices(undefined, {
      fetchImpl: async () => reply([priceRow({ Date })]),
      retryOptions: noWait,
    })
    expect(result).toHaveLength(1)
    expect(result[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  }
)
it('price-unconsumed: empty name and strange unused numeric strings stay accepted', async () => {
  const raw = priceRow({ Name: '' })
  for (const key of priceFields.filter(
    (key) => !['Date', 'Code', 'ClosingPrice', 'Name'].includes(key)
  ))
    raw[key] = 'unknown'
  const [row] = await read([raw])
  expect(row).toMatchObject({ code: '2330', name: '', closingPrice: 11.5, tradeVolume: null })
})
it('price-empty: bare [] is legal without ledger', async () => {
  const recorder = vi.fn()
  expect(await read([], { silentDropRecorder: recorder })).toEqual([])
  expect(recorder).not.toHaveBeenCalled()
})
it('price-filter: valid latest date mismatch is legal, URL has no date parameter', async () => {
  const recorder = vi.fn()
  const fetchImpl = vi.fn(async () => reply([priceRow()]))
  expect(await read(null, { fetchImpl, silentDropRecorder: recorder }, '2026-10-08')).toEqual([])
  expect(fetchImpl.mock.calls[0][0]).toBe(
    'https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL?response=json'
  )
  expect(recorder).not.toHaveBeenCalled()
})

const badEnvelopes = [
  null,
  true,
  1,
  'html',
  {},
  { data: [] },
  { data: [priceRow()] },
  { data: null },
]
it.each(badEnvelopes.map((payload, i) => [i, payload]))(
  'price-envelope: %s typed reject ledger once',
  async (_i, payload) => {
    const recorder = vi.fn()
    await expect(read(payload, { silentDropRecorder: recorder })).rejects.toMatchObject(shape)
    expect(recorder).toHaveBeenCalledTimes(1)
    expect(recorder.mock.calls[0][0]).toMatchObject({
      source: 'twse',
      dataset: 'twse-stock-day-all',
      reason: 'shape-mismatch',
      attempts: 1,
    })
  }
)
const badRows = [
  null,
  [],
  'row',
  true,
  {},
  ...priceFields.flatMap((key) => {
    const missing = priceRow()
    delete missing[key]
    return [
      missing,
      ...[null, 1, true, [], {}, new Date()].map((value) => priceRow({ [key]: value })),
    ]
  }),
  ...['', ' ', '23 30', '2330!', '台積'].map((Code) => priceRow({ Code })),
  ...['', 'garbage', '1150230', '1151301', '1150001', '1150100', '1140229'].map((Date) =>
    priceRow({ Date })
  ),
  ...[
    '-1',
    'NaN',
    'Infinity',
    '1e3',
    '0x10',
    '1,23',
    '1,,000',
    '12.3.4',
    'unknown',
    '9'.repeat(400),
  ].map((ClosingPrice) => priceRow({ ClosingPrice })),
]
it.each(badRows.map((row, i) => [i, row]))(
  'price-row: bad %s fails mixed batch before normalization/filter',
  async (_i, row) => {
    const recorder = vi.fn()
    await expect(read([priceRow(), row], { silentDropRecorder: recorder })).rejects.toMatchObject(
      shape
    )
    expect(recorder).toHaveBeenCalledTimes(1)
  }
)
it('price-sparse: holes in raw batch are rejected', async () => {
  const payload = [priceRow(), , priceRow()]
  await expect(read(payload)).rejects.toMatchObject(shape)
})
it('price-own-key: inherited string cannot satisfy required field', async () => {
  const row = priceRow()
  delete row.ClosingPrice
  Object.setPrototypeOf(row, { ClosingPrice: '11.5' })
  await expect(read([row])).rejects.toMatchObject(shape)
})
it('price-offdate-bad: bad nonmatching row still rejects the whole batch', async () => {
  await expect(
    read([priceRow(), priceRow({ Date: '1151006', ClosingPrice: 'unknown' })])
  ).rejects.toMatchObject(shape)
})
it('price-json: malformed JSON typed reject and ledger once', async () => {
  const recorder = vi.fn()
  await expect(
    read(null, {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('bad json')
        },
      }),
      silentDropRecorder: recorder,
    })
  ).rejects.toMatchObject(shape)
  expect(recorder).toHaveBeenCalledTimes(1)
})
it.each(['Error', 'AbortError'])(
  'price-transport: body %s remains original, not shape',
  async (name) => {
    const error = Object.assign(new Error('read reset'), { name })
    const recorder = vi.fn()
    await expect(
      read(null, {
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => {
            throw error
          },
        }),
        silentDropRecorder: recorder,
      })
    ).rejects.toMatchObject(
      name === 'AbortError' ? { name: 'TimeoutError', reason: 'timeout' } : error
    )
    expect(recorder).toHaveBeenCalledTimes(1)
    expect(recorder.mock.calls[0][0].reason).not.toBe('shape-mismatch')
  }
)
it('price-http: status and no-retry ledger stay original', async () => {
  const recorder = vi.fn()
  const fetchImpl = vi.fn(async () => ({ ok: false, status: 400 }))
  await expect(read(null, { fetchImpl, silentDropRecorder: recorder })).rejects.toMatchObject({
    status: 400,
  })
  expect(fetchImpl).toHaveBeenCalledTimes(1)
  expect(recorder).toHaveBeenCalledTimes(1)
})
it('price-recorder: recorder rejection cannot replace typed error', async () => {
  await expect(
    read(
      {},
      {
        silentDropRecorder: async () => {
          throw new Error('ledger offline')
        },
      }
    )
  ).rejects.toMatchObject(shape)
})
it('price-sibling-policy: valuation follows its strict contract and preserves empty', async () => {
  for (const payload of [{ data: [] }, {}]) {
    await expect(
      fetchValuationMetrics('2026-10-07', {
        fetchImpl: async () => reply(payload),
        retryOptions: noWait,
      })
    ).rejects.toMatchObject({ reason: 'shape-mismatch' })
  }
  await expect(
    fetchValuationMetrics('2026-10-07', {
      fetchImpl: async () => reply([]),
      retryOptions: noWait,
    })
  ).resolves.toEqual([])
})

const closeSnapshot = {
  date: '2026-10-07',
  asOf: '2026-10-07T13:30:00+08:00',
  basis: 'shioaji-raw',
  prices: { 2330: { close: 100, exchange: 'TSE' } },
}
const holdings = [
  { code: '2330', qty: 2, price: 9 },
  { code: '2317', qty: 1, price: 999 },
]
const resolve = (payload) =>
  resolveSnapshotQuotes({
    seedDate: '2026-10-07',
    loadClosePrices: async () => closeSnapshot,
    loadPrices: (date) =>
      fetchAllStockDailyPrices(date, {
        fetchImpl: async () => reply(payload),
        retryOptions: noWait,
        silentDropRecorder: ledger,
      }),
    silentDropRecorder: ledger,
  })
it.each([{}, [priceRow(), priceRow({ Code: '2317', ClosingPrice: 'bad' })]])(
  'price-snapshot-reject: real producer preserves Shioaji/error and never writes bogus overlay',
  async (payload) => {
    const result = await resolve(payload)
    expect(result.pricing.fallbackError).toMatch(/TWSE response shape mismatch/)
    expect(result.quotes).toMatchObject({ 2330: { price: 100, source: 'shioaji' } })
    expect(result.quotes['2317']).toBeUndefined()
    expect(ledger).toHaveBeenCalledTimes(1)
    const snapshot = buildPortfolioSnapshot('me', holdings, result.quotes, '2026-10-07', {
      pricing: result.pricing,
    })
    expect(snapshot.pricing).toMatchObject({
      missingCodes: ['2317'],
      degraded: true,
      degradedReason: 'missing-close-prices',
      sourceCounts: { shioaji: 1, missing: 1 },
      fallbackError: expect.any(String),
    })
    expect(snapshot).toMatchObject({ pricedCount: 1, missingPriceCount: 1, totalValue: 200 })
  }
)
it('price-snapshot-normal: Shioaji authority, same-date supplement, unknown excluded', async () => {
  const result = await resolve([
    priceRow({ ClosingPrice: '999' }),
    priceRow({ Code: '2317', ClosingPrice: '50' }),
    priceRow({ Code: '2454', ClosingPrice: '--' }),
  ])
  expect(result.pricing.fallbackError).toBeNull()
  expect(result.quotes['2330'].price).toBe(100)
  expect(result.quotes['2317']).toMatchObject({
    price: 50,
    source: 'twse-stock-day-all',
    asOf: '2026-10-07',
  })
  expect(result.quotes['2454']).toBeUndefined()
})
it('price-snapshot-writer: typed fallback failure persists missing metadata and existing success marker', async () => {
  const writeSnapshot = vi.fn()
  const result = await snapshotPortfolios({
    now: new Date('2026-10-07T15:00:00+08:00'),
    listImpl: async () => ({ blobs: [] }),
    token: 'fixture',
    fetchImpl: async (url) =>
      String(url).includes('/api/brain')
        ? reply({ holdings })
        : reply({ portfolios: [{ id: 'me' }] }),
    loadClosePrices: async () => closeSnapshot,
    loadPrices: (date) =>
      fetchAllStockDailyPrices(date, {
        fetchImpl: async () => reply({}),
        retryOptions: noWait,
        silentDropRecorder: ledger,
      }),
    writeSnapshot,
  })
  expect(result).toMatchObject({ succeeded: 1, failed: 0 })
  expect(writeSnapshot).toHaveBeenCalledTimes(1)
  expect(writeSnapshot.mock.calls[0][1]).toMatchObject({
    totalValue: 200,
    pricing: { fallbackError: expect.any(String), missingCodes: ['2317'], degraded: true },
    missingPriceCount: 1,
  })
  expect(marker).toHaveBeenCalledWith(
    'snapshot-portfolios',
    expect.objectContaining({ produced: true })
  )
  expect(ledger).toHaveBeenCalledTimes(1)
})
