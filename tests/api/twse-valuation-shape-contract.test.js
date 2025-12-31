// @vitest-environment node
// Real producer, walkback, adapter and client; only HTTP is replaced.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fetchValuationMetrics } from '../../api/_lib/twse-market-data.js'
import { _resetRetrySpacingForTest } from '../../api/_lib/retry-with-backoff.js'
import { classifyFetchFailure } from '../../api/_lib/retry-with-backoff.js'
import {
  fetchValuationFromOfficial,
  fetchValuationFromOfficialSourceResult,
} from '../../src/lib/dataAdapters/twseValuationAdapter.js'
import { fetchFinMindDatasetState } from '../../src/lib/dataAdapters/finmindClient.js'

const noWait = { maxAttempts: 1, minSpacingMs: 0 }
const url = 'https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL?response=json'
const reply = (payload) => ({ ok: true, status: 200, json: async () => payload })
const fields = ['Date', 'Code', 'Name', 'PEratio', 'DividendYield', 'PBratio']
const row = (overrides = {}) => ({
  Date: '1151007',
  Code: '2330',
  Name: '示例',
  PEratio: '25.7',
  DividendYield: '2.1',
  PBratio: '6.4',
  ...overrides,
})
const read = (payload, options = {}, date = '2026-10-07') =>
  fetchValuationMetrics(date, {
    fetchImpl: async () => reply(payload),
    retryOptions: noWait,
    ...options,
  })
const shape = { name: 'ShapeMismatchError', reason: 'shape-mismatch', code: 'shape_mismatch', url }
beforeEach(() => _resetRetrySpacingForTest())
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  _resetRetrySpacingForTest()
})

it('valuation-normal: complete normalization and extra keys, trimmed non-four-digit code', async () => {
  const fetchImpl = vi.fn(async () => reply([row({ Code: ' 006208A ', extra: true })]))
  expect(await read(null, { fetchImpl })).toEqual([
    {
      code: '006208A',
      name: '示例',
      shortName: '示例',
      date: '2026-10-07',
      asOf: '2026-10-07',
      isFallback: false,
      peRatio: 25.7,
      priceBookRatio: 6.4,
      dividendYield: 2.1,
    },
  ])
  expect(fetchImpl).toHaveBeenCalledTimes(1)
  expect(fetchImpl.mock.calls[0][0]).toBe(url)
})
it('valuation-name: empty display name retains its fallback', async () => {
  const fetchImpl = async () => reply([row({ Name: '' })])
  expect((await read(null, { fetchImpl }))[0]).toMatchObject({ name: '', shortName: '' })
  const result = await fetchValuationFromOfficialSourceResult('2330', {
    market: 'listed',
    endDate: '2026-10-07',
    fetchImpl,
    retryOptions: noWait,
  })
  expect(result.data[0].stockName).toBeNull()
  expect(result.provenance.freshness).toBe('live')
})
it.each(['', ' ', '--', '---', '0', '0.00', '-2.50', ' 1,234.50 ', '0.01'])(
  'valuation-values: %j missing stays null, zero stays zero, signed finite decimal',
  async (value) => {
    const recorder = vi.fn()
    const [normalized] = await read(
      [row({ PEratio: value, PBratio: value, DividendYield: value })],
      { silentDropRecorder: recorder }
    )
    const expected = ['', '--', '---'].includes(value.trim())
      ? null
      : Number(value.trim().replace(/,/g, ''))
    expect([normalized.peRatio, normalized.priceBookRatio, normalized.dividendYield]).toEqual([
      expected,
      expected,
      expected,
    ])
    expect(recorder).not.toHaveBeenCalled()
  }
)
it.each(['1151007', '115/10/07', '20261007', '2026-10-07', '1130229', '99/01/01'])(
  'valuation-date-valid: %s keeps supported date formats',
  async (Date) => {
    const result = await read([row({ Date })], {}, '')
    expect(result).toHaveLength(1)
    expect(result[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(result[0].asOf).toBe(result[0].date)
    expect(result[0].isFallback).toBe(false)
  }
)
it('valuation-fixed-strict: caller false cannot restore malformed swallow', async () => {
  await expect(read({}, { strictShape: false })).rejects.toMatchObject(shape)
})
it('valuation-filter: multiple valid dates choose only latest at or before request', async () => {
  const rows = await read([
    row({ Date: '20261009' }),
    row({ Date: '20261006', Code: '2317' }),
    row({ Date: '20261006', Code: '2308' }),
    row({ Date: '20261005' }),
  ])
  expect(rows.map((item) => item.code)).toEqual(['2317', '2308'])
  expect(
    rows.every(
      (item) => item.date === '2026-10-06' && item.asOf === '2026-10-06' && item.isFallback
    )
  ).toBe(true)
})
it('valuation-empty: bare [] remains legal and unlogged', async () => {
  const recorder = vi.fn()
  expect(await read([], { silentDropRecorder: recorder })).toEqual([])
  expect(recorder).not.toHaveBeenCalled()
})
it('valuation-walkback: weekend keeps row date/asOf and does only one HTTP', async () => {
  const fetchImpl = vi.fn(async () => reply([row({ Date: '1151009' })]))
  const rows = await read(null, { fetchImpl }, '2026-10-10')
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ date: '2026-10-09', asOf: '2026-10-09', isFallback: true })
  expect(fetchImpl).toHaveBeenCalledTimes(1)
})
it('valuation-window: maxBack 16 inclusive keeps boundary, exhausted and future-only stay []', async () => {
  const recorder = vi.fn()
  expect(
    (await read([row({ Date: '20260921' })], { silentDropRecorder: recorder }))[0]
  ).toMatchObject({ date: '2026-09-21', asOf: '2026-09-21', isFallback: true })
  expect(await read([row({ Date: '20260920' })], { silentDropRecorder: recorder })).toEqual([])
  expect(await read([row({ Date: '20261008' })], { silentDropRecorder: recorder })).toEqual([])
  expect(recorder).not.toHaveBeenCalled()
})
it('valuation-request: invalid calendar request [] and omitted request preserve original behavior', async () => {
  const recorder = vi.fn()
  expect(await read([row()], { silentDropRecorder: recorder }, '2026-02-30')).toEqual([])
  const rows = await fetchValuationMetrics(undefined, {
    fetchImpl: async () => reply([row()]),
    retryOptions: noWait,
  })
  expect(rows[0]).toMatchObject({ date: '2026-10-07', asOf: '2026-10-07', isFallback: false })
  expect(recorder).not.toHaveBeenCalled()
})

const badEnvelopes = [
  null,
  true,
  1,
  'html',
  {},
  { data: [] },
  { data: [row()] },
  { data: null },
  { stat: '很抱歉，沒有符合條件的資料' },
]
it.each(badEnvelopes.map((payload, i) => [i, payload]))(
  'valuation-envelope: %s typed reject ledger once',
  async (_i, payload) => {
    const recorder = vi.fn()
    await expect(read(payload, { silentDropRecorder: recorder })).rejects.toMatchObject({
      ...shape,
      silentDropLogged: true,
    })
    expect(recorder).toHaveBeenCalledTimes(1)
    expect(recorder.mock.calls[0][0]).toMatchObject({
      dataset: 'twse-bwibbu-all',
      source: 'twse',
      reason: 'shape-mismatch',
      endpoint: url,
      method: 'GET',
      attempts: 1,
      context: 'twse-market-data.fetchTwseArray',
      error: shape,
    })
    expect(recorder.mock.calls[0][1]).toEqual({ quiet: true })
  }
)
const badRows = [
  null,
  false,
  'row',
  1,
  [],
  {},
  row({ Code: '' }),
  row({ Code: '  ' }),
  row({ Code: '台2330' }),
  row({ Code: '23-30' }),
  row({ Date: '' }),
  row({ Date: '1150230' }),
  row({ Date: '20261301' }),
  row({ Date: '20260229' }),
  row({ Date: '1150000' }),
  row({ Date: 'today' }),
]
for (const key of fields) {
  const missing = row()
  delete missing[key]
  badRows.push(missing)
  for (const value of [undefined, null, true, 1, [], ['25'], {}])
    badRows.push(row({ [key]: value }))
  badRows.push(Object.assign(Object.create({ [key]: row()[key] }), missing))
}
for (const key of ['PEratio', 'PBratio', 'DividendYield']) {
  for (const value of [
    'unknown',
    'NaN',
    'Infinity',
    '1e3',
    '0x10',
    '12x',
    '1,23',
    '1,,234',
    '1.2.3',
    '12%',
    '9'.repeat(400),
  ])
    badRows.push(row({ [key]: value }))
}
it.each(badRows.map((bad, i) => [i, bad]))(
  'valuation-row: %s rejects full mixed batch before date filtering',
  async (_i, bad) => {
    const recorder = vi.fn()
    await expect(read([row(), bad], { silentDropRecorder: recorder })).rejects.toMatchObject(shape)
    expect(recorder).toHaveBeenCalledTimes(1)
  }
)
it('valuation-sparse: holes cannot become a partial successful batch', async () => {
  const payload = [row()]
  payload.length = 2
  await expect(read(payload)).rejects.toMatchObject(shape)
})
it('valuation-offdate: bad non-target-date row cannot be discarded by walkback', async () => {
  const fetchImpl = vi.fn(async () => reply([row(), row({ Date: '20260901', PEratio: 'garbage' })]))
  await expect(read(null, { fetchImpl })).rejects.toMatchObject(shape)
  expect(fetchImpl).toHaveBeenCalledTimes(1)
})
it('valuation-json: SyntaxError is typed with cause and one ledger', async () => {
  const cause = new SyntaxError('invalid JSON'),
    recorder = vi.fn()
  await expect(
    read(null, {
      fetchImpl: async () => ({
        ok: true,
        json: async () => {
          throw cause
        },
      }),
      silentDropRecorder: recorder,
    })
  ).rejects.toMatchObject({ ...shape, cause })
  expect(recorder).toHaveBeenCalledTimes(1)
  expect(recorder.mock.calls[0][0].reason).toBe('shape-mismatch')
})
it('valuation-recorder: recorder failure cannot replace the typed error', async () => {
  const recorder = vi.fn(async () => {
    throw new Error('ledger offline')
  })
  await expect(read({}, { silentDropRecorder: recorder })).rejects.toMatchObject({
    ...shape,
    silentDropLogged: true,
  })
  expect(recorder).toHaveBeenCalledTimes(1)
})
it.each(['fetch', 'body'])(
  'valuation-transport: %s network error keeps identity and classification',
  async (phase) => {
    const error = Object.assign(new Error('socket reset'), { code: 'ECONNRESET' }),
      recorder = vi.fn()
    const fetchImpl =
      phase === 'fetch'
        ? async () => {
            throw error
          }
        : async () => ({
            ok: true,
            json: async () => {
              throw error
            },
          })
    await expect(read(null, { fetchImpl, silentDropRecorder: recorder })).rejects.toBe(error)
    expect(classifyFetchFailure(error)).toBe('other')
    expect(recorder).toHaveBeenCalledTimes(1)
    expect(recorder.mock.calls[0][0].reason).toBe('other')
  }
)
it('valuation-transport: body AbortError remains timeout', async () => {
  const recorder = vi.fn()
  await expect(
    read(null, {
      fetchImpl: async () => ({
        ok: true,
        json: async () => {
          throw Object.assign(new Error('aborted'), { name: 'AbortError' })
        },
      }),
      silentDropRecorder: recorder,
    })
  ).rejects.toMatchObject({ name: 'TimeoutError', reason: 'timeout' })
  expect(recorder).toHaveBeenCalledTimes(1)
  expect(recorder.mock.calls[0][0].reason).toBe('timeout')
})
it('valuation-transport: real timeout and HTTP failure retain classification', async () => {
  const recorder = vi.fn()
  await expect(
    read(null, {
      timeoutMs: 5,
      silentDropRecorder: recorder,
      fetchImpl: (_url, { signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          )
        ),
    })
  ).rejects.toMatchObject({ reason: 'timeout' })
  expect(recorder.mock.calls[0][0].reason).toBe('timeout')
  recorder.mockClear()
  await expect(
    read(null, {
      fetchImpl: async () => ({ ok: false, status: 502 }),
      silentDropRecorder: recorder,
    })
  ).rejects.toMatchObject({ status: 502 })
  expect(recorder).toHaveBeenCalledTimes(1)
  expect(recorder.mock.calls[0][0].reason).toBe('5xx')
})

const listedOptions = {
  market: 'listed',
  startDate: '2026-10-07',
  endDate: '2026-10-07',
  retryOptions: noWait,
}
it.each([{}, { data: [] }, [row({ PEratio: 'garbage' })]])(
  'valuation-adapter-reject: real producer yields SourceResult fallback %j',
  async (payload) => {
    const recorder = vi.fn()
    const result = await fetchValuationFromOfficialSourceResult('2330', {
      ...listedOptions,
      fetchImpl: async () => reply(payload),
      silentDropRecorder: recorder,
    })
    expect(result.data).toBeNull()
    expect(result.provenance).toMatchObject({
      source: 'twse',
      freshness: 'fallback',
      fallbackReason: 'shape-mismatch',
    })
    expect(recorder).toHaveBeenCalledTimes(1)
  }
)
it('valuation-adapter-empty: legal [] differs from typed rejection', async () => {
  const result = await fetchValuationFromOfficialSourceResult('2330', {
    ...listedOptions,
    fetchImpl: async () => reply([]),
  })
  expect(result.data).toBeNull()
  expect(result.provenance).toMatchObject({
    source: 'twse',
    freshness: 'live',
    fallbackReason: null,
  })
})
it('valuation-adapter-walkback: pinned weekend retains official data source and actual asOf', async () => {
  const result = await fetchValuationFromOfficialSourceResult('2330', {
    ...listedOptions,
    startDate: '2026-10-10',
    endDate: '2026-10-10',
    fetchImpl: async () =>
      reply([row({ Date: '1151009', PEratio: '--', PBratio: '0', DividendYield: '' })]),
  })
  expect(result.data[0]).toMatchObject({
    date: '2026-10-09',
    asOf: '2026-10-09',
    isFallback: true,
    per: null,
    pbr: 0,
    dividendYield: null,
  })
  expect(result.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
})
it('valuation-adapter-auto: TPEx can replace typed TWSE failure', async () => {
  const fetchImpl = vi.fn(async (input) => {
    if (String(input) === url) return reply({})
    expect(String(input)).toContain('/afterTrading/peQryDate')
    return reply({
      stat: 'ok',
      tables: [
        {
          date: '115/10/07',
          data: [['2330', '示例', '18.2', '4.5', '114', '3.1', '2.2', '114Q4']],
        },
      ],
    })
  })
  const rows = await fetchValuationFromOfficial('2330', {
    ...listedOptions,
    market: 'auto',
    fetchImpl,
  })
  expect(rows[0]).toMatchObject({ date: '2026-10-07', per: 18.2, pbr: 2.2, dividendYield: 3.1 })
  expect(rows.provenance).toMatchObject({ source: 'tpex', freshness: 'live', fallbackReason: null })
  expect(fetchImpl).toHaveBeenCalledTimes(2)
})
it.each(['empty', 'http'])(
  'valuation-adapter-auto-failed: TPEx %s keeps TWSE shape cause',
  async (otc) => {
    const fetchImpl = async (input) =>
      String(input) === url
        ? reply({})
        : otc === 'empty'
          ? reply({ tables: [{ data: [] }] })
          : { ok: false, status: 502 }
    await expect(
      fetchValuationFromOfficial('2330', { ...listedOptions, market: 'auto', fetchImpl })
    ).rejects.toMatchObject(shape)
    const result = await fetchValuationFromOfficialSourceResult('2330', {
      ...listedOptions,
      market: 'auto',
      fetchImpl,
    })
    expect(result.data).toBeNull()
    expect(result.provenance).toMatchObject({
      source: 'fallback',
      freshness: 'fallback',
      fallbackReason: 'shape-mismatch',
    })
  }
)
it.each([
  [{}, 'twse-failed'],
  [[], null],
])(
  'valuation-client: real chain preserves failure vs empty attribution %j',
  async (payload, expectedReason) => {
    const storage = new Map()
    vi.stubGlobal('localStorage', {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        if (String(input) === url) return reply(payload)
        expect(String(input)).toContain('/api/finmind?')
        return reply({
          data: [{ date: '2026-10-07', per: 10, pbr: 1, dividendYield: 0 }],
          source: 'finmind',
        })
      })
    )
    const result = await fetchFinMindDatasetState('valuation', '2330', {
      ...listedOptions,
      force: true,
      fetchImpl: global.fetch,
    })
    expect(result.data).toEqual([{ date: '2026-10-07', per: 10, pbr: 1, dividendYield: 0 }])
    expect(result.provenance).toMatchObject({ source: 'finmind', fallbackReason: expectedReason })
    expect(global.fetch).toHaveBeenCalledTimes(2)
  }
)
