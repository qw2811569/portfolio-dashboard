// @ts-check
// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { collectStorageDiagnostics } from '../../api/__diag/storage.js'
import {
  __resetGcsBreakerForTest,
  createFlatDataPathResolver,
  createHybridStore,
} from '../../api/_lib/hybrid-store.js'
import { writeLocalSidecar } from '../../api/_lib/local-json-store.js'
import { createGcsError, createGcsMock } from '../api/_lib/helpers/gcs-mock.js'

const GCS_POLICY = {
  primary: 'gcs',
  shadowRead: false,
  shadowWrite: false,
}

const DEFAULT_SIDE_CAR = {
  remoteGeneration: '5',
  remoteBackend: 'gcs',
  updatedAt: '2026-06-17T01:02:03.000Z',
}

const originalEnv = { ...process.env }
let tempRoots = []

async function createDataDir() {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'hybrid-breaker-'))
  tempRoots.push(tempRoot)
  const dataDir = path.join(tempRoot, 'data')
  await mkdir(dataDir, { recursive: true })
  return dataDir
}

function resolveFlatPath(dataDir, key) {
  return createFlatDataPathResolver(dataDir)(key)
}

function createStore(dataDir, { keyspace = 'test.breaker', authoritySource = 'remote' } = {}) {
  const resolveDataPath = createFlatDataPathResolver(dataDir)
  return createHybridStore({
    keyspaceId: keyspace,
    loggerPrefix: keyspace,
    resolveStoragePolicy: () => GCS_POLICY,
    localPath: (key) => resolveDataPath(String(key || '').trim()),
    localRootPath: dataDir,
    vercelKey: (key) => String(key || '').trim(),
    gcsKey: (key) => String(key || '').trim(),
    bucketClass: 'private',
    authoritySource,
    getVercelToken: () => 'blob-token',
  })
}

async function seedLocalCache(
  dataDir,
  key,
  payload = { value: 'cached' },
  sidecar = DEFAULT_SIDE_CAR
) {
  const localPath = resolveFlatPath(dataDir, key)
  await mkdir(path.dirname(localPath), { recursive: true })
  await writeFile(localPath, JSON.stringify(payload, null, 2), 'utf8')
  await writeLocalSidecar(localPath, sidecar)
  return { localPath, payload, sidecar }
}

function readWithGcs(store, key, gcs, options = {}) {
  return store.readWithMeta(key, {
    gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
    storagePolicyOverride: GCS_POLICY,
    ...options,
  })
}

function readVersionWithGcs(store, key, gcs, options = {}) {
  return store.readWithVersion(key, {
    gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
    storagePolicyOverride: GCS_POLICY,
    ...options,
  })
}

function plainReadWithGcs(store, key, gcs, options = {}) {
  return store.read(key, {
    gcsReadImpl: gcs.gcsReadImpl,
    storagePolicyOverride: GCS_POLICY,
    ...options,
  })
}

function writeIfVersionWithGcs(store, key, payload, expectedVersionToken, gcs, options = {}) {
  return store.writeIfVersion(key, payload, expectedVersionToken, {
    gcsReadImpl: gcs.gcsReadImpl,
    gcsWriteImpl: gcs.gcsWriteImpl,
    storagePolicyOverride: GCS_POLICY,
    remoteCas: true,
    ...options,
  })
}

function expectLocalDegraded(result, payload, sidecar, degradedReason) {
  expect(result).toEqual({
    payload,
    meta: {
      source: 'local-cache',
      degraded: true,
      degradedReason,
      asOf: null,
      cacheUpdatedAt: sidecar.updatedAt,
      remoteGeneration: sidecar.remoteGeneration,
      writable: false,
    },
  })
}

function expectLocalVersion(result, payload) {
  expect(result).toMatchObject({
    payload,
    versionToken: expect.stringMatching(/^local:/),
  })
}

function expectBreakerOpenTransientError() {
  return expect.objectContaining({
    name: 'GcsReadBreakerOpenError',
    code: 503,
    status: 503,
    statusCode: 503,
    reason: 'breaker-open',
    degradedReason: 'breaker-open',
    transient: true,
  })
}

function getBreakerState(keyspace) {
  return collectStorageDiagnostics(
    { ...process.env },
    { divergenceLogDir: path.join(os.tmpdir(), 'missing-breaker-divergence') }
  ).gcsReadBreaker.keyspaces[keyspace]
}

describe('hybrid-store GCS read circuit breaker', () => {
  beforeEach(() => {
    process.env = { ...originalEnv }
    process.env.GCS_BUCKET_PRIVATE = 'unit-test-private'
    delete process.env.STORAGE_GCS_BREAKER_THRESHOLD
    delete process.env.STORAGE_GCS_BREAKER_COOLDOWN_MS
    tempRoots = []
    __resetGcsBreakerForTest()
    vi.useRealTimers()
  })

  afterEach(async () => {
    vi.useRealTimers()
    __resetGcsBreakerForTest()
    process.env = { ...originalEnv }
    await Promise.all(tempRoots.map((tempRoot) => rm(tempRoot, { recursive: true, force: true })))
    tempRoots = []
    vi.restoreAllMocks()
  })

  it('opens after N consecutive transient failures and short-circuits to local-cache', async () => {
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '2'
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const gcs = createGcsMock()
    const { payload, sidecar } = await seedLocalCache(dataDir, 'transient.json')
    gcs.setReadError('unit-test-private', 'transient.json', createGcsError('transient'))

    expectLocalDegraded(
      await readWithGcs(store, 'transient.json', gcs),
      payload,
      sidecar,
      'transient'
    )
    expectLocalDegraded(
      await readWithGcs(store, 'transient.json', gcs),
      payload,
      sidecar,
      'transient'
    )

    const shortCircuited = await readWithGcs(store, 'transient.json', gcs)

    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(2)
    expectLocalDegraded(shortCircuited, payload, sidecar, 'breaker-open')
  })

  it('plain read fast-fails without calling gcsRead while the shared breaker is open', async () => {
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '1'
    const keyspace = 'test.breaker.plain-open'
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { keyspace })
    const gcs = createGcsMock()
    const { payload, sidecar } = await seedLocalCache(dataDir, 'plain-open.json')
    gcs.setReadError('unit-test-private', 'plain-open.json', createGcsError('transient'))

    expectLocalDegraded(
      await readWithGcs(store, 'plain-open.json', gcs),
      payload,
      sidecar,
      'transient'
    )
    gcs.gcsReadImpl.mockClear()

    await expect(plainReadWithGcs(store, 'plain-open.json', gcs)).rejects.toEqual(
      expectBreakerOpenTransientError()
    )
    expect(gcs.gcsReadImpl).not.toHaveBeenCalled()
    expect(getBreakerState(keyspace)).toMatchObject({
      state: 'open',
      consecutiveFailures: 1,
    })
  })

  it('CAS preflight fast-fails without calling GCS when the plain-read breaker is open', async () => {
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '1'
    const keyspace = 'test.breaker.cas-preflight'
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { keyspace, authoritySource: 'local' })
    const gcs = createGcsMock()
    gcs.setReadError('unit-test-private', 'cas-preflight.json', createGcsError('transient'))

    await expect(plainReadWithGcs(store, 'cas-preflight.json', gcs)).rejects.toMatchObject({
      code: 503,
    })
    gcs.gcsReadImpl.mockClear()
    gcs.gcsWriteImpl.mockClear()

    await expect(
      writeIfVersionWithGcs(store, 'cas-preflight.json', { value: 'next' }, null, gcs)
    ).rejects.toEqual(expectBreakerOpenTransientError())
    expect(gcs.gcsReadImpl).not.toHaveBeenCalled()
    expect(gcs.gcsWriteImpl).not.toHaveBeenCalled()
  })

  it('plain read transient failures open the same breaker used by readWithMeta and readWithVersion', async () => {
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '2'
    const keyspace = 'test.breaker.plain-shared'
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { keyspace })
    const gcs = createGcsMock()
    const { payload, sidecar } = await seedLocalCache(dataDir, 'plain-shared.json')
    gcs.setReadError('unit-test-private', 'plain-shared.json', createGcsError('transient'))

    await expect(plainReadWithGcs(store, 'plain-shared.json', gcs)).rejects.toMatchObject({
      code: 503,
    })
    await expect(plainReadWithGcs(store, 'plain-shared.json', gcs)).rejects.toMatchObject({
      code: 503,
    })
    expect(gcs.gcsReadImpl).toHaveBeenCalledTimes(2)

    gcs.clearReadError('unit-test-private', 'plain-shared.json')
    gcs.setObject(
      'unit-test-private',
      'plain-shared.json',
      { value: 'remote-after-open' },
      {
        generation: '41',
      }
    )
    gcs.gcsReadImpl.mockClear()
    gcs.gcsReadWithVersionImpl.mockClear()

    expectLocalDegraded(
      await readWithGcs(store, 'plain-shared.json', gcs),
      payload,
      sidecar,
      'breaker-open'
    )
    expectLocalVersion(await readVersionWithGcs(store, 'plain-shared.json', gcs), payload)
    expect(gcs.gcsReadImpl).not.toHaveBeenCalled()
    expect(gcs.gcsReadWithVersionImpl).not.toHaveBeenCalled()
    expect(getBreakerState(keyspace)).toMatchObject({
      state: 'open',
      consecutiveFailures: 2,
    })
  })

  it('plain read resets on clean miss or hit and ignores corrupt JSON for breaker counts', async () => {
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '2'
    const keyspace = 'test.breaker.plain-reset'
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { keyspace })
    const gcs = createGcsMock()

    gcs.setReadError('unit-test-private', 'plain-reset.json', createGcsError('transient'))
    await expect(plainReadWithGcs(store, 'plain-reset.json', gcs)).rejects.toMatchObject({
      code: 503,
    })
    gcs.setCleanMiss('unit-test-private', 'plain-reset.json')
    await expect(plainReadWithGcs(store, 'plain-reset.json', gcs)).resolves.toBeNull()
    expect(getBreakerState(keyspace)).toMatchObject({
      state: 'closed',
      consecutiveFailures: 0,
    })

    gcs.setReadError('unit-test-private', 'plain-reset.json', createGcsError('transient'))
    await expect(plainReadWithGcs(store, 'plain-reset.json', gcs)).rejects.toMatchObject({
      code: 503,
    })
    gcs.clearReadError('unit-test-private', 'plain-reset.json')
    gcs.setObject('unit-test-private', 'plain-reset.json', { value: 'remote-hit' })
    await expect(plainReadWithGcs(store, 'plain-reset.json', gcs)).resolves.toEqual({
      value: 'remote-hit',
    })
    expect(getBreakerState(keyspace)).toMatchObject({
      state: 'closed',
      consecutiveFailures: 0,
    })

    gcs.setCorruptJson('unit-test-private', 'plain-corrupt.json')
    await expect(plainReadWithGcs(store, 'plain-corrupt.json', gcs)).rejects.toMatchObject({
      code: 'REMOTE_CORRUPT',
      cause: expect.any(SyntaxError),
    })
    await expect(plainReadWithGcs(store, 'plain-corrupt.json', gcs)).rejects.toMatchObject({
      code: 'REMOTE_CORRUPT',
      cause: expect.any(SyntaxError),
    })
    expect(getBreakerState(keyspace)).toMatchObject({
      state: 'closed',
      consecutiveFailures: 0,
    })

    gcs.setObject('unit-test-private', 'plain-corrupt.json', { value: 'after-corrupt' })
    await expect(plainReadWithGcs(store, 'plain-corrupt.json', gcs)).resolves.toEqual({
      value: 'after-corrupt',
    })
  })

  it('short-circuits readWithVersion to the local version while the shared breaker is open', async () => {
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '1'
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const gcs = createGcsMock()
    const { payload, sidecar } = await seedLocalCache(dataDir, 'versioned-short.json')
    gcs.setReadError('unit-test-private', 'versioned-short.json', createGcsError('transient'))

    expectLocalDegraded(
      await readWithGcs(store, 'versioned-short.json', gcs),
      payload,
      sidecar,
      'transient'
    )
    gcs.gcsReadWithVersionImpl.mockClear()

    const shortCircuited = await readVersionWithGcs(store, 'versioned-short.json', gcs)

    expect(gcs.gcsReadWithVersionImpl).not.toHaveBeenCalled()
    expectLocalVersion(shortCircuited, payload)
  })

  it('counts versioned-read transient failures toward the same breaker used by readWithMeta', async () => {
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '2'
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { keyspace: 'test.breaker.versioned' })
    const gcs = createGcsMock()
    const { payload, sidecar } = await seedLocalCache(dataDir, 'versioned-transient.json')
    gcs.setReadError('unit-test-private', 'versioned-transient.json', createGcsError('transient'))

    await expect(readVersionWithGcs(store, 'versioned-transient.json', gcs)).rejects.toMatchObject({
      code: 503,
    })
    await expect(readVersionWithGcs(store, 'versioned-transient.json', gcs)).rejects.toMatchObject({
      code: 503,
    })

    gcs.gcsReadWithVersionImpl.mockClear()
    gcs.clearReadError('unit-test-private', 'versioned-transient.json')
    gcs.setObject(
      'unit-test-private',
      'versioned-transient.json',
      { value: 'remote-after-open' },
      { generation: '31' }
    )

    expectLocalDegraded(
      await readWithGcs(store, 'versioned-transient.json', gcs),
      payload,
      sidecar,
      'breaker-open'
    )
    expect(gcs.gcsReadWithVersionImpl).not.toHaveBeenCalled()
    expect(
      collectStorageDiagnostics(
        { ...process.env },
        { divergenceLogDir: path.join(os.tmpdir(), 'missing-breaker-divergence') }
      ).gcsReadBreaker.keyspaces['test.breaker.versioned']
    ).toMatchObject({
      state: 'open',
      consecutiveFailures: 2,
    })
  })

  it('allows one half-open probe after cooldown and closes on probe success', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-17T00:00:00.000Z'))
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '1'
    process.env.STORAGE_GCS_BREAKER_COOLDOWN_MS = '1000'
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const gcs = createGcsMock()
    const { payload, sidecar } = await seedLocalCache(dataDir, 'probe-success.json')
    gcs.setReadError('unit-test-private', 'probe-success.json', createGcsError('transient'))

    expectLocalDegraded(
      await readWithGcs(store, 'probe-success.json', gcs),
      payload,
      sidecar,
      'transient'
    )
    expectLocalDegraded(
      await readWithGcs(store, 'probe-success.json', gcs),
      payload,
      sidecar,
      'breaker-open'
    )
    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(1)

    vi.setSystemTime(new Date('2026-06-17T00:00:01.000Z'))
    gcs.clearReadError('unit-test-private', 'probe-success.json')
    gcs.setObject(
      'unit-test-private',
      'probe-success.json',
      { value: 'remote' },
      { generation: '9' }
    )

    const probe = await readWithGcs(store, 'probe-success.json', gcs)

    expect(probe.payload).toEqual({ value: 'remote' })
    expect(probe.meta).toMatchObject({
      source: 'remote',
      degraded: false,
      degradedReason: null,
      remoteGeneration: '9',
    })
    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(2)

    await readWithGcs(store, 'probe-success.json', gcs)

    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(3)
    expect(
      collectStorageDiagnostics(
        { ...process.env },
        { divergenceLogDir: path.join(os.tmpdir(), 'missing-breaker-divergence') }
      ).gcsReadBreaker.keyspaces['test.breaker']
    ).toMatchObject({
      state: 'closed',
      consecutiveFailures: 0,
      openedAt: null,
    })
  })

  it('reopens when the half-open probe fails', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-17T00:00:00.000Z'))
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '1'
    process.env.STORAGE_GCS_BREAKER_COOLDOWN_MS = '1000'
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const gcs = createGcsMock()
    const { payload, sidecar } = await seedLocalCache(dataDir, 'probe-fail.json')
    gcs.setReadError('unit-test-private', 'probe-fail.json', createGcsError('permission'))

    await readWithGcs(store, 'probe-fail.json', gcs)
    expectLocalDegraded(
      await readWithGcs(store, 'probe-fail.json', gcs),
      payload,
      sidecar,
      'breaker-open'
    )

    vi.setSystemTime(new Date('2026-06-17T00:00:01.000Z'))
    expectLocalDegraded(
      await readWithGcs(store, 'probe-fail.json', gcs),
      payload,
      sidecar,
      'permission'
    )

    const shortCircuited = await readWithGcs(store, 'probe-fail.json', gcs)

    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(2)
    expectLocalDegraded(shortCircuited, payload, sidecar, 'breaker-open')
    expect(
      collectStorageDiagnostics(
        { ...process.env },
        { divergenceLogDir: path.join(os.tmpdir(), 'missing-breaker-divergence') }
      ).gcsReadBreaker.keyspaces['test.breaker']
    ).toMatchObject({
      state: 'open',
      openedAt: '2026-06-17T00:00:01.000Z',
    })
  })

  it('does not count corrupt remote JSON toward the breaker', async () => {
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '1'
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const gcs = createGcsMock()
    const logger = { error: vi.fn(), warn: vi.fn() }
    const { payload, sidecar } = await seedLocalCache(dataDir, 'corrupt.json')
    gcs.setCorruptJson('unit-test-private', 'corrupt.json', { generation: '10' })

    expectLocalDegraded(
      await readWithGcs(store, 'corrupt.json', gcs, { logger }),
      payload,
      sidecar,
      'remote-corrupt'
    )
    expectLocalDegraded(
      await readWithGcs(store, 'corrupt.json', gcs, { logger }),
      payload,
      sidecar,
      'remote-corrupt'
    )

    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(2)
    expect(logger.error).toHaveBeenCalledTimes(2)
  })

  it('resets the failure counter on remote success and clean remote miss', async () => {
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '2'
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const gcs = createGcsMock()
    const { payload, sidecar } = await seedLocalCache(dataDir, 'reset.json')

    gcs.setReadError('unit-test-private', 'reset.json', createGcsError('transient'))
    expectLocalDegraded(await readWithGcs(store, 'reset.json', gcs), payload, sidecar, 'transient')
    gcs.clearReadError('unit-test-private', 'reset.json')
    gcs.setObject('unit-test-private', 'reset.json', { value: 'remote' }, { generation: '11' })
    await expect(readWithGcs(store, 'reset.json', gcs)).resolves.toMatchObject({
      payload: { value: 'remote' },
      meta: { source: 'remote' },
    })
    gcs.setReadError('unit-test-private', 'reset.json', createGcsError('transient'))
    await readWithGcs(store, 'reset.json', gcs)
    await readWithGcs(store, 'reset.json', gcs)
    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(4)

    __resetGcsBreakerForTest()
    gcs.gcsReadWithVersionImpl.mockClear()
    gcs.setReadError('unit-test-private', 'reset.json', createGcsError('transient'))
    await readWithGcs(store, 'reset.json', gcs)
    gcs.setCleanMiss('unit-test-private', 'reset.json')
    await expect(readWithGcs(store, 'reset.json', gcs)).resolves.toMatchObject({
      payload: null,
      meta: { source: 'remote-miss', degraded: false },
    })
    gcs.setReadError('unit-test-private', 'reset.json', createGcsError('transient'))
    await readWithGcs(store, 'reset.json', gcs)
    await readWithGcs(store, 'reset.json', gcs)

    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(4)
  })

  it('does not open on alternating transient failures and clean remote misses', async () => {
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '2'
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { keyspace: 'test.breaker.alternating' })
    const gcs = createGcsMock()
    const { payload, sidecar } = await seedLocalCache(dataDir, 'alternating.json')

    for (let index = 0; index < 3; index += 1) {
      gcs.setReadError('unit-test-private', 'alternating.json', createGcsError('transient'))
      expectLocalDegraded(
        await readWithGcs(store, 'alternating.json', gcs),
        payload,
        sidecar,
        'transient'
      )
      gcs.setCleanMiss('unit-test-private', 'alternating.json')
      await expect(readWithGcs(store, 'alternating.json', gcs)).resolves.toMatchObject({
        payload: null,
        meta: { source: 'remote-miss', degraded: false },
      })
    }

    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(6)
    expect(
      collectStorageDiagnostics(
        { ...process.env },
        { divergenceLogDir: path.join(os.tmpdir(), 'missing-breaker-divergence') }
      ).gcsReadBreaker.keyspaces['test.breaker.alternating']
    ).toMatchObject({
      state: 'closed',
      consecutiveFailures: 0,
      openedAt: null,
    })
  })

  it('returns graceful degraded metadata when breaker-open local fallback is corrupt', async () => {
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '1'
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { keyspace: 'test.breaker.local-corrupt' })
    const gcs = createGcsMock()
    const logger = { warn: vi.fn() }
    const localPath = resolveFlatPath(dataDir, 'local-corrupt.json')
    await mkdir(path.dirname(localPath), { recursive: true })
    await writeFile(localPath, '{not-json', 'utf8')
    await writeLocalSidecar(localPath, DEFAULT_SIDE_CAR)
    gcs.setReadError('unit-test-private', 'local-corrupt.json', createGcsError('transient'))

    await expect(readWithGcs(store, 'local-corrupt.json', gcs, { logger })).resolves.toMatchObject({
      payload: null,
      meta: {
        source: 'local-cache',
        degraded: true,
        degradedReason: expect.stringContaining('local-corrupt'),
        cacheUpdatedAt: DEFAULT_SIDE_CAR.updatedAt,
        remoteGeneration: DEFAULT_SIDE_CAR.remoteGeneration,
        writable: false,
      },
    })

    gcs.gcsReadWithVersionImpl.mockClear()
    await expect(readWithGcs(store, 'local-corrupt.json', gcs, { logger })).resolves.toMatchObject({
      payload: null,
      meta: {
        source: 'local-cache',
        degraded: true,
        degradedReason: expect.stringContaining('breaker-open+local-corrupt'),
        cacheUpdatedAt: DEFAULT_SIDE_CAR.updatedAt,
        remoteGeneration: DEFAULT_SIDE_CAR.remoteGeneration,
        writable: false,
      },
    })
    expect(gcs.gcsReadWithVersionImpl).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalled()
  })

  it('isolates breaker state by keyspace', async () => {
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '1'
    const dataDir = await createDataDir()
    const storeA = createStore(dataDir, { keyspace: 'test.breaker.a' })
    const storeB = createStore(dataDir, { keyspace: 'test.breaker.b' })
    const gcs = createGcsMock()
    const seededA = await seedLocalCache(dataDir, 'shared-a.json', { value: 'cached-a' })
    await seedLocalCache(dataDir, 'shared-b.json', { value: 'cached-b' })
    gcs.setReadError('unit-test-private', 'shared-a.json', createGcsError('transient'))
    gcs.setObject('unit-test-private', 'shared-b.json', { value: 'remote-b' }, { generation: '22' })

    await readWithGcs(storeA, 'shared-a.json', gcs)
    expectLocalDegraded(
      await readWithGcs(storeA, 'shared-a.json', gcs),
      seededA.payload,
      seededA.sidecar,
      'breaker-open'
    )
    await expect(readWithGcs(storeB, 'shared-b.json', gcs)).resolves.toMatchObject({
      payload: { value: 'remote-b' },
      meta: { source: 'remote', remoteGeneration: '22' },
    })

    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(2)
  })

  it('honors threshold/cooldown env overrides and falls back to defaults for invalid env', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-17T00:00:00.000Z'))
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const gcs = createGcsMock()
    const { payload, sidecar } = await seedLocalCache(dataDir, 'env.json')
    gcs.setReadError('unit-test-private', 'env.json', createGcsError('transient'))

    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '2'
    process.env.STORAGE_GCS_BREAKER_COOLDOWN_MS = '50'
    await readWithGcs(store, 'env.json', gcs)
    await readWithGcs(store, 'env.json', gcs)
    vi.setSystemTime(new Date('2026-06-17T00:00:00.049Z'))
    expectLocalDegraded(await readWithGcs(store, 'env.json', gcs), payload, sidecar, 'breaker-open')
    vi.setSystemTime(new Date('2026-06-17T00:00:00.050Z'))
    expectLocalDegraded(await readWithGcs(store, 'env.json', gcs), payload, sidecar, 'transient')
    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(3)

    __resetGcsBreakerForTest()
    gcs.gcsReadWithVersionImpl.mockClear()
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = 'not-a-number'
    process.env.STORAGE_GCS_BREAKER_COOLDOWN_MS = 'not-a-number'
    vi.setSystemTime(new Date('2026-06-17T01:00:00.000Z'))

    for (let index = 0; index < 5; index += 1) {
      await readWithGcs(store, 'env.json', gcs)
    }
    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(5)
    expectLocalDegraded(await readWithGcs(store, 'env.json', gcs), payload, sidecar, 'breaker-open')
    vi.setSystemTime(new Date('2026-06-17T01:00:29.999Z'))
    expectLocalDegraded(await readWithGcs(store, 'env.json', gcs), payload, sidecar, 'breaker-open')
    vi.setSystemTime(new Date('2026-06-17T01:00:30.000Z'))
    expectLocalDegraded(await readWithGcs(store, 'env.json', gcs), payload, sidecar, 'transient')

    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(6)
    expect(
      collectStorageDiagnostics(
        { ...process.env },
        { divergenceLogDir: path.join(os.tmpdir(), 'missing-breaker-divergence') }
      ).gcsReadBreaker.policy
    ).toEqual({
      threshold: 5,
      cooldownMs: 30000,
    })
  })

  it('__resetGcsBreakerForTest clears open breaker state between cases', async () => {
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '1'
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const gcs = createGcsMock()
    const { payload, sidecar } = await seedLocalCache(dataDir, 'reset-hook.json')
    gcs.setReadError('unit-test-private', 'reset-hook.json', createGcsError('transient'))

    await readWithGcs(store, 'reset-hook.json', gcs)
    expectLocalDegraded(
      await readWithGcs(store, 'reset-hook.json', gcs),
      payload,
      sidecar,
      'breaker-open'
    )
    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(1)

    __resetGcsBreakerForTest()
    expectLocalDegraded(
      await readWithGcs(store, 'reset-hook.json', gcs),
      payload,
      sidecar,
      'transient'
    )
    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(2)
  })

  it('exposes token-safe per-keyspace breaker diagnostics', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-17T02:00:00.000Z'))
    process.env.STORAGE_GCS_BREAKER_THRESHOLD = '1'
    process.env.STORAGE_GCS_BREAKER_COOLDOWN_MS = '1234'
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { keyspace: 'test.breaker.diag' })
    const gcs = createGcsMock()
    await seedLocalCache(dataDir, 'diag.json')
    gcs.setReadError('unit-test-private', 'diag.json', createGcsError('permission'))

    await readWithGcs(store, 'diag.json', gcs)

    const diagnostics = collectStorageDiagnostics(
      {
        ...process.env,
        GCS_BUCKET_PRIVATE: 'private-secret-bucket',
        STORAGE_DIAG_TOKEN: 'diag-secret',
      },
      { divergenceLogDir: path.join(os.tmpdir(), 'missing-breaker-divergence') }
    )

    expect(diagnostics.gcsReadBreaker).toEqual({
      policy: {
        threshold: 1,
        cooldownMs: 1234,
      },
      keyspaces: {
        'test.breaker.diag': {
          state: 'open',
          consecutiveFailures: 1,
          openedAt: '2026-06-17T02:00:00.000Z',
        },
      },
    })
    expect(JSON.stringify(diagnostics)).not.toContain('private-secret-bucket')
    expect(JSON.stringify(diagnostics)).not.toContain('diag-secret')
  })
})
