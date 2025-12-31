import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { cleanup as cleanupDom, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KpiCards } from '../../src/components/overview/KpiCards.jsx'

const { list, put, get, head, del } = vi.hoisted(() => ({
  list: vi.fn(),
  put: vi.fn(),
  get: vi.fn(),
  head: vi.fn(),
  del: vi.fn(),
}))

const gcs = vi.hoisted(() => {
  const objects = new Map()
  let nextGeneration = 1

  function objectId(bucketName, key) {
    return `${bucketName}/${key}`
  }

  function reset() {
    objects.clear()
    nextGeneration = 1
    gcsRead.mockReset()
    gcsRead.mockImplementation(async (bucketName, key) => {
      const object = objects.get(objectId(bucketName, key))
      if (!object) return null
      return {
        body: Buffer.from(object.body),
        contentType: object.contentType,
        generation: object.generation,
      }
    })
    gcsReadWithVersion.mockReset()
    gcsReadWithVersion.mockImplementation(gcsRead)
    gcsWrite.mockReset()
    gcsWrite.mockImplementation(async (bucketName, key, body, opts = {}) => {
      const generation = String(nextGeneration)
      nextGeneration += 1
      objects.set(objectId(bucketName, key), {
        body: Buffer.from(String(body)),
        contentType: opts.contentType || 'application/json',
        generation,
        updatedAt: new Date().toISOString(),
      })
      return {
        bucketName,
        key,
        generation,
        contentType: opts.contentType || 'application/json',
        cacheControl: opts.cacheControl || null,
      }
    })
    gcsWriteIfGeneration.mockReset()
    gcsWriteIfGeneration.mockImplementation(gcsWrite)
    gcsListPrefix.mockReset()
    gcsListPrefix.mockImplementation(async (bucketName, prefix = '') => {
      const bucketPrefix = `${bucketName}/`
      const items = Array.from(objects.entries())
        .map(([id, object]) => {
          if (!id.startsWith(bucketPrefix)) return null
          const key = id.slice(bucketPrefix.length)
          if (!key.startsWith(prefix)) return null
          return {
            key,
            pathname: key,
            uploadedAt: object.updatedAt,
            sizeBytes: object.body.length,
            contentType: object.contentType,
          }
        })
        .filter(Boolean)
        .sort((left, right) => left.key.localeCompare(right.key))
      return { items, cursor: null }
    })
    gcsDeleteMany.mockReset()
    gcsDeleteMany.mockResolvedValue({ deletedKeys: [], missingKeys: [], failedKeys: [] })
  }

  function createTransientError(message = 'service unavailable') {
    const error = new Error(message)
    error.code = 503
    error.status = 503
    return error
  }

  const gcsDeleteMany = vi.fn()
  const gcsListPrefix = vi.fn()
  const gcsRead = vi.fn()
  const gcsReadWithVersion = vi.fn()
  const gcsWrite = vi.fn()
  const gcsWriteIfGeneration = vi.fn()

  reset()

  return {
    createTransientError,
    gcsDeleteMany,
    gcsListPrefix,
    gcsRead,
    gcsReadWithVersion,
    gcsWrite,
    gcsWriteIfGeneration,
    objects,
    reset,
  }
})

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobList: list,
  blobPut: put,
  blobGet: get,
  blobHead: head,
  blobDel: del,
}))

vi.mock('../../api/_lib/cron-lock.js', async (importOriginal) => ({
  ...(await importOriginal()),
  withCronLock: async (_name, _options, fn) => fn(),
}))

vi.mock('../../api/_lib/gcs-storage.js', async (importOriginal) => ({
  ...(await importOriginal()),
  gcsDeleteMany: gcs.gcsDeleteMany,
  gcsListPrefix: gcs.gcsListPrefix,
  gcsRead: gcs.gcsRead,
  gcsReadWithVersion: gcs.gcsReadWithVersion,
  gcsWrite: gcs.gcsWrite,
  gcsWriteIfGeneration: gcs.gcsWriteIfGeneration,
}))

const BUCKET = 'portfolio-snapshots-test'
const TEST_CRON_SECRET = 'test-cron-secret'
const originalFetch = global.fetch
const originalEnv = { ...process.env }
let tmpDir = ''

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

function createJsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }
}

function localSnapshotPath(portfolioId, date) {
  return path.join(tmpDir, `portfolios__${portfolioId}__snapshots__${date}.json`)
}

async function seedSnapshot(portfolioId, snapshot, options = {}) {
  const { writePortfolioSnapshot } = await import('../../api/_lib/portfolio-snapshots.js')
  return writePortfolioSnapshot(portfolioId, snapshot, options)
}

function twrUnitNav(unitNav, { seriesId = 'fixture-series' } = {}) {
  return {
    basis: {
      kind: 'twr-unit-nav',
      version: 1,
      currency: 'TWD',
      returnBasis: 'net-total-return',
      flowTimingPolicy: 'actual-valuation',
    },
    calculationVersion: 'portfolio-twr-unitizer-v1',
    seriesId,
    unitNav,
    externalFlowsComplete: true,
    totalEconomicValueComplete: true,
    lineage: {
      source: 'canonical-portfolio-flow-ledger-v1',
      watermark: 'fixture-ledger-v1',
    },
  }
}

async function seedSnapshots(portfolioId, values, startDay = 1) {
  for (const [index, totalValue] of values.entries()) {
    const date = `2026-04-${String(index + startDay).padStart(2, '0')}`
    await seedSnapshot(portfolioId, {
      date,
      totalValue,
      totalCost: 80,
      holdingsCount: 1,
      // Fully-priced by default (matches a real post-fix snapshot) so value-series
      // metrics consume them; MDD's fully-priced guard skips bare/partial days.
      missingPriceCount: 0,
      pricing: {
        primarySource: 'shioaji',
        primaryBasis: 'shioaji-raw',
        asOf: date,
        degraded: false,
        missingCodes: [],
        sourceCounts: { shioaji: 1 },
      },
    })
  }
}

describe('api/_lib/portfolio-snapshots', () => {
  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'portfolio-snapshots-'))
    vi.clearAllMocks()
    vi.resetModules()
    gcs.reset()
    process.env = { ...originalEnv }
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    process.env.GCS_BUCKET_PRIVATE = BUCKET
    process.env.VITEST = '1'
    global.fetch = vi.fn()
  })

  afterEach(async () => {
    global.fetch = originalFetch
    process.env = { ...originalEnv }
    await rm(tmpDir, { recursive: true, force: true })
    tmpDir = ''
  })

  it('writes a dated snapshot through the local hybrid filesystem path', async () => {
    await seedSnapshot('me', {
      date: '2026-04-16',
      totalValue: 1200000,
      totalCost: 1000000,
      holdingsCount: 4,
    })

    expect(put).not.toHaveBeenCalled()
    expect(await readdir(tmpDir)).toEqual(['portfolios__me__snapshots__2026-04-16.json'])
    await expect(readFile(localSnapshotPath('me', '2026-04-16'), 'utf8')).resolves.toContain(
      '"schemaVersion": 1'
    )
  })

  it('upserts the same day snapshot by overwriting the store object', async () => {
    await seedSnapshot('me', {
      date: '2026-04-16',
      totalValue: 100,
      totalCost: 90,
      holdingsCount: 1,
    })
    await seedSnapshot('me', {
      date: '2026-04-16',
      totalValue: 105,
      totalCost: 90,
      holdingsCount: 1,
    })

    const payload = JSON.parse(await readFile(localSnapshotPath('me', '2026-04-16'), 'utf8'))
    expect(payload).toMatchObject({ schemaVersion: 1, totalValue: 105 })
  })

  it('round-trips a nested key with an underscore portfolio id through list()', async () => {
    const portfolioId = 'owner_me'
    await seedSnapshot(portfolioId, {
      date: '2026-04-16',
      totalValue: 100,
      totalCost: 90,
      holdingsCount: 1,
    })

    const { listPortfolioSnapshotKeys } =
      await import('../../api/_lib/portfolio-snapshots-store.js')
    await expect(listPortfolioSnapshotKeys(portfolioId)).resolves.toEqual([
      'portfolios/owner_me/snapshots/2026-04-16.json',
    ])
  })

  it('guards portfolio ids that cannot round-trip through flat local snapshot keys', async () => {
    const { getPortfolioSnapshotKey } = await import('../../api/_lib/portfolio-snapshots-store.js')

    expect(getPortfolioSnapshotKey('me', '2026-04-16')).toBe(
      'portfolios/me/snapshots/2026-04-16.json'
    )
    expect(getPortfolioSnapshotKey('9990', '2026-04-16')).toBe(
      'portfolios/9990/snapshots/2026-04-16.json'
    )
    expect(getPortfolioSnapshotKey('p-mo4wqz7g', '2026-04-16')).toBe(
      'portfolios/p-mo4wqz7g/snapshots/2026-04-16.json'
    )
    expect(() => getPortfolioSnapshotKey('my__pf', '2026-04-16')).toThrow(
      /cannot contain "__" or end with "_"/
    )
    expect(() => getPortfolioSnapshotKey('x_', '2026-04-16')).toThrow(
      /cannot contain "__" or end with "_"/
    )
  })

  it('uses full remote keys for GCS write/list/read while local keys stay flat', async () => {
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'gcs'
    await seedSnapshot('me', {
      date: '2026-04-16',
      totalValue: 120,
      totalCost: 90,
      holdingsCount: 1,
    })

    expect(gcs.gcsWrite).toHaveBeenCalledWith(
      BUCKET,
      'portfolios/me/snapshots/2026-04-16.json',
      expect.any(String),
      expect.objectContaining({
        contentType: 'application/json',
        cacheControl: 'no-store',
      })
    )

    const { readPortfolioSnapshots } = await import('../../api/_lib/portfolio-snapshots.js')
    await expect(
      readPortfolioSnapshots('me', { fromDate: '2026-04-16', toDate: '2026-04-16' })
    ).resolves.toEqual([expect.objectContaining({ date: '2026-04-16', totalValue: 120 })])
  })

  it('defaults portfolio snapshots to primary GCS when the env primary is missing', async () => {
    delete process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS
    const { portfolioSnapshotsStore } = await import('../../api/_lib/portfolio-snapshots-store.js')

    expect(portfolioSnapshotsStore.resolveStoragePolicy()).toMatchObject({
      primary: 'gcs',
      shadowRead: false,
      shadowWrite: false,
    })

    await seedSnapshot('me', {
      date: '2026-04-16',
      totalValue: 100,
      totalCost: 90,
      holdingsCount: 1,
    })
    expect(gcs.gcsWrite).toHaveBeenCalledWith(
      BUCKET,
      'portfolios/me/snapshots/2026-04-16.json',
      expect.any(String),
      expect.any(Object)
    )
  })

  it('normalizes legacy snapshots without schemaVersion on read', async () => {
    await writeFile(
      localSnapshotPath('me', '2026-04-10'),
      JSON.stringify({
        date: '2026-04-10',
        totalValue: 100,
        totalCost: 80,
        holdingsCount: 1,
      })
    )

    const { readPortfolioSnapshots } = await import('../../api/_lib/portfolio-snapshots.js')
    const snapshots = await readPortfolioSnapshots('me', {
      fromDate: '2026-04-10',
      toDate: '2026-04-10',
    })

    expect(snapshots).toEqual([expect.objectContaining({ schemaVersion: 1, date: '2026-04-10' })])
  })

  it('normalizes schemaVersion drift and auxiliary numeric strings on write', async () => {
    await seedSnapshot('me', {
      schemaVersion: 'drifted',
      date: '2026-04-16',
      totalValue: '100',
      totalCost: '90',
      holdingsCount: '2.8',
    })

    const payload = JSON.parse(await readFile(localSnapshotPath('me', '2026-04-16'), 'utf8'))
    expect(payload).toMatchObject({
      schemaVersion: 1,
      date: '2026-04-16',
      totalValue: 100,
      totalCost: 90,
      holdingsCount: 2,
    })
  })

  it('preserves a null totalCost as null (not a fabricated 0) while still admitting the snapshot', async () => {
    // B7-e: unlike totalValue, a missing totalCost must NOT reject the snapshot — the MDD/z-score
    // value-series never reads cost, so a null cost is preserved as an honest "unknown", not a fake 0.
    const { normalizePortfolioSnapshot } = await import('../../api/_lib/portfolio-snapshots.js')

    expect(
      normalizePortfolioSnapshot({
        date: '2026-04-16',
        totalValue: 100,
        totalCost: null,
        holdingsCount: 1,
      })
    ).toMatchObject({ totalValue: 100, totalCost: null, holdingsCount: 1 })
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['NaN', Number.NaN],
    ['non-numeric', 'bad-number'],
    ['negative', -1],
    // Qwen QA: Number.isFinite must also reject the infinities so an overflow/serialization
    // artifact can never seed an infinite peak/trough in the MDD or z-score series.
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['boolean true', true],
  ])('rejects a held snapshot whose totalValue is %s', async (_label, totalValue) => {
    const { normalizePortfolioSnapshot } = await import('../../api/_lib/portfolio-snapshots.js')

    expect(
      normalizePortfolioSnapshot({
        date: '2026-04-16',
        totalValue,
        totalCost: 90,
        holdingsCount: 1,
      })
    ).toBeNull()
  })

  it('rejects an invalid held snapshot at the write boundary', async () => {
    await expect(
      seedSnapshot('me', {
        date: '2026-04-16',
        totalValue: null,
        totalCost: 90,
        holdingsCount: 1,
      })
    ).rejects.toMatchObject({ code: 'INVALID_PORTFOLIO_SNAPSHOT' })

    await expect(readFile(localSnapshotPath('me', '2026-04-16'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('rejects an invalid total when holdingsCount is missing instead of inferring empty', async () => {
    const { normalizePortfolioSnapshot } = await import('../../api/_lib/portfolio-snapshots.js')

    expect(
      normalizePortfolioSnapshot({
        date: '2026-04-16',
        totalValue: null,
        totalCost: 90,
        trackedStocks: ['2330'],
      })
    ).toBeNull()
  })

  it('admits an explicit empty snapshot and preserves B6a degraded pricing provenance', async () => {
    const { normalizePortfolioSnapshot } = await import('../../api/_lib/portfolio-snapshots.js')

    expect(
      normalizePortfolioSnapshot({
        date: '2026-04-16',
        totalValue: 0,
        totalCost: 0,
        holdingsCount: 0,
      })
    ).toMatchObject({ totalValue: 0, holdingsCount: 0 })

    expect(
      normalizePortfolioSnapshot({
        date: '2026-04-17',
        totalValue: 0,
        totalCost: 90,
        holdingsCount: 1,
        pricedCount: 0,
        missingPriceCount: 1,
        pricing: {
          asOf: '2026-04-17',
          degraded: true,
          degradedReason: 'missing-close-prices',
        },
      })
    ).toMatchObject({
      totalValue: 0,
      holdingsCount: 1,
      missingPriceCount: 1,
      pricing: { degraded: true },
    })
  })

  it('preserves a legacy numeric-string totalValue instead of rejecting it', async () => {
    // The 32 legacy snapshots (2026-06-15..07-16) persisted totalValue as a JSON string.
    // toFiniteNumberOrNull must coerce a well-formed numeric string so real history is not
    // dropped — only structurally broken values are rejected.
    const { normalizePortfolioSnapshot } = await import('../../api/_lib/portfolio-snapshots.js')

    expect(
      normalizePortfolioSnapshot({
        date: '2026-04-16',
        totalValue: '93926',
        totalCost: '90000',
        holdingsCount: 5,
      })
    ).toMatchObject({ totalValue: 93926, holdingsCount: 5 })
  })

  it('intentionally admits a genuinely zero-value held book (not a fabricated collapse)', async () => {
    // Qwen QA (held-but-zero): a held book whose positions are all honestly priced at 0
    // ({ holdingsCount>0, totalValue:0, missingPriceCount:0, pricing.degraded:false }) is a REAL
    // observation, not a missing-price collapse. Admission is count-independent by design, so it
    // is admitted; downstream MDD treats it as a legitimate zero_peak rather than a fake crash.
    // This test documents that the admission is deliberate, distinguishing it from the corrupt
    // null/NaN totalValue path this PR rejects.
    const { normalizePortfolioSnapshot } = await import('../../api/_lib/portfolio-snapshots.js')

    expect(
      normalizePortfolioSnapshot({
        date: '2026-04-16',
        totalValue: 0,
        totalCost: 300,
        holdingsCount: 3,
        pricedCount: 3,
        missingPriceCount: 0,
        pricing: { asOf: '2026-04-16', degraded: false },
      })
    ).toMatchObject({
      totalValue: 0,
      holdingsCount: 3,
      missingPriceCount: 0,
    })
  })

  it('throws on corrupt snapshot payloads without an ISO date', async () => {
    const { normalizePortfolioSnapshot } = await import('../../api/_lib/portfolio-snapshots.js')

    expect(() =>
      normalizePortfolioSnapshot({
        schemaVersion: 1,
        totalValue: 100,
        totalCost: 90,
        holdingsCount: 1,
      })
    ).toThrow('snapshot.date must be YYYY-MM-DD')
  })

  it('reads a snapshot range and forward-fills missing dates', async () => {
    await seedSnapshot('me', {
      date: '2026-04-10',
      totalValue: 100,
      totalCost: 80,
      holdingsCount: 1,
    })
    await seedSnapshot('me', {
      date: '2026-04-12',
      totalValue: 110,
      totalCost: 80,
      holdingsCount: 1,
    })

    const { readPortfolioSnapshots } = await import('../../api/_lib/portfolio-snapshots.js')
    const snapshots = await readPortfolioSnapshots('me', {
      fromDate: '2026-04-10',
      toDate: '2026-04-12',
    })

    expect(snapshots).toEqual([
      expect.objectContaining({ date: '2026-04-10', totalValue: 100 }),
      expect.objectContaining({
        date: '2026-04-11',
        totalValue: 100,
        filledFromDate: '2026-04-10',
      }),
      expect.objectContaining({ date: '2026-04-12', totalValue: 110 }),
    ])
  })

  it('seeds forward fill from the last snapshot before fromDate', async () => {
    await seedSnapshot('me', {
      date: '2026-04-09',
      totalValue: 95,
      totalCost: 80,
      holdingsCount: 1,
    })
    await seedSnapshot('me', {
      date: '2026-04-12',
      totalValue: 110,
      totalCost: 80,
      holdingsCount: 1,
    })

    const { readPortfolioSnapshots } = await import('../../api/_lib/portfolio-snapshots.js')
    const snapshots = await readPortfolioSnapshots('me', {
      fromDate: '2026-04-10',
      toDate: '2026-04-12',
    })

    expect(snapshots[0]).toMatchObject({
      date: '2026-04-10',
      totalValue: 95,
      filledFromDate: '2026-04-09',
    })
  })

  it('starts from the first future snapshot when none exists on or before fromDate', async () => {
    await seedSnapshot('me', {
      date: '2026-04-12',
      totalValue: 110,
      totalCost: 80,
      holdingsCount: 1,
    })

    const { readPortfolioSnapshots } = await import('../../api/_lib/portfolio-snapshots.js')
    const snapshots = await readPortfolioSnapshots('me', {
      fromDate: '2026-04-10',
      toDate: '2026-04-14',
    })

    expect(snapshots).toEqual([
      expect.objectContaining({ date: '2026-04-12', totalValue: 110 }),
      expect.objectContaining({
        date: '2026-04-13',
        totalValue: 110,
        filledFromDate: '2026-04-12',
      }),
      expect.objectContaining({
        date: '2026-04-14',
        totalValue: 110,
        filledFromDate: '2026-04-12',
      }),
    ])
  })

  it('returns an empty range when all snapshots are after toDate', async () => {
    await seedSnapshot('me', {
      date: '2026-04-15',
      totalValue: 120,
      totalCost: 80,
      holdingsCount: 1,
    })

    const { readPortfolioSnapshots } = await import('../../api/_lib/portfolio-snapshots.js')
    const snapshots = await readPortfolioSnapshots('me', {
      fromDate: '2026-04-10',
      toDate: '2026-04-14',
    })

    expect(snapshots).toEqual([])
  })

  it('keeps positive legacy history unavailable even when seven priced days exist', async () => {
    await seedSnapshots('me', [100, 120, 90, 95, 130, 125, 140])
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-04-01',
      toDate: '2026-04-07',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
  })

  it('MDD cash-flow contract: calibration does not report a flat half-sale as a 50% loss', async () => {
    // Synthetic calibration from the audit finding:
    // 2026-08-05(Wed) 100k value / 100k cost ->
    // 2026-08-06(Thu)  50k value /  50k cost, then flat.
    // Wealth did not lose 50%; the cost-basis boundary makes generic MDD
    // unprovable from these aggregate snapshots, so the metric must fail closed.
    const rows = [
      ['2026-08-05', 100_000, 100_000],
      ['2026-08-06', 50_000, 50_000],
      ['2026-08-07', 50_000, 50_000],
      ['2026-08-08', 50_000, 50_000],
      ['2026-08-09', 50_000, 50_000],
      ['2026-08-10', 50_000, 50_000],
      ['2026-08-11', 50_000, 50_000],
    ]
    for (const [date, totalValue, totalCost] of rows) {
      await seedSnapshot('me', {
        date,
        totalValue,
        totalCost,
        holdingsCount: 1,
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: { shioaji: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-08-05',
      toDate: '2026-08-11',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
    expect(JSON.stringify(result)).not.toContain('0.5')
  })

  it('MDD cash-flow contract: stable aggregate cost cannot authorize a legacy numeric MDD', async () => {
    // Same-cost replacement + withdrawal: aggregate cost stays 100k while
    // holdings-only value falls 200k -> 100k. Without a flow ledger or unit NAV,
    // the 100k delta cannot be called an investment loss.
    for (let day = 12; day <= 18; day += 1) {
      const date = `2026-08-${String(day).padStart(2, '0')}`
      await seedSnapshot('me', {
        date,
        totalValue: day === 12 ? 200_000 : 100_000,
        totalCost: 100_000,
        holdingsCount: 1,
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: { shioaji: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-08-12',
      toDate: '2026-08-18',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
    expect(JSON.stringify(result)).not.toContain('0.5')
  })

  it('MDD containment: self-asserted unit NAV cannot reopen the numeric path', async () => {
    const rows = [
      ['2026-08-05', 100_000, 100_000],
      ['2026-08-06', 50_000, 50_000],
      ['2026-08-07', 50_000, 50_000],
      ['2026-08-08', 50_000, 50_000],
      ['2026-08-09', 50_000, 50_000],
      ['2026-08-10', 50_000, 50_000],
      ['2026-08-11', 50_000, 50_000],
    ]
    for (const [date, totalValue, totalCost] of rows) {
      await seedSnapshot('me', {
        schemaVersion: 2,
        date,
        totalValue,
        totalCost,
        holdingsCount: 1,
        performance: twrUnitNav(1),
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: { shioaji: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-08-05',
      toDate: '2026-08-11',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
  })

  it('MDD cash-flow contract: does not relabel a 19% linked drawdown as a 10% segment maximum', async () => {
    // Two individually valid seven-day segments each fall 10%. A cash-flow-
    // adjusted wealth index would link them as 0.9 * 0.9 = 0.81 (19% from the
    // original peak), while max(segment MDD) reports only 10%. The generic
    // `最大回撤` label therefore must fail closed across the boundary.
    const values = [
      100_000, 90_000, 90_000, 90_000, 90_000, 90_000, 90_000, 200_000, 180_000, 180_000, 180_000,
      180_000, 180_000, 180_000,
    ]
    for (const [index, totalValue] of values.entries()) {
      const date = new Date(Date.UTC(2026, 9, index + 1)).toISOString().slice(0, 10)
      await seedSnapshot('me', {
        date,
        totalValue,
        totalCost: index < 7 ? 100_000 : 200_000,
        holdingsCount: 1,
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: { shioaji: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-10-01',
      toDate: '2026-10-14',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 14,
      pricedSnapshots: 14,
    })
    expect(result.peak).toBeUndefined()
    expect(result.trough).toBeUndefined()
  })

  it('MDD containment: a hand-authored linked index does not substitute for a producer contract', async () => {
    const values = [
      100_000, 90_000, 90_000, 90_000, 90_000, 90_000, 90_000, 200_000, 180_000, 180_000, 180_000,
      180_000, 180_000, 180_000,
    ]
    const unitNavs = [1, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.81, 0.81, 0.81, 0.81, 0.81, 0.81]
    for (const [index, totalValue] of values.entries()) {
      const date = new Date(Date.UTC(2026, 9, index + 1)).toISOString().slice(0, 10)
      await seedSnapshot('me', {
        schemaVersion: 2,
        date,
        totalValue,
        totalCost: index < 7 ? 100_000 : 200_000,
        holdingsCount: 1,
        performance: twrUnitNav(unitNavs[index]),
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: { shioaji: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-10-01',
      toDate: '2026-10-14',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 14,
      pricedSnapshots: 14,
    })
  })

  it('MDD TWR admission: unknown snapshot schema versions fail closed', async () => {
    for (let day = 1; day <= 7; day += 1) {
      const date = `2026-11-${String(day).padStart(2, '0')}`
      await seedSnapshot('me', {
        schemaVersion: 99,
        date,
        totalValue: 100 + day,
        totalCost: 80,
        holdingsCount: 1,
        performance: twrUnitNav(100 + day),
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: { shioaji: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-11-01',
      toDate: '2026-11-07',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
  })

  it('MDD TWR admission: mixed series IDs cannot be linked as one wealth curve', async () => {
    for (let day = 8; day <= 14; day += 1) {
      const date = `2026-11-${String(day).padStart(2, '0')}`
      await seedSnapshot('me', {
        schemaVersion: 2,
        date,
        totalValue: 100 + day,
        totalCost: 80,
        holdingsCount: 1,
        performance: twrUnitNav(100 + day, {
          seriesId: day < 12 ? 'fixture-series-a' : 'fixture-series-b',
        }),
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: { shioaji: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-11-08',
      toDate: '2026-11-14',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
  })

  it('MDD TWR admission: a zeroed index cannot restart inside the same series', async () => {
    const values = [100, 0, 50, 60, 70, 80, 90]
    const unitNavs = [1, 0, 1, 1.2, 1.4, 1.6, 1.8]
    for (const [index, totalValue] of values.entries()) {
      const date = `2026-11-${String(index + 15).padStart(2, '0')}`
      await seedSnapshot('me', {
        schemaVersion: 2,
        date,
        totalValue,
        totalCost: 80,
        holdingsCount: 1,
        performance: twrUnitNav(unitNavs[index]),
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: { shioaji: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-11-15',
      toDate: '2026-11-21',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
  })

  it('MDD cash-flow contract: partial missing-cost coverage cannot authorize a legacy number', async () => {
    // The producer folds a missing per-holding cost to zero. Selling that leg
    // can leave aggregate totalCost unchanged even though holdings-only value
    // halves, so a stable positive aggregate is not proof of comparability.
    for (let day = 19; day <= 25; day += 1) {
      const date = `2026-08-${String(day).padStart(2, '0')}`
      await seedSnapshot('me', {
        date,
        totalValue: day === 19 ? 200_000 : 100_000,
        totalCost: 100_000,
        holdingsCount: day === 19 ? 2 : 1,
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: { shioaji: day === 19 ? 2 : 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-08-19',
      toDate: '2026-08-25',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
    expect(JSON.stringify(result)).not.toContain('0.5')
  })

  it('MDD cash-flow contract: missing totalCost fails closed instead of using totalValue', async () => {
    for (let day = 1; day <= 7; day += 1) {
      const date = `2026-08-${String(day + 11).padStart(2, '0')}`
      await seedSnapshot('me', {
        date,
        totalValue: 100_000 + day,
        holdingsCount: 1,
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: { shioaji: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-08-12',
      toDate: '2026-08-18',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
  })

  it('MDD cash-flow contract: ambiguous zero cost on a held positive book fails closed', async () => {
    for (let day = 19; day <= 25; day += 1) {
      const date = `2026-08-${String(day).padStart(2, '0')}`
      await seedSnapshot('me', {
        date,
        totalValue: 100_000,
        totalCost: 0,
        holdingsCount: 1,
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: { shioaji: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-08-19',
      toDate: '2026-08-25',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
  })

  it('MDD cash-flow contract: an unpriced day cannot hide an intrawindow cost boundary', async () => {
    for (let day = 1; day <= 8; day += 1) {
      const date = `2026-09-${String(day).padStart(2, '0')}`
      const fullyPriced = day !== 4
      await seedSnapshot('me', {
        date,
        totalValue: 100_000,
        totalCost: day === 4 ? 50_000 : 100_000,
        holdingsCount: 1,
        missingPriceCount: fullyPriced ? 0 : 1,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: !fullyPriced,
          missingCodes: fullyPriced ? [] : ['9999'],
          sourceCounts: fullyPriced ? { shioaji: 1 } : { missing: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-09-01',
      toDate: '2026-09-08',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 8,
      pricedSnapshots: 7,
    })
  })

  it('rejects an invalid persisted observation without reopening legacy numeric MDD', async () => {
    await seedSnapshots('me', [100, 110, 120, 130, 140, 150, 160])
    await writeFile(
      localSnapshotPath('me', '2026-04-03'),
      JSON.stringify({
        date: '2026-04-03',
        totalValue: null,
        totalCost: 80,
        holdingsCount: 1,
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: '2026-04-03',
          degraded: false,
        },
      })
    )
    const { calculateMDD, readRawPortfolioSnapshots } =
      await import('../../api/_lib/portfolio-snapshots.js')

    const rawSnapshots = await readRawPortfolioSnapshots('me', {
      fromDate: '2026-04-01',
      toDate: '2026-04-07',
    })
    expect(rawSnapshots.map((snapshot) => snapshot.date)).not.toContain('2026-04-03')

    const result = await calculateMDD('me', {
      fromDate: '2026-04-01',
      toDate: '2026-04-07',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
    expect(result.mdd).not.toBe(1)
  })

  it('MDD cash-flow contract: positive partial-priced history under 7 days is structural, not N/7', async () => {
    for (let day = 10; day <= 15; day += 1) {
      const date = `2026-04-${String(day).padStart(2, '0')}`
      const fullyPriced = day !== 13
      await seedSnapshot('me', {
        date,
        totalValue: 100,
        totalCost: 90,
        holdingsCount: 1,
        missingPriceCount: fullyPriced ? 0 : 1,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: !fullyPriced,
          missingCodes: fullyPriced ? [] : ['9999'],
          sourceCounts: { shioaji: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-04-10',
      toDate: '2026-04-15',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 6,
      pricedSnapshots: 5,
    })
    expect(result.basis).toMatchObject({
      unadjustedRaw: true,
      mixedBasis: false,
      missingMetaCount: 0,
    })
  })

  it('MDD cash-flow precedence: a detected boundary cannot fall through to the N/7 accrual reason', async () => {
    for (let day = 10; day <= 15; day += 1) {
      const date = `2026-05-${String(day).padStart(2, '0')}`
      await seedSnapshot('me', {
        date,
        totalValue: 100_000,
        totalCost: day < 13 ? 100_000 : 50_000,
        holdingsCount: 1,
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: { shioaji: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-05-10',
      toDate: '2026-05-15',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 6,
      pricedSnapshots: 6,
    })
  })

  it('does not revive legacy peak/trough output for an apparently ordinary value curve', async () => {
    await seedSnapshots('me', [100, 95, 90, 92, 94, 96, 110])
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-04-01',
      toDate: '2026-04-07',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
  })

  it('does not label a positive-to-zero legacy series as a verified 100% drawdown', async () => {
    await seedSnapshots('me', [100, 120, 0, 0, 0, 0, 0])
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-04-01',
      toDate: '2026-04-07',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
  })

  it('returns zero_peak when the series never rises above zero', async () => {
    await seedSnapshots('me', [0, 0, 0, 0, 0, 0, 0])
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-04-01',
      toDate: '2026-04-07',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'zero_peak',
      snapshots: 7,
      pricedSnapshots: 7,
      peak: 0,
      trough: 0,
      peakDate: '2026-04-01',
      troughDate: '2026-04-01',
    })
    expect(result.basis).toMatchObject({
      // seedSnapshots now writes fully-priced shioaji-raw snapshots so the
      // fully-priced guard admits them; basis reflects that (no missing meta).
      unadjustedRaw: true,
      mixedBasis: false,
      missingMetaCount: 0,
    })
  })

  it('MDD cash-flow precedence: all-zero history stays zero_peak with unknown/changing cost', async () => {
    for (let day = 20; day <= 26; day += 1) {
      const date = `2026-05-${String(day).padStart(2, '0')}`
      const snapshot = {
        date,
        totalValue: 0,
        holdingsCount: 0,
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: {},
        },
      }
      if (day >= 23) snapshot.totalCost = day === 23 ? 100 : 0
      await seedSnapshot('me', snapshot)
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-05-20',
      toDate: '2026-05-26',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'zero_peak',
      snapshots: 7,
      pricedSnapshots: 7,
      peak: 0,
      trough: 0,
    })
  })

  it('does NOT fabricate a drawdown from the legacy stale-price flat line', async () => {
    // Reproduces the production bug: 6/15–7/16 were written before the pricing
    // fix as a flat 93,926 with NO pricing block, then two honest partial days
    // (63,947 / 59,293, missingPriceCount=3, degraded) arrived. Un-guarded, MDD
    // picked the fake 93,926 peak against the 59,293 trough and reported ~36.9%.
    for (let day = 15; day <= 30; day += 1) {
      await seedSnapshot('me', {
        date: `2026-06-${String(day).padStart(2, '0')}`,
        totalValue: 93926,
        totalCost: 80673,
        holdingsCount: 20,
        // No pricing block, no missingPriceCount — exactly like the legacy rows.
      })
    }
    for (const [offset, totalValue] of [63947, 59293].entries()) {
      await seedSnapshot('me', {
        date: `2026-07-${String(17 + offset).padStart(2, '0')}`,
        totalValue,
        totalCost: 80673,
        holdingsCount: 20,
        missingPriceCount: 3,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: `2026-07-${String(16 + offset).padStart(2, '0')}`,
          degraded: true,
          missingCodes: ['053848', '702157', '705200'],
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', { fromDate: '2026-06-15', toDate: '2026-07-18' })

    // Positive legacy history has no cash-flow-adjusted wealth index. The pricing
    // gap is real too, but must not hide the deeper structural MDD basis gap.
    expect(result.mdd).toBeNull()
    expect(result.reason).toBe('cash_flow_unadjusted')
    expect(result.pricedSnapshots).toBe(0)
    // Crucially: the fake 93,926 peak must never surface as a drawdown anchor.
    expect(result.peak).toBeUndefined()
    expect(JSON.stringify(result)).not.toContain('0.36')
  })

  it('MDD cash-flow precedence: a detected boundary wins even when pricing is incomplete', async () => {
    for (let day = 1; day <= 8; day += 1) {
      await seedSnapshot('me', {
        date: `2026-05-${String(day).padStart(2, '0')}`,
        totalValue: 1000 + day,
        totalCost: day < 5 ? 900 : 450,
        holdingsCount: 1,
        // Unpriced (no pricing block) — enough raw days, zero usable days.
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', { fromDate: '2026-05-01', toDate: '2026-05-08' })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 8,
      pricedSnapshots: 0,
    })
  })

  it('keeps a priced legacy prefix unavailable when the tail is partial', async () => {
    await seedSnapshots('me', [100, 110, 120, 130, 140, 150, 160])
    // A later partial day (missingPriceCount>0) must NOT become the terminal.
    await seedSnapshot('me', {
      date: '2026-04-08',
      totalValue: 999,
      totalCost: 80,
      holdingsCount: 1,
      missingPriceCount: 2,
      pricing: {
        primarySource: 'shioaji',
        primaryBasis: 'shioaji-raw',
        asOf: '2026-04-08',
        degraded: true,
        missingCodes: ['9999'],
      },
    })
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', { fromDate: '2026-04-01', toDate: '2026-04-08' })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 8,
      pricedSnapshots: 7,
    })
  })

  it('keeps cash_flow_unadjusted AND the storage list-failed degradation together', async () => {
    for (let day = 1; day <= 8; day += 1) {
      await seedSnapshot('me', {
        date: `2026-04-${String(day).padStart(2, '0')}`,
        totalValue: 90000,
        totalCost: 80000,
        holdingsCount: 20,
        // Unpriced, but positive legacy history has no TWR basis either.
      })
    }
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'gcs'
    gcs.gcsListPrefix.mockRejectedValueOnce(gcs.createTransientError('GCS list unavailable'))
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD(
      'me',
      { fromDate: '2026-04-01', toDate: '2026-04-08' },
      { logger: { warn: vi.fn() } }
    )

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      pricedSnapshots: 0,
      degraded: true,
      degradedReason: 'list-failed',
    })
  })

  it('collects pricing basis for all-Shioaji raw snapshots', async () => {
    const { collectPricingBasis } = await import('../../api/_lib/portfolio-snapshots.js')

    expect(
      collectPricingBasis([
        {
          pricing: {
            primarySource: 'shioaji',
            primaryBasis: 'shioaji-raw',
            sourceCounts: { shioaji: 2 },
            missingCodes: [],
          },
        },
        {
          pricing: {
            primarySource: 'shioaji',
            primaryBasis: 'shioaji-raw',
            sourceCounts: { shioaji: 1 },
            missingCodes: [],
          },
        },
      ])
    ).toEqual({
      unadjustedRaw: true,
      mixedBasis: false,
      sources: ['shioaji'],
      bases: ['shioaji-raw'],
      missingMetaCount: 0,
      missingCodes: [],
      degraded: false,
      degradedSnapshotCount: 0,
    })
  })

  it('collects pricing basis for all-legacy snapshots without pricing metadata', async () => {
    const { collectPricingBasis } = await import('../../api/_lib/portfolio-snapshots.js')

    expect(collectPricingBasis([{ totalValue: 100 }, { totalValue: 110 }, null])).toEqual({
      unadjustedRaw: false,
      mixedBasis: false,
      sources: [],
      bases: [],
      missingMetaCount: 3,
      missingCodes: [],
      degraded: false,
      degradedSnapshotCount: 0,
    })
  })

  it('collects pricing basis for mixed Shioaji and TWSE raw snapshots', async () => {
    const { collectPricingBasis } = await import('../../api/_lib/portfolio-snapshots.js')

    expect(
      collectPricingBasis([
        {
          pricing: {
            primarySource: 'shioaji',
            primaryBasis: 'shioaji-raw',
            sourceCounts: { shioaji: 1 },
            missingCodes: [],
          },
        },
        {
          pricing: {
            primarySource: 'shioaji',
            primaryBasis: 'shioaji-raw',
            fallbackSource: 'twse-stock-day-all',
            fallbackBasis: 'twse-raw',
            sourceCounts: { shioaji: 1, 'twse-stock-day-all': 1 },
            missingCodes: [],
          },
        },
      ])
    ).toEqual({
      unadjustedRaw: true,
      mixedBasis: true,
      sources: ['shioaji', 'twse-stock-day-all'],
      bases: ['shioaji-raw', 'twse-raw'],
      missingMetaCount: 0,
      missingCodes: [],
      degraded: false,
      degradedSnapshotCount: 0,
    })
  })

  it('collects pricing basis for all-degraded snapshots', async () => {
    const { collectPricingBasis } = await import('../../api/_lib/portfolio-snapshots.js')

    expect(
      collectPricingBasis([
        {
          pricing: {
            primarySource: 'shioaji',
            primaryBasis: 'shioaji-raw',
            sourceCounts: { shioaji: 1, missing: 1 },
            missingCodes: ['6488'],
            degraded: true,
          },
        },
        {
          pricing: {
            primarySource: 'shioaji',
            primaryBasis: 'shioaji-raw',
            sourceCounts: { shioaji: 1, missing: 2 },
            missingCodes: ['2317', '6488'],
            degraded: true,
          },
        },
      ])
    ).toEqual({
      unadjustedRaw: true,
      mixedBasis: false,
      sources: ['shioaji'],
      bases: ['shioaji-raw'],
      missingMetaCount: 0,
      missingCodes: ['2317', '6488'],
      degraded: true,
      degradedSnapshotCount: 2,
    })
  })

  it('keeps pricing-basis diagnostics when legacy MDD fails closed', async () => {
    await seedSnapshots('me', [100, 120, 90, 95, 130, 125, 140])
    // One degraded twse-fallback day: excluded from the peak/trough search (it is
    // not fully priced) but it must still surface in the basis provenance so the
    // UI can badge "raw close / mixed basis".
    await seedSnapshot('me', {
      date: '2026-04-08',
      totalValue: 88,
      totalCost: 80,
      holdingsCount: 1,
      missingPriceCount: 1,
      pricing: {
        primarySource: 'shioaji',
        primaryBasis: 'shioaji-raw',
        fallbackSource: 'twse-stock-day-all',
        fallbackBasis: 'twse-raw',
        asOf: '2026-04-08',
        isFallback: false,
        missingCodes: ['6488'],
        degraded: true,
        sourceCounts: { 'twse-stock-day-all': 1, missing: 1 },
      },
    })
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me', {
      fromDate: '2026-04-01',
      toDate: '2026-04-08',
    })

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 8,
      pricedSnapshots: 7,
      basis: {
        unadjustedRaw: true,
        mixedBasis: true,
        sources: ['shioaji', 'twse-stock-day-all'],
        bases: ['shioaji-raw', 'twse-raw'],
        missingCodes: ['6488'],
        degraded: true,
        degradedSnapshotCount: 1,
      },
    })
  })

  it('fails primary GCS write loudly instead of reporting silent local success', async () => {
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'gcs'
    const remoteFailure = gcs.createTransientError('GCS portfolio write unavailable')
    gcs.gcsWrite.mockRejectedValueOnce(remoteFailure)

    await expect(
      seedSnapshot('me', {
        date: '2026-04-16',
        totalValue: 100,
        totalCost: 90,
        holdingsCount: 1,
      })
    ).rejects.toMatchObject({
      code: 'REMOTE_WRITE_FAILED',
      remoteErrors: [expect.objectContaining({ backend: 'gcs', error: remoteFailure })],
    })
  })

  it('serves local degraded history when a transient GCS list fails', async () => {
    await seedSnapshots('me', [100, 120, 90, 95, 130, 125, 140])
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'gcs'
    const warn = vi.fn()
    gcs.gcsListPrefix.mockRejectedValueOnce(gcs.createTransientError('GCS list unavailable'))

    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')
    const result = await calculateMDD(
      'me',
      { fromDate: '2026-04-01', toDate: '2026-04-07' },
      { logger: { warn } }
    )

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      degraded: true,
      degradedReason: 'list-failed',
      storage: expect.objectContaining({
        degraded: true,
        source: 'local-cache',
      }),
    })
    expect(warn).toHaveBeenCalledWith(
      '[portfolio-snapshots] GCS list failed, serving local snapshot cache:',
      expect.objectContaining({ message: 'GCS list unavailable' })
    )
  })
})

// #1214 retired the /api/portfolio-mdd handler (docs/decisions/2026-10-15-legacy-performance-endpoints-retired.md
// §D8 lists each of its tests' disposition). Handler-only cases (400, 405) went with the route; every
// reason it forwarded is pinned at the calculator in the describe above (flat half-sale, self-asserted
// unit NAV, partial-priced short history, zero_peak with its dates, list-failed degradation). The
// incident witness keeps both of its ends — calculator and Overview card — without the endpoint.
describe('MDD incident witness without the retired endpoint', () => {
  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'portfolio-mdd-'))
    vi.clearAllMocks()
    vi.resetModules()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-17T12:00:00.000Z'))
    gcs.reset()
    process.env = { ...originalEnv }
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    process.env.GCS_BUCKET_PRIVATE = BUCKET
  })

  afterEach(async () => {
    vi.useRealTimers()
    cleanupDom()
    global.fetch = originalFetch
    process.env = { ...originalEnv }
    await rm(tmpDir, { recursive: true, force: true })
    tmpDir = ''
  })

  it('the synthetic half-sale stays unavailable at the calculator, and the overview card never fetches a book-value series', async () => {
    for (let day = 11; day <= 17; day += 1) {
      const date = `2026-04-${String(day).padStart(2, '0')}`
      await seedSnapshot('me', {
        date,
        totalValue: day === 11 ? 100_000 : 50_000,
        totalCost: day === 11 ? 100_000 : 50_000,
        holdingsCount: 1,
        missingPriceCount: 0,
        pricing: {
          primarySource: 'shioaji',
          primaryBasis: 'shioaji-raw',
          asOf: date,
          degraded: false,
          missingCodes: [],
          sourceCounts: { shioaji: 1 },
        },
      })
    }
    const { calculateMDD } = await import('../../api/_lib/portfolio-snapshots.js')

    const result = await calculateMDD('me')
    vi.useRealTimers()
    global.fetch = vi.fn(async () => ({ ok: true, json: async () => result }))

    render(
      createElement(KpiCards, {
        portfolios: [
          {
            id: 'me',
            name: '主組合',
            isOwner: true,
            holdings: [{ code: '2330', qty: 1, cost: 100, price: 100 }],
          },
        ],
        holdingsPriceIndexState: {
          status: 'unavailable',
          data: { status: 'unavailable', reason: 'head_missing' },
          error: null,
          loading: false,
          retry: () => {},
        },
      })
    )

    expect(result).toMatchObject({
      mdd: null,
      reason: 'cash_flow_unadjusted',
      snapshots: 7,
      pricedSnapshots: 7,
    })
    expect(JSON.stringify(result)).not.toContain('0.5')
    // HPI-6a（OVERVIEW 契約 4）: the overview card reads the HPI state only; nothing it renders
    // fetches the book-value series that turned this half-sale into −50%
    expect(global.fetch).not.toHaveBeenCalled()
    expect(document.querySelector('[data-kpi-label="最大回撤"]')).toBeNull()
    const card = document.querySelector('[data-kpi-label="持股價格回撤"]')
    expect(card).toHaveAttribute('aria-disabled', 'true')
    expect(card).not.toHaveTextContent(/[−-]50\.0%|0\.0%/)
    expect(card).not.toHaveTextContent(/天快照/)
  })
})

describe('api/cron/snapshot-portfolios', () => {
  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'portfolio-cron-'))
    vi.clearAllMocks()
    vi.resetModules()
    process.env = { ...originalEnv }
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    process.env.CRON_SECRET = TEST_CRON_SECRET
    global.fetch = vi.fn()
  })

  afterEach(async () => {
    global.fetch = originalFetch
    process.env = { ...originalEnv }
    await rm(tmpDir, { recursive: true, force: true })
    tmpDir = ''
  })

  it('handler rejects with 401 when CRON_SECRET is unset', async () => {
    delete process.env.CRON_SECRET
    const { default: handler } = await import('../../api/cron/snapshot-portfolios.js')
    const res = createMockResponse()

    await handler({ method: 'GET', headers: {}, query: {} }, res)

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
    expect(list).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('handler rejects with 401 when the configured secret receives a wrong Bearer token', async () => {
    const { default: handler } = await import('../../api/cron/snapshot-portfolios.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        headers: { authorization: 'Bearer wrong-secret' },
        query: {},
      },
      res
    )

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
    expect(list).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('uses query portfolioIds when manually triggered over GET', async () => {
    const { default: handler } = await import('../../api/cron/snapshot-portfolios.js')
    const req = {
      method: 'GET',
      query: { portfolioIds: 'alpha,beta' },
      headers: {
        authorization: `Bearer ${TEST_CRON_SECRET}`,
        host: 'localhost:3002',
        'x-forwarded-proto': 'http',
      },
    }
    const res = createMockResponse()

    list.mockResolvedValue({ blobs: [] })
    global.fetch.mockImplementation((input) => {
      const url = String(input)
      if (url.endsWith('/api/brain')) {
        return Promise.resolve(createJsonResponse({ holdings: [] }))
      }
      return Promise.resolve(createJsonResponse([]))
    })

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: true,
      processed: 2,
      skipped: 2,
      succeeded: 0,
      failed: 0,
    })
  })

  it('uses walked-back Shioaji close prices so OTC holdings get real close-price value', async () => {
    const { snapshotPortfolios } = await import('../../api/cron/snapshot-portfolios.js')
    const writeSnapshot = vi.fn().mockResolvedValue(undefined)
    const loadPrices = vi.fn().mockResolvedValue([])
    const loadClosePrices = vi.fn(async (date) =>
      date === '2026-06-19'
        ? {
            date,
            asOf: '2026-06-19T13:30:00+08:00',
            basis: 'shioaji-raw',
            prices: {
              6488: { close: 600, ts: '2026-06-19T13:30:00+08:00', exchange: 'OTC' },
            },
          }
        : null
    )
    const fetchImpl = vi.fn(async (input) => {
      if (String(input).includes('/api/brain')) {
        return createJsonResponse({
          holdings: [{ code: '6488', name: '環球晶', qty: 1000, price: 10, cost: 500 }],
        })
      }
      return createJsonResponse({})
    })

    const summary = await snapshotPortfolios({
      portfolioIds: ['me'],
      now: new Date('2026-06-20T04:00:00.000Z'),
      fetchImpl,
      loadClosePrices,
      loadPrices,
      writeSnapshot,
    })

    expect(summary.succeeded).toBe(1)
    expect(loadClosePrices).toHaveBeenCalledWith('2026-06-20')
    expect(loadClosePrices).toHaveBeenCalledWith('2026-06-19')
    expect(loadPrices).toHaveBeenCalledWith('2026-06-19', expect.any(Object))
    const snapshot = writeSnapshot.mock.calls[0][1]
    expect(snapshot.totalValue).toBe(600000)
    expect(snapshot.pricing).toMatchObject({
      primarySource: 'shioaji',
      primaryBasis: 'shioaji-raw',
      asOf: '2026-06-19',
      requestedDate: '2026-06-20',
      isFallback: true,
      missingCodes: [],
      degraded: false,
      sourceCounts: { shioaji: 1 },
    })
  })

  it('marks missing OTC Shioaji prices as degraded instead of using stored holding price', async () => {
    const { snapshotPortfolios } = await import('../../api/cron/snapshot-portfolios.js')
    const writeSnapshot = vi.fn().mockResolvedValue(undefined)
    const fetchImpl = vi.fn(async (input) => {
      if (String(input).includes('/api/brain')) {
        return createJsonResponse({
          holdings: [
            { code: '6488', name: '環球晶', qty: 1000, price: 999, value: 999000, cost: 500 },
          ],
        })
      }
      return createJsonResponse({})
    })

    await snapshotPortfolios({
      portfolioIds: ['me'],
      now: new Date('2026-06-19T08:00:00.000Z'),
      fetchImpl,
      loadClosePrices: vi.fn().mockResolvedValue({
        date: '2026-06-19',
        asOf: '2026-06-19T13:30:00+08:00',
        basis: 'shioaji-raw',
        prices: {
          2330: { close: 1000, ts: '2026-06-19T13:30:00+08:00', exchange: 'TSE' },
        },
      }),
      loadPrices: vi.fn().mockResolvedValue([]),
      writeSnapshot,
    })

    const snapshot = writeSnapshot.mock.calls[0][1]
    expect(snapshot.totalValue).toBe(0)
    expect(snapshot.missingPriceCount).toBe(1)
    expect(snapshot.pricing).toMatchObject({
      missingCodes: ['6488'],
      degraded: true,
      degradedReason: 'missing-close-prices',
      sourceCounts: { missing: 1 },
    })
  })

  it('uses TWSE fallback only for same-resolved-date listed gaps and keeps other gaps missing', async () => {
    const { snapshotPortfolios } = await import('../../api/cron/snapshot-portfolios.js')
    const writeSnapshot = vi.fn().mockResolvedValue(undefined)
    const loadPrices = vi.fn().mockResolvedValue([
      { code: '2330', date: '2026-06-19', closingPrice: 1000 },
      { code: '2317', date: '2026-06-18', closingPrice: 200 },
    ])
    const fetchImpl = vi.fn(async (input) => {
      if (String(input).includes('/api/brain')) {
        return createJsonResponse({
          holdings: [
            { code: '6488', name: '環球晶', qty: 100, price: 10, cost: 500 },
            { code: '2330', name: '台積電', qty: 10, price: 10, cost: 900 },
            { code: '2317', name: '鴻海', qty: 10, price: 20, cost: 150 },
          ],
        })
      }
      return createJsonResponse({})
    })

    await snapshotPortfolios({
      portfolioIds: ['me'],
      now: new Date('2026-06-19T08:00:00.000Z'),
      fetchImpl,
      loadClosePrices: vi.fn().mockResolvedValue({
        date: '2026-06-19',
        asOf: '2026-06-19T13:30:00+08:00',
        basis: 'shioaji-raw',
        prices: {
          6488: { close: 600, ts: '2026-06-19T13:30:00+08:00', exchange: 'OTC' },
        },
      }),
      loadPrices,
      writeSnapshot,
    })

    const snapshot = writeSnapshot.mock.calls[0][1]
    expect(snapshot.totalValue).toBe(70000)
    expect(snapshot.pricing).toMatchObject({
      asOf: '2026-06-19',
      fallbackAsOf: '2026-06-19',
      fallbackSameDateOnly: true,
      missingCodes: ['2317'],
      degraded: true,
      sourceCounts: {
        shioaji: 1,
        'twse-stock-day-all': 1,
        missing: 1,
      },
    })
  })
})
