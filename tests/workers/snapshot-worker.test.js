import fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { snapshotPortfolioStateStore } from '../../api/_lib/snapshot-portfolio-state-store.js'
import { DAILY_SNAPSHOT_COLD_RETENTION_DAYS } from '../../api/_lib/daily-snapshot.js'
import {
  readBenchmarkSnapshot,
  writeBenchmarkSnapshotStore,
} from '../../api/_lib/benchmark-snapshot-store.js'
const { queryFinMindDataset } = vi.hoisted(() => ({
  queryFinMindDataset: vi.fn(),
}))
const { appendLogLine } = vi.hoisted(() => ({
  appendLogLine: vi.fn(),
}))
// Bottom-most pricing authority. Mocked so the REAL resolveSnapshotQuotes can be driven through
// runSnapshotWorker's own default — the systemd entry seam (snapshot-worker.mjs:1346).
const { readClosePrices } = vi.hoisted(() => ({ readClosePrices: vi.fn() }))
const { fetchAllStockDailyPrices } = vi.hoisted(() => ({ fetchAllStockDailyPrices: vi.fn() }))

const gcs = vi.hoisted(() => {
  const objects = new Map()
  let nextGeneration = 1
  let writeError = null
  let writeErrorPrefix = ''

  function objectId(bucketName, key) {
    return `${bucketName}/${key}`
  }

  function reset() {
    objects.clear()
    nextGeneration = 1
    writeError = null
    writeErrorPrefix = ''
    gcsDeleteMany.mockReset()
    gcsDeleteMany.mockResolvedValue({ deletedKeys: [], missingKeys: [], failedKeys: [] })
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
      if (writeError && String(key).startsWith(writeErrorPrefix)) throw writeError
      const generation = String(nextGeneration)
      nextGeneration += 1
      objects.set(objectId(bucketName, key), {
        body: Buffer.from(String(body)),
        contentType: opts.contentType || 'application/json',
        generation,
        updatedAt: new Date().toISOString(),
      })
      return { bucketName, key, generation }
    })
    gcsWriteIfGeneration.mockReset()
    // A real precondition, not an alias of the unconditional write: the benchmark lane's
    // no-regress contract (HPI §2.3 v30) is only testable if a stale generation gets a 412.
    gcsWriteIfGeneration.mockImplementation(async (bucketName, key, body, expected, opts) => {
      const current = objects.get(objectId(bucketName, key))
      const currentGeneration = current ? Number(current.generation) : 0
      if (Number(expected) !== currentGeneration) {
        throw Object.assign(new Error('precondition failed'), { status: 412 })
      }
      return gcsWrite(bucketName, key, body, opts)
    })
  }

  function failWritesForPrefix(prefix, error) {
    writeErrorPrefix = String(prefix || '')
    writeError = error
  }

  const gcsDeleteMany = vi.fn()
  const gcsListPrefix = vi.fn()
  const gcsRead = vi.fn()
  const gcsReadWithVersion = vi.fn()
  const gcsWrite = vi.fn()
  const gcsWriteIfGeneration = vi.fn()

  reset()

  return {
    failWritesForPrefix,
    gcsDeleteMany,
    gcsListPrefix,
    gcsRead,
    gcsReadWithVersion,
    gcsWrite,
    gcsWriteIfGeneration,
    reset,
  }
})

vi.mock('../../api/_lib/finmind-governor.js', () => ({
  queryFinMindDataset,
}))

vi.mock('../../api/_lib/close-price-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readClosePrices,
}))

vi.mock('../../api/_lib/twse-market-data.js', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchAllStockDailyPrices,
}))

vi.mock('../../api/_lib/append-log-store.js', () => ({
  appendLogLine,
  inferAppendLogKeyspaceId(key) {
    if (String(key || '').startsWith('logs/daily-snapshot-')) return 'daily_snapshot_log'
    if (String(key || '').startsWith('logs/restore-rehearsal-')) return 'restore_rehearsal_log'
    throw new Error(`[test] unexpected append log key: ${key}`)
  },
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

import {
  listAllPrefixStoreObjects,
  purgeExpiredDailySnapshots,
  runSnapshotWorker,
} from '../../agent-bridge-standalone/workers/snapshot-worker.mjs'

async function writeJson(targetPath, payload) {
  await fsPromises.mkdir(path.dirname(targetPath), { recursive: true })
  await fsPromises.writeFile(targetPath, JSON.stringify(payload, null, 2), 'utf8')
}

async function writeRequiredSnapshotData(repoRoot) {
  await writeJson(path.join(repoRoot, 'data', 'research-index.json'), {
    schemaVersion: 1,
    items: [],
  })
  await writeJson(path.join(repoRoot, 'data', 'strategy-brain.json'), {
    schemaVersion: 4,
    rules: [],
  })
  await writeJson(path.join(repoRoot, 'data', 'analysis-history-index.json'), {
    schemaVersion: 1,
    items: [],
  })
}

async function writeLocalCheckpointText(repoRoot, text) {
  const checkpointPath = path.join(repoRoot, '.tmp', 'localstorage-backups', 'latest.json')
  await fsPromises.mkdir(path.dirname(checkpointPath), { recursive: true })
  await fsPromises.writeFile(checkpointPath, text, 'utf8')
}

async function writeMinimalLocalCheckpoint(repoRoot) {
  await writeLocalCheckpointText(
    repoRoot,
    JSON.stringify({
      version: 1,
      app: 'portfolio-dashboard',
      storage: {
        'pf-portfolios-v1': [{ id: 'me', name: 'Owner', isOwner: true }],
        'pf-active-portfolio-v1': 'me',
        'pf-view-mode-v1': 'portfolio',
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [{ code: '2330', name: 'TSMC', qty: 1 }],
        'pf-me-log-v2': [],
        'pf-me-targets-v1': {},
        'pf-me-fundamentals-v1': {},
        'pf-me-news-events-v1': [],
        'pf-me-research-history-v1': [],
      },
    })
  )
}

function deriveLaneCounts(files = []) {
  const counts = {}
  for (const file of files) {
    const lane = `${file.pathname.split('/').slice(0, -1).join('/')}/`
    counts[lane] = (counts[lane] || 0) + 1
  }
  return counts
}

function mockBenchmarkPrice() {
  queryFinMindDataset.mockResolvedValue([
    {
      date: '2026-04-23',
      close: 80.5,
      open: 80,
      max: 81,
      min: 79.8,
      Trading_Volume: 111111,
    },
    {
      date: '2026-04-24',
      close: 82,
      open: 81.2,
      max: 82.4,
      min: 81.1,
      Trading_Volume: 123456,
    },
  ])
}

function parseWrittenJson(writes, pathname) {
  const text = writes.find(([writtenPathname]) => writtenPathname === pathname)?.[1] || ''
  return JSON.parse(text)
}

let tempBenchmarkDir = ''
let tempPortfolioDir = ''

function benchmarkSnapshotFilePath(date) {
  return path.join(tempBenchmarkDir, `snapshot__benchmark__${date}.json`)
}

async function readStoredBenchmarkSnapshot(date) {
  return JSON.parse(await fsPromises.readFile(benchmarkSnapshotFilePath(date), 'utf8'))
}

function portfolioSnapshotFilePath(portfolioId, date) {
  return path.join(tempPortfolioDir, `portfolios__${portfolioId}__snapshots__${date}.json`)
}

async function readStoredPortfolioSnapshot(portfolioId, date) {
  return JSON.parse(await fsPromises.readFile(portfolioSnapshotFilePath(portfolioId, date), 'utf8'))
}

/**
 * 假平線 fix (2026-07-16): writeCanonicalPortfolioSnapshots now resolves real close-price quotes
 * instead of re-using the price stored on each holding, and hard-fails when none exist. These
 * suites exercise the manifest / marker / retention tree, not pricing, so they inject a stub
 * resolver rather than standing up a full close-price snapshot. Pricing itself has dedicated
 * teeth in tests/workers/snapshot-worker-quotes.test.js.
 */
function stubResolveQuotes(overrides = {}) {
  return vi.fn(async () => ({
    quotes: { 2330: { price: 950, source: 'shioaji', basis: 'shioaji-raw', asOf: '2026-04-24' } },
    pricing: {
      primarySource: 'shioaji',
      primaryBasis: 'shioaji-raw',
      asOf: '2026-04-24',
      requestedDate: '2026-04-24',
      isFallback: false,
      scannedDates: ['2026-04-24'],
      ...overrides,
    },
  }))
}

async function runSnapshotWithLocalCheckpoint(
  repoRoot,
  checkpointText,
  { logger, resolveQuotesImpl = stubResolveQuotes() } = {}
) {
  mockBenchmarkPrice()
  await writeRequiredSnapshotData(repoRoot)
  await writeLocalCheckpointText(repoRoot, checkpointText)

  const writes = []
  const putImpl = vi.fn(async (pathname, content) => {
    writes.push([pathname, String(content)])
    return {
      url: `https://blob.example/${pathname}`,
    }
  })
  const fetchImpl = vi.fn(async (url) => {
    expect(String(url)).toContain('/api/brain')
    return {
      ok: true,
      status: 200,
      json: async () => ({
        holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      }),
    }
  })
  const resolvedLogger = logger || { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

  const result = await runSnapshotWorker({
    now: new Date('2026-04-24T03:00:00+08:00'),
    repoRoot,
    token: 'blob-token',
    putImpl,
    getImpl: vi.fn(),
    fetchImpl,
    listImpl: vi.fn(async () => ({ blobs: [], cursor: null })),
    delImpl: vi.fn(async () => undefined),
    // `resolveQuotesImpl: null` → omit the key entirely, so runSnapshotWorker's OWN default runs.
    // That default (snapshot-worker.mjs:1346) is the systemd entry seam; stubbing it here is what
    // let a null-resolver mutation pass unnoticed (Codex review R2 blocker #3).
    ...(resolveQuotesImpl ? { resolveQuotesImpl } : {}),
    logger: resolvedLogger,
  })

  return { fetchImpl, logger: resolvedLogger, result, writes }
}

describe('snapshot-worker', () => {
  let tempRoot = ''
  const originalEnv = { ...process.env }

  beforeEach(async () => {
    tempBenchmarkDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-bench-'))
    tempPortfolioDir = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), 'snapshot-worker-portfolio-')
    )
    process.env.BENCHMARK_SNAPSHOTS_DATA_DIR = tempBenchmarkDir
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tempPortfolioDir
    // HPI §2.3 v30: the benchmark key is written only through the GCS primary CAS path.
    process.env.STORAGE_PRIMARY_BENCHMARK_SNAPSHOTS = 'gcs'
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    process.env.GCS_BUCKET_PRIVATE = 'snapshot-worker-test'
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
    gcs.reset()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    queryFinMindDataset.mockReset()
    appendLogLine.mockReset()
    process.env = { ...originalEnv }
    if (tempRoot) {
      await fsPromises.rm(tempRoot, { recursive: true, force: true })
      tempRoot = ''
    }
    if (tempBenchmarkDir) {
      await fsPromises.rm(tempBenchmarkDir, { recursive: true, force: true })
      tempBenchmarkDir = ''
    }
    if (tempPortfolioDir) {
      await fsPromises.rm(tempPortfolioDir, { recursive: true, force: true })
      tempPortfolioDir = ''
    }
  })

  it('writes the daily snapshot tree, manifest, dated marker, and cron marker', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    queryFinMindDataset.mockResolvedValue([
      {
        date: '2026-04-24',
        close: 82,
        spread: 1.5,
        open: 81.2,
        max: 82.4,
        min: 81.1,
        Trading_Volume: 123456,
      },
    ])

    await writeJson(path.join(tempRoot, 'data', 'research-index.json'), {
      schemaVersion: 1,
      items: [{ id: 'research-1' }],
    })
    await writeJson(path.join(tempRoot, 'data', 'strategy-brain.json'), {
      schemaVersion: 4,
      rules: ['keep sizing tight'],
    })
    await writeJson(path.join(tempRoot, 'data', 'analysis-history-index.json'), {
      schemaVersion: 1,
      items: [{ id: 'analysis-1' }],
    })
    await writeJson(path.join(tempRoot, 'data', 'analysis-history__2026__04__23-1.json'), {
      schemaVersion: 1,
      id: 'analysis-1',
      date: '2026-04-23',
    })
    await writeJson(path.join(tempRoot, '.tmp', 'localstorage-backups', 'latest.json'), {
      version: 1,
      app: 'portfolio-dashboard',
      exportedAt: '2026-04-24T02:55:00.000+08:00',
      storage: {
        'pf-portfolios-v1': [
          { id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' },
          { id: '9990', name: '示範乙', isOwner: false, createdAt: '2026-04-02' },
        ],
        'pf-active-portfolio-v1': 'me',
        'pf-view-mode-v1': 'portfolio',
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
        'pf-me-log-v2': [{ id: 'trade-1', code: '2330', action: '買進' }],
        'pf-me-targets-v1': { 2330: { consensus: 1200 } },
        'pf-me-fundamentals-v1': { 2330: { eps: 45 } },
        'pf-me-news-events-v1': [{ id: 'event-1', title: '法說會' }],
        'pf-me-research-history-v1': [{ id: 'rh-1', title: '台積電更新' }],
        'pf-9990-holdings-v2': [],
        'pf-9990-log-v2': [],
        'pf-9990-targets-v1': {},
        'pf-9990-fundamentals-v1': {},
        'pf-9990-news-events-v1': [],
        'pf-9990-research-history-v1': [],
      },
    })

    const writes = []
    const putImpl = vi.fn(async (pathname, content) => {
      writes.push([pathname, String(content)])
      return {
        url: `https://blob.example/${pathname}`,
      }
    })

    const successLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const result = await runSnapshotWorker({
      now: new Date('2026-04-24T03:00:00+08:00'),
      repoRoot: tempRoot,
      token: 'blob-token',
      putImpl,
      getImpl: vi.fn(),
      resolveQuotesImpl: stubResolveQuotes(),
      listImpl: vi.fn(async () => ({ blobs: [], cursor: null })),
      delImpl: vi.fn(async () => undefined),
      logger: successLogger,
    })

    expect(result).toMatchObject({
      ok: true,
      snapshotDate: '2026-04-24',
      fileCount: expect.any(Number),
    })

    // Producer success summary is logged (auditable from journalctl, not only
    // inferable from the API) — on a clean run via info, never via warn.
    expect(successLogger.info).toHaveBeenCalledWith(
      expect.stringMatching(
        /canonical portfolio snapshots for 2026-04-24: processed=\d+ succeeded=\d+ skipped=\d+ failed=0/
      )
    )

    const writtenPathnames = writes.map(([pathname]) => pathname)
    expect(writtenPathnames).toContain('snapshot/research/2026-04-24/research-index.json')
    expect(writtenPathnames).toContain(
      'snapshot/research/2026-04-24/portfolio-me-research-history.json'
    )
    expect(writtenPathnames).toContain('snapshot/brain/2026-04-24/strategy-brain.json')
    expect(writtenPathnames).toContain(
      'snapshot/brain/2026-04-24/analysis-history/2026/04/23-1.json'
    )
    expect(writtenPathnames).toContain('snapshot/portfolio-state/2026-04-24/me/holdings.json')
    expect(writtenPathnames).not.toContain('snapshot/benchmark/2026-04-24.json')
    expect(writtenPathnames).toContain('snapshot/localStorage-checkpoint/2026-04-24.json')
    expect(writtenPathnames).toContain('snapshot/daily-manifest/2026-04-24.json')
    expect(writtenPathnames).toContain('last-success-snapshot-portfolios.json')
    expect(writtenPathnames).toContain('last-success/daily-snapshot/2026-04-24.txt')
    expect(writtenPathnames).toContain('last-success-daily-snapshot.json')
    expect(appendLogLine).toHaveBeenCalledWith(
      'daily_snapshot_log',
      'logs/daily-snapshot-2026-04.jsonl',
      expect.any(String),
      expect.objectContaining({
        token: 'blob-token',
        getImpl: expect.any(Function),
        putImpl: expect.any(Function),
      })
    )

    const manifestText =
      writes.find(([pathname]) => pathname === 'snapshot/daily-manifest/2026-04-24.json')?.[1] || ''
    const manifest = JSON.parse(manifestText)

    expect(manifest).toMatchObject({
      snapshotDate: '2026-04-24',
      schemaVersion: 1,
      status: 'complete',
      portfolios: ['me', '9990'],
      portfolioSnapshotFiles: ['portfolios/me/snapshots/2026-04-24.json'],
      portfolioSnapshotError: null,
      canonicalPortfolioSnapshots: {
        processed: 2,
        succeeded: 1,
        skipped: 1,
        failed: 0,
        portfolioIds: ['me'],
        markerKey: 'last-success-snapshot-portfolios.json',
        markerError: null,
        errors: [],
      },
    })
    expect(manifest.expectedLaneCounts).toEqual(deriveLaneCounts(manifest.files))
    expect(manifest.expectedLaneCounts).toMatchObject({
      'snapshot/research/2026-04-24/': 3,
      'snapshot/localStorage-checkpoint/': 1,
      'snapshot/benchmark/': 1,
    })
    expect(manifest.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pathname: 'snapshot/benchmark/2026-04-24.json',
          checksum: expect.any(String),
          url: null,
        }),
        expect.objectContaining({
          pathname: 'snapshot/portfolio-state/2026-04-24/me/tradeLog.json',
          checksum: expect.any(String),
        }),
        expect.objectContaining({
          pathname: 'snapshot/localStorage-checkpoint/2026-04-24.json',
          schemaVersion: 1,
        }),
        // Local checkpoint payload has no top-level `source` field, so the
        // producer in api/_lib/daily-snapshot.js defaults to
        // 'local-storage-backup', which the consumer maps to the 'backup'
        // artifact prefix (not 'synthetic'). Locks the producer→consumer
        // pairing so future drift trips this test.
        expect.objectContaining({
          pathname: 'snapshot/portfolio-state/2026-04-24/me/holdings.json',
          source: 'backup:pf-me-holdings',
        }),
      ])
    )

    await expect(readStoredPortfolioSnapshot('me', '2026-04-24')).resolves.toMatchObject({
      schemaVersion: 1,
      portfolioId: 'me',
      date: '2026-04-24',
      totalValue: 950,
      totalCost: 900,
      holdingsCount: 1,
      pricedCount: 1,
      missingPriceCount: 0,
      trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
    })
    await expect(readStoredPortfolioSnapshot('9990', '2026-04-24')).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(readStoredBenchmarkSnapshot('2026-04-24')).resolves.toMatchObject({
      date: '2026-04-24',
      asOf: '2026-04-24',
      requestedDate: '2026-04-24',
      sourceDate: '2026-04-24',
      isFallback: false,
    })
  })

  it('degrades loudly when benchmark primary GCS write fails but still writes canonical portfolio snapshots', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    process.env.STORAGE_PRIMARY_BENCHMARK_SNAPSHOTS = 'gcs'
    const remoteFailure = new Error('GCS benchmark write unavailable')
    remoteFailure.code = 503
    remoteFailure.status = 503
    gcs.failWritesForPrefix('snapshot/benchmark/', remoteFailure)

    mockBenchmarkPrice()
    await writeRequiredSnapshotData(tempRoot)
    await writeMinimalLocalCheckpoint(tempRoot)

    const writes = []
    const putImpl = vi.fn(async (pathname, content) => {
      writes.push([pathname, String(content)])
      return {
        url: `https://blob.example/${pathname}`,
      }
    })
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

    const result = await runSnapshotWorker({
      now: new Date('2026-04-24T03:00:00+08:00'),
      repoRoot: tempRoot,
      token: 'blob-token',
      putImpl,
      getImpl: vi.fn(),
      fetchImpl: vi.fn(),
      resolveQuotesImpl: stubResolveQuotes(),
      listImpl: vi.fn(async () => ({ blobs: [], cursor: null })),
      delImpl: vi.fn(async () => undefined),
      logger,
    })

    expect(result).toMatchObject({
      ok: false,
      status: 'failed',
      reason: 'artifact_write_failed',
      snapshotDate: '2026-04-24',
      manifestKey: null,
      artifactFailureCount: 1,
      artifactFailures: [
        expect.objectContaining({
          pathname: 'snapshot/benchmark/2026-04-24.json',
          status: 'failed',
          // HPI §2.3 v30: the benchmark key goes through the CAS writer; its receipt reason is
          // the failure code and the underlying GCS error is kept in the message.
          errorCode: 'write_failed',
          error: expect.stringContaining('GCS benchmark write unavailable'),
        }),
      ],
      benchmarkLane: expect.objectContaining({
        storageDate: '2026-04-24',
        status: 'degraded',
        reason: 'write_failed',
        keyWritten: false,
      }),
    })
    expect(gcs.gcsWrite).toHaveBeenCalledWith(
      'snapshot-worker-test',
      'snapshot/benchmark/2026-04-24.json',
      expect.any(String),
      expect.objectContaining({ contentType: 'application/json' })
    )
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining(
        'benchmark snapshot write failed for snapshot/benchmark/2026-04-24.json: GCS benchmark write unavailable'
      )
    )
    const writtenPathnames = writes.map(([pathname]) => pathname)
    // 假平線 fix (2026-07-16): this used to assert totalValue:0 — the checkpoint holding
    // ({code:'2330', qty:1}) carries no price, and the old code passed quotes=null, so the book
    // priced to nothing. The snapshot is now priced from the resolver (stubbed at 950 x 1 share),
    // which is the whole point: a snapshot's value comes from resolved close prices, never from
    // whatever price happened to be sitting on the holding.
    await expect(readStoredPortfolioSnapshot('me', '2026-04-24')).resolves.toMatchObject({
      date: '2026-04-24',
      totalValue: 950,
    })
    expect(writtenPathnames).toContain('last-success-snapshot-portfolios.json')
    expect(writtenPathnames).toContain('snapshot/portfolio-state/2026-04-24/me/holdings.json')
    expect(writtenPathnames).not.toContain('snapshot/daily-manifest/2026-04-24.json')
    expect(writtenPathnames).not.toContain('last-success/daily-snapshot/2026-04-24.txt')
    expect(parseWrittenJson(writes, 'last-success-daily-snapshot.json')).toMatchObject({
      job: 'daily-snapshot',
      lastAttemptStatus: 'failed',
      reason: 'artifact_write_failed',
    })
    const loggedLine = JSON.parse(appendLogLine.mock.calls.at(-1)?.[2] || '{}')
    expect(loggedLine).toMatchObject({
      snapshotDate: '2026-04-24',
      status: 'failed',
      reason: 'artifact_write_failed',
      manifestKey: null,
      artifactFailureCount: 1,
      benchmarkLane: expect.objectContaining({ status: 'degraded', reason: 'write_failed' }),
    })
  })

  it('marks both snapshot-portfolios and daily-snapshot FAILURE when every canonical portfolio write fails while preserving backups', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'gcs'
    const remoteFailure = new Error('GCS portfolio write unavailable')
    remoteFailure.code = 503
    remoteFailure.status = 503
    gcs.failWritesForPrefix('portfolios/', remoteFailure)

    mockBenchmarkPrice()
    await writeRequiredSnapshotData(tempRoot)
    await writeMinimalLocalCheckpoint(tempRoot)

    const writes = []
    const putImpl = vi.fn(async (pathname, content) => {
      writes.push([pathname, String(content)])
      return {
        url: `https://blob.example/${pathname}`,
      }
    })
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

    const result = await runSnapshotWorker({
      now: new Date('2026-04-24T03:00:00+08:00'),
      repoRoot: tempRoot,
      token: 'blob-token',
      putImpl,
      getImpl: vi.fn(),
      resolveQuotesImpl: stubResolveQuotes(),
      listImpl: vi.fn(async () => ({ blobs: [], cursor: null })),
      delImpl: vi.fn(async () => undefined),
      logger,
    })

    // PD-101 S1: daily-snapshot shares one outcome predicate with jobs.mjs. When canonical
    // portfolio snapshots fail, already-written backups stay on disk, but daily-snapshot
    // marks failed (preserving prior lastSuccessAt) and omits manifest and dated marker.
    const expectedError = '[portfolio-snapshots] primary portfolio snapshot write failed'
    expect(result).toMatchObject({
      ok: false,
      status: 'failed',
      reason: 'portfolio_snapshot_failed',
      portfolioSnapshotFailureCount: 1,
      portfolioSnapshotError: `me: ${expectedError}`,
      snapshotDate: '2026-04-24',
      manifestKey: null,
    })
    const writtenPathnames = writes.map(([pathname]) => pathname)
    expect(writtenPathnames).toContain('snapshot/portfolio-state/2026-04-24/me/holdings.json')
    expect(writtenPathnames).not.toContain('snapshot/daily-manifest/2026-04-24.json')
    expect(writtenPathnames).not.toContain('last-success/daily-snapshot/2026-04-24.txt')
    // RC2: every canonical portfolio snapshot write failed → a FAILED snapshot-portfolios marker is now
    // written (was previously omitted, leaving a stale-green marker in the PRODUCTION daily-snapshot path).
    expect(writtenPathnames).toContain('last-success-snapshot-portfolios.json')
    const markerWrite = writes.find(
      ([pathname]) => pathname === 'last-success-snapshot-portfolios.json'
    )
    expect(JSON.parse(markerWrite[1])).toMatchObject({
      job: 'snapshot-portfolios',
      lastAttemptStatus: 'failed',
    })
    expect(parseWrittenJson(writes, 'last-success-daily-snapshot.json')).toMatchObject({
      job: 'daily-snapshot',
      lastAttemptStatus: 'failed',
      reason: 'portfolio_snapshot_failed',
    })
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'canonical portfolio snapshot skipped for me/2026-04-24: [portfolio-snapshots] primary portfolio snapshot write failed'
      )
    )
    const loggedLine = JSON.parse(appendLogLine.mock.calls.at(-1)?.[2] || '{}')
    expect(loggedLine).toMatchObject({
      snapshotDate: '2026-04-24',
      status: 'failed',
      reason: 'portfolio_snapshot_failed',
      manifestKey: null,
    })
  })

  it('PD-101 M2: marks worker marker and outcome failed when expectedDate mismatches snapshotDate', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    mockBenchmarkPrice()
    await writeRequiredSnapshotData(tempRoot)
    await writeMinimalLocalCheckpoint(tempRoot)

    const writes = []
    const putImpl = vi.fn(async (pathname, content) => {
      writes.push([pathname, String(content)])
      return { url: `https://blob.example/${pathname}` }
    })

    const result = await runSnapshotWorker({
      now: new Date('2026-04-24T03:00:00+08:00'),
      expectedDate: '2026-04-25',
      repoRoot: tempRoot,
      token: 'blob-token',
      putImpl,
      getImpl: vi.fn(),
      resolveQuotesImpl: stubResolveQuotes(),
      listImpl: vi.fn(async () => ({ blobs: [], cursor: null })),
      delImpl: vi.fn(async () => undefined),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      ok: false,
      status: 'failed',
      reason: 'snapshot_date_mismatch',
      manifestKey: null,
      outcome: {
        ok: false,
        status: 'failed',
        reason: 'snapshot_date_mismatch',
        reasons: ['snapshot_date_mismatch'],
      },
    })
    const writtenPathnames = writes.map(([pathname]) => pathname)
    expect(writtenPathnames).not.toContain('snapshot/daily-manifest/2026-04-24.json')
    expect(writtenPathnames).not.toContain('last-success/daily-snapshot/2026-04-24.txt')
    expect(parseWrittenJson(writes, 'last-success-daily-snapshot.json')).toMatchObject({
      job: 'daily-snapshot',
      lastAttemptStatus: 'failed',
      reason: 'snapshot_date_mismatch',
    })
  })

  it('walks benchmark snapshots back to the latest available trading row', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    queryFinMindDataset.mockResolvedValue([
      {
        date: '2026-04-22',
        close: 80,
        spread: -0.5,
        open: 80.5,
        max: 81,
        min: 79.8,
        Trading_Volume: 111111,
      },
      {
        date: '2026-04-23',
        close: 82,
        spread: 1.5,
        open: 81.2,
        max: 82.4,
        min: 81.1,
        Trading_Volume: 123456,
      },
    ])
    await writeRequiredSnapshotData(tempRoot)
    await writeMinimalLocalCheckpoint(tempRoot)

    const writes = []
    const putImpl = vi.fn(async (pathname, content) => {
      writes.push([pathname, String(content)])
      return {
        url: `https://blob.example/${pathname}`,
      }
    })

    const result = await runSnapshotWorker({
      now: new Date('2026-04-24T03:00:00+08:00'),
      repoRoot: tempRoot,
      token: 'blob-token',
      putImpl,
      getImpl: vi.fn(),
      resolveQuotesImpl: stubResolveQuotes(),
      listImpl: vi.fn(async () => ({ blobs: [], cursor: null })),
      delImpl: vi.fn(async () => undefined),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      ok: true,
      snapshotDate: '2026-04-24',
    })
    expect(queryFinMindDataset).toHaveBeenCalledWith(
      'adjustedPrice',
      expect.objectContaining({
        code: '0050',
        startDate: '2026-04-10',
        endDate: '2026-04-24',
      })
    )

    const benchmark = await readStoredBenchmarkSnapshot('2026-04-24')
    expect(benchmark).toMatchObject({
      date: '2026-04-24',
      asOf: '2026-04-23',
      requestedDate: '2026-04-24',
      sourceDate: '2026-04-23',
      previousDate: '2026-04-22',
      isFallback: true,
      basis: 'total-return',
      inputBasis: 'adjusted',
      close: 82,
      prevClose: 80,
      returnPct: 2.5,
    })
  })

  it('retries after a partial artifact write and writes only one complete manifest', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    mockBenchmarkPrice()
    await writeRequiredSnapshotData(tempRoot)
    await writeMinimalLocalCheckpoint(tempRoot)

    const sleepSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback) => {
      callback()
      return 0
    })
    const writes = []
    const failingPathname = 'snapshot/research/2026-04-24/portfolio-me-research-history.json'
    let failedOnce = false
    const putImpl = vi.fn(async (pathname, content) => {
      writes.push([pathname, String(content)])
      if (pathname === failingPathname && !failedOnce) {
        failedOnce = true
        throw new Error('partial artifact write failed')
      }
      return {
        url: `https://blob.example/${pathname}`,
      }
    })

    const result = await runSnapshotWorker({
      now: new Date('2026-04-24T03:00:00+08:00'),
      repoRoot: tempRoot,
      token: 'blob-token',
      putImpl,
      getImpl: vi.fn(),
      resolveQuotesImpl: stubResolveQuotes(),
      listImpl: vi.fn(async () => ({ blobs: [], cursor: null })),
      delImpl: vi.fn(async () => undefined),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(sleepSpy).toHaveBeenCalled()
    expect(result).toMatchObject({
      ok: true,
      attempts: 2,
    })
    const writtenPathnames = writes.map(([pathname]) => pathname)
    expect(writtenPathnames.filter((pathname) => pathname === failingPathname)).toHaveLength(2)
    expect(
      writtenPathnames.filter((pathname) => pathname === 'snapshot/daily-manifest/2026-04-24.json')
    ).toHaveLength(1)
    const manifest = parseWrittenJson(writes, 'snapshot/daily-manifest/2026-04-24.json')
    expect(manifest).toMatchObject({
      status: 'complete',
      expectedLaneCounts: deriveLaneCounts(manifest.files),
    })
  })

  it('preserves the original artifact error when the failure marker write also fails', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    mockBenchmarkPrice()
    await writeRequiredSnapshotData(tempRoot)
    await writeMinimalLocalCheckpoint(tempRoot)

    vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback) => {
      callback()
      return 0
    })
    const putImpl = vi.fn(async (pathname) => {
      if (pathname === 'last-success-daily-snapshot.json') {
        throw new Error('cron marker outage')
      }
      if (String(pathname).startsWith('snapshot/')) {
        throw new Error('artifact write outage')
      }
      return {
        url: `https://blob.example/${pathname}`,
      }
    })
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

    await expect(
      runSnapshotWorker({
        now: new Date('2026-04-24T03:00:00+08:00'),
        repoRoot: tempRoot,
        token: 'blob-token',
        putImpl,
        getImpl: vi.fn(async () => null),
        resolveQuotesImpl: stubResolveQuotes(),
        listImpl: vi.fn(async () => ({ blobs: [], cursor: null })),
        delImpl: vi.fn(async () => undefined),
        logger,
      })
    ).rejects.toThrow(/artifact write outage/)

    expect(logger.error).toHaveBeenCalledWith(
      '[snapshot-worker] markCronFailure failed: cron marker outage'
    )
    const alertText = await fsPromises.readFile(
      path.join(tempRoot, 'coordination', 'llm-bus', 'alerts.jsonl'),
      'utf8'
    )
    expect(JSON.parse(alertText.trim())).toMatchObject({
      kind: 'daily-snapshot',
      status: 'failed',
      error: 'artifact write outage',
      attempts: 3,
    })
  })

  it('synthesizes a checkpoint from server holdings when the local backup is missing', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    queryFinMindDataset.mockResolvedValue([
      {
        date: '2026-04-24',
        close: 82,
        spread: 1.5,
        open: 81.2,
        max: 82.4,
        min: 81.1,
        Trading_Volume: 123456,
      },
    ])

    await writeRequiredSnapshotData(tempRoot)

    const writes = []
    const putImpl = vi.fn(async (pathname, content) => {
      writes.push([pathname, String(content)])
      return {
        url: `https://blob.example/${pathname}`,
      }
    })
    const listImpl = vi.fn(async () => ({ blobs: [], cursor: null }))
    const fetchImpl = vi.fn(async (url) => {
      expect(String(url)).toContain('/api/brain')
      return {
        ok: true,
        status: 200,
        json: async () => ({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
        }),
      }
    })

    const result = await runSnapshotWorker({
      now: new Date('2026-04-24T03:00:00+08:00'),
      repoRoot: tempRoot,
      token: 'blob-token',
      putImpl,
      getImpl: vi.fn(),
      fetchImpl,
      listImpl,
      delImpl: vi.fn(async () => undefined),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      resolveQuotesImpl: stubResolveQuotes(),
    })

    expect(result).toMatchObject({
      ok: true,
      snapshotDate: '2026-04-24',
    })

    const checkpointText =
      writes.find(
        ([pathname]) => pathname === 'snapshot/localStorage-checkpoint/2026-04-24.json'
      )?.[1] || ''
    const checkpoint = JSON.parse(checkpointText)
    expect(checkpoint).toMatchObject({
      app: 'portfolio-dashboard',
      source: 'server-synthesized',
      storage: {
        'pf-active-portfolio-v1': 'me',
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      },
    })

    const manifestText =
      writes.find(([pathname]) => pathname === 'snapshot/daily-manifest/2026-04-24.json')?.[1] || ''
    const manifest = JSON.parse(manifestText)
    expect(manifest.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pathname: 'snapshot/portfolio-state/2026-04-24/me/holdings.json',
          source: 'synthetic:pf-me-holdings',
        }),
        expect.objectContaining({
          pathname: 'snapshot/localStorage-checkpoint/2026-04-24.json',
          source: 'server-synthesized:/api/brain+portfolio-blobs',
        }),
      ])
    )
  })

  it('falls back to server synthesis when the local checkpoint exists but is corrupt JSON', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    queryFinMindDataset.mockResolvedValue([
      {
        date: '2026-04-24',
        close: 82,
        spread: 1.5,
        open: 81.2,
        max: 82.4,
        min: 81.1,
        Trading_Volume: 123456,
      },
    ])

    await writeRequiredSnapshotData(tempRoot)
    const checkpointPath = path.join(tempRoot, '.tmp', 'localstorage-backups', 'latest.json')
    await fsPromises.mkdir(path.dirname(checkpointPath), { recursive: true })
    await fsPromises.writeFile(checkpointPath, '{"version":1,', 'utf8')

    const writes = []
    const putImpl = vi.fn(async (pathname, content) => {
      writes.push([pathname, String(content)])
      return {
        url: `https://blob.example/${pathname}`,
      }
    })
    const listImpl = vi.fn(async () => ({ blobs: [], cursor: null }))
    const fetchImpl = vi.fn(async (url) => {
      expect(String(url)).toContain('/api/brain')
      return {
        ok: true,
        status: 200,
        json: async () => ({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
        }),
      }
    })
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

    const result = await runSnapshotWorker({
      now: new Date('2026-04-24T03:00:00+08:00'),
      repoRoot: tempRoot,
      token: 'blob-token',
      putImpl,
      getImpl: vi.fn(),
      fetchImpl,
      listImpl,
      delImpl: vi.fn(async () => undefined),
      logger,
      resolveQuotesImpl: stubResolveQuotes(),
    })

    expect(result).toMatchObject({
      ok: true,
      snapshotDate: '2026-04-24',
    })
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('is unreadable'))

    const checkpointText =
      writes.find(
        ([pathname]) => pathname === 'snapshot/localStorage-checkpoint/2026-04-24.json'
      )?.[1] || ''
    const checkpoint = JSON.parse(checkpointText)
    expect(checkpoint).toMatchObject({
      app: 'portfolio-dashboard',
      source: 'server-synthesized',
      storage: {
        'pf-active-portfolio-v1': 'me',
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      },
    })

    const manifestText =
      writes.find(([pathname]) => pathname === 'snapshot/daily-manifest/2026-04-24.json')?.[1] || ''
    const manifest = JSON.parse(manifestText)
    expect(manifest.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pathname: 'snapshot/portfolio-state/2026-04-24/me/holdings.json',
          source: 'synthetic:pf-me-holdings',
        }),
        expect.objectContaining({
          pathname: 'snapshot/localStorage-checkpoint/2026-04-24.json',
          source: 'server-synthesized:/api/brain+portfolio-blobs',
        }),
      ])
    )
  })

  it('falls back to server synthesis when the local checkpoint is empty', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    const { logger, result, writes } = await runSnapshotWithLocalCheckpoint(tempRoot, '')

    expect(result).toMatchObject({
      ok: true,
      snapshotDate: '2026-04-24',
    })
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('is unreadable'))

    const checkpoint = parseWrittenJson(writes, 'snapshot/localStorage-checkpoint/2026-04-24.json')
    expect(checkpoint).toMatchObject({
      source: 'server-synthesized',
      storage: {
        'pf-me-holdings-v2': [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      },
    })

    const manifest = parseWrittenJson(writes, 'snapshot/daily-manifest/2026-04-24.json')
    expect(manifest.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pathname: 'snapshot/localStorage-checkpoint/2026-04-24.json',
          source: 'server-synthesized:/api/brain+portfolio-blobs',
        }),
      ])
    )
  })

  it('falls back to server synthesis when the local checkpoint has no storage key', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const { result, writes } = await runSnapshotWithLocalCheckpoint(tempRoot, '{}', { logger })

    expect(result).toMatchObject({
      ok: true,
      snapshotDate: '2026-04-24',
    })
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('missing storage key'))

    const checkpoint = parseWrittenJson(writes, 'snapshot/localStorage-checkpoint/2026-04-24.json')
    expect(checkpoint).toMatchObject({
      source: 'server-synthesized',
      storage: {
        'pf-me-holdings-v2': [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      },
    })
  })

  it('falls back to server synthesis when a local checkpoint is missing owner holdings', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    const { fetchImpl, logger, result, writes } = await runSnapshotWithLocalCheckpoint(
      tempRoot,
      JSON.stringify({
        storage: { 'pf-portfolios-v1': [{ id: 'me', name: 'Owner', isOwner: true }] },
      })
    )

    expect(result).toMatchObject({
      ok: true,
      snapshotDate: '2026-04-24',
    })
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('missing holdings keys'))
    expect(fetchImpl).toHaveBeenCalled()

    const checkpoint = parseWrittenJson(writes, 'snapshot/localStorage-checkpoint/2026-04-24.json')
    expect(checkpoint).toMatchObject({
      source: 'server-synthesized',
      storage: {
        'pf-me-holdings-v2': [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      },
    })

    const manifest = parseWrittenJson(writes, 'snapshot/daily-manifest/2026-04-24.json')
    expect(manifest.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pathname: 'snapshot/localStorage-checkpoint/2026-04-24.json',
          source: 'server-synthesized:/api/brain+portfolio-blobs',
        }),
      ])
    )
  })

  it('fails loudly when owner holdings key is missing and server holdings are empty', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    await writeRequiredSnapshotData(tempRoot)
    await writeLocalCheckpointText(
      tempRoot,
      JSON.stringify({
        storage: { 'pf-portfolios-v1': [{ id: 'me', name: 'Owner', isOwner: true }] },
      })
    )

    const putImpl = vi.fn(async (pathname, content) => ({
      url: `https://blob.example/${pathname}`,
      content,
    }))
    const fetchImpl = vi.fn(async (url) => {
      expect(String(url)).toContain('/api/brain')
      return {
        ok: true,
        status: 200,
        json: async () => ({ holdings: [] }),
      }
    })

    await expect(
      runSnapshotWorker({
        now: new Date('2026-04-24T03:00:00+08:00'),
        repoRoot: tempRoot,
        token: 'blob-token',
        putImpl,
        getImpl: vi.fn(),
        fetchImpl,
        resolveQuotesImpl: stubResolveQuotes(),
        listImpl: vi.fn(async () => ({ blobs: [], cursor: null })),
        delImpl: vi.fn(async () => undefined),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })
    ).rejects.toThrow(/server holdings are unavailable/)

    const writtenPathnames = putImpl.mock.calls.map(([pathname]) => pathname)
    expect(writtenPathnames).not.toContain('snapshot/localStorage-checkpoint/2026-04-24.json')
    expect(writtenPathnames).not.toContain('snapshot/daily-manifest/2026-04-24.json')
    expect(writtenPathnames).toContain('last-success-daily-snapshot.json')
  })

  it('fails loudly when registry lookup and owner holdings fetch are unavailable', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    await writeRequiredSnapshotData(tempRoot)

    const putImpl = vi.fn(async (pathname, content) => ({
      url: `https://blob.example/${pathname}`,
      content,
    }))
    const listImpl = vi.fn(async () => {
      const error = new Error('blob registry unauthorized')
      error.status = 401
      throw error
    })
    const fetchImpl = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:3000')
    })

    await expect(
      runSnapshotWorker({
        now: new Date('2026-04-24T03:00:00+08:00'),
        repoRoot: tempRoot,
        token: 'blob-token',
        putImpl,
        getImpl: vi.fn(),
        fetchImpl,
        listImpl,
        delImpl: vi.fn(async () => undefined),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        resolveQuotesImpl: stubResolveQuotes(),
      })
    ).rejects.toThrow(/ECONNREFUSED/)

    const writtenPathnames = putImpl.mock.calls.map(([pathname]) => pathname)
    expect(writtenPathnames).not.toContain('snapshot/localStorage-checkpoint/2026-04-24.json')
    expect(writtenPathnames).not.toContain('snapshot/daily-manifest/2026-04-24.json')
    expect(writtenPathnames).toContain('last-success-daily-snapshot.json')
  })

  it('purges snapshot.research objects through the prefix-store path and batches generic blob deletes', async () => {
    const delImpl = vi.fn(async () => undefined)
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const listImpl = vi.fn(async ({ prefix, cursor }) => {
      if (prefix === 'snapshot/research/' && !cursor) {
        return {
          blobs: [
            { pathname: 'snapshot/research/2026-01-01/research-index.json' },
            { pathname: 'snapshot/research/2026-01-01/portfolio-me-research-history.json' },
          ],
          cursor: null,
        }
      }

      if (prefix === 'snapshot/brain/' && !cursor) {
        return {
          blobs: [{ pathname: 'snapshot/brain/2026-01-01/strategy-brain.json' }],
          cursor: null,
        }
      }

      if (prefix === 'snapshot/localStorage-checkpoint/' && !cursor) {
        return {
          blobs: [
            { pathname: 'snapshot/localStorage-checkpoint/2026-01-01.json' },
            { pathname: 'snapshot/localStorage-checkpoint/2026-04-20.json' },
          ],
          cursor: null,
        }
      }

      return {
        blobs: [],
        cursor: null,
      }
    })

    const result = await purgeExpiredDailySnapshots({
      now: new Date('2026-04-24T03:00:00+08:00'),
      token: 'blob-token',
      keepDays: 30,
      listImpl,
      delImpl,
      logger,
    })

    expect(result).toMatchObject({
      dryRun: false,
      deletedCount: 4,
    })
    expect(result.deletedPathnames).toEqual(
      expect.arrayContaining([
        'snapshot/research/2026-01-01/research-index.json',
        'snapshot/research/2026-01-01/portfolio-me-research-history.json',
        'snapshot/brain/2026-01-01/strategy-brain.json',
        'snapshot/localStorage-checkpoint/2026-01-01.json',
      ])
    )
    expect(delImpl.mock.calls).toEqual(
      expect.arrayContaining([
        ['snapshot/research/2026-01-01/research-index.json', { token: 'blob-token' }],
        [
          'snapshot/research/2026-01-01/portfolio-me-research-history.json',
          { token: 'blob-token' },
        ],
        ['snapshot/brain/2026-01-01/strategy-brain.json', { token: 'blob-token' }],
        [['snapshot/localStorage-checkpoint/2026-01-01.json'], { token: 'blob-token' }],
      ])
    )
    expect(logger.info).toHaveBeenCalledWith(
      '[snapshot-worker] purged 4 daily snapshot artifact(s) older than 30 days'
    )
  })

  it('purges snapshot.portfolio-state objects through the prefix-store deleteMany path', async () => {
    const delImpl = vi.fn(async () => undefined)
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const deleteManySpy = vi.spyOn(snapshotPortfolioStateStore, 'deleteMany')
    const expectedKeys = [
      'snapshot/portfolio-state/2026-01-01/me/holdings.json',
      'snapshot/portfolio-state/2026-01-01/me/tradeLog.json',
    ]
    const listImpl = vi.fn(async ({ prefix, cursor }) => {
      if (prefix === 'snapshot/portfolio-state/' && !cursor) {
        return {
          blobs: [
            { pathname: expectedKeys[0] },
            { pathname: expectedKeys[1] },
            { pathname: 'snapshot/portfolio-state/2026-04-01/me/holdings.json' },
          ],
          cursor: null,
        }
      }

      return {
        blobs: [],
        cursor: null,
      }
    })

    const result = await purgeExpiredDailySnapshots({
      now: new Date('2026-04-24T03:00:00+08:00'),
      token: 'blob-token',
      keepDays: 30,
      listImpl,
      delImpl,
      logger,
    })

    expect(result).toMatchObject({
      dryRun: false,
      deletedCount: 2,
      deletedPathnames: expectedKeys,
    })
    expect(deleteManySpy).toHaveBeenCalledTimes(1)
    expect(deleteManySpy).toHaveBeenCalledWith(
      expectedKeys,
      expect.objectContaining({
        token: 'blob-token',
        listImpl,
        delImpl,
        logger,
      })
    )
    expect(delImpl.mock.calls).toEqual(
      expect.arrayContaining([
        [expectedKeys[0], { token: 'blob-token' }],
        [expectedKeys[1], { token: 'blob-token' }],
      ])
    )
  })

  it('purges benchmark snapshots through benchmarkSnapshotStore.delete', async () => {
    const delImpl = vi.fn(async () => undefined)
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    await writeBenchmarkSnapshotStore('2026-01-01', {
      date: '2026-01-01',
      close: 80,
    })
    await writeBenchmarkSnapshotStore('2026-04-20', {
      date: '2026-04-20',
      close: 100,
    })

    const result = await purgeExpiredDailySnapshots({
      now: new Date('2026-04-24T03:00:00+08:00'),
      token: 'blob-token',
      keepDays: 30,
      listImpl: vi.fn(async () => ({ blobs: [], cursor: null })),
      delImpl,
      logger,
    })

    expect(result).toMatchObject({
      dryRun: false,
      deletedCount: 1,
      deletedPathnames: ['snapshot/benchmark/2026-01-01.json'],
    })
    await expect(
      fsPromises.readFile(benchmarkSnapshotFilePath('2026-01-01'), 'utf8')
    ).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readStoredBenchmarkSnapshot('2026-04-20')).resolves.toMatchObject({
      date: '2026-04-20',
      close: 100,
    })
    expect(delImpl).not.toHaveBeenCalledWith(
      expect.arrayContaining(['snapshot/benchmark/2026-01-01.json']),
      expect.anything()
    )
  })

  it('does not count benchmark primary GCS delete failures as deleted', async () => {
    process.env.STORAGE_PRIMARY_BENCHMARK_SNAPSHOTS = 'gcs'
    const delImpl = vi.fn(async () => undefined)
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const remoteFailure = new Error('GCS benchmark delete unavailable')
    remoteFailure.code = 503
    remoteFailure.status = 503

    await writeBenchmarkSnapshotStore('2026-01-01', {
      date: '2026-01-01',
      close: 80,
    })
    await writeBenchmarkSnapshotStore('2026-04-20', {
      date: '2026-04-20',
      close: 100,
    })
    gcs.gcsDeleteMany.mockImplementation(async (_bucketName, keys = []) => ({
      deletedKeys: [],
      missingKeys: [],
      failedKeys: keys.map((key) => ({ key, error: remoteFailure })),
    }))

    const result = await purgeExpiredDailySnapshots({
      now: new Date('2026-04-24T03:00:00+08:00'),
      token: 'blob-token',
      keepDays: 30,
      listImpl: vi.fn(async () => ({ blobs: [], cursor: null })),
      delImpl,
      logger,
    })

    expect(result).toMatchObject({
      dryRun: false,
      deletedCount: 0,
      deletedPathnames: [],
      failedCount: 1,
      failedPathnames: ['snapshot/benchmark/2026-01-01.json'],
      retentionFailures: [
        expect.objectContaining({
          pathname: 'snapshot/benchmark/2026-01-01.json',
          primary: 'gcs',
          error: 'GCS benchmark delete unavailable',
          errorCode: '503',
        }),
      ],
    })
    await expect(readBenchmarkSnapshot('2026-01-01')).resolves.toMatchObject({
      date: '2026-01-01',
      close: 80,
    })
    expect(logger.error).toHaveBeenCalledWith(
      '[snapshot-worker] failed to purge benchmark snapshot snapshot/benchmark/2026-01-01.json from primary gcs: GCS benchmark delete unavailable'
    )
    expect(logger.info).toHaveBeenCalledWith(
      '[snapshot-worker] purged 0 daily snapshot artifact(s) older than 30 days; 1 failed'
    )
  })

  it('keeps 200-day-old daily snapshots by default when keepDays is omitted and still purges them when keepDays is 90', async () => {
    const oldKey = 'snapshot/localStorage-checkpoint/2026-06-07.json'
    const todayKey = 'snapshot/localStorage-checkpoint/2026-12-24.json'
    const blobs = new Map([
      [oldKey, '{}'],
      [todayKey, '{}'],
    ])
    const listImpl = vi.fn(async ({ prefix = '' }) => ({
      blobs: Array.from(blobs.keys())
        .filter((pathname) => pathname.startsWith(prefix))
        .map((pathname) => ({ pathname })),
      cursor: null,
    }))
    const delImpl = vi.fn(async (target) => {
      const keys = Array.isArray(target) ? target : [target]
      for (const key of keys) blobs.delete(key)
    })
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const now = new Date('2026-12-24T22:10:00+08:00')

    const defaultResult = await purgeExpiredDailySnapshots({
      now,
      token: 'blob-token',
      listImpl,
      delImpl,
      logger,
    })

    expect(defaultResult).toMatchObject({
      dryRun: false,
      keepDays: DAILY_SNAPSHOT_COLD_RETENTION_DAYS,
      deletedCount: 0,
      deletedPathnames: [],
    })
    expect(delImpl).toHaveBeenCalledTimes(0)
    expect(blobs.has(oldKey)).toBe(true)
    expect(blobs.has(todayKey)).toBe(true)
    expect(DAILY_SNAPSHOT_COLD_RETENTION_DAYS).toBe(3650)

    const explicitResult = await purgeExpiredDailySnapshots({
      now,
      token: 'blob-token',
      keepDays: 90,
      listImpl,
      delImpl,
      logger,
    })

    expect(explicitResult).toMatchObject({
      dryRun: false,
      keepDays: 90,
      deletedCount: 1,
      deletedPathnames: [oldKey],
    })
    expect(delImpl).toHaveBeenCalledTimes(1)
    expect(blobs.has(oldKey)).toBe(false)
    expect(blobs.has(todayKey)).toBe(true)
  })

  it('lists 2,500 prefix-store objects in 3 calls with limit 1000', async () => {
    const allItems = Array.from({ length: 2500 }, (_, i) => ({
      pathname: `snapshot/brain/2026-01-01/item-${String(i).padStart(4, '0')}.json`,
    }))
    const calls = []
    const listObjects = vi.fn(async (params) => {
      calls.push(params)
      const start = params.cursor ? Number(params.cursor) : 0
      const slice = allItems.slice(start, start + params.limit)
      const next = start + slice.length
      return {
        items: slice,
        nextCursor: next < allItems.length ? String(next) : null,
      }
    })

    const collected = await listAllPrefixStoreObjects(listObjects, { token: 'blob-token' })

    expect(listObjects).toHaveBeenCalledTimes(3)
    expect(calls.map((c) => c.limit)).toEqual([1000, 1000, 1000])
    expect(collected).toHaveLength(2500)
    expect(collected[0]).toEqual(allItems[0])
    expect(collected[2499]).toEqual(allItems[2499])
  })

  it('treats blank, whitespace, non-numeric, and negative retention settings as default 3650 days and preserves explicit 0', async () => {
    const oldKey = 'snapshot/daily-manifest/2026-06-07.json'
    const blobs = new Map([[oldKey, { pathname: oldKey }]])
    const listImpl = vi.fn(async ({ prefix = '' }) => ({
      blobs: Array.from(blobs.values()).filter((blob) => blob.pathname.startsWith(prefix)),
      cursor: null,
    }))
    const delImpl = vi.fn(async (target) => {
      for (const pathname of Array.isArray(target) ? target : [target]) {
        blobs.delete(pathname)
      }
    })
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const now = new Date('2026-12-24T03:00:00+08:00')
    const prevEnv = process.env.DAILY_SNAPSHOT_COLD_RETENTION_DAYS

    try {
      for (const raw of ['', '   ', 'abc', -1]) {
        process.env.DAILY_SNAPSHOT_COLD_RETENTION_DAYS = String(raw)
        const result = await purgeExpiredDailySnapshots({
          now,
          token: 'blob-token',
          listImpl,
          delImpl,
          logger,
        })
        expect(result.keepDays).toBe(DAILY_SNAPSHOT_COLD_RETENTION_DAYS)
        expect(result.deletedCount).toBe(0)
        expect(delImpl).not.toHaveBeenCalled()
        expect(blobs.has(oldKey)).toBe(true)
      }

      const explicitBlank = await purgeExpiredDailySnapshots({
        now,
        token: 'blob-token',
        keepDays: '',
        listImpl,
        delImpl,
        logger,
      })
      expect(explicitBlank.keepDays).toBe(DAILY_SNAPSHOT_COLD_RETENTION_DAYS)
      expect(explicitBlank.deletedCount).toBe(0)

      const explicitZero = await purgeExpiredDailySnapshots({
        now,
        token: 'blob-token',
        keepDays: 0,
        listImpl,
        delImpl,
        logger,
      })
      expect(explicitZero.keepDays).toBe(0)
      expect(explicitZero.deletedCount).toBe(1)
      expect(delImpl).toHaveBeenCalledTimes(1)
      expect(blobs.has(oldKey)).toBe(false)
    } finally {
      if (prevEnv === undefined) delete process.env.DAILY_SNAPSHOT_COLD_RETENTION_DAYS
      else process.env.DAILY_SNAPSHOT_COLD_RETENTION_DAYS = prevEnv
    }
  })

  // Codex review R2 blocker #3. The previous attempt tested writeCanonicalPortfolioSnapshots' own
  // default — but production/systemd enters at runSnapshotWorker, whose default lives at
  // snapshot-worker.mjs:1346. Mutating THAT seam left every suite green, because every other test
  // here injects a stub over it. This test injects nothing at the resolver seam.
  it('runSnapshotWorker default resolves real close prices (production seam, no injection)', async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-'))
    readClosePrices.mockReset()
    fetchAllStockDailyPrices.mockReset()
    fetchAllStockDailyPrices.mockResolvedValue([])
    // The checkpoint holding is { code:'2330', qty:1 } with NO price of its own, so any non-zero
    // total can only have come from the authority below.
    readClosePrices.mockImplementation(async (date) =>
      date === '2026-04-24'
        ? { date, basis: 'shioaji-raw', prices: { 2330: { close: 777, exchange: 'TWSE' } } }
        : null
    )

    const { result } = await runSnapshotWithLocalCheckpoint(
      tempRoot,
      JSON.stringify({
        version: 1,
        app: 'portfolio-dashboard',
        storage: {
          'pf-portfolios-v1': [{ id: 'me', name: 'Owner', isOwner: true }],
          'pf-active-portfolio-v1': 'me',
          'pf-view-mode-v1': 'portfolio',
          'pf-schema-version': 3,
          'pf-me-holdings-v2': [{ code: '2330', name: 'TSMC', qty: 1 }],
          'pf-me-log-v2': [],
          'pf-me-targets-v1': {},
          'pf-me-fundamentals-v1': {},
          'pf-me-news-events-v1': [],
          'pf-me-research-history-v1': [],
        },
      }),
      { resolveQuotesImpl: null } // ← the entire point: run production's own default
    )

    expect(result.ok).toBe(true)
    const snapshot = await readStoredPortfolioSnapshot('me', '2026-04-24')
    // 1 share × 777. Mutating the :1346 default to a null resolver drops this to 0.
    expect(snapshot.totalValue).toBe(777)
    expect(snapshot.pricing?.asOf).toBe('2026-04-24')
    expect(readClosePrices).toHaveBeenCalled()
  })
  // HPI §2.3 v30 (PR-HPI-3f): the raw price-return lane, written through the GCS CAS path and
  // read back from the fake GCS objects — not from the worker's own return value.
  describe('benchmark priceReturn lane (HPI §2.3 v30)', () => {
    const STORAGE = '2026-04-24' // Fri: T = 04-23 (Thu), P = 04-22 (Wed)
    const BENCH_KEY = `snapshot/benchmark/${STORAGE}.json`
    const RUN_AT = new Date('2026-04-24T03:00:00+08:00')

    // Ex-dividend on 04-23: the raw close drops, the adjusted series does not.
    const ADJUSTED = [
      { date: '2026-04-22', close: 100, open: 99, max: 101, min: 98, Trading_Volume: 1 },
      { date: '2026-04-23', close: 100.5, open: 100, max: 101, min: 99, Trading_Volume: 1 },
    ]
    const RAW = [
      { date: '2026-04-22', close: 100 },
      { date: '2026-04-23', close: 97 },
    ]

    function mockDatasets({ adjusted = ADJUSTED, raw = RAW } = {}) {
      queryFinMindDataset.mockImplementation(async (key) => {
        const value = key === 'price' ? raw : adjusted
        if (value instanceof Error) throw value
        return value
      })
    }

    async function runWorker({
      wallClock = () => RUN_AT,
      failFirstManifest = false,
      releaseRoot,
      repoRootSha,
    } = {}) {
      tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'snapshot-worker-lane-'))
      await writeRequiredSnapshotData(tempRoot)
      await writeMinimalLocalCheckpoint(tempRoot)
      if (repoRootSha) {
        await fsPromises.writeFile(
          path.join(tempRoot, '.jcv-release-manifest.json'),
          JSON.stringify({ targetSha: repoRootSha })
        )
      }
      const writes = []
      let failedManifest = false
      const result = await runSnapshotWorker({
        now: RUN_AT,
        wallClock,
        ...(releaseRoot ? { releaseRoot } : {}),
        repoRoot: tempRoot,
        token: 'blob-token',
        putImpl: vi.fn(async (pathname, content) => {
          if (
            failFirstManifest &&
            !failedManifest &&
            String(pathname).startsWith('snapshot/daily-manifest/')
          ) {
            failedManifest = true
            throw new Error('injected manifest failure')
          }
          writes.push([pathname, String(content)])
          return { url: `https://blob.example/${pathname}` }
        }),
        getImpl: vi.fn(),
        fetchImpl: vi.fn(),
        resolveQuotesImpl: stubResolveQuotes(),
        listImpl: vi.fn(async () => ({ blobs: [], cursor: null })),
        delImpl: vi.fn(async () => undefined),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })
      return { result, writes }
    }

    async function readGcsBenchmark() {
      const object = await gcs.gcsRead('snapshot-worker-test', BENCH_KEY)
      return object ? JSON.parse(object.body.toString('utf8')) : null
    }

    function benchmarkConditionalWrites() {
      return gcs.gcsWriteIfGeneration.mock.calls.filter(([, key]) =>
        String(key).startsWith('snapshot/benchmark/')
      )
    }

    it('(a)(e)(r) writes the raw lane next to the adjusted fields, once, with its origin', async () => {
      mockDatasets()
      const { result, writes } = await runWorker()

      const stored = await readGcsBenchmark()
      expect(stored.priceReturn).toMatchObject({
        previousDate: '2026-04-22',
        date: '2026-04-23',
        prevClose: 100,
        close: 97,
        returnPct: -3,
      })
      // the adjusted (total-return) figure is untouched by the raw drop
      expect(stored.returnPct).toBe(0.5)
      expect(stored.priceReturnWrite.laneOrigin).toMatchObject({
        laneHash: stored.priceReturn.sourceRecordHash,
        releaseSha: null,
      })
      expect(stored.priceReturnWrite.laneOrigin.calendarFingerprint.files).toEqual([
        'src/lib/datetime.js',
        'src/lib/market.js',
        'src/lib/twse-holidays.js',
      ])
      expect(queryFinMindDataset).toHaveBeenCalledWith(
        'price',
        expect.objectContaining({ code: '0050', startDate: '2026-04-22', endDate: STORAGE })
      )
      // one run, one benchmark key
      expect(new Set(benchmarkConditionalWrites().map(([, key]) => key))).toEqual(
        new Set([BENCH_KEY])
      )
      expect(result.benchmarkLane).toMatchObject({
        storageDate: STORAGE,
        target: '2026-04-23',
        previous: '2026-04-22',
        status: 'ready',
        wrote: true,
        preserved: false,
      })
      const manifest = parseWrittenJson(writes, `snapshot/daily-manifest/${STORAGE}.json`)
      expect(manifest.benchmarkLane).toMatchObject({ status: 'ready', wrote: true })
    })

    it('(f)(o) a same-day rerun whose raw fetch fails keeps the exact lane and its origin', async () => {
      mockDatasets()
      await runWorker()
      const first = await readGcsBenchmark()

      mockDatasets({ raw: new Error('FinMind raw down') })
      const { result } = await runWorker()
      const second = await readGcsBenchmark()

      expect(result.benchmarkLane).toMatchObject({
        status: 'kept_existing',
        reason: 'fetch_failed',
        wrote: false,
        preserved: true,
      })
      expect(second.priceReturn).toEqual(first.priceReturn)
      expect(second.priceReturnWrite.laneOrigin).toEqual(first.priceReturnWrite.laneOrigin)
      expect(second.priceReturnWrite.lastAttempt).toMatchObject({
        status: 'kept_existing',
        reason: 'fetch_failed',
      })
    })

    it('(b)(n) raw fetch failure on a fresh key: adjusted still written, lane null, fetch_failed', async () => {
      mockDatasets({ raw: new Error('FinMind raw down') })
      const { result } = await runWorker()
      const stored = await readGcsBenchmark()
      expect(result.ok).toBe(true)
      expect(stored.returnPct).toBe(0.5)
      expect(stored.priceReturn).toBeNull()
      expect(result.benchmarkLane).toMatchObject({ status: 'missing', reason: 'fetch_failed' })
    })

    it('(d) raw without the P row → raw_gap, not an older edge', async () => {
      mockDatasets({
        raw: [
          { date: '2026-04-21', close: 99 },
          { date: '2026-04-23', close: 97 },
        ],
      })
      const { result } = await runWorker()
      expect((await readGcsBenchmark()).priceReturn).toBeNull()
      expect(result.benchmarkLane).toMatchObject({ status: 'missing', reason: 'raw_gap' })
    })

    it('(c) adjusted failure: no benchmark key, daily-snapshot marks failed while keeping backups, same-day retry recovers', async () => {
      mockDatasets({ adjusted: new Error('FinMind adjusted down') })
      const { result, writes } = await runWorker()
      expect(await readGcsBenchmark()).toBeNull()
      expect(result).toMatchObject({
        ok: false,
        status: 'failed',
        reason: 'benchmark_adjusted_unavailable',
        manifestKey: null,
      })
      expect(result.benchmarkLane).toMatchObject({
        storageDate: STORAGE,
        status: 'degraded',
        reason: 'adjusted_unavailable',
        wrote: false,
        keyWritten: false,
      })
      const writtenPathnames = writes.map(([pathname]) => pathname)
      expect(writtenPathnames).toContain(`snapshot/localStorage-checkpoint/${STORAGE}.json`)
      expect(writtenPathnames).toContain(`snapshot/portfolio-state/${STORAGE}/me/holdings.json`)
      expect(writtenPathnames).not.toContain(`snapshot/daily-manifest/${STORAGE}.json`)
      expect(writtenPathnames).not.toContain(`last-success/daily-snapshot/${STORAGE}.txt`)
      expect(parseWrittenJson(writes, 'last-success-daily-snapshot.json')).toMatchObject({
        job: 'daily-snapshot',
        lastAttemptStatus: 'failed',
        reason: 'benchmark_adjusted_unavailable',
      })
      const loggedLine = JSON.parse(appendLogLine.mock.calls.at(-1)?.[2] || '{}')
      expect(loggedLine).toMatchObject({
        snapshotDate: STORAGE,
        status: 'failed',
        reason: 'benchmark_adjusted_unavailable',
        benchmarkLane: expect.objectContaining({ reason: 'adjusted_unavailable' }),
      })

      mockDatasets()
      const recovered = await runWorker()
      expect(recovered.result).toMatchObject({
        ok: true,
        status: 'success',
      })
      expect(recovered.result.benchmarkLane).toMatchObject({
        status: 'ready',
        keyWritten: true,
      })
      expect(await readGcsBenchmark()).not.toBeNull()
      const recoveredPathnames = recovered.writes.map(([pathname]) => pathname)
      expect(recoveredPathnames).toContain(`snapshot/daily-manifest/${STORAGE}.json`)
      expect(recoveredPathnames).toContain(`last-success/daily-snapshot/${STORAGE}.txt`)
      expect(
        parseWrittenJson(recovered.writes, 'last-success-daily-snapshot.json')
      ).toMatchObject({
        job: 'daily-snapshot',
        lastAttemptStatus: 'success',
      })
    })

    it('(x)(y)(ac) a run whose wall clock is another day writes no lane and says so', async () => {
      mockDatasets()
      const { result } = await runWorker({ wallClock: () => new Date('2026-04-27T10:00:00+08:00') })
      const stored = await readGcsBenchmark()
      expect(stored.returnPct).toBe(0.5)
      expect(stored.priceReturn).toBeNull()
      expect(stored.priceReturnWrite.laneOrigin).toBeNull()
      expect(result.benchmarkLane).toMatchObject({
        status: 'not_current_date',
        wrote: false,
        preserved: false,
      })
    })

    it('(x) a later --date rerun keeps the exact lane written on the day', async () => {
      mockDatasets()
      await runWorker()
      const first = await readGcsBenchmark()
      mockDatasets({
        raw: [
          { date: '2026-04-22', close: 100 },
          { date: '2026-04-23', close: 90 },
        ],
      })
      const { result } = await runWorker({ wallClock: () => new Date('2026-04-27T10:00:00+08:00') })
      const second = await readGcsBenchmark()
      expect(second.priceReturn).toEqual(first.priceReturn)
      expect(result.benchmarkLane).toMatchObject({ status: 'not_current_date', preserved: true })
    })

    it('(hostile) whole-run retry crosses Taipei midnight and does not rewrite its first lane', async () => {
      mockDatasets()
      const times = ['2026-04-24T15:59:59.000Z', '2026-04-24T16:00:01.000Z']
      let tick = 0
      const { result, writes } = await runWorker({
        wallClock: () => new Date(times[Math.min(tick++, times.length - 1)]),
        failFirstManifest: true,
      })
      const stored = await readGcsBenchmark()
      expect(result.attempts).toBe(2)
      expect(tick).toBe(2)
      expect(result.benchmarkLane).toMatchObject({
        status: 'not_current_date',
        wrote: false,
        preserved: true,
      })
      expect(stored.priceReturnWrite.laneOrigin.writtenAt).toBe(times[0])
      expect(stored.priceReturnWrite.lastAttempt.at).toBe(times[1])
      expect(
        parseWrittenJson(writes, `snapshot/daily-manifest/${STORAGE}.json`).benchmarkLane.status
      ).toBe('not_current_date')
    })

    it('(hostile) legacy exact lane passes through worker with unknown origin intact', async () => {
      mockDatasets()
      await runWorker()
      const first = await readGcsBenchmark()
      const { priceReturnWrite: _removed, ...legacy } = first
      await writeBenchmarkSnapshotStore(STORAGE, legacy, { token: 'blob-token' })
      mockDatasets({ raw: new Error('raw unavailable') })
      const { result } = await runWorker()
      const stored = await readGcsBenchmark()
      expect(result.benchmarkLane).toMatchObject({
        status: 'kept_existing',
        wrote: false,
        preserved: true,
      })
      expect(stored.priceReturn).toEqual(first.priceReturn)
      expect(stored.priceReturnWrite.laneOrigin).toBeNull()
      expect(stored.priceReturnWrite.lastAttempt.status).toBe('kept_existing')
    })

    it('(hostile) broken lane with a priceReturnWrite key cannot be washed to null by worker', async () => {
      mockDatasets()
      await runWorker()
      const first = await readGcsBenchmark()
      const broken = {
        ...first,
        priceReturn: { ...first.priceReturn, returnPct: 99 },
      }
      await writeBenchmarkSnapshotStore(STORAGE, broken, { token: 'blob-token' })
      const before = (await gcs.gcsRead('snapshot-worker-test', BENCH_KEY)).body.toString('utf8')
      const writesBefore = benchmarkConditionalWrites().length
      const { result } = await runWorker()
      const after = (await gcs.gcsRead('snapshot-worker-test', BENCH_KEY)).body.toString('utf8')
      expect(result.benchmarkLane).toMatchObject({
        status: 'degraded',
        reason: 'existing_lane_invalid',
        keyWritten: false,
      })
      expect(benchmarkConditionalWrites()).toHaveLength(writesBefore)
      expect(after).toBe(before)
    })

    it('(hostile) provenance uses executing release root even when repoRoot has a different manifest', async () => {
      mockDatasets()
      const releaseRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'hpi-release-'))
      const sha = 'c'.repeat(40)
      try {
        for (const name of ['datetime.js', 'market.js', 'twse-holidays.js']) {
          const filename = path.join(releaseRoot, 'src', 'lib', name)
          await fsPromises.mkdir(path.dirname(filename), { recursive: true })
          await fsPromises.writeFile(filename, name)
        }
        await fsPromises.writeFile(
          path.join(releaseRoot, '.jcv-release-manifest.json'),
          JSON.stringify({ targetSha: sha })
        )
        const { result } = await runWorker({ releaseRoot, repoRootSha: 'd'.repeat(40) })
        const stored = await readGcsBenchmark()
        expect(result.benchmarkLane.wrote).toBe(true)
        expect(stored.priceReturnWrite.laneOrigin.releaseSha).toBe(sha)
      } finally {
        await fsPromises.rm(releaseRoot, { recursive: true, force: true })
      }
    })
  })
})
