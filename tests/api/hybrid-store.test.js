import { appendFile, mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { blobDel, blobGet, blobList, blobPut } = vi.hoisted(() => ({
  blobDel: vi.fn(),
  blobGet: vi.fn(),
  blobList: vi.fn(),
  blobPut: vi.fn(),
}))

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobDel,
  blobGet,
  blobList,
  blobPut,
}))

import { createFlatDataPathResolver, createHybridStore } from '../../api/_lib/hybrid-store.js'
import { writeLocalSidecar } from '../../api/_lib/local-json-store.js'
import { resolveDivergenceLogDir } from '../../api/_lib/storage-divergence-log.js'
import { createJsonStream } from './store-test-helpers.js'

function setEnvCase({ primary, shadowRead, shadowWrite }) {
  process.env.STORAGE_PRIMARY_TEST_HYBRID = primary
  process.env.STORAGE_SHADOW_READ_TEST_HYBRID = String(shadowRead)
  process.env.STORAGE_SHADOW_WRITE_TEST_HYBRID = String(shadowWrite)
}

function createStore(dataDir, overrides = {}) {
  const resolveDataPath = createFlatDataPathResolver(dataDir)
  return createHybridStore({
    keyspaceId: 'test.hybrid',
    loggerPrefix: 'test-hybrid-store',
    envPrefix: 'TEST_HYBRID',
    localPath: (key) => resolveDataPath(String(key || '').trim()),
    localRootPath: dataDir,
    vercelKey: (key) => String(key || '').trim(),
    gcsKey: (key) => String(key || '').trim(),
    bucketClass: overrides.bucketClass || 'private',
    authoritySource: overrides.authoritySource || 'local',
    promoteOnFallback: overrides.promoteOnFallback ?? true,
    getVercelToken: overrides.getVercelToken || (() => 'blob-token'),
  })
}

async function createDataDir() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'hybrid-store-'))
  const dataDir = path.join(tempDir, 'data')
  await mkdir(dataDir, { recursive: true })
  return dataDir
}

async function writeLocalPayload(dataDir, key, payload) {
  const resolveDataPath = createFlatDataPathResolver(dataDir)
  const target = resolveDataPath(key)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, JSON.stringify(payload, null, 2), 'utf8')
  return target
}

function createGcsReadResult(payload) {
  return {
    body: Buffer.from(JSON.stringify(payload)),
  }
}

describe('api/_lib/hybrid-store.js', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.GCS_BUCKET_PRIVATE = 'jcv-dev-private'
    process.env.GCS_BUCKET_PUBLIC = 'jcv-dev-public'
  })

  afterEach(() => {
    delete process.env.STORAGE_DIVERGENCE_SAMPLE_HYBRID
    delete process.env.GCS_BUCKET_PRIVATE
    delete process.env.GCS_BUCKET_PUBLIC
    delete process.env.STORAGE_PRIMARY_TEST_HYBRID
    delete process.env.STORAGE_SHADOW_READ_TEST_HYBRID
    delete process.env.STORAGE_SHADOW_WRITE_TEST_HYBRID
  })

  it('routes default Vercel operations through the blob store wrapper', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const policy = {
      primary: 'vercel',
      shadowRead: false,
      shadowWrite: false,
    }

    blobGet.mockResolvedValueOnce({
      stream: createJsonStream({ source: 'wrapper-read' }),
    })
    blobPut.mockResolvedValueOnce({ url: 'mocked-put' })
    blobList.mockResolvedValueOnce({
      blobs: [{ pathname: 'remote.json', uploadedAt: '2026-04-25T00:00:00.000Z' }],
      cursor: null,
    })
    blobDel.mockResolvedValueOnce(undefined)

    await expect(store.read('remote.json', { storagePolicyOverride: policy })).resolves.toEqual({
      source: 'wrapper-read',
    })
    await store.write('write.json', { ok: true }, { storagePolicyOverride: policy })

    const emptyStore = createStore(await createDataDir())
    await expect(emptyStore.list('', { storagePolicyOverride: policy })).resolves.toEqual([
      expect.objectContaining({ key: 'remote.json', source: 'vercel' }),
    ])

    await expect(
      store.delete('write.json', {
        storagePolicyOverride: policy,
        gcsDeleteManyImpl: vi.fn().mockResolvedValue({
          deletedKeys: ['write.json'],
          missingKeys: [],
          failedKeys: [],
        }),
      })
    ).resolves.toMatchObject({
      remoteResults: expect.arrayContaining([expect.objectContaining({ backend: 'vercel' })]),
    })

    expect(blobGet).toHaveBeenCalledWith(
      'remote.json',
      expect.objectContaining({ access: 'private', token: 'blob-token' })
    )
    expect(blobPut).toHaveBeenCalledWith(
      'write.json',
      expect.any(String),
      expect.objectContaining({ access: 'private', token: 'blob-token' })
    )
    expect(blobList).toHaveBeenCalledWith(
      expect.objectContaining({ prefix: '', token: 'blob-token' })
    )
    expect(blobDel).toHaveBeenCalledWith('write.json', { token: 'blob-token' })
  })

  it('supports the four cutover shapes for local-mandatory writes and remote routing', async () => {
    const cases = [
      {
        name: 'vercel primary without shadow',
        policy: {
          primary: 'vercel',
          shadowRead: false,
          shadowWrite: false,
        },
        expected: {
          putCalls: 1,
          gcsWriteCalls: 0,
        },
      },
      {
        name: 'vercel primary with gcs shadow',
        policy: {
          primary: 'vercel',
          shadowRead: true,
          shadowWrite: true,
        },
        expected: {
          putCalls: 1,
          gcsWriteCalls: 1,
        },
      },
      {
        name: 'gcs primary with vercel shadow',
        policy: {
          primary: 'gcs',
          shadowRead: true,
          shadowWrite: true,
        },
        expected: {
          putCalls: 1,
          gcsWriteCalls: 1,
        },
      },
      {
        name: 'gcs primary without shadow',
        policy: {
          primary: 'gcs',
          shadowRead: false,
          shadowWrite: false,
        },
        expected: {
          putCalls: 0,
          gcsWriteCalls: 1,
        },
      },
    ]

    for (const testCase of cases) {
      const dataDir = await createDataDir()
      const resolveDataPath = createFlatDataPathResolver(dataDir)
      const store = createStore(dataDir)
      const putImpl = vi.fn().mockResolvedValue({ backend: 'vercel' })
      const gcsWriteImpl = vi.fn().mockResolvedValue({ backend: 'gcs' })

      setEnvCase(testCase.policy)

      await store.write('research/2330/123.json', { ok: true }, { putImpl, gcsWriteImpl })
      const storedPayload = JSON.parse(
        await readFile(resolveDataPath('research/2330/123.json'), 'utf8')
      )

      expect(storedPayload, testCase.name).toEqual({ ok: true })
      expect(putImpl, testCase.name).toHaveBeenCalledTimes(testCase.expected.putCalls)
      expect(gcsWriteImpl, testCase.name).toHaveBeenCalledTimes(testCase.expected.gcsWriteCalls)
    }
  })

  it('prefers local reads without touching remote backends', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const getImpl = vi.fn()
    const gcsReadImpl = vi.fn()

    await writeLocalPayload(dataDir, 'strategy-brain.json', { source: 'local' })

    const payload = await store.read('strategy-brain.json', {
      getImpl,
      gcsReadImpl,
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: true,
        shadowWrite: false,
      },
    })

    expect(payload).toEqual({ source: 'local' })
    expect(getImpl).not.toHaveBeenCalled()
    expect(gcsReadImpl).not.toHaveBeenCalled()
  })

  it('primary=local does write+read with ZERO Vercel/GCS calls (GCS-absent recovery guarantee)', async () => {
    // Locks the isRemoteBackend / resolveWriteRemoteBackends guards (Qwen PR #488 Finding 1):
    // a local-primary store must never touch GCS/Vercel, so it survives the billing account
    // being absent. If a future change drops the guard, this test catches it.
    const dataDir = await createDataDir()
    setEnvCase({ primary: 'local', shadowRead: false, shadowWrite: false })
    const store = createStore(dataDir)

    const putImpl = vi.fn()
    const gcsWriteImpl = vi.fn()
    const getImpl = vi.fn()
    const gcsReadImpl = vi.fn()

    await store.write('recovery/2026-06-15.json', { ok: true }, { putImpl, gcsWriteImpl })
    const payload = await store.read('recovery/2026-06-15.json', { getImpl, gcsReadImpl })

    expect(payload).toEqual({ ok: true })
    expect(putImpl).not.toHaveBeenCalled()
    expect(gcsWriteImpl).not.toHaveBeenCalled()
    expect(getImpl).not.toHaveBeenCalled()
    expect(gcsReadImpl).not.toHaveBeenCalled()
    expect(blobPut).not.toHaveBeenCalled()
    expect(blobGet).not.toHaveBeenCalled()
  })

  it('falls back to the primary remote backend and promotes the payload into local cache', async () => {
    const dataDir = await createDataDir()
    const resolveDataPath = createFlatDataPathResolver(dataDir)
    const store = createStore(dataDir)
    const getImpl = vi.fn().mockResolvedValue({
      stream: createJsonStream({ source: 'vercel' }),
    })

    const payload = await store.read('strategy-brain.json', {
      getImpl,
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: false,
        shadowWrite: false,
      },
    })

    expect(payload).toEqual({ source: 'vercel' })
    expect(JSON.parse(await readFile(resolveDataPath('strategy-brain.json'), 'utf8'))).toEqual({
      source: 'vercel',
    })
  })

  it('uses shadow remote fallback when the primary remote misses and shadowRead is enabled', async () => {
    const dataDir = await createDataDir()
    const resolveDataPath = createFlatDataPathResolver(dataDir)
    const store = createStore(dataDir)
    const getImpl = vi.fn().mockResolvedValue(null)
    const gcsReadImpl = vi.fn().mockResolvedValue(createGcsReadResult({ source: 'gcs-shadow' }))

    const payload = await store.read('research-index.json', {
      getImpl,
      gcsReadImpl,
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: true,
        shadowWrite: false,
      },
    })

    expect(payload).toEqual({ source: 'gcs-shadow' })
    expect(getImpl).toHaveBeenCalledTimes(1)
    expect(gcsReadImpl).toHaveBeenCalledWith('jcv-dev-private', 'research-index.json')
    expect(JSON.parse(await readFile(resolveDataPath('research-index.json'), 'utf8'))).toEqual({
      source: 'gcs-shadow',
    })
  })

  it('can disable local promotion for remote fallback reads', async () => {
    const dataDir = await createDataDir()
    const resolveDataPath = createFlatDataPathResolver(dataDir)
    const store = createStore(dataDir, { promoteOnFallback: false })
    const getImpl = vi.fn().mockResolvedValue({
      stream: createJsonStream({ source: 'vercel' }),
    })

    const payload = await store.read('strategy-brain.json', {
      getImpl,
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: false,
        shadowWrite: false,
      },
    })

    await expect(stat(resolveDataPath('strategy-brain.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(payload).toEqual({ source: 'vercel' })
  })

  it('uses atomic overwrite for remote replaces instead of delete-then-put', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const putImpl = vi.fn().mockResolvedValue({ backend: 'vercel' })
    const delImpl = vi.fn()

    await store.write(
      'strategy-brain.json',
      { version: 5 },
      {
        putImpl,
        delImpl,
        storagePolicyOverride: {
          primary: 'vercel',
          shadowRead: false,
          shadowWrite: false,
        },
      }
    )

    expect(delImpl).not.toHaveBeenCalled()
    expect(putImpl).toHaveBeenCalledWith(
      'strategy-brain.json',
      expect.any(String),
      expect.objectContaining({
        addRandomSuffix: false,
        allowOverwrite: true,
        access: 'private',
      })
    )
  })

  it('lists local items first and only falls back to remote when the local cache is empty', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const listImpl = vi.fn().mockResolvedValue({
      blobs: [{ pathname: 'research/2330/remote.json' }],
      cursor: null,
    })
    const gcsListPrefixImpl = vi.fn().mockResolvedValue({
      items: [{ key: 'research/2330/shadow.json' }],
      cursor: null,
    })

    await writeLocalPayload(dataDir, 'research/2330/local.json', { source: 'local' })

    const localItems = await store.list('research/2330/', {
      listImpl,
      gcsListPrefixImpl,
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: true,
        shadowWrite: false,
      },
    })

    expect(localItems).toEqual([
      expect.objectContaining({
        key: 'research/2330/local.json',
        source: 'local',
      }),
    ])
    expect(listImpl).not.toHaveBeenCalled()
    expect(gcsListPrefixImpl).not.toHaveBeenCalled()

    const emptyDataDir = await createDataDir()
    const emptyStore = createStore(emptyDataDir)
    const remoteItems = await emptyStore.list('research/2330/', {
      listImpl: vi.fn().mockResolvedValue({
        blobs: [],
        cursor: null,
      }),
      gcsListPrefixImpl,
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: true,
        shadowWrite: false,
      },
    })

    expect(remoteItems).toEqual([
      expect.objectContaining({
        key: 'research/2330/shadow.json',
        source: 'gcs',
      }),
    ])
  })

  it('treats a successful empty remote-authority inventory as authoritative', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { authoritySource: 'remote' })
    await writeLocalPayload(dataDir, 'research/2330/stale.json', { source: 'stale-local' })
    const listImpl = vi.fn().mockResolvedValue({ blobs: [], cursor: null })

    const items = await store.list('research/2330/', {
      listImpl,
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: false,
        shadowWrite: false,
      },
    })

    expect(items).toEqual([])
    expect(listImpl).toHaveBeenCalledTimes(1)
  })

  it('keeps remote unavailability distinct from an authoritative empty inventory', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir, { authoritySource: 'remote' })
    await writeLocalPayload(dataDir, 'research/2330/stale.json', { source: 'local-fallback' })
    const listImpl = vi.fn().mockRejectedValue(new Error('remote unavailable'))

    await expect(
      store.list('research/2330/', {
        listImpl,
        storagePolicyOverride: {
          primary: 'vercel',
          shadowRead: false,
          shadowWrite: false,
        },
      })
    ).rejects.toThrow('remote unavailable')
    expect(listImpl).toHaveBeenCalledTimes(1)
  })

  it('deletes the local file and clears both remote mirrors to avoid stale fallback resurrection', async () => {
    const dataDir = await createDataDir()
    const resolveDataPath = createFlatDataPathResolver(dataDir)
    const store = createStore(dataDir)
    const delImpl = vi.fn().mockResolvedValue(undefined)
    const gcsDeleteManyImpl = vi.fn().mockResolvedValue({
      deletedKeys: ['strategy-brain.json'],
      missingKeys: [],
      failedKeys: [],
    })

    await writeLocalPayload(dataDir, 'strategy-brain.json', { version: 4 })

    await store.delete('strategy-brain.json', {
      delImpl,
      gcsDeleteManyImpl,
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: false,
        shadowWrite: false,
      },
    })

    await expect(stat(resolveDataPath('strategy-brain.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(delImpl).toHaveBeenCalledWith('strategy-brain.json', { token: 'blob-token' })
    expect(gcsDeleteManyImpl).toHaveBeenCalledWith('jcv-dev-private', ['strategy-brain.json'])
  })

  it('keeps a tombstone when a remote delete fails so shadow stale data is not promoted', async () => {
    const dataDir = await createDataDir()
    const resolveDataPath = createFlatDataPathResolver(dataDir)
    const store = createStore(dataDir)
    const delImpl = vi.fn().mockResolvedValue(undefined)
    const gcsDeleteManyImpl = vi.fn().mockResolvedValue({
      deletedKeys: [],
      missingKeys: [],
      failedKeys: [
        {
          key: 'strategy-brain.json',
          error: new Error('shadow delete failed'),
        },
      ],
    })

    await writeLocalPayload(dataDir, 'strategy-brain.json', { version: 4 })
    const result = await store.delete('strategy-brain.json', {
      delImpl,
      gcsDeleteManyImpl,
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: true,
        shadowWrite: false,
      },
    })

    expect(result.remoteErrors).toHaveLength(1)
    await expect(stat(resolveDataPath('strategy-brain.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(stat(`${resolveDataPath('strategy-brain.json')}.tombstone`)).resolves.toBeTruthy()

    const getImpl = vi.fn().mockResolvedValue(null)
    const gcsReadImpl = vi.fn().mockResolvedValue(createGcsReadResult({ source: 'stale-shadow' }))
    const payload = await store.read('strategy-brain.json', {
      getImpl,
      gcsReadImpl,
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: true,
        shadowWrite: false,
      },
    })

    expect(payload).toBeNull()
    expect(getImpl).not.toHaveBeenCalled()
    expect(gcsReadImpl).not.toHaveBeenCalled()
  })

  it('uses atomic local replacement and rejects corrupt local JSON without remote fallback', async () => {
    const dataDir = await createDataDir()
    const resolveDataPath = createFlatDataPathResolver(dataDir)
    const store = createStore(dataDir)
    const getImpl = vi.fn().mockResolvedValue({
      stream: createJsonStream({ source: 'remote-stale' }),
    })

    await writeFile(resolveDataPath('research-index.json'), '{"partial"', 'utf8')

    await expect(
      store.read('research-index.json', {
        getImpl,
        storagePolicyOverride: {
          primary: 'vercel',
          shadowRead: false,
          shadowWrite: false,
        },
      })
    ).rejects.toMatchObject({ code: 'LOCAL_CORRUPT' })
    expect(getImpl).not.toHaveBeenCalled()

    await store.write('research-index.json', [{ timestamp: 1 }], {
      putImpl: vi.fn().mockResolvedValue({ ok: true }),
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: false,
        shadowWrite: false,
      },
    })

    expect(JSON.parse(await readFile(resolveDataPath('research-index.json'), 'utf8'))).toEqual([
      { timestamp: 1 },
    ])
    expect((await readdir(dataDir)).some((entry) => entry.endsWith('.tmp'))).toBe(false)
  })

  it('detects local version conflicts for concurrent CAS writes', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const putImpl = vi.fn().mockResolvedValue({ ok: true })
    const read = await store.readWithVersion('research-index.json', {
      getImpl: vi.fn().mockResolvedValue(null),
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: false,
        shadowWrite: false,
      },
    })

    await store.writeIfVersion('research-index.json', [{ id: 'a' }], read?.versionToken || null, {
      putImpl,
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: false,
        shadowWrite: false,
      },
    })

    await expect(
      store.writeIfVersion('research-index.json', [{ id: 'b' }], read?.versionToken || null, {
        putImpl,
        storagePolicyOverride: {
          primary: 'vercel',
          shadowRead: false,
          shadowWrite: false,
        },
      })
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  })

  it('returns structured remote results and errors from CAS writes', async () => {
    const dataDir = await createDataDir()
    const store = createStore(dataDir)
    const gcsFailure = new Error('gcs write failed')
    const putImpl = vi.fn().mockResolvedValue({ backend: 'vercel' })
    const gcsWriteImpl = vi.fn().mockRejectedValue(gcsFailure)

    const result = await store.writeIfVersion('research-index.json', [{ id: 'a' }], null, {
      putImpl,
      gcsWriteImpl,
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: false,
        shadowWrite: true,
      },
      logger: { warn: vi.fn() },
    })

    expect(result).toMatchObject({
      key: 'research-index.json',
      localPath: expect.stringContaining('research-index.json'),
      localResult: expect.objectContaining({ status: 'written' }),
      versionToken: expect.stringMatching(/^local:/),
      remoteResults: [
        expect.objectContaining({
          backend: 'vercel',
          key: 'research-index.json',
          status: 'written',
          result: { backend: 'vercel' },
        }),
      ],
      remoteErrors: [
        {
          backend: 'gcs',
          error: gcsFailure,
        },
      ],
    })
  })
  it.each(['mkdir', 'append'])(
    'does not finish a remote-delete failure while real metric %s IO is gated',
    async (phase) => {
      const dataDir = await createDataDir()
      const store = createStore(dataDir)
      const remoteFailure = new Error('shadow delete failed')
      let release
      let entered
      const started = new Promise((resolve) => {
        entered = resolve
      })
      const gate = new Promise((resolve) => {
        release = resolve
      })
      let metricPath
      const resultPromise = store.delete('pending.json', {
        logger: { warn: vi.fn() },
        delImpl: vi.fn().mockResolvedValue(undefined),
        gcsDeleteManyImpl: vi.fn().mockResolvedValue({
          deletedKeys: [],
          missingKeys: [],
          failedKeys: [{ key: 'pending.json', error: remoteFailure }],
        }),
        storagePolicyOverride: { primary: 'vercel', shadowRead: true, shadowWrite: false },
        mkdirImpl: async (...args) => {
          if (phase === 'mkdir') {
            entered()
            await gate
          }
          return mkdir(...args)
        },
        appendMetricImpl: async (...args) => {
          metricPath = args[0]
          if (phase === 'append') {
            entered()
            await gate
          }
          return appendFile(...args)
        },
      })
      let settled = false
      const observed = resultPromise.finally(() => {
        settled = true
      })
      try {
        await started
        await new Promise((resolve) => setImmediate(resolve))
        expect(settled, 'teardown would race the real divergence writer').toBe(false)
      } finally {
        release()
        await observed
      }
      const metric = JSON.parse((await readFile(metricPath, 'utf8')).trim().split('\n').at(-1))
      expect(metric).toMatchObject({
        op: 'delete',
        key: 'pending.json',
        result: 'remote-delete-failed-local-committed',
      })
    }
  )
  it.each(['write', 'write-if-version', 'delete', 'shadow-write', 'promote'])(
    'persists the default %s metric before the caller resumes',
    async (op) => {
      const dataDir = await createDataDir()
      const store = createStore(dataDir, {
        authoritySource: ['shadow-write', 'promote'].includes(op) ? 'remote' : 'local',
      })
      const key = `default-metric-${randomUUID()}.json`
      const options = {
        logger: { warn: vi.fn() },
        storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false },
        gcsWriteImpl: vi.fn().mockRejectedValue(new Error('remote unavailable')),
      }
      if (op === 'delete') {
        await store.delete(key, {
          ...options,
          gcsDeleteManyImpl: vi.fn().mockResolvedValue({
            deletedKeys: [],
            missingKeys: [],
            failedKeys: [{ key, error: new Error('remote unavailable') }],
          }),
        })
      } else if (op === 'shadow-write') {
        await store.writeIfVersion(key, { ok: true }, null, {
          ...options,
          storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: true },
          gcsWriteIfGenerationImpl: vi.fn().mockResolvedValue({ generation: '2' }),
          putImpl: vi.fn().mockRejectedValue(new Error('shadow unavailable')),
        })
      } else if (op === 'promote') {
        process.env.STORAGE_DIVERGENCE_SAMPLE_HYBRID = '1'
        await writeLocalPayload(dataDir, key, { value: 'local' })
        await writeLocalSidecar(createFlatDataPathResolver(dataDir)(key), {
          remoteGeneration: '7',
          remoteBackend: 'gcs',
        })
        await store.readWithVersion(key, {
          ...options,
          gcsReadWithVersionImpl: vi.fn().mockResolvedValue({
            ...createGcsReadResult({ value: 'remote' }),
            generation: '7',
          }),
        })
      } else if (op === 'write-if-version') {
        await store.writeIfVersion(key, { ok: true }, null, options)
      } else {
        await store.write(key, { ok: true }, options)
      }
      // No await or injected metric IO after the operation: inspect the production path now.
      const logDir = resolveDivergenceLogDir()
      const records = existsSync(logDir)
        ? readdirSync(logDir)
            .filter((file) => file.endsWith('.jsonl'))
            .flatMap((file) =>
              readFileSync(path.join(logDir, file), 'utf8')
                .split('\n')
                .filter(Boolean)
                .map((line) => JSON.parse(line))
            )
        : []
      expect(records.filter((record) => record.key === key)).toEqual([
        expect.objectContaining({ op, keyspace: 'test.hybrid' }),
      ])
    }
  )
})
