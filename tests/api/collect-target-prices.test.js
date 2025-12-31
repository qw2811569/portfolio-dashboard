import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { list, put, get, head, del } = vi.hoisted(() => ({
  list: vi.fn(),
  put: vi.fn(),
  get: vi.fn(),
  head: vi.fn(),
  del: vi.fn(),
}))

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobList: list,
  blobPut: put,
  blobGet: get,
  blobHead: head,
  blobDel: del,
}))

// These handler tests drive deadline timers deterministically. The actual
// filesystem lock and zero-write contention tooth live in the dedicated lock suite.
vi.mock('../../api/_lib/cron-lock.js', async (importOriginal) => ({
  ...(await importOriginal()),
  withCronLock: async (_name, _options, fn) => fn(),
}))

// In-memory GCS mock. Production runs the target-prices + analyst-reports snapshot stores on the GCS primary
// (STORAGE_PRIMARY=gcs), where the generation-guarded write is a backend-native atomic CAS. A1 fail-closes a
// guarded publish on a non-GCS primary, so the cron-orchestration integration tests below run on GCS for
// production parity (the fail-closed itself is asserted at the store level in *-store.test.js).
const gcs = vi.hoisted(() => {
  const store = new Map()
  let genCounter = 0
  const keyOf = (bucket, key) => `${bucket}::${key}`
  const api = {
    store,
    reset() {
      store.clear()
      genCounter = 0
    },
    seed(bucket, key, obj) {
      genCounter += 1
      store.set(keyOf(bucket, key), { body: JSON.stringify(obj), generation: String(genCounter) })
    },
    gcsRead: vi.fn(async (bucket, key) => {
      const entry = store.get(keyOf(bucket, key))
      if (!entry) return null
      return {
        body: Buffer.from(entry.body),
        etag: entry.generation,
        contentType: 'application/json',
        generation: entry.generation,
      }
    }),
    gcsReadWithVersion: vi.fn(async (bucket, key) => {
      const entry = store.get(keyOf(bucket, key))
      if (!entry) return null
      return {
        body: Buffer.from(entry.body),
        contentType: 'application/json',
        generation: entry.generation,
      }
    }),
    gcsWrite: vi.fn(async (bucket, key, body) => {
      genCounter += 1
      store.set(keyOf(bucket, key), { body: String(body), generation: String(genCounter) })
      return { key, bucketName: bucket, generation: String(genCounter) }
    }),
    gcsWriteIfGeneration: vi.fn(async (bucket, key, body) => {
      genCounter += 1
      store.set(keyOf(bucket, key), { body: String(body), generation: String(genCounter) })
      return { key, bucketName: bucket, generation: String(genCounter) }
    }),
    gcsHead: vi.fn(async (bucket, key) => {
      const entry = store.get(keyOf(bucket, key))
      return entry
        ? { etag: entry.generation, generation: entry.generation, lastModified: null }
        : null
    }),
    gcsListPrefix: vi.fn(async () => ({ items: [], cursor: null })),
    gcsDeleteMany: vi.fn(async () => ({ deletedKeys: [], missingKeys: [], failedKeys: [] })),
    readPositiveNumberEnv: (_name, fallback) => fallback,
    readPositiveIntegerEnv: (_name, fallback) => fallback,
  }
  return api
})

vi.mock('../../api/_lib/gcs-storage.js', () => ({
  gcsRead: gcs.gcsRead,
  gcsReadWithVersion: gcs.gcsReadWithVersion,
  gcsWrite: gcs.gcsWrite,
  gcsWriteIfGeneration: gcs.gcsWriteIfGeneration,
  gcsHead: gcs.gcsHead,
  gcsListPrefix: gcs.gcsListPrefix,
  gcsDeleteMany: gcs.gcsDeleteMany,
  readPositiveNumberEnv: gcs.readPositiveNumberEnv,
  readPositiveIntegerEnv: gcs.readPositiveIntegerEnv,
}))

const TEST_CRON_SECRET = 'test-cron-secret'

// Configure the two snapshot stores on the GCS primary (production parity) for a single integration test.
function useGcsSnapshotStores() {
  process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
  process.env.GCS_BUCKET_PUBLIC = 'jcv-test-public'
  process.env.STORAGE_PRIMARY_TARGET_PRICES = 'gcs'
  process.env.STORAGE_PRIMARY_ANALYST_REPORTS = 'gcs'
}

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

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createCronRequest() {
  return {
    method: 'GET',
    headers: {
      authorization: `Bearer ${TEST_CRON_SECRET}`,
      'x-forwarded-proto': 'http',
      host: 'localhost:3002',
    },
  }
}

function createJsonFetchResponse(payload) {
  const body = JSON.stringify(payload)
  return {
    ok: true,
    json: async () => JSON.parse(body),
    text: async () => body,
  }
}

function mockTrackedStocksAndAnalystResponses(stocks, analystResponder) {
  list.mockImplementation(async ({ prefix }) => {
    if (prefix === 'tracked-stocks/') {
      return {
        blobs: [
          { pathname: 'tracked-stocks/me/latest.json', uploadedAt: '2026-04-19T06:00:00.000Z' },
        ],
      }
    }
    return { blobs: [] }
  })

  global.fetch.mockImplementation((input, init = {}) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/blob-read') {
      return Promise.resolve(createJsonFetchResponse({ stocks }))
    }
    if (url.pathname === '/api/analyst-reports') {
      return analystResponder(JSON.parse(init.body))
    }
    throw new Error(`unexpected fetch: ${String(input)}`)
  })
}

describe('api/cron/collect-target-prices', () => {
  const originalFetch = global.fetch
  const originalEnv = { ...process.env }
  let tmpDir = ''

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    vi.resetModules()
    process.env = { ...originalEnv }
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
    // The cron re-reads the ACCEPTED analyst snapshot (public list-fetch store) to materialize target from the
    // authority rather than the raw refresh response (A5 cross-keyspace fix); the public store needs this token.
    process.env.PUB_BLOB_READ_WRITE_TOKEN = 'blob-token'
    process.env.CRON_SECRET = TEST_CRON_SECRET
    put.mockResolvedValue(undefined)
    get.mockResolvedValue(null)
    gcs.reset()
    global.fetch = vi.fn()
  })

  afterEach(async () => {
    vi.useRealTimers()
    global.fetch = originalFetch
    process.env = { ...originalEnv }
    if (tmpDir) {
      const dir = tmpDir
      tmpDir = ''
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('handler rejects with 401 when CRON_SECRET is unset', async () => {
    delete process.env.CRON_SECRET
    const { default: handler } = await import('../../api/cron/collect-target-prices.js')
    const res = createMockResponse()

    await handler({ method: 'GET', headers: {} }, res)

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
    expect(list).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('handler rejects with 401 when the configured secret receives a wrong Bearer token', async () => {
    const { default: handler } = await import('../../api/cron/collect-target-prices.js')
    const res = createMockResponse()

    await handler({ method: 'GET', headers: { authorization: 'Bearer wrong-secret' } }, res)

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
    expect(list).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('processes stocks serially and skips ETF/權證 rows', async () => {
    const firstAnalystResponse = createDeferred()
    const secondAnalystResponse = createDeferred()

    // The payloads the refresh "writes" — the cron re-reads these back from the accepted analyst snapshot store
    // (below) and materializes target from them, rather than from the raw refresh response.
    const payload2330 = {
      fetchedAt: '2026-04-12T09:30:00.000Z',
      totalFound: 1,
      newCount: 1,
      items: [
        {
          id: 'r1',
          title: '台積電目標價更新',
          firm: '元大投顧',
          target: 1200,
          publishedAt: '2026/04/12',
        },
      ],
    }
    const payload2454 = {
      fetchedAt: '2026-04-12T09:35:00.000Z',
      totalFound: 1,
      newCount: 1,
      items: [
        {
          id: 'r2',
          title: '聯發科目標價更新',
          firm: '凱基',
          target: 1800,
          publishedAt: '2026/04/12',
        },
      ],
    }
    // Production parity: the snapshot stores run on GCS (atomic CAS). Seed the ACCEPTED analyst snapshots the
    // refresh "wrote" so the cron re-reads them from the authority and materializes target from them.
    useGcsSnapshotStores()
    gcs.seed('jcv-test-public', 'analyst-reports/2330.json', payload2330)
    gcs.seed('jcv-test-public', 'analyst-reports/2454.json', payload2454)

    list.mockImplementation(async ({ prefix }) => {
      if (prefix === 'tracked-stocks/') {
        return {
          blobs: [
            { pathname: 'tracked-stocks/me/latest.json', uploadedAt: '2026-04-19T06:00:00.000Z' },
          ],
        }
      }
      return { blobs: [] }
    })

    global.fetch.mockImplementation((input, init = {}) => {
      const url = String(input)
      if (new URL(url).pathname === '/api/blob-read') {
        const path = new URL(url).searchParams.get('path')
        if (path !== 'tracked-stocks/me/latest.json') {
          throw new Error(`unexpected signed blob path: ${path}`)
        }

        return Promise.resolve(
          createJsonFetchResponse({
            stocks: [
              { code: '0050', name: '元大台灣50', type: 'ETF' },
              { code: '2330', name: '台積電', type: '股票' },
              { code: '053848', name: '亞翔凱基5B購', type: '權證' },
              { code: '2454', name: '聯發科', type: '股票' },
            ],
          })
        )
      }

      if (new URL(url).pathname === '/api/analyst-reports') {
        const body = JSON.parse(init.body)
        if (body.code === '2330') return firstAnalystResponse.promise
        if (body.code === '2454') return secondAnalystResponse.promise
      }

      throw new Error(`unexpected fetch: ${url}`)
    })

    const { default: handler } = await import('../../api/cron/collect-target-prices.js')
    const req = createCronRequest()
    const res = createMockResponse()

    const pending = handler(req, res)

    const getAnalystCalls = () =>
      global.fetch.mock.calls.filter(
        ([url]) => new URL(String(url)).pathname === '/api/analyst-reports'
      )
    const targetWrites = () =>
      gcs.gcsWriteIfGeneration.mock.calls.filter(([, key]) =>
        String(key).startsWith('target-prices/')
      )

    await vi.waitFor(() => {
      expect(getAnalystCalls()).toHaveLength(1)
    })
    expect(targetWrites()).toHaveLength(0)

    firstAnalystResponse.resolve({ ok: true, json: async () => payload2330 })

    await vi.waitFor(() => {
      expect(targetWrites()).toHaveLength(1)
    })
    expect(getAnalystCalls()).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(250)
    await vi.waitFor(() => {
      expect(getAnalystCalls()).toHaveLength(2)
    })

    secondAnalystResponse.resolve({ ok: true, json: async () => payload2454 })

    await pending

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({
      processed: 2,
      succeeded: 2,
      failed: 0,
      skipped: 2,
      deferred: 0,
    })

    const analystCodes = getAnalystCalls().map(([, init]) => JSON.parse(init.body).code)
    expect(analystCodes).toEqual(['2330', '2454'])

    // Target snapshots are written to the GCS private bucket via the atomic (generation-guarded) CAS write.
    expect(targetWrites().map(([, key]) => key)).toEqual([
      'target-prices/2330.json',
      'target-prices/2454.json',
    ])
    expect(gcs.gcsWriteIfGeneration).toHaveBeenNthCalledWith(
      1,
      'jcv-test-private',
      'target-prices/2330.json',
      expect.any(String),
      expect.anything(),
      expect.objectContaining({ contentType: 'application/json' })
    )

    const writtenSnapshots = targetWrites().map(([, , body]) => JSON.parse(body))
    expect(writtenSnapshots[0]).toMatchObject({
      code: '2330',
      name: '台積電',
      targets: {
        source: 'rss',
        reports: [{ firm: '元大投顧', target: 1200, date: null }],
      },
    })
    expect(writtenSnapshots[1]).toMatchObject({
      code: '2454',
      name: '聯發科',
      targets: {
        reports: [{ firm: '凱基', target: 1800, date: null }],
      },
    })

    // The success marker is still on the (default vercel) last-success store.
    expect(put).toHaveBeenCalledTimes(1)
    expect(put.mock.calls[0][0]).toBe('last-success-collect-target-prices.json')
    const markerPayload = JSON.parse(put.mock.calls[0][1])
    expect(markerPayload).toMatchObject({
      job: 'collect-target-prices',
      expectedCadence: 'weekday-daily',
      lateness: {
        late: false,
      },
    })
  })

  // D-#136: a 0/N outcome is a total outage → failure marker + 500. The error message
  // now reads "0/N stock refreshes succeeded" (not "N/N failed") to match the per-stock
  // outcome contract: the cron is broken only when NO stock made it through.
  it('writes a failed cron marker when all target price collection fails', async () => {
    mockTrackedStocksAndAnalystResponses([{ code: '2330', name: '台積電', type: '股票' }], () =>
      Promise.resolve({
        ok: false,
        status: 504,
        json: async () => ({ detail: 'analyst timeout' }),
      })
    )

    const { default: handler } = await import('../../api/cron/collect-target-prices.js')
    const res = createMockResponse()

    await handler(createCronRequest(), res)

    expect(res.statusCode).toBe(500)
    expect(res.payload).toMatchObject({
      processed: 1,
      succeeded: 0,
      failed: 1,
      skipped: 0,
      status: 'failed',
      error: expect.stringContaining('0/1 stock refreshes succeeded'),
    })
    expect(put).toHaveBeenCalledTimes(1)
    expect(put.mock.calls[0][0]).toBe('last-success-collect-target-prices.json')
    expect(put.mock.calls.some(([key]) => String(key).startsWith('target-prices/'))).toBe(false)

    const markerPayload = JSON.parse(put.mock.calls[0][1])
    expect(markerPayload).toMatchObject({
      job: 'collect-target-prices',
      lastSuccessAt: null,
      lastAttemptStatus: 'failed',
      error: expect.stringContaining('0/1 stock refreshes succeeded'),
    })
  })

  // D-#136: a partial (M succeeded, N failed, M>0) outcome is NOT a cron failure. The
  // successful subset is fresh and the walk-back path depends on it; marking the whole
  // cron red hides the M-1 refreshes from the dashboard. Returns 200 + `status: 'partial'`
  // with both counts in the body, and writes the SUCCESS marker (the cron produced data).
  it('returns 200 partial with a success marker when some stocks refreshed and some failed', async () => {
    const payload2330 = {
      fetchedAt: '2026-04-12T09:30:00.000Z',
      totalFound: 1,
      newCount: 1,
      items: [
        {
          id: 'r1',
          firm: '元大投顧',
          target: 1200,
          targetType: 'price-target',
          publishedAt: '2026/04/12',
        },
      ],
    }
    mockTrackedStocksAndAnalystResponses(
      [
        { code: '2330', name: '台積電', type: '股票' },
        { code: '2454', name: '聯發科', type: '股票' },
      ],
      ({ code }) => {
        if (code === '2330') {
          return Promise.resolve({ ok: true, json: async () => payload2330 })
        }
        return Promise.resolve({
          ok: false,
          status: 500,
          json: async () => ({ error: 'upstream timeout' }),
        })
      }
    )
    // Production parity (GCS): seed the accepted analyst snapshot for 2330 so the cron re-reads it and
    // materializes target from the authority.
    useGcsSnapshotStores()
    gcs.seed('jcv-test-public', 'analyst-reports/2330.json', payload2330)

    const { default: handler } = await import('../../api/cron/collect-target-prices.js')
    const res = createMockResponse()
    const pending = handler(createCronRequest(), res)

    const targetWrites = () =>
      gcs.gcsWriteIfGeneration.mock.calls.filter(([, key]) =>
        String(key).startsWith('target-prices/')
      )

    await vi.waitFor(() => {
      expect(targetWrites().some(([, key]) => key === 'target-prices/2330.json')).toBe(true)
    })
    await vi.advanceTimersByTimeAsync(250)
    await pending

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      processed: 2,
      succeeded: 1,
      failed: 1,
      skipped: 0,
      status: 'partial',
    })
    expect(res.payload.error).toBeUndefined()

    // 2330's target snapshot is written; 2454's is not. The marker writes a SUCCESS
    // entry (the cron produced fresh data for the successful subset).
    expect(targetWrites().map(([, key]) => key)).toEqual(['target-prices/2330.json'])
    expect(put.mock.calls.map(([key]) => key)).toEqual(['last-success-collect-target-prices.json'])
    const markerPayload = JSON.parse(put.mock.calls[0][1])
    expect(markerPayload).toMatchObject({
      job: 'collect-target-prices',
      lastAttemptStatus: 'success',
    })
    expect(markerPayload.error).toBeUndefined()
  })

  it('falls back to latest portfolio snapshot when live sync blobs are absent', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'target-prices-snapshots-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'

    list.mockImplementation(async ({ prefix }) => {
      if (prefix === 'tracked-stocks/') return { blobs: [] }
      if (prefix === 'tracked-stocks/latest.json' || prefix === 'tracked-stocks.json') {
        return { blobs: [] }
      }
      if (prefix === 'portfolios/active.json') {
        return {
          blobs: [{ pathname: 'portfolios/active.json', uploadedAt: '2026-04-19T05:50:00.000Z' }],
        }
      }
      return { blobs: [] }
    })

    global.fetch.mockImplementation((input) => {
      const url = new URL(String(input))
      if (url.pathname !== '/api/blob-read') {
        throw new Error(`unexpected fetch: ${String(input)}`)
      }

      const pathname = url.searchParams.get('path')
      if (pathname === 'portfolios/active.json') {
        return Promise.resolve(createJsonFetchResponse({ portfolioIds: ['me'] }))
      }

      throw new Error(`unexpected blob path: ${pathname}`)
    })

    const { writePortfolioSnapshotStore } =
      await import('../../api/_lib/portfolio-snapshots-store.js')
    await writePortfolioSnapshotStore('me', '2026-04-18', {
      portfolioId: 'me',
      date: '2026-04-18',
      trackedStocks: [
        { code: '2330', name: '台積電', type: '股票' },
        { code: '2454', name: '聯發科', type: '股票' },
      ],
    })

    const { loadTrackedStocks } = await import('../../api/cron/collect-target-prices.js')
    const result = await loadTrackedStocks({
      token: 'blob-token',
      logger: { info() {}, warn() {}, error() {} },
      origin: 'http://127.0.0.1:3002',
    })

    expect(result).toMatchObject({
      source: 'snapshot-derived',
      trackedStocks: [
        { code: '2330', name: '台積電', type: '股票' },
        { code: '2454', name: '聯發科', type: '股票' },
      ],
    })
    expect(list.mock.calls.map(([arg]) => arg.prefix)).not.toContain('portfolios/me/snapshots/')
  })

  it('ignores non-target numeric headlines when building snapshot reports', async () => {
    const { buildTargetPriceSnapshot } = await import('../../api/cron/collect-target-prices.js')

    const snapshot = buildTargetPriceSnapshot({
      stock: { code: '2489', name: '瑞軒', type: '股票' },
      analystPayload: {
        items: [
          {
            id: 'false-positive',
            title: '瑞軒攻上漲停42.9元',
            firm: 'CMoney',
            target: null,
            targetType: 'none',
            publishedAt: '2026/04/15',
          },
          {
            id: 'real-target',
            title: '昇達科預估目標價為1700元',
            firm: '豐雲學堂',
            target: 1700,
            targetType: 'price-target',
            publishedAt: '2026/04/15',
          },
        ],
      },
    })

    expect(snapshot.targets.reports).toMatchObject([{ firm: '豐雲學堂', target: 1700, date: null }])
  })

  it('preserves gemini target source in snapshots', async () => {
    const { buildTargetPriceSnapshot } = await import('../../api/cron/collect-target-prices.js')

    const snapshot = buildTargetPriceSnapshot({
      stock: { code: '3491', name: '昇達科', type: '股票' },
      analystPayload: {
        targetPriceSource: 'gemini',
        items: [
          {
            id: 'g1',
            firm: '凱基投顧',
            target: 1680,
            targetType: 'price-target',
            publishedAt: '2026-04-15',
          },
        ],
      },
    })

    expect(snapshot.targets).toMatchObject({
      source: 'gemini',
      reports: [{ firm: '凱基投顧', target: 1680, date: null }],
    })
  })

  it('preserves aggregate-only coverage in snapshots without faking firm reports', async () => {
    const { buildTargetPriceSnapshot } = await import('../../api/cron/collect-target-prices.js')

    const snapshot = buildTargetPriceSnapshot({
      stock: { code: '2330', name: '台積電', type: '股票' },
      analystPayload: {
        targetPriceSource: 'cnyes',
        aggregate: {
          medianTarget: 2352.5,
          meanTarget: 2390.17,
          min: 1900,
          max: 3030,
          firmsCount: 36,
          numEst: 36,
          rateDate: '2026-04-13',
        },
        items: [
          {
            id: 'agg-1',
            title: '台積電 Cnyes 目標價共識',
            source: 'cnyes_aggregate',
            targetType: 'aggregate',
          },
        ],
      },
    })

    expect(snapshot.targets).toMatchObject({
      source: 'cnyes',
      reports: [],
      coverageState: 'aggregate-only',
      aggregate: {
        medianTarget: 2352.5,
        meanTarget: 2390.17,
        min: 1900,
        max: 3030,
        firmsCount: 36,
        numEst: 36,
        rateDate: '2026-04-13',
      },
    })
  })

  it('RC1: a 503 (VM still processing) from analyst-reports is skipped, not persisted as empty/stale data', async () => {
    const writeSnapshot = vi.fn()
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({
        status: 'vm-processing',
        error: 'analyst-reports refresh still processing on the VM; retry shortly',
      }),
    })
    const { collectTargetPriceSnapshots } = await import('../../api/cron/collect-target-prices.js')

    const summary = await collectTargetPriceSnapshots({
      trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
      fetchImpl,
      writeSnapshot,
      pauseMs: 0,
      logger: { info() {}, error() {} },
    })

    // This is the whole point of returning 503 (not a 2xx pending/cached body): the cron's `!response.ok` throws,
    // so it SKIPS this stock — no snapshot write — leaving the VM job's own eventual write intact. Fail-on-old
    // (v5): a 202 pending body was 2xx → consumed as success → persisted as coverage:none/items:0 (empty data).
    expect(writeSnapshot).not.toHaveBeenCalled()
    expect(summary.failed).toBe(1)
    expect(summary.succeeded).toBe(0)
  })

  it('A5: materializes target from the RE-READ ACCEPTED analyst snapshot, NOT the raw refresh response', async () => {
    // The refresh POST returns a NON-accepted (older) raw result — as it would when an overlapping newer refresh
    // already won the analyst CAS. The ACCEPTED authority (re-read) is newer and DIFFERENT. Target must be built
    // from the accepted authority, never from the raw response (the A5 analyst=T10 / target=T9 drift).
    const rawStale = {
      fetchedAt: '2026-04-12T09:00:00.000Z',
      items: [
        {
          id: 'stale',
          firm: 'STALE投顧',
          target: 900,
          targetType: 'price-target',
          publishedAt: '2026/04/12',
        },
      ],
    }
    const acceptedFresh = {
      fetchedAt: '2026-04-12T10:00:00.000Z',
      items: [
        {
          id: 'fresh',
          firm: 'ACCEPTED投顧',
          target: 1500,
          targetType: 'price-target',
          date: '2026/04/12',
          publishedAt: '2026/04/12',
          tags: ['cmoney-merged'],
          url: 'https://example.test/cmoney-note',
        },
      ],
    }
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => rawStale })
    const readAcceptedAnalystImpl = vi.fn().mockResolvedValue(acceptedFresh)
    const writeSnapshot = vi.fn()
    const { collectTargetPriceSnapshots } = await import('../../api/cron/collect-target-prices.js')

    const summary = await collectTargetPriceSnapshots({
      trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
      fetchImpl,
      readAcceptedAnalystImpl,
      writeSnapshot,
      pauseMs: 0,
      logger: { info() {}, warn() {}, error() {} },
    })

    expect(summary.succeeded).toBe(1)
    expect(readAcceptedAnalystImpl).toHaveBeenCalledWith('2330')
    const [code, snapshot] = writeSnapshot.mock.calls[0]
    expect(code).toBe('2330')
    // Reflects the ACCEPTED authority (1500 / ACCEPTED投顧), NOT the raw stale response (900 / STALE投顧).
    expect(snapshot.targets.reports).toMatchObject([
      {
        firm: 'ACCEPTED投顧',
        target: 1500,
        date: null,
        observationId: 'fresh',
        sourceUrl: 'https://example.test/cmoney-note',
      },
    ])
    expect(snapshot.analystReports.items).toMatchObject([
      {
        id: 'fresh',
        date: null,
        publishedAt: '2026/04/12',
        url: 'https://example.test/cmoney-note',
      },
    ])
  })

  it('A10: bounds the refresh POST with an AbortSignal (per-call timeout)', async () => {
    const accepted = {
      fetchedAt: '2026-04-12T09:00:00.000Z',
      items: [
        {
          id: 'r',
          firm: '元大投顧',
          target: 1200,
          targetType: 'price-target',
          publishedAt: '2026/04/12',
        },
      ],
    }
    let capturedInit = null
    const fetchImpl = vi.fn().mockImplementation(async (_url, init) => {
      capturedInit = init
      return { ok: true, json: async () => accepted }
    })
    const readAcceptedAnalystImpl = vi.fn().mockResolvedValue(accepted)
    const writeSnapshot = vi.fn()
    const { collectTargetPriceSnapshots } = await import('../../api/cron/collect-target-prices.js')

    await collectTargetPriceSnapshots({
      trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
      fetchImpl,
      readAcceptedAnalystImpl,
      writeSnapshot,
      pauseMs: 0,
      logger: { info() {}, warn() {}, error() {} },
    })

    // The refresh POST must carry an AbortSignal so a stalled connection can't pin the cron open.
    expect(capturedInit?.signal).toBeInstanceOf(AbortSignal)
  })

  it('A5: a 200 refresh with NO accepted analyst snapshot is a FAILURE (never a masked success), no target write', async () => {
    // A 200 with a null accepted re-read means the promised authority was never persisted (e.g. a local-fallback
    // whose GCS write failed and was swallowed). It must NOT report success or advance the success marker, and it
    // must NOT fabricate a target from the raw response.
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ fetchedAt: '2026-04-12T09:00:00.000Z', items: [] }),
    })
    const readAcceptedAnalystImpl = vi.fn().mockResolvedValue(null)
    const writeSnapshot = vi.fn()
    const { collectTargetPriceSnapshots } = await import('../../api/cron/collect-target-prices.js')

    const summary = await collectTargetPriceSnapshots({
      trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
      fetchImpl,
      readAcceptedAnalystImpl,
      writeSnapshot,
      pauseMs: 0,
      logger: { info() {}, warn() {}, error() {} },
    })

    expect(writeSnapshot).not.toHaveBeenCalled()
    expect(summary.failed).toBe(1)
    expect(summary.succeeded).toBe(0)
  })

  it('A10: stops starting new stocks once the overall deadline is exceeded (deferred, not failed)', async () => {
    // Processing the first stock advances the clock past the overall deadline, so the second must be DEFERRED
    // (converges next run + via the worker), never silently dropped as a success or failure.
    const accepted = {
      fetchedAt: '2026-04-12T09:00:00.000Z',
      items: [
        {
          id: 'r',
          firm: '元大投顧',
          target: 1200,
          targetType: 'price-target',
          publishedAt: '2026/04/12',
        },
      ],
    }
    let t = 1_000 // deadline = 1000 + 500 = 1500
    const fetchImpl = vi.fn().mockImplementation(async () => {
      t = 2_000 // stock 1's refresh pushes the clock past the deadline
      return { ok: true, json: async () => accepted }
    })
    const readAcceptedAnalystImpl = vi.fn().mockResolvedValue(accepted)
    const writeSnapshot = vi.fn()
    const now = () => t
    const { collectTargetPriceSnapshots } = await import('../../api/cron/collect-target-prices.js')

    const summary = await collectTargetPriceSnapshots({
      trackedStocks: [
        { code: '2330', name: '台積電', type: '股票' },
        { code: '2454', name: '聯發科', type: '股票' },
      ],
      fetchImpl,
      readAcceptedAnalystImpl,
      writeSnapshot,
      pauseMs: 0,
      now,
      overallDeadlineMs: 500,
      postFetchReserveMs: 0, // isolate the deadline behavior from the post-fetch reserve
      logger: { info() {}, warn() {}, error() {} },
    })

    expect(summary.processed).toBe(1)
    expect(summary.succeeded).toBe(1)
    expect(summary.deferred).toBe(1)
    expect(fetchImpl).toHaveBeenCalledTimes(1) // the deferred stock never fired a refresh
  })

  it('A10: reserves post-fetch headroom — defers a stock when remaining budget cannot cover the reserve', async () => {
    // Even though the deadline itself is not yet reached, if the remaining budget is below the post-fetch reserve
    // (accepted re-read + target CAS + marker), the stock is DEFERRED so the whole per-stock lifecycle can't cross
    // the systemd 300s ceiling. This is the F7 fix Codex flagged: only clamping the fetch is not enough.
    const fetchImpl = vi.fn()
    const readAcceptedAnalystImpl = vi.fn()
    const writeSnapshot = vi.fn()
    const { collectTargetPriceSnapshots } = await import('../../api/cron/collect-target-prices.js')

    const summary = await collectTargetPriceSnapshots({
      trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
      fetchImpl,
      readAcceptedAnalystImpl,
      writeSnapshot,
      pauseMs: 0,
      now: () => 0,
      overallDeadlineMs: 40_000, // 40s remaining
      postFetchReserveMs: 60_000, // but 60s reserved for post-fetch work → defer
      logger: { info() {}, warn() {}, error() {} },
    })

    expect(summary.deferred).toBe(1)
    expect(summary.processed).toBe(0)
    expect(fetchImpl).not.toHaveBeenCalled() // never even started the refresh
    expect(writeSnapshot).not.toHaveBeenCalled()
  })

  it('A10/F7: clamps the refresh POST timeout to EXACTLY min(cap, remaining budget − post-fetch reserve)', async () => {
    // Codex F7 re-review: only asserting `signal instanceof AbortSignal` did not pin the clamp value — replacing
    // `remainingBudget - postFetchReserveMs` with `remainingBudget` still passed. Pin the exact arithmetic.
    const accepted = {
      fetchedAt: '2026-04-12T09:00:00.000Z',
      items: [
        {
          id: 'r',
          firm: '元大投顧',
          target: 1200,
          targetType: 'price-target',
          publishedAt: '2026/04/12',
        },
      ],
    }
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    try {
      const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => accepted })
      const readAcceptedAnalystImpl = vi.fn().mockResolvedValue(accepted)
      const writeSnapshot = vi.fn()
      const { collectTargetPriceSnapshots } =
        await import('../../api/cron/collect-target-prices.js')

      await collectTargetPriceSnapshots({
        trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
        fetchImpl,
        readAcceptedAnalystImpl,
        writeSnapshot,
        pauseMs: 0,
        now: () => 0,
        overallDeadlineMs: 100_000, // remaining budget = 100s (below the 200s per-call cap)
        postFetchReserveMs: 60_000, // reserve = 60s → clamp must be 100s − 60s = 40s
        logger: { info() {}, warn() {}, error() {} },
      })

      // min(200_000 cap, 100_000 remaining − 60_000 reserve) = 40_000. Reverting to `remainingBudget` → 100_000.
      expect(timeoutSpy).toHaveBeenCalledWith(40_000)
    } finally {
      timeoutSpy.mockRestore()
    }
  })

  it('F7: ENFORCES the post-fetch budget — a target write that outruns the remaining budget FAILS (not a late success), so the collector returns before the systemd ceiling', async () => {
    // Codex F7 re-review: clamping only the fetch is not enough — a slow/contended CAS re-read+save (which
    // @google-cloud/storage does not cap to a small per-op timeout) could push the WHOLE run past 300s even though
    // the fetch was clamped. raceDeadline must abandon such a write and count it FAILED.
    const accepted = {
      fetchedAt: '2026-04-12T09:00:00.000Z',
      items: [
        {
          id: 'r',
          firm: '元大投顧',
          target: 1200,
          targetType: 'price-target',
          publishedAt: '2026/04/12',
        },
      ],
    }
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => accepted })
    const readAcceptedAnalystImpl = vi.fn().mockResolvedValue(accepted)
    // A write that never settles: simulates a stalled GCS request / a CAS retrying against sustained contention.
    const writeSnapshot = vi.fn().mockImplementation(() => new Promise(() => {}))
    // Deterministic watchdog: schedule the budget guard on the microtask queue. An already-resolved op (the
    // re-read) wins the race before the guard's rejection is adopted; only the never-settling write loses to it.
    const setTimeoutFn = (cb) => {
      queueMicrotask(cb)
      return 1
    }
    const { collectTargetPriceSnapshots } = await import('../../api/cron/collect-target-prices.js')

    const summary = await collectTargetPriceSnapshots({
      trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
      fetchImpl,
      readAcceptedAnalystImpl,
      writeSnapshot,
      pauseMs: 0,
      now: () => 0,
      overallDeadlineMs: 270_000,
      postFetchReserveMs: 60_000,
      setTimeoutFn,
      logger: { info() {}, warn() {}, error() {} },
    })

    expect(writeSnapshot).toHaveBeenCalledTimes(1) // it DID start the write
    expect(summary.failed).toBe(1) // but the budget-bounded write was abandoned → FAILURE, never a late success
    expect(summary.succeeded).toBe(0)
  })

  it('F7: ENFORCES the post-fetch budget on the accepted RE-READ too — a stalled re-read is abandoned → FAILED, never reaching the write', async () => {
    // Coverage tooth for the re-read call site (Codex pass-3): the write-enforcement test above does not exercise
    // the re-read wrap, so reverting it to a raw `await` would stay green. A never-settling re-read must be
    // abandoned and counted FAILED so the collector returns before the deadline rather than blocking on GCS.
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ fetchedAt: '2026-04-12T09:00:00.000Z', items: [] }),
    })
    const readAcceptedAnalystImpl = vi.fn().mockImplementation(() => new Promise(() => {})) // stalled GCS re-read
    const writeSnapshot = vi.fn()
    const setTimeoutFn = (cb) => {
      queueMicrotask(cb)
      return 1
    }
    const { collectTargetPriceSnapshots } = await import('../../api/cron/collect-target-prices.js')

    const summary = await collectTargetPriceSnapshots({
      trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
      fetchImpl,
      readAcceptedAnalystImpl,
      writeSnapshot,
      pauseMs: 0,
      now: () => 0,
      overallDeadlineMs: 270_000,
      postFetchReserveMs: 60_000,
      setTimeoutFn,
      logger: { info() {}, warn() {}, error() {} },
    })

    expect(readAcceptedAnalystImpl).toHaveBeenCalledTimes(1)
    expect(summary.processed).toBe(1)
    expect(summary.failed).toBe(1)
    expect(summary.succeeded).toBe(0)
    expect(writeSnapshot).not.toHaveBeenCalled() // abandoned re-read never reaches the write
  })

  it('handler wires the SUCCESS marker through the bounded helper — a stalled marker write still returns 200', async () => {
    // Coverage tooth (Codex pass-3): prove the handler's success-path writeMarkerBounded call is real. A
    // never-settling last-success write must be abandoned so the invocation returns under systemd's ceiling.
    const payload = {
      fetchedAt: '2026-04-12T09:30:00.000Z',
      totalFound: 1,
      newCount: 1,
      items: [
        {
          id: 'r1',
          firm: '元大投顧',
          target: 1200,
          targetType: 'price-target',
          publishedAt: '2026/04/12',
        },
      ],
    }
    mockTrackedStocksAndAnalystResponses([{ code: '2330', name: '台積電', type: '股票' }], () =>
      Promise.resolve({ ok: true, json: async () => payload })
    )
    useGcsSnapshotStores()
    gcs.seed('jcv-test-public', 'analyst-reports/2330.json', payload)
    put.mockImplementation((key) =>
      String(key).startsWith('last-success-') ? new Promise(() => {}) : Promise.resolve(undefined)
    )

    const { default: handler } = await import('../../api/cron/collect-target-prices.js')
    const res = createMockResponse()
    const pending = handler(createCronRequest(), res)

    const targetWrites = () =>
      gcs.gcsWriteIfGeneration.mock.calls.filter(([, key]) =>
        String(key).startsWith('target-prices/')
      )
    await vi.waitFor(() => {
      expect(targetWrites()).toHaveLength(1)
    })
    await vi.advanceTimersByTimeAsync(296_000) // past HANDLER_DEADLINE_MS → abandon the stalled marker

    await pending
    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({ succeeded: 1, failed: 0 })
  })

  it('handler wires the SUMMARY-FAILURE marker through the bounded helper — a stalled marker write still returns 500', async () => {
    mockTrackedStocksAndAnalystResponses([{ code: '2330', name: '台積電', type: '股票' }], () =>
      Promise.resolve({ ok: false, status: 504, json: async () => ({ detail: 'analyst timeout' }) })
    )
    put.mockImplementation((key) =>
      String(key).startsWith('last-success-') ? new Promise(() => {}) : Promise.resolve(undefined)
    )

    const { default: handler } = await import('../../api/cron/collect-target-prices.js')
    const res = createMockResponse()
    const pending = handler(createCronRequest(), res)

    await vi.advanceTimersByTimeAsync(296_000)
    await pending

    expect(res.statusCode).toBe(500)
    // D-#136: total-outage path (0/N succeeded) — error message reports the succeeded
    // count rather than the failed count.
    expect(res.payload).toMatchObject({
      failed: 1,
      succeeded: 0,
      status: 'failed',
      error: expect.stringContaining('0/1 stock refreshes succeeded'),
    })
  })

  it('handler wires the OUTER-CATCH marker through the bounded helper — a stalled marker write still returns 500', async () => {
    // Force the handler's outer try to throw (tracked-stocks load fails) so the catch-block marker runs.
    list.mockRejectedValue(new Error('blob list unavailable'))
    put.mockImplementation((key) =>
      String(key).startsWith('last-success-') ? new Promise(() => {}) : Promise.resolve(undefined)
    )

    const { default: handler } = await import('../../api/cron/collect-target-prices.js')
    const res = createMockResponse()
    const pending = handler(createCronRequest(), res)

    await vi.advanceTimersByTimeAsync(296_000)
    await pending

    expect(res.statusCode).toBe(500)
  })

  describe('raceDeadline (post-fetch budget enforcement primitive)', () => {
    it('abandons (rejects) a promise that outruns its budget', async () => {
      const { raceDeadline } = await import('../../api/cron/collect-target-prices.js')
      const setTimeoutFn = (cb) => {
        queueMicrotask(cb)
        return 1
      }
      const clearTimeoutFn = vi.fn()
      await expect(
        raceDeadline(new Promise(() => {}), 50, 'stalled op', { setTimeoutFn, clearTimeoutFn })
      ).rejects.toThrow(/deadline budget/)
      expect(clearTimeoutFn).toHaveBeenCalled() // watchdog is always cleared
    })

    it('resolves with the promise value when it beats the budget', async () => {
      const { raceDeadline } = await import('../../api/cron/collect-target-prices.js')
      const setTimeoutFn = (cb) => setTimeout(cb, 10_000) // long enough never to fire in-test
      await expect(
        raceDeadline(Promise.resolve('ok'), 10_000, 'fast op', {
          setTimeoutFn,
          clearTimeoutFn: clearTimeout,
        })
      ).resolves.toBe('ok')
    })
  })

  describe('writeMarkerBounded (handler marker cannot hang past the systemd ceiling)', () => {
    it('abandons a stalled marker write, logs, and does NOT throw (so the handler still returns)', async () => {
      const { writeMarkerBounded } = await import('../../api/cron/collect-target-prices.js')
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const setTimeoutFn = (cb) => {
        queueMicrotask(cb)
        return 1
      }
      try {
        // A never-settling marker write. If the bound were removed the handler would hang past 300s; the try/catch
        // must swallow the timeout so the invocation returns cleanly.
        await writeMarkerBounded(() => new Promise(() => {}), 50, 'success marker', {
          setTimeoutFn,
          clearTimeoutFn: () => {},
        })
        expect(errSpy).toHaveBeenCalledWith(
          expect.stringContaining('success marker did not complete'),
          expect.anything()
        )
      } finally {
        errSpy.mockRestore()
      }
    })
  })
})
