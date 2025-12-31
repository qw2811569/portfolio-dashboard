import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  isAnalysisHistoryIndexCacheFresh,
  readNormalizedAnalysisHistoryIndex,
} from '../../api/_lib/analysis-history.js'
import {
  ANALYSIS_HISTORY_INDEX_KEY,
  writeAnalysisHistoryObject,
} from '../../api/_lib/analysis-history-store.js'
import { createGcsMock } from './_lib/helpers/gcs-mock.js'

const originalCwd = process.cwd()
const originalPrivateBucket = process.env.GCS_BUCKET_PRIVATE

const GCS_POLICY = {
  primary: 'gcs',
  shadowRead: false,
  shadowWrite: false,
}

describe('analysis-history index cache freshness', () => {
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'analysis-history-cache-test'
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    if (originalPrivateBucket === undefined) {
      delete process.env.GCS_BUCKET_PRIVATE
    } else {
      process.env.GCS_BUCKET_PRIVATE = originalPrivateBucket
    }
    process.chdir(originalCwd)
    vi.restoreAllMocks()
  })

  it('rejects cache older than 6 hours', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'analysis-history-cache-'))
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
    const gcs = createGcsMock()
    const options = {
      storagePolicyOverride: GCS_POLICY,
      gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
      gcsWriteImpl: gcs.gcsWriteImpl,
      logger: { warn: vi.fn() },
    }

    await writeAnalysisHistoryObject(
      ANALYSIS_HISTORY_INDEX_KEY,
      {
        schemaVersion: 1,
        syncedAt: '2026-05-16T00:00:00.000Z',
        reports: [{ id: 1, date: '2026-05-16' }],
      },
      options
    )

    expect(
      await readNormalizedAnalysisHistoryIndex({
        ...options,
        now: new Date('2026-05-16T06:00:00.000Z'),
      })
    ).toHaveLength(1)
    expect(
      await readNormalizedAnalysisHistoryIndex({
        ...options,
        now: new Date('2026-05-16T06:00:01.000Z'),
      })
    ).toEqual([])
    expect(
      isAnalysisHistoryIndexCacheFresh('2026-05-16T00:00:00.000Z', {
        now: new Date('2026-05-16T06:00:01.000Z'),
      })
    ).toBe(false)
  })
})
