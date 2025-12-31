// @ts-check

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const BUCKET = 'unit-test-private'
const KEY = 'silent-drop-mutes.json'
const NOW = new Date('2026-06-16T00:00:00.000Z')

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

  function createTransientError() {
    const error = new Error('service unavailable')
    error.code = 503
    error.status = 503
    return error
  }

  function createPreconditionError() {
    const error = new Error('precondition failed')
    error.code = 'PRECONDITION_FAILED'
    error.status = 412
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
    if (!existing && expected !== 0) throw createPreconditionError()
    if (existing && Number(existing.generation) !== expected) throw createPreconditionError()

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
    createPreconditionError,
    createTransientError,
    getPayload,
    gcsDeleteMany,
    gcsListPrefix,
    gcsRead,
    gcsReadWithVersion,
    gcsWrite,
    gcsWriteIfGeneration,
    reset,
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
  addSilentDropMute,
  listActiveSilentDropMutes,
} from '../../api/_lib/silent-drop-mute-store.js'
import { buildSilentDropLogSummary } from '../../api/_lib/silent-drop-log-summary.js'
import { handler as muteHandler } from '../../api/silent-drop-mute.js'

const ORIGINAL_ENV = {
  GCS_BUCKET_PRIVATE: process.env.GCS_BUCKET_PRIVATE,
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

function createMute(index, overrides = {}) {
  return {
    source: `source-${index}`,
    reason: `reason-${index}`,
    dataset: `dataset-${index}`,
    expiresAt: '2026-06-18T00:00:00.000Z',
    addedAt: '2026-06-15T00:00:00.000Z',
    addedBy: 'seed',
    ...overrides,
  }
}

function createPayload(entries) {
  return {
    schemaVersion: 1,
    key: KEY,
    updatedAt: '2026-06-15T00:00:00.000Z',
    entries,
  }
}

function createMockResponse() {
  return {
    statusCode: 200,
    body: null,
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

function activeReasons(payload) {
  return (payload?.entries || []).map((entry) => entry.reason).sort()
}

async function useRemoteSilentDropMuteStore() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'silent-drop-mute-api-'))
  process.chdir(tempDir)
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
  process.env.GCS_BUCKET_PRIVATE = BUCKET
  process.env.STORAGE_PRIMARY_SILENT_DROP_MUTE = 'gcs'
  process.env.STORAGE_SHADOW_READ_SILENT_DROP_MUTE = 'false'
  process.env.STORAGE_SHADOW_WRITE_SILENT_DROP_MUTE = 'false'
  return async () => {
    process.chdir(ORIGINAL_CWD)
    await rm(tempDir, { recursive: true, force: true })
  }
}

describe('api/_lib/silent-drop-mute-store remote-authority GCS flip', () => {
  let cleanupTempDir = async () => {}

  beforeEach(async () => {
    gcs.reset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanupTempDir = await useRemoteSilentDropMuteStore()
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await cleanupTempDir()
    cleanupTempDir = async () => {}
    vi.restoreAllMocks()
    restoreEnv()
  })

  it('fails closed on transient reads without overwriting an existing mute table', async () => {
    const seededPayload = createPayload([1, 2, 3, 4, 5].map((index) => createMute(index)))
    gcs.setObject(BUCKET, KEY, seededPayload, { generation: '5' })
    gcs.setReadError(BUCKET, KEY, gcs.createTransientError())

    await expect(
      addSilentDropMute(
        {
          source: 'incoming-source',
          reason: 'incoming-reason',
          dataset: 'incoming-dataset',
          durationMs: 60_000,
        },
        { now: NOW, addedBy: 'operator' }
      )
    ).rejects.toMatchObject({
      reason: 'mute-read-failed',
      skipped: true,
      status: 503,
    })

    expect(gcs.gcsWriteIfGeneration).not.toHaveBeenCalled()
    expect(gcs.gcsWrite).not.toHaveBeenCalled()
    expect(gcs.getPayload(BUCKET, KEY)).toEqual(seededPayload)
    expect(activeReasons(gcs.getPayload(BUCKET, KEY))).toEqual([
      'reason-1',
      'reason-2',
      'reason-3',
      'reason-4',
      'reason-5',
    ])
  })

  it('surfaces handler read failures as an explicit fail-closed response', async () => {
    gcs.setObject(BUCKET, KEY, createPayload([createMute(1)]), { generation: '5' })
    gcs.setReadError(BUCKET, KEY, gcs.createTransientError())
    const res = createMockResponse()

    await muteHandler(
      {
        method: 'POST',
        body: { source: 'incoming-source', reason: 'incoming-reason', durationMs: 60_000 },
        headers: {},
      },
      res
    )

    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({
      ok: false,
      error: 'mute-read-failed',
      reason: 'mute-read-failed',
      skipped: true,
    })
    expect(gcs.gcsWriteIfGeneration).not.toHaveBeenCalled()
  })

  it('serves degraded last-known mutes on transient list reads and clean miss as empty', async () => {
    const seededPayload = createPayload([1, 2, 3, 4, 5].map((index) => createMute(index)))
    gcs.setObject(BUCKET, KEY, seededPayload, { generation: '5' })

    const promoted = await listActiveSilentDropMutes({ now: NOW, envReasons: '' })
    expect(promoted.dynamicMutes).toHaveLength(5)
    expect(promoted.degraded).toBe(false)

    gcs.setReadError(BUCKET, KEY, gcs.createTransientError())
    const degraded = await listActiveSilentDropMutes({ now: NOW, envReasons: '' })

    expect(degraded.dynamicMutes).toHaveLength(5)
    expect(degraded.activeMutes).not.toEqual([])
    expect(degraded.degraded).toBe(true)
    expect(degraded.storage).toMatchObject({
      source: 'local-cache',
      degraded: true,
      degradedReason: 'transient',
      writable: false,
      lastKnown: true,
    })

    gcs.reset()
    const cleanMiss = await listActiveSilentDropMutes({ now: NOW, envReasons: '' })

    expect(cleanMiss.dynamicMutes).toEqual([])
    expect(cleanMiss.activeMutes).toEqual([])
    expect(cleanMiss.degraded).toBe(false)
    expect(cleanMiss.storage).toMatchObject({
      source: 'miss',
      degraded: false,
      lastKnown: false,
    })
  })

  it('fails closed on transient list reads when there is no last-known cache', async () => {
    gcs.setReadError(BUCKET, KEY, gcs.createTransientError())

    let result
    let thrown
    try {
      result = await listActiveSilentDropMutes({ now: NOW, envReasons: '' })
    } catch (error) {
      thrown = error
    }

    expect(result).toBeUndefined()
    expect(thrown).toMatchObject({
      code: 'SILENT_DROP_MUTE_READ_FAILED',
      reason: 'mute-read-failed',
      skipped: true,
      status: 503,
    })
    expect(thrown.message).toBe('mute-read-failed')
    expect(thrown.message).not.toBe('service unavailable')
    expect(gcs.gcsWriteIfGeneration).not.toHaveBeenCalled()
    expect(gcs.gcsWrite).not.toHaveBeenCalled()
    expect(gcs.getPayload(BUCKET, KEY)).toBeNull()
  })

  it('keeps muted summary alarms muted when list reads use degraded last-known cache', async () => {
    const seededPayload = createPayload([
      createMute(1, {
        source: 'twse',
        reason: '5xx',
        dataset: 'stock-day',
      }),
    ])
    gcs.setObject(BUCKET, KEY, seededPayload, { generation: '5' })
    await listActiveSilentDropMutes({ now: NOW, envReasons: '' })
    gcs.setReadError(BUCKET, KEY, gcs.createTransientError())

    const summary = await buildSilentDropLogSummary({
      date: '2026-06-16',
      now: NOW,
      envReasons: '',
      store: {
        readWithMeta: vi.fn(async () => ({
          payload: {
            date: '2026-06-16',
            entries: [
              {
                ts: '2026-06-16T00:00:00.000Z',
                source: 'twse',
                reason: '5xx',
                dataset: 'stock-day',
                status: 503,
              },
            ],
          },
          meta: {
            source: 'remote',
            degraded: false,
            degradedReason: null,
            cacheUpdatedAt: null,
            remoteGeneration: '9',
            writable: true,
          },
        })),
      },
    })

    expect(summary).toMatchObject({
      mutedEntries: 1,
      alarmEntries: 0,
      muteDegraded: true,
      muteStorage: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        writable: false,
        lastKnown: true,
      },
    })
    expect(summary.topEvents[0]).toMatchObject({
      muted: true,
      muteAddedBy: 'seed',
    })
  })

  it('creates the first mute on a clean remote miss with a null-token GCS create', async () => {
    const result = await addSilentDropMute(
      {
        source: 'twse',
        reason: '5xx',
        dataset: 'stock-day',
        durationMs: 60_000,
      },
      { now: NOW, addedBy: 'operator' }
    )

    expect(result).toMatchObject({ ok: true, attempts: 1 })
    expect(gcs.gcsWriteIfGeneration).toHaveBeenCalledTimes(1)
    expect(gcs.gcsWriteIfGeneration.mock.calls[0][3]).toBe(0)
    expect(gcs.getPayload(BUCKET, KEY).entries).toEqual([
      expect.objectContaining({
        source: 'twse',
        reason: '5xx',
        dataset: 'stock-day',
        addedBy: 'operator',
      }),
    ])
  })

  it('merges a normal remote hit with the incoming mute without dropping existing mutes', async () => {
    const seededPayload = createPayload([1, 2, 3, 4, 5].map((index) => createMute(index)))
    gcs.setObject(BUCKET, KEY, seededPayload, { generation: '7' })

    const result = await addSilentDropMute(
      {
        source: 'incoming-source',
        reason: 'incoming-reason',
        dataset: 'incoming-dataset',
        durationMs: 60_000,
      },
      { now: NOW, addedBy: 'operator' }
    )

    expect(result).toMatchObject({ ok: true, attempts: 1 })
    expect(gcs.gcsWriteIfGeneration.mock.calls[0][3]).toBe(7)
    expect(activeReasons(gcs.getPayload(BUCKET, KEY))).toEqual([
      'incoming-reason',
      'reason-1',
      'reason-2',
      'reason-3',
      'reason-4',
      'reason-5',
    ])
  })

  it('converts a GCS 412 into VERSION_CONFLICT and re-reads before retrying', async () => {
    const existing = createMute(1, { reason: 'existing-reason' })
    const concurrent = createMute(2, { reason: 'concurrent-reason' })
    gcs.setObject(BUCKET, KEY, createPayload([existing]), { generation: '5' })
    gcs.gcsWriteIfGeneration.mockImplementationOnce(async (bucketName, key, _body, expected) => {
      expect(expected).toBe(5)
      gcs.setObject(bucketName, key, createPayload([existing, concurrent]), { generation: '6' })
      throw gcs.createPreconditionError()
    })

    const result = await addSilentDropMute(
      {
        source: 'incoming-source',
        reason: 'incoming-reason',
        dataset: 'incoming-dataset',
        durationMs: 60_000,
      },
      { now: NOW, addedBy: 'operator' }
    )

    expect(result).toMatchObject({ ok: true, attempts: 2 })
    expect(gcs.gcsReadWithVersion).toHaveBeenCalledTimes(2)
    expect(gcs.gcsWriteIfGeneration.mock.calls.map((call) => call[3])).toEqual([5, 6])
    expect(gcs.gcsWriteIfGeneration.mock.calls[1][3]).toBe(6)
    expect(gcs.gcsWriteIfGeneration.mock.calls[1][3]).not.toBe(5)
    const retryPayload = JSON.parse(gcs.gcsWriteIfGeneration.mock.calls[1][2])
    expect(activeReasons(retryPayload)).toEqual([
      'concurrent-reason',
      'existing-reason',
      'incoming-reason',
    ])
    expect(retryPayload.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'existing-reason' }),
        expect.objectContaining({ reason: 'concurrent-reason' }),
        expect.objectContaining({ reason: 'incoming-reason' }),
      ])
    )
    expect(activeReasons(gcs.getPayload(BUCKET, KEY))).toEqual([
      'concurrent-reason',
      'existing-reason',
      'incoming-reason',
    ])
  })
})
