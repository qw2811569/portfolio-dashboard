// @vitest-environment node

import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createFlatDataPathResolver, createHybridStore } from '../../../api/_lib/hybrid-store.js'
import {
  getSidecarPath,
  listLocalFiles,
  readLocalSidecar,
  writeLocalSidecar,
} from '../../../api/_lib/local-json-store.js'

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

const LOCAL_POLICY = {
  primary: 'local',
  shadowRead: false,
  shadowWrite: false,
}

let tempRoots = []

function createGcsReadResult(payload, generation) {
  return {
    body: Buffer.from(JSON.stringify(payload)),
    generation: String(generation),
  }
}

function createPreconditionError() {
  const error = new Error('precondition failed')
  error.code = 'PRECONDITION_FAILED'
  error.status = 412
  return error
}

async function createDataDir() {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'hybrid-remote-cas-'))
  tempRoots.push(tempRoot)
  const dataDir = path.join(tempRoot, 'data')
  await mkdir(dataDir, { recursive: true })
  return dataDir
}

function createStore(dataDir, overrides = {}) {
  const resolveDataPath = createFlatDataPathResolver(dataDir)
  return createHybridStore({
    keyspaceId: 'test.remote_cas',
    loggerPrefix: 'test-remote-cas',
    resolveStoragePolicy: () => GCS_POLICY,
    localPath: (key) => resolveDataPath(String(key || '').trim()),
    localRootPath: dataDir,
    vercelKey: (key) => String(key || '').trim(),
    gcsKey: (key) => String(key || '').trim(),
    bucketClass: 'private',
    authoritySource: overrides.authoritySource || 'remote',
    promoteOnFallback: overrides.promoteOnFallback ?? true,
    getVercelToken: () => 'blob-token',
  })
}

function resolveFlatPath(dataDir, key) {
  return createFlatDataPathResolver(dataDir)(key)
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'))
}

describe('api/_lib/hybrid-store.js remote-native GCS CAS', () => {
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'unit-test-private'
    tempRoots = []
  })

  afterEach(async () => {
    delete process.env.GCS_BUCKET_PRIVATE
    await Promise.all(tempRoots.map((tempRoot) => rm(tempRoot, { recursive: true, force: true })))
    vi.restoreAllMocks()
  })

  it('round-trips authoritative GCS generations from readWithVersion into writeIfVersion', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const localPath = resolveFlatPath(dataDir, 'doc.json')
    const gcsReadWithVersionImpl = vi.fn().mockResolvedValue(createGcsReadResult({ value: 1 }, 7))
    const gcsWriteIfGenerationImpl = vi.fn().mockResolvedValue({ generation: '8' })

    const current = await store.readWithVersion('doc.json', {
      gcsReadWithVersionImpl,
      storagePolicyOverride: GCS_POLICY,
    })

    expect(current).toEqual({
      payload: { value: 1 },
      versionToken: '7',
    })
    expect(await readJson(localPath)).toEqual({ value: 1 })
    await expect(readLocalSidecar(localPath)).resolves.toMatchObject({
      remoteGeneration: '7',
      remoteBackend: 'gcs',
      gcsKey: 'doc.json',
      bucketName: 'unit-test-private',
    })

    const result = await store.writeIfVersion('doc.json', { value: 2 }, current.versionToken, {
      gcsWriteIfGenerationImpl,
      storagePolicyOverride: GCS_POLICY,
    })

    expect(gcsWriteIfGenerationImpl).toHaveBeenCalledWith(
      'unit-test-private',
      'doc.json',
      JSON.stringify({ value: 2 }, null, 2),
      7,
      expect.objectContaining({
        contentType: 'application/json',
        cacheControl: 'no-store',
        public: false,
      })
    )
    expect(result).toMatchObject({
      key: 'doc.json',
      localPath,
      versionToken: '8',
      remoteResults: [
        expect.objectContaining({
          backend: 'gcs',
          key: 'doc.json',
          status: 'written',
          result: { generation: '8' },
        }),
      ],
      remoteErrors: [],
    })
    expect(await readJson(localPath)).toEqual({ value: 2 })
    await expect(readLocalSidecar(localPath)).resolves.toMatchObject({
      remoteGeneration: '8',
      remoteBackend: 'gcs',
    })
  })

  it('returns null on GCS clean miss in remote authority without serving a stale local-cache token', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const localPath = resolveFlatPath(dataDir, 'doc.json')

    // A stale local cache file + sidecar exist from a prior run.
    await mkdir(path.dirname(localPath), { recursive: true })
    await writeFile(localPath, JSON.stringify({ value: 'stale-local' }), 'utf8')
    await writeLocalSidecar(localPath, { remoteGeneration: '3', remoteBackend: 'gcs' })

    // GCS authoritative read is a clean miss (object genuinely absent).
    const gcsReadWithVersionImpl = vi.fn().mockResolvedValue(null)

    const current = await store.readWithVersion('doc.json', {
      gcsReadWithVersionImpl,
      storagePolicyOverride: GCS_POLICY,
    })

    // DoD 2: clean miss returns null — must NOT surface the stale local token.
    expect(current).toBeNull()
    expect(gcsReadWithVersionImpl).toHaveBeenCalledTimes(1)

    // A subsequent CAS create with expected=null maps to ifGenerationMatch=0.
    const gcsWriteIfGenerationImpl = vi.fn().mockResolvedValue({ generation: '1' })
    await store.writeIfVersion('doc.json', { value: 'created' }, current, {
      gcsWriteIfGenerationImpl,
      storagePolicyOverride: GCS_POLICY,
    })
    expect(gcsWriteIfGenerationImpl).toHaveBeenCalledWith(
      'unit-test-private',
      'doc.json',
      JSON.stringify({ value: 'created' }, null, 2),
      0,
      expect.objectContaining({ contentType: 'application/json' })
    )
  })

  it('maps null expected tokens to ifGenerationMatch=0 and maps existing-object 412 to VERSION_CONFLICT', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const gcsWriteIfGenerationImpl = vi
      .fn()
      .mockResolvedValueOnce({ generation: '1' })
      .mockRejectedValueOnce(createPreconditionError())

    await expect(
      store.writeIfVersion('new.json', { value: 'new' }, null, {
        gcsWriteIfGenerationImpl,
        storagePolicyOverride: GCS_POLICY,
      })
    ).resolves.toMatchObject({ versionToken: '1' })

    await expect(
      store.writeIfVersion('exists.json', { value: 'exists' }, null, {
        gcsWriteIfGenerationImpl,
        storagePolicyOverride: GCS_POLICY,
      })
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', status: 409 })

    expect(gcsWriteIfGenerationImpl.mock.calls[0][3]).toBe(0)
    expect(gcsWriteIfGenerationImpl.mock.calls[1][3]).toBe(0)
  })

  it('maps stale generation precondition failures to VERSION_CONFLICT', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const gcsWriteIfGenerationImpl = vi.fn().mockRejectedValue(createPreconditionError())

    await expect(
      store.writeIfVersion('stale.json', { value: 'next' }, '3', {
        gcsWriteIfGenerationImpl,
        storagePolicyOverride: GCS_POLICY,
      })
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', status: 409 })

    expect(gcsWriteIfGenerationImpl).toHaveBeenCalledWith(
      'unit-test-private',
      'stale.json',
      expect.any(String),
      3,
      expect.any(Object)
    )
  })

  it('lets the GCS precondition, not a local lock, pick the winner for concurrent writers', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    let generation = 1
    const gcsWriteIfGenerationImpl = vi.fn(async (_bucket, _key, _body, expectedGeneration) => {
      await Promise.resolve()
      if (expectedGeneration !== generation) throw createPreconditionError()
      generation += 1
      return { generation: String(generation) }
    })

    const results = await Promise.allSettled([
      store.writeIfVersion('race.json', { winner: 'a' }, '1', {
        gcsWriteIfGenerationImpl,
        storagePolicyOverride: GCS_POLICY,
      }),
      store.writeIfVersion('race.json', { winner: 'b' }, '1', {
        gcsWriteIfGenerationImpl,
        storagePolicyOverride: GCS_POLICY,
      }),
    ])

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected')?.reason).toMatchObject({
      code: 'VERSION_CONFLICT',
    })
    expect(gcsWriteIfGenerationImpl).toHaveBeenCalledTimes(2)
    expect(generation).toBe(2)
  })

  it('hard-fails primary GCS errors without writing local cache, sidecar, or shadow', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const localPath = resolveFlatPath(dataDir, 'primary-failure.json')
    const primaryFailure = new Error('gcs unavailable')
    primaryFailure.code = 503
    const gcsWriteIfGenerationImpl = vi.fn().mockRejectedValue(primaryFailure)
    const putImpl = vi.fn()

    await expect(
      store.writeIfVersion('primary-failure.json', { value: 'nope' }, null, {
        gcsWriteIfGenerationImpl,
        putImpl,
        storagePolicyOverride: GCS_SHADOW_POLICY,
      })
    ).rejects.toBe(primaryFailure)

    await expect(stat(localPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(getSidecarPath(localPath))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(putImpl).not.toHaveBeenCalled()
  })

  it('keeps primary success when local promotion and shadow writes fail', async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'hybrid-remote-cas-blocked-'))
    tempRoots.push(tempRoot)
    const blockerPath = path.join(tempRoot, 'not-a-directory')
    await writeFile(blockerPath, 'blocker', 'utf8')
    const store = createHybridStore({
      keyspaceId: 'test.remote_cas',
      loggerPrefix: 'test-remote-cas',
      resolveStoragePolicy: () => GCS_SHADOW_POLICY,
      localPath: () => path.join(blockerPath, 'blocked.json'),
      localRootPath: tempRoot,
      vercelKey: (key) => String(key || '').trim(),
      gcsKey: (key) => String(key || '').trim(),
      bucketClass: 'private',
      authoritySource: 'remote',
      getVercelToken: () => 'blob-token',
    })
    const logger = { warn: vi.fn() }
    const shadowFailure = new Error('shadow down')

    const result = await store.writeIfVersion('blocked.json', { value: 'primary' }, null, {
      gcsWriteIfGenerationImpl: vi.fn().mockResolvedValue({ generation: '2' }),
      putImpl: vi.fn().mockRejectedValue(shadowFailure),
      storagePolicyOverride: GCS_SHADOW_POLICY,
      logger,
    })

    expect(result).toMatchObject({
      versionToken: '2',
      remoteResults: [expect.objectContaining({ backend: 'gcs' })],
      remoteErrors: [{ backend: 'vercel', error: shadowFailure }],
    })
    expect(logger.warn).toHaveBeenCalled()
  })

  it('keeps primary success when sidecar write fails', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const localPath = resolveFlatPath(dataDir, 'sidecar-failure.json')
    await mkdir(getSidecarPath(localPath), { recursive: true })
    const logger = { warn: vi.fn() }

    const result = await store.writeIfVersion('sidecar-failure.json', { value: 'primary' }, null, {
      gcsWriteIfGenerationImpl: vi.fn().mockResolvedValue({ generation: '4' }),
      storagePolicyOverride: GCS_POLICY,
      logger,
    })

    expect(result.versionToken).toBe('4')
    expect(await readJson(localPath)).toEqual({ value: 'primary' })
    expect((await stat(getSidecarPath(localPath))).isDirectory()).toBe(true)
    expect(logger.warn).toHaveBeenCalled()
  })

  it('does not let an older late generation overwrite a newer sidecar-backed local cache', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const localPath = resolveFlatPath(dataDir, 'monotonic.json')
    await writeFile(localPath, JSON.stringify({ generation: 3 }, null, 2), 'utf8')
    await writeLocalSidecar(localPath, {
      remoteGeneration: '3',
      remoteBackend: 'gcs',
      updatedAt: '2026-06-15T00:00:00.000Z',
      gcsKey: 'monotonic.json',
      bucketName: 'unit-test-private',
    })
    const logger = { warn: vi.fn() }

    const result = await store.writeIfVersion('monotonic.json', { generation: 2 }, '1', {
      gcsWriteIfGenerationImpl: vi.fn().mockResolvedValue({ generation: '2' }),
      storagePolicyOverride: GCS_POLICY,
      logger,
    })

    expect(result.versionToken).toBe('2')
    expect(await readJson(localPath)).toEqual({ generation: 3 })
    await expect(readLocalSidecar(localPath)).resolves.toMatchObject({
      remoteGeneration: '3',
    })
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('skip older GCS promotion'))
  })

  it('serializes concurrent GCS promotions so local cache and sidecar stay on the newest generation', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const localPath = resolveFlatPath(dataDir, 'concurrent-promote.json')
    const gcsResults = [
      createGcsReadResult({ generation: 2 }, 2),
      createGcsReadResult({ generation: 3 }, 3),
    ]
    const gcsReadWithVersionImpl = vi.fn(async () => {
      const result = gcsResults.shift()
      await Promise.resolve()
      return result
    })

    const results = await Promise.all([
      store.readWithVersion('concurrent-promote.json', {
        gcsReadWithVersionImpl,
        storagePolicyOverride: GCS_POLICY,
      }),
      store.readWithVersion('concurrent-promote.json', {
        gcsReadWithVersionImpl,
        storagePolicyOverride: GCS_POLICY,
      }),
    ])

    expect(results.map((result) => result.versionToken).sort()).toEqual(['2', '3'])
    expect(await readJson(localPath)).toEqual({ generation: 3 })
    await expect(readLocalSidecar(localPath)).resolves.toMatchObject({
      remoteGeneration: '3',
      remoteBackend: 'gcs',
    })
  })

  it('rejects non-GCS local version tokens before calling GCS', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const gcsWriteIfGenerationImpl = vi.fn()

    await expect(
      store.writeIfVersion('bad-token.json', { value: 'next' }, 'local:abc', {
        gcsWriteIfGenerationImpl,
        storagePolicyOverride: GCS_POLICY,
      })
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', status: 409 })

    expect(gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
    await expect(stat(resolveFlatPath(dataDir, 'bad-token.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('throws explicit unsupported for Vercel-primary remote-authority CAS', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const putImpl = vi.fn()

    await expect(
      store.writeIfVersion('vercel.json', { value: 'next' }, null, {
        putImpl,
        storagePolicyOverride: {
          primary: 'vercel',
          shadowRead: false,
          shadowWrite: false,
        },
      })
    ).rejects.toThrow('remote-native CAS unsupported for Vercel-primary')

    expect(putImpl).not.toHaveBeenCalled()
  })

  it('preserves local-authority local-token CAS conflicts', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { authoritySource: 'local' })
    const first = await store.writeIfVersion('local-authority.json', { value: 1 }, null, {
      storagePolicyOverride: LOCAL_POLICY,
    })

    expect(first.versionToken).toMatch(/^local:/)
    await expect(
      store.writeIfVersion('local-authority.json', { value: 2 }, null, {
        storagePolicyOverride: LOCAL_POLICY,
      })
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', status: 409 })
    expect(await readJson(resolveFlatPath(dataDir, 'local-authority.json'))).toEqual({ value: 1 })
  })

  it('excludes .gcsmeta, tombstone, and atomic .tmp files from list results', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { authoritySource: 'local' })
    const localPath = resolveFlatPath(dataDir, 'visible.json')
    await writeFile(localPath, JSON.stringify({ ok: true }, null, 2), 'utf8')
    await writeFile(getSidecarPath(localPath), '{}', 'utf8')
    await writeFile(`${localPath}.tombstone`, '{}', 'utf8')
    await writeFile(`${localPath}.123.deadbeef.tmp`, '{"phantom":true}', 'utf8')

    await expect(listLocalFiles(dataDir)).resolves.toEqual([
      expect.objectContaining({ key: 'visible.json' }),
    ])
    await expect(
      store.list('', {
        storagePolicyOverride: LOCAL_POLICY,
      })
    ).resolves.toEqual([expect.objectContaining({ key: 'visible.json' })])
  })

  it('does not descend into .gcsmeta, .tombstone, or .tmp directories during local listing', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { authoritySource: 'local' })
    await writeFile(
      path.join(dataDir, 'visible.json'),
      JSON.stringify({ ok: true }, null, 2),
      'utf8'
    )
    await mkdir(path.join(dataDir, 'foo.gcsmeta'), { recursive: true })
    await writeFile(
      path.join(dataDir, 'foo.gcsmeta', 'hidden.json'),
      JSON.stringify({ hidden: true }, null, 2),
      'utf8'
    )
    await mkdir(path.join(dataDir, 'bar.tombstone'), { recursive: true })
    await writeFile(
      path.join(dataDir, 'bar.tombstone', 'also-hidden.json'),
      JSON.stringify({ hidden: true }, null, 2),
      'utf8'
    )
    await mkdir(path.join(dataDir, 'crashed-write.tmp'), { recursive: true })
    await writeFile(
      path.join(dataDir, 'crashed-write.tmp', 'phantom.json'),
      JSON.stringify({ hidden: true }, null, 2),
      'utf8'
    )

    await expect(listLocalFiles(dataDir)).resolves.toEqual([
      expect.objectContaining({ key: 'visible.json' }),
    ])
    await expect(
      store.list('', {
        storagePolicyOverride: LOCAL_POLICY,
      })
    ).resolves.toEqual([expect.objectContaining({ key: 'visible.json' })])
  })

  it('clears .gcsmeta sidecars after local deletes and tombstone writes', async () => {
    const dataDir = await createDataDir()
    const remoteStore = createStore(dataDir)
    const remotePath = resolveFlatPath(dataDir, 'delete-sidecar.json')
    await writeFile(remotePath, JSON.stringify({ value: 'delete' }, null, 2), 'utf8')
    await writeLocalSidecar(remotePath, {
      remoteGeneration: '5',
      remoteBackend: 'gcs',
    })

    await remoteStore.delete('delete-sidecar.json', {
      storagePolicyOverride: LOCAL_POLICY,
    })

    await expect(stat(getSidecarPath(remotePath))).rejects.toMatchObject({ code: 'ENOENT' })

    const localStore = createStore(dataDir, { authoritySource: 'local' })
    const tombstonePath = resolveFlatPath(dataDir, 'tombstone-sidecar.json')
    await writeFile(tombstonePath, JSON.stringify({ value: 'tombstone' }, null, 2), 'utf8')
    await writeLocalSidecar(tombstonePath, {
      remoteGeneration: '6',
      remoteBackend: 'gcs',
    })

    await localStore.delete('tombstone-sidecar.json', {
      delImpl: vi.fn().mockResolvedValue(undefined),
      gcsDeleteManyImpl: vi.fn().mockRejectedValue(new Error('gcs delete failed')),
      logger: { warn: vi.fn() },
      storagePolicyOverride: GCS_POLICY,
    })

    await expect(stat(getSidecarPath(tombstonePath))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(`${tombstonePath}.tombstone`)).resolves.toBeTruthy()
  })

  it('DoD 10 #1 analysis-history degraded local fallback is opt-in via readWithMeta', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const localPath = resolveFlatPath(dataDir, 'analysis-history.json')
    const sidecar = {
      remoteGeneration: '12',
      remoteBackend: 'gcs',
      updatedAt: '2026-06-14T08:00:00.000Z',
    }
    const gcsFailure = new Error('service unavailable')
    gcsFailure.code = 503

    await writeFile(localPath, JSON.stringify({ value: 'cached-analysis' }, null, 2), 'utf8')
    await writeLocalSidecar(localPath, sidecar)

    await expect(
      store.readWithMeta('analysis-history.json', {
        gcsReadWithVersionImpl: vi.fn().mockRejectedValue(gcsFailure),
        storagePolicyOverride: GCS_POLICY,
      })
    ).resolves.toEqual({
      payload: { value: 'cached-analysis' },
      meta: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        asOf: null,
        cacheUpdatedAt: sidecar.updatedAt,
        remoteGeneration: '12',
        writable: false,
      },
    })
    await expect(readLocalSidecar(localPath)).resolves.toEqual(sidecar)
  })
})
