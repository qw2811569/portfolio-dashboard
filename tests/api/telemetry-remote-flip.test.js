// @ts-check

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TELEMETRY_BUCKET = 'unit-test-private'
const TELEMETRY_KEY = 'telemetry-events.json'
const INTRADAY_MAX_SERVE_MS = 60 * 60 * 1000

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

import handler, { _resetTelemetryRateLimiterForTest } from '../../api/telemetry.js'
import {
  createDiagnostic,
  createMockResponse,
  createTelemetryBody,
  createTelemetryRequest,
  useTelemetryTempDataDir,
} from './telemetry-test-helpers.js'

function freshDiagnostic(id, ageMs = 0) {
  return createDiagnostic(id, new Date(Date.now() - ageMs).toISOString())
}

async function getRecent() {
  const res = createMockResponse()
  await handler(
    createTelemetryRequest({
      method: 'GET',
      origin: '',
      body: undefined,
      authorization: 'Bearer bridge-token-for-telemetry-tests',
    }),
    res
  )
  return res
}

async function postDiagnostics(...entries) {
  const res = createMockResponse()
  await handler(
    createTelemetryRequest({
      authorization: 'Bearer bridge-token-for-telemetry-tests',
      body: createTelemetryBody(entries),
    }),
    res
  )
  return res
}

describe('api/telemetry remote-authority GCS flip', () => {
  let cleanupCwd = async () => {}

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    process.env.BRIDGE_AUTH_TOKEN = 'bridge-token-for-telemetry-tests'
    process.env.GCS_BUCKET_PRIVATE = TELEMETRY_BUCKET
    _resetTelemetryRateLimiterForTest()
    gcs.reset()
  })

  afterEach(async () => {
    await cleanupCwd()
    cleanupCwd = async () => {}
    delete process.env.BRIDGE_AUTH_TOKEN
    delete process.env.GCS_BUCKET_PRIVATE
    _resetTelemetryRateLimiterForTest()
    vi.restoreAllMocks()
  })

  async function useRemoteTelemetry(seed = []) {
    cleanupCwd = await useTelemetryTempDataDir(seed, { storagePrimary: 'gcs' })
  }

  it('GET recent serves last-known local cache with degraded metadata on transient GCS read failure', async () => {
    await useRemoteTelemetry([freshDiagnostic('last-known')])
    gcs.setReadError(TELEMETRY_BUCKET, TELEMETRY_KEY, gcs.createGcsError('transient'))

    const res = await getRecent()

    expect(res.statusCode).toBe(200)
    expect(res.body.entries).toEqual([expect.objectContaining({ id: 'last-known' })])
    expect(res.body.entries).not.toEqual([])
    expect(res.body.degraded).toBe(true)
    expect(res.body.storage).toMatchObject({
      source: 'local-cache',
      degraded: true,
      degradedReason: 'transient',
      writable: false,
      lastKnown: true,
      freshness: {
        action: 'serve',
      },
    })
    expect(gcs.gcsReadWithVersion).toHaveBeenCalledWith(TELEMETRY_BUCKET, TELEMETRY_KEY)
  })

  it('GET recent does not suppress stale last-known local cache on transient GCS read failure', async () => {
    await useRemoteTelemetry([freshDiagnostic('stale-last-known', INTRADAY_MAX_SERVE_MS * 2)])
    gcs.setReadError(TELEMETRY_BUCKET, TELEMETRY_KEY, gcs.createGcsError('transient'))

    const res = await getRecent()

    expect(res.statusCode).toBe(200)
    expect(res.body.entries).toEqual([expect.objectContaining({ id: 'stale-last-known' })])
    expect(res.body.entries).not.toEqual([])
    expect(res.body.degraded).toBe(true)
    expect(res.body.storage).toMatchObject({
      source: 'local-cache',
      degraded: true,
      degradedReason: 'transient',
      writable: false,
      lastKnown: true,
      freshness: {
        status: 'missing',
        action: 'reject',
        reason: 'business-too-old',
      },
    })
    expect(gcs.gcsReadWithVersion).toHaveBeenCalledWith(TELEMETRY_BUCKET, TELEMETRY_KEY)
  })

  it('GET recent treats a clean GCS miss as a normal empty non-degraded response', async () => {
    await useRemoteTelemetry([freshDiagnostic('must-not-resurrect')])

    const res = await getRecent()

    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({
      entries: [],
      degraded: false,
      storage: {
        source: 'remote-miss',
        degraded: false,
        lastKnown: false,
      },
    })
  })

  it('GET recent serves authoritative GCS hits as non-degraded', async () => {
    await useRemoteTelemetry()
    gcs.setObject(TELEMETRY_BUCKET, TELEMETRY_KEY, [freshDiagnostic('remote-hit')], {
      generation: '9',
    })

    const res = await getRecent()

    expect(res.statusCode).toBe(200)
    expect(res.body.entries).toEqual([expect.objectContaining({ id: 'remote-hit' })])
    expect(res.body).toMatchObject({
      degraded: false,
      storage: {
        source: 'remote',
        degraded: false,
        remoteGeneration: '9',
      },
    })
  })

  it('POST capture-diagnostics keeps transient GCS read failures as explicit 5xx', async () => {
    await useRemoteTelemetry()
    gcs.setReadError(TELEMETRY_BUCKET, TELEMETRY_KEY, gcs.createGcsError('transient'))

    const res = await postDiagnostics(freshDiagnostic('post-transient'))

    expect(res.statusCode).toBeGreaterThanOrEqual(500)
    expect(res.body).toEqual(expect.objectContaining({ error: 'service unavailable' }))
    expect(Object.keys(res.body).sort()).toEqual(['error'])
    expect(typeof res.body.error).toBe('string')
    expect(gcs.gcsWriteIfGeneration).not.toHaveBeenCalled()
  })

  it('POST CAS uses null-token create-only with ifGenerationMatch=0', async () => {
    await useRemoteTelemetry()

    const res = await postDiagnostics(freshDiagnostic('create-only'))

    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ ok: true, accepted: 1, stored: 1, attempts: 1 })
    expect(gcs.gcsWriteIfGeneration.mock.calls[0][3]).toBe(0)
    expect(gcs.getPayload(TELEMETRY_BUCKET, TELEMETRY_KEY)).toEqual([
      expect.objectContaining({ id: 'create-only' }),
    ])
  })

  it('POST CAS converts a GCS 412 into VERSION_CONFLICT and re-reads before retrying', async () => {
    await useRemoteTelemetry()
    gcs.setObject(TELEMETRY_BUCKET, TELEMETRY_KEY, [freshDiagnostic('existing')], {
      generation: '5',
    })
    gcs.gcsWriteIfGeneration.mockImplementationOnce(async (bucketName, key, _body, expected) => {
      expect(expected).toBe(5)
      gcs.setObject(bucketName, key, [freshDiagnostic('concurrent')], { generation: '6' })
      throw gcs.createGcsError('precondition')
    })

    const res = await postDiagnostics(freshDiagnostic('incoming'))

    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ ok: true, accepted: 1, stored: 2, attempts: 2 })
    expect(gcs.gcsReadWithVersion).toHaveBeenCalledTimes(2)
    expect(gcs.gcsWriteIfGeneration.mock.calls.map((call) => call[3])).toEqual([5, 6])
    expect(
      gcs
        .getPayload(TELEMETRY_BUCKET, TELEMETRY_KEY)
        .map((entry) => entry.id)
        .sort()
    ).toEqual(['concurrent', 'incoming'])
  })

  it('POST CAS serializes a concurrent burst with one create success and one retry', async () => {
    await useRemoteTelemetry()

    const responses = await Promise.all([
      postDiagnostics(freshDiagnostic('burst-a')),
      postDiagnostics(freshDiagnostic('burst-b')),
    ])

    expect(responses.map((res) => res.statusCode)).toEqual([200, 200])
    expect(responses.map((res) => res.body.attempts).sort()).toEqual([1, 2])
    expect(gcs.gcsWriteIfGeneration.mock.calls.map((call) => call[3])).toEqual([0, 0, 1])
    expect(
      gcs
        .getPayload(TELEMETRY_BUCKET, TELEMETRY_KEY)
        .map((entry) => entry.id)
        .sort()
    ).toEqual(['burst-a', 'burst-b'])
  })
})
