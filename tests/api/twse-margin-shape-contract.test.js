// @vitest-environment node
// HTTP is the boundary double; producer, dedupe, limiter and range adapter are real.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fetchMarginTradingBalances,
  fetchMarginTradingBalancesDeduped,
  _resetMarginCacheForTest,
  _setMarginClockForTest,
} from '../../api/_lib/twse-market-data.js'
import {
  _resetOfficialDailyLimiterForTest,
  _getOfficialDailyLimiterStateForTest,
} from '../../api/_lib/twse-official-daily-limiter.js'
import { _resetRetrySpacingForTest } from '../../api/_lib/retry-with-backoff.js'
import { fetchMarginFromOfficial } from '../../src/lib/dataAdapters/twseMarginAdapter.js'
import { marginPayload, marginDetail, marginRow, marginNoData } from '../fixtures/twse-margin.js'

const noWait = { maxAttempts: 1, minSpacingMs: 0 }
const reply = (payload) => ({ ok: true, status: 200, json: async () => payload })
const opts = (fetchImpl, extra = {}) => ({ fetchImpl, retryOptions: noWait, ...extra })
const read = (payload, extra = {}) =>
  fetchMarginTradingBalances(
    '2026-06-12',
    opts(async () => reply(payload), extra)
  )
const shape = { name: 'ShapeMismatchError', reason: 'shape-mismatch', code: 'shape_mismatch' }

beforeEach(() => {
  _resetMarginCacheForTest()
  _resetOfficialDailyLimiterForTest()
  _resetRetrySpacingForTest()
  _setMarginClockForTest(null)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  _setMarginClockForTest(null)
  _resetMarginCacheForTest()
  _resetOfficialDailyLimiterForTest()
  _resetRetrySpacingForTest()
})

it('margin-normal: fields identify non-four-digit instruments, summary order and zero', async () => {
  const row = marginRow(' 006208 ')
  row[6] = '0'
  const payload = marginPayload('20260612', [row])
  payload.extra = true
  payload.tables.push({ fields: ['項目'], data: [['2330']] })
  const [result] = await read(payload)
  expect(result).toEqual({
    code: '006208',
    name: '示例',
    shortName: '示例',
    date: '2026-06-12',
    marginBuy: 1,
    marginSell: 2,
    marginCashRepayment: 3,
    marginPrevBalance: 4,
    marginBalance: 0,
    marginLimit: 6,
    shortBuy: 7,
    shortSell: 8,
    shortStockRepayment: 9,
    shortPrevBalance: 10,
    shortBalance: 11,
    shortLimit: 12,
    offset: 13,
    note: null,
  })
})
it('margin-unconsumed: strange strings in unused values and empty name/note stay accepted', async () => {
  const row = marginRow()
  for (const index of [1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15])
    row[index] = index === 1 ? '' : 'unknown'
  expect(await read(marginPayload('20260612', [row]))).toMatchObject([
    { code: '2330', marginBalance: 5 },
  ])
})
it.each(['', '--', '---', '1,000', '0', ' 100 '])(
  'margin-balance-valid: %j preserves zero/missing',
  async (token) => {
    const row = marginRow()
    row[6] = token
    const [result] = await read(marginPayload('20260612', [row]))
    expect(result.marginBalance).toBe(
      ['', '--', '---'].includes(token) ? null : Number(token.replace(/,/g, '').trim())
    )
  }
)
it('margin-empty-detail: normal complete empty detail is an array contract', async () => {
  const recorder = vi.fn()
  expect(await read(marginPayload('20260612', []), { silentDropRecorder: recorder })).toEqual([])
  expect(recorder).not.toHaveBeenCalled()
})
it.each(['2026-06-13', '2026-06-14', '2026-06-12'])(
  'margin-sentinel: known shape accepted on requested %s without ledger',
  async (date) => {
    const recorder = vi.fn()
    const rows = await fetchMarginTradingBalances(
      date,
      opts(async () => reply({ ...marginNoData }), { silentDropRecorder: recorder })
    )
    expect(rows).toEqual([])
    expect(recorder).not.toHaveBeenCalled()
  }
)

const badEnvelopes = [
  null,
  [],
  {},
  { stat: 'error' },
  { stat: `${marginNoData.stat}!`, total: 0 },
  { stat: ` ${marginNoData.stat}` },
  { stat: 0 },
  ...['tables', 'data', 'total', 'result', 'extra'].map((key) => ({
    ...marginNoData,
    [key]: key === 'total' ? 0 : null,
  })),
  ...[null, [], [{ fields: ['項目'], data: [['2330']] }]].map((tables) => ({
    stat: 'OK',
    date: '20260612',
    tables,
  })),
  { ...marginPayload(), stat: 'ok' },
  { ...marginPayload(), date: '20260611' },
  { ...marginPayload(), date: 20260612 },
  { ...marginPayload(), date: '20260230' },
]
describe('margin-envelope', () => {
  it.each(badEnvelopes.map((payload, index) => [index, payload]))(
    'margin-envelope: malformed %s is typed and ledger once',
    async (_index, payload) => {
      const recorder = vi.fn()
      await expect(read(payload, { silentDropRecorder: recorder })).rejects.toMatchObject(shape)
      expect(recorder).toHaveBeenCalledTimes(1)
      expect(recorder.mock.calls[0][0]).toMatchObject({
        dataset: 'twse-mi-margn',
        context: 'twse-market-data.fetchMarginTradingBalances',
        reason: 'shape-mismatch',
      })
    }
  )
})
it('margin-calendar: matching request and impossible calendar still typed', async () => {
  await expect(
    fetchMarginTradingBalances(
      '2026-02-30',
      opts(async () => reply(marginPayload('20260230')))
    )
  ).rejects.toMatchObject(shape)
})
const mutations = [
  [
    'field-shift',
    (p) => {
      ;[p.tables[0].fields[5], p.tables[0].fields[6]] = [
        p.tables[0].fields[6],
        p.tables[0].fields[5],
      ]
    },
  ],
  [
    'group-shift',
    (p) => {
      ;[p.tables[0].groups[1], p.tables[0].groups[2]] = [
        p.tables[0].groups[2],
        p.tables[0].groups[1],
      ]
    },
  ],
  [
    'group-span',
    (p) => {
      p.tables[0].groups[1].span = 5
    },
  ],
  [
    'group-missing',
    (p) => {
      delete p.tables[0].groups
    },
  ],
  [
    'duplicate-detail',
    (p) => {
      p.tables.push(marginDetail())
    },
  ],
  [
    'data-null',
    (p) => {
      p.tables[0].data = null
    },
  ],
  [
    'short-row',
    (p) => {
      p.tables[0].data[1].pop()
    },
  ],
  [
    'null-row',
    (p) => {
      p.tables[0].data[1] = null
    },
  ],
  [
    'sparse-row',
    (p) => {
      delete p.tables[0].data[1][5]
    },
  ],
  [
    'sparse-data',
    (p) => {
      delete p.tables[0].data[1]
    },
  ],
  [
    'bad-code',
    (p) => {
      p.tables[0].data[1][0] = ''
    },
  ],
  ...[true, null, {}, [], 5].map((value) => [
    `bad-type-${JSON.stringify(value)}`,
    (p) => {
      p.tables[0].data[1][5] = value
    },
  ]),
  ...Array.from({ length: 16 }, (_, index) => [
    `column-type-${index}`,
    (p) => {
      p.tables[0].data[1][index] = false
    },
  ]),
  ...['garbage', '1,00', '-1', '1.5', 'Infinity', '1e3', '9007199254740993'].map((value) => [
    `bad-balance-${value}`,
    (p) => {
      p.tables[0].data[1][6] = value
    },
  ]),
]
it.each(mutations)('margin-row: %s rejects mixed batch', async (_name, mutate) => {
  const p = marginPayload('20260612', [marginRow(), marginRow('2454')])
  mutate(p)
  const recorder = vi.fn()
  await expect(read(p, { silentDropRecorder: recorder })).rejects.toMatchObject(shape)
  expect(recorder).toHaveBeenCalledTimes(1)
})
it('margin-json: invalid JSON strict typed once even with range retry', async () => {
  const syntax = new SyntaxError('bad body')
  const recorder = vi.fn()
  const fetchImpl = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw syntax
    },
  }))
  await expect(
    fetchMarginTradingBalances(
      '2026-06-12',
      opts(fetchImpl, {
        retryProfile: 'range',
        silentDropRecorder: recorder,
        retryOptions: { ...noWait, maxAttempts: 3 },
      })
    )
  ).rejects.toMatchObject({ ...shape, cause: syntax })
  expect(fetchImpl).toHaveBeenCalledTimes(1)
  expect(recorder).toHaveBeenCalledTimes(1)
})
it('margin-transport: body ECONNRESET and HTTP errors keep original classification', async () => {
  const error = Object.assign(new Error('reset'), { code: 'ECONNRESET' })
  const recorder = vi.fn()
  await expect(
    fetchMarginTradingBalances(
      '2026-06-12',
      opts(
        async () => ({
          ok: true,
          status: 200,
          json: async () => {
            throw error
          },
        }),
        { silentDropRecorder: recorder }
      )
    )
  ).rejects.toBe(error)
  expect(recorder).toHaveBeenCalledTimes(1)
  await expect(
    fetchMarginTradingBalances(
      '2026-06-12',
      opts(async () => ({ ok: false, status: 503 }))
    )
  ).rejects.toMatchObject({ status: 503 })
})
it('margin-recorder: recorder throw does not replace typed failure', async () => {
  await expect(
    read(null, {
      silentDropRecorder: async () => {
        throw new Error('log failed')
      },
    })
  ).rejects.toMatchObject(shape)
})
it('margin-abort: body AbortError retains timeout classification', async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw Object.assign(new Error('body aborted'), { name: 'AbortError' })
    },
  })
  const recorder = vi.fn()
  await expect(
    fetchMarginTradingBalances('2026-06-12', opts(fetchImpl, { silentDropRecorder: recorder }))
  ).rejects.toMatchObject({ name: 'TimeoutError', reason: 'timeout' })
  expect(recorder).toHaveBeenCalledTimes(1)
  expect(recorder.mock.calls[0][0].reason).toBe('timeout')
})
it('margin-rejection-retry: shared rejection not cached, flight/slot released then refetch', async () => {
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const fetchImpl = vi
    .fn()
    .mockImplementationOnce(async () => {
      await gate
      return reply(null)
    })
    .mockResolvedValue(reply(marginPayload()))
  const recorder = vi.fn()
  const calls = Array.from({ length: 5 }, () =>
    fetchMarginTradingBalancesDeduped(
      '2026-06-12',
      opts(fetchImpl, { silentDropRecorder: recorder })
    )
  )
  const pending = Promise.allSettled(calls)
  release()
  const results = await pending
  expect(
    results.every((result) => result.status === 'rejected' && result.reason.name === shape.name)
  ).toBe(true)
  expect(fetchImpl).toHaveBeenCalledTimes(1)
  expect(recorder).toHaveBeenCalledTimes(1)
  expect(_getOfficialDailyLimiterStateForTest()).toMatchObject({ inFlight: 0, normalDepth: 0 })
  expect(await fetchMarginTradingBalancesDeduped('2026-06-12', opts(fetchImpl))).toHaveLength(1)
  expect(fetchImpl).toHaveBeenCalledTimes(2)
  expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(0)
})
it('margin-sentinel-cache: known sentinel cached for 60 seconds, expiry refetch', async () => {
  let now = 100
  _setMarginClockForTest(() => now)
  const fetchImpl = vi.fn(async () => reply({ ...marginNoData }))
  const recorder = vi.fn()
  const options = opts(fetchImpl, { silentDropRecorder: recorder })
  const first = await fetchMarginTradingBalancesDeduped('2026-06-13', options)
  now += 59_999
  expect(await fetchMarginTradingBalancesDeduped('2026-06-13', options)).toBe(first)
  expect(fetchImpl).toHaveBeenCalledTimes(1)
  now += 1
  expect(await fetchMarginTradingBalancesDeduped('2026-06-13', options)).toEqual([])
  expect(fetchImpl).toHaveBeenCalledTimes(2)
  expect(recorder).not.toHaveBeenCalled()
})
it('margin-weekend-range: 2026-06-12(Fri)..2026-06-14(Sun) stays TWSE live with weekend shapes', async () => {
  const fetchImpl = vi.fn(async (url) =>
    reply(
      new URL(url).searchParams.get('date') === '20260612' ? marginPayload() : { ...marginNoData }
    )
  )
  const recorder = vi.fn()
  const rows = await fetchMarginFromOfficial('2330', {
    startDate: '2026-06-12',
    endDate: '2026-06-14',
    market: 'listed',
    ...opts(fetchImpl, { silentDropRecorder: recorder }),
  })
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ date: '2026-06-12', marginBalance: 5 })
  expect(rows.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
  expect(fetchImpl).toHaveBeenCalledTimes(3)
  expect(recorder).not.toHaveBeenCalled()
})
it('margin-range-failfast: malformed day still drops the entire official range', async () => {
  const fetchImpl = vi.fn(async (url) =>
    reply(new URL(url).searchParams.get('date') === '20260612' ? marginPayload() : null)
  )
  const rows = await fetchMarginFromOfficial('2330', {
    startDate: '2026-06-12',
    endDate: '2026-06-14',
    market: 'listed',
    ...opts(fetchImpl),
  })
  expect(rows).toEqual([])
  expect(rows.provenance).toMatchObject({
    source: 'fallback',
    freshness: 'fallback',
    fallbackReason: 'twse-failed',
  })
})
