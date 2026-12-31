// @ts-check
// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const BUCKET = 'brain-remote-real-producer'
const BRAIN_KEY = 'strategy-brain.json'
const EVENTS_KEY = 'events.json'
const HOLDINGS_KEY = 'holdings.json'
const ANALYSIS_HISTORY_INDEX_KEY = 'analysis-history-index.json'

const gcs = vi.hoisted(() => {
  const objects = new Map()
  const readErrors = new Map()
  const gcsDeleteMany = vi.fn()
  const gcsListPrefix = vi.fn()
  const gcsRead = vi.fn()
  const gcsReadWithVersion = vi.fn()
  const gcsWrite = vi.fn()
  const gcsWriteIfGeneration = vi.fn()
  let nextGeneration = 1

  function objectId(bucketName, key) {
    return `${bucketName}/${key}`
  }

  function serializePayload(payload) {
    return Buffer.from(JSON.stringify(payload))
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

  function createTransientError(message = 'service unavailable') {
    const error = new Error(message)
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

  function setObject(bucketName, key, payload, { generation } = {}) {
    objects.set(objectId(bucketName, key), {
      body: serializePayload(payload),
      contentType: 'application/json',
      generation: normalizeGeneration(generation),
      updatedAt: new Date().toISOString(),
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

  async function writeImpl(bucketName, key, body, opts = {}) {
    const generation = String(nextGeneration)
    nextGeneration += 1
    objects.set(objectId(bucketName, key), {
      body: Buffer.from(String(body)),
      contentType: opts.contentType || 'application/json',
      generation,
      updatedAt: new Date().toISOString(),
    })
    return { bucketName, key, generation }
  }

  async function writeIfGenerationImpl(bucketName, key, body, expectedGeneration, opts = {}) {
    const current = objects.get(objectId(bucketName, key))
    const currentGeneration = current ? Number(current.generation) : 0
    if (currentGeneration !== Number(expectedGeneration)) throw createPreconditionError()
    return writeImpl(bucketName, key, body, opts)
  }

  function reset() {
    objects.clear()
    readErrors.clear()
    nextGeneration = 1
    gcsDeleteMany.mockReset()
    gcsDeleteMany.mockResolvedValue({ deletedKeys: [], missingKeys: [], failedKeys: [] })
    gcsListPrefix.mockReset()
    gcsListPrefix.mockImplementation(async (bucketName, prefix = '') => {
      const items = Array.from(objects.entries())
        .map(([id, object]) => {
          const bucketPrefix = `${bucketName}/`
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
    gcsRead.mockImplementation(async (bucketName, key) => readObject(bucketName, key))
    gcsReadWithVersion.mockReset()
    gcsReadWithVersion.mockImplementation(async (bucketName, key) => readObject(bucketName, key))
    gcsWrite.mockReset()
    gcsWrite.mockImplementation(writeImpl)
    gcsWriteIfGeneration.mockReset()
    gcsWriteIfGeneration.mockImplementation(writeIfGenerationImpl)
  }

  reset()

  return {
    createTransientError,
    createPreconditionError,
    gcsDeleteMany,
    gcsListPrefix,
    gcsRead,
    gcsReadWithVersion,
    gcsWrite,
    gcsWriteIfGeneration,
    getPayload,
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

const { createFlatDataPathResolver } = await import('../../api/_lib/hybrid-store.js')
const { writeLocalSidecar } = await import('../../api/_lib/local-json-store.js')
const { default: handler } = await import('../../api/brain.js')

const originalCwd = process.cwd()
const originalEnv = {
  GCS_BUCKET_PRIVATE: process.env.GCS_BUCKET_PRIVATE,
  STORAGE_PRIMARY_BRAIN: process.env.STORAGE_PRIMARY_BRAIN,
  STORAGE_SHADOW_READ_BRAIN: process.env.STORAGE_SHADOW_READ_BRAIN,
  STORAGE_SHADOW_WRITE_BRAIN: process.env.STORAGE_SHADOW_WRITE_BRAIN,
  STORAGE_PRIMARY_PORTFOLIO_EVENTS: process.env.STORAGE_PRIMARY_PORTFOLIO_EVENTS,
  STORAGE_SHADOW_READ_PORTFOLIO_EVENTS: process.env.STORAGE_SHADOW_READ_PORTFOLIO_EVENTS,
  STORAGE_SHADOW_WRITE_PORTFOLIO_EVENTS: process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_EVENTS,
  STORAGE_PRIMARY_PORTFOLIO_HOLDINGS: process.env.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS,
  STORAGE_SHADOW_READ_PORTFOLIO_HOLDINGS: process.env.STORAGE_SHADOW_READ_PORTFOLIO_HOLDINGS,
  STORAGE_SHADOW_WRITE_PORTFOLIO_HOLDINGS: process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_HOLDINGS,
  STORAGE_PRIMARY_ANALYSIS_HISTORY: process.env.STORAGE_PRIMARY_ANALYSIS_HISTORY,
  STORAGE_SHADOW_READ_ANALYSIS_HISTORY: process.env.STORAGE_SHADOW_READ_ANALYSIS_HISTORY,
  STORAGE_SHADOW_WRITE_ANALYSIS_HISTORY: process.env.STORAGE_SHADOW_WRITE_ANALYSIS_HISTORY,
}

function restoreEnv() {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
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

async function callGet(action) {
  const res = createMockResponse()
  await handler({ method: 'GET', query: { action }, headers: {} }, res)
  return res
}

async function callPost(body) {
  const res = createMockResponse()
  await handler({ method: 'POST', body, headers: {} }, res)
  return res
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

async function writeSidecar(key, { remoteGeneration = '7', updatedAt } = {}) {
  await writeLocalSidecar(localPathForKey(key), {
    remoteBackend: 'gcs',
    remoteGeneration,
    updatedAt: updatedAt || '2026-06-16T01:02:03.000Z',
    gcsKey: key,
    bucketName: BUCKET,
  })
}

function createHoldings(count) {
  return Array.from({ length: count }, (_, index) => ({
    code: String(2300 + index),
    qty: 1,
  }))
}

describe('api/brain remote-authority real producer paths', () => {
  let tempDir = null

  beforeEach(async () => {
    gcs.reset()
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'brain-remote-producer-'))
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
    process.env.GCS_BUCKET_PRIVATE = BUCKET
    process.env.STORAGE_PRIMARY_BRAIN = 'gcs'
    process.env.STORAGE_SHADOW_READ_BRAIN = 'false'
    process.env.STORAGE_SHADOW_WRITE_BRAIN = 'false'
    process.env.STORAGE_PRIMARY_PORTFOLIO_EVENTS = 'gcs'
    process.env.STORAGE_SHADOW_READ_PORTFOLIO_EVENTS = 'false'
    process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_EVENTS = 'false'
    process.env.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS = 'gcs'
    process.env.STORAGE_SHADOW_READ_PORTFOLIO_HOLDINGS = 'false'
    process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_HOLDINGS = 'false'
    process.env.STORAGE_PRIMARY_ANALYSIS_HISTORY = 'gcs'
    process.env.STORAGE_SHADOW_READ_ANALYSIS_HISTORY = 'false'
    process.env.STORAGE_SHADOW_WRITE_ANALYSIS_HISTORY = 'false'
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    process.chdir(originalCwd)
    restoreEnv()
    if (tempDir) await rm(tempDir, { recursive: true, force: true })
    tempDir = null
    vi.restoreAllMocks()
  })

  it('save-analysis rejects missing id/date without changing the history index', async () => {
    const existingIndex = {
      schemaVersion: 1,
      syncedAt: '2026-07-23T00:00:00.000Z',
      reports: [{ id: 7, date: '2026/07/22' }],
    }
    gcs.setObject(BUCKET, ANALYSIS_HISTORY_INDEX_KEY, existingIndex, { generation: '11' })

    const res = await callPost({
      action: 'save-analysis',
      data: {},
    })

    expect(res.statusCode).toBe(400)
    expect(gcs.getPayload(BUCKET, ANALYSIS_HISTORY_INDEX_KEY)).toEqual(existingIndex)
    expect(
      gcs.gcsWrite.mock.calls.filter(([, key]) => String(key).startsWith('analysis-history'))
    ).toEqual([])
  })

  it.each([
    {
      name: 'vercel',
      configure() {
        process.env.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS = 'vercel'
      },
    },
  ])(
    'save-holdings returns 503 when holdings remote authority primary is $name with stale local cache',
    async ({ configure }) => {
      const lastKnown = createHoldings(4)
      await writeLocalPayload(HOLDINGS_KEY, lastKnown)
      configure()

      const res = await callPost({
        action: 'save-holdings',
        data: [{ code: '2330', qty: 1 }],
        expectedVersion: null,
        confirmOverwrite: true,
      })

      expect(res.statusCode).toBe(503)
      expect(res.payload).toMatchObject({
        ok: false,
        error: 'storage-unavailable',
        degraded: true,
        message: expect.stringContaining('STORAGE_PRIMARY_PORTFOLIO_HOLDINGS is not gcs'),
        storage: {
          source: 'holdings-authority',
          degraded: true,
          degradedReason: 'holdings-authority-misconfigured',
          writable: false,
          lastKnown: false,
        },
      })
      expect(gcs.gcsRead).not.toHaveBeenCalled()
      expect(gcs.gcsReadWithVersion).not.toHaveBeenCalled()
      expect(gcs.gcsWrite).not.toHaveBeenCalled()
      expect(gcs.getPayload(BUCKET, HOLDINGS_KEY)).toBeNull()
    }
  )

  it('save-holdings returns 503 when a degraded previous read has last-good local cache, even with confirmOverwrite', async () => {
    const lastKnown = createHoldings(4)
    await writeLocalPayload(HOLDINGS_KEY, lastKnown)
    await writeSidecar(HOLDINGS_KEY, {
      remoteGeneration: '11',
      updatedAt: '2026-06-16T02:03:04.000Z',
    })
    gcs.setReadError(BUCKET, HOLDINGS_KEY, gcs.createTransientError('holdings timeout'))

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: '11',
      confirmOverwrite: true,
    })

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({
      ok: false,
      error: 'storage-unavailable',
      degraded: true,
      storage: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        writable: false,
        cacheUpdatedAt: '2026-06-16T02:03:04.000Z',
        remoteGeneration: '11',
      },
    })
    expect(gcs.gcsWrite).not.toHaveBeenCalled()
  })

  it('save-holdings returns 503 when a clean miss has sidecar evidence that holdings vanished', async () => {
    await writeSidecar(HOLDINGS_KEY, {
      remoteGeneration: '12',
      updatedAt: '2026-06-16T03:04:05.000Z',
    })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: '12',
    })

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({
      ok: false,
      error: 'storage-unavailable',
      degraded: true,
      storage: {
        source: 'remote-miss',
        degraded: true,
        degradedReason: 'holdings-vanished',
        writable: false,
        cacheUpdatedAt: '2026-06-16T03:04:05.000Z',
        remoteGeneration: '12',
      },
    })
    expect(gcs.gcsWrite).not.toHaveBeenCalled()
  })

  it('save-holdings blocks prior-evidence empty holdings without confirmEmpty and writes with confirmEmpty', async () => {
    gcs.setObject(BUCKET, HOLDINGS_KEY, [], { generation: '13' })

    const blocked = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: '13',
    })

    expect(blocked.statusCode).toBe(409)
    expect(blocked.payload.error).toMatch(/confirmEmpty/)
    expect(gcs.getPayload(BUCKET, HOLDINGS_KEY)).toEqual([])

    const accepted = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: '13',
      confirmEmpty: true,
    })

    expect(accepted.statusCode).toBe(200)
    expect(accepted.payload).toEqual({ ok: true, version: expect.any(String) })
    expect(gcs.getPayload(BUCKET, HOLDINGS_KEY)).toEqual([{ code: '2330', qty: 1 }])
  })

  it('save-holdings allows genuine first-time clean miss without confirmCreate and writes holdings', async () => {
    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: null,
    })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({ ok: true, version: expect.any(String) })
    expect(gcs.getPayload(BUCKET, HOLDINGS_KEY)).toEqual([{ code: '2330', qty: 1 }])
    expect(
      gcs.gcsWrite.mock.calls.some(([, key]) => String(key).startsWith('holdings-backup/'))
    ).toBe(true)
  })

  it('load-holdings returns a paired opaque version on clean hit and null on clean miss', async () => {
    const miss = await callPost({ action: 'load-holdings' })

    expect(miss.statusCode).toBe(200)
    expect(miss.payload).toEqual({ holdings: [], version: null, tradeReceipts: [] })

    gcs.setObject(BUCKET, HOLDINGS_KEY, [{ code: '2330', qty: 1 }], { generation: '21' })

    const clean = await callPost({ action: 'load-holdings' })

    expect(clean.statusCode).toBe(200)
    expect(clean.payload).toEqual({
      holdings: [{ code: '2330', qty: 1 }],
      version: '21',
      tradeReceipts: [],
    })
  })

  it('rejects an unversioned stale-client save before backup or primary mutation', async () => {
    const current = [{ code: '2330', qty: 1 }]
    gcs.setObject(BUCKET, HOLDINGS_KEY, current, { generation: '21' })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 2 }],
      confirmOverwrite: true,
    })

    expect(res.statusCode).toBe(428)
    expect(res.payload).toEqual({ error: 'version-required' })
    expect(gcs.gcsReadWithVersion).not.toHaveBeenCalled()
    expect(gcs.gcsWriteIfGeneration).not.toHaveBeenCalled()
    expect(
      gcs.gcsWrite.mock.calls.some(([, key]) => String(key).startsWith('holdings-backup/'))
    ).toBe(false)
    expect(gcs.getPayload(BUCKET, HOLDINGS_KEY)).toEqual(current)
  })

  it('save-holdings CAS writes with a matching token and returns the new version', async () => {
    gcs.setObject(BUCKET, HOLDINGS_KEY, [{ code: '2330', qty: 1 }], { generation: '22' })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 2 }],
      expectedVersion: '22',
    })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({ ok: true, version: expect.any(String) })
    expect(res.payload.version).not.toBe('22')
    expect(gcs.gcsWriteIfGeneration).toHaveBeenCalledWith(
      BUCKET,
      HOLDINGS_KEY,
      expect.any(String),
      22,
      expect.any(Object)
    )
    expect(gcs.getPayload(BUCKET, HOLDINGS_KEY)).toEqual([{ code: '2330', qty: 2 }])
  })

  it('save-holdings rejects a stale token before backup and leaves primary unchanged', async () => {
    const current = [{ code: '2330', qty: 2 }]
    gcs.setObject(BUCKET, HOLDINGS_KEY, current, { generation: '24' })

    const res = await callPost({
      action: 'save-holdings',
      data: [],
      expectedVersion: '23',
      confirmEmpty: true,
      confirmOverwrite: true,
    })

    expect(res.statusCode).toBe(409)
    expect(res.payload).toEqual({ error: 'version-conflict' })
    expect(gcs.gcsWriteIfGeneration).not.toHaveBeenCalled()
    expect(
      gcs.gcsWrite.mock.calls.some(([, key]) => String(key).startsWith('holdings-backup/'))
    ).toBe(false)
    expect(gcs.getPayload(BUCKET, HOLDINGS_KEY)).toEqual(current)
  })

  it('save-holdings maps a concurrent post-backup GCS 412 to version-conflict', async () => {
    const current = [{ code: '2330', qty: 1 }]
    const concurrent = [{ code: '2454', qty: 3 }]
    gcs.setObject(BUCKET, HOLDINGS_KEY, current, { generation: '25' })
    gcs.gcsWriteIfGeneration.mockImplementationOnce(async () => {
      gcs.setObject(BUCKET, HOLDINGS_KEY, concurrent, { generation: '27' })
      throw gcs.createPreconditionError()
    })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 2 }],
      expectedVersion: '25',
    })

    expect(res.statusCode).toBe(409)
    expect(res.payload).toEqual({ error: 'version-conflict' })
    expect(
      gcs.gcsWrite.mock.calls.some(([, key]) => String(key).startsWith('holdings-backup/'))
    ).toBe(true)
    expect(gcs.getPayload(BUCKET, HOLDINGS_KEY)).toEqual(concurrent)
    // QA G3 (Qwen): the CAS write is attempted exactly once — the handler must NOT retry a 412 (which
    // would blind-overwrite the concurrent writer's data). One call, then fail-closed to version-conflict.
    expect(gcs.gcsWriteIfGeneration).toHaveBeenCalledTimes(1)
  })

  it('save-holdings keeps destructive shrink protection for existing non-empty holdings', async () => {
    gcs.setObject(BUCKET, HOLDINGS_KEY, createHoldings(4), { generation: '14' })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2300', qty: 1 }],
      expectedVersion: '14',
    })

    expect(res.statusCode).toBe(409)
    expect(res.payload.error).toMatch(/drops from 4 to 1/)
    expect(gcs.getPayload(BUCKET, HOLDINGS_KEY)).toEqual(createHoldings(4))
    expect(gcs.gcsWrite).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: 'GET brain',
      key: BRAIN_KEY,
      call: () => callGet('brain'),
      payload: { version: 9, rules: [{ id: 'r1' }] },
      assertClean(res) {
        expect(res.payload).toEqual({ brain: { version: 9, rules: [{ id: 'r1' }] } })
      },
    },
    {
      name: 'POST load-events',
      key: EVENTS_KEY,
      call: () => callPost({ action: 'load-events' }),
      payload: [{ id: 'event-1' }],
      assertClean(res) {
        expect(res.payload).toEqual({ events: [{ id: 'event-1' }] })
      },
    },
  ])(
    '$name returns 503 marker on degraded no-cache and 200 on clean remote hit',
    async (testCase) => {
      gcs.setReadError(BUCKET, testCase.key, gcs.createTransientError(`${testCase.key} timeout`))

      const degraded = await testCase.call()

      expect(degraded.statusCode).toBe(503)
      expect(degraded.payload).toMatchObject({
        ok: false,
        error: 'storage-unavailable',
        degraded: true,
        storage: {
          source: 'local-cache',
          degraded: true,
          degradedReason: 'transient',
          writable: false,
          lastKnown: false,
        },
      })

      gcs.reset()
      gcs.setObject(BUCKET, testCase.key, testCase.payload, { generation: '15' })

      const clean = await testCase.call()

      expect(clean.statusCode).toBe(200)
      testCase.assertClean(clean)
    }
  )
})
