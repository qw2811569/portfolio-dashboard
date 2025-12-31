// @ts-check
// @vitest-environment node

import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  benchmarkSnapshotStore,
  listBenchmarkSnapshotKeys,
  readBenchmarkSnapshot,
  writeBenchmarkSnapshotStore,
} from '../../api/_lib/benchmark-snapshot-store.js'
import {
  readBenchmarkSnapshots,
  writeBenchmarkSnapshot,
} from '../../api/_lib/benchmark-snapshots.js'
import { createGcsError, createGcsMock } from './_lib/helpers/gcs-mock.js'

const BUCKET = 'benchmark-snapshot-store-test'

const originalEnv = { ...process.env }
let tmpDir = ''

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'benchmark-snapshot-store-'))
  process.env.BENCHMARK_SNAPSHOTS_DATA_DIR = tmpDir
  process.env.STORAGE_PRIMARY_BENCHMARK_SNAPSHOTS = 'local'
  process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
  process.env.GCS_BUCKET_PRIVATE = BUCKET
})

afterEach(async () => {
  process.env = { ...originalEnv }
  await rm(tmpDir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

function payload(date = '2026-04-25') {
  return {
    date,
    close: 100,
    prevClose: 99,
    returnPct: 1.0101,
  }
}

describe('api/_lib/benchmark-snapshot-store.js', () => {
  it('round-trips benchmark snapshots through the local hybrid filesystem path', async () => {
    const result = await writeBenchmarkSnapshotStore('2026-04-25', payload())

    expect(result).toMatchObject({
      key: 'snapshot/benchmark/2026-04-25.json',
      remoteResults: [],
      remoteErrors: [],
    })
    expect(await readdir(tmpDir)).toEqual(['snapshot__benchmark__2026-04-25.json'])
    await expect(
      readFile(path.join(tmpDir, 'snapshot__benchmark__2026-04-25.json'), 'utf8')
    ).resolves.toContain('"date": "2026-04-25"')

    await expect(readBenchmarkSnapshot('2026-04-25')).resolves.toMatchObject(payload())
    await expect(listBenchmarkSnapshotKeys()).resolves.toEqual([
      'snapshot/benchmark/2026-04-25.json',
    ])
  })

  it('uses full remote keys for GCS read/write/list while local keys stay flat', async () => {
    process.env.STORAGE_PRIMARY_BENCHMARK_SNAPSHOTS = 'gcs'
    const gcs = createGcsMock()

    const writeResult = await writeBenchmarkSnapshotStore('2026-04-25', payload(), {
      gcsWriteImpl: gcs.gcsWriteImpl,
      logger: { warn: vi.fn() },
    })

    expect(writeResult.remoteResults).toEqual([
      expect.objectContaining({
        backend: 'gcs',
        key: 'snapshot/benchmark/2026-04-25.json',
        status: 'written',
      }),
    ])
    expect(gcs.gcsWriteImpl).toHaveBeenCalledWith(
      BUCKET,
      'snapshot/benchmark/2026-04-25.json',
      expect.any(String),
      expect.objectContaining({
        contentType: 'application/json',
        cacheControl: 'no-store',
      })
    )
    await expect(
      listBenchmarkSnapshotKeys({
        gcsListPrefixImpl: gcs.gcsListPrefixImpl,
      })
    ).resolves.toEqual(['snapshot/benchmark/2026-04-25.json'])
    await expect(
      readBenchmarkSnapshot('2026-04-25', {
        gcsReadImpl: gcs.gcsReadImpl,
      })
    ).resolves.toMatchObject(payload())
  })

  it('defaults benchmark snapshots to primary GCS when the env primary is missing', async () => {
    delete process.env.STORAGE_PRIMARY_BENCHMARK_SNAPSHOTS
    const gcs = createGcsMock()

    expect(benchmarkSnapshotStore.resolveStoragePolicy()).toMatchObject({
      primary: 'gcs',
      shadowRead: false,
      shadowWrite: false,
    })

    const writeResult = await writeBenchmarkSnapshotStore('2026-04-25', payload(), {
      gcsWriteImpl: gcs.gcsWriteImpl,
      logger: { warn: vi.fn() },
    })

    expect(writeResult.remoteResults).toEqual([
      expect.objectContaining({
        backend: 'gcs',
        key: 'snapshot/benchmark/2026-04-25.json',
        status: 'written',
      }),
    ])
  })

  it('leaves date-key regex filtering in the benchmark snapshot consumer', async () => {
    process.env.STORAGE_PRIMARY_BENCHMARK_SNAPSHOTS = 'gcs'
    const gcs = createGcsMock({
      initial: [
        {
          bucketName: BUCKET,
          key: 'snapshot/benchmark/2026-04-25.json',
          payload: payload('2026-04-25'),
        },
        {
          bucketName: BUCKET,
          key: 'snapshot/benchmark/latest.json',
          payload: { latest: true },
        },
      ],
    })

    const snapshots = await readBenchmarkSnapshots(
      { fromDate: '2026-04-01', toDate: '2026-04-30' },
      {
        gcsListPrefixImpl: gcs.gcsListPrefixImpl,
        gcsReadImpl: gcs.gcsReadImpl,
      }
    )

    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]).toMatchObject({ date: '2026-04-25', close: 100 })
    expect(gcs.gcsReadImpl).toHaveBeenCalledTimes(1)
    expect(gcs.gcsReadImpl).toHaveBeenCalledWith(BUCKET, 'snapshot/benchmark/2026-04-25.json')
  })

  it('fails writeBenchmarkSnapshot loudly when primary GCS write is not confirmed', async () => {
    process.env.STORAGE_PRIMARY_BENCHMARK_SNAPSHOTS = 'gcs'
    const remoteFailure = createGcsError('transient', 'GCS unavailable')
    const gcsWriteImpl = vi.fn(async () => {
      throw remoteFailure
    })

    await expect(
      writeBenchmarkSnapshot(payload(), {
        gcsWriteImpl,
        logger: { warn: vi.fn() },
      })
    ).rejects.toMatchObject({
      code: 'REMOTE_WRITE_FAILED',
      remoteErrors: [expect.objectContaining({ backend: 'gcs', error: remoteFailure })],
    })
  })
})
