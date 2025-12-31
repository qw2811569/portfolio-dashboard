// @ts-check
// @vitest-environment node

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  TDCC_LARGE_HOLDER_CACHE_KEY,
  readTdccLargeHolderCacheWithMeta,
  writeTdccLargeHolderCache,
} from '../../api/_lib/tdcc-cache-store.js'
import {
  createTdccLiveFetchBudget,
  getTdccHoldingRowsForStock,
  getTdccRowsCacheMeta,
  getTdccSnapshotCached,
  resetTdccLiveFetchGuardsForTest,
} from '../../src/lib/dataAdapters/tdccLargeHolderAdapter.js'
import { createGcsError, createGcsMock } from '../api/_lib/helpers/gcs-mock.js'

const GCS_POLICY = {
  primary: 'gcs',
  shadowRead: false,
  shadowWrite: false,
}

const BUCKET = 'unit-test-tdcc-cache'
const GCS_KEY = `tdcc-large-holder/${TDCC_LARGE_HOLDER_CACHE_KEY}`

let tempRoots = []
let previousBucket
let previousDataDir

function createLogger() {
  return {
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    metric: vi.fn(),
  }
}

function row({ asOf = '2026-06-05', stockId = '2330', pctOfDeposit = 61.68 } = {}) {
  return {
    asOf,
    stockId,
    level: 15,
    people: 1,
    shares: 1000,
    pctOfDeposit,
  }
}

function cachePayload(rows, fetchedAt = '2026-06-08T00:00:00.000Z') {
  return {
    schemaVersion: 1,
    updatedAt: fetchedAt,
    fetchedAt,
    lastFetchWeekIso: '2026-W23',
    snapshots: [
      {
        weekIso: '2026-W23',
        asOf: rows[0]?.asOf || null,
        fetchedAt,
        rowCount: rows.length,
        securityCount: new Set(rows.map((item) => item.stockId).filter(Boolean)).size,
        rows,
      },
    ],
  }
}

function storeOptions(gcs, logger, extra = {}) {
  return {
    storagePolicyOverride: GCS_POLICY,
    gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
    gcsWriteImpl: gcs.gcsWriteImpl,
    logger,
    ...extra,
  }
}

function createStoreFns(gcs, logger) {
  return {
    readCacheWithMeta: (extra = {}) =>
      readTdccLargeHolderCacheWithMeta(storeOptions(gcs, logger, extra)),
    writeCache: (payload, extra = {}) =>
      writeTdccLargeHolderCache(payload, storeOptions(gcs, logger, extra)),
  }
}

function metricCalls(logger, name) {
  return logger.metric.mock.calls.filter(([metricName]) => metricName === name)
}

async function createTempDataDir() {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'tdcc-remote-flip-'))
  tempRoots.push(tempRoot)
  return path.join(tempRoot, 'tdcc-cache')
}

describe('tdcc large holder remote flip smoke', () => {
  beforeEach(async () => {
    previousBucket = process.env.GCS_BUCKET_PRIVATE
    previousDataDir = process.env.TDCC_CACHE_DATA_DIR
    process.env.GCS_BUCKET_PRIVATE = BUCKET
    process.env.TDCC_CACHE_DATA_DIR = await createTempDataDir()
    resetTdccLiveFetchGuardsForTest()
  })

  afterEach(async () => {
    resetTdccLiveFetchGuardsForTest()
    if (previousBucket == null) delete process.env.GCS_BUCKET_PRIVATE
    else process.env.GCS_BUCKET_PRIVATE = previousBucket
    if (previousDataDir == null) delete process.env.TDCC_CACHE_DATA_DIR
    else process.env.TDCC_CACHE_DATA_DIR = previousDataDir
    await Promise.all(tempRoots.map((tempRoot) => rm(tempRoot, { recursive: true, force: true })))
    tempRoots = []
    vi.restoreAllMocks()
  })

  it('serves last-good weekly local-cache as degraded on GCS transient without live fetch', async () => {
    const logger = createLogger()
    const gcs = createGcsMock()
    const cachedRows = [row()]
    const payload = cachePayload(cachedRows)
    const fns = createStoreFns(gcs, logger)
    gcs.setObject(BUCKET, GCS_KEY, payload, { generation: '7' })

    await expect(fns.readCacheWithMeta()).resolves.toMatchObject({
      payload,
      meta: { source: 'remote', degraded: false, remoteGeneration: '7' },
    })
    gcs.setReadError(BUCKET, GCS_KEY, createGcsError('transient'))
    const fetchSnapshot = vi.fn(async () => [row({ asOf: '2026-06-12', pctOfDeposit: 62 })])

    const rows = await getTdccSnapshotCached({
      now: new Date('2026-06-13T12:00:00+08:00'),
      ...fns,
      fetchSnapshot,
      logger,
    })

    expect(rows).toEqual(cachedRows)
    expect(fetchSnapshot).not.toHaveBeenCalled()
    expect(getTdccRowsCacheMeta(rows)).toMatchObject({
      source: 'local-cache',
      degraded: true,
      degradedReason: 'transient',
      freshness: {
        action: 'serve',
        status: 'stale',
        asOf: '2026-06-05',
      },
    })
  })

  it('allows true clean miss to live fetch once, dedupes concurrent calls, and writes cache', async () => {
    const logger = createLogger()
    const gcs = createGcsMock()
    const fns = createStoreFns(gcs, logger)
    const liveRows = [row({ asOf: '2026-06-12', pctOfDeposit: 62 })]
    let resolveFetch
    const fetchSnapshot = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        })
    )

    const first = getTdccSnapshotCached({
      now: new Date('2026-06-16T09:00:00+08:00'),
      ...fns,
      fetchSnapshot,
      logger,
      liveFetchBudget: createTdccLiveFetchBudget(),
    })
    const second = getTdccSnapshotCached({
      now: new Date('2026-06-16T09:00:00+08:00'),
      ...fns,
      fetchSnapshot,
      logger,
      liveFetchBudget: createTdccLiveFetchBudget(),
    })

    await vi.waitFor(() => expect(fetchSnapshot).toHaveBeenCalledTimes(1))
    resolveFetch(liveRows)
    await expect(Promise.all([first, second])).resolves.toEqual([liveRows, liveRows])
    expect(gcs.gcsWriteImpl).toHaveBeenCalledTimes(1)
    expect(metricCalls(logger, 'tdcc_live_fetch_count')).toHaveLength(1)

    const stored = await fns.readCacheWithMeta()
    expect(stored.payload?.snapshots?.[0]?.rows).toEqual(liveRows)
    expect(stored.meta).toMatchObject({ source: 'remote', degraded: false })
  })

  it('fails closed on live fetch failure, increments error metric, and does not retry within rate window', async () => {
    const logger = createLogger()
    const gcs = createGcsMock()
    const fns = createStoreFns(gcs, logger)
    const fetchSnapshot = vi.fn(async () => {
      throw new Error('TDCC unavailable')
    })

    await expect(
      getTdccSnapshotCached({
        now: new Date('2026-06-16T09:00:00+08:00'),
        ...fns,
        fetchSnapshot,
        logger,
      })
    ).resolves.toBeNull()
    await expect(
      getTdccSnapshotCached({
        now: new Date('2026-06-16T09:01:00+08:00'),
        ...fns,
        fetchSnapshot,
        logger,
      })
    ).resolves.toBeNull()

    expect(fetchSnapshot).toHaveBeenCalledTimes(1)
    expect(metricCalls(logger, 'tdcc_live_fetch_count')).toHaveLength(1)
    expect(metricCalls(logger, 'tdcc_live_fetch_error_count')).toHaveLength(1)
  })

  it('rate-limits a second clean-miss live fetch within ten minutes', async () => {
    const logger = createLogger()
    const gcs = createGcsMock()
    const fns = createStoreFns(gcs, logger)
    const fetchSnapshot = vi.fn(async () => [row({ asOf: '2026-06-12', pctOfDeposit: 62 })])
    const writeCache = vi.fn(async () => ({ ok: true }))

    await expect(
      getTdccSnapshotCached({
        now: new Date('2026-06-16T09:00:00+08:00'),
        readCacheWithMeta: fns.readCacheWithMeta,
        writeCache,
        fetchSnapshot,
        logger,
      })
    ).resolves.toHaveLength(1)
    await expect(
      getTdccSnapshotCached({
        now: new Date('2026-06-16T09:05:00+08:00'),
        readCacheWithMeta: fns.readCacheWithMeta,
        writeCache,
        fetchSnapshot,
        logger,
      })
    ).resolves.toBeNull()

    expect(fetchSnapshot).toHaveBeenCalledTimes(1)
    expect(writeCache).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith(
      '[tdcc-large-holder] live fetch rate-limited',
      expect.objectContaining({ readStatus: 'clean-miss' })
    )
  })

  it('fails closed before live fetch when request budget is exhausted', async () => {
    const logger = createLogger()
    const gcs = createGcsMock()
    const fns = createStoreFns(gcs, logger)
    const budget = createTdccLiveFetchBudget(1)
    budget.used = 1
    const fetchSnapshot = vi.fn(async () => [row({ asOf: '2026-06-12', pctOfDeposit: 62 })])

    await expect(
      getTdccSnapshotCached({
        now: new Date('2026-06-16T09:00:00+08:00'),
        ...fns,
        fetchSnapshot,
        logger,
        liveFetchBudget: budget,
      })
    ).resolves.toBeNull()

    expect(fetchSnapshot).not.toHaveBeenCalled()
    expect(metricCalls(logger, 'tdcc_live_fetch_count')).toHaveLength(0)
    expect(logger.warn).toHaveBeenCalledWith(
      '[tdcc-large-holder] live fetch budget exhausted',
      expect.objectContaining({ limit: 1, used: 1, readStatus: 'clean-miss' })
    )
  })

  it('routes over-window degraded last-good through the live-fetch guard (budget available → fetches once)', async () => {
    const logger = createLogger()
    const gcs = createGcsMock()
    // Last-good is far past the weekly serve window (asOf 2026-05-01 vs now 2026-06-16 ≈ 46d > 14d).
    const staleRows = [row({ asOf: '2026-05-01', pctOfDeposit: 55 })]
    const payload = cachePayload(staleRows, '2026-05-01T00:00:00.000Z')
    const fns = createStoreFns(gcs, logger)
    gcs.setObject(BUCKET, GCS_KEY, payload, { generation: '4' })
    await fns.readCacheWithMeta() // promote over-window snapshot to local last-good
    gcs.setReadError(BUCKET, GCS_KEY, createGcsError('transient'))

    const liveRows = [row({ asOf: '2026-06-12', pctOfDeposit: 62 })]
    const fetchSnapshot = vi.fn(async () => liveRows)
    const writeCache = vi.fn(async () => ({ ok: true }))

    const rows = await getTdccSnapshotCached({
      now: new Date('2026-06-16T09:00:00+08:00'),
      readCacheWithMeta: fns.readCacheWithMeta,
      writeCache,
      fetchSnapshot,
      logger,
      liveFetchBudget: createTdccLiveFetchBudget(),
    })

    // resolveLastGoodRows rejects (too old) → falls through to the guarded live fetch.
    expect(fetchSnapshot).toHaveBeenCalledTimes(1)
    expect(rows).toEqual(liveRows)
    const countCalls = metricCalls(logger, 'tdcc_live_fetch_count')
    expect(countCalls).toHaveLength(1)
    expect(countCalls[0][2]).toMatchObject({
      readStatus: 'degraded',
      degraded: true,
      degradedReason: 'transient',
    })
  })

  it('blocks the over-window degraded live fetch when the budget is exhausted (same guard as clean miss)', async () => {
    const logger = createLogger()
    const gcs = createGcsMock()
    const staleRows = [row({ asOf: '2026-05-01', pctOfDeposit: 55 })]
    const payload = cachePayload(staleRows, '2026-05-01T00:00:00.000Z')
    const fns = createStoreFns(gcs, logger)
    gcs.setObject(BUCKET, GCS_KEY, payload, { generation: '4' })
    await fns.readCacheWithMeta()
    gcs.setReadError(BUCKET, GCS_KEY, createGcsError('transient'))

    const budget = createTdccLiveFetchBudget(1)
    budget.used = 1 // exhausted
    const fetchSnapshot = vi.fn(async () => [row({ asOf: '2026-06-12', pctOfDeposit: 62 })])
    const writeCache = vi.fn(async () => ({ ok: true }))

    const result = await getTdccSnapshotCached({
      now: new Date('2026-06-16T09:00:00+08:00'),
      readCacheWithMeta: fns.readCacheWithMeta,
      writeCache,
      fetchSnapshot,
      logger,
      liveFetchBudget: budget,
    })

    // Over-window degraded last-good rejected → guard gates the fetch → fail-closed null.
    expect(fetchSnapshot).not.toHaveBeenCalled()
    expect(result).toBeNull()
    // readStatus 'degraded' on the warn proves the block happened on the degraded path,
    // not the clean-miss path — i.e. over-window degraded shares the same guard.
    expect(logger.warn).toHaveBeenCalledWith(
      '[tdcc-large-holder] live fetch budget exhausted',
      expect.objectContaining({ readStatus: 'degraded' })
    )
  })

  it('serves degraded last-good through readWithMeta on the getTdccHoldingRowsForStock second read', async () => {
    const logger = createLogger()
    const gcs = createGcsMock()
    const cachedRows = [row({ asOf: '2026-06-05', stockId: '2330', pctOfDeposit: 61.68 })]
    const payload = cachePayload(cachedRows)
    gcs.setObject(BUCKET, GCS_KEY, payload, { generation: '9' })
    const readSpy = vi.fn((extra = {}) =>
      readTdccLargeHolderCacheWithMeta(storeOptions(gcs, logger, extra))
    )
    await readSpy() // promote last-good to local
    gcs.setReadError(BUCKET, GCS_KEY, createGcsError('transient'))
    const fetchSnapshot = vi.fn(async () => [row({ asOf: '2026-06-12', pctOfDeposit: 70 })])

    const result = await getTdccHoldingRowsForStock('2330', {
      now: new Date('2026-06-13T12:00:00+08:00'),
      readCacheWithMeta: readSpy,
      writeCache: (payloadArg, extra = {}) =>
        writeTdccLargeHolderCache(payloadArg, storeOptions(gcs, logger, extra)),
      fetchSnapshot,
      logger,
    })

    // readSpy is hit twice — once inside getTdccSnapshotCached, once on the per-stock
    // second read — proving the second cache read also goes through readWithMeta and is
    // NOT a plain readCache bypass. transient → degraded last-good, never live-fetched.
    expect(fetchSnapshot).not.toHaveBeenCalled()
    expect(readSpy.mock.calls.length - 1).toBeGreaterThanOrEqual(2) // minus the promote read
    expect(Array.isArray(result)).toBe(true)
    expect(result.length).toBeGreaterThan(0)
    expect(result.every((r) => String(r.stock_id ?? r.stockId) === '2330')).toBe(true)
  })

  it('emits live-fetch metrics with read-context field values', async () => {
    const logger = createLogger()
    const gcs = createGcsMock()
    const fns = createStoreFns(gcs, logger)
    const fetchSnapshot = vi.fn(async () => {
      throw new Error('TDCC down')
    })

    await expect(
      getTdccSnapshotCached({
        now: new Date('2026-06-16T09:00:00+08:00'),
        ...fns,
        fetchSnapshot,
        logger,
        liveFetchBudget: createTdccLiveFetchBudget(),
      })
    ).resolves.toBeNull()

    const countCalls = metricCalls(logger, 'tdcc_live_fetch_count')
    const errorCalls = metricCalls(logger, 'tdcc_live_fetch_error_count')
    expect(countCalls).toHaveLength(1)
    expect(errorCalls).toHaveLength(1)
    // Clean-miss read context carried into both metrics.
    expect(countCalls[0][2]).toMatchObject({ readStatus: 'clean-miss', degraded: false })
    expect(errorCalls[0][2]).toMatchObject({ readStatus: 'clean-miss', degraded: false })
  })

  it('documents the per-process guard boundary: a fresh process gets a fresh live-fetch allowance', async () => {
    const logger = createLogger()
    const gcs = createGcsMock()
    const fns = createStoreFns(gcs, logger)
    const fetchSnapshot = vi.fn(async () => [row({ asOf: '2026-06-12', pctOfDeposit: 62 })])
    // No-op writeCache so the second call stays a genuine clean miss (a real write would
    // make it a cache hit and never reach the rate-limit guard — see the rate-limit test).
    const writeCache = vi.fn(async () => ({ ok: true }))
    const call = (iso) =>
      getTdccSnapshotCached({
        now: new Date(iso),
        readCacheWithMeta: fns.readCacheWithMeta,
        writeCache,
        fetchSnapshot,
        logger,
      })

    // Process A: first clean-miss fetches, a second within the 10-min window is rate-limited.
    await expect(call('2026-06-16T09:00:00+08:00')).resolves.toHaveLength(1)
    await expect(call('2026-06-16T09:05:00+08:00')).resolves.toBeNull()
    expect(fetchSnapshot).toHaveBeenCalledTimes(1)

    // Fresh process (separate serverless/PM2 worker) — guards reset → its own allowance.
    // This is the known cross-process fan-out limitation: the rate-limit is per-process,
    // so worst-case global rate is N × (1 / 10min). See module-level KNOWN LIMITATION note.
    resetTdccLiveFetchGuardsForTest()
    await expect(call('2026-06-16T09:05:00+08:00')).resolves.toHaveLength(1)
    expect(fetchSnapshot).toHaveBeenCalledTimes(2)
  })
})
