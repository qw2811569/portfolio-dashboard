// @ts-check

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { readTelemetry, writeTelemetry } from '../../api/_lib/telemetry-store.js'

describe('api/_lib/telemetry-store.js', () => {
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-dev-private'
    process.env.STORAGE_PRIMARY_TELEMETRY = 'gcs'
    process.env.STORAGE_SHADOW_READ_TELEMETRY = 'false'
    process.env.STORAGE_SHADOW_WRITE_TELEMETRY = 'false'
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    delete process.env.GCS_BUCKET_PRIVATE
    delete process.env.STORAGE_PRIMARY_TELEMETRY
    delete process.env.STORAGE_SHADOW_READ_TELEMETRY
    delete process.env.STORAGE_SHADOW_WRITE_TELEMETRY
  })

  it('uses the private GCS contract for remote-authority telemetry reads and writes', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'telemetry-store-'))
    const originalCwd = process.cwd()
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')

    try {
      const gcsWriteImpl = vi.fn().mockResolvedValue({ generation: '1' })
      const gcsReadImpl = vi.fn().mockResolvedValue({
        body: Buffer.from(JSON.stringify({ entries: [{ id: '1' }] })),
        contentType: 'application/json',
        generation: '1',
      })

      await writeTelemetry({ entries: [{ id: '1' }] }, { gcsWriteImpl })
      const payload = await readTelemetry({ gcsReadImpl })

      expect(payload).toEqual({ entries: [{ id: '1' }] })
      expect(gcsReadImpl).toHaveBeenCalledWith('jcv-dev-private', 'telemetry-events.json')
      expect(gcsWriteImpl).toHaveBeenCalledWith(
        'jcv-dev-private',
        'telemetry-events.json',
        expect.any(String),
        expect.objectContaining({
          public: false,
        })
      )
    } finally {
      process.chdir(originalCwd)
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})
