// @ts-check

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const FINMIND_BUCKET = 'unit-test-private'
const FINMIND_HEALTH_GCS_KEY = 'health/finmind-tier-health.json'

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

  function createPermissionError() {
    const error = new Error('permission denied')
    error.code = 403
    error.status = 403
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
  }

  function setRawObject(bucketName, key, rawBody, { generation } = {}) {
    objects.set(objectId(bucketName, key), {
      body: Buffer.from(String(rawBody)),
      contentType: 'application/json',
      generation: normalizeGeneration(generation),
    })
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

  function getRawBody(bucketName, key) {
    const object = objects.get(objectId(bucketName, key))
    return object ? object.body.toString('utf8') : null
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
    gcsWriteIfGeneration.mockResolvedValue({ generation: String(nextGeneration++) })
    gcsDeleteMany.mockReset()
    gcsDeleteMany.mockResolvedValue({ deletedKeys: [], missingKeys: [], failedKeys: [] })
    gcsListPrefix.mockReset()
    gcsListPrefix.mockResolvedValue({ items: [], cursor: null })
  }

  reset()

  return {
    createPermissionError,
    createTransientError,
    getRawBody,
    getPayload,
    gcsDeleteMany,
    gcsListPrefix,
    gcsRead,
    gcsReadWithVersion,
    gcsWrite,
    gcsWriteIfGeneration,
    reset,
    setObject,
    setRawObject,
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

import handler from '../../api/cron/finmind-health.js'
import { readFinMindHealth, writeFinMindHealthMarker } from '../../api/_lib/finmind-health-store.js'

const ORIGINAL_ENV = {
  BRIDGE_AUTH_TOKEN: process.env.BRIDGE_AUTH_TOKEN,
  FINMIND_HEALTH_DATA_DIR: process.env.FINMIND_HEALTH_DATA_DIR,
  FINMIND_TOKEN: process.env.FINMIND_TOKEN,
  GCS_BUCKET_PRIVATE: process.env.GCS_BUCKET_PRIVATE,
  STORAGE_PRIMARY_FINMIND_HEALTH: process.env.STORAGE_PRIMARY_FINMIND_HEALTH,
  STORAGE_SHADOW_READ_FINMIND_HEALTH: process.env.STORAGE_SHADOW_READ_FINMIND_HEALTH,
  STORAGE_SHADOW_WRITE_FINMIND_HEALTH: process.env.STORAGE_SHADOW_WRITE_FINMIND_HEALTH,
}

function restoreEnv() {
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value == null) delete process.env[key]
    else process.env[key] = value
  }
}

function createHealthPayload(markerCount) {
  const markers = {}
  for (let index = 1; index <= markerCount; index += 1) {
    const key = `existing-marker-${index}`
    markers[key] = {
      key,
      severity: 'info',
      checkedAt: `2026-06-${String(index).padStart(2, '0')}T00:00:00.000Z`,
      updatedAt: `2026-06-${String(index).padStart(2, '0')}T00:00:00.000Z`,
    }
  }

  return {
    schemaVersion: 1,
    updatedAt: '2026-06-01T00:00:00.000Z',
    markers,
  }
}

function markerCount(payload) {
  return Object.keys(payload?.markers || {}).length
}

function gcsWriteCallsWithOneMarker() {
  return gcs.gcsWrite.mock.calls.filter((call) => {
    const payload = JSON.parse(String(call[2]))
    return markerCount(payload) === 1
  })
}

function jsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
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

async function useRemoteFinMindHealthStore() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'finmind-health-api-'))
  process.env.BRIDGE_AUTH_TOKEN = 'bridge-token-for-finmind-health-tests'
  process.env.FINMIND_HEALTH_DATA_DIR = tempDir
  process.env.FINMIND_TOKEN = 'finmind-token-for-tests'
  process.env.GCS_BUCKET_PRIVATE = FINMIND_BUCKET
  process.env.STORAGE_PRIMARY_FINMIND_HEALTH = 'gcs'
  process.env.STORAGE_SHADOW_READ_FINMIND_HEALTH = 'false'
  process.env.STORAGE_SHADOW_WRITE_FINMIND_HEALTH = 'false'
  return async () => {
    await rm(tempDir, { recursive: true, force: true })
  }
}

describe('finmind-health remote-authority GCS flip', () => {
  let cleanupTempDir = async () => {}

  beforeEach(async () => {
    gcs.reset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanupTempDir = await useRemoteFinMindHealthStore()
  })

  afterEach(async () => {
    await cleanupTempDir()
    cleanupTempDir = async () => {}
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    restoreEnv()
  })

  it('aborts marker writes on transient GCS pre-write read failures without truncating seeded markers', async () => {
    const seededPayload = createHealthPayload(5)
    gcs.setObject(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY, seededPayload, { generation: '5' })
    gcs.setReadError(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY, gcs.createTransientError())

    await expect(readFinMindHealth()).rejects.toThrow('service unavailable')
    await expect(
      writeFinMindHealthMarker(
        {
          key: 'incoming-marker',
          severity: 'critical',
          checkedAt: '2026-06-16T00:00:00.000Z',
        },
        { logger: { warn: vi.fn() } }
      )
    ).rejects.toThrow('service unavailable')

    expect(gcs.gcsWrite).not.toHaveBeenCalled()
    expect(gcsWriteCallsWithOneMarker()).toEqual([])
    expect(gcs.getPayload(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY)).toEqual(seededPayload)
    expect(markerCount(gcs.getPayload(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY))).toBe(5)
  })

  it('aborts marker writes on corrupt remote JSON without replacing it with only the incoming marker', async () => {
    gcs.setRawObject(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY, '{invalid', {
      generation: '5',
    })

    const expectedError = {
      code: 'REMOTE_CORRUPT',
      backend: 'gcs',
      key: FINMIND_HEALTH_GCS_KEY,
      cause: expect.any(SyntaxError),
    }
    await expect(readFinMindHealth()).rejects.toMatchObject(expectedError)
    await expect(
      writeFinMindHealthMarker(
        {
          key: 'incoming-marker',
          severity: 'critical',
          checkedAt: '2026-06-16T00:00:00.000Z',
        },
        { logger: { warn: vi.fn() } }
      )
    ).rejects.toMatchObject(expectedError)

    expect(gcs.gcsWrite).not.toHaveBeenCalled()
    expect(gcs.gcsWriteIfGeneration).not.toHaveBeenCalled()
    expect(gcsWriteCallsWithOneMarker()).toEqual([])
    expect(gcs.getRawBody(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY)).toBe('{invalid')
  })

  it('aborts marker writes on permission-denied GCS reads without truncating seeded markers', async () => {
    const seededPayload = createHealthPayload(5)
    gcs.setObject(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY, seededPayload, { generation: '5' })
    gcs.setReadError(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY, gcs.createPermissionError())

    await expect(readFinMindHealth()).rejects.toThrow('permission denied')
    await expect(
      writeFinMindHealthMarker(
        {
          key: 'incoming-marker',
          severity: 'critical',
          checkedAt: '2026-06-16T00:00:00.000Z',
        },
        { logger: { warn: vi.fn() } }
      )
    ).rejects.toThrow('permission denied')

    expect(gcs.gcsWrite).not.toHaveBeenCalled()
    expect(gcsWriteCallsWithOneMarker()).toEqual([])
    expect(gcs.getPayload(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY)).toEqual(seededPayload)
    expect(markerCount(gcs.getPayload(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY))).toBe(5)
  })

  it('treats a clean remote miss as null and starts a fresh marker file', async () => {
    await expect(readFinMindHealth()).resolves.toBeNull()

    await writeFinMindHealthMarker({
      key: 'fresh-marker',
      severity: 'info',
      checkedAt: '2026-06-16T00:00:00.000Z',
    })

    const payload = gcs.getPayload(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY)
    expect(payload).toEqual(
      expect.objectContaining({
        schemaVersion: 1,
        markers: {
          'fresh-marker': expect.objectContaining({
            key: 'fresh-marker',
            severity: 'info',
          }),
        },
      })
    )
    expect(markerCount(payload)).toBe(1)
    expect(gcs.gcsWrite).toHaveBeenCalledTimes(1)
  })

  it('merges a normal remote hit with the incoming marker', async () => {
    gcs.setObject(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY, createHealthPayload(5), {
      generation: '5',
    })

    await writeFinMindHealthMarker({
      key: 'incoming-marker',
      severity: 'warning',
      checkedAt: '2026-06-16T00:00:00.000Z',
    })

    const payload = gcs.getPayload(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY)
    expect(markerCount(payload)).toBe(6)
    expect(payload.markers).toEqual(
      expect.objectContaining({
        'existing-marker-1': expect.objectContaining({ key: 'existing-marker-1' }),
        'existing-marker-5': expect.objectContaining({ key: 'existing-marker-5' }),
        'incoming-marker': expect.objectContaining({
          key: 'incoming-marker',
          severity: 'warning',
        }),
      })
    )
    expect(gcs.gcsWrite).toHaveBeenCalledTimes(1)
  })

  it('surfaces cron handler read failures as 500 and swallows failed failure-marker writes', async () => {
    const seededPayload = createHealthPayload(5)
    gcs.setObject(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY, seededPayload, { generation: '5' })
    gcs.setReadError(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY, gcs.createTransientError())
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          status: 200,
          level_title: 'Free',
          BackerInfo: {
            subscription_expired_date: '2026-06-30',
          },
        })
      )
    )

    const res = createMockResponse()
    await handler(
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer bridge-token-for-finmind-health-tests',
        },
      },
      res
    )

    expect(res.statusCode).toBe(500)
    expect(res.body).toEqual({ ok: false, error: 'FinMind health check failed' })
    expect(gcs.gcsRead).toHaveBeenCalledTimes(2)
    expect(gcs.gcsRead.mock.calls).toEqual([
      [FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY],
      [FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY],
    ])
    expect(gcs.gcsWrite).not.toHaveBeenCalled()
    expect(gcsWriteCallsWithOneMarker()).toEqual([])
    expect(gcs.getPayload(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY)).toEqual(seededPayload)
    expect(markerCount(gcs.getPayload(FINMIND_BUCKET, FINMIND_HEALTH_GCS_KEY))).toBe(5)
  })
})
