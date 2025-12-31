import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { Storage } = vi.hoisted(() => ({
  Storage: vi.fn(),
}))

vi.mock('@google-cloud/storage', () => ({
  Storage: function MockStorage(...args) {
    return {
      baseUrl: 'https://storage.googleapis.com/storage/v1',
      apiEndpoint: 'https://storage.googleapis.com',
      customEndpoint: false,
      authClient: { getRequestHeaders: async () => ({ Authorization: 'Bearer test-token' }) },
      ...Storage(...args),
    }
  },
}))

function createFileMock(overrides = {}) {
  return {
    download: vi.fn(),
    getMetadata: vi.fn(),
    save: vi.fn(),
    ...overrides,
  }
}

/**
 * A file as the SDK behaves on a simple upload: `save()` leaves the upload response on `file.metadata` (`{}`
 * before). `getMetadata()` answers with whatever is current at that moment — here another writer's version.
 */
function createUploadFileMock(uploadResponse) {
  const file = createFileMock({
    metadata: {},
    getMetadata: vi.fn().mockResolvedValue([
      {
        etag: 'etag-other-writer',
        generation: '999999',
        contentType: 'application/x-other-writer',
        cacheControl: 'other-writer',
      },
    ]),
  })
  file.save.mockImplementation(async () => {
    file.metadata = uploadResponse
  })
  return file
}

function mockStorageClientFor(file) {
  Storage.mockImplementation(function MockStorage() {
    return {
      bucket: vi.fn(() => ({
        file: vi.fn(() => file),
      })),
    }
  })
}

function mockReadableStorageClient() {
  const file = createFileMock({
    getMetadata: vi.fn().mockResolvedValue([{ generation: '1' }]),
    download: vi.fn().mockResolvedValue([Buffer.from('{"ok":true}')]),
  })

  Storage.mockImplementation(function MockStorage() {
    return {
      bucket: vi.fn(() => ({
        file: vi.fn(() => file),
      })),
    }
  })

  return file
}

async function readStorageConstructorOptions() {
  const { gcsRead } = await import('../../api/_lib/gcs-storage.js')
  await gcsRead('jcv-dev-private', 'env-options.json')

  expect(Storage).toHaveBeenCalledTimes(1)
  return Storage.mock.calls[0][0]
}

describe('api/_lib/gcs-storage.js', () => {
  beforeEach(() => {
    vi.resetModules()
    Storage.mockReset()
    process.env.GCS_PROJECT = 'jcv-dev-2026'
  })

  afterEach(() => {
    delete process.env.GCS_PROJECT
    delete process.env.GCS_SDK_MAX_RETRIES
    delete process.env.GCS_SDK_TOTAL_TIMEOUT_SECONDS
    delete process.env.GCS_SDK_REQUEST_TIMEOUT_MS
  })

  it('constructs the Storage client with bounded retry and request timeout options', async () => {
    const file = createFileMock({
      getMetadata: vi.fn().mockResolvedValue([{ generation: '1' }]),
      download: vi.fn().mockResolvedValue([Buffer.from('{"ok":true}')]),
    })

    Storage.mockImplementation(function MockStorage() {
      return {
        bucket: vi.fn(() => ({
          file: vi.fn(() => file),
        })),
      }
    })

    const { gcsRead } = await import('../../api/_lib/gcs-storage.js')
    await gcsRead('jcv-dev-private', 'bounded.json')

    expect(Storage).toHaveBeenCalledWith({
      projectId: 'jcv-dev-2026',
      retryOptions: {
        autoRetry: true,
        maxRetries: 2,
        totalTimeout: 8,
      },
      timeout: 5000,
    })
  })

  it.each([
    {
      envName: 'GCS_SDK_MAX_RETRIES',
      envValue: '5',
      expectedOptions: {
        retryOptions: {
          autoRetry: true,
          maxRetries: 5,
          totalTimeout: 8,
        },
        timeout: 5000,
      },
    },
    {
      envName: 'GCS_SDK_TOTAL_TIMEOUT_SECONDS',
      envValue: '13',
      expectedOptions: {
        retryOptions: {
          autoRetry: true,
          maxRetries: 2,
          totalTimeout: 13,
        },
        timeout: 5000,
      },
    },
    {
      envName: 'GCS_SDK_REQUEST_TIMEOUT_MS',
      envValue: '9000',
      expectedOptions: {
        retryOptions: {
          autoRetry: true,
          maxRetries: 2,
          totalTimeout: 8,
        },
        timeout: 9000,
      },
    },
  ])(
    'applies valid $envName override to Storage constructor options',
    async ({ envName, envValue, expectedOptions }) => {
      process.env[envName] = envValue
      mockReadableStorageClient()

      await expect(readStorageConstructorOptions()).resolves.toEqual({
        projectId: 'jcv-dev-2026',
        ...expectedOptions,
      })
    }
  )

  it('falls back to safe SDK defaults when env overrides are non-numeric', async () => {
    process.env.GCS_SDK_MAX_RETRIES = 'abc'
    process.env.GCS_SDK_TOTAL_TIMEOUT_SECONDS = 'abc'
    process.env.GCS_SDK_REQUEST_TIMEOUT_MS = 'abc'
    mockReadableStorageClient()

    await expect(readStorageConstructorOptions()).resolves.toEqual({
      projectId: 'jcv-dev-2026',
      retryOptions: {
        autoRetry: true,
        maxRetries: 2,
        totalTimeout: 8,
      },
      timeout: 5000,
    })
  })

  it.each(['0', '-1'])(
    'falls back to safe SDK defaults when env overrides are %s',
    async (envValue) => {
      process.env.GCS_SDK_MAX_RETRIES = envValue
      process.env.GCS_SDK_TOTAL_TIMEOUT_SECONDS = envValue
      process.env.GCS_SDK_REQUEST_TIMEOUT_MS = envValue
      mockReadableStorageClient()

      await expect(readStorageConstructorOptions()).resolves.toEqual({
        projectId: 'jcv-dev-2026',
        retryOptions: {
          autoRetry: true,
          maxRetries: 2,
          totalTimeout: 8,
        },
        timeout: 5000,
      })
    }
  )

  it('reads an object and returns body + metadata', async () => {
    const file = createFileMock({
      getMetadata: vi.fn().mockResolvedValue([
        {
          etag: 'etag-1',
          contentType: 'application/json',
          generation: '123',
        },
      ]),
      download: vi.fn().mockResolvedValue([Buffer.from('{"ok":true}')]),
    })

    Storage.mockImplementation(function MockStorage() {
      return {
        bucket: vi.fn(() => ({
          file: vi.fn(() => file),
        })),
      }
    })

    const { gcsRead } = await import('../../api/_lib/gcs-storage.js')
    const result = await gcsRead('jcv-dev-private', 'last-success-daily-snapshot.json')

    expect(Storage).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'jcv-dev-2026' }))
    expect(result).toMatchObject({
      body: Buffer.from('{"ok":true}'),
      etag: 'etag-1',
      contentType: 'application/json',
      generation: '123',
    })
  })

  it('reads an object with generation metadata for CAS callers', async () => {
    const file = createFileMock({
      getMetadata: vi.fn().mockResolvedValue([
        {
          contentType: 'application/json',
          generation: '123',
        },
      ]),
      download: vi.fn().mockResolvedValue([Buffer.from('{"ok":true}')]),
    })

    Storage.mockImplementation(function MockStorage() {
      return {
        bucket: vi.fn(() => ({
          file: vi.fn(() => file),
        })),
      }
    })

    const { gcsReadWithVersion } = await import('../../api/_lib/gcs-storage.js')
    await expect(
      gcsReadWithVersion('jcv-dev-private', 'tracked-stocks/me/latest.json')
    ).resolves.toEqual({
      body: Buffer.from('{"ok":true}'),
      contentType: 'application/json',
      generation: '123',
    })
  })

  it('returns null for missing reads and heads', async () => {
    const missingError = Object.assign(new Error('missing'), { code: 404 })
    const file = createFileMock({
      getMetadata: vi.fn().mockRejectedValue(missingError),
      download: vi.fn().mockRejectedValue(missingError),
    })

    Storage.mockImplementation(function MockStorage() {
      return {
        bucket: vi.fn(() => ({
          file: vi.fn(() => file),
        })),
      }
    })

    const { gcsRead, gcsHead } = await import('../../api/_lib/gcs-storage.js')

    await expect(gcsRead('jcv-dev-private', 'missing.json')).resolves.toBeNull()
    await expect(gcsHead('jcv-dev-private', 'missing.json')).resolves.toBeNull()
  })

  it('returns null for missing versioned reads', async () => {
    const missingError = Object.assign(new Error('missing'), { code: 404 })
    const file = createFileMock({
      getMetadata: vi.fn().mockRejectedValue(missingError),
      download: vi.fn().mockRejectedValue(missingError),
    })

    Storage.mockImplementation(function MockStorage() {
      return {
        bucket: vi.fn(() => ({
          file: vi.fn(() => file),
        })),
      }
    })

    const { gcsReadWithVersion } = await import('../../api/_lib/gcs-storage.js')
    await expect(gcsReadWithVersion('jcv-dev-private', 'missing.json')).resolves.toBeNull()
  })

  it('writes an object with content metadata', async () => {
    const file = createUploadFileMock({
      etag: 'etag-2',
      generation: '456',
      contentType: 'text/plain; charset=utf-8',
      cacheControl: 'no-store',
    })
    mockStorageClientFor(file)

    const { gcsWrite } = await import('../../api/_lib/gcs-storage.js')
    const result = await gcsWrite(
      'jcv-dev-private',
      'last-success-daily-snapshot.json',
      'payload',
      {
        contentType: 'text/plain; charset=utf-8',
        cacheControl: 'no-store',
      }
    )

    expect(file.save).toHaveBeenCalledWith('payload', {
      resumable: false,
      metadata: {
        contentType: 'text/plain; charset=utf-8',
        cacheControl: 'no-store',
      },
    })
    expect(result).toMatchObject({
      key: 'last-success-daily-snapshot.json',
      bucketName: 'jcv-dev-private',
      contentType: 'text/plain; charset=utf-8',
      cacheControl: 'no-store',
      generation: '456',
      etag: 'etag-2',
    })
    expect(file.getMetadata).not.toHaveBeenCalled()
  })

  it('passes generation preconditions through to the SDK save call', async () => {
    const file = createUploadFileMock({
      etag: 'etag-3',
      generation: '789',
      contentType: 'application/json',
    })
    mockStorageClientFor(file)

    const { gcsWrite } = await import('../../api/_lib/gcs-storage.js')
    const result = await gcsWrite('jcv-dev-private', 'cas.json', '{"ok":true}', {
      contentType: 'application/json',
      ifGenerationMatch: 0,
    })

    expect(file.save).toHaveBeenCalledWith('{"ok":true}', {
      resumable: false,
      metadata: {
        contentType: 'application/json',
      },
      preconditionOpts: {
        ifGenerationMatch: 0,
      },
    })
    expect(result.generation).toBe('789')
    expect(file.getMetadata).not.toHaveBeenCalled()
  })

  it('writes with explicit generation preconditions for CAS callers', async () => {
    const file = createUploadFileMock({
      etag: 'etag-4',
      generation: '790',
      contentType: 'application/json',
      cacheControl: 'no-store',
    })
    mockStorageClientFor(file)

    const { gcsWriteIfGeneration } = await import('../../api/_lib/gcs-storage.js')
    const result = await gcsWriteIfGeneration(
      'jcv-dev-private',
      'tracked-stocks/me/latest.json',
      '{"ok":true}',
      123,
      {
        contentType: 'application/json',
        cacheControl: 'no-store',
      }
    )

    expect(file.save).toHaveBeenCalledWith('{"ok":true}', {
      resumable: false,
      metadata: {
        contentType: 'application/json',
        cacheControl: 'no-store',
      },
      preconditionOpts: {
        ifGenerationMatch: 123,
      },
    })
    expect(result).toMatchObject({
      generation: '790',
      etag: 'etag-4',
    })
    expect(file.getMetadata).not.toHaveBeenCalled()
  })

  it('supports create-only generation=0 writes for CAS create paths', async () => {
    const file = createUploadFileMock({
      generation: '1',
      contentType: 'application/json',
    })
    mockStorageClientFor(file)

    const { gcsWriteIfGeneration } = await import('../../api/_lib/gcs-storage.js')
    const result = await gcsWriteIfGeneration(
      'jcv-dev-private',
      'tracked-stocks/new/latest.json',
      '{"ok":true}',
      0,
      {
        contentType: 'application/json',
      }
    )

    expect(file.save).toHaveBeenCalledWith('{"ok":true}', {
      resumable: false,
      metadata: {
        contentType: 'application/json',
      },
      preconditionOpts: {
        ifGenerationMatch: 0,
      },
    })
    expect(result.generation).toBe('1')
    expect(file.getMetadata).not.toHaveBeenCalled()
  })

  it.each([
    ['an empty response', {}],
    ['no response metadata', undefined],
    ['a null generation', { generation: null, etag: 'etag-5' }],
    ['an empty generation', { generation: '', etag: 'etag-5' }],
  ])(
    'a preconditioned write rejects on %s instead of handing out an unknown version token; an unconditioned write stays a success',
    async (_label, uploadResponse) => {
      const file = createUploadFileMock(uploadResponse)
      mockStorageClientFor(file)
      const { gcsWrite, gcsWriteIfGeneration } = await import('../../api/_lib/gcs-storage.js')
      const missing =
        '[gcs-storage] conditional write did not return a generation for gs://jcv-dev-private/cas.json'

      for (const expectedGeneration of [0, 5, '5']) {
        await expect(
          gcsWriteIfGeneration('jcv-dev-private', 'cas.json', '{}', expectedGeneration),
          String(expectedGeneration)
        ).rejects.toThrow(missing)
        await expect(
          gcsWrite('jcv-dev-private', 'cas.json', '{}', { ifGenerationMatch: expectedGeneration }),
          String(expectedGeneration)
        ).rejects.toThrow(missing)
      }
      file.save.mockClear()
      for (const unconditioned of [
        () => gcsWrite('jcv-dev-private', 'plain.json', '{}', { contentType: 'application/json' }),
        () =>
          gcsWriteIfGeneration('jcv-dev-private', 'plain.json', '{}', null, {
            contentType: 'application/json',
          }),
      ]) {
        await expect(unconditioned()).resolves.toMatchObject({
          key: 'plain.json',
          contentType: 'application/json',
          generation: null,
        })
      }
      expect(file.save).toHaveBeenCalledTimes(2)
      expect(file.getMetadata).not.toHaveBeenCalled()
    }
  )

  it('normalizes HTTP 412 conflicts into PRECONDITION_FAILED errors', async () => {
    const conflictError = Object.assign(new Error('precondition failed'), { code: 412 })
    const file = createFileMock({
      save: vi.fn().mockRejectedValue(conflictError),
    })

    Storage.mockImplementation(function MockStorage() {
      return {
        bucket: vi.fn(() => ({
          file: vi.fn(() => file),
        })),
      }
    })

    const { gcsWriteIfGeneration } = await import('../../api/_lib/gcs-storage.js')
    await expect(
      gcsWriteIfGeneration('jcv-dev-private', 'tracked-stocks/me/latest.json', '{"ok":true}', 123)
    ).rejects.toMatchObject({
      name: 'ConditionFailed',
      code: 'PRECONDITION_FAILED',
      status: 412,
    })
  })

  it('adds a retry hint for transient backend failures', async () => {
    const transientError = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
    const file = createFileMock({
      getMetadata: vi.fn().mockRejectedValue(transientError),
      download: vi.fn().mockRejectedValue(transientError),
    })

    Storage.mockImplementation(function MockStorage() {
      return {
        bucket: vi.fn(() => ({
          file: vi.fn(() => file),
        })),
      }
    })

    const { gcsRead } = await import('../../api/_lib/gcs-storage.js')

    await expect(gcsRead('jcv-dev-private', 'flaky.json')).rejects.toThrow(/retry suggested/)
  })

  it('F1: pins the body download to the metadata generation (no cross-generation body/token pairing)', async () => {
    const fileOpts = []
    const metadataFile = createFileMock({
      getMetadata: vi
        .fn()
        .mockResolvedValue([{ generation: '7', contentType: 'application/json' }]),
      // If the download came from this UNPINNED handle, a concurrent write could have advanced the object; the
      // body would then not match the generation token. F1 must NOT read from here.
      download: vi.fn().mockResolvedValue([Buffer.from('UNPINNED-WRONG-BODY')]),
    })
    const pinnedFile = createFileMock({
      download: vi.fn().mockResolvedValue([Buffer.from('{"pinned":true}')]),
    })

    Storage.mockImplementation(function MockStorage() {
      return {
        bucket: vi.fn(() => ({
          file: vi.fn((_key, opts) => {
            fileOpts.push(opts)
            return opts?.generation ? pinnedFile : metadataFile
          }),
        })),
      }
    })

    const { gcsRead } = await import('../../api/_lib/gcs-storage.js')
    const result = await gcsRead('jcv-dev-private', 'analyst-reports/2330.json')

    // The download MUST come from the generation-pinned handle, not the unpinned metadata handle.
    expect(fileOpts).toContainEqual({ generation: '7' })
    expect(pinnedFile.download).toHaveBeenCalledTimes(1)
    expect(metadataFile.download).not.toHaveBeenCalled()
    expect(result.body).toEqual(Buffer.from('{"pinned":true}'))
    expect(result.generation).toBe('7')
  })

  it('F2: gcsWrite throws on a WRITE 404 instead of normalizing it to null', async () => {
    const notFound = Object.assign(new Error('bucket missing'), { code: 404 })
    const file = createFileMock({ save: vi.fn().mockRejectedValue(notFound) })

    Storage.mockImplementation(function MockStorage() {
      return { bucket: vi.fn(() => ({ file: vi.fn(() => file) })) }
    })

    const { gcsWrite } = await import('../../api/_lib/gcs-storage.js')
    await expect(gcsWrite('jcv-dev-private', 'x.json', 'payload')).rejects.toThrow(
      /write failed \(404/
    )
  })

  it('F2: gcsWriteIfGeneration throws on a WRITE 404 instead of normalizing it to null', async () => {
    const notFound = Object.assign(new Error('bucket missing'), { code: 404 })
    const file = createFileMock({ save: vi.fn().mockRejectedValue(notFound) })

    Storage.mockImplementation(function MockStorage() {
      return { bucket: vi.fn(() => ({ file: vi.fn(() => file) })) }
    })

    const { gcsWriteIfGeneration } = await import('../../api/_lib/gcs-storage.js')
    await expect(gcsWriteIfGeneration('jcv-dev-private', 'x.json', 'payload', 0)).rejects.toThrow(
      /write failed \(404/
    )
  })

  // #1119 closure (iron rule 11): the class is "write, then ask the bucket which version is current". This scan
  // covers the SDK calls: only the two read paths may call getMetadata(), only gcs-storage may reach the SDK. A new
  // SDK call site turns it red: use the upload response, or add the site with the reason it is not a write token.
  // It does not see aliased / computed calls, nor a store that re-reads through gcsHead() / gcsReadWithVersion()
  // after its write — the write-generation transport block holds every store family's token to its own write, on
  // create and on update (hybrid: U and T; singleton, append-log, tracked-stocks: V), and the pinned list of writer
  // modules below makes a new one come here first.
  it('only the two read paths ask the SDK for current object metadata, only gcs-storage imports the SDK, and the modules that can write through it are pinned', () => {
    const files = execFileSync(
      'git',
      ['ls-files', '--', 'api', 'src', 'scripts', 'agent-bridge-standalone', 'deploy'],
      { encoding: 'utf8' }
    )
      .split('\n')
      .filter((file) => /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/u.test(file))
    expect(files).toContain('api/_lib/gcs-storage.js')
    const sources = files.map((file) => [file, readFileSync(file, 'utf8')])
    const metadataReads = sources.flatMap(([file, source]) =>
      source
        .split('\n')
        .filter((line) => /\.getMetadata\s*\(/u.test(line))
        .map((line) => `${file}: ${line.trim()}`)
    )
    expect(metadataReads).toEqual([
      // readGcsFile: the body download is then pinned to this generation
      'api/_lib/gcs-storage.js: const [metadata] = await file.getMetadata()',
      // gcsHead: "which version is current" is the question
      'api/_lib/gcs-storage.js: const [metadata] = await getBucket(bucketName).file(key).getMetadata()',
    ])
    const sdkImporters = sources
      .filter(([, source]) =>
        /(?:from|import|require)\s*\(?\s*['"]@google-cloud\/storage['"]/u.test(source)
      )
      .map(([file]) => file)
    expect(sdkImporters).toEqual(['api/_lib/gcs-storage.js'])
    const writers = sources
      .filter(([, source]) =>
        [
          ...source.matchAll(
            /\b(?:import|export)\b([^'"();]*)\bfrom\s*['"][^'"]*\/gcs-storage\.js['"]/gu
          ),
          ...source.matchAll(
            /\b(?:import|require)\s*\(\s*['"][^'"]*\/gcs-storage\.js['"]\s*\)()/gu
          ),
        ].some(([, clause]) => !clause.includes('{') || /\bgcsWrite/u.test(clause))
      )
      .map(([file]) => file)
    // a new writer: hold its token to its own write (as in V, create and update), or say here why it hands none out
    expect(writers).toEqual([
      'api/_lib/append-log-store.js', // V
      'api/_lib/hybrid-store.js', // T, U
      'api/_lib/prefix-store.js', // unconditioned writes only, no token
      'api/_lib/singleton-store.js', // V
      'api/_lib/tracked-stocks-store.js', // V
      // one-shot migrations: the written generation is only compared with a verifying read-back
      'scripts/migrate-append-log-to-gcs.mjs',
      'scripts/migrate-hybrid-keyspace-to-gcs.mjs',
      'scripts/migrate-last-success-to-gcs.mjs',
      'scripts/migrate-prefix-keyspace-to-gcs.mjs',
      'scripts/migrate-tracked-stocks-to-gcs.mjs',
    ])
  })
})
