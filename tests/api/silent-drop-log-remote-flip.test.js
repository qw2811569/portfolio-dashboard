// @ts-check

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createFlatDataPathResolver, writeLocalSidecar } from '../../api/_lib/local-json-store.js'

const SILENT_DROP_BUCKET = 'unit-test-private'

const gcs = vi.hoisted(() => {
  const objects = new Map()
  const readErrors = new Map()
  const gcsRead = vi.fn()
  const gcsReadWithVersion = vi.fn()
  const gcsWrite = vi.fn()
  const gcsWriteIfGeneration = vi.fn()
  const gcsDeleteMany = vi.fn()
  const gcsListPrefix = vi.fn()
  let nextGeneration = 1

  function objectId(bucketName, key) {
    return `${bucketName}/${key}`
  }

  function serializePayload(payload) {
    return Buffer.from(JSON.stringify(payload))
  }

  function createGcsError(kind = 'transient') {
    if (kind === 'precondition') {
      const error = new Error('precondition failed')
      error.code = 'PRECONDITION_FAILED'
      error.status = 412
      return error
    }

    const error = new Error('service unavailable')
    error.code = 503
    error.status = 503
    return error
  }

  function normalizeGeneration(value) {
    const generation = String(value ?? nextGeneration).trim() || String(nextGeneration)
    const numeric = Number(generation)
    nextGeneration = Math.max(
      nextGeneration,
      Number.isFinite(numeric) ? numeric + 1 : nextGeneration + 1
    )
    return generation
  }

  function setObject(bucketName, key, payload, { generation } = {}) {
    objects.set(objectId(bucketName, key), {
      body: serializePayload(payload),
      contentType: 'application/json',
      generation: normalizeGeneration(generation),
    })
    readErrors.delete(objectId(bucketName, key))
  }

  function setCleanMiss(bucketName, key) {
    objects.delete(objectId(bucketName, key))
    readErrors.delete(objectId(bucketName, key))
  }

  function setReadError(bucketName, key, error) {
    readErrors.set(objectId(bucketName, key), error)
  }

  function readObject(bucketName, key) {
    const error = readErrors.get(objectId(bucketName, key))
    if (error) throw error
    const object = objects.get(objectId(bucketName, key))
    if (!object) return null
    return {
      body: Buffer.from(object.body),
      contentType: object.contentType,
      generation: object.generation,
    }
  }

  function getPayload(bucketName, key) {
    const object = objects.get(objectId(bucketName, key))
    return object ? JSON.parse(object.body.toString('utf8')) : null
  }

  async function writeIfGenerationImpl(bucketName, key, body, expectedGeneration, opts = {}) {
    const id = objectId(bucketName, key)
    const existing = objects.get(id)
    const expected = Number(expectedGeneration)
    if (!existing && expected !== 0) throw createGcsError('precondition')
    if (existing && Number(existing.generation) !== expected) throw createGcsError('precondition')

    const generation = String(nextGeneration)
    nextGeneration += 1
    objects.set(id, {
      body: Buffer.from(String(body)),
      contentType: opts.contentType || 'application/json',
      generation,
    })
    return { bucketName, key, generation }
  }

  function reset() {
    objects.clear()
    readErrors.clear()
    nextGeneration = 1
    gcsRead.mockReset()
    gcsRead.mockImplementation(async (bucketName, key) => readObject(bucketName, key))
    gcsReadWithVersion.mockReset()
    gcsReadWithVersion.mockImplementation(async (bucketName, key) => readObject(bucketName, key))
    gcsWrite.mockReset()
    gcsWrite.mockImplementation(async (bucketName, key, body, opts = {}) => {
      const generation = String(nextGeneration)
      nextGeneration += 1
      objects.set(objectId(bucketName, key), {
        body: Buffer.from(String(body)),
        contentType: opts.contentType || 'application/json',
        generation,
      })
      return { bucketName, key, generation }
    })
    gcsWriteIfGeneration.mockReset()
    gcsWriteIfGeneration.mockImplementation(writeIfGenerationImpl)
    gcsDeleteMany.mockReset()
    gcsDeleteMany.mockResolvedValue({ deletedKeys: [], missingKeys: [], failedKeys: [] })
    gcsListPrefix.mockReset()
    gcsListPrefix.mockResolvedValue({ items: [], cursor: null })
  }

  reset()

  return {
    createGcsError,
    getPayload,
    gcsDeleteMany,
    gcsListPrefix,
    gcsRead,
    gcsReadWithVersion,
    gcsWrite,
    gcsWriteIfGeneration,
    reset,
    setCleanMiss,
    setObject,
    setReadError,
  }
})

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
  appendSilentDropLog,
  getSilentDropLogKey,
  recordSilentDrop,
} from '../../api/_lib/silentDropLog.js'
import { handler as summaryHandler } from '../../api/silent-drop-log-summary.js'

const ORIGINAL_ENV = {
  GCS_BUCKET_PRIVATE: process.env.GCS_BUCKET_PRIVATE,
  STORAGE_PRIMARY_SILENT_DROP_LOG: process.env.STORAGE_PRIMARY_SILENT_DROP_LOG,
  STORAGE_SHADOW_READ_SILENT_DROP_LOG: process.env.STORAGE_SHADOW_READ_SILENT_DROP_LOG,
  STORAGE_SHADOW_WRITE_SILENT_DROP_LOG: process.env.STORAGE_SHADOW_WRITE_SILENT_DROP_LOG,
  STORAGE_PRIMARY_SILENT_DROP_MUTE: process.env.STORAGE_PRIMARY_SILENT_DROP_MUTE,
  STORAGE_SHADOW_READ_SILENT_DROP_MUTE: process.env.STORAGE_SHADOW_READ_SILENT_DROP_MUTE,
  STORAGE_SHADOW_WRITE_SILENT_DROP_MUTE: process.env.STORAGE_SHADOW_WRITE_SILENT_DROP_MUTE,
}
const ORIGINAL_CWD = process.cwd()

function restoreEnv() {
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value == null) delete process.env[key]
    else process.env[key] = value
  }
}

function createMockResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    },
  }
}

function createLogPayload(key, now, entries = []) {
  const date = key
    .split('/')
    .at(-1)
    ?.replace(/\.json$/u, '')
  const month = key.split('/').at(-2)
  return {
    schemaVersion: 1,
    key,
    date,
    month,
    updatedAt: new Date(now).toISOString(),
    truncatedCount: 0,
    entries,
  }
}

function createEntry(context, now, overrides = {}) {
  return {
    ts: new Date(now).toISOString(),
    context,
    source: 'twse',
    reason: 'timeout',
    status: 503,
    endpoint: null,
    method: 'GET',
    attempts: 1,
    durationMs: 1200,
    timeoutMs: 8000,
    code: '2330',
    dataset: 'twse-stock-day-all',
    error: null,
    stack: null,
    ...overrides,
  }
}

function resolveLocalLogPath(key) {
  return createFlatDataPathResolver(path.join(process.cwd(), 'data'))(key)
}

describe('silentDropLog remote-authority GCS flip', () => {
  let cleanupTempDir = async () => {}
  const now = new Date('2026-06-16T01:02:03.000Z')

  beforeEach(async () => {
    gcs.reset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'silent-drop-remote-'))
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
    process.env.GCS_BUCKET_PRIVATE = SILENT_DROP_BUCKET
    process.env.STORAGE_PRIMARY_SILENT_DROP_LOG = 'gcs'
    process.env.STORAGE_SHADOW_READ_SILENT_DROP_LOG = 'false'
    process.env.STORAGE_SHADOW_WRITE_SILENT_DROP_LOG = 'false'
    process.env.STORAGE_PRIMARY_SILENT_DROP_MUTE = 'local'
    process.env.STORAGE_SHADOW_READ_SILENT_DROP_MUTE = 'false'
    process.env.STORAGE_SHADOW_WRITE_SILENT_DROP_MUTE = 'false'
    cleanupTempDir = async () => {
      process.chdir(ORIGINAL_CWD)
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await cleanupTempDir()
    cleanupTempDir = async () => {}
    restoreEnv()
    vi.restoreAllMocks()
  })

  it('skips append on transient GCS read throw without overwriting the existing daily log', async () => {
    const key = getSilentDropLogKey(now)
    const existingPayload = createLogPayload(key, now, [createEntry('existing', now)])
    gcs.setObject(SILENT_DROP_BUCKET, key, existingPayload, { generation: '5' })
    gcs.setReadError(SILENT_DROP_BUCKET, key, gcs.createGcsError('transient'))
    const logger = { warn: vi.fn() }

    const result = await recordSilentDrop(
      {
        context: 'incoming',
        source: 'twse',
        reason: 'timeout',
        status: 503,
        dataset: 'twse-stock-day-all',
      },
      { now, logger }
    )

    expect(result).toMatchObject({
      skipped: true,
      reason: 'log-read-failed',
    })
    expect(result.reason).not.toBe('empty log')
    expect(gcs.gcsWriteIfGeneration).not.toHaveBeenCalled()
    expect(gcs.getPayload(SILENT_DROP_BUCKET, key)).toEqual(existingPayload)
    expect(gcs.getPayload(SILENT_DROP_BUCKET, key).entries).toHaveLength(1)
  })

  it('PB-1 skips transient clean-miss read failures instead of creating from an empty base', async () => {
    const key = getSilentDropLogKey(now)
    gcs.setCleanMiss(SILENT_DROP_BUCKET, key)
    gcs.setReadError(SILENT_DROP_BUCKET, key, gcs.createGcsError('transient'))
    const logger = { warn: vi.fn() }

    await expect(
      appendSilentDropLog(
        {
          context: 'clean-miss-transient',
          source: 'twse',
          reason: '5xx',
          status: 503,
        },
        { now, logger }
      )
    ).rejects.toMatchObject({ code: 'LOG_READ_FAILED' })

    expect(gcs.gcsWriteIfGeneration).not.toHaveBeenCalled()
    expect(gcs.getPayload(SILENT_DROP_BUCKET, key)).toBeNull()

    const result = await recordSilentDrop(
      {
        context: 'clean-miss-transient',
        source: 'twse',
        reason: 'timeout',
        status: 503,
        dataset: 'twse-stock-day-all',
      },
      { now, logger }
    )

    expect(result).toMatchObject({
      skipped: true,
      reason: 'log-read-failed',
    })
    expect(gcs.gcsWriteIfGeneration).not.toHaveBeenCalled()
    expect(gcs.getPayload(SILENT_DROP_BUCKET, key)).toBeNull()
  })

  it('creates a new daily log on clean GCS miss using null-token create-only CAS', async () => {
    const key = getSilentDropLogKey(now)

    const result = await appendSilentDropLog(
      {
        context: 'clean-miss',
        source: 'twse',
        reason: '5xx',
        status: 503,
      },
      { now, logger: { warn: vi.fn() } }
    )

    expect(result).toMatchObject({ key, count: 1, truncatedCount: 0 })
    expect(gcs.gcsWriteIfGeneration.mock.calls[0][3]).toBe(0)
    expect(gcs.getPayload(SILENT_DROP_BUCKET, key)).toMatchObject({
      key,
      date: '2026-06-16',
      entries: [expect.objectContaining({ context: 'clean-miss', reason: '5xx' })],
    })
  })

  it('appends to an authoritative GCS hit without dropping existing entries', async () => {
    const key = getSilentDropLogKey(now)
    gcs.setObject(
      SILENT_DROP_BUCKET,
      key,
      createLogPayload(key, now, [createEntry('existing', now)]),
      { generation: '7' }
    )

    const result = await appendSilentDropLog(
      {
        context: 'incoming',
        source: 'finmind',
        reason: 'quota-exceeded',
      },
      { now, logger: { warn: vi.fn() } }
    )

    expect(result).toMatchObject({ key, count: 2 })
    expect(gcs.gcsWriteIfGeneration.mock.calls[0][3]).toBe(7)
    expect(gcs.getPayload(SILENT_DROP_BUCKET, key).entries.map((entry) => entry.context)).toEqual([
      'existing',
      'incoming',
    ])
  })

  it('serves in-window summary last-known degraded and returns explicit stale error on clean miss', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    const key = getSilentDropLogKey(now)
    gcs.setObject(
      SILENT_DROP_BUCKET,
      key,
      createLogPayload(key, now, [createEntry('summary-last-known', now)]),
      { generation: '8' }
    )

    const first = createMockResponse()
    await summaryHandler({ method: 'GET', query: { date: '2026-06-16' }, headers: {} }, first)
    expect(first.statusCode).toBe(200)
    expect(first.body).toMatchObject({
      ok: true,
      degraded: false,
      totalEntries: 1,
      storage: {
        source: 'remote',
        degraded: false,
        remoteGeneration: '8',
      },
    })

    await writeLocalSidecar(resolveLocalLogPath(key), {
      remoteGeneration: '8',
      remoteBackend: 'gcs',
      updatedAt: '2026-06-12T00:00:00.000Z',
      gcsKey: key,
      bucketName: SILENT_DROP_BUCKET,
    })
    gcs.setReadError(SILENT_DROP_BUCKET, key, gcs.createGcsError('transient'))
    const degraded = createMockResponse()
    await summaryHandler({ method: 'GET', query: { date: '2026-06-16' }, headers: {} }, degraded)

    expect(degraded.statusCode).toBe(200)
    expect(degraded.body).toMatchObject({
      ok: true,
      degraded: true,
      degradedReason: 'transient',
      totalEntries: 1,
      sources: [expect.objectContaining({ source: 'twse', count: 1 })],
      storage: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        lastKnown: true,
        writable: false,
        freshness: {
          action: 'serve',
        },
      },
    })

    gcs.setCleanMiss(SILENT_DROP_BUCKET, key)
    const miss = createMockResponse()
    await summaryHandler({ method: 'GET', query: { date: '2026-06-16' }, headers: {} }, miss)

    expect(miss.statusCode).toBe(503)
    expect(miss.body).toMatchObject({
      ok: false,
      error: 'summary-stale',
      freshness: {
        action: 'reject',
        reason: 'payload-missing',
      },
      storage: {
        source: 'remote-miss',
        degraded: false,
        freshness: {
          action: 'reject',
          reason: 'payload-missing',
        },
      },
    })
  })

  it('returns summary-stale 503 when the degraded local cache exceeds the freshness window', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    const key = getSilentDropLogKey(now)
    gcs.setObject(
      SILENT_DROP_BUCKET,
      key,
      createLogPayload(key, now, [createEntry('summary-stale-cache', now)]),
      { generation: '8' }
    )

    const first = createMockResponse()
    await summaryHandler({ method: 'GET', query: { date: '2026-06-16' }, headers: {} }, first)
    expect(first.statusCode).toBe(200)

    await writeLocalSidecar(resolveLocalLogPath(key), {
      remoteGeneration: '8',
      remoteBackend: 'gcs',
      updatedAt: '2026-06-10T00:00:00.000Z',
      gcsKey: key,
      bucketName: SILENT_DROP_BUCKET,
    })
    gcs.setReadError(SILENT_DROP_BUCKET, key, gcs.createGcsError('transient'))

    const stale = createMockResponse()
    await summaryHandler({ method: 'GET', query: { date: '2026-06-16' }, headers: {} }, stale)

    expect(stale.statusCode).toBe(503)
    expect(stale.body).toMatchObject({
      ok: false,
      error: 'summary-stale',
      freshness: {
        action: 'reject',
        asOf: '2026-06-16',
        reason: 'storage-too-old',
      },
      storage: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        lastKnown: true,
        writable: false,
        freshness: {
          action: 'reject',
          asOf: '2026-06-16',
          reason: 'storage-too-old',
        },
      },
    })
  })

  it('converts GCS 412 into VERSION_CONFLICT and re-reads before retrying', async () => {
    const key = getSilentDropLogKey(now)
    const existing = createEntry('existing', now)
    const concurrent = createEntry('concurrent', now)
    gcs.setObject(SILENT_DROP_BUCKET, key, createLogPayload(key, now, [existing]), {
      generation: '5',
    })
    gcs.gcsWriteIfGeneration.mockImplementationOnce(
      async (bucketName, objectKey, _body, expected) => {
        expect(expected).toBe(5)
        gcs.setObject(
          bucketName,
          objectKey,
          createLogPayload(objectKey, now, [existing, concurrent]),
          {
            generation: '6',
          }
        )
        throw gcs.createGcsError('precondition')
      }
    )

    const result = await appendSilentDropLog(
      {
        context: 'incoming',
        source: 'twse',
        reason: 'network',
      },
      { now, logger: { warn: vi.fn() } }
    )

    expect(result).toMatchObject({ key, count: 3 })
    expect(gcs.gcsReadWithVersion).toHaveBeenCalledTimes(2)
    expect(gcs.gcsWriteIfGeneration.mock.calls.map((call) => call[3])).toEqual([5, 6])
    expect(
      gcs
        .getPayload(SILENT_DROP_BUCKET, key)
        .entries.map((entry) => entry.context)
        .sort()
    ).toEqual(['concurrent', 'existing', 'incoming'])
  })

  it('retries concurrent clean-miss gen0 creates after one writer wins generation 1', async () => {
    const key = getSilentDropLogKey(now)
    gcs.gcsReadWithVersion.mockResolvedValueOnce(null).mockResolvedValueOnce(null)

    const [left, right] = await Promise.all([
      appendSilentDropLog(
        {
          context: 'clean-miss-left',
          source: 'twse',
          reason: 'timeout',
        },
        { now, logger: { warn: vi.fn() } }
      ),
      appendSilentDropLog(
        {
          context: 'clean-miss-right',
          source: 'twse',
          reason: 'network',
        },
        { now, logger: { warn: vi.fn() } }
      ),
    ])

    expect([left.count, right.count].sort()).toEqual([1, 2])
    expect(gcs.gcsReadWithVersion).toHaveBeenCalledTimes(3)
    expect(gcs.gcsWriteIfGeneration.mock.calls.map((call) => call[3])).toEqual([0, 0, 1])
    expect(gcs.getPayload(SILENT_DROP_BUCKET, key)).toMatchObject({
      key,
      entries: expect.arrayContaining([
        expect.objectContaining({ context: 'clean-miss-left' }),
        expect.objectContaining({ context: 'clean-miss-right' }),
      ]),
    })
  })
})
