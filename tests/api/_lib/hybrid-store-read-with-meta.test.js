// @ts-check
// @vitest-environment node

import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createFlatDataPathResolver, createHybridStore } from '../../../api/_lib/hybrid-store.js'
import { readLocalSidecar, writeLocalSidecar } from '../../../api/_lib/local-json-store.js'
import { createGcsError, createGcsMock } from './helpers/gcs-mock.js'

const GCS_POLICY = {
  primary: 'gcs',
  shadowRead: false,
  shadowWrite: false,
}

const LOCAL_POLICY = {
  primary: 'local',
  shadowRead: false,
  shadowWrite: false,
}

const VERCEL_POLICY = {
  primary: 'vercel',
  shadowRead: false,
  shadowWrite: false,
}

let tempRoots = []

async function createDataDir() {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'hybrid-read-meta-'))
  tempRoots.push(tempRoot)
  const dataDir = path.join(tempRoot, 'data')
  await mkdir(dataDir, { recursive: true })
  return dataDir
}

function resolveFlatPath(dataDir, key) {
  return createFlatDataPathResolver(dataDir)(key)
}

function createStore(dataDir, overrides = {}) {
  const resolveDataPath = createFlatDataPathResolver(dataDir)
  return createHybridStore({
    keyspaceId: 'test.read_meta',
    loggerPrefix: 'test-read-meta',
    resolveStoragePolicy: () => overrides.policy || GCS_POLICY,
    localPath: (key) => resolveDataPath(String(key || '').trim()),
    localRootPath: dataDir,
    vercelKey: (key) => String(key || '').trim(),
    gcsKey: (key) => String(key || '').trim(),
    bucketClass: 'private',
    authoritySource: overrides.authoritySource || 'remote',
    getVercelToken: () => 'blob-token',
  })
}

async function writeLocalPayload(filePath, payload) {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8')
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'))
}

describe('api/_lib/hybrid-store.js readWithMeta', () => {
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'unit-test-private'
    tempRoots = []
  })

  afterEach(async () => {
    delete process.env.GCS_BUCKET_PRIVATE
    await Promise.all(tempRoots.map((tempRoot) => rm(tempRoot, { recursive: true, force: true })))
    vi.restoreAllMocks()
  })

  it('serves a GCS hit as remote and refreshes the local sidecar with generation metadata', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const localPath = resolveFlatPath(dataDir, 'hit.json')
    const gcs = createGcsMock()
    gcs.setObject('unit-test-private', 'hit.json', { value: 'remote' }, { generation: '7' })
    await writeLocalPayload(localPath, { value: 'old-local' })
    await writeLocalSidecar(localPath, {
      remoteGeneration: '3',
      remoteBackend: 'gcs',
      updatedAt: '2026-06-01T00:00:00.000Z',
    })

    const result = await store.readWithMeta('hit.json', {
      gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
      storagePolicyOverride: GCS_POLICY,
    })

    expect(result.payload).toEqual({ value: 'remote' })
    expect(result.meta).toMatchObject({
      source: 'remote',
      degraded: false,
      degradedReason: null,
      asOf: null,
      remoteGeneration: '7',
      writable: true,
    })
    expect(result.meta.cacheUpdatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(await readJson(localPath)).toEqual({ value: 'remote' })
    await expect(readLocalSidecar(localPath)).resolves.toMatchObject({
      remoteGeneration: '7',
      remoteBackend: 'gcs',
      updatedAt: result.meta.cacheUpdatedAt,
      gcsKey: 'hit.json',
      bucketName: 'unit-test-private',
    })
  })

  it('serves degraded local-cache on GCS transient throw without promoting or refreshing sidecar', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const localPath = resolveFlatPath(dataDir, 'transient.json')
    const gcs = createGcsMock()
    const sidecar = {
      remoteGeneration: '5',
      remoteBackend: 'gcs',
      updatedAt: '2026-06-10T01:02:03.000Z',
    }
    await writeLocalPayload(localPath, { value: 'cached' })
    await writeLocalSidecar(localPath, sidecar)
    gcs.setReadError('unit-test-private', 'transient.json', createGcsError('transient'))

    const result = await store.readWithMeta('transient.json', {
      gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
      storagePolicyOverride: GCS_POLICY,
    })

    expect(result).toEqual({
      payload: { value: 'cached' },
      meta: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        asOf: null,
        cacheUpdatedAt: sidecar.updatedAt,
        remoteGeneration: '5',
        writable: false,
      },
    })
    expect(await readJson(localPath)).toEqual({ value: 'cached' })
    await expect(readLocalSidecar(localPath)).resolves.toEqual(sidecar)
  })

  it('marks corrupt remote JSON as degraded local-cache and does not rewrite sidecar', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const localPath = resolveFlatPath(dataDir, 'corrupt.json')
    const gcs = createGcsMock()
    const logger = { error: vi.fn(), warn: vi.fn() }
    const sidecar = {
      remoteGeneration: '8',
      remoteBackend: 'gcs',
      updatedAt: '2026-06-11T01:02:03.000Z',
    }
    await writeLocalPayload(localPath, { value: 'cached-corrupt-fallback' })
    await writeLocalSidecar(localPath, sidecar)
    gcs.setCorruptJson('unit-test-private', 'corrupt.json', { generation: '9' })

    const result = await store.readWithMeta('corrupt.json', {
      gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
      storagePolicyOverride: GCS_POLICY,
      logger,
    })

    expect(result).toEqual({
      payload: { value: 'cached-corrupt-fallback' },
      meta: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'remote-corrupt',
        asOf: null,
        cacheUpdatedAt: sidecar.updatedAt,
        remoteGeneration: '8',
        writable: false,
      },
    })
    await expect(readLocalSidecar(localPath)).resolves.toEqual(sidecar)
    expect(logger.error).toHaveBeenCalledWith(
      '[hybrid-store] remote data corruption for corrupt.json',
      expect.objectContaining({
        key: 'corrupt.json',
        keyspace: 'test.read_meta',
        gcsKey: 'corrupt.json',
        bucketName: 'unit-test-private',
        reason: 'remote-corrupt',
        error: expect.objectContaining({ code: 'REMOTE_CORRUPT', cause: expect.any(SyntaxError) }),
      })
    )
  })

  it('returns remote-miss on GCS clean miss without touching stale local cache', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const localPath = resolveFlatPath(dataDir, 'miss.json')
    const gcs = createGcsMock()
    const sidecar = {
      remoteGeneration: '11',
      remoteBackend: 'gcs',
      updatedAt: '2026-06-01T00:00:00.000Z',
    }
    await writeLocalPayload(localPath, { value: 'must-not-resurrect' })
    await writeLocalSidecar(localPath, sidecar)
    gcs.setCleanMiss('unit-test-private', 'miss.json')

    const result = await store.readWithMeta('miss.json', {
      gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
      storagePolicyOverride: GCS_POLICY,
    })

    expect(result).toEqual({
      payload: null,
      meta: {
        source: 'remote-miss',
        degraded: false,
        degradedReason: null,
        asOf: null,
        cacheUpdatedAt: null,
        remoteGeneration: null,
        writable: true,
      },
    })
    expect(await readJson(localPath)).toEqual({ value: 'must-not-resurrect' })
    await expect(readLocalSidecar(localPath)).resolves.toEqual(sidecar)
  })

  it('returns degraded null payload when GCS throws and no local cache exists', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const localPath = resolveFlatPath(dataDir, 'no-cache.json')
    const gcs = createGcsMock()
    gcs.setReadError('unit-test-private', 'no-cache.json', createGcsError('permission'))

    const result = await store.readWithMeta('no-cache.json', {
      gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
      storagePolicyOverride: GCS_POLICY,
    })

    expect(result).toEqual({
      payload: null,
      meta: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'permission',
        asOf: null,
        cacheUpdatedAt: null,
        remoteGeneration: null,
        writable: false,
      },
    })
    await expect(stat(localPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps local-authority reads non-degraded', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { authoritySource: 'local', policy: LOCAL_POLICY })
    const localPath = resolveFlatPath(dataDir, 'local.json')
    await writeLocalPayload(localPath, { value: 'local' })

    const result = await store.readWithMeta('local.json', {
      storagePolicyOverride: LOCAL_POLICY,
    })

    expect(result).toEqual({
      payload: { value: 'local' },
      meta: {
        source: 'local',
        degraded: false,
        degradedReason: null,
        asOf: null,
        cacheUpdatedAt: null,
        remoteGeneration: null,
        writable: true,
      },
    })
  })

  it('labels remote-authority local-primary reads by the local backend that served them', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { authoritySource: 'remote', policy: LOCAL_POLICY })
    const localPath = resolveFlatPath(dataDir, 'rollback-drill.json')
    await writeLocalPayload(localPath, { value: 'rollback-local' })

    const result = await store.readWithMeta('rollback-drill.json', {
      storagePolicyOverride: LOCAL_POLICY,
    })

    expect(result).toEqual({
      payload: { value: 'rollback-local' },
      meta: {
        source: 'local',
        degraded: false,
        degradedReason: null,
        asOf: null,
        cacheUpdatedAt: null,
        remoteGeneration: null,
        writable: true,
      },
    })
  })

  it('keeps remote-authority vercel-primary readWithMeta hits labeled remote', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { authoritySource: 'remote', policy: VERCEL_POLICY })
    const getImpl = vi.fn().mockResolvedValue({
      stream: new Response(JSON.stringify({ value: 'vercel-remote' })).body,
    })

    const result = await store.readWithMeta('vercel-hit.json', {
      getImpl,
      storagePolicyOverride: VERCEL_POLICY,
    })

    expect(result).toEqual({
      payload: { value: 'vercel-remote' },
      meta: {
        source: 'remote',
        degraded: false,
        degradedReason: null,
        asOf: null,
        cacheUpdatedAt: null,
        remoteGeneration: null,
        writable: true,
      },
    })
    expect(getImpl).toHaveBeenCalledWith(
      'vercel-hit.json',
      expect.objectContaining({
        access: 'private',
        token: 'blob-token',
        useCache: false,
      })
    )
  })

  it('read() returns null for remote-authority GCS clean miss instead of resurrecting local', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const localPath = resolveFlatPath(dataDir, 'read-clean-miss.json')
    const gcs = createGcsMock()
    await writeLocalPayload(localPath, { value: 'stale-read-cache' })

    await expect(
      store.read('read-clean-miss.json', {
        gcsReadImpl: gcs.gcsReadImpl,
        storagePolicyOverride: GCS_POLICY,
      })
    ).resolves.toBeNull()
    expect(await readJson(localPath)).toEqual({ value: 'stale-read-cache' })
  })
})
