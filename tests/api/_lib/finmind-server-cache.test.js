// @ts-check
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  FINMIND_SERVER_CACHE_PRUNE_STALE_MS,
  pruneStaleServerCache,
} from '../../../api/_lib/finmind-server-cache.js'

let TEST_DIR = ''

beforeEach(async () => {
  TEST_DIR = await mkdtemp(path.join(os.tmpdir(), 'finmind-server-cache-'))
})

afterEach(async () => {
  await rm(TEST_DIR, { recursive: true, force: true })
})

async function writeCacheFile(name, payload, mtime = null) {
  const filePath = path.join(TEST_DIR, name)
  await writeFile(filePath, JSON.stringify(payload), 'utf8')
  if (mtime) await utimes(filePath, mtime, mtime)
  return filePath
}

async function writeRawCacheFile(name, content, mtime = null) {
  const filePath = path.join(TEST_DIR, name)
  await writeFile(filePath, content, 'utf8')
  if (mtime) await utimes(filePath, mtime, mtime)
  return filePath
}

describe('pruneStaleServerCache', () => {
  it('deletes stale api range cache files, keeps fresh ones, and never touches price cache', async () => {
    const now = new Date('2026-06-17T12:00:00.000Z')
    await writeCacheFile('api-institutional-2330-2026-05-01-2026-05-10.json', {
      ts: now.getTime() - FINMIND_SERVER_CACHE_PRUNE_STALE_MS - 1,
      payload: { success: true, data: [{ date: '2026-05-10' }] },
    })
    await writeCacheFile('api-margin-2330-2026-06-10-2026-06-17.json', {
      ts: now.getTime() - 60_000,
      payload: { success: true, data: [{ date: '2026-06-17' }] },
    })
    await writeCacheFile(
      'api-valuation-2330-2026-05-01-2026-05-02.json',
      { payload: { success: true, data: [{ date: '2026-05-02' }] } },
      new Date(now.getTime() - FINMIND_SERVER_CACHE_PRUNE_STALE_MS - 60_000)
    )
    await writeCacheFile('price-2330.json', [{ date: '2026-06-17', close: 100 }])

    const result = await pruneStaleServerCache(TEST_DIR, { now })

    expect(result.deleted.sort()).toEqual([
      'api-institutional-2330-2026-05-01-2026-05-10.json',
      'api-valuation-2330-2026-05-01-2026-05-02.json',
    ])
    expect(result.bytesFreed).toBeGreaterThan(0)
    expect(result.failures).toEqual([])
    expect((await readdir(TEST_DIR)).sort()).toEqual([
      'api-margin-2330-2026-06-10-2026-06-17.json',
      'price-2330.json',
    ])
  })

  it('falls back to mtime for corrupt JSON and payloads missing ts', async () => {
    const now = new Date('2026-06-17T12:00:00.000Z')
    const staleMtime = new Date(now.getTime() - FINMIND_SERVER_CACHE_PRUNE_STALE_MS - 60_000)
    const freshMtime = new Date(now.getTime() - 60_000)

    await writeRawCacheFile(
      'api-corrupt-stale-2330-2026-05-01-2026-05-02.json',
      '{ "ts":',
      staleMtime
    )
    await writeRawCacheFile(
      'api-corrupt-fresh-2330-2026-06-16-2026-06-17.json',
      '{ "ts":',
      freshMtime
    )
    await writeCacheFile(
      'api-missing-ts-stale-2330-2026-05-03-2026-05-04.json',
      { payload: { success: true, data: [{ date: '2026-05-04' }] } },
      staleMtime
    )
    await writeCacheFile(
      'api-missing-ts-fresh-2330-2026-06-16-2026-06-17.json',
      { payload: { success: true, data: [{ date: '2026-06-17' }] } },
      freshMtime
    )

    const result = await pruneStaleServerCache(TEST_DIR, { now })

    expect(result.deleted.sort()).toEqual([
      'api-corrupt-stale-2330-2026-05-01-2026-05-02.json',
      'api-missing-ts-stale-2330-2026-05-03-2026-05-04.json',
    ])
    expect(result.failures).toEqual([])
    expect((await readdir(TEST_DIR)).sort()).toEqual([
      'api-corrupt-fresh-2330-2026-06-16-2026-06-17.json',
      'api-missing-ts-fresh-2330-2026-06-16-2026-06-17.json',
    ])
  })

  it('is best-effort when the cache directory is missing', async () => {
    await expect(pruneStaleServerCache(path.join(TEST_DIR, 'missing'))).resolves.toMatchObject({
      deleted: [],
      bytesFreed: 0,
      failures: [],
    })
  })
})
