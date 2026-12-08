import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const { blobGet, blobHead, blobList, blobPut } = vi.hoisted(() => ({
  blobGet: vi.fn(),
  blobHead: vi.fn(),
  blobList: vi.fn(),
  blobPut: vi.fn(),
}))

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobGet,
  blobHead,
  blobList,
  blobPut,
}))

import {
  RemoteCorruptError,
  createSingletonStore,
  parsePrimaryStore,
} from '../../api/_lib/singleton-store.js'
import { AppError, DataError } from '../../src/lib/errorTypes.js'
import { createJsonStream } from './store-test-helpers.js'

function createStore() {
  return createSingletonStore({
    keyspaceId: 'test.singleton',
    loggerPrefix: 'test-store',
    envPrefix: 'TEST_SINGLETON',
    access: 'private',
    bucketClass: 'private',
    contentType: 'application/json',
    cacheControl: 'no-store',
    format: 'json',
    readMethod: 'get',
    useCache: false,
    vercelKey: ({ id }) => `test/${String(id || '').trim()}.json`,
    resolveListDescriptor: () => ({
      keyspace: 'test.singleton',
      key: 'test',
      prefix: 'test',
      access: 'private',
      bucketClass: 'private',
      matcher: /^test\/[^/]+\.json$/,
    }),
  })
}

async function createLocalDataDir() {
  return mkdtemp(path.join(os.tmpdir(), 'singleton-store-local-'))
}

describe('api/_lib/singleton-store.js', () => {
  const originalNodeEnv = process.env.NODE_ENV
  const originalAppEnv = process.env.APP_ENV
  const originalVercelEnv = process.env.VERCEL_ENV
  const originalVercel = process.env.VERCEL

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.GCS_BUCKET_PRIVATE = 'jcv-dev-private'
    process.env.STORAGE_SHADOW_SAMPLE_SIZE = '0'
  })

  afterEach(() => {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalNodeEnv
    if (originalAppEnv === undefined) delete process.env.APP_ENV
    else process.env.APP_ENV = originalAppEnv
    if (originalVercelEnv === undefined) delete process.env.VERCEL_ENV
    else process.env.VERCEL_ENV = originalVercelEnv
    if (originalVercel === undefined) delete process.env.VERCEL
    else process.env.VERCEL = originalVercel
    delete process.env.GCS_BUCKET_PRIVATE
    delete process.env.STORAGE_PRIMARY_TEST_SINGLETON
    delete process.env.STORAGE_SHADOW_READ_TEST_SINGLETON
    delete process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON
    delete process.env.STORAGE_SHADOW_SAMPLE_SIZE
    delete process.env.STORAGE_LOCAL_DATA_DIR
  })

  it('routes default Vercel operations through the blob store wrapper', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'vercel'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'

    blobGet.mockResolvedValueOnce({
      stream: createJsonStream({ source: 'wrapper-read' }),
    })
    blobPut.mockResolvedValueOnce({ url: 'mocked-put' })
    blobHead.mockResolvedValueOnce({ pathname: 'test/alpha.json', etag: 'etag-1' })
    blobList.mockResolvedValueOnce({
      blobs: [{ pathname: 'test/alpha.json', uploadedAt: '2026-04-25T00:00:00.000Z' }],
      cursor: null,
    })

    const store = createStore()

    await expect(store.read({ id: 'alpha' }, { token: 'blob-token' })).resolves.toEqual({
      source: 'wrapper-read',
    })
    await store.write({ id: 'alpha' }, { ok: true }, { token: 'blob-token' })
    await expect(store.head({ id: 'alpha' }, { token: 'blob-token' })).resolves.toEqual({
      pathname: 'test/alpha.json',
      etag: 'etag-1',
    })
    await expect(store.list({}, { token: 'blob-token' })).resolves.toEqual([
      expect.objectContaining({ key: 'test/alpha.json' }),
    ])

    expect(blobGet).toHaveBeenCalledWith(
      'test/alpha.json',
      expect.objectContaining({ access: 'private', token: 'blob-token' })
    )
    expect(blobPut).toHaveBeenCalledWith(
      'test/alpha.json',
      expect.any(String),
      expect.objectContaining({ access: 'private', token: 'blob-token' })
    )
    expect(blobHead).toHaveBeenCalledWith('test/alpha.json', { token: 'blob-token' })
    expect(blobList).toHaveBeenCalledWith(
      expect.objectContaining({ prefix: 'test', token: 'blob-token' })
    )
  })

  it('supports local primary read/write/head/list through the shared local file backend', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'local'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'

    const localDataDir = await createLocalDataDir()
    const store = createStore()

    const writeResult = await store.write(
      { id: 'local-alpha' },
      { ok: true, source: 'local' },
      { localDataDir }
    )
    const payload = await store.read({ id: 'local-alpha' }, { localDataDir })
    const head = await store.head({ id: 'local-alpha' }, { localDataDir })
    const items = await store.list({}, { localDataDir })

    expect(writeResult).toMatchObject({
      status: 'written',
      filePath: path.join(localDataDir, 'test/local-alpha.json'),
    })
    await expect(stat(path.join(localDataDir, 'test/local-alpha.json'))).resolves.toBeTruthy()
    expect(payload).toEqual({ ok: true, source: 'local' })
    expect(head).toMatchObject({
      key: 'test/local-alpha.json',
      pathname: 'test/local-alpha.json',
      contentType: 'application/json',
      source: 'local',
    })
    expect(items).toEqual([
      expect.objectContaining({
        key: 'test/local-alpha.json',
        pathname: 'test/local-alpha.json',
        source: 'local',
      }),
    ])
    expect(blobGet).not.toHaveBeenCalled()
    expect(blobPut).not.toHaveBeenCalled()
    expect(blobHead).not.toHaveBeenCalled()
    expect(blobList).not.toHaveBeenCalled()
  })

  it('uses the env cutover flags for primary read and shadow write', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'gcs'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'true'

    const getImpl = vi.fn().mockResolvedValue({
      stream: createJsonStream({ backend: 'vercel' }),
    })
    const putImpl = vi.fn().mockResolvedValue({ backend: 'vercel' })
    const gcsReadImpl = vi.fn().mockResolvedValue({
      body: Buffer.from('{"backend":"gcs"}'),
    })
    const gcsWriteImpl = vi.fn().mockResolvedValue({ backend: 'gcs' })
    const store = createStore()

    const readResult = await store.read(
      { id: 'alpha' },
      {
        token: 'blob-token',
        getImpl,
        gcsReadImpl,
      }
    )
    const writeResult = await store.write(
      { id: 'alpha' },
      { ok: true },
      {
        token: 'blob-token',
        putImpl,
        gcsWriteImpl,
      }
    )

    expect(readResult).toEqual({ backend: 'gcs' })
    expect(gcsReadImpl).toHaveBeenCalledWith('jcv-dev-private', 'test/alpha.json')
    expect(getImpl).not.toHaveBeenCalled()
    expect(writeResult).toEqual({ backend: 'gcs' })
    expect(gcsWriteImpl).toHaveBeenCalledWith(
      'jcv-dev-private',
      'test/alpha.json',
      expect.any(String),
      expect.objectContaining({
        contentType: 'application/json',
        cacheControl: 'no-store',
        public: false,
      })
    )
    expect(putImpl).toHaveBeenCalledWith(
      'test/alpha.json',
      expect.any(String),
      expect.objectContaining({
        token: 'blob-token',
        access: 'private',
      })
    )
  })

  it('records shadow divergence asynchronously without blocking the primary read', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'vercel'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'true'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'

    const getImpl = vi.fn().mockResolvedValue({
      stream: createJsonStream({ ok: true, updatedAt: '2026-04-25T00:00:00.000Z' }),
    })
    const gcsReadImpl = vi.fn().mockResolvedValue({
      body: Buffer.from('{"ok":false,"updatedAt":"2026-04-24T00:00:00.000Z"}'),
    })
    const appendMetricImpl = vi.fn().mockResolvedValue(undefined)
    const mkdirImpl = vi.fn().mockResolvedValue(undefined)
    const logger = { warn: vi.fn() }
    let backgroundPromise = Promise.resolve()
    const store = createStore()

    const result = await store.read(
      { id: 'alpha' },
      {
        token: 'blob-token',
        getImpl,
        gcsReadImpl,
        appendMetricImpl,
        mkdirImpl,
        logger,
        now: new Date('2026-04-25T01:02:03.000Z'),
        scheduleBackgroundTask(task) {
          backgroundPromise = Promise.resolve().then(task)
        },
      }
    )

    await backgroundPromise

    expect(result).toEqual({
      ok: true,
      updatedAt: '2026-04-25T00:00:00.000Z',
    })
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('shadow read divergence for test/alpha.json')
    )
    expect(appendMetricImpl).toHaveBeenCalledTimes(1)
    expect(JSON.parse(appendMetricImpl.mock.calls[0][1].trim())).toMatchObject({
      keyspace: 'test.singleton',
      key: 'test/alpha.json',
      primary: 'vercel',
      shadow: 'gcs',
      op: 'read',
      result: 'mismatch',
    })
  })

  // #1080: a remote body that is not usable JSON must surface as a typed read
  // failure, never as a bare SyntaxError (which consumers classify as
  // "source unavailable") and never as a clean miss.
  it('#1080: reports unparseable remote bytes as REMOTE_CORRUPT with the SyntaxError as cause', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'gcs'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
    const gcsReadImpl = vi.fn().mockResolvedValue({ body: Buffer.from('{broken-json') })
    const store = createStore()

    const failure = await store.read({ id: 'alpha' }, { gcsReadImpl }).then(
      () => null,
      (error) => error
    )

    expect(failure).toBeInstanceOf(Error)
    expect(failure).toBeInstanceOf(RemoteCorruptError)
    expect(failure).toMatchObject({
      name: 'RemoteCorruptError',
      code: 'REMOTE_CORRUPT',
      backend: 'gcs',
      key: 'test/alpha.json',
      context: { backend: 'gcs', key: 'test/alpha.json' },
    })
    expect(failure.cause).toBeInstanceOf(SyntaxError)
    expect(failure.message).toContain(
      '[test.singleton] remote body is corrupt for test/alpha.json (gcs)'
    )
    expect(gcsReadImpl).toHaveBeenCalledTimes(1)
  })

  it('#1080: reports a remote body that is JSON null as REMOTE_CORRUPT instead of a clean miss', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'gcs'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
    const gcsReadImpl = vi.fn().mockResolvedValue({ body: Buffer.from('null') })
    const store = createStore()

    const failure = await store.read({ id: 'alpha' }, { gcsReadImpl }).then(
      () => null,
      (error) => error
    )

    expect(failure).toMatchObject({
      name: 'RemoteCorruptError',
      code: 'REMOTE_CORRUPT',
    })
    // Codex R12: the stored-null cause is itself a typed error (Pattern A) —
    // `Error` subclass, `key` and `context` carried, not a plain Error with a name.
    expect(failure.cause).toBeInstanceOf(Error)
    expect(failure.cause).toMatchObject({
      name: 'StoredNullPayloadError',
      code: 'STORED_NULL_PAYLOAD',
      key: 'test/alpha.json',
      context: { key: 'test/alpha.json' },
    })
    expect(Object.getPrototypeOf(failure.cause)).not.toBe(Error.prototype)
    expect(failure.cause.constructor.name).toBe('StoredNullPayloadError')
  })

  it('#1080: a remote miss still reads as null (absent is not the same as null content)', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'gcs'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
    const gcsReadImpl = vi.fn().mockResolvedValue(null)
    const store = createStore()

    await expect(store.read({ id: 'alpha' }, { gcsReadImpl })).resolves.toBeNull()
  })

  it('#1080: types corrupt bytes on the Vercel read path as REMOTE_CORRUPT too', async () => {
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
    // raw bytes on purpose: createJsonStream would JSON.stringify the string into valid JSON
    const getImpl = vi.fn().mockResolvedValue({ stream: new Response('{broken-json').body })
    const store = createStore()

    const failure = await store.read({ id: 'alpha' }, { token: 'blob-token', getImpl }).then(
      () => null,
      (error) => error
    )

    expect(failure).toBeInstanceOf(RemoteCorruptError)
    expect(failure).toMatchObject({
      name: 'RemoteCorruptError',
      code: 'REMOTE_CORRUPT',
      backend: 'vercel',
      context: { backend: 'vercel', key: 'test/alpha.json' },
    })
    expect(failure.cause).toBeInstanceOf(SyntaxError)
  })

  it('#1080: a local file whose body is JSON null is LOCAL_CORRUPT, not a clean miss', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'local'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
    const localDataDir = await createLocalDataDir()
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(path.join(localDataDir, 'test'), { recursive: true })
    await writeFile(path.join(localDataDir, 'test/null-body.json'), 'null')
    const store = createStore()

    const failure = await store.read({ id: 'null-body' }, { localDataDir }).then(
      () => null,
      (error) => error
    )

    expect(failure).toMatchObject({ name: 'LocalCorruptError', code: 'LOCAL_CORRUPT' })
    expect(failure.cause).toMatchObject({ name: 'StoredNullPayloadError' })
  })

  it('throws for invalid env flag values instead of silently falling back', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'vercell'
    const store = createStore()

    await expect(
      store.read(
        { id: 'alpha' },
        {
          token: 'blob-token',
          getImpl: vi.fn(),
        }
      )
    ).rejects.toThrow(/STORAGE_PRIMARY_TEST_SINGLETON must be "vercel", "gcs", or "local"/)
  })

  it('does not let divergence metric failures break the primary read', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'vercel'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'true'

    let backgroundPromise = Promise.resolve()
    const logger = { warn: vi.fn() }
    const store = createStore()

    const result = await store.read(
      { id: 'alpha' },
      {
        token: 'blob-token',
        getImpl: vi.fn().mockResolvedValue({
          stream: createJsonStream({ ok: true }),
        }),
        gcsReadImpl: vi.fn().mockResolvedValue({
          body: Buffer.from('{"ok":false}'),
        }),
        appendMetricImpl: vi.fn().mockRejectedValue(new Error('disk full')),
        mkdirImpl: vi.fn().mockResolvedValue(undefined),
        logger,
        scheduleBackgroundTask(task) {
          backgroundPromise = Promise.resolve().then(task)
        },
      }
    )

    await backgroundPromise

    expect(result).toEqual({ ok: true })
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('failed to append divergence metric for test/alpha.json:'),
      expect.objectContaining({ message: 'disk full' })
    )
  })

  it('records shadow list divergence asynchronously without blocking the primary list', async () => {
    const appendMetricImpl = vi.fn().mockResolvedValue(undefined)
    const mkdirImpl = vi.fn().mockResolvedValue(undefined)
    const logger = { warn: vi.fn() }
    let backgroundPromise = Promise.resolve()
    const store = createStore()

    const items = await store.list(
      {},
      {
        token: 'blob-token',
        storagePolicyOverride: {
          primary: 'gcs',
          shadowRead: true,
          shadowWrite: false,
        },
        gcsListPrefixImpl: vi.fn().mockResolvedValue({
          items: [{ key: 'test/2026-04-25.json' }],
          cursor: null,
        }),
        listImpl: vi.fn().mockResolvedValue({
          blobs: [{ pathname: 'test/2026-04-24.json' }, { pathname: 'test/2026-04-25.json' }],
          cursor: null,
        }),
        appendMetricImpl,
        mkdirImpl,
        logger,
        scheduleBackgroundTask(task) {
          backgroundPromise = Promise.resolve().then(task)
        },
      }
    )

    await backgroundPromise

    expect(items).toEqual([
      expect.objectContaining({
        key: 'test/2026-04-25.json',
        pathname: 'test/2026-04-25.json',
      }),
    ])
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('shadow list divergence for test:')
    )
    expect(appendMetricImpl).toHaveBeenCalledTimes(1)
    expect(JSON.parse(appendMetricImpl.mock.calls[0][1].trim())).toMatchObject({
      type: 'list-divergence',
      keyspace: 'test.singleton',
      key: 'test',
      primary: 'gcs',
      shadow: 'vercel',
      op: 'list',
      result: 'primary-missing-keys',
      primaryCount: 1,
      shadowCount: 2,
      primaryOnlyKeys: [],
      shadowOnlyKeys: ['test/2026-04-24.json'],
    })
  })

  it('does not append list divergence when primary and shadow inventories match', async () => {
    const appendMetricImpl = vi.fn().mockResolvedValue(undefined)
    const logger = { warn: vi.fn() }
    let backgroundPromise = Promise.resolve()
    const store = createStore()

    const items = await store.list(
      {},
      {
        token: 'blob-token',
        storagePolicyOverride: {
          primary: 'gcs',
          shadowRead: true,
          shadowWrite: false,
        },
        gcsListPrefixImpl: vi.fn().mockResolvedValue({
          items: [{ key: 'test/2026-04-24.json' }, { key: 'test/2026-04-25.json' }],
          cursor: null,
        }),
        listImpl: vi.fn().mockResolvedValue({
          blobs: [{ pathname: 'test/2026-04-24.json' }, { pathname: 'test/2026-04-25.json' }],
          cursor: null,
        }),
        appendMetricImpl,
        mkdirImpl: vi.fn().mockResolvedValue(undefined),
        logger,
        scheduleBackgroundTask(task) {
          backgroundPromise = Promise.resolve().then(task)
        },
      }
    )

    await backgroundPromise

    expect(items).toHaveLength(2)
    expect(appendMetricImpl).not.toHaveBeenCalled()
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('samples shared singleton list keys and records read divergence when content differs', async () => {
    process.env.STORAGE_SHADOW_SAMPLE_SIZE = '1'

    const appendMetricImpl = vi.fn().mockResolvedValue(undefined)
    const logger = { warn: vi.fn() }
    let backgroundPromise = Promise.resolve()
    const store = createStore()

    const items = await store.list(
      {},
      {
        token: 'blob-token',
        storagePolicyOverride: {
          primary: 'gcs',
          shadowRead: true,
          shadowWrite: false,
        },
        gcsListPrefixImpl: vi.fn().mockResolvedValue({
          items: [{ key: 'test/2026-04-25.json' }],
          cursor: null,
        }),
        listImpl: vi.fn().mockResolvedValue({
          blobs: [{ pathname: 'test/2026-04-25.json' }],
          cursor: null,
        }),
        gcsReadImpl: vi.fn().mockResolvedValue({
          body: Buffer.from('{"backend":"gcs"}'),
        }),
        getImpl: vi.fn().mockResolvedValue({
          stream: createJsonStream({ backend: 'vercel' }),
        }),
        appendMetricImpl,
        mkdirImpl: vi.fn().mockResolvedValue(undefined),
        logger,
        scheduleBackgroundTask(task) {
          backgroundPromise = Promise.resolve().then(task)
        },
      }
    )

    await backgroundPromise

    expect(items).toEqual([
      expect.objectContaining({
        key: 'test/2026-04-25.json',
      }),
    ])
    expect(appendMetricImpl).toHaveBeenCalledTimes(1)
    expect(JSON.parse(appendMetricImpl.mock.calls[0][1].trim())).toMatchObject({
      type: 'read-divergence',
      keyspace: 'test.singleton',
      key: 'test/2026-04-25.json',
      primary: 'gcs',
      shadow: 'vercel',
      op: 'read',
      result: 'mismatch',
    })
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('shadow sampled read divergence for test/2026-04-25.json')
    )
  })

  it('lets generic singleton consumers use shadow list and shadow read paths together', async () => {
    const store = createStore()
    const appendMetricImpl = vi.fn().mockResolvedValue(undefined)
    const scheduledTasks = []

    const options = {
      token: 'blob-token',
      storagePolicyOverride: {
        primary: 'gcs',
        shadowRead: true,
        shadowWrite: false,
      },
      gcsListPrefixImpl: vi.fn().mockResolvedValue({
        items: [{ key: 'test/2026-04-25.json' }],
        cursor: null,
      }),
      listImpl: vi.fn().mockResolvedValue({
        blobs: [{ pathname: 'test/2026-04-24.json' }, { pathname: 'test/2026-04-25.json' }],
        cursor: null,
      }),
      gcsReadImpl: vi.fn().mockResolvedValue({
        body: Buffer.from('{"date":"2026-04-25","close":100}'),
      }),
      getImpl: vi.fn().mockResolvedValue({
        stream: createJsonStream({ date: '2026-04-25', close: 100 }),
      }),
      appendMetricImpl,
      mkdirImpl: vi.fn().mockResolvedValue(undefined),
      logger: { warn: vi.fn() },
      scheduleBackgroundTask(task) {
        scheduledTasks.push(Promise.resolve().then(task))
      },
    }

    const items = await store.list({}, options)
    const payload = await store.read({ id: '2026-04-25' }, options)

    await Promise.all(scheduledTasks)

    expect(items).toEqual([expect.objectContaining({ key: 'test/2026-04-25.json' })])
    expect(payload).toMatchObject({ date: '2026-04-25', close: 100 })
    expect(appendMetricImpl).toHaveBeenCalledTimes(2)

    const records = appendMetricImpl.mock.calls.map(([, payload]) => JSON.parse(payload.trim()))
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'list-divergence',
          keyspace: 'test.singleton',
          key: 'test',
          primary: 'gcs',
          shadow: 'vercel',
          op: 'list',
          result: 'primary-missing-keys',
        }),
        expect.objectContaining({
          keyspace: 'test.singleton',
          key: 'test/2026-04-25.json',
          primary: 'gcs',
          shadow: 'vercel',
          op: 'read',
          result: 'match',
        }),
      ])
    )
  })

  // #1080 R2 (Codex): the injected-backend and json()-only paths bypassed the
  // typed wrap, and a custom assertPayload could admit null on write.
  it('#1080 R3: injected backend returning corrupt bytes is REMOTE_CORRUPT', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'gcs'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
    const store = createStore()
    const gcsBackend = { read: vi.fn(async () => ({ body: Buffer.from('{broken') })) }

    const failure = await store.read({ id: 'alpha' }, { gcsBackend }).then(
      () => null,
      (error) => error
    )

    expect(failure).toBeInstanceOf(RemoteCorruptError)
    expect(failure).toMatchObject({
      name: 'RemoteCorruptError',
      code: 'REMOTE_CORRUPT',
      backend: 'gcs',
      context: { backend: 'gcs', key: 'test/alpha.json' },
    })
    expect(failure.cause).toBeInstanceOf(SyntaxError)
  })

  it('#1080 R3: injected backend handing over a pre-parsed { rawBody: "null", body: null } is REMOTE_CORRUPT, not a miss', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'gcs'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
    const store = createStore()
    const gcsBackend = { read: vi.fn(async () => ({ rawBody: 'null', body: null })) }

    const failure = await store.read({ id: 'alpha' }, { gcsBackend }).then(
      () => null,
      (error) => error
    )

    expect(failure).toMatchObject({
      name: 'RemoteCorruptError',
      code: 'REMOTE_CORRUPT',
    })
    expect(failure.cause).toMatchObject({ code: 'STORED_NULL_PAYLOAD' })
  })

  it('#1080 R3: a parse error thrown by the injected backend itself is REMOTE_CORRUPT; a transport error passes through untouched', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'gcs'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
    const store = createStore()

    const parseFailure = await store
      .read(
        { id: 'alpha' },
        {
          gcsBackend: {
            read: vi.fn(async () => {
              throw new SyntaxError('Unexpected token')
            }),
          },
        }
      )
      .then(
        () => null,
        (error) => error
      )
    expect(parseFailure).toMatchObject({
      name: 'RemoteCorruptError',
      code: 'REMOTE_CORRUPT',
    })
    expect(parseFailure.cause).toBeInstanceOf(SyntaxError)

    const transport = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
    const transportFailure = await store
      .read(
        { id: 'alpha' },
        {
          gcsBackend: {
            read: vi.fn(async () => {
              throw transport
            }),
          },
        }
      )
      .then(
        () => null,
        (error) => error
      )
    expect(transportFailure).toBe(transport)
    expect(transportFailure.code).toBe('ECONNRESET')
  })

  it('#1080 R3: the public list-fetch json()-only fallback types a parse failure as REMOTE_CORRUPT', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'vercel'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.PUB_BLOB_READ_WRITE_TOKEN = 'pub-token'
    blobList.mockResolvedValueOnce({
      blobs: [{ url: 'https://blob.example/test/alpha.json', pathname: 'test/alpha.json' }],
      cursor: null,
    })
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input')
      },
    }))
    vi.stubGlobal('fetch', fetchSpy)
    try {
      const store = createSingletonStore({
        keyspaceId: 'test.singleton',
        loggerPrefix: 'test-store',
        envPrefix: 'TEST_SINGLETON',
        access: 'public',
        bucketClass: 'public',
        contentType: 'application/json',
        cacheControl: 'no-store',
        format: 'json',
        readMethod: 'list-fetch',
        useCache: false,
        vercelKey: ({ id }) => `test/${String(id || '').trim()}.json`,
        resolveListDescriptor: () => ({
          keyspace: 'test.singleton',
          key: 'test',
          prefix: 'test',
          access: 'public',
          bucketClass: 'public',
          matcher: /^test\/[^/]+\.json$/,
        }),
      })

      const failure = await store.read({ id: 'alpha' }, { token: 'pub-token' }).then(
        () => null,
        (error) => error
      )
      expect(failure).toBeInstanceOf(RemoteCorruptError)
      expect(failure).toMatchObject({
        name: 'RemoteCorruptError',
        code: 'REMOTE_CORRUPT',
        backend: 'vercel',
        key: 'test/alpha.json',
        context: { backend: 'vercel', key: 'test/alpha.json' },
      })
      expect(failure.cause).toBeInstanceOf(SyntaxError)
      // Codex R10: the json()-only path must carry the same keyspace prefix as the
      // other remote paths (gcs / Vercel get), not the module default.
      expect(failure.message).toMatch(
        /^\[test\.singleton\] remote body is corrupt for test\/alpha\.json \(vercel\)/u
      )
    } finally {
      vi.unstubAllGlobals()
      delete process.env.PUB_BLOB_READ_WRITE_TOKEN
    }
  })

  it('#1080 R4: a SyntaxError from another realm thrown by the injected backend is still REMOTE_CORRUPT', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'gcs'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
    const { runInNewContext } = await import('node:vm')
    const foreign = runInNewContext("new SyntaxError('Unexpected token in another realm')")
    expect(foreign instanceof SyntaxError).toBe(false)
    const store = createStore()

    const failure = await store
      .read(
        { id: 'alpha' },
        {
          gcsBackend: {
            read: vi.fn(async () => {
              throw foreign
            }),
          },
        }
      )
      .then(
        () => null,
        (error) => error
      )

    expect(failure).toMatchObject({
      name: 'RemoteCorruptError',
      code: 'REMOTE_CORRUPT',
    })
    expect(failure.cause).toBe(foreign)
  })

  // Codex R6/R8 on #1108: the transport namespace is open, so these shapes are
  // the permanent 3 × 2 matrix (renamed Error / built-in SyntaxError with a
  // string code / built-in SyntaxError with a numeric DOMException-style code)
  // × (injected backend / json()-only fallback).
  const transportShapes = [
    [
      'a transport error renamed SyntaxError',
      () => Object.assign(new Error('socket hang up'), { name: 'SyntaxError', code: 'ECONNRESET' }),
    ],
    [
      'a built-in SyntaxError carrying a transport code',
      () => Object.assign(new SyntaxError('socket hang up'), { code: 'ECONNRESET' }),
    ],
    [
      'a built-in SyntaxError carrying a numeric transport code',
      () => Object.assign(new SyntaxError('socket hang up'), { code: 23 }),
    ],
    // Codex R14: the transport namespace is open — 0, negative and fractional
    // finite numbers are still codes; narrowing to positive integers would turn
    // these back into REMOTE_CORRUPT.
    ['a zero code', () => Object.assign(new SyntaxError('socket hang up'), { code: 0 })],
    ['a negative code', () => Object.assign(new SyntaxError('socket hang up'), { code: -1 })],
    ['a fractional code', () => Object.assign(new SyntaxError('socket hang up'), { code: 0.5 })],
  ]

  it.each(transportShapes)(
    '#1080 R6: %s thrown by the injected backend keeps its identity — the transport code wins over the name',
    async (_label, make) => {
      process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'gcs'
      process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
      process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
      const transport = make()
      const store = createStore()

      const failure = await store
        .read(
          { id: 'alpha' },
          {
            gcsBackend: {
              read: vi.fn(async () => {
                throw transport
              }),
            },
          }
        )
        .then(
          () => null,
          (error) => error
        )

      expect(failure).toBe(transport)
      expect(failure.code).toBe(transport.code)
    }
  )

  it.each(transportShapes)(
    '#1080 R6: %s raised by the json()-only fallback keeps its identity',
    async (_label, make) => {
      process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'vercel'
      process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
      process.env.PUB_BLOB_READ_WRITE_TOKEN = 'pub-token'
      blobList.mockResolvedValueOnce({
        blobs: [{ url: 'https://blob.example/test/alpha.json', pathname: 'test/alpha.json' }],
        cursor: null,
      })
      const transport = make()
      const fetchSpy = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw transport
        },
      }))
      vi.stubGlobal('fetch', fetchSpy)
      try {
        const store = createSingletonStore({
          keyspaceId: 'test.singleton',
          loggerPrefix: 'test-store',
          envPrefix: 'TEST_SINGLETON',
          access: 'public',
          bucketClass: 'public',
          contentType: 'application/json',
          cacheControl: 'no-store',
          format: 'json',
          readMethod: 'list-fetch',
          useCache: false,
          vercelKey: ({ id }) => `test/${String(id || '').trim()}.json`,
          resolveListDescriptor: () => ({
            keyspace: 'test.singleton',
            key: 'test',
            prefix: 'test',
            access: 'public',
            bucketClass: 'public',
            matcher: /^test\/[^/]+\.json$/,
          }),
        })

        const failure = await store.read({ id: 'alpha' }, { token: 'pub-token' }).then(
          () => null,
          (error) => error
        )
        expect(failure).toBe(transport)
        expect(failure.code).toBe(transport.code)
      } finally {
        vi.unstubAllGlobals()
        delete process.env.PUB_BLOB_READ_WRITE_TOKEN
      }
    }
  )

  // Codex R10 on #1108: only a non-empty string or a finite number is a
  // machine-readable transport code. A `code` of any other type carries no
  // provenance, so a native SyntaxError wearing one is still content.
  const contentShapes = [
    ['an object code', () => Object.assign(new SyntaxError('Unexpected token'), { code: {} })],
    [
      'a symbol code',
      () => Object.assign(new SyntaxError('Unexpected token'), { code: Symbol('x') }),
    ],
    [
      'an empty-string code',
      () => Object.assign(new SyntaxError('Unexpected token'), { code: '' }),
    ],
    // Codex R12: a number that is not finite is not a machine-readable code either.
    ['a NaN code', () => Object.assign(new SyntaxError('Unexpected token'), { code: Number.NaN })],
    [
      'an Infinity code',
      () => Object.assign(new SyntaxError('Unexpected token'), { code: Number.POSITIVE_INFINITY }),
    ],
  ]

  it.each(contentShapes)(
    '#1080 R10: a native SyntaxError with %s thrown by the injected backend is still REMOTE_CORRUPT',
    async (_label, make) => {
      process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'gcs'
      process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
      process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
      const parseFailure = make()
      const store = createStore()

      const failure = await store
        .read(
          { id: 'alpha' },
          {
            gcsBackend: {
              read: vi.fn(async () => {
                throw parseFailure
              }),
            },
          }
        )
        .then(
          () => null,
          (error) => error
        )

      expect(failure).toBeInstanceOf(RemoteCorruptError)
      expect(failure).toMatchObject({ code: 'REMOTE_CORRUPT', backend: 'gcs' })
      expect(failure.cause).toBe(parseFailure)
    }
  )

  it.each(contentShapes)(
    '#1080 R10: a native SyntaxError with %s raised by the json()-only fallback is still REMOTE_CORRUPT',
    async (_label, make) => {
      process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'vercel'
      process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
      process.env.PUB_BLOB_READ_WRITE_TOKEN = 'pub-token'
      blobList.mockResolvedValueOnce({
        blobs: [{ url: 'https://blob.example/test/alpha.json', pathname: 'test/alpha.json' }],
        cursor: null,
      })
      const parseFailure = make()
      const fetchSpy = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw parseFailure
        },
      }))
      vi.stubGlobal('fetch', fetchSpy)
      try {
        const store = createSingletonStore({
          keyspaceId: 'test.singleton',
          loggerPrefix: 'test-store',
          envPrefix: 'TEST_SINGLETON',
          access: 'public',
          bucketClass: 'public',
          contentType: 'application/json',
          cacheControl: 'no-store',
          format: 'json',
          readMethod: 'list-fetch',
          useCache: false,
          vercelKey: ({ id }) => `test/${String(id || '').trim()}.json`,
          resolveListDescriptor: () => ({
            keyspace: 'test.singleton',
            key: 'test',
            prefix: 'test',
            access: 'public',
            bucketClass: 'public',
            matcher: /^test\/[^/]+\.json$/,
          }),
        })

        const failure = await store.read({ id: 'alpha' }, { token: 'pub-token' }).then(
          () => null,
          (error) => error
        )
        expect(failure).toBeInstanceOf(RemoteCorruptError)
        expect(failure).toMatchObject({ code: 'REMOTE_CORRUPT', backend: 'vercel' })
        expect(failure.cause).toBe(parseFailure)
      } finally {
        vi.unstubAllGlobals()
        delete process.env.PUB_BLOB_READ_WRITE_TOKEN
      }
    }
  )

  // Codex R14 on #1108: an injected localBackend is the LOCAL lane — its parse
  // failures are LOCAL_CORRUPT (same shape as readLocalObject), not a
  // RemoteCorruptError wearing `backend: 'local'`.
  it.each([
    [
      'throws a native SyntaxError',
      () => ({
        read: vi.fn(async () => {
          throw new SyntaxError('Unexpected token')
        }),
      }),
    ],
    [
      'returns corrupt bytes',
      () => ({ read: vi.fn(async () => ({ body: Buffer.from('{broken') })) }),
    ],
    [
      'returns a stored JSON null',
      () => ({ read: vi.fn(async () => ({ body: Buffer.from('null') })) }),
    ],
    [
      'returns corrupt pre-parsed rawBody',
      () => ({ read: vi.fn(async () => ({ rawBody: Buffer.from('{broken'), body: null })) }),
    ],
  ])(
    '#1080 R14: an injected localBackend that %s surfaces LOCAL_CORRUPT, not REMOTE_CORRUPT',
    async (_label, make) => {
      process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'local'
      process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
      process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
      const store = createStore()
      // Codex R16: a non-default localDataDir pins the exact path — the read
      // options must reach the local corrupt wrapper on every lane (injected
      // catch, rawBody, body-only), or the error names the default data dir and
      // an operator repairs the wrong file.
      const localDataDir = path.join(os.tmpdir(), `singleton-r16-${process.pid}-${Date.now()}`)

      const failure = await store
        .read({ id: 'alpha' }, { localBackend: make(), localDataDir })
        .then(
          () => null,
          (error) => error
        )

      expect(failure).toBeInstanceOf(Error)
      expect(failure).toMatchObject({ name: 'LocalCorruptError', code: 'LOCAL_CORRUPT' })
      expect(failure).not.toBeInstanceOf(RemoteCorruptError)
      expect(failure.backend).toBeUndefined()
      expect(failure.message).toContain(
        `local JSON is corrupt for ${path.join(localDataDir, 'test', 'alpha.json')}`
      )
      expect(failure.cause).toBeTruthy()
    }
  )

  // Codex R18 on #1108 (Pattern A): both typed read failures are canonical
  // DataError subclasses — kind 'data', still carrying code / key / context.
  it('#1080 R18: RemoteCorruptError and its StoredNullPayload cause are typed DataError subclasses', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'gcs'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
    const store = createStore()
    const failure = await store
      .read({ id: 'alpha' }, { gcsReadImpl: async () => ({ body: Buffer.from('null') }) })
      .then(
        () => null,
        (error) => error
      )
    expect(failure).toBeInstanceOf(RemoteCorruptError)
    expect(failure).toBeInstanceOf(DataError)
    expect(failure).toBeInstanceOf(AppError)
    expect(failure).toMatchObject({ kind: 'data', code: 'REMOTE_CORRUPT', backend: 'gcs' })
    expect(failure.cause).toBeInstanceOf(DataError)
    expect(failure.cause).toMatchObject({
      kind: 'data',
      name: 'StoredNullPayloadError',
      code: 'STORED_NULL_PAYLOAD',
      key: 'test/alpha.json',
      context: { key: 'test/alpha.json' },
    })
    expect(failure.cause.cause).toBeUndefined()
  })

  it('#1080 R4: a transport failure raised while the json()-only fallback reads the body keeps its identity', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'vercel'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.PUB_BLOB_READ_WRITE_TOKEN = 'pub-token'
    blobList.mockResolvedValueOnce({
      blobs: [{ url: 'https://blob.example/test/alpha.json', pathname: 'test/alpha.json' }],
      cursor: null,
    })
    const transport = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw transport
      },
    }))
    vi.stubGlobal('fetch', fetchSpy)
    try {
      const store = createSingletonStore({
        keyspaceId: 'test.singleton',
        loggerPrefix: 'test-store',
        envPrefix: 'TEST_SINGLETON',
        access: 'public',
        bucketClass: 'public',
        contentType: 'application/json',
        cacheControl: 'no-store',
        format: 'json',
        readMethod: 'list-fetch',
        useCache: false,
        vercelKey: ({ id }) => `test/${String(id || '').trim()}.json`,
        resolveListDescriptor: () => ({
          keyspace: 'test.singleton',
          key: 'test',
          prefix: 'test',
          access: 'public',
          bucketClass: 'public',
          matcher: /^test\/[^/]+\.json$/,
        }),
      })

      const failure = await store.read({ id: 'alpha' }, { token: 'pub-token' }).then(
        () => null,
        (error) => error
      )
      expect(failure).toBe(transport)
      expect(failure.code).toBe('ECONNRESET')
    } finally {
      vi.unstubAllGlobals()
      delete process.env.PUB_BLOB_READ_WRITE_TOKEN
    }
  })

  it('#1080 R3: a custom assertPayload cannot admit null on write', async () => {
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'gcs'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.STORAGE_SHADOW_WRITE_TEST_SINGLETON = 'false'
    const gcsWriteImpl = vi.fn().mockResolvedValue({ backend: 'gcs' })
    const store = createSingletonStore({
      keyspaceId: 'test.singleton',
      loggerPrefix: 'test-store',
      envPrefix: 'TEST_SINGLETON',
      access: 'private',
      bucketClass: 'private',
      contentType: 'application/json',
      cacheControl: 'no-store',
      format: 'json',
      readMethod: 'get',
      useCache: false,
      vercelKey: ({ id }) => `test/${String(id || '').trim()}.json`,
      assertPayload: () => {},
    })

    const failure = await store.write({ id: 'alpha' }, null, { gcsWriteImpl }).then(
      () => null,
      (error) => error
    )

    expect(failure).toMatchObject({ name: 'InvalidPayload', code: 'INVALID_PAYLOAD' })
    expect(gcsWriteImpl).not.toHaveBeenCalled()
  })

  it('RC3: bounds the public list-fetch blob read with an AbortSignal (no stalled read pins a cron)', async () => {
    // The list-fetch public read path fetches the blob URL directly; without a deadline a stalled body read hangs
    // any cron that reads through it. Fail-on-revert tooth: dropping withUpstreamTimeout() drops the signal.
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'vercel'
    process.env.STORAGE_SHADOW_READ_TEST_SINGLETON = 'false'
    process.env.PUB_BLOB_READ_WRITE_TOKEN = 'pub-token'
    blobList.mockResolvedValueOnce({
      blobs: [{ url: 'https://blob.example/test/alpha.json', pathname: 'test/alpha.json' }],
      cursor: null,
    })
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
      text: async () => '{"ok":true}',
    }))
    vi.stubGlobal('fetch', fetchSpy)
    try {
      const store = createSingletonStore({
        keyspaceId: 'test.singleton',
        loggerPrefix: 'test-store',
        envPrefix: 'TEST_SINGLETON',
        access: 'public',
        bucketClass: 'public',
        contentType: 'application/json',
        cacheControl: 'no-store',
        format: 'json',
        readMethod: 'list-fetch',
        useCache: false,
        vercelKey: ({ id }) => `test/${String(id || '').trim()}.json`,
        resolveListDescriptor: () => ({
          keyspace: 'test.singleton',
          key: 'test',
          prefix: 'test',
          access: 'public',
          bucketClass: 'public',
          matcher: /^test\/[^/]+\.json$/,
        }),
      })

      await store.read({ id: 'alpha' }, { token: 'pub-token' })
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(fetchSpy.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('fails closed in NODE_ENV=production when STORAGE_PRIMARY_* is unset (no silent vercel fallback)', async () => {
    process.env.NODE_ENV = 'production'
    delete process.env.APP_ENV
    delete process.env.VERCEL_ENV
    delete process.env.VERCEL
    delete process.env.STORAGE_PRIMARY_TEST_SINGLETON

    const store = createStore()

    await expect(store.read({ id: 'alpha' })).rejects.toMatchObject({
      name: 'PrimaryStoreNotConfiguredError',
      code: 'STORAGE_PRIMARY_NOT_CONFIGURED',
    })
    await expect(store.write({ id: 'alpha' }, { ok: true })).rejects.toMatchObject({
      name: 'PrimaryStoreNotConfiguredError',
      code: 'STORAGE_PRIMARY_NOT_CONFIGURED',
    })
    expect(blobGet).not.toHaveBeenCalled()
    expect(blobPut).not.toHaveBeenCalled()
  })

  it('succeeds in NODE_ENV=production when STORAGE_PRIMARY_* is explicitly local without any blob token', async () => {
    process.env.NODE_ENV = 'production'
    process.env.STORAGE_PRIMARY_TEST_SINGLETON = 'local'
    process.env.STORAGE_LOCAL_DATA_DIR = await createLocalDataDir()

    const store = createStore()
    await store.write({ id: 'prod-local' }, { ok: true })
    await expect(store.read({ id: 'prod-local' })).resolves.toEqual({ ok: true })
    expect(blobGet).not.toHaveBeenCalled()
    expect(blobPut).not.toHaveBeenCalled()
  })

  it('keeps explicit non-vercel fallback (e.g. gcs) working in NODE_ENV=production when env is unset', () => {
    process.env.NODE_ENV = 'production'
    expect(parsePrimaryStore('', { envName: 'STORAGE_PRIMARY_BRAIN', fallback: 'gcs' })).toBe('gcs')
  })
})
