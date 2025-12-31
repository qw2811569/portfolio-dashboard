import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getBrainProposalKey,
  getResearchArtifactKey,
  getResearchPrefix,
  listResearchObjects,
  readResearchIndex,
  readResearchIndexWithMeta,
  upsertResearchIndexReport,
  writeResearchArtifact,
} from '../../api/_lib/research-store.js'
import { createGcsMock } from './_lib/helpers/gcs-mock.js'

describe('api/_lib/research-store.js', () => {
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-dev-private'
    process.env.STORAGE_PRIMARY_RESEARCH = 'vercel'
    process.env.STORAGE_SHADOW_READ_RESEARCH = 'true'
    process.env.STORAGE_SHADOW_WRITE_RESEARCH = 'true'
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    delete process.env.GCS_BUCKET_PRIVATE
    delete process.env.STORAGE_PRIMARY_RESEARCH
    delete process.env.STORAGE_SHADOW_READ_RESEARCH
    delete process.env.STORAGE_SHADOW_WRITE_RESEARCH
    delete process.env.BLOB_READ_WRITE_TOKEN
  })

  it('builds research keys and routes list/write calls through the research wrapper', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'research-store-'))
    const originalCwd = process.cwd()
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')

    try {
      const putImpl = vi
        .fn()
        .mockResolvedValue({ url: 'https://blob.example/research/2330/123.json' })
      const gcsWriteImpl = vi.fn().mockResolvedValue({ generation: '1' })
      const items = await listResearchObjects(getResearchPrefix('2330'), {
        listImpl: vi.fn().mockResolvedValue({
          blobs: [{ pathname: 'research/2330/123.json' }],
          cursor: null,
        }),
      })

      await writeResearchArtifact('2330', '123', { ok: true }, { putImpl, gcsWriteImpl })

      expect(getResearchPrefix('2330')).toBe('research/2330/')
      expect(getResearchArtifactKey('2330', '123')).toBe('research/2330/123.json')
      expect(getBrainProposalKey('proposal-1')).toBe('brain-proposals/proposal-1.json')
      expect(items).toEqual([
        expect.objectContaining({
          key: 'research/2330/123.json',
        }),
      ])
      expect(putImpl).toHaveBeenCalledWith(
        'research/2330/123.json',
        expect.any(String),
        expect.objectContaining({
          access: 'private',
        })
      )
      expect(gcsWriteImpl).toHaveBeenCalledWith(
        'jcv-dev-private',
        'research/2330/123.json',
        expect.any(String),
        expect.objectContaining({
          public: false,
        })
      )
    } finally {
      process.chdir(originalCwd)
    }
  })

  it('uses CAS retry so concurrent research index updates do not drop entries', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'research-index-cas-'))
    const originalCwd = process.cwd()
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')

    try {
      const gcs = createGcsMock()
      const options = {
        gcsReadImpl: gcs.gcsReadImpl,
        gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
        gcsWriteIfGenerationImpl: gcs.gcsWriteIfGenerationImpl,
        storagePolicyOverride: {
          primary: 'gcs',
          shadowRead: false,
          shadowWrite: false,
        },
      }

      await Promise.all([
        upsertResearchIndexReport({ timestamp: 1, scope: 'a' }, options),
        upsertResearchIndexReport({ timestamp: 2, scope: 'b' }, options),
      ])

      expect(await readResearchIndex(options)).toEqual([
        expect.objectContaining({ timestamp: 2, scope: 'b' }),
        expect.objectContaining({ timestamp: 1, scope: 'a' }),
      ])
    } finally {
      process.chdir(originalCwd)
    }
  })

  it('reads the research index through readWithMeta in remote-authority GCS mode', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'research-index-meta-'))
    const originalCwd = process.cwd()
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')

    try {
      const gcs = createGcsMock({
        initial: [
          {
            bucketName: 'jcv-dev-private',
            key: 'research-index.json',
            payload: [{ timestamp: 3, scope: 'remote' }],
            generation: '12',
          },
        ],
      })

      const result = await readResearchIndexWithMeta({
        gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
        storagePolicyOverride: {
          primary: 'gcs',
          shadowRead: false,
          shadowWrite: false,
        },
      })

      expect(result).toMatchObject({
        payload: [{ timestamp: 3, scope: 'remote' }],
        meta: {
          source: 'remote',
          degraded: false,
          degradedReason: null,
          remoteGeneration: '12',
          writable: true,
        },
      })
      expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledWith(
        'jcv-dev-private',
        'research-index.json'
      )
    } finally {
      process.chdir(originalCwd)
    }
  })
})
