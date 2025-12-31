// @ts-check

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  appendStorageDivergenceMetric,
  blobDel,
  blobGet,
  blobList,
  blobPut,
  sha256,
  stableJsonStringify,
} = vi.hoisted(() => {
  function sortJsonValue(value) {
    if (Array.isArray(value)) return value.map(sortJsonValue)
    if (!value || typeof value !== 'object') return value

    return Object.keys(value)
      .sort((left, right) => left.localeCompare(right))
      .reduce((accumulator, key) => {
        accumulator[key] = sortJsonValue(value[key])
        return accumulator
      }, {})
  }

  return {
    appendStorageDivergenceMetric: vi.fn().mockResolvedValue(undefined),
    blobDel: vi.fn(),
    blobGet: vi.fn(),
    blobList: vi.fn(),
    blobPut: vi.fn(),
    sha256: vi.fn((value) => `hash:${String(value)}`),
    stableJsonStringify: vi.fn((value) => JSON.stringify(sortJsonValue(value))),
  }
})

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobDel,
  blobGet,
  blobList,
  blobPut,
}))

vi.mock('../../api/_lib/storage-divergence-log.js', () => ({
  appendStorageDivergenceMetric,
  bufferToUtf8(value) {
    if (value == null) return ''
    if (typeof value === 'string') return value
    if (Buffer.isBuffer(value)) return value.toString('utf8')
    if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8')
    return String(value)
  },
  defaultScheduleBackgroundTask(task) {
    void Promise.resolve().then(task)
  },
  sha256,
  stableJsonStringify,
}))

import { createFlatDataPathResolver, createHybridStore } from '../../api/_lib/hybrid-store.js'
import { writeLocalSidecar } from '../../api/_lib/local-json-store.js'

const GCS_POLICY = {
  primary: 'gcs',
  shadowRead: false,
  shadowWrite: false,
}

const GCS_SHADOW_POLICY = {
  primary: 'gcs',
  shadowRead: false,
  shadowWrite: true,
}

let tempRoots = []

async function createDataDir() {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'hybrid-divergence-'))
  tempRoots.push(tempRoot)
  const dataDir = path.join(tempRoot, 'data')
  await mkdir(dataDir, { recursive: true })
  return dataDir
}

function createStore(dataDir, overrides = {}) {
  const resolveDataPath = createFlatDataPathResolver(dataDir)
  return createHybridStore({
    keyspaceId: 'test.hybrid_divergence',
    loggerPrefix: 'test-hybrid-divergence',
    resolveStoragePolicy: () => ({
      primary: 'local',
      shadowRead: false,
      shadowWrite: false,
    }),
    localPath: (key) => resolveDataPath(String(key || '').trim()),
    localRootPath: dataDir,
    vercelKey: (key) => String(key || '').trim(),
    gcsKey: (key) => String(key || '').trim(),
    bucketClass: 'private',
    authoritySource: overrides.authoritySource || 'local',
    getVercelToken: () => 'blob-token',
  })
}

function resolveFlatPath(dataDir, key) {
  return createFlatDataPathResolver(dataDir)(key)
}

function createGcsReadResult(payload, generation) {
  return {
    body: Buffer.from(JSON.stringify(payload)),
    generation: String(generation),
  }
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'))
}

describe('hybrid-store divergence observability', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    appendStorageDivergenceMetric.mockResolvedValue(undefined)
    process.env.GCS_BUCKET_PRIVATE = 'unit-test-private'
  })

  afterEach(async () => {
    vi.useRealTimers()
    delete process.env.GCS_BUCKET_PRIVATE
    delete process.env.STORAGE_DIVERGENCE_SAMPLE_HYBRID
    await Promise.all(tempRoots.map((tempRoot) => rm(tempRoot, { recursive: true, force: true })))
    tempRoots = []
  })

  it('records a write divergence when remote write fails after local commit', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const remoteFailure = new Error('gcs write failed')
    remoteFailure.code = 'GCS_DOWN'

    const result = await store.write(
      'write-failure.json',
      { ok: true },
      {
        gcsWriteImpl: vi.fn().mockRejectedValue(remoteFailure),
        logger: { warn: vi.fn() },
        storagePolicyOverride: GCS_POLICY,
      }
    )

    expect(await readJson(resolveFlatPath(dataDir, 'write-failure.json'))).toEqual({ ok: true })
    expect(result.remoteErrors).toEqual([{ backend: 'gcs', error: remoteFailure }])
    expect(appendStorageDivergenceMetric).toHaveBeenCalledWith(
      expect.objectContaining({
        keyspace: 'test.hybrid_divergence',
        store: 'test-hybrid-divergence',
        key: 'write-failure.json',
        op: 'write',
        result: 'remote-write-failed-local-committed',
        backend: 'gcs',
        errorCode: 'GCS_DOWN',
      }),
      expect.any(Object)
    )
  })

  it('records a write-if-version divergence when remote write fails after local CAS commit', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const remoteFailure = new Error('gcs CAS mirror failed')
    remoteFailure.status = 503

    const result = await store.writeIfVersion('cas-failure.json', { ok: true }, null, {
      gcsWriteImpl: vi.fn().mockRejectedValue(remoteFailure),
      logger: { warn: vi.fn() },
      storagePolicyOverride: GCS_POLICY,
    })

    expect(await readJson(resolveFlatPath(dataDir, 'cas-failure.json'))).toEqual({ ok: true })
    expect(result.versionToken).toMatch(/^local:/)
    expect(result.remoteErrors).toEqual([{ backend: 'gcs', error: remoteFailure }])
    expect(appendStorageDivergenceMetric).toHaveBeenCalledWith(
      expect.objectContaining({
        keyspace: 'test.hybrid_divergence',
        store: 'test-hybrid-divergence',
        key: 'cas-failure.json',
        op: 'write-if-version',
        result: 'remote-write-failed-local-committed',
        backend: 'gcs',
        errorCode: 503,
      }),
      expect.any(Object)
    )
  })

  it('records a delete divergence when remote delete fails after local tombstone commit', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const remoteFailure = new Error('gcs delete failed')
    remoteFailure.code = 'GCS_DELETE_DOWN'
    await writeFile(
      resolveFlatPath(dataDir, 'delete-failure.json'),
      JSON.stringify({ ok: true }, null, 2),
      'utf8'
    )

    const result = await store.delete('delete-failure.json', {
      gcsDeleteManyImpl: vi.fn().mockResolvedValue({
        deletedKeys: [],
        failedKeys: [{ key: 'delete-failure.json', error: remoteFailure }],
      }),
      logger: { warn: vi.fn() },
      storagePolicyOverride: GCS_POLICY,
    })

    expect(result.tombstoneResult).toMatchObject({ status: 'written' })
    expect(result.remoteErrors).toEqual([{ backend: 'gcs', error: remoteFailure }])
    expect(appendStorageDivergenceMetric).toHaveBeenCalledWith(
      expect.objectContaining({
        keyspace: 'test.hybrid_divergence',
        store: 'test-hybrid-divergence',
        key: 'delete-failure.json',
        op: 'delete',
        result: 'remote-delete-failed-local-committed',
        backend: 'gcs',
        errorCode: 'GCS_DELETE_DOWN',
      }),
      expect.any(Object)
    )
  })

  it('records a shadow-write divergence when remote GCS CAS shadow write fails', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { authoritySource: 'remote' })
    const shadowFailure = new Error('vercel shadow failed')
    shadowFailure.statusCode = 503

    const result = await store.writeIfVersion('shadow-failure.json', { ok: true }, null, {
      gcsWriteIfGenerationImpl: vi.fn().mockResolvedValue({ generation: '2' }),
      logger: { warn: vi.fn() },
      putImpl: vi.fn().mockRejectedValue(shadowFailure),
      storagePolicyOverride: GCS_SHADOW_POLICY,
    })

    expect(result.remoteErrors).toEqual([{ backend: 'vercel', error: shadowFailure }])
    expect(await readJson(resolveFlatPath(dataDir, 'shadow-failure.json'))).toEqual({ ok: true })
    expect(appendStorageDivergenceMetric).toHaveBeenCalledWith(
      expect.objectContaining({
        keyspace: 'test.hybrid_divergence',
        store: 'test-hybrid-divergence',
        key: 'shadow-failure.json',
        op: 'shadow-write',
        result: 'remote-write-failed-local-committed',
        backend: 'vercel',
        errorCode: 503,
      }),
      expect.any(Object)
    )
  })

  it('records promote body mismatch when the hybrid divergence sample gate is enabled', async () => {
    process.env.STORAGE_DIVERGENCE_SAMPLE_HYBRID = '1'
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { authoritySource: 'remote' })
    const localPath = resolveFlatPath(dataDir, 'same-generation.json')
    await writeFile(localPath, JSON.stringify({ value: 'local' }, null, 2), 'utf8')
    await writeLocalSidecar(localPath, {
      remoteGeneration: '7',
      remoteBackend: 'gcs',
    })

    await expect(
      store.readWithVersion('same-generation.json', {
        gcsReadWithVersionImpl: vi
          .fn()
          .mockResolvedValue(createGcsReadResult({ value: 'remote' }, 7)),
        logger: { warn: vi.fn() },
        storagePolicyOverride: GCS_POLICY,
      })
    ).resolves.toEqual({
      payload: { value: 'remote' },
      versionToken: '7',
    })

    expect(sha256).toHaveBeenCalledTimes(2)
    expect(stableJsonStringify).toHaveBeenCalledTimes(2)
    expect(appendStorageDivergenceMetric).toHaveBeenCalledWith(
      expect.objectContaining({
        keyspace: 'test.hybrid_divergence',
        store: 'test-hybrid-divergence',
        key: 'same-generation.json',
        op: 'promote',
        result: 'body-mismatch-same-generation',
        localGeneration: '7',
        incomingGeneration: '7',
        localHash: 'hash:{"value":"local"}',
        remoteHash: 'hash:{"value":"remote"}',
      }),
      expect.any(Object)
    )
  })

  it('does not hash or record promote divergence when the sample gate is off by default', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { authoritySource: 'remote' })
    const localPath = resolveFlatPath(dataDir, 'gate-off.json')
    await writeFile(localPath, JSON.stringify({ value: 'local' }, null, 2), 'utf8')
    await writeLocalSidecar(localPath, {
      remoteGeneration: '7',
      remoteBackend: 'gcs',
    })

    await store.readWithVersion('gate-off.json', {
      gcsReadWithVersionImpl: vi
        .fn()
        .mockResolvedValue(createGcsReadResult({ value: 'remote' }, 7)),
      logger: { warn: vi.fn() },
      storagePolicyOverride: GCS_POLICY,
    })

    expect(stableJsonStringify).not.toHaveBeenCalled()
    expect(sha256).not.toHaveBeenCalled()
    expect(appendStorageDivergenceMetric).not.toHaveBeenCalled()
  })

  it('does not compare promote bodies after accepting a newer remote generation', async () => {
    process.env.STORAGE_DIVERGENCE_SAMPLE_HYBRID = 'true'
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { authoritySource: 'remote' })

    await store.readWithVersion('accepted-newer.json', {
      gcsReadWithVersionImpl: vi
        .fn()
        .mockResolvedValue(createGcsReadResult({ value: 'remote' }, 8)),
      logger: { warn: vi.fn() },
      storagePolicyOverride: GCS_POLICY,
    })

    expect(await readJson(resolveFlatPath(dataDir, 'accepted-newer.json'))).toEqual({
      value: 'remote',
    })
    expect(stableJsonStringify).not.toHaveBeenCalled()
    expect(sha256).not.toHaveBeenCalled()
    expect(appendStorageDivergenceMetric).not.toHaveBeenCalled()
  })

  it.each(['write', 'write-if-version', 'delete', 'shadow-write', 'promote'])(
    'waits for the %s divergence writer before releasing caller resources',
    async (op) => {
      const dataDir = await createDataDir()
      const store = createStore(dataDir, {
        authoritySource: ['shadow-write', 'promote'].includes(op) ? 'remote' : 'local',
      })
      const key = 'pending.json'
      const remoteFailure = new Error('remote unavailable')
      let releaseMetric
      let metricStarted
      let metricRecord
      const started = new Promise((resolve) => {
        metricStarted = resolve
      })
      const pendingMetric = new Promise((resolve) => {
        releaseMetric = resolve
      })
      appendStorageDivergenceMetric.mockImplementationOnce((record) => {
        metricRecord = record
        metricStarted()
        return pendingMetric
      })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const options = {
        logger: { warn: vi.fn() },
        storagePolicyOverride: GCS_POLICY,
        gcsWriteImpl: vi.fn().mockRejectedValue(remoteFailure),
      }
      let operation
      if (op === 'delete') {
        operation = store.delete(key, {
          ...options,
          gcsDeleteManyImpl: vi.fn().mockResolvedValue({
            deletedKeys: [],
            failedKeys: [{ key, error: remoteFailure }],
          }),
        })
      } else if (op === 'shadow-write') {
        operation = store.writeIfVersion(key, { ok: true }, null, {
          ...options,
          storagePolicyOverride: GCS_SHADOW_POLICY,
          gcsWriteIfGenerationImpl: vi.fn().mockResolvedValue({ generation: '2' }),
          putImpl: vi.fn().mockRejectedValue(remoteFailure),
        })
      } else if (op === 'promote') {
        process.env.STORAGE_DIVERGENCE_SAMPLE_HYBRID = '1'
        await writeFile(resolveFlatPath(dataDir, key), JSON.stringify({ value: 'local' }))
        await writeLocalSidecar(resolveFlatPath(dataDir, key), {
          remoteGeneration: '7',
          remoteBackend: 'gcs',
        })
        operation = store.readWithVersion(key, {
          ...options,
          gcsReadWithVersionImpl: vi
            .fn()
            .mockResolvedValue(createGcsReadResult({ value: 'remote' }, 7)),
        })
      } else if (op === 'write-if-version') {
        operation = store.writeIfVersion(key, { ok: true }, null, options)
      } else {
        operation = store.write(key, { ok: true }, options)
      }
      let settled = false
      const observed = operation.finally(() => {
        settled = true
      })
      try {
        await started
        // Time passing must not release resources while the writer is still gated.
        await vi.advanceTimersByTimeAsync(60_000)
        await new Promise((resolve) => setImmediate(resolve))
        expect(settled, 'operation resolved while its metric writer was still pending').toBe(false)
        if (op === 'delete') {
          expect(await readFile(`${resolveFlatPath(dataDir, key)}.tombstone`, 'utf8')).toBeTruthy()
        }
      } finally {
        releaseMetric()
        try {
          await observed
        } finally {
          vi.useRealTimers()
        }
      }
      expect(metricRecord).toMatchObject({ op })
    }
  )

  it('reports metric failures without replacing a committed write result', async () => {
    const store = createStore(await createDataDir())
    const metricFailure = new Error('metric disk unavailable')
    const remoteFailure = new Error('remote unavailable')
    const logger = { warn: vi.fn() }
    appendStorageDivergenceMetric.mockRejectedValueOnce(metricFailure)
    const result = await store.write(
      'metric-failed.json',
      { ok: true },
      {
        storagePolicyOverride: GCS_POLICY,
        gcsWriteImpl: vi.fn().mockRejectedValue(remoteFailure),
        logger,
      }
    )
    expect(result.remoteErrors).toEqual([{ backend: 'gcs', error: remoteFailure }])
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('divergence metric'),
      metricFailure
    )
  })
})
