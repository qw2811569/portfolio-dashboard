// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
  mkdtemp as fsMkdtemp,
} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { getSidecarPath, writeLocalSidecar } from '../../../api/_lib/local-json-store.js'

const {
  writeChipsSnapshot,
  readChipsSnapshot,
  readChipsSnapshotWithVersion,
  readRecentChipsSnapshots,
  writeChipsSnapshotIfVersion,
  writeChipsSnapshotCas,
  isVersionConflictError,
  getChipsSnapshotKey,
  listChipsSnapshotStoreDates,
  pruneOldChipsSnapshots,
  CHIPS_BASELINE_CALENDAR_DAYS,
} = await import('../../../api/_lib/chips-snapshot-store.js')

const GCS_POLICY = {
  primary: 'gcs',
  shadowRead: false,
  shadowWrite: false,
}

let tmpDir = ''
const originalEnv = { ...process.env }

beforeEach(async () => {
  // Create a fresh temporary directory for each test run
  tmpDir = await fsMkdtemp(path.join(os.tmpdir(), 'chips-snapshot-test-'))
  // Point the store to our temp directory via env var
  process.env.CHIPS_SNAPSHOT_DATA_DIR = tmpDir
  process.env.STORAGE_PRIMARY_CHIPS_SNAPSHOT = 'local'
  // Set a fake BLOB token so hybrid-store doesn't try to access real Vercel/GCS
  process.env.BLOB_READ_WRITE_TOKEN = 'fake-token-for-tests'
  process.env.GCS_BUCKET_PRIVATE = 'unit-test-private'
})

afterEach(async () => {
  process.env = { ...originalEnv }
  delete process.env.CHIPS_SNAPSHOT_DATA_DIR
  delete process.env.STORAGE_PRIMARY_CHIPS_SNAPSHOT
  delete process.env.BLOB_READ_WRITE_TOKEN
  delete process.env.GCS_BUCKET_PRIVATE
  // Clean up the temp directory
  try {
    await rm(tmpDir, { recursive: true, force: true })
  } catch {
    /* best-effort cleanup */
  }
})

describe('getChipsSnapshotKey · key normalization', () => {
  it('returns YYYY-MM-DD.json for valid date', () => {
    expect(getChipsSnapshotKey('2026-06-10')).toBe('2026-06-10.json')
  })

  it('trims whitespace and slices to 10 chars', () => {
    expect(getChipsSnapshotKey('  2026-06-10  ')).toBe('2026-06-10.json')
  })

  it('handles empty input gracefully', () => {
    const result = getChipsSnapshotKey('')
    expect(result).toMatch(/\.json$/)
  })
})

describe('writeChipsSnapshot + readChipsSnapshot · round-trip with real FS', () => {
  it('writes and reads back a valid snapshot payload', async () => {
    const payload = {
      date: '2026-06-10',
      generatedAt: '2026-06-10T14:30:00.000Z',
      holdings: {
        2330: {
          code: '2330',
          inst: 3430,
          big: 1.2,
          margin: -3.0,
          verdict: '集中',
          tone: 'cta',
          reason: '法人大買 + 大戶加碼',
          isFallback: false,
          status: 'ok',
        },
        2454: {
          code: '2454',
          inst: -800,
          big: -0.5,
          margin: 2.0,
          verdict: '觀察',
          tone: 'iron',
          reason: '法人小賣',
          isFallback: false,
          status: 'ok',
        },
      },
      meta: { source: 'collect-chips-cron', total: 2, failed: 0 },
    }

    await writeChipsSnapshot('2026-06-10', payload)

    // Verify file exists on disk
    const files = await readdir(tmpDir)
    expect(files).toContain('2026-06-10.json')

    // Read back through the store API
    const readBack = await readChipsSnapshot('2026-06-10')
    expect(readBack).toBeDefined()
    expect(readBack.date).toBe('2026-06-10')
    expect(readBack.generatedAt).toBe('2026-06-10T14:30:00.000Z')
    expect(readBack.holdings['2330'].code).toBe('2330')
    expect(readBack.holdings['2330'].inst).toBe(3430)
    expect(readBack.holdings['2454'].verdict).toBe('觀察')
    expect(readBack.meta.total).toBe(2)
  })

  it('overwrites existing snapshot for same date', async () => {
    const v1 = {
      date: '2026-06-10',
      generatedAt: '2026-06-10T10:00:00.000Z',
      holdings: { 2330: { code: '2330', inst: 100 } },
    }
    await writeChipsSnapshot('2026-06-10', v1)

    const v2 = {
      date: '2026-06-10',
      generatedAt: '2026-06-10T14:00:00.000Z',
      holdings: { 2330: { code: '2330', inst: 200 } },
    }
    await writeChipsSnapshot('2026-06-10', v2)

    const readBack = await readChipsSnapshot('2026-06-10')
    expect(readBack.generatedAt).toBe('2026-06-10T14:00:00.000Z')
    expect(readBack.holdings['2330'].inst).toBe(200)
  })

  it('returns null when reading a non-existent snapshot (local + remote miss)', async () => {
    // The endpoint's cache-first path depends on a missing snapshot reading back
    // as null (→ live-fetch), never throwing. Inject the Vercel get impl so the
    // local-miss → remote-miss fall-through is exercised without a real token.
    const result = await readChipsSnapshot('2025-01-01', { getImpl: async () => null })
    expect(result).toBeNull()
  })

  it('HOSTILE: multiple snapshots for different dates coexist on disk', async () => {
    const payloads = [
      {
        date: '2026-06-08',
        generatedAt: '2026-06-08T14:00:00.000Z',
        holdings: { 2330: { code: '2330', inst: 100 } },
      },
      {
        date: '2026-06-09',
        generatedAt: '2026-06-09T14:00:00.000Z',
        holdings: { 2330: { code: '2330', inst: 150 } },
      },
      {
        date: '2026-06-10',
        generatedAt: '2026-06-10T14:00:00.000Z',
        holdings: { 2330: { code: '2330', inst: 200 } },
      },
    ]

    for (const p of payloads) {
      await writeChipsSnapshot(p.date, p)
    }

    const files = await readdir(tmpDir)
    expect(files).toEqual(
      expect.arrayContaining(['2026-06-08.json', '2026-06-09.json', '2026-06-10.json'])
    )
    expect(files.length).toBe(3)

    // Each reads back correctly
    const r1 = await readChipsSnapshot('2026-06-08')
    expect(r1.holdings['2330'].inst).toBe(100)
    const r2 = await readChipsSnapshot('2026-06-09')
    expect(r2.holdings['2330'].inst).toBe(150)
    const r3 = await readChipsSnapshot('2026-06-10')
    expect(r3.holdings['2330'].inst).toBe(200)
  })
})

describe('listChipsSnapshotStoreDates · authoritative full-history inventory', () => {
  it('lists every dated snapshot from the local store in sorted date order', async () => {
    for (const date of ['2026-06-10', '2026-06-08', '2026-06-09']) {
      await writeChipsSnapshot(date, {
        date,
        generatedAt: `${date}T14:00:00.000Z`,
        holdings: { 2330: { code: '2330', inst: 1 } },
      })
    }
    await writeFile(path.join(tmpDir, 'metadata.json'), '{}', 'utf8')

    await expect(listChipsSnapshotStoreDates()).resolves.toEqual([
      '2026-06-08',
      '2026-06-09',
      '2026-06-10',
    ])
  })

  it('propagates inventory failures so storage outage cannot masquerade as zero-history', async () => {
    const cause = new Error('inventory unavailable')
    await expect(
      listChipsSnapshotStoreDates({
        list: async () => {
          throw cause
        },
      })
    ).rejects.toBe(cause)
  })
})

describe('assertPayload · rejection of invalid payloads', () => {
  it('throws when date is missing', async () => {
    const payload = {
      generatedAt: '2026-06-10T14:00:00.000Z',
      holdings: { 2330: { code: '2330' } },
    }
    await expect(writeChipsSnapshot('2026-06-10', payload)).rejects.toThrow(
      '[chips-snapshot-store] payload.date (YYYY-MM-DD) is required'
    )
  })

  it('throws when holdings is missing', async () => {
    const payload = {
      date: '2026-06-10',
      generatedAt: '2026-06-10T14:00:00.000Z',
    }
    await expect(writeChipsSnapshot('2026-06-10', payload)).rejects.toThrow(
      '[chips-snapshot-store] payload.holdings must be a { code: record } map'
    )
  })

  it('throws when holdings is an array instead of object', async () => {
    const payload = {
      date: '2026-06-10',
      generatedAt: '2026-06-10T14:00:00.000Z',
      holdings: [{ code: '2330' }], // wrong shape — should be { "2330": {...} }
    }
    await expect(writeChipsSnapshot('2026-06-10', payload)).rejects.toThrow(
      '[chips-snapshot-store] payload.holdings must be a { code: record } map'
    )
  })

  it('throws when payload is not an object', async () => {
    await expect(writeChipsSnapshot('2026-06-10', null)).rejects.toMatchObject({
      name: 'InvalidPayload',
      code: 'INVALID_PAYLOAD',
    })
    await expect(writeChipsSnapshot('2026-06-10', [])).rejects.toThrow(
      '[chips-snapshot-store] payload must be an object'
    )
  })

  it('HOSTILE: throws when date is empty string', async () => {
    const payload = {
      date: '',
      generatedAt: '2026-06-10T14:00:00.000Z',
      holdings: { 2330: { code: '2330' } },
    }
    await expect(writeChipsSnapshot('2026-06-10', payload)).rejects.toThrow(
      '[chips-snapshot-store] payload.date (YYYY-MM-DD) is required'
    )
  })
})

describe('pruneOldChipsSnapshots · retention date-filtering (injected list/remove)', () => {
  // Inject list/remove so the date-filtering logic is tested directly without
  // fighting the hybrid-store remote backend (which needs a blob token). This is
  // the unit under test — which keys get deleted — not hybrid-store's IO.
  const makeStore = (keys) => {
    const removed = []
    const list = async () => keys.map((key) => ({ key }))
    const remove = async (key) => {
      removed.push(key)
    }
    return { list, remove, removed }
  }

  it('deletes snapshots older than retainDays, keeps recent ones', async () => {
    // Midnight UTC so the cutoff lands exactly on a date boundary: a snapshot
    // dated 2026-06-07 (=cutoff) is kept; only strictly-older ones drop.
    const now = new Date('2026-06-10T00:00:00.000Z') // cutoff = now − 3d = 2026-06-07T00:00Z
    const { list, remove, removed } = makeStore([
      '2026-06-05.json', // 5d → DELETE
      '2026-06-06.json', // 4d → DELETE
      '2026-06-07.json', // 3d → KEEP (>= cutoff)
      '2026-06-08.json',
      '2026-06-09.json',
      '2026-06-10.json',
    ])
    const result = await pruneOldChipsSnapshots(3, { now, list, remove })
    expect(result.deleted.sort()).toEqual(['2026-06-05.json', '2026-06-06.json'])
    expect(removed.sort()).toEqual(['2026-06-05.json', '2026-06-06.json'])
  })

  it('returns empty when everything is within retention', async () => {
    const now = new Date('2026-06-10T14:00:00.000Z')
    const { list, remove } = makeStore(['2026-06-09.json', '2026-06-10.json'])
    const result = await pruneOldChipsSnapshots(10, { now, list, remove })
    expect(result.deleted).toEqual([])
  })

  it('defaults and invalid-input fallback to the exact shared 20-day baseline window', async () => {
    const now = new Date('2026-06-21T00:00:00.000Z')
    const keys = ['2026-05-31.json', '2026-06-01.json', '2026-06-06.json']
    const defaultStore = makeStore(keys)
    const defaultResult = await pruneOldChipsSnapshots(undefined, {
      now,
      list: defaultStore.list,
      remove: defaultStore.remove,
    })
    const invalidStore = makeStore(keys)
    const invalidResult = await pruneOldChipsSnapshots(Number.NaN, {
      now,
      list: invalidStore.list,
      remove: invalidStore.remove,
    })

    expect(CHIPS_BASELINE_CALENDAR_DAYS).toBe(20)
    expect(defaultResult.deleted).toEqual(['2026-05-31.json'])
    expect(defaultStore.removed).toEqual(['2026-05-31.json'])
    expect(invalidResult.deleted).toEqual(['2026-05-31.json'])
    expect(invalidStore.removed).toEqual(['2026-05-31.json'])
  })

  it('retainDays=0 deletes every dated snapshot strictly before today', async () => {
    const now = new Date('2026-06-13T14:00:00.000Z')
    const { list, remove } = makeStore(['2026-06-10.json', '2026-06-11.json', '2026-06-12.json'])
    const result = await pruneOldChipsSnapshots(0, { now, list, remove })
    expect(result.deleted.sort()).toEqual(['2026-06-10.json', '2026-06-11.json', '2026-06-12.json'])
  })

  it('HOSTILE: ignores non-date keys (metadata.json / tombstone / 11-char "date")', async () => {
    const now = new Date('2026-06-13T14:00:00.000Z')
    const { list, remove } = makeStore([
      '2026-06-01.json', // valid + old → DELETE
      'metadata.json', // not a date → keep
      '2026-06-01.json.tombstone', // not a *.json date key → keep
      '2026-06-010.json', // 11-char, regex must not match → keep
      'latest.json', // pointer → keep
    ])
    const result = await pruneOldChipsSnapshots(0, { now, list, remove })
    expect(result.deleted).toEqual(['2026-06-01.json'])
  })

  it('HOSTILE: list() failure is swallowed (best-effort, returns empty)', async () => {
    const result = await pruneOldChipsSnapshots(10, {
      now: new Date('2026-06-13T14:00:00.000Z'),
      list: async () => {
        throw new Error('store down')
      },
      remove: async () => {},
    })
    expect(result).toEqual({ deleted: [] })
  })

  it('HOSTILE: a single remove() failure does not abort the rest', async () => {
    const now = new Date('2026-06-13T14:00:00.000Z')
    const removed = []
    const result = await pruneOldChipsSnapshots(0, {
      now,
      list: async () => [{ key: '2026-06-01.json' }, { key: '2026-06-02.json' }],
      remove: async (key) => {
        if (key === '2026-06-01.json') throw new Error('delete failed')
        removed.push(key)
      },
    })
    // 06-01 failed to delete (not counted), 06-02 succeeded.
    expect(result.deleted).toEqual(['2026-06-02.json'])
    expect(removed).toEqual(['2026-06-02.json'])
  })

  it('uses the real store list/remove by default (no injection) without throwing', async () => {
    // Smoke: default path is wired to chipsSnapshotStore; with no snapshots in
    // the tmp dir it returns empty and never throws.
    const result = await pruneOldChipsSnapshots(10, { now: new Date() })
    expect(Array.isArray(result.deleted)).toBe(true)
  })
})

describe('pruneOldChipsSnapshots · DEFAULT enumerator bounds the LOCAL disk (real FS)', () => {
  // Regression guard for the self-bounding bug: the hybrid-store `.list('')`
  // matches on the remote `chips-snapshot/` prefix (which the flat local keys
  // never satisfy) AND needs a blob token, so the default prune could not see
  // local files. The default enumerator now reads the local dir directly.
  it('deletes old LOCAL snapshot files and keeps recent ones with NO injection', async () => {
    await writeChipsSnapshot('2020-01-01', {
      date: '2020-01-01',
      generatedAt: '2020-01-01T00:00:00.000Z',
      holdings: { 2330: { code: '2330', inst: 1 } },
    })
    await writeChipsSnapshot('2026-06-12', {
      date: '2026-06-12',
      generatedAt: '2026-06-12T00:00:00.000Z',
      holdings: { 2330: { code: '2330', inst: 2 } },
    })

    // No list/remove injected — exercises the production default path.
    const result = await pruneOldChipsSnapshots(10, { now: new Date('2026-06-13T00:00:00.000Z') })

    expect(result.deleted).toContain('2020-01-01.json')
    expect(result.deleted).not.toContain('2026-06-12.json')

    const remaining = (await readdir(tmpDir)).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    expect(remaining).toEqual(['2026-06-12.json'])
  })

  it('sweeps stale local tombstones so a failed remote delete cannot leak them', async () => {
    // Simulate a prior prune whose remote delete failed: an old .json.tombstone
    // is left behind. A recent tombstone must be kept.
    await writeFile(path.join(tmpDir, '2020-01-01.json.tombstone'), '{}', 'utf8')
    await writeFile(path.join(tmpDir, '2026-06-12.json.tombstone'), '{}', 'utf8')

    const result = await pruneOldChipsSnapshots(10, { now: new Date('2026-06-13T00:00:00.000Z') })

    expect(result.tombstonesSwept).toBe(1)
    const tombstones = (await readdir(tmpDir)).filter((f) => f.endsWith('.tombstone'))
    expect(tombstones).toEqual(['2026-06-12.json.tombstone'])
  })

  it('post-flip remote authority deletes the local shadow and GCS object without a local tombstone', async () => {
    process.env.STORAGE_PRIMARY_CHIPS_SNAPSHOT = 'gcs'
    const oldPath = path.join(tmpDir, '2020-01-01.json')
    const recentPath = path.join(tmpDir, '2026-06-12.json')
    await writeFile(
      oldPath,
      JSON.stringify({
        date: '2020-01-01',
        generatedAt: '2020-01-01T00:00:00.000Z',
        holdings: { 2330: { code: '2330', inst: 1 } },
      }),
      'utf8'
    )
    await writeLocalSidecar(oldPath, {
      remoteGeneration: '7',
      remoteBackend: 'gcs',
      updatedAt: '2020-01-01T00:00:00.000Z',
    })
    await writeFile(
      recentPath,
      JSON.stringify({
        date: '2026-06-12',
        generatedAt: '2026-06-12T00:00:00.000Z',
        holdings: { 2330: { code: '2330', inst: 2 } },
      }),
      'utf8'
    )
    const gcsDeleteManyImpl = async (bucketName, keys) => ({
      bucketName,
      deletedKeys: keys,
      failedKeys: [],
    })
    const gcsDeleteCalls = []
    const delCalls = []
    const result = await pruneOldChipsSnapshots(10, {
      now: new Date('2026-06-13T00:00:00.000Z'),
      gcsDeleteManyImpl: async (...args) => {
        gcsDeleteCalls.push(args)
        return gcsDeleteManyImpl(...args)
      },
      delImpl: async (...args) => {
        delCalls.push(args)
      },
    })

    expect(result.deleted).toContain('2020-01-01.json')
    await expect(stat(oldPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(getSidecarPath(oldPath))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(`${oldPath}.tombstone`)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(recentPath)).resolves.toBeTruthy()
    expect(gcsDeleteCalls).toEqual([['unit-test-private', ['chips-snapshot/2020-01-01.json']]])
    expect(delCalls[0][0]).toBe('chips-snapshot/2020-01-01.json')
  })
})

describe('writeChipsSnapshotIfVersion / writeChipsSnapshotCas · compare-and-swap', () => {
  it('readChipsSnapshotWithVersion returns null version for an absent date', async () => {
    const current = await readChipsSnapshotWithVersion('2026-06-10', { getImpl: async () => null })
    expect(current).toBeNull()
  })

  it('CAS write lands on first write (expected version null) and round-trips', async () => {
    const res = await writeChipsSnapshotIfVersion(
      '2026-06-10',
      {
        date: '2026-06-10',
        generatedAt: '2026-06-10T14:00:00.000Z',
        holdings: { 2330: { code: '2330' } },
      },
      null
    )
    expect(res?.versionToken).toBeTruthy()
    const back = await readChipsSnapshot('2026-06-10')
    expect(back.holdings['2330'].code).toBe('2330')
  })

  it('CAS write throws VersionConflictError on a stale expected token', async () => {
    await writeChipsSnapshotIfVersion(
      '2026-06-10',
      {
        date: '2026-06-10',
        generatedAt: '2026-06-10T14:00:00.000Z',
        holdings: { a: { code: 'a' } },
      },
      null
    )
    let threw = null
    try {
      // Pretend we still think the snapshot is absent (stale null token).
      await writeChipsSnapshotIfVersion(
        '2026-06-10',
        {
          date: '2026-06-10',
          generatedAt: '2026-06-10T15:00:00.000Z',
          holdings: { b: { code: 'b' } },
        },
        null
      )
    } catch (error) {
      threw = error
    }
    expect(threw).toBeTruthy()
    expect(isVersionConflictError(threw)).toBe(true)
    // The conflicting write must NOT have landed.
    const back = await readChipsSnapshot('2026-06-10')
    expect(back.holdings.a).toBeTruthy()
    expect(back.holdings.b).toBeUndefined()
  })

  it('writeChipsSnapshotCas retries past a conflict and lands the full payload', async () => {
    // Seed a prior version so the first CAS read sees a non-null token.
    await writeChipsSnapshot('2026-06-10', {
      date: '2026-06-10',
      generatedAt: '2026-06-10T14:00:00.000Z',
      holdings: { old: { code: 'old' } },
    })
    const res = await writeChipsSnapshotCas('2026-06-10', {
      date: '2026-06-10',
      generatedAt: '2026-06-10T16:00:00.000Z',
      holdings: { fresh: { code: 'fresh' } },
    })
    expect(res?.versionToken).toBeTruthy()
    const back = await readChipsSnapshot('2026-06-10')
    expect(back.holdings.fresh).toBeTruthy()
    expect(back.holdings.old).toBeUndefined()
  })

  it('remote GCS generation tokens round-trip from readChipsSnapshotWithVersion into writeIfVersion', async () => {
    process.env.STORAGE_PRIMARY_CHIPS_SNAPSHOT = 'gcs'
    const gcsReadWithVersionImpl = async () => ({
      body: Buffer.from(
        JSON.stringify({
          date: '2026-06-10',
          generatedAt: '2026-06-10T14:00:00.000Z',
          holdings: { 2330: { code: '2330', inst: 100 } },
        })
      ),
      generation: '7',
    })
    const gcsWriteCalls = []
    const current = await readChipsSnapshotWithVersion('2026-06-10', {
      gcsReadWithVersionImpl,
      storagePolicyOverride: GCS_POLICY,
    })

    const result = await writeChipsSnapshotIfVersion(
      '2026-06-10',
      {
        date: '2026-06-10',
        generatedAt: '2026-06-10T15:00:00.000Z',
        holdings: { 2330: { code: '2330', inst: 200 } },
      },
      current.versionToken,
      {
        gcsWriteIfGenerationImpl: async (...args) => {
          gcsWriteCalls.push(args)
          return { generation: '8' }
        },
        storagePolicyOverride: GCS_POLICY,
      }
    )

    expect(current.versionToken).toBe('7')
    expect(result.versionToken).toBe('8')
    expect(gcsWriteCalls[0][0]).toBe('unit-test-private')
    expect(gcsWriteCalls[0][1]).toBe('chips-snapshot/2026-06-10.json')
    expect(gcsWriteCalls[0][3]).toBe(7)
  })
})

describe('readRecentChipsSnapshots · trailing window for the correctness gate', () => {
  it('returns existing snapshots oldest→newest, skipping missing days', async () => {
    // Inject a read so we don't fight the hybrid-store backend.
    const present = {
      '2026-06-09': { date: '2026-06-09', holdings: { 2330: { inst: 1 } } },
      '2026-06-11': { date: '2026-06-11', holdings: { 2330: { inst: 2 } } },
      '2026-06-12': { date: '2026-06-12', holdings: { 2330: { inst: 3 } } },
    }
    const read = async (date) => present[date] || null
    const result = await readRecentChipsSnapshots('2026-06-12', 5, { read })
    expect(result.snapshots.map((snapshot) => snapshot.date)).toEqual([
      '2026-06-09',
      '2026-06-11',
      '2026-06-12',
    ])
    expect(result.status).toBe('live')
    expect(result.coverage).toEqual({ covered: 5, requested: 5, failed: 0 })
    expect(result.errors).toEqual([])
  })

  it('returns unavailable for a malformed endDate', async () => {
    const result = await readRecentChipsSnapshots('not-a-date', 5, { read: async () => ({}) })
    expect(result).toEqual({
      status: 'unavailable',
      snapshots: [],
      coverage: { covered: 0, requested: 0, failed: 0 },
      errors: [
        {
          date: null,
          code: 'INVALID_END_DATE',
          message: 'endDate must be a real YYYY-MM-DD',
        },
      ],
    })
  })

  it('20-day baseline with two transient read errors reports exact 18/20 degraded coverage', async () => {
    const failedDates = new Set(['2026-06-03', '2026-06-10'])
    const result = await readRecentChipsSnapshots('2026-06-20', 20, {
      read: async (date) => {
        if (failedDates.has(date)) {
          throw Object.assign(new Error(`transient ${date}`), { code: 'GCS_TRANSIENT' })
        }
        return { date, holdings: { A: { inst: 1 } } }
      },
    })

    expect(result.coverage).toEqual({ covered: 18, requested: 20, failed: 2 })
    expect(result.status).toBe('degraded')
    expect(result.snapshots).toHaveLength(18)
    expect(result.errors.map(({ date, code }) => ({ date, code }))).toEqual([
      { date: '2026-06-03', code: 'GCS_TRANSIENT' },
      { date: '2026-06-10', code: 'GCS_TRANSIENT' },
    ])
  })

  it('skips snapshots without a valid holdings object', async () => {
    const result = await readRecentChipsSnapshots('2026-06-12', 1, {
      read: async (date) =>
        date === '2026-06-12' ? { date, holdings: { A: { inst: 1 } } } : { date, holdings: null },
    })
    expect(result.snapshots.map((snapshot) => snapshot.date)).toEqual(['2026-06-12'])
    expect(result.coverage).toEqual({ covered: 1, requested: 1, failed: 0 })
  })
})

describe('hybrid-store integration smoke', () => {
  it('snapshot written to tmp dir is readable as raw JSON file', async () => {
    const payload = {
      date: '2026-06-10',
      generatedAt: '2026-06-10T14:00:00.000Z',
      holdings: { 2330: { code: '2330', inst: 100 } },
    }

    await writeChipsSnapshot('2026-06-10', payload)

    // Read the raw file from disk (bypassing the store)
    const filePath = path.join(tmpDir, '2026-06-10.json')
    const rawContent = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(rawContent)

    expect(parsed.date).toBe('2026-06-10')
    expect(parsed.holdings['2330'].inst).toBe(100)
  })
})
