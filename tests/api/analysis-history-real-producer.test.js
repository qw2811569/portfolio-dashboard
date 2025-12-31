// @ts-check
// @vitest-environment node

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const gcs = vi.hoisted(() => ({
  deleteMany: vi.fn(),
  head: vi.fn(),
  listPrefix: vi.fn(),
  read: vi.fn(),
  readWithVersion: vi.fn(),
  write: vi.fn(),
  writeIfGeneration: vi.fn(),
}))

vi.mock('../../api/_lib/gcs-storage.js', async (importOriginal) => ({
  ...(await importOriginal()),
  gcsDeleteMany: gcs.deleteMany,
  gcsHead: gcs.head,
  gcsListPrefix: gcs.listPrefix,
  gcsRead: gcs.read,
  gcsReadWithVersion: gcs.readWithVersion,
  gcsWrite: gcs.write,
  gcsWriteIfGeneration: gcs.writeIfGeneration,
}))

const { readRecentAnalysisHistoryWithMeta } = await import('../../api/_lib/analysis-history.js')
const { ANALYSIS_HISTORY_INDEX_KEY, buildAnalysisHistoryIndexPayload, getAnalysisHistoryKey } =
  await import('../../api/_lib/analysis-history-store.js')
const { createFlatDataPathResolver } = await import('../../api/_lib/hybrid-store.js')
const { writeLocalSidecar } = await import('../../api/_lib/local-json-store.js')
const { default: handler } = await import('../../api/brain.js')

const originalCwd = process.cwd()
const originalEnv = {
  GCS_BUCKET_PRIVATE: process.env.GCS_BUCKET_PRIVATE,
  STORAGE_PRIMARY_ANALYSIS_HISTORY: process.env.STORAGE_PRIMARY_ANALYSIS_HISTORY,
  STORAGE_SHADOW_READ_ANALYSIS_HISTORY: process.env.STORAGE_SHADOW_READ_ANALYSIS_HISTORY,
  STORAGE_SHADOW_WRITE_ANALYSIS_HISTORY: process.env.STORAGE_SHADOW_WRITE_ANALYSIS_HISTORY,
}

function buildReport(overrides = {}) {
  return {
    id: 9101,
    date: '2026/06/16',
    time: '14:30',
    analysisStage: 't0-preliminary',
    analysisVersion: 1,
    analysisStatus: 'succeeded',
    aiInsight: 'producer marker fixture',
    ...overrides,
  }
}

function gcsReadResult(payload, generation = '1') {
  return {
    body: Buffer.from(JSON.stringify(payload)),
    contentType: 'application/json',
    generation: String(generation),
  }
}

function transientError(message = 'service unavailable') {
  const error = new Error(message)
  error.code = 503
  error.status = 503
  return error
}

function localPathForKey(key) {
  return createFlatDataPathResolver(path.join(process.cwd(), 'data'))(key)
}

async function writeLocalPayload(key, payload) {
  const filePath = localPathForKey(key)
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8')
  return filePath
}

async function writeRawLocalPayload(key, raw) {
  const filePath = localPathForKey(key)
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, raw, 'utf8')
  return filePath
}

async function writeIndexSidecar({
  remoteGeneration = '41',
  updatedAt = '2026-06-16T01:02:03.000Z',
} = {}) {
  await writeLocalSidecar(localPathForKey(ANALYSIS_HISTORY_INDEX_KEY), {
    remoteBackend: 'gcs',
    remoteGeneration,
    updatedAt,
    gcsKey: ANALYSIS_HISTORY_INDEX_KEY,
    bucketName: 'analysis-history-real-producer',
  })
}

function createMockResponse() {
  return {
    headers: {},
    payload: null,
    statusCode: 200,
    end() {},
    json(payload) {
      this.payload = payload
      return payload
    },
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
  }
}

async function callHistoryHandler() {
  const res = createMockResponse()
  await handler({ method: 'GET', query: { action: 'history' }, headers: {} }, res)
  return res
}

describe('analysis-history real producer storage markers', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'analysis-history-producer-'))
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
    process.env.GCS_BUCKET_PRIVATE = 'analysis-history-real-producer'
    process.env.STORAGE_PRIMARY_ANALYSIS_HISTORY = 'gcs'
    process.env.STORAGE_SHADOW_READ_ANALYSIS_HISTORY = 'false'
    process.env.STORAGE_SHADOW_WRITE_ANALYSIS_HISTORY = 'false'
    gcs.listPrefix.mockResolvedValue({ items: [], cursor: null })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    process.chdir(originalCwd)
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })

  it('marks corrupt local index fallback as graceful degraded local-cache metadata', async () => {
    await writeRawLocalPayload(ANALYSIS_HISTORY_INDEX_KEY, '{not-json')
    gcs.readWithVersion.mockRejectedValueOnce(transientError('index unavailable'))
    const logger = { warn: vi.fn() }

    const result = await readRecentAnalysisHistoryWithMeta({ logger })

    expect(result).toMatchObject({
      history: null,
      storage: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient+local-corrupt',
        writable: false,
        lastKnown: false,
      },
    })
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('local degraded fallback failed'),
      expect.objectContaining({ code: 'LOCAL_CORRUPT' })
    )
  })

  it('carries degraded last-known index metadata from the GCS sidecar', async () => {
    const report = buildReport({ id: 9102 })
    await writeLocalPayload(
      ANALYSIS_HISTORY_INDEX_KEY,
      buildAnalysisHistoryIndexPayload([report], {
        now: new Date('2026-06-16T00:00:00.000Z'),
      })
    )
    await writeIndexSidecar({
      remoteGeneration: '44',
      updatedAt: '2026-06-16T01:02:03.000Z',
    })
    gcs.readWithVersion.mockRejectedValueOnce(transientError('index timeout'))

    const result = await readRecentAnalysisHistoryWithMeta({
      now: new Date('2026-06-16T00:10:00.000Z'),
    })

    expect(result.history).toEqual([expect.objectContaining({ id: 9102 })])
    expect(result.storage).toMatchObject({
      source: 'local-cache',
      degraded: true,
      degradedReason: 'transient',
      cacheUpdatedAt: '2026-06-16T01:02:03.000Z',
      remoteGeneration: '44',
      writable: false,
      lastKnown: true,
    })
  })

  it('turns a remote miss with sidecar evidence into a degraded sidecar marker', async () => {
    await writeIndexSidecar({
      remoteGeneration: '45',
      updatedAt: '2026-06-16T02:03:04.000Z',
    })
    gcs.readWithVersion.mockResolvedValueOnce(null)

    const result = await readRecentAnalysisHistoryWithMeta()

    expect(result).toMatchObject({
      history: null,
      storage: {
        source: 'remote-miss',
        degraded: true,
        degradedReason: 'remote-miss-with-sidecar',
        cacheUpdatedAt: '2026-06-16T02:03:04.000Z',
        remoteGeneration: '45',
        writable: false,
        lastKnown: false,
      },
    })
  })

  it('marks record read failures as analysis-history-record', async () => {
    const report = buildReport({ id: 9103 })
    const recordKey = getAnalysisHistoryKey(report)
    const recordFailure = transientError('record unavailable')
    gcs.readWithVersion.mockResolvedValueOnce(null)
    gcs.listPrefix.mockResolvedValueOnce({
      items: [{ key: recordKey, uploadedAt: '2026-06-16T03:00:00.000Z' }],
      cursor: null,
    })
    gcs.read.mockRejectedValueOnce(recordFailure)

    const result = await readRecentAnalysisHistoryWithMeta()

    expect(gcs.readWithVersion).toHaveBeenCalledWith(
      'analysis-history-real-producer',
      ANALYSIS_HISTORY_INDEX_KEY
    )
    expect(gcs.read).toHaveBeenCalledWith('analysis-history-real-producer', recordKey)
    expect(result).toMatchObject({
      history: null,
      storage: {
        source: 'analysis-history-record',
        degraded: true,
        degradedReason: 'transient',
        writable: false,
        lastKnown: false,
      },
    })
  })

  it('handler returns 503 with the produced degraded marker', async () => {
    await writeIndexSidecar({
      remoteGeneration: '46',
      updatedAt: '2026-06-16T04:05:06.000Z',
    })
    gcs.readWithVersion.mockResolvedValueOnce(null)

    const res = await callHistoryHandler()

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({
      ok: false,
      error: 'storage-unavailable',
      degraded: true,
      storage: {
        source: 'remote-miss',
        degraded: true,
        degradedReason: 'remote-miss-with-sidecar',
        cacheUpdatedAt: '2026-06-16T04:05:06.000Z',
        remoteGeneration: '46',
        writable: false,
        lastKnown: false,
      },
    })
  })

  it('handler returns clean history from a fresh remote index', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-16T00:10:00.000Z'))
    const report = buildReport({ id: 9104 })
    try {
      gcs.readWithVersion.mockResolvedValueOnce(
        gcsReadResult(
          buildAnalysisHistoryIndexPayload([report], {
            now: new Date('2026-06-16T00:00:00.000Z'),
          }),
          '47'
        )
      )

      const res = await callHistoryHandler()

      expect(res.statusCode).toBe(200)
      expect(res.payload).toEqual({
        history: [expect.objectContaining({ id: 9104 })],
      })
    } finally {
      vi.useRealTimers()
    }
  })
})
