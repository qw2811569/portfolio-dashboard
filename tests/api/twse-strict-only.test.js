// @vitest-environment node
// #1109 residual 3: the TWSE helpers keep a single failure path. A wrong
// envelope or unreadable JSON is a typed ShapeMismatchError (ledgered once),
// never `[]`; only each endpoint's own schema-valid empty form or exact
// closed-day sentinel reads as "no rows". HTTP is the only double.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fetchAllStockDailyPrices,
  fetchInstitutionalInvestors,
  fetchListedStocksCatalog,
  fetchMarginTradingBalances,
  fetchValuationMetrics,
} from '../../api/_lib/twse-market-data.js'
import { _resetRetrySpacingForTest } from '../../api/_lib/retry-with-backoff.js'
import { marginNoData } from '../fixtures/twse-margin.js'
import { t86Payload } from '../fixtures/twse-t86.js'

const noWait = { maxAttempts: 1, minSpacingMs: 0 }
const shape = { name: 'ShapeMismatchError', reason: 'shape-mismatch', code: 'shape_mismatch' }
const T86_NO_DATA = { stat: '很抱歉，沒有符合條件的資料!', total: 0 }
const reply = (payload) => ({ ok: true, status: 200, json: async () => payload })
const unreadable = (error) => ({
  ok: true,
  status: 200,
  json: async () => {
    throw error
  },
})

// The three OpenAPI array endpoints all go through fetchTwseArray.
const arrayProducers = [
  ['catalog', (options) => fetchListedStocksCatalog(options)],
  ['daily-price', (options) => fetchAllStockDailyPrices('2026-10-07', options)],
  ['valuation', (options) => fetchValuationMetrics('2026-10-07', options)],
]
const call = (producer, response, recorder = vi.fn()) =>
  producer({
    fetchImpl: async () => response,
    retryOptions: noWait,
    silentDropRecorder: recorder,
  })

beforeEach(() => {
  _resetRetrySpacingForTest()
})

describe.each(arrayProducers)('%s: wrong shape only throws', (_name, producer) => {
  it.each([
    ['null body', null],
    ['empty object', {}],
    ['data is not an array', { data: 'rows' }],
    ['string body', 'ok'],
    // Another endpoint's closed-day sentinel is not a legal empty answer here.
    ['T86 closed-day sentinel', T86_NO_DATA],
    ['MI_MARGN closed-day sentinel', marginNoData],
  ])('%s → typed reject with one ledger entry, never []', async (_label, payload) => {
    const recorder = vi.fn()
    await expect(call(producer, reply(payload), recorder)).rejects.toMatchObject(shape)
    expect(recorder).toHaveBeenCalledOnce()
    expect(recorder.mock.calls[0][0]).toMatchObject({ reason: 'shape-mismatch' })
  })

  it('invalid JSON → typed reject that keeps the SyntaxError as cause', async () => {
    const cause = new SyntaxError('Unexpected token < in JSON')
    const recorder = vi.fn()
    await expect(call(producer, unreadable(cause), recorder)).rejects.toMatchObject({
      ...shape,
      cause,
    })
    expect(recorder).toHaveBeenCalledOnce()
  })

  it('body transport failure keeps its own error instead of becoming shape', async () => {
    const network = Object.assign(new Error('socket reset'), { code: 'ECONNRESET' })
    const rejection = await call(producer, unreadable(network)).catch((error) => error)
    expect(rejection).toBe(network)
    expect(rejection).not.toMatchObject({ code: 'shape_mismatch' })
  })

  it('schema-valid empty array stays a clean [] without ledger', async () => {
    const recorder = vi.fn()
    await expect(call(producer, reply([]), recorder)).resolves.toEqual([])
    expect(recorder).not.toHaveBeenCalled()
  })
})

describe('closed-day sentinels stay clean on their own endpoints', () => {
  it('T86 exact sentinel and schema-valid empty data → [] without ledger', async () => {
    const recorder = vi.fn()
    for (const payload of [T86_NO_DATA, t86Payload('20260613')]) {
      await expect(
        call(
          (options) => fetchInstitutionalInvestors('2026-06-13', options),
          reply(payload),
          recorder
        )
      ).resolves.toEqual([])
    }
    expect(recorder).not.toHaveBeenCalled()
  })

  it('MI_MARGN exact stat-only sentinel → [] without ledger', async () => {
    const recorder = vi.fn()
    await expect(
      call(
        (options) => fetchMarginTradingBalances('2026-06-13', options),
        reply(marginNoData),
        recorder
      )
    ).resolves.toEqual([])
    expect(recorder).not.toHaveBeenCalled()
  })

  it('MI_MARGN invalid JSON → typed reject with the SyntaxError cause', async () => {
    const cause = new SyntaxError('Unexpected end of JSON input')
    await expect(
      call((options) => fetchMarginTradingBalances('2026-06-13', options), unreadable(cause))
    ).rejects.toMatchObject({ ...shape, cause })
  })

  it('MI_MARGN sentinel with extra keys is not the sentinel → typed reject', async () => {
    await expect(
      call(
        (options) => fetchMarginTradingBalances('2026-06-13', options),
        reply({ ...marginNoData, total: 0 })
      )
    ).rejects.toMatchObject(shape)
  })
})
