// @ts-check
// @vitest-environment node

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createGcsError } from './_lib/helpers/gcs-mock.js'

const gcs = vi.hoisted(() => ({
  gcsDeleteMany: vi.fn(),
  gcsListPrefix: vi.fn(),
  gcsRead: vi.fn(),
  gcsReadWithVersion: vi.fn(),
  gcsWrite: vi.fn(),
  gcsWriteIfGeneration: vi.fn(),
}))

vi.mock('../../api/_lib/gcs-storage.js', async (importOriginal) => ({
  ...(await importOriginal()),
  ...gcs,
}))

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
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

describe('api/research GET real store GCS smoke', () => {
  const originalCwd = process.cwd()
  let tempRoot = ''

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'research-get-gcs-smoke-'))
    process.chdir(tempRoot)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
    vi.resetModules()
    vi.clearAllMocks()
    vi.stubEnv('GCS_BUCKET_PRIVATE', 'unit-test-private')
    vi.stubEnv('STORAGE_PRIMARY_RESEARCH', 'gcs')
    vi.stubEnv('STORAGE_SHADOW_READ_RESEARCH', 'false')
    vi.stubEnv('STORAGE_SHADOW_WRITE_RESEARCH', 'false')
  })

  afterEach(async () => {
    process.chdir(originalCwd)
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.resetModules()
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
    tempRoot = ''
  })

  it('serves index data through the real handler and research-store with only GCS stubbed', async () => {
    const reports = [{ timestamp: 10, code: '2330', title: 'remote index report' }]
    gcs.gcsReadWithVersion.mockResolvedValue({
      body: Buffer.from(JSON.stringify(reports)),
      contentType: 'application/json',
      generation: '22',
    })

    const { default: handler } = await import('../../api/research.js')
    const req = { method: 'GET', query: { code: '2330' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({ reports })
    expect(gcs.gcsReadWithVersion).toHaveBeenCalledWith('unit-test-private', 'research-index.json')
  })

  it('fails closed (503 research-degraded) when the REAL store degrades on a GCS transient with no local cache', async () => {
    // GCS transient at the bottom layer → the real research-store readWithMeta catch
    // emits {payload:null (no local file), meta.degraded:true} (it does NOT throw) → the
    // handler must 503 research-degraded, not silently serve 200 empty. Proves the
    // store→handler degraded seam end-to-end with the store unmocked.
    gcs.gcsReadWithVersion.mockRejectedValue(createGcsError('transient'))

    const { default: handler } = await import('../../api/research.js')
    const req = { method: 'GET', query: {} }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({ reports: null, error: 'research-degraded' })
    expect(res.payload.degradedReason).toBeTruthy()
    // degraded with NO local last-known → marker must say lastKnown:false (fail-closed,
    // not a served stale snapshot).
    expect(res.payload.storage).toMatchObject({ lastKnown: false, degraded: true })
  })
})
