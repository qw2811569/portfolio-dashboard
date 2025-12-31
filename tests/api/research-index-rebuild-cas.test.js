// @ts-check
// @vitest-environment node

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createGcsError, createGcsMock } from './_lib/helpers/gcs-mock.js'

// #1119 F7: the GET rebuild (no index yet) must not overwrite an upsert that lands while it lists
// the corpus. GCS is a generation-checking in-memory bucket; the store and handler are real.
const gcsFake = vi.hoisted(() => ({ current: /** @type {any} */ (null) }))
vi.mock('../../api/_lib/gcs-storage.js', async (importOriginal) => {
  const { switchableGcsStorageModule } = await import('./_lib/helpers/gcs-mock.js')
  return switchableGcsStorageModule(await importOriginal(), gcsFake)
})

const BUCKET = 'unit-test-private'
const INDEX = 'research-index.json'
const report = (timestamp, code = '2330') => ({ timestamp, code, title: `report ${timestamp}` })

function createMockResponse() {
  return {
    statusCode: 200,
    payload: /** @type {any} */ (null),
    headers: {},
    setHeader() {},
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {},
  }
}

describe('api/research GET rebuild writes the index with CAS (#1119 F7)', () => {
  const originalCwd = process.cwd()
  let tempRoot = ''
  /** @type {any} */
  let gcs

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'research-index-rebuild-'))
    process.chdir(tempRoot)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
    vi.resetModules()
    vi.stubEnv('GCS_BUCKET_PRIVATE', BUCKET)
    vi.stubEnv('STORAGE_PRIMARY_RESEARCH', 'gcs')
    vi.stubEnv('STORAGE_SHADOW_READ_RESEARCH', 'false')
    vi.stubEnv('STORAGE_SHADOW_WRITE_RESEARCH', 'false')
    gcs = createGcsMock()
    gcsFake.current = gcs
    // the corpus has three older reports and no index yet
    for (const ts of [1, 2, 3]) gcs.setObject(BUCKET, `research/2330/${ts}.json`, report(ts))
  })

  afterEach(async () => {
    gcsFake.current = null
    process.chdir(originalCwd)
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.resetModules()
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
    tempRoot = ''
  })

  const storedIndex = () => {
    const object = gcs.readObject(BUCKET, INDEX)
    return object ? JSON.parse(object.body.toString()) : null
  }

  it('keeps a report upserted while the rebuild lists the corpus', async () => {
    const { upsertResearchIndexReport } = await import('../../api/_lib/research-store.js')
    const { default: handler } = await import('../../api/research.js')
    const list = gcs.gcsListPrefixImpl
    gcs.gcsListPrefixImpl = vi.fn(async (...args) => {
      const listed = await list(...args)
      await upsertResearchIndexReport(report(9)) // a POST lands mid-rebuild
      return listed
    })
    const res = createMockResponse()

    await handler({ method: 'GET', query: {} }, res)

    expect(res.statusCode).toBe(200)
    expect(storedIndex()?.map((item) => item.timestamp)).toEqual([9, 3, 2, 1])
    expect(res.payload.reports.map((item) => item.timestamp)).toEqual([9, 3, 2, 1])
  })

  it('serves an index that appeared before the rebuild started, without writing', async () => {
    const { default: handler } = await import('../../api/research.js')
    const readWithVersion = gcs.gcsReadWithVersionImpl
    let reads = 0
    gcs.gcsReadWithVersionImpl = vi.fn(async (bucket, key) => {
      if (key === INDEX && ++reads === 2) gcs.setObject(BUCKET, INDEX, [report(9)])
      return readWithVersion(bucket, key)
    })
    const res = createMockResponse()

    await handler({ method: 'GET', query: {} }, res)

    expect(res.payload).toEqual({ reports: [report(9)] })
    expect(gcs.gcsWriteImpl).not.toHaveBeenCalled()
    expect(gcs.gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
  })

  it('fails closed after repeated version conflicts instead of writing blindly', async () => {
    const { default: handler } = await import('../../api/research.js')
    gcs.gcsWriteIfGenerationImpl = vi.fn(async () => {
      throw createGcsError('precondition')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const res = createMockResponse()

    await handler({ method: 'GET', query: {} }, res)

    expect(res.statusCode).toBe(503)
    expect(gcs.gcsWriteIfGenerationImpl).toHaveBeenCalledTimes(3)
    expect(gcs.gcsWriteImpl).not.toHaveBeenCalled()
    expect(storedIndex()).toBeNull()
  })
})
