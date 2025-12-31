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

// Adversarial witnesses written by Codex in its cross-model review of #1119 F7 (round 1), kept as
// tracked tests: ordering of the two index observations, CAS tokens, repeated conflicts, cap, tie
// and dedupe policy, and the breaker-between-reads case that round 1 served unlabelled.
describe('research index rebuild — review witnesses (#1119 F7)', () => {
  const originalCwd = process.cwd()
  let tempRoot, gcs
  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-f7-'))
    process.chdir(tempRoot)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
    vi.resetModules()
    vi.stubEnv('GCS_BUCKET_PRIVATE', BUCKET)
    vi.stubEnv('STORAGE_PRIMARY_RESEARCH', 'gcs')
    vi.stubEnv('STORAGE_SHADOW_READ_RESEARCH', 'false')
    vi.stubEnv('STORAGE_SHADOW_WRITE_RESEARCH', 'false')
    vi.stubEnv('STORAGE_GCS_BREAKER_THRESHOLD', '5')
    gcs = createGcsMock()
    gcsFake.current = gcs
    for (const ts of [1, 2, 3]) gcs.setObject(BUCKET, `research/2330/${ts}.json`, report(ts))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    gcsFake.current = null
    process.chdir(originalCwd)
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.resetModules()
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
  })
  const stored = () => JSON.parse(gcs.readObject(BUCKET, INDEX).body.toString())
  const run = async (query = {}) => {
    const { default: handler } = await import('../../api/research.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query }, res)
    return res
  }

  it('orders the version observation before listing and preserves a concurrent CAS upsert', async () => {
    const store = await import('../../api/_lib/research-store.js')
    const events = []
    const read = gcs.gcsReadWithVersionImpl
    const list = gcs.gcsListPrefixImpl
    gcs.gcsReadWithVersionImpl = vi.fn(async (...args) => {
      if (args[1] === INDEX) events.push('index-read')
      return read(...args)
    })
    gcs.gcsListPrefixImpl = vi.fn(async (...args) => {
      events.push('list')
      const listed = await list(...args)
      await store.upsertResearchIndexReport(report(42, '2454'))
      return listed
    })
    const res = await run()
    expect(events.slice(0, 3)).toEqual(['index-read', 'index-read', 'list'])
    expect(res.statusCode).toBe(200)
    expect(stored().map((r) => r.timestamp)).toEqual([42, 3, 2, 1])
    expect(res.payload.reports.map((r) => r.timestamp)).toEqual([42, 3, 2, 1])
    expect(gcs.gcsWriteImpl).not.toHaveBeenCalled()
  })

  it('uses the generation of an existing empty array on the first CAS attempt', async () => {
    gcs.setObject(BUCKET, INDEX, [], { generation: '84' })
    const res = await run()
    expect(res.statusCode).toBe(200)
    expect(gcs.gcsWriteIfGenerationImpl).toHaveBeenCalledTimes(1)
    expect(gcs.gcsWriteIfGenerationImpl.mock.calls[0][3]).toBe(84)
    expect(stored().map((r) => r.timestamp)).toEqual([3, 2, 1])
  })

  it('re-merges writers landing before both the first and second CAS attempts', async () => {
    const store = await import('../../api/_lib/research-store.js')
    const list = gcs.gcsListPrefixImpl
    const cas = gcs.gcsWriteIfGenerationImpl
    let injecting = false,
      rebuildAttempts = 0
    gcs.gcsListPrefixImpl = vi.fn(async (...args) => {
      const listed = await list(...args)
      injecting = true
      await store.upsertResearchIndexReport(report(9))
      injecting = false
      return listed
    })
    gcs.gcsWriteIfGenerationImpl = vi.fn(async (...args) => {
      if (!injecting && args[1] === INDEX) {
        rebuildAttempts++
        if (rebuildAttempts === 2) {
          injecting = true
          await store.upsertResearchIndexReport(report(12))
          injecting = false
        }
      }
      return cas(...args)
    })
    const res = await run()
    expect(res.statusCode).toBe(200)
    expect(rebuildAttempts).toBe(3)
    expect(stored().map((r) => r.timestamp)).toEqual([12, 9, 3, 2, 1])
    expect(res.payload.reports.map((r) => r.timestamp)).toEqual([12, 9, 3, 2, 1])
  })

  it('caps the merged index at 30 and keeps GET/code response at 10', async () => {
    const store = await import('../../api/_lib/research-store.js')
    const list = gcs.gcsListPrefixImpl
    gcs.gcsListPrefixImpl = vi.fn(async (...args) => {
      const listed = await list(...args)
      for (let ts = 10; ts <= 40; ts++) await store.upsertResearchIndexReport(report(ts))
      return listed
    })
    const res = await run({ code: '2330' })
    expect(res.statusCode).toBe(200)
    expect(stored().map((r) => r.timestamp)).toEqual(Array.from({ length: 30 }, (_, i) => 40 - i))
    expect(res.payload.reports.map((r) => r.timestamp)).toEqual([
      40, 39, 38, 37, 36, 35, 34, 33, 32, 31,
    ])
  })

  it('does not retry permission failures or fall back to ordinary writes', async () => {
    gcs.gcsWriteIfGenerationImpl = vi.fn(async () => {
      throw createGcsError('permission')
    })
    const res = await run()
    expect(res.statusCode).toBe(503)
    expect(gcs.gcsWriteIfGenerationImpl).toHaveBeenCalledTimes(1)
    expect(gcs.gcsWriteImpl).not.toHaveBeenCalled()
  })

  it('keeps authoritative index bytes on a timestamp tie even when corpus bytes are newer', async () => {
    const store = await import('../../api/_lib/research-store.js')
    const list = gcs.gcsListPrefixImpl
    gcs.gcsListPrefixImpl = vi.fn(async (...args) => {
      const listed = await list(...args)
      await store.upsertResearchIndexReport({ ...report(3), title: 'older indexed bytes' })
      gcs.setObject(BUCKET, 'research/2330/3.json', { ...report(3), title: 'newer corpus bytes' })
      return listed
    })
    const res = await run()
    expect(res.statusCode).toBe(200)
    expect(stored().find((r) => r.timestamp === 3).title).toBe('older indexed bytes')
    expect(res.payload.reports.find((r) => r.timestamp === 3).title).toBe('older indexed bytes')
    expect(JSON.parse(gcs.readObject(BUCKET, 'research/2330/3.json').body.toString()).title).toBe(
      'newer corpus bytes'
    )
  })

  it('deduplicates timestamp collisions within the rebuild candidate itself', async () => {
    gcs.setObject(BUCKET, 'research/p2/2454/3.json', report(3, '2454'))
    const res = await run()
    expect(res.statusCode).toBe(200)
    expect(stored().map((r) => r.timestamp)).toEqual([3, 2, 1])
    expect(res.payload.reports.map((r) => r.timestamp)).toEqual([3, 2, 1])
  })

  it('marks local fallback when the research breaker opens between the two index reads', async () => {
    const store = await import('../../api/_lib/research-store.js')
    const { mkdir, writeFile } = await import('node:fs/promises')
    const readMeta = store.researchStore.readWithMeta.bind(store.researchStore)
    await mkdir(path.join(process.cwd(), 'data'), { recursive: true })
    await writeFile(path.join(process.cwd(), 'data', INDEX), JSON.stringify([report(77)]))
    let intervened = false
    vi.spyOn(store.researchStore, 'readWithMeta').mockImplementation(async (...args) => {
      const result = await readMeta(...args)
      if (!intervened) {
        intervened = true
        // Prior local last-known state exists. Other research object reads fail after
        // this request's clean remote miss completed, opening the shared breaker.
        gcs.setReadError(BUCKET, 'research/fail.json', createGcsError('permission'))
        for (let i = 0; i < 5; i++)
          await store.researchStore.readWithVersion('research/fail.json').catch(() => {})
      }
      return result
    })
    const res = await run()
    expect(res.statusCode).toBe(200)
    expect(res.payload.reports).toEqual([report(77)])
    expect(res.payload.degraded).toBe(true)
    expect(res.payload.storage).toMatchObject({ lastKnown: true, degraded: true })
    expect(gcs.gcsWriteImpl).not.toHaveBeenCalled()
    expect(gcs.gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
  })
  it('marks the same local fallback when the breaker is already open at the first read', async () => {
    const store = await import('../../api/_lib/research-store.js')
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(path.join(process.cwd(), 'data'), { recursive: true })
    await writeFile(path.join(process.cwd(), 'data', INDEX), JSON.stringify([report(77)]))
    gcs.setReadError(BUCKET, 'research/fail.json', createGcsError('permission'))
    for (let i = 0; i < 5; i++)
      await store.researchStore.readWithVersion('research/fail.json').catch(() => {})
    const res = await run()
    expect(res.statusCode).toBe(200)
    expect(res.payload.reports).toEqual([report(77)])
    expect(res.payload.degraded).toBe(true)
    expect(res.payload.storage).toMatchObject({ lastKnown: true, degraded: true })
  })

  it('upsert removes all existing entries with the incoming timestamp', async () => {
    const store = await import('../../api/_lib/research-store.js')
    gcs.setObject(BUCKET, INDEX, [report(3), report(3, '2454'), report(2), report(1)])
    await store.upsertResearchIndexReport(report(3, '2303'))
    expect(stored().map((r) => r.timestamp)).toEqual([3, 2, 1])
    expect(stored()[0].code).toBe('2303')
  })
})
