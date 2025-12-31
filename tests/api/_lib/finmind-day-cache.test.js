// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'

import {
  enumerateDays,
  getDayCachePath,
  getDayCacheDir,
  readDayCacheEntry,
  readDayCacheRange,
  writeDayCacheRange,
  listCachedDays,
  getDayCacheStats,
  pruneOldDayCache,
  FINMIND_DAY_CACHE_INTERNAL,
} from '../../../api/_lib/finmind-day-cache.js'

const { DEFAULT_DAY_TTL_MS, DEFAULT_DAY_CACHE_PRUNE_RETAIN_DAYS } = FINMIND_DAY_CACHE_INTERNAL
let TEST_DIR = ''

async function writeRawDayCacheFile(dataset, code, date, payload = {}) {
  const filePath = getDayCachePath(TEST_DIR, dataset, code, date)
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(
    filePath,
    JSON.stringify({
      ts: Date.now(),
      dataset,
      code,
      date,
      row: { date, code, close: 100 },
      ...payload,
    }),
    'utf8'
  )
  return filePath
}

beforeEach(async () => {
  TEST_DIR = path.join(os.tmpdir(), `finmind-day-cache-${process.pid}-${randomUUID().slice(0, 8)}`)
  await mkdir(TEST_DIR, { recursive: true })
})

afterEach(async () => {
  await rm(TEST_DIR, { recursive: true, force: true })
})

describe('enumerateDays', () => {
  it('enumerates inclusive range', () => {
    expect(enumerateDays('2026-05-15', '2026-05-18')).toEqual([
      '2026-05-15',
      '2026-05-16',
      '2026-05-17',
      '2026-05-18',
    ])
  })

  it('returns single-day list when start === end', () => {
    expect(enumerateDays('2026-05-15', '2026-05-15')).toEqual(['2026-05-15'])
  })

  it('returns empty when start > end', () => {
    expect(enumerateDays('2026-05-18', '2026-05-15')).toEqual([])
  })

  it('returns empty for invalid date strings', () => {
    expect(enumerateDays('not-a-date', '2026-05-15')).toEqual([])
    expect(enumerateDays('', '')).toEqual([])
  })

  it('handles month boundary', () => {
    expect(enumerateDays('2026-04-29', '2026-05-02')).toEqual([
      '2026-04-29',
      '2026-04-30',
      '2026-05-01',
      '2026-05-02',
    ])
  })

  it('rejects impossible calendar dates (no silent normalization)', () => {
    expect(enumerateDays('2026-02-30', '2026-03-05')).toEqual([])
    expect(enumerateDays('2026-13-01', '2026-13-05')).toEqual([])
    expect(enumerateDays('2025-02-29', '2025-03-01')).toEqual([])
  })
})

describe('path traversal hardening', () => {
  it('safe() rejects pure dot segments via fallback', () => {
    expect(getDayCachePath('/base', '..', '2330', '2026-05-15')).toBe(
      '/base/day/na/2330/2026-05-15.json'
    )
    expect(getDayCachePath('/base', 'institutional', '..', '2026-05-15')).toBe(
      '/base/day/institutional/na/2026-05-15.json'
    )
    expect(getDayCachePath('/base', '.', '.', '2026-05-15')).toBe('/base/day/na/na/2026-05-15.json')
  })

  it('safe() collapsed-dot segments cannot escape the cache root', () => {
    const p1 = getDayCachePath('/base', '..', '..', '..')
    expect(p1.startsWith('/base/day/')).toBe(true)
    expect(p1).not.toContain('/..')
  })
})

describe('getDayCachePath / getDayCacheDir', () => {
  it('builds path with dataset/code/date layout', () => {
    expect(getDayCachePath('/base', 'institutional', '2330', '2026-05-15')).toBe(
      '/base/day/institutional/2330/2026-05-15.json'
    )
  })

  it('sanitizes unsafe characters in dataset/code/date', () => {
    const p = getDayCachePath('/base', '../evil', '23/30', '2026/05/15')
    // Slashes inside dataset/code/date are replaced with underscores so the
    // result stays inside `${base}/day/{dataset}/{code}/{date}.json`.
    expect(p).toBe('/base/day/.._evil/23_30/2026_05_15.json')
    expect(p).not.toContain('../')
    expect(p).not.toContain('//')
  })
})

describe('writeDayCacheRange + readDayCacheRange round-trip', () => {
  it('writes rows split by date and reads them back as a range', async () => {
    const rows = [
      { date: '2026-05-15', code: '2330', close: 600 },
      { date: '2026-05-16', code: '2330', close: 605 },
      { date: '2026-05-18', code: '2330', close: 610 },
    ]
    const writeResult = await writeDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-18',
      rows,
    })
    expect(writeResult.written).toBe(3)
    expect(writeResult.emptyMarked).toBe(0) // Closed days are resolved by the reader, never written as null
    expect(writeResult.failures).toEqual([])

    const range = await readDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-18',
    })
    expect(range).not.toBeNull()
    expect(range?.rows).toHaveLength(3)
    expect(range?.coverage).toEqual({ has: 4, total: 4 })
    expect(range?.missingDays).toEqual([])
  })

  it('handles a request range narrower than what was written', async () => {
    const rows = [
      { date: '2026-05-15', code: '2330', close: 600 },
      { date: '2026-05-16', code: '2330', close: 605 },
      { date: '2026-05-17', code: '2330', close: 608 },
      { date: '2026-05-18', code: '2330', close: 610 },
    ]
    await writeDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-18',
      rows,
    })
    const range = await readDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-16',
      endDate: '2026-05-17',
    })
    expect(range?.rows).toHaveLength(2)
    expect(range?.rows.map((r) => r.date)).toEqual(['2026-05-16', '2026-05-17'])
    expect(range?.coverage).toEqual({ has: 2, total: 2 })
  })

  it('returns null when no day files exist in the range', async () => {
    const range = await readDayCacheRange(TEST_DIR, 'institutional', '9999', {
      startDate: '2026-05-15',
      endDate: '2026-05-18',
    })
    expect(range).toBeNull()
  })

  it('reports partial coverage when only some days are cached', async () => {
    const rows = [{ date: '2026-05-15', code: '2330', close: 600 }]
    await writeDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-15',
      rows,
    })
    const range = await readDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-13',
      endDate: '2026-05-18',
    })
    // Closed weekend dates have independent calendar evidence, not cache rows.
    expect(range?.coverage).toEqual({ has: 3, total: 6 })
    expect(range?.missingDays).toEqual(['2026-05-13', '2026-05-14', '2026-05-18'])
  })

  it('empty-marker rows do not appear in rows output', async () => {
    await writeDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-17',
      rows: [{ date: '2026-05-16', code: '2330', close: 605 }],
    })
    const range = await readDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-17',
    })
    expect(range?.rows).toHaveLength(1)
    expect(range?.coverage).toEqual({ has: 2, total: 3 })
    expect(range?.missingDays).toEqual(['2026-05-15'])
  })

  it('skips empty markers for today + future days in Asia/Taipei · Codex R3 P2 fix', async () => {
    // R3 P2: TWSE may publish today's row later in the evening. If the
    // warmer hits TWSE before that, writing a row:null marker for today
    // would make subsequent cache_ok=1 reads see `coverage=total/total`
    // and skip the upstream refresh, masking the late-arriving row.
    // Fix: skip the empty marker for days >= todayTPE; today's slot stays
    // uncovered so the next read re-fetches.
    const NOW = new Date('2026-05-18T06:00:00Z') // 14:00 Asia/Taipei
    // Range covers 2 past days + today (in TPE).
    const result = await writeDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-16',
      endDate: '2026-05-18',
      rows: [{ date: '2026-05-16', code: '2330', close: 600 }], // only 1 past day has row
      now: NOW,
    })
    // 2026-05-16: row written. 2026-05-17: virtual calendar absence.
    // 2026-05-18: skipped (today in TPE) — must NOT be marked empty.
    expect(result.written).toBe(1)
    expect(result.emptyMarked).toBe(0)
    expect(result.skippedFutureMarkers).toBe(1)

    const cachedDays = await listCachedDays(TEST_DIR, 'institutional', '2330')
    expect(cachedDays).toEqual(['2026-05-16'])
    // 2026-05-18 file must NOT exist on disk.
    expect(cachedDays).not.toContain('2026-05-18')

    // Reader sees today as missing → forces upstream refresh on next request.
    const range = await readDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-16',
      endDate: '2026-05-18',
    })
    expect(range?.coverage).toEqual({ has: 2, total: 3 })
    expect(range?.missingDays).toEqual(['2026-05-18'])
  })

  it('honors custom rowDateField', async () => {
    const rows = [
      { Date: '2026-05-15', code: '2330', close: 600 },
      { Date: '2026-05-16', code: '2330', close: 605 },
    ]
    await writeDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-16',
      rows,
      rowDateField: 'Date',
    })
    const range = await readDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-16',
    })
    expect(range?.rows).toHaveLength(2)
  })
})

describe('TTL handling', () => {
  it('readDayCacheEntry returns null for entries past TTL', async () => {
    await writeDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-15',
      rows: [{ date: '2026-05-15', code: '2330', close: 600 }],
    })
    const now = Date.now() + DEFAULT_DAY_TTL_MS + 60_000
    const entry = await readDayCacheEntry(TEST_DIR, 'institutional', '2330', '2026-05-15', { now })
    expect(entry).toBeNull()
  })

  it('custom ttlMs is honored', async () => {
    await writeDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-15',
      rows: [{ date: '2026-05-15', code: '2330', close: 600 }],
    })
    const entry = await readDayCacheEntry(TEST_DIR, 'institutional', '2330', '2026-05-15', {
      ttlMs: 1,
      now: Date.now() + 1000,
    })
    expect(entry).toBeNull()
  })
})

describe('listCachedDays + getDayCacheStats', () => {
  it('lists days in sorted order', async () => {
    await writeDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-17',
      rows: [
        { date: '2026-05-16', code: '2330', close: 605 },
        { date: '2026-05-15', code: '2330', close: 600 },
        { date: '2026-05-17', code: '2330', close: 608 },
      ],
    })
    const days = await listCachedDays(TEST_DIR, 'institutional', '2330')
    expect(days).toEqual(['2026-05-15', '2026-05-16', '2026-05-17'])
  })

  it('returns empty list when no cache exists', async () => {
    const days = await listCachedDays(TEST_DIR, 'institutional', '9999')
    expect(days).toEqual([])
  })

  it('getDayCacheStats reports file count and bytes', async () => {
    await writeDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-16',
      rows: [
        { date: '2026-05-15', code: '2330', close: 600 },
        { date: '2026-05-16', code: '2330', close: 605 },
      ],
    })
    const stats = await getDayCacheStats(TEST_DIR, 'institutional', '2330')
    expect(stats?.exists).toBe(true)
    expect(stats?.fileCount).toBe(2)
    expect(stats?.totalBytes).toBeGreaterThan(0)
  })

  it('getDayCacheStats returns null when dir does not exist', async () => {
    const stats = await getDayCacheStats(TEST_DIR, 'institutional', '9999')
    expect(stats).toBeNull()
  })
})

describe('partial write failures (per-file)', () => {
  it('surfaces per-file write failures in result.failures (does not throw)', async () => {
    // Create a directory at the expected lock-file path so writeFile fails.
    // This simulates a corrupt state (ops mistake or filesystem issue).
    const stockDir = path.join(TEST_DIR, 'day', 'institutional', '2330')
    await mkdir(path.join(stockDir, '2026-05-15.json'), { recursive: true })

    const result = await writeDayCacheRange(TEST_DIR, 'institutional', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-16',
      rows: [
        { date: '2026-05-15', code: '2330', close: 600 },
        { date: '2026-05-16', code: '2330', close: 605 },
      ],
    })

    // One day (16th) writes OK; the other (15th) fails because target is a dir.
    expect(result.failures.length).toBeGreaterThanOrEqual(1)
    expect(result.failures[0]).toMatchObject({ date: '2026-05-15' })
    expect(typeof result.failures[0].error).toBe('string')
    expect(result.written).toBe(1) // The 16th wrote successfully
  })
})

describe('pruneOldDayCache', () => {
  it('prunes only filename dates older than retainDays and collects unlink failures', async () => {
    const removed = []
    const result = await pruneOldDayCache('/cache', {
      retainDays: 35,
      now: new Date('2026-06-17T12:00:00.000Z'),
      list: async () => [
        { key: 'day/institutional/2330/2026-05-11.json', date: '2026-05-11', size: 10 },
        { key: 'day/institutional/2330/2026-05-12.json', date: '2026-05-12', size: 20 },
        { key: 'day/institutional/2330/2026-05-13.json', date: '2026-05-13', size: 30 },
        { key: 'day/institutional/2330/2026-05-18.json', date: '2026-05-18', size: 40 },
        { key: 'day/institutional/2330/backup.json', date: 'backup', size: 50 },
        { key: 'day/institutional/2330/2026-13-99.json', date: '2026-13-99', size: 60 },
      ],
      remove: async (item) => {
        if (item.date === '2026-05-11') throw new Error('unlink denied')
        removed.push(item.key)
      },
    })

    expect(removed).toEqual(['day/institutional/2330/2026-05-12.json'])
    expect(result.deleted).toEqual(['day/institutional/2330/2026-05-12.json'])
    expect(result.bytesFreed).toBe(20)
    expect(result.failures).toEqual([
      { file: 'day/institutional/2330/2026-05-11.json', error: 'unlink denied' },
    ])
  })

  it('real-FS smoke: scopes to one dataset, keeps cutoff/30d-valid files, and removes empty code dirs', async () => {
    const now = new Date('2026-06-17T12:00:00.000Z')
    const oldFile = await writeRawDayCacheFile('valuation', '2330', '2026-05-12')
    const cutoffFile = await writeRawDayCacheFile('valuation', '2330', '2026-05-13')
    const thirtyDayFile = await writeRawDayCacheFile('valuation', '2330', '2026-05-18', {
      ts: now.getTime() - DEFAULT_DAY_TTL_MS + 1000,
    })
    const malformedFile = path.join(getDayCacheDir(TEST_DIR, 'valuation', '2330'), 'backup.json')
    await writeFile(malformedFile, '{}', 'utf8')
    const invalidDateFile = path.join(
      getDayCacheDir(TEST_DIR, 'valuation', '2330'),
      '2026-13-99.json'
    )
    await writeFile(invalidDateFile, '{}', 'utf8')
    const emptyCodeDir = getDayCacheDir(TEST_DIR, 'valuation', '9999')
    await writeRawDayCacheFile('valuation', '9999', '2026-05-01')
    const otherDatasetFile = await writeRawDayCacheFile('margin', '2330', '2026-05-01')

    const result = await pruneOldDayCache(TEST_DIR, { now, dataset: 'valuation' })

    expect(result.deleted).toEqual(
      expect.arrayContaining([
        'day/valuation/2330/2026-05-12.json',
        'day/valuation/9999/2026-05-01.json',
      ])
    )
    await expect(stat(oldFile)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(cutoffFile)).resolves.toBeTruthy()
    await expect(stat(thirtyDayFile)).resolves.toBeTruthy()
    await expect(stat(malformedFile)).resolves.toBeTruthy()
    await expect(stat(invalidDateFile)).resolves.toBeTruthy()
    await expect(stat(otherDatasetFile)).resolves.toBeTruthy()
    await expect(stat(emptyCodeDir)).rejects.toMatchObject({ code: 'ENOENT' })

    const stillReadable = await readDayCacheEntry(TEST_DIR, 'valuation', '2330', '2026-05-18', {
      now,
    })
    expect(stillReadable).not.toBeNull()
    expect(DEFAULT_DAY_CACHE_PRUNE_RETAIN_DAYS * 24 * 60 * 60 * 1000).toBeGreaterThan(
      DEFAULT_DAY_TTL_MS
    )
    expect(await readdir(getDayCacheDir(TEST_DIR, 'valuation', '2330'))).toEqual(
      expect.arrayContaining(['2026-05-13.json', '2026-05-18.json', 'backup.json'])
    )
  })

  it('ignores ENOTEMPTY when a pruned code dir still contains non-dated files', async () => {
    const now = new Date('2026-06-17T12:00:00.000Z')
    const nonEmptyDir = getDayCacheDir(TEST_DIR, 'valuation', '2330')
    const prunedFromNonEmptyDir = await writeRawDayCacheFile('valuation', '2330', '2026-05-01')
    const backupFile = path.join(nonEmptyDir, 'backup.json')
    await writeFile(backupFile, '{}', 'utf8')

    const emptyDir = getDayCacheDir(TEST_DIR, 'valuation', '9999')
    const prunedFromEmptyDir = await writeRawDayCacheFile('valuation', '9999', '2026-05-01')

    const result = await pruneOldDayCache(TEST_DIR, { now, dataset: 'valuation' })

    expect(result.deleted.sort()).toEqual([
      'day/valuation/2330/2026-05-01.json',
      'day/valuation/9999/2026-05-01.json',
    ])
    expect(result.failures).toEqual([])
    expect(result.dirsRemoved).toBe(1)
    await expect(stat(prunedFromNonEmptyDir)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(backupFile)).resolves.toBeTruthy()
    await expect(stat(nonEmptyDir)).resolves.toBeTruthy()
    await expect(stat(prunedFromEmptyDir)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(emptyDir)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('skips impossible calendar-date filenames but still prunes valid old leap-day files', async () => {
    const now = new Date('2026-06-17T12:00:00.000Z')
    const invalidNonLeapFile = await writeRawDayCacheFile('valuation', '2330', '2026-02-29')
    const invalidMonthFile = await writeRawDayCacheFile('valuation', '2330', '2026-13-01')
    const validOldLeapFile = await writeRawDayCacheFile('valuation', '2330', '2024-02-29')

    const result = await pruneOldDayCache(TEST_DIR, { now, dataset: 'valuation' })

    expect(result.deleted).toEqual(['day/valuation/2330/2024-02-29.json'])
    expect(result.failures).toEqual([])
    expect(result.dirsRemoved).toBe(0)
    await expect(stat(validOldLeapFile)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(invalidNonLeapFile)).resolves.toBeTruthy()
    await expect(stat(invalidMonthFile)).resolves.toBeTruthy()
  })
})

describe('malformed file handling', () => {
  it('readDayCacheEntry returns null for invalid JSON', async () => {
    const dir = getDayCacheDir(TEST_DIR, 'institutional', '2330')
    await mkdir(dir, { recursive: true })
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path.join(dir, '2026-05-15.json'), 'not json at all', 'utf8')
    const entry = await readDayCacheEntry(TEST_DIR, 'institutional', '2330', '2026-05-15')
    expect(entry).toBeNull()
  })

  it('readDayCacheEntry returns null for missing ts field', async () => {
    const dir = getDayCacheDir(TEST_DIR, 'institutional', '2330')
    await mkdir(dir, { recursive: true })
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      path.join(dir, '2026-05-15.json'),
      JSON.stringify({ row: { close: 600 } }),
      'utf8'
    )
    const entry = await readDayCacheEntry(TEST_DIR, 'institutional', '2330', '2026-05-15')
    expect(entry).toBeNull()
  })
})

describe('#1327 concurrent day-cache writers', () => {
  it('same-process same-timestamp writers own distinct temp files', async () => {
    const now = new Date('2026-10-12T04:00:00Z')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now.getTime())
    try {
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          writeDayCacheRange(TEST_DIR, 'shareholding', '2330', {
            startDate: '2026-01-05',
            endDate: '2026-01-06',
            now,
            rows: [
              { date: '2026-01-05', foreignShares: index },
              { date: '2026-01-06', foreignShares: index },
            ],
          })
        )
      )
      expect(results.every((result) => result.written === 2 && result.failures.length === 0)).toBe(
        true
      )
      for (const date of ['2026-01-05', '2026-01-06']) {
        const entry = await readDayCacheEntry(TEST_DIR, 'shareholding', '2330', date, { now })
        expect(entry.row.date).toBe(date)
        expect(Number.isInteger(entry.row.foreignShares)).toBe(true)
      }
      expect(
        (await readdir(getDayCacheDir(TEST_DIR, 'shareholding', '2330'))).filter((file) =>
          file.endsWith('.tmp')
        )
      ).toEqual([])
    } finally {
      clock.mockRestore()
    }
  })
})
