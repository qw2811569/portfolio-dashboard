// #900: contract failures remain 500 regardless of private checkpoint presence.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { rm, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { installDayCacheFixture } from '../helpers/day-cache-fixture.mjs'
import { marginNoData, marginPayload, marginRow } from '../fixtures/twse-margin.js'

import { _resetRetrySpacingForTest } from '../../api/_lib/retry-with-backoff.js'

const { list, get, recordSilentDropMock } = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  recordSilentDropMock: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobList: list,
  blobGet: get,
}))

vi.mock('../../api/_lib/silentDropLog.js', () => ({
  recordSilentDrop: recordSilentDropMock,
}))

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {},
  }
}

const SCHEMA = { status: 200, msg: 'success', data: { schema: 'drifted' } }
// the message says "aborted": the old message-based timeout test would have retried it as an `api-timeout`
const MALFORMED = { msg: 'request aborted by upstream' }
const PAYLOAD_503 = { status: 503, msg: 'unavailable' }

function finmindReturns(payload) {
  global.fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }))
}
const finmindCalls = () =>
  global.fetch.mock.calls.filter(([input]) =>
    String(input).includes('api.finmindtrade.com/api/v4/data')
  )

function withSnapshot() {
  list.mockResolvedValue({
    blobs: [
      {
        pathname: 'snapshot/localStorage-checkpoint/2026-04-01.json',
        uploadedAt: '2026-04-01T22:10:00.000Z',
      },
    ],
    cursor: null,
  })
  get.mockResolvedValue({
    stream: new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            JSON.stringify({
              exportedAt: '2026-04-01T22:09:00.000Z',
              storage: {
                'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true }],
                'pf-me-fundamentals-v1': {
                  2308: {
                    code: '2308',
                    revenueMonth: '2026-02',
                    updatedAt: '2026-03-31T16:00:00.000+08:00',
                  },
                },
              },
            })
          )
        )
        controller.close()
      },
    }),
  })
}

async function request() {
  vi.resetModules()
  const { default: handler } = await import('../../api/finmind.js')
  const res = createMockResponse()
  await handler(
    { method: 'GET', query: { dataset: 'revenue', code: '2308', start_date: '2026-01-01' } },
    res
  )
  return res
}

describe('api/finmind · FinMind contract codes (#15)', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    list.mockReset()
    get.mockReset()
    recordSilentDropMock.mockClear()
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
  })

  afterEach(() => {
    global.fetch = originalFetch
    _resetRetrySpacingForTest()
    delete process.env.BLOB_READ_WRITE_TOKEN
  })

  it.each([
    ['upstream_schema_error', SCHEMA],
    ['upstream_payload_malformed', MALFORMED],
  ])(
    '%s with no snapshot: one attempt, HTTP 500 — not an empty "degraded" success',
    async (code, payload) => {
      finmindReturns(payload)
      list.mockResolvedValue({ blobs: [], cursor: null })
      const res = await request()
      expect(res.statusCode).toBe(500)
      expect(res.payload).toMatchObject({ source: 'finmind' })
      expect(finmindCalls()).toHaveLength(1)
      expect(recordSilentDropMock).toHaveBeenCalledWith(expect.objectContaining({ reason: code }))
    }
  )

  it.each([
    ['upstream_schema_error', SCHEMA, 'upstream-schema-error'],
    ['upstream_payload_malformed', MALFORMED, 'upstream-payload-malformed'],
  ])('%s with a snapshot: still 500, without private I/O', async (_code, payload) => {
    finmindReturns(payload)
    withSnapshot()
    const res = await request()
    expect(res.statusCode).toBe(500)
    expect(res.payload).toEqual({ source: 'finmind', error: expect.any(String) })
    expect(list).not.toHaveBeenCalled()
    expect(get).not.toHaveBeenCalled()
    expect(finmindCalls()).toHaveLength(1)
  })

  it('an unreadable snapshot counts as none: 500', async () => {
    finmindReturns(SCHEMA)
    list.mockRejectedValue(new Error('blob list down'))
    const res = await request()
    expect(res.statusCode).toBe(500)
    expect(finmindCalls()).toHaveLength(1)
  })

  it('a real payload 503 keeps the old transient path: retried, api-timeout, 200 degraded even without a snapshot', async () => {
    finmindReturns(PAYLOAD_503)
    list.mockResolvedValue({ blobs: [], cursor: null })
    const res = await request()
    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      degraded: true,
      source: 'finmind-degraded',
      degradedMeta: { reason: 'api-timeout', attempts: 3 },
    })
    expect(finmindCalls()).toHaveLength(3)
  }, 20_000)
})

// The real official adapter -> handler -> JSON -> browser client, with only
// provider HTTP replaced. No adapter or filesystem mock can hide a lost field.
describe('#1109 F1 official range diagnostics across boundaries', () => {
  const originalFetch = global.fetch
  let handler
  let client
  let providerPayload
  let officialMode
  let officialCalls
  const query = {
    dataset: 'margin',
    code: '2330',
    market: 'listed',
    start_date: '2026-06-01',
    end_date: '2026-06-08',
  }
  const fixture = installDayCacheFixture({
    it,
    beforeEach,
    afterEach,
    async setup() {
      vi.resetModules()
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-06-10T15:00:00Z'))
      const storage = new Map()
      vi.stubGlobal('localStorage', {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: (key) => storage.delete(key),
        key: (index) => [...storage.keys()][index] ?? null,
        get length() {
          return storage.size
        },
      })
      providerPayload = {
        status: 200,
        msg: 'success',
        data: [
          { date: '2026-06-01', MarginPurchaseTodayBalance: 101 },
          { date: '2026-06-02', MarginPurchaseTodayBalance: 102 },
          { date: '2026-06-03', MarginPurchaseTodayBalance: 103 },
          { date: '2026-06-04', MarginPurchaseTodayBalance: 104 },
          { date: '2026-06-05', MarginPurchaseTodayBalance: 105 },
          { date: '2026-06-08', MarginPurchaseTodayBalance: 108 },
        ],
      }
      officialMode = 'broken'
      officialCalls = []
      const response = (payload, status = 200) => ({
        ok: status < 400,
        status,
        json: async () => JSON.parse(JSON.stringify(payload)),
        text: async () => JSON.stringify(payload),
      })
      global.fetch = vi.fn(async (input) => {
        const url = new URL(String(input), 'http://127.0.0.1')
        if (url.pathname === '/api/finmind') {
          const res = createMockResponse()
          await handler({ method: 'GET', query: Object.fromEntries(url.searchParams) }, res)
          return response(res.payload, res.statusCode)
        }
        if (url.hostname === 'www.twse.com.tw') {
          officialCalls.push(url.searchParams.get('date'))
          if (officialMode === 'broken') return response({ stat: 'OK', tables: [] })
          if (['empty', 'both-empty'].includes(officialMode)) return response(marginNoData)
          const day = url.searchParams.get('date')
          if (['other-stock', 'twse-other-tpex-failed'].includes(officialMode))
            return response(marginPayload(day, [marginRow('2345')]))
          return response(day === '20260602' ? marginNoData : marginPayload(day))
        }
        if (url.hostname === 'www.tpex.org.tw') {
          if (officialMode === 'twse-other-tpex-failed') return response({ stat: 'error' })
          const day = url.searchParams.get('date').replaceAll('/', '')
          return response({
            tables: [
              {
                date: day,
                data:
                  officialMode === 'both-empty'
                    ? []
                    : [
                        [
                          '2330',
                          '示例',
                          '4',
                          '1',
                          '2',
                          '3',
                          '5',
                          '6',
                          '7',
                          '8',
                          '9',
                          '10',
                          '11',
                          '12',
                          '13',
                          '14',
                          '15',
                          '16',
                          '17',
                          '',
                        ],
                      ],
              },
            ],
          })
        }
        if (url.hostname === 'api.finmindtrade.com') return response(providerPayload)
        throw new Error('Unexpected provider URL')
      })
      handler = (await import('../../api/finmind.js')).default
      client = (await import('../../src/lib/dataAdapters/finmindClient.js'))
        .fetchFinMindDatasetState
    },
    teardown() {
      vi.useRealTimers()
      global.fetch = originalFetch
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    },
  })
  const test = fixture.it
  const requestClient = (extra = {}, options = {}) =>
    client(
      'margin',
      '2330',
      {
        startDate: query.start_date,
        endDate: query.end_date,
        market: 'listed',
        ...extra,
      },
      { forceFresh: 'unconditional', ...options }
    )
  async function requestHandler(extra = {}) {
    const res = createMockResponse()
    await handler({ method: 'GET', query: { ...query, ...extra } }, res)
    return res
  }
  function expectFailureMetadata(value) {
    expect(value.errors.length).toBeGreaterThan(0)
    expect(value.errors.every((entry) => entry.reason === 'shape-mismatch')).toBe(true)
    expect(value.rangeCoverage.failed).toEqual(value.errors.map((entry) => entry.date))
    expect(value.rangeCoverage.notAttempted.length).toBeGreaterThan(0)
    expect(value.rangeCoverage.absence).toEqual([])
    expect(value.rangeCoverage.stopReason).toBe('failfast')
    expect(new Set(officialCalls).size).toBeLessThan(8)
    for (const day of value.rangeCoverage.notAttempted) {
      expect(officialCalls).not.toContain(day.replaceAll('-', ''))
    }
  }

  test('FinMind success survives handler JSON, browser projection and local cache replay', async () => {
    const state = await requestClient()
    expectFailureMetadata(state)
    expect(state.data.find((row) => row.date === '2026-06-01').marginBalance).toBe(101)
    const calls = global.fetch.mock.calls.length
    const cached = await requestClient({}, { forceFresh: false })
    expect(cached.errors).toEqual(state.errors)
    expect(cached.rangeCoverage).toEqual(state.rangeCoverage)
    expect(global.fetch.mock.calls).toHaveLength(calls)
  })

  test.each([
    ['schema', SCHEMA, 500],
    ['auth', { status: 401, msg: 'Unauthorized' }, 500],
    ['quota', { status: 402, msg: 'quota exceeded' }, 200],
  ])(
    'FinMind %s rejection retains this attempt in the public response',
    async (_kind, payload, status) => {
      providerPayload = payload
      const res = await requestHandler()
      expect(res.statusCode).toBe(status)
      expectFailureMetadata(res.payload)
      expect(res.payload.data || []).toEqual([])
      expect(res.payload.absence).toBeUndefined()
    }
  )

  test.each([
    ['schema', SCHEMA],
    ['malformed', MALFORMED],
    ['auth', { status: 401, msg: 'Unauthorized' }],
  ])(
    'R2 witness: FinMind %s rejection retains exact diagnostics in dossier consumer',
    async (_kind, payload) => {
      providerPayload = payload
      const { fetchStockDossierDataState } =
        await import('../../src/lib/dataAdapters/finmindMethods.js')
      const dossier = await fetchStockDossierDataState('2330', {
        datasetKeys: ['margin'],
        startDate: query.start_date,
        endDate: query.end_date,
        market: 'listed',
        forceFresh: 'unconditional',
      })
      const state = dossier.datasets.margin
      expect(state.data).toEqual([])
      expect(state.error).toBeTruthy()
      expect(state.absence).toBeUndefined()
      expect(state.errors).toEqual([
        { date: '2026-06-01', reason: 'shape-mismatch' },
        { date: '2026-06-02', reason: 'shape-mismatch' },
        { date: '2026-06-03', reason: 'shape-mismatch' },
        { date: '2026-06-04', reason: 'shape-mismatch' },
      ])
      expect(state.rangeCoverage).toEqual({
        source: 'twse',
        requestedDays: [
          '2026-06-01',
          '2026-06-02',
          '2026-06-03',
          '2026-06-04',
          '2026-06-05',
          '2026-06-06',
          '2026-06-07',
          '2026-06-08',
        ],
        attempted: ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04'],
        succeeded: [],
        absence: [],
        failed: ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04'],
        notAttempted: ['2026-06-05', '2026-06-06', '2026-06-07', '2026-06-08'],
        stopReason: 'failfast',
      })
      // The existing browser HTTP-500 retry policy makes three route attempts;
      // each official fan-out still starts only four distinct dates.
      expect(officialCalls).toHaveLength(12)
      expect(new Set(officialCalls)).toEqual(
        new Set(['20260601', '20260602', '20260603', '20260604'])
      )
      expect(finmindCalls()).toHaveLength(3)
    }
  )

  test('typed FinMind absence remains provider-scoped and cannot erase official failure', async () => {
    providerPayload = { status: 200, msg: 'success', data: [] }
    const state = await requestClient()
    expectFailureMetadata(state)
    expect(state.data).toEqual([])
    expect(state.absence).toMatchObject({ kind: 'provider-reported-empty', source: 'finmind' })
  })

  test.each([false, true])(
    'R2 witness: unattempted official dates never certify a complete FinMind refresh (empty=%s)',
    async (empty) => {
      if (empty) providerPayload = { status: 200, msg: 'success', data: [] }
      const res = await requestHandler()
      const { classifyFinMindWarmResult } = await import('../../api/_lib/finmind-warm-result.js')
      expect(res.statusCode).toBe(200)
      expect(res.payload.rangeCoverage.notAttempted).toEqual([
        '2026-06-05',
        '2026-06-06',
        '2026-06-07',
        '2026-06-08',
      ])
      expect(res.payload.rangeCoverage.absence).toEqual([])
      const classified = classifyFinMindWarmResult(res.payload, {
        dataset: 'margin',
        code: '2330',
        startDate: query.start_date,
        endDate: query.end_date,
      })
      expect(classified.complete).toBe(false)
      expect(classified.status).toBe(empty ? 'unknown-empty' : 'available')
      expect(classified.reason).toBe(empty ? 'unconfirmed fresh provenance' : 'partial upstream')
      expect(officialCalls).toHaveLength(4)
      const dayDir = path.join(fixture.root, 'day/margin/2330')
      const files = await readdir(dayDir).catch((error) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      // Only actual FinMind positives may fill dates skipped by TWSE. No
      // null marker may claim a skipped trading day was confirmed empty.
      expect(files.sort()).toEqual(
        empty
          ? []
          : [
              '2026-06-01.json',
              '2026-06-02.json',
              '2026-06-03.json',
              '2026-06-04.json',
              '2026-06-05.json',
              '2026-06-08.json',
            ]
      )
      if (!empty) {
        const skipped = JSON.parse(await readFile(path.join(dayDir, '2026-06-08.json'), 'utf8'))
        expect(skipped.row.marginBalance).toBe(108)
        expect(skipped.officialDiagnostics[0].rangeCoverage.notAttempted).toEqual([
          '2026-06-05',
          '2026-06-06',
          '2026-06-07',
          '2026-06-08',
        ])
      }
    }
  )

  test('official successful-empty days are separate from failed and unattempted dates', async () => {
    officialMode = 'mixed'
    const res = await requestHandler({ end_date: '2026-06-02' })
    expect(res.payload.rangeCoverage).toMatchObject({
      succeeded: ['2026-06-01', '2026-06-02'],
      absence: ['2026-06-02'],
      failed: [],
      notAttempted: [],
    })
    expect(res.payload.data).toHaveLength(1)
  })

  test('day-cache reconstruction preserves historical diagnostics without re-probing providers', async () => {
    const cold = await requestHandler()
    expectFailureMetadata(cold.payload)
    const files = await readdir(fixture.root)
    for (const file of files.filter((name) => name.startsWith('api-')))
      await rm(path.join(fixture.root, file))
    const day = JSON.parse(
      await readFile(path.join(fixture.root, 'day/margin/2330/2026-06-01.json'), 'utf8')
    )
    expect(day.officialDiagnostics[0].errors).toEqual(cold.payload.errors)
    global.fetch.mockClear()
    const warm = await requestClient({ cacheOk: true })
    expect(warm.source).toBe('day-cache-hit')
    expect(warm.officialDiagnostics[0]).toMatchObject({
      fetchedAt: cold.payload.fetchedAt,
      errors: cold.payload.errors,
      rangeCoverage: cold.payload.rangeCoverage,
    })
    expect(warm.errors).toBeUndefined() // cached history is not a new official attempt
    expect(warm.data).toHaveLength(6)
    expect(global.fetch.mock.calls).toHaveLength(1) // route only
  })

  test('last-good reconstruction keeps good rows and THIS attempt attribution on quota', async () => {
    const cold = await requestClient()
    officialCalls.length = 0
    providerPayload = { status: 402, msg: 'quota exceeded' }
    // Warmed server day files must not conceal the new requested attempt.
    await rm(path.join(fixture.root, 'day'), { recursive: true, force: true })
    vi.setSystemTime(new Date('2026-06-10T16:00:00Z'))
    const recovered = await requestClient()
    expect(recovered.source).toBe('cache-quota-fallback')
    expect(recovered.data).toEqual(cold.data)
    expectFailureMetadata(recovered)
    expect(recovered.officialDiagnostics[0].fetchedAt).toBe(cold.fetchedAt)
    expect(recovered.provenance.freshness).toBe('fallback')
  })

  test('R2 witness: LKG and day-cache retain independent TTLs and original diagnostic clocks', async () => {
    await requestClient()
    const key = localStorage.key(0)
    const before = localStorage.getItem(key)
    const file = path.join(fixture.root, 'day/margin/2330/2026-06-08.json')
    const dayBefore = await readFile(file, 'utf8')
    const { readDayCacheEntry } = await import('../../api/_lib/finmind-day-cache.js')
    // The six-hour browser cache has expired; the thirty-day disk row has not.
    vi.setSystemTime(new Date('2026-06-10T22:00:00Z'))
    providerPayload = { status: 402, msg: 'quota exceeded' }
    const recovered = await requestClient({}, { forceFresh: false })
    expect(recovered.source).toBe('cache-quota-fallback')
    expect(
      recovered.data
        .map(({ date, marginBalance }) => ({ date, marginBalance }))
        .sort((a, b) => a.date.localeCompare(b.date))
    ).toEqual([
      { date: '2026-06-01', marginBalance: 101 },
      { date: '2026-06-02', marginBalance: 102 },
      { date: '2026-06-03', marginBalance: 103 },
      { date: '2026-06-04', marginBalance: 104 },
      { date: '2026-06-05', marginBalance: 105 },
      { date: '2026-06-08', marginBalance: 108 },
    ])
    expect(recovered.degradedMeta.cacheTs).toBe(new Date('2026-06-10T15:00:00Z').getTime())
    expect(recovered.rangeCoverage.notAttempted).toEqual([
      '2026-06-05',
      '2026-06-06',
      '2026-06-07',
      '2026-06-08',
    ])
    expect(recovered.officialDiagnostics[0].fetchedAt).toBe('2026-06-10T15:00:00.000Z')
    const day = await readDayCacheEntry(fixture.root, 'margin', '2330', '2026-06-08')
    expect(day.ts).toBe(new Date('2026-06-10T15:00:00Z').getTime())
    expect(day.row.marginBalance).toBe(108)
    expect(day.officialDiagnostics[0].rangeCoverage.notAttempted).toEqual([
      '2026-06-05',
      '2026-06-06',
      '2026-06-07',
      '2026-06-08',
    ])
    vi.setSystemTime(new Date('2026-07-10T15:00:00.001Z'))
    expect(await readDayCacheEntry(fixture.root, 'margin', '2330', '2026-06-08')).toBeNull()
    // Reads and quota fallback must not renew either positive cache clock.
    expect(await readFile(file, 'utf8')).toBe(dayBefore)
    expect(localStorage.getItem(key)).toBe(before)
  })

  test('all-stock positives without this stock are not official absence', async () => {
    officialMode = 'other-stock'
    const res = await requestHandler({ end_date: '2026-06-02' })
    expect(res.payload.rangeCoverage.absence).toEqual([])
    expect(res.payload.rangeCoverage.succeeded).toEqual(['2026-06-01', '2026-06-02'])
  })

  test('HTTP contract rejection preserves the official attempt on the client error payload', async () => {
    providerPayload = SCHEMA
    const error = await requestClient().catch((value) => value)
    expect(error.status).toBe(500)
    expectFailureMetadata(error.payload)
  })

  test('quota last-good separates current confirmed-empty probe from old failed attempt', async () => {
    const cold = await requestClient()
    const cacheBefore = localStorage.getItem(localStorage.key(0))
    officialMode = 'empty'
    providerPayload = { status: 402, msg: 'quota exceeded' }
    vi.setSystemTime(new Date('2026-06-10T16:00:00Z'))
    const state = await requestClient()
    expect(state.source).toBe('cache-quota-fallback')
    expect(state.data).toEqual(cold.data)
    expect(state.errors).toEqual([])
    expect(state.rangeCoverage.failed).toEqual([])
    expect(state.rangeCoverage.absence).toHaveLength(8)
    expect(state.officialDiagnostics[0].errors).toEqual(cold.errors)
    expect(localStorage.getItem(localStorage.key(0))).toBe(cacheBefore)
  })

  test.each([false, true])(
    'HTTP quota last-good with current diagnostics=%s never relabels old errors',
    async (withCurrent) => {
      const cold = await requestClient()
      const upstream = global.fetch
      global.fetch = vi.fn(async (input, options) => {
        if (!String(input).startsWith('/api/finmind')) return upstream(input, options)
        const payload = {
          error: 'quota exceeded',
          ...(withCurrent
            ? {
                errors: [{ date: '2026-06-08', reason: 'timeout' }],
                rangeCoverage: {
                  source: 'twse',
                  requestedDays: ['2026-06-08'],
                  failed: ['2026-06-08'],
                },
              }
            : {}),
        }
        return { ok: false, status: 429, json: async () => payload }
      })
      const state = await requestClient()
      expect(state.data).toEqual(cold.data)
      expect(state.officialDiagnostics[0].errors).toEqual(cold.errors)
      expect(state.errors).toEqual(
        withCurrent ? [{ date: '2026-06-08', reason: 'timeout' }] : undefined
      )
    }
  )

  test('overlapping day files retain original scopes, dedupe and never refresh an omitted good row', async () => {
    const { writeDayCacheRange, readDayCacheRange } =
      await import('../../api/_lib/finmind-day-cache.js')
    const fetchedAt = '2026-06-10T15:00:00.000Z'
    const first = {
      fetchedAt,
      errors: [{ date: '2026-06-03', reason: 'timeout' }],
      rangeCoverage: { source: 'twse', requestedDays: ['2026-06-01', '2026-06-02', '2026-06-03'] },
    }
    const second = {
      fetchedAt,
      errors: [{ date: '2026-06-03', reason: 'http-5xx' }],
      rangeCoverage: {
        source: 'twse',
        requestedDays: ['2026-06-02', '2026-06-03'],
        absence: [],
      },
    }
    const write = (rows, diagnostic) =>
      writeDayCacheRange(fixture.root, 'margin', '2330', {
        startDate: '2026-06-01',
        endDate: '2026-06-03',
        rows,
        officialDiagnostics: [diagnostic],
      })
    await write(
      [
        { date: '2026-06-01', marginBalance: 101 },
        { date: '2026-06-02', marginBalance: 102 },
      ],
      first
    )
    const file = path.join(fixture.root, 'day/margin/2330/2026-06-01.json')
    const original = await readFile(file, 'utf8')
    await write(
      [
        { date: '2026-06-02', marginBalance: 202 },
        { date: '2026-06-03', marginBalance: 203 },
      ],
      second
    )
    expect(await readFile(file, 'utf8')).toBe(original)
    const rebuilt = await readDayCacheRange(fixture.root, 'margin', '2330', {
      startDate: '2026-06-01',
      endDate: '2026-06-02',
    })
    expect(rebuilt.rows.map((row) => row.marginBalance)).toEqual([101, 202])
    expect(rebuilt.officialDiagnostics).toEqual([first, second])
    const deduped = await readDayCacheRange(fixture.root, 'margin', '2330', {
      startDate: '2026-06-02',
      endDate: '2026-06-03',
    })
    expect(deduped.officialDiagnostics).toEqual([second])
  })
  test('a later empty response keeps typed absence but cannot overwrite the positive local last-good', async () => {
    const cold = await requestClient()
    const before = localStorage.getItem(localStorage.key(0))
    providerPayload = { status: 200, msg: 'success', data: [] }
    const empty = await requestClient()
    expect(empty.data).toEqual([])
    expect(empty.absence).toMatchObject({ kind: 'provider-reported-empty' })
    expectFailureMetadata(empty)
    const { emptyOutcome, ...positive } = JSON.parse(localStorage.getItem(localStorage.key(0)))
    expect(positive).toEqual(JSON.parse(before))
    expect(emptyOutcome.state.absence).toEqual(empty.absence)
    providerPayload = { status: 402, msg: 'quota exceeded' }
    const recovered = await requestClient()
    expect(recovered.data).toEqual(cold.data)
    expect(recovered.source).toBe('cache-quota-fallback')
  })
  test('expired positive rows and successful empty replies keep separate TTLs without repeated upstream calls', async () => {
    const positive = await requestClient()
    const key = localStorage.key(0)
    const original = JSON.parse(localStorage.getItem(key))
    vi.setSystemTime(new Date('2026-06-10T22:00:00Z'))
    providerPayload = { status: 200, msg: 'success', data: [] }
    global.fetch.mockClear()
    officialCalls.length = 0
    const first = await requestClient({}, { forceFresh: false })
    for (const time of ['2026-06-10T22:03:00Z', '2026-06-10T22:06:00Z']) {
      vi.setSystemTime(new Date(time))
      const replay = await requestClient({}, { forceFresh: false })
      expect(replay.data).toEqual([])
      expect(replay.absence).toEqual(first.absence)
      expect(replay.rangeCoverage).toEqual(first.rangeCoverage)
      expect(replay.fetchedAt).toBe(first.fetchedAt)
    }
    expect(
      global.fetch.mock.calls.filter(([url]) => String(url).startsWith('/api/finmind'))
    ).toHaveLength(1)
    expect(finmindCalls()).toHaveLength(1)
    expect(officialCalls).toHaveLength(4)
    const { emptyOutcome, ...retained } = JSON.parse(localStorage.getItem(key))
    expect(retained).toEqual(original)
    expect(emptyOutcome.ts).toBe(new Date('2026-06-10T22:00:00Z').getTime())
    providerPayload = { status: 402, msg: 'quota exceeded' }
    const recovered = await requestClient()
    expect(recovered.data).toEqual(positive.data)
    expect(recovered.degradedMeta.cacheTs).toBe(original.ts)
    expect(JSON.parse(localStorage.getItem(key)).ts).toBe(original.ts)
    vi.setSystemTime(new Date('2026-06-11T04:01:00Z'))
    providerPayload = { status: 200, msg: 'success', data: [] }
    global.fetch.mockClear()
    const renewed = await requestClient({}, { forceFresh: false })
    for (const time of ['2026-06-11T04:04:00Z', '2026-06-11T04:07:00Z']) {
      vi.setSystemTime(new Date(time))
      const replay = await requestClient({}, { forceFresh: false })
      expect(replay.data).toEqual([])
      expect(replay.fetchedAt).toBe(renewed.fetchedAt)
      expect(replay.errors).toEqual(renewed.errors)
    }
    expect(
      global.fetch.mock.calls.filter(([url]) => String(url).startsWith('/api/finmind'))
    ).toHaveLength(1)
    expect(finmindCalls()).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem(key)).emptyOutcome.ts).toBe(
      new Date('2026-06-11T04:01:00Z').getTime()
    )
    expect(JSON.parse(localStorage.getItem(key)).ts).toBe(original.ts)
    providerPayload = {
      status: 200,
      msg: 'success',
      data: [{ date: '2026-06-08', MarginPurchaseTodayBalance: 999 }],
    }
    const refreshed = await requestClient()
    expect(refreshed.data[0].marginBalance).toBe(999)
    expect(JSON.parse(localStorage.getItem(key)).emptyOutcome).toBeUndefined()
    const replay = await requestClient({}, { forceFresh: false })
    expect(replay.data).toEqual(refreshed.data)
  })

  async function reloadClientModule() {
    vi.resetModules()
    handler = (await import('../../api/finmind.js')).default
    client = (await import('../../src/lib/dataAdapters/finmindClient.js')).fetchFinMindDatasetState
  }

  test.each([false, true])(
    'first request after reload applies the existing empty policy to sidecars without deleting last-good (official=%s)',
    async (official) => {
      const positive = await requestClient()
      const key = localStorage.key(0)
      const original = localStorage.getItem(key)
      vi.setSystemTime(new Date('2026-06-10T22:00:00Z'))
      providerPayload = { status: 200, msg: 'success', data: [] }
      if (official) {
        global.fetch = vi.fn(async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            data: [],
            source: 'twse',
            fetchedAt: new Date().toISOString(),
            provenance: {
              ...positive.provenance,
              source: 'twse',
              freshness: 'live',
              fallbackReason: null,
              fetchedAt: new Date().toISOString(),
            },
          }),
        }))
      }
      const empty = await requestClient({}, { forceFresh: false })
      expect(empty.data).toEqual([])
      expect(empty.provenance.fallbackReason).toBe(official ? null : 'twse-failed')
      const withSidecar = localStorage.getItem(key)
      expect(JSON.parse(withSidecar).emptyOutcome).toBeDefined()
      await reloadClientModule()
      expect(localStorage.getItem(key)).toBe(withSidecar)
      vi.setSystemTime(new Date('2026-06-10T22:03:00Z'))
      global.fetch.mockClear()
      const replay = await requestClient({}, { forceFresh: false })
      expect(replay.data).toEqual([])
      if (official) {
        expect(global.fetch).not.toHaveBeenCalled()
        global.fetch = vi.fn(async () => ({
          ok: false,
          status: 429,
          json: async () => ({ error: 'quota exceeded' }),
        }))
      } else {
        expect(
          global.fetch.mock.calls.filter(([url]) => String(url).startsWith('/api/finmind'))
        ).toHaveLength(1)
        expect(replay.errors).toEqual(empty.errors)
        providerPayload = { status: 402, msg: 'quota exceeded' }
      }
      const recovered = await requestClient()
      expect(recovered.data).toEqual(positive.data)
      expect(recovered.degradedMeta.cacheTs).toBe(JSON.parse(original).ts)
      const { emptyOutcome, ...retained } = JSON.parse(localStorage.getItem(key))
      expect(retained).toEqual(JSON.parse(original))
      expect(emptyOutcome).toBeDefined()
    }
  )

  test('module-load sidecar rewrite failure cannot evict a positive last-good', async () => {
    await requestClient()
    vi.setSystemTime(new Date('2026-06-10T22:00:00Z'))
    providerPayload = { status: 200, msg: 'success', data: [] }
    await requestClient({}, { forceFresh: false })
    const key = localStorage.key(0)
    const before = localStorage.getItem(key)
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('storage unavailable')
    })
    await reloadClientModule()
    global.fetch.mockClear()
    const refreshed = await requestClient({}, { forceFresh: false })
    expect(refreshed.data).toEqual([])
    expect(
      global.fetch.mock.calls.filter(([url]) => String(url).startsWith('/api/finmind'))
    ).toHaveLength(1)
    expect(localStorage.getItem(key)).toBe(before)
    write.mockRestore()
    // A later successful write rearms this key rather than banning it forever.
    global.fetch.mockClear()
    await requestClient({}, { forceFresh: false })
    expect(finmindCalls()).toHaveLength(1)
    global.fetch.mockClear()
    await requestClient({}, { forceFresh: false })
    expect(global.fetch).not.toHaveBeenCalled()
  })

  test('fresh observed empty takes precedence over a still-fresh positive without renewing either clock', async () => {
    await requestClient()
    const key = localStorage.key(0)
    providerPayload = { status: 200, msg: 'success', data: [] }
    const empty = await requestClient()
    const before = localStorage.getItem(key)
    global.fetch.mockClear()
    const replay = await requestClient({}, { forceFresh: false })
    expect(replay.data).toEqual([])
    expect(replay.absence).toEqual(empty.absence)
    expect(replay.errors).toEqual(empty.errors)
    expect(global.fetch).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toBe(before)
  })

  test.each([true, false])(
    'empty reply replay preserves provider absence only when supplied (%s)',
    async (typed) => {
      global.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          data: [],
          source: 'finmind',
          ...(typed ? { absence: { kind: 'provider-reported-empty', source: 'finmind' } } : {}),
        }),
      }))
      const first = await requestClient()
      const replay = await requestClient({}, { forceFresh: false })
      expect(replay.data).toEqual([])
      expect(replay.absence).toEqual(first.absence)
      expect(global.fetch).toHaveBeenCalledTimes(1)
    }
  )

  test('healthy auto TPEx retains TWSE probe attribution and exact-range cache eligibility', async () => {
    officialMode = 'empty'
    const cold = await requestHandler({ market: 'auto' })
    expect(cold.payload.provenance.source).toBe('tpex')
    expect(cold.payload.rangeCoverage).toMatchObject({ source: 'twse', failed: [], errors: [] })
    expect((await readdir(fixture.root)).some((name) => name.startsWith('api-margin-'))).toBe(true)
    await rm(path.join(fixture.root, 'day'), { recursive: true, force: true })
    global.fetch.mockClear()
    const warm = await requestHandler({ market: 'auto', cache_ok: '1' })
    expect(warm.payload.cacheHit).toBe(true)
    expect(warm.payload.provenance).toMatchObject({ source: 'tpex', freshness: 'cached' })
    expect(warm.payload.rangeCoverage).toEqual(cold.payload.rangeCoverage)
    expect(global.fetch).not.toHaveBeenCalled()
  })
  test.each(
    ['tpex', 'finmind'].flatMap((source) =>
      ['failed', 'notAttempted', 'stopReason', 'errors', 'foreign'].map((kind) => [source, kind])
    )
  )('auto %s cache rejects a poisoned TWSE probe %s', async (source, kind) => {
    officialMode = source === 'finmind' ? 'both-empty' : 'empty'
    await requestHandler({ market: 'auto' })
    const file = path.join(fixture.root, 'api-margin-2330-2026-06-01-2026-06-08.json')
    const cached = JSON.parse(await readFile(file, 'utf8'))
    const poison = {
      failed: ['2026-06-01'],
      notAttempted: ['2026-06-01'],
      stopReason: 'failfast',
      errors: [{ date: '2026-06-01', reason: 'shape-mismatch' }],
      foreign: 'unsupported',
    }
    cached.payload.rangeCoverage[kind] = poison[kind]
    await writeFile(file, JSON.stringify(cached))
    await rm(path.join(fixture.root, 'day'), { recursive: true, force: true })
    global.fetch.mockClear()
    const res = await requestHandler({ market: 'auto', cache_ok: '1' })
    expect(res.payload.cacheHit).not.toBe(true)
    expect(global.fetch).toHaveBeenCalled()
    expect(res.payload.rangeCoverage).toMatchObject({ failed: [], notAttempted: [], errors: [] })
    expect(res.payload.rangeCoverage.foreign).toBeUndefined()
  })
  test('auto TWSE and TPEx empty still carry the completed TWSE absence probe into FinMind', async () => {
    officialMode = 'both-empty'
    const res = await requestHandler({ market: 'auto' })
    expect(res.payload.source).toBe('finmind')
    expect(res.payload.data).toHaveLength(6)
    expect(res.payload.errors).toEqual([])
    expect((await readdir(fixture.root)).some((name) => name.startsWith('api-margin-'))).toBe(true)
    await rm(path.join(fixture.root, 'day'), { recursive: true, force: true })
    global.fetch.mockClear()
    const warm = await requestHandler({ market: 'auto', cache_ok: '1' })
    expect(warm.payload.cacheHit).toBe(true)
    expect(warm.payload.provenance).toMatchObject({ source: 'finmind', freshness: 'cached' })
    expect(global.fetch).not.toHaveBeenCalled()
    expect(res.payload.rangeCoverage).toMatchObject({
      source: 'twse',
      absence: [
        '2026-06-01',
        '2026-06-02',
        '2026-06-03',
        '2026-06-04',
        '2026-06-05',
        '2026-06-06',
        '2026-06-07',
        '2026-06-08',
      ],
      failed: [],
      notAttempted: [],
      errors: [],
    })
  })

  test('auto TPEx failure retains its fallback error while TWSE probe itself succeeded', async () => {
    officialMode = 'twse-other-tpex-failed'
    providerPayload = { status: 200, msg: 'success', data: [] }
    const res = await requestHandler({ market: 'auto' })
    expect(res.payload.errors).toEqual([{ date: null, reason: 'tpex-failed' }])
    expect(res.payload.rangeCoverage).toMatchObject({ source: 'twse', failed: [], errors: [] })
    expect(res.payload.provenance.fallbackReason).toBe('tpex-failed')
  })

  test('auto TPEx failure plus positive FinMind remains fallback, excludes exact cache and persists the dirty probe', async () => {
    officialMode = 'twse-other-tpex-failed'
    const cold = await requestHandler({ market: 'auto' })
    expect(cold.payload.data).toHaveLength(6)
    expect(cold.payload.errors).toEqual([{ date: null, reason: 'tpex-failed' }])
    expect(cold.payload.provenance).toMatchObject({ source: 'finmind', freshness: 'fallback' })
    expect((await readdir(fixture.root)).some((name) => name.startsWith('api-margin-'))).toBe(false)
    const warm = await requestHandler({ market: 'auto', cache_ok: '1' })
    expect(warm.payload.source).toBe('day-cache-hit')
    expect(warm.payload.officialDiagnostics[0].errors).toEqual(cold.payload.errors)
    await rm(path.join(fixture.root, 'day'), { recursive: true, force: true })
    global.fetch.mockClear()
    const refetched = await requestHandler({ market: 'auto', cache_ok: '1' })
    expect(refetched.payload.cacheHit).not.toBe(true)
    expect(refetched.payload.errors).toEqual(cold.payload.errors)
    expect(finmindCalls()).toHaveLength(1)
  })

  test('healthy auto TPEx keeps failed TWSE probe errors through handler and day-cache', async () => {
    const cold = await requestHandler({ market: 'auto' })
    expect(cold.payload.provenance.source).toBe('tpex')
    expect(cold.payload.errors).toEqual([])
    const expected = ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04'].map((date) => ({
      date,
      reason: 'shape-mismatch',
    }))
    expect(cold.payload.rangeCoverage.errors).toEqual(expected)
    global.fetch.mockClear()
    const warm = await requestHandler({ market: 'auto', cache_ok: '1' })
    expect(warm.payload.source).toBe('day-cache-hit')
    expect(warm.payload.officialDiagnostics[0].rangeCoverage.errors).toEqual(expected)
    expect(warm.payload.errors).toBeUndefined()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  function diagnostic(index, days = ['2026-06-01']) {
    const at = new Date('2026-06-10T15:00:00Z')
    at.setUTCSeconds(index)
    return {
      fetchedAt: at.toISOString(),
      errors: [{ date: days.at(-1), reason: 'timeout' }],
      rangeCoverage: {
        source: 'twse',
        requestedDays: days,
        attempted: days,
        succeeded: days.slice(0, -1),
        failed: days.slice(-1),
        absence: [],
        notAttempted: [],
        stopReason: 'failfast',
      },
    }
  }

  test('92 distinct dirty day-file probes are byte bounded without dropping rows or rewriting original scope', async () => {
    const { writeDayCacheRange, readDayCacheRange } =
      await import('../../api/_lib/finmind-day-cache.js')
    const days = Array.from({ length: 92 }, (_, index) => {
      const day = new Date('2026-01-01T00:00:00Z')
      day.setUTCDate(day.getUTCDate() + index)
      return day.toISOString().slice(0, 10)
    })
    for (const [index, day] of days.entries()) {
      await writeDayCacheRange(fixture.root, 'margin', '2330', {
        startDate: day,
        endDate: day,
        rows: [{ date: day, marginBalance: index + 1 }],
        officialDiagnostics: [diagnostic(index, days)],
      })
    }
    const rebuilt = await readDayCacheRange(fixture.root, 'margin', '2330', {
      startDate: days[0],
      endDate: days.at(-1),
    })
    expect(rebuilt.rows).toHaveLength(92)
    expect(rebuilt.officialDiagnostics.length).toBeLessThanOrEqual(8)
    expect(
      new TextEncoder().encode(JSON.stringify(rebuilt.officialDiagnostics)).byteLength
    ).toBeLessThanOrEqual(16384)
    expect(rebuilt.officialDiagnosticsTruncated).toBe(true)
    expect(rebuilt.officialDiagnostics[0]).toEqual(diagnostic(91, days))
    expect(rebuilt.officialDiagnostics[0].rangeCoverage.requestedDays).toEqual(days)
  })

  test.each([16384, 16385])(
    'history array counts JSON punctuation at the exact %s-byte boundary',
    async (bytes) => {
      const { writeDayCacheRange, readDayCacheRange } =
        await import('../../api/_lib/finmind-day-cache.js')
      const newer = diagnostic(2)
      const older = diagnostic(1)
      older.errors[0].reason = ''
      const overhead = Buffer.byteLength(JSON.stringify([newer, older]), 'utf8')
      older.errors[0].reason = 'x'.repeat(bytes - overhead)
      expect(Buffer.byteLength(JSON.stringify([newer, older]), 'utf8')).toBe(bytes)
      const opts = {
        startDate: '2026-06-01',
        endDate: '2026-06-01',
        rows: [{ date: '2026-06-01', marginBalance: 101 }],
      }
      await writeDayCacheRange(fixture.root, 'margin', '2330', {
        ...opts,
        officialDiagnostics: [newer, older],
      })
      const replay = await readDayCacheRange(fixture.root, 'margin', '2330', opts)
      expect(replay.rows).toEqual(opts.rows)
      expect(replay.officialDiagnostics).toEqual(bytes === 16384 ? [newer, older] : [newer])
      expect(replay.officialDiagnosticsTruncated).toBe(bytes === 16385 ? true : undefined)
    }
  )

  test('clean probes are not persisted; short dirty histories are capped at eight complete snapshots', async () => {
    const { writeDayCacheRange, readDayCacheRange } =
      await import('../../api/_lib/finmind-day-cache.js')
    const clean = {
      fetchedAt: '2026-06-10T15:00:00Z',
      errors: [],
      rangeCoverage: {
        source: 'twse',
        requestedDays: ['2026-06-01'],
        attempted: ['2026-06-01'],
        succeeded: ['2026-06-01'],
        failed: [],
        notAttempted: [],
        absence: [],
        stopReason: null,
      },
    }
    const opts = {
      startDate: '2026-06-01',
      endDate: '2026-06-01',
      rows: [{ date: '2026-06-01', marginBalance: 101 }],
    }
    await writeDayCacheRange(fixture.root, 'margin', '2330', {
      ...opts,
      officialDiagnostics: [clean],
    })
    const first = await readDayCacheRange(fixture.root, 'margin', '2330', opts)
    expect(first.officialDiagnostics).toBeUndefined()
    await writeDayCacheRange(fixture.root, 'margin', '2330', {
      ...opts,
      officialDiagnostics: Array.from({ length: 33 }, (_, i) => diagnostic(i)),
    })
    const rebuilt = await readDayCacheRange(fixture.root, 'margin', '2330', opts)
    expect(rebuilt.officialDiagnostics).toHaveLength(8)
    expect(rebuilt.officialDiagnosticsTruncated).toBe(true)
    expect(rebuilt.rows).toEqual(opts.rows)
  })

  test('bounded history and truncation survive client cache replay and quota last-good reconstruction', async () => {
    let calls = 0
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () =>
        ++calls === 1
          ? {
              success: true,
              source: 'day-cache-hit',
              data: [{ date: '2026-06-01', marginBalance: 101 }],
              officialDiagnostics: Array.from({ length: 33 }, (_, i) => diagnostic(i)),
            }
          : {
              degraded: true,
              source: 'finmind-degraded',
              data: [],
              degradedMeta: { reason: 'quota-exceeded' },
            },
    }))
    const first = await requestClient()
    expect(first.officialDiagnostics).toHaveLength(8)
    expect(first.officialDiagnosticsTruncated).toBe(true)
    const cached = await requestClient({}, { forceFresh: false })
    expect(cached.officialDiagnosticsTruncated).toBe(true)
    expect(global.fetch).toHaveBeenCalledTimes(1)
    const recovered = await requestClient()
    expect(recovered.source).toBe('cache-quota-fallback')
    expect(recovered.data).toEqual(first.data)
    expect(recovered.officialDiagnostics).toHaveLength(8)
    expect(recovered.officialDiagnosticsTruncated).toBe(true)
    expect(recovered.errors).toBeUndefined()
  })
  test.each([
    ['ASCII', 'x'.repeat(17000)],
    ['multibyte', '失敗'.repeat(4000)],
  ])(
    'oversized %s snapshot leaves an explicit flag through handler, client cache and quota fallback',
    async (_label, reason) => {
      const { writeDayCacheRange } = await import('../../api/_lib/finmind-day-cache.js')
      const snapshot = diagnostic(1)
      snapshot.errors[0].reason = reason
      // Independent Node byte oracle; production uses TextEncoder.
      expect(Buffer.byteLength(JSON.stringify([snapshot]), 'utf8')).toBeGreaterThan(16384)
      const rows = [
        '2026-06-01',
        '2026-06-02',
        '2026-06-03',
        '2026-06-04',
        '2026-06-05',
        '2026-06-08',
      ].map((date) => ({ date, marginBalance: 171 }))
      await writeDayCacheRange(fixture.root, 'margin', '2330', {
        startDate: query.start_date,
        endDate: query.end_date,
        rows,
        officialDiagnostics: [snapshot],
      })
      const response = await requestHandler({ cache_ok: '1' })
      expect(response.payload.officialDiagnostics).toBeUndefined()
      expect(response.payload.officialDiagnosticsTruncated).toBe(true)
      const first = await requestClient({ cacheOk: true })
      expect(first.officialDiagnostics).toBeUndefined()
      expect(first.officialDiagnosticsTruncated).toBe(true)
      const cached = await requestClient({}, { forceFresh: false })
      expect(cached.officialDiagnosticsTruncated).toBe(true)
      providerPayload = { status: 402, msg: 'quota exceeded' }
      const recovered = await requestClient()
      expect(recovered.source).toBe('cache-quota-fallback')
      expect(recovered.data).toEqual(rows)
      expect(recovered.officialDiagnostics).toBeUndefined()
      expect(recovered.officialDiagnosticsTruncated).toBe(true)
    }
  )
})
