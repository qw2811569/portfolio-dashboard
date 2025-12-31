import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import handler, { collectStorageDiagnostics } from '../../api/__diag/storage.js'

function createResponse() {
  const headers = {}
  return {
    statusCode: 200,
    payload: null,
    headers,
    setHeader(key, value) {
      headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return this
    },
  }
}

describe('api/__diag/storage', () => {
  const originalEnv = { ...process.env }
  let tempRoots = []

  afterEach(async () => {
    process.env = { ...originalEnv }
    await Promise.all(tempRoots.map((tempRoot) => rm(tempRoot, { recursive: true, force: true })))
    tempRoots = []
  })

  async function createLogDir() {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'storage-diag-'))
    tempRoots.push(tempRoot)
    const logDir = path.join(tempRoot, 'logs')
    await mkdir(logDir, { recursive: true })
    return logDir
  }

  async function writeDivergenceLog(logDir, now, records) {
    const monthStamp = new Date(now).toISOString().slice(0, 7)
    await writeFile(
      path.join(logDir, `storage-divergence-${monthStamp}.jsonl`),
      `${records.map((record) => JSON.stringify(record)).join('\n')}\n`,
      'utf8'
    )
  }

  it('summarizes storage policy without exposing secret token values', () => {
    const diagnostics = collectStorageDiagnostics(
      {
        NODE_ENV: 'production',
        GCS_PROJECT: 'jcv-dev-2026',
        GCS_BUCKET_PRIVATE: 'private-bucket',
        GCS_BUCKET_PUBLIC: 'public-bucket',
        GCS_BUCKET_ARCHIVE: 'archive-bucket',
        BLOB_READ_WRITE_TOKEN: 'secret-private-token',
        PUB_BLOB_READ_WRITE_TOKEN: 'secret-public-token',
        STORAGE_PRIMARY_TARGET_PRICES: 'gcs',
        STORAGE_SHADOW_READ_TARGET_PRICES: 'false',
        STORAGE_SHADOW_WRITE_TARGET_PRICES: 'true',
        STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS: 'vercel',
        STORAGE_PRIMARY_HOLDINGS_EVIDENCE: 'gcs',
        STORAGE_PRIMARY_CORPORATE_ACTION_MANIFESTS: 'gcs',
        STORAGE_PRIMARY_CORPORATE_ACTION_PREANNOUNCEMENTS: 'gcs',
      },
      {
        divergenceLogDir: path.join(os.tmpdir(), 'storage-diag-missing-log'),
      }
    )

    expect(diagnostics.ok).toBe(true)
    expect(diagnostics.runtime.cwd).toBeUndefined()
    expect(diagnostics.runtime.cwdConfigured).toBeUndefined()
    expect(diagnostics.gcs.projectConfigured).toBe(true)
    expect(diagnostics.gcs.buckets.privateConfigured).toBe(true)
    expect(diagnostics.vercelBlob.privateTokenConfigured).toBe(true)
    expect(diagnostics.vercelBlob.publicTokenConfigured).toBe(true)
    expect(diagnostics.primarySummary.gcs).toBeGreaterThan(0)
    expect(diagnostics.primarySummary.vercel).toBeGreaterThan(0)
    expect(diagnostics.policies).toContainEqual(
      expect.objectContaining({
        prefix: 'TARGET_PRICES',
        primary: 'gcs',
        shadowRead: false,
        shadowWrite: true,
      })
    )
    // PR-HPI-1: the holdings-evidence keyspace is a registered policy prefix
    expect(diagnostics.policies).toContainEqual(
      expect.objectContaining({ prefix: 'HOLDINGS_EVIDENCE', primary: 'gcs' })
    )
    // PR-HPI-2: the corporate-action manifests keyspace is a registered policy prefix too
    expect(diagnostics.policies).toContainEqual(
      expect.objectContaining({ prefix: 'CORPORATE_ACTION_MANIFESTS', primary: 'gcs' })
    )
    // PR-HPI-2b: the preannouncement archive keyspace too
    expect(diagnostics.policies).toContainEqual(
      expect.objectContaining({ prefix: 'CORPORATE_ACTION_PREANNOUNCEMENTS', primary: 'gcs' })
    )
    // Codex R14 P2-B: the diagnostic reports the store's EFFECTIVE primary — the three remote-only keyspaces
    // default to gcs when unset (their stores refuse anything else), everything else to vercel. Codex R16
    // m67: EVERY member is pinned with all three unset (a dropped member was invisible while one of them
    // was set explicitly in the same call), and the gcs-default set is exactly these three.
    const REMOTE_ONLY = ['CORPORATE_ACTION_MANIFESTS', 'CORPORATE_ACTION_PREANNOUNCEMENTS', 'HOLDINGS_EVIDENCE']
    const unset = collectStorageDiagnostics({ GCS_PROJECT: 'p', GCS_BUCKET_PRIVATE: 'b', GCS_BUCKET_PUBLIC: 'b2' }, { divergenceLogDir: path.join(os.tmpdir(), 'storage-diag-unset-log') })
    const policyOf = (diag, prefix) => diag.policies.find((policy) => policy.prefix === prefix)
    for (const prefix of REMOTE_ONLY) expect(policyOf(unset, prefix), prefix).toMatchObject({ primary: 'gcs', primaryConfigured: false })
    expect(unset.policies.filter((policy) => policy.primary === 'gcs' && !policy.primaryConfigured).map((policy) => policy.prefix).sort()).toEqual(REMOTE_ONLY)
    expect(policyOf(unset, 'TARGET_PRICES')).toMatchObject({ primary: 'vercel', primaryConfigured: false })
    // an explicit misconfiguration is still shown as written, not laundered into the default
    const misconfigured = collectStorageDiagnostics({ GCS_PROJECT: 'p', GCS_BUCKET_PRIVATE: 'b', GCS_BUCKET_PUBLIC: 'b2', STORAGE_PRIMARY_CORPORATE_ACTION_MANIFESTS: 'local' }, { divergenceLogDir: path.join(os.tmpdir(), 'storage-diag-unset-log') })
    expect(policyOf(misconfigured, 'CORPORATE_ACTION_MANIFESTS')).toMatchObject({ primary: 'local', primaryConfigured: true })
    expect(policyOf(misconfigured, 'HOLDINGS_EVIDENCE')).toMatchObject({ primary: 'gcs', primaryConfigured: false })
    expect(JSON.stringify(diagnostics)).not.toContain('secret-private-token')
    expect(JSON.stringify(diagnostics)).not.toContain('secret-public-token')
    expect(JSON.stringify(diagnostics)).not.toContain('private-bucket')
    expect(JSON.stringify(diagnostics)).not.toContain('jcv-dev-2026')
    expect(JSON.stringify(diagnostics)).not.toContain(process.cwd())
  })

  it('summarizes current-month divergence JSONL records without reading missing files as errors', async () => {
    const logDir = await createLogDir()
    const now = new Date('2026-06-17T04:00:00.000Z')
    const records = [
      {
        store: 'hybrid-a',
        key: 'a.json',
        op: 'write',
        result: 'remote-write-failed-local-committed',
      },
      {
        keyspace: 'snapshot.research',
        key: 'b.json',
        op: 'read',
        result: 'mismatch',
      },
      {
        store: 'hybrid-a',
        key: 'c.json',
        op: 'promote',
        result: 'mismatch',
      },
    ]
    await writeDivergenceLog(logDir, now, records)

    const diagnostics = collectStorageDiagnostics(
      { NODE_ENV: 'test' },
      {
        now,
        divergenceLogDir: logDir,
        divergenceRecentLimit: 2,
        divergenceTailBytes: 4096,
      }
    )

    expect(diagnostics.divergenceSummary).toEqual({
      tailWindowEntries: 3,
      tailBytes: 4096,
      byStore: {
        'hybrid-a': 2,
        'snapshot.research': 1,
      },
      byResult: {
        'remote-write-failed-local-committed': 1,
        mismatch: 2,
      },
      recent: records.slice(1),
    })
  })

  it('labels divergence counts as a tail-window sample when the log is truncated', async () => {
    const logDir = await createLogDir()
    const now = new Date('2026-06-17T04:00:00.000Z')
    const records = Array.from({ length: 5 }, (_, index) => ({
      store: index < 3 ? 'old-window' : 'tail-window',
      key: `record-${index}.json`,
      op: 'write',
      result: index < 3 ? 'old' : 'kept',
    }))
    await writeDivergenceLog(logDir, now, records)
    const lines = records.map((record) => JSON.stringify(record))
    const tailBytes = Buffer.byteLength(`${lines.at(-2)}\n${lines.at(-1)}\n`, 'utf8') + 2

    const diagnostics = collectStorageDiagnostics(
      { NODE_ENV: 'test' },
      {
        now,
        divergenceLogDir: logDir,
        divergenceRecentLimit: 5,
        divergenceTailBytes: tailBytes,
      }
    )

    expect(diagnostics.divergenceSummary).toEqual({
      tailWindowEntries: 2,
      tailBytes,
      byStore: {
        'tail-window': 2,
      },
      byResult: {
        kept: 2,
      },
      recent: records.slice(-2),
    })
  })

  it('returns an empty divergence summary when the current-month log is absent', () => {
    const diagnostics = collectStorageDiagnostics(
      { NODE_ENV: 'test' },
      {
        now: new Date('2026-06-17T04:00:00.000Z'),
        divergenceLogDir: path.join(os.tmpdir(), 'storage-diag-no-current-log'),
        divergenceTailBytes: 8192,
      }
    )

    expect(diagnostics.divergenceSummary).toEqual({
      tailWindowEntries: 0,
      tailBytes: 8192,
      byStore: {},
      byResult: {},
      recent: [],
    })
  })

  it('serves GET diagnostics as no-store JSON when token matches', () => {
    process.env.NODE_ENV = 'production'
    process.env.STORAGE_DIAG_TOKEN = 'diag-secret'
    const res = createResponse()

    handler({ method: 'GET', headers: { 'x-storage-diag-token': 'diag-secret' } }, res)

    expect(res.statusCode).toBe(200)
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(res.payload.ok).toBe(true)
    expect(Array.isArray(res.payload.policies)).toBe(true)
  })

  it('allows diagnostics without a token outside production', () => {
    process.env.NODE_ENV = 'test'
    delete process.env.STORAGE_DIAG_TOKEN
    delete process.env.DIAG_TOKEN
    const res = createResponse()

    handler({ method: 'GET', headers: {} }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.ok).toBe(true)
  })

  it('accepts DIAG_TOKEN fallback with bearer auth', () => {
    process.env.NODE_ENV = 'production'
    delete process.env.STORAGE_DIAG_TOKEN
    process.env.DIAG_TOKEN = 'fallback-secret'
    const res = createResponse()

    handler({ method: 'GET', headers: { authorization: 'Bearer fallback-secret' } }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.ok).toBe(true)
  })

  it('rejects production diagnostics without a configured token', () => {
    process.env.NODE_ENV = 'production'
    delete process.env.STORAGE_DIAG_TOKEN
    delete process.env.DIAG_TOKEN
    const res = createResponse()

    handler({ method: 'GET', headers: {} }, res)

    expect(res.statusCode).toBe(503)
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(res.payload).toEqual({ error: 'diagnostics token not configured' })
  })

  it('rejects diagnostics with the wrong token', () => {
    process.env.NODE_ENV = 'production'
    process.env.STORAGE_DIAG_TOKEN = 'diag-secret'
    const res = createResponse()

    handler({ method: 'GET', headers: { authorization: 'Bearer wrong' } }, res)

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'unauthorized diagnostics request' })
  })

  it('rejects non-GET methods', () => {
    const res = createResponse()

    handler({ method: 'POST' }, res)

    expect(res.statusCode).toBe(405)
    expect(res.headers.Allow).toBe('GET')
    expect(res.payload).toEqual({ error: 'Method not allowed' })
  })
})
