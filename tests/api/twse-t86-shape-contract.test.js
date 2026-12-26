// @vitest-environment node
// Real T86 producer, singleflight, TWSE adapter, aggregators and sector flow.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  fetchInstitutionalInvestors,
  fetchInstitutionalInvestorsDeduped,
  _resetT86CacheForTest,
} from '../../api/_lib/twse-market-data.js'
import { _resetOfficialDailyLimiterForTest } from '../../api/_lib/twse-official-daily-limiter.js'
import { _resetRetrySpacingForTest } from '../../api/_lib/retry-with-backoff.js'
import {
  fetchInstitutionalFromOfficial,
  fetchInstitutionalFromOfficialSourceResult,
} from '../../src/lib/dataAdapters/twseInstitutionalAdapter.js'
import { computeSectorFlow } from '../../api/_lib/chips/sector-flow-builder.js'
import {
  aggregateInstitutionalNet,
  aggregateInstitutionalBreakdown,
  aggregateLatestForeignNet,
} from '../../api/_lib/chips/aggregate.js'
import { t86Payload, t86Row, T86_FIELDS } from '../fixtures/twse-t86.js'

const noWait = { maxAttempts: 1, minSpacingMs: 0 }
const reply = (payload) => ({ ok: true, status: 200, json: async () => payload })
const read = (payload, options = {}) =>
  fetchInstitutionalInvestors('2026-06-12', {
    fetchImpl: async () => reply(payload),
    retryOptions: noWait,
    ...options,
  })
const shape = { name: 'ShapeMismatchError', code: 'shape_mismatch', reason: 'shape-mismatch' }
const consumerIndexes = [2, 3, 4, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]
beforeEach(() => {
  _resetT86CacheForTest()
  _resetOfficialDailyLimiterForTest()
  _resetRetrySpacingForTest()
})
afterEach(() => {
  vi.restoreAllMocks()
  _resetT86CacheForTest()
  _resetOfficialDailyLimiterForTest()
  _resetRetrySpacingForTest()
})

it('t86-normal: semantic positions preserve all mapped values and ETF / alphabetic codes', async () => {
  const raw = [' 006208A ', ' 示範 ', ...Array.from({ length: 17 }, (_, i) => String(i - 8))]
  const recorder = vi.fn()
  const [row] = await read(
    { ...t86Payload('20260612', [raw]), extra: { metadata: true } },
    { silentDropRecorder: recorder }
  )
  expect(row).toEqual({
    code: '006208A',
    name: '示範',
    shortName: '示範',
    date: '2026-06-12',
    foreignBuy: -8,
    foreignSell: -7,
    foreignNet: -9,
    foreignDealerBuy: -5,
    foreignDealerSell: -4,
    foreignDealerNet: -3,
    investmentTrustBuy: -2,
    investmentTrustSell: -1,
    investmentTrustNet: 0,
    dealerNet: 1,
    dealerBuy: 7,
    dealerSell: 9,
    dealerSelfBuy: 2,
    dealerSelfSell: 3,
    dealerSelfNet: 4,
    dealerHedgeBuy: 5,
    dealerHedgeSell: 6,
    dealerHedgeNet: 7,
    totalNet: 8,
  })
  expect(recorder).not.toHaveBeenCalled()
})
it('t86-unconsumed: empty name and arbitrary strings in foreign dealer buy/sell remain shape-valid', async () => {
  const raw = t86Row()
  raw[1] = ''
  raw[5] = 'metadata'
  raw[6] = 'not-a-number'
  const [row] = await read(t86Payload('20260612', [raw]))
  expect(row).toMatchObject({
    name: '',
    foreignDealerBuy: null,
    foreignDealerSell: null,
    foreignNet: 0,
  })
})
it.each(['', ' ', '--', '---', '0', '0.00', '-2.50', ' 1,234.50 '])(
  't86-values: %j missing stays unknown and real zero stays zero',
  async (value) => {
    const raw = t86Row()
    for (const i of consumerIndexes) raw[i] = value
    const [row] = await read(t86Payload('20260612', [raw]))
    const n = ['', '--', '---'].includes(value.trim())
      ? null
      : Number(value.trim().replace(/,/g, ''))
    expect(row).toMatchObject({
      foreignBuy: n,
      foreignSell: n,
      investmentTrustNet: n,
      dealerNet: n,
      totalNet: n,
      foreignNet: n == null ? null : n * 2,
      dealerBuy: n == null ? null : n * 2,
      dealerSell: n == null ? null : n * 2,
    })
  }
)
it.each([4, 7, 12, 15, 13, 16])(
  't86-null-sum: one operand %i missing must not synthesize the other operand as total',
  async (index) => {
    const raw = t86Row()
    raw.fill('100', 2)
    raw[index] = '--'
    const [row] = await read(t86Payload('20260612', [raw]))
    const key = [4, 7].includes(index)
      ? 'foreignNet'
      : [12, 15].includes(index)
        ? 'dealerBuy'
        : 'dealerSell'
    expect(row[key]).toBeNull()
    expect(row.totalNet).toBe(100)
  }
)
const envelopeCases = [
  [
    'long fields',
    (p) => {
      p.fields.push('extra')
    },
  ],
  [
    'missing stat',
    (p) => {
      delete p.stat
    },
  ],
  [
    'padded stat',
    (p) => {
      p.stat = ' OK '
    },
  ],
  [
    'nonstring stat',
    (p) => {
      p.stat = ['OK']
    },
  ],
  [
    'wrong stat with rows',
    (p) => {
      p.stat = 'error'
    },
  ],
  [
    'missing date',
    (p) => {
      delete p.date
    },
  ],
  [
    'nonstring date',
    (p) => {
      p.date = 20260612
    },
  ],
  [
    'invalid calendar',
    (p) => {
      p.date = '20260230'
    },
  ],
  [
    'other date',
    (p) => {
      p.date = '20260611'
    },
  ],
  [
    'ISO date',
    (p) => {
      p.date = '2026-06-12'
    },
  ],
  [
    'missing fields',
    (p) => {
      delete p.fields
    },
  ],
  [
    'object fields',
    (p) => {
      p.fields = {}
    },
  ],
  [
    'short fields',
    (p) => {
      p.fields.pop()
    },
  ],
  [
    'renamed field',
    (p) => {
      p.fields[4] = '其他欄位'
    },
  ],
  [
    'field swap',
    (p) => {
      ;[p.fields[4], p.fields[7]] = [p.fields[7], p.fields[4]]
    },
  ],
  [
    'nonstring field',
    (p) => {
      p.fields[0] = ['證券代號']
    },
  ],
  [
    'sparse fields',
    (p) => {
      delete p.fields[6]
    },
  ],
]
it.each(envelopeCases)(
  't86-envelope: %s rejects atomically with one ledger entry',
  async (_name, mutate) => {
    const p = t86Payload('20260612', [t86Row()])
    mutate(p)
    const recorder = vi.fn()
    const error = await read(p, { silentDropRecorder: recorder }).catch((e) => e)
    expect(error).toMatchObject(shape)
    expect(error.url).toContain('/rwd/zh/fund/T86?date=20260612')
    expect(recorder).toHaveBeenCalledTimes(1)
    expect(recorder.mock.calls[0][0]).toMatchObject({
      dataset: 'twse-t86',
      context: 'twse-market-data.fetchInstitutionalInvestors',
    })
  }
)
const rowCases = [
  ['object', {}],
  ['null', null],
  ['primitive', true],
  ['short code row', ['2330', '台積電']],
  ['long row', [...t86Row(), '0']],
  ['blank code', t86Row(' ')],
  ['invalid code', t86Row('23-30')],
  ...Array.from({ length: 19 }, (_, i) => {
    const r = t86Row()
    r[i] = i
    return ['nonstring cell ' + i, r]
  }),
  [
    'sparse row',
    (() => {
      const r = t86Row()
      delete r[6]
      return r
    })(),
  ],
]
it.each(rowCases)('t86-row: %s in mixed batch rejects all rows', async (_name, bad) => {
  const recorder = vi.fn()
  await expect(
    read(t86Payload('20260612', [t86Row('2303'), bad]), { silentDropRecorder: recorder })
  ).rejects.toMatchObject(shape)
  expect(recorder).toHaveBeenCalledTimes(1)
})
it('t86-sparse: sparse data cannot be skipped by every/map', async () => {
  const data = [t86Row(), t86Row()]
  delete data[1]
  await expect(read(t86Payload('20260612', data))).rejects.toMatchObject(shape)
})
it.each(consumerIndexes)(
  't86-numeric-index: invalid consumed field %i rejects even after a valid row',
  async (index) => {
    const bad = t86Row()
    bad[index] = '12shares'
    await expect(read(t86Payload('20260612', [t86Row('2303'), bad]))).rejects.toMatchObject(shape)
  }
)
it.each(['NaN', 'Infinity', '1e3', '0x10', '12,34', '1,234tail', '1 000', '+1', '9'.repeat(400)])(
  't86-number-syntax: %j cannot coerce into a market value',
  async (value) => {
    const bad = t86Row()
    bad[18] = value
    await expect(read(t86Payload('20260612', [bad]))).rejects.toMatchObject(shape)
  }
)
it('t86-empty: schema-valid empty data and existing exact sentinel are clean', async () => {
  const recorder = vi.fn()
  expect(await read(t86Payload(), { silentDropRecorder: recorder })).toEqual([])
  expect(
    await read({ stat: '很抱歉，沒有符合條件的資料!', total: 0 }, { silentDropRecorder: recorder })
  ).toEqual([])
  expect(recorder).not.toHaveBeenCalled()
})
it('t86-recorder: recorder failure cannot replace typed error', async () => {
  await expect(
    read(t86Payload('20260612', [{}]), {
      silentDropRecorder: async () => {
        throw new Error('ledger unavailable')
      },
    })
  ).rejects.toMatchObject(shape)
})
it('t86-transport: existing outer JSON read policy still classifies unreadable body as shape', async () => {
  const options = (error) => ({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw error
      },
    }),
  })
  await expect(read(null, options(new SyntaxError('invalid JSON')))).rejects.toMatchObject(shape)
  const network = Object.assign(new Error('body reset'), { code: 'ECONNRESET' })
  await expect(read(null, options(network))).rejects.toMatchObject(shape)
})
it('t86-cache: inner reject shared by concurrent callers is not cached; next request refetches and releases limiter', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(reply(t86Payload('20260612', [t86Row(), {}])))
    .mockResolvedValueOnce(reply(t86Payload('20260612', [t86Row()])))
  const recorder = vi.fn()
  const options = { fetchImpl, retryOptions: noWait, silentDropRecorder: recorder }
  const first = await Promise.allSettled([
    fetchInstitutionalInvestorsDeduped('2026-06-12', options),
    fetchInstitutionalInvestorsDeduped('2026-06-12', options),
  ])
  for (const result of first) {
    expect(result.status).toBe('rejected')
    expect(result.reason).toMatchObject(shape)
  }
  expect(recorder).toHaveBeenCalledTimes(1)
  expect((await fetchInstitutionalInvestorsDeduped('2026-06-12', options))[0].code).toBe('2330')
  expect(fetchImpl).toHaveBeenCalledTimes(2)
})
it('t86-adapter-null: actual TWSE adapter preserves null, real zero and unaffected components; aggregators refuse the partial total (#1109 residual 1)', async () => {
  const raw = t86Row()
  raw[4] = '--'
  raw[10] = '2000'
  raw[11] = '3000'
  raw[12] = '--'
  raw[16] = '--'
  raw[18] = '--'
  raw[2] = '--'
  raw[14] = '--'
  raw[17] = '--'
  const rows = await fetchInstitutionalFromOfficial('2330', {
    market: 'listed',
    startDate: '2026-06-12',
    endDate: '2026-06-12',
    retryOptions: noWait,
    fetchImpl: async () => reply(t86Payload('20260612', [raw])),
  })
  expect(rows[0]).toMatchObject({
    foreign: null,
    foreignBuy: null,
    foreignSell: 0,
    investment: 2000,
    dealer: 3000,
    dealerBuy: null,
    dealerSell: null,
    dealerSelfNet: null,
    dealerHedgeNet: null,
    total: null,
  })
  expect(aggregateInstitutionalNet(rows)).toBeNull()
  expect(aggregateInstitutionalBreakdown(rows)).toEqual({
    foreign: null,
    investment: 2,
    dealer: 3,
    total: null,
  })
  expect(aggregateLatestForeignNet(rows)).toBeNull()
})
it('t86-adapter-reject: malformed inner row cannot be live / clean empty SourceResult', async () => {
  const result = await fetchInstitutionalFromOfficialSourceResult('2330', {
    market: 'listed',
    endDate: '2026-06-12',
    retryOptions: noWait,
    fetchImpl: async () => reply(t86Payload('20260612', [{}])),
  })
  expect(result.data).toBeNull()
  expect(result.provenance).toMatchObject({
    source: 'twse',
    freshness: 'fallback',
    fallbackReason: 'shape-mismatch',
  })
})
it('t86-range: malformed inner day retains precise failure beside good day and unchanged weekend sentinel', async () => {
  const fetchImpl = async (url) => {
    const date = new URL(url).searchParams.get('date')
    return reply(
      date === '20260611'
        ? t86Payload(date, [t86Row()])
        : date === '20260612'
          ? t86Payload(date, [{}])
          : { stat: '很抱歉，沒有符合條件的資料!', total: 0 }
    )
  }
  const rows = await fetchInstitutionalFromOfficial('2330', {
    market: 'listed',
    startDate: '2026-06-11',
    endDate: '2026-06-14',
    retryOptions: noWait,
    fetchImpl,
  })
  expect(rows.map((row) => row.date)).toEqual(['2026-06-11'])
  expect(rows.provenance).toMatchObject({ freshness: 'fallback', fallbackReason: 'twse-partial' })
  expect(rows.isPartial).toBe(true)
  expect(rows.errors).toEqual([{ date: '2026-06-12', reason: 'shape-mismatch' }])
})
it('t86-sector: real producer malformed inner row reports shape_mismatch, not missing_t86', async () => {
  const result = await computeSectorFlow({
    targetDates: ['2026-06-12'],
    listedCatalog: [{ code: '2330', name: '台積電', industryCode: '24' }],
    fetchCloses: async () => new Map([['2330', 100]]),
    fetchT86: () => read(t86Payload('20260612', [t86Row(), {}])),
  })
  expect(result.provenance.contributingDates.dropped).toEqual([
    { date: '2026-06-12', reason: 'shape_mismatch' },
  ])
  expect(result.rows).toEqual([])
})
it('t86-fields: fixture is the complete official positional contract', () => {
  expect(T86_FIELDS).toHaveLength(19)
})

it('t86-calendar: matching invalid query and payload date still fails true calendar validation', async () => {
  await expect(
    fetchInstitutionalInvestors('2026-02-30', {
      fetchImpl: async () => reply(t86Payload('20260230', [t86Row()])),
      retryOptions: noWait,
    })
  ).rejects.toMatchObject(shape)
})
it('t86-adapter-all-null: all unknown actors reach aggregators as null; all real zeros remain valid zero', async () => {
  for (const value of ['--', '0']) {
    _resetT86CacheForTest()
    const raw = t86Row()
    raw.fill(value, 2)
    const rows = await fetchInstitutionalFromOfficial('2330', {
      market: 'listed',
      endDate: '2026-06-12',
      retryOptions: noWait,
      fetchImpl: async () => reply(t86Payload('20260612', [raw])),
    })
    const expected = value === '--' ? null : 0
    expect(rows[0]).toMatchObject({
      foreign: expected,
      investment: expected,
      dealer: expected,
      total: expected,
    })
    expect(aggregateInstitutionalNet(rows)).toBe(expected)
    expect(aggregateLatestForeignNet(rows)).toBe(expected)
  }
})

it('t86-total: matching total marks complete, mismatched/malformed rejects, absent stays unmarked, and deduped cache preserves the mark', async () => {
  const row1 = t86Row('2330')
  const row2 = t86Row('2303')

  // Complete table with string total (matches live TWSE format like '1322')
  const complete = await read({ ...t86Payload('20260612', [row1, row2]), total: '2' })
  expect(complete.t86TableComplete).toBe(true)

  // Truncated table (total larger than data.length) and malformed total must reject
  await expect(
    read({ ...t86Payload('20260612', [row1]), total: '2' })
  ).rejects.toMatchObject(shape)
  await expect(
    read({ ...t86Payload('20260612', [row1]), total: 'abc' })
  ).rejects.toMatchObject(shape)

  // Missing total stays accepted without the completeness mark
  const unmarked = await read(t86Payload('20260612', [row1]))
  expect(unmarked.t86TableComplete).toBeUndefined()

  // Deduped cache hit preserves completeness when present
  _resetT86CacheForTest()
  const fetchComplete = vi.fn(async () => reply({ ...t86Payload('20260612', [row1, row2]), total: '2' }))
  const firstComplete = await fetchInstitutionalInvestorsDeduped('2026-06-12', {
    fetchImpl: fetchComplete,
    retryOptions: noWait,
  })
  const cachedComplete = await fetchInstitutionalInvestorsDeduped('2026-06-12', {
    fetchImpl: fetchComplete,
    retryOptions: noWait,
  })
  expect(fetchComplete).toHaveBeenCalledTimes(1)
  expect(firstComplete.t86TableComplete).toBe(true)
  expect(cachedComplete.t86TableComplete).toBe(true)

  // Deduped cache hit keeps unmarked when total was absent
  _resetT86CacheForTest()
  const fetchUnmarked = vi.fn(async () => reply(t86Payload('20260612', [row1])))
  const firstUnmarked = await fetchInstitutionalInvestorsDeduped('2026-06-12', {
    fetchImpl: fetchUnmarked,
    retryOptions: noWait,
  })
  const cachedUnmarked = await fetchInstitutionalInvestorsDeduped('2026-06-12', {
    fetchImpl: fetchUnmarked,
    retryOptions: noWait,
  })
  expect(fetchUnmarked).toHaveBeenCalledTimes(1)
  expect(firstUnmarked.t86TableComplete).toBeUndefined()
  expect(cachedUnmarked.t86TableComplete).toBeUndefined()
})
