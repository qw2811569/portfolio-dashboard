// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, readdir, readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { runCollectChips } from '../../scripts/cron/run-collect-chips.mjs'
import { completeFixture } from '../fixtures/chips-complete-day.js'
import {
  buildTrackedStocksSnapshot,
  writeTrackedStocksSnapshot,
} from '../../api/_lib/tracked-stocks.js'
import { withCronLock } from '../../api/_lib/cron-lock.js'

let root
let dir
let lines
const now = new Date('2026-12-14T22:00:00+08:00')
const buildRecord = vi.fn(async (code, { date }) =>
  completeFixture({ code, inst: 10, margin: 5, big: null }, date)
)
const deps = {
  buildRecord,
  computeFocus: async () => ({}),
  buildSectorFlow: async () => ({ rows: [] }),
}
const run = (args, options = {}) =>
  runCollectChips(args, { now, deps, report: (line) => lines.push(line), ...options })
const day = '2026-11-27'
const single = ['--date', day]
const cli = (...args) =>
  spawnSync(process.execPath, ['scripts/cron/run-collect-chips.mjs', ...args], {
    encoding: 'utf8',
    env: { DEPLOY_ENV_DIR: root, LOAD_LOCAL_DOTENV: '1' },
  })
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'pd-chips-'))
  dir = path.join(root, 'chips-snapshot')
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
  vi.stubEnv('CRON_LOCK_DIR', '')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('offline')
    })
  )
  lines = []
  buildRecord.mockClear()
})
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})
async function seed() {
  await writeTrackedStocksSnapshot(
    'me',
    buildTrackedStocksSnapshot({ portfolioId: 'me', stocks: [{ code: '9999', name: '測試' }], now })
  )
}
it.each(['2026-11-28', '2026-11-29', '2026-09-25'])(
  'closed CLI exits zero without writes on %s',
  async (closed) => {
    const result = cli('--date', closed)
    expect(result.status).toBe(0)
    expect(result.stdout.trim().split('\n')).toHaveLength(1)
    expect(result.stdout).toContain('market closed')
    expect(await readdir(root)).toEqual([])
  }
)
it('validates args and reads the API deployment config before importing the store', async () => {
  expect(cli('--date', '2026-02-30').status).toBe(2)
  expect(cli('--from', day, '--to', '2026-11-26').status).toBe(2)
  expect(cli('--date', day, '--other').status).toBe(2)
  expect(cli(...single).status).toBe(2)
  await writeFile(
    path.join(root, '.env.local'),
    'export PD_STORAGE_LOCAL_ONLY=1 # SSD\nSTORAGE_LOCAL_DATA_DIR=' + root
  )
  const result = cli(...single)
  expect(result.status).toBe(3)
  expect(result.stdout).toContain('unavailable')
  expect(await readdir(root)).not.toContain('chips-snapshot')
})
it('writes once with real tracked input and CAS, then re-runs without fetching or rewriting', async () => {
  await seed()
  expect(await run(single)).toBe(0)
  const file = path.join(dir, day + '.json')
  const first = await readFile(file, 'utf8')
  expect(JSON.parse(first)).toMatchObject({
    date: day,
    focusSeriesByPortfolio: {},
    sectorFlowSource: { requestedTradingDay: day },
  })
  expect(await run(single)).toBe(0)
  expect(await readFile(file, 'utf8')).toBe(first)
  expect(buildRecord).toHaveBeenCalledTimes(1)
  expect(lines[0]).toContain('chips-snapshot/' + day + '.json')
  expect(lines[1]).toContain('already collected')
  expect(lines.join(' ')).not.toContain('9999')
  expect(fetch).not.toHaveBeenCalled()
})
it('includes both bounds, skips weekends and does not prune historical files', async () => {
  await seed()
  expect(await run(['--from', day, '--to', '2026-11-30'])).toBe(0)
  expect((await readdir(dir)).sort()).toEqual([day + '.json', '2026-11-30.json'])
  expect(lines).toHaveLength(4)
})
it('refuses stale own-day data, pre-close and failed storage without creating a false success', async () => {
  await seed()
  expect(await run([], { now: new Date('2026-12-14T16:00:00+08:00') })).toBe(3)
  expect(
    await run(single, {
      deps: {
        ...deps,
        buildRecord: async (code) => completeFixture({ code, inst: 1, margin: 2 }, '2026-11-26'),
      },
    })
  ).toBe(3)
  expect(await readdir(root)).not.toContain('chips-snapshot')
  await mkdir(dir)
  await mkdir(path.join(dir, day + '.json'))
  expect(await run(single)).toBe(4)
})
it('respects a concurrent collector', async () => {
  await withCronLock('collect-chips', {}, async () => expect(await run(single)).toBe(5))
})

it('uses only active SSD portfolios and will not collect a partial registry', async () => {
  await seed()
  await mkdir(path.join(root, 'portfolios'))
  await writeFile(
    path.join(root, 'portfolios', 'active.json'),
    JSON.stringify({ portfolioIds: ['me', 'test-missing'] })
  )
  expect(await run(single)).toBe(3)
  expect(buildRecord).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})

it('preserves previous focus when backfilling a legacy snapshot and focus fails', async () => {
  await seed()
  await mkdir(dir)
  const file = path.join(dir, day + '.json')
  const previous = { me: { asOf: day, cards: [] } }
  await writeFile(
    file,
    JSON.stringify({
      date: day,
      generatedAt: day + 'T14:00:00Z',
      holdings: {},
      focusSeriesByPortfolio: previous,
    })
  )
  expect(
    await run(single, {
      deps: {
        ...deps,
        computeFocus: async () => {
          throw new Error('offline')
        },
      },
    })
  ).toBe(0)
  const written = JSON.parse(await readFile(file, 'utf8'))
  expect(written.focusSeriesByPortfolio).toEqual(previous)
  expect(written.meta.localCollection).toBe('degraded')
})

it('reports storage contention as exit 4 while the collection lock is free', async () => {
  await seed()
  const file = path.join(dir, day + '.json')
  const name = 'storage-' + createHash('sha256').update(file).digest('hex')
  await withCronLock(name, {}, async () => expect(await run(single)).toBe(4))
  expect(lines[0]).toContain('storage or lock failed')
  expect(await readdir(root)).not.toContain('chips-snapshot')
}, 10000)

it('writes failed then success last-success-collect-chips.json on live daily run (2026-12-30), skips marker on holiday (2027-01-01) and backfill', async () => {
  const liveDay = '2026-12-30'
  const liveNow = new Date('2026-12-30T22:00:00+08:00')
  await writeTrackedStocksSnapshot(
    'me',
    buildTrackedStocksSnapshot({
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電' }],
      now: liveNow,
    })
  )

  // Clean single run baseline in an isolated root
  const cleanRoot = await mkdtemp(path.join(os.tmpdir(), 'pd-chips-clean-'))
  try {
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', cleanRoot)
    await writeTrackedStocksSnapshot(
      'me',
      buildTrackedStocksSnapshot({
        portfolioId: 'me',
        stocks: [{ code: '2330', name: '台積電' }],
        now: liveNow,
      })
    )
    expect(
      await runCollectChips([], {
        now: liveNow,
        deps: {
          ...deps,
          buildRecord: async (code, { date }) =>
            completeFixture({ code, inst: 100, margin: 3, big: null }, date),
        },
        report: () => {},
      })
    ).toBe(0)
    const cleanSnapshot = JSON.parse(
      await readFile(path.join(cleanRoot, 'chips-snapshot', `${liveDay}.json`), 'utf8')
    )

    // Real root: attempt 1 upstream fails → exit 3 + failed marker on disk
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
    const failExit = await runCollectChips([], {
      now: liveNow,
      deps: {
        ...deps,
        buildRecord: async () => {
          throw new Error('upstream 503')
        },
      },
      report: () => {},
    })
    expect(failExit).toBe(3)
    const failedMarker = JSON.parse(
      await readFile(path.join(root, 'last-success-collect-chips.json'), 'utf8')
    )
    expect(failedMarker).toMatchObject({
      job: 'collect-chips',
      lastAttemptStatus: 'failed',
      reason: 'upstream_unavailable',
    })
    expect(await readdir(root)).not.toContain('chips-snapshot')

    // Attempt 2 same day succeeds → exit 0 + success marker + same snapshot content
    const retryNow = new Date('2026-12-30T22:15:00+08:00')
    const okExit = await runCollectChips([], {
      now: retryNow,
      deps: {
        ...deps,
        buildRecord: async (code, { date }) =>
          completeFixture({ code, inst: 100, margin: 3, big: null }, date),
      },
      report: () => {},
    })
    expect(okExit).toBe(0)
    const okMarker = JSON.parse(
      await readFile(path.join(root, 'last-success-collect-chips.json'), 'utf8')
    )
    expect(okMarker).toMatchObject({
      job: 'collect-chips',
      lastAttemptStatus: 'success',
      lastSuccessAt: retryNow.toISOString(),
    })
    const retrySnapshot = JSON.parse(
      await readFile(path.join(root, 'chips-snapshot', `${liveDay}.json`), 'utf8')
    )
    expect({
      date: retrySnapshot.date,
      holdings: retrySnapshot.holdings,
      meta: retrySnapshot.meta,
      focusSeriesByPortfolio: retrySnapshot.focusSeriesByPortfolio,
    }).toEqual({
      date: cleanSnapshot.date,
      holdings: cleanSnapshot.holdings,
      meta: cleanSnapshot.meta,
      focusSeriesByPortfolio: cleanSnapshot.focusSeriesByPortfolio,
    })

    // Historical backfill must NOT overwrite today's marker
    expect(
      await runCollectChips(['--date', '2026-12-29'], {
        now: retryNow,
        deps: {
          ...deps,
          buildRecord: async () => {
            throw new Error('historical fail')
          },
        },
        report: () => {},
      })
    ).toBe(3)
    const afterHistMarker = JSON.parse(
      await readFile(path.join(root, 'last-success-collect-chips.json'), 'utf8')
    )
    expect(afterHistMarker.lastAttemptStatus).toBe('success')

    // Holiday 2027-01-01 must exit 0 without turning marker to failed
    const holidayNow = new Date('2027-01-01T22:00:00+08:00')
    expect(
      await runCollectChips([], {
        now: holidayNow,
        deps,
        report: () => {},
      })
    ).toBe(0)
    const afterHolidayMarker = JSON.parse(
      await readFile(path.join(root, 'last-success-collect-chips.json'), 'utf8')
    )
    expect(afterHolidayMarker.lastAttemptStatus).toBe('success')
  } finally {
    await rm(cleanRoot, { recursive: true, force: true })
  }
})

it('PD-102 M4: repairs missing/failed marker on already-collected live rerun without rewriting healthy marker, and records failure on snapshot read error', async () => {
  const liveDay = '2026-12-30'
  const liveNow = new Date('2026-12-30T22:00:00+08:00')
  const retryNow = new Date('2026-12-30T22:15:00+08:00')
  const thirdNow = new Date('2026-12-30T22:30:00+08:00')
  await writeTrackedStocksSnapshot(
    'me',
    buildTrackedStocksSnapshot({
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電' }],
      now: liveNow,
    })
  )

  // 1. Snapshot CAS succeeds, then marker write fails → exit 4, snapshot already on disk, marker missing
  let failMarkerOnce = true
  const { writeLastSuccess } = await import('../../api/_lib/last-success-store.js')
  const markerWrites = vi.fn(async (...args) => {
    if (failMarkerOnce) {
      failMarkerOnce = false
      throw new Error('transient disk error')
    }
    return writeLastSuccess(...args)
  })
  expect(
    await runCollectChips([], {
      now: liveNow,
      deps: {
        ...deps,
        buildRecord: async (code, { date }) =>
          completeFixture({ code, inst: 100, margin: 3, big: null }, date),
        writeLastSuccessImpl: markerWrites,
      },
      report: () => {},
    })
  ).toBe(4)
  // Snapshot was published, and the catch block recorded the failed marker
  expect(await readdir(path.join(root, 'chips-snapshot'))).toContain(`${liveDay}.json`)
  expect(
    JSON.parse(await readFile(path.join(root, 'last-success-collect-chips.json'), 'utf8'))
  ).toMatchObject({
    lastAttemptStatus: 'failed',
    reason: 'storage_or_lock_failed',
  })

  // 2. Rerun takes already-collected path and repairs failed marker → success
  markerWrites.mockClear()
  expect(
    await runCollectChips([], {
      now: retryNow,
      deps: {
        ...deps,
        writeLastSuccessImpl: markerWrites,
      },
      report: () => {},
    })
  ).toBe(0)
  expect(markerWrites).toHaveBeenCalledTimes(1)
  const repairedMarkerRaw = await readFile(
    path.join(root, 'last-success-collect-chips.json'),
    'utf8'
  )
  expect(JSON.parse(repairedMarkerRaw)).toMatchObject({
    lastAttemptStatus: 'success',
    lastSuccessAt: retryNow.toISOString(),
  })

  // 3. Third rerun sees healthy marker for today → does NOT rewrite marker
  markerWrites.mockClear()
  expect(
    await runCollectChips([], {
      now: thirdNow,
      deps: {
        ...deps,
        writeLastSuccessImpl: markerWrites,
      },
      report: () => {},
    })
  ).toBe(0)
  expect(markerWrites).not.toHaveBeenCalled()
  expect(await readFile(path.join(root, 'last-success-collect-chips.json'), 'utf8')).toBe(
    repairedMarkerRaw
  )

  // 4. Corrupt today snapshot read failure inside lock → exit 4 AND writes failed marker
  await writeFile(path.join(root, 'chips-snapshot', `${liveDay}.json`), '{broken-json', 'utf8')
  expect(
    await runCollectChips([], {
      now: thirdNow,
      deps,
      report: () => {},
    })
  ).toBe(4)
  expect(
    JSON.parse(await readFile(path.join(root, 'last-success-collect-chips.json'), 'utf8'))
  ).toMatchObject({
    lastAttemptStatus: 'failed',
    reason: 'storage_or_lock_failed',
  })
})

it('PD-102 T4: live rerun repairs missing marker file when today snapshot is already complete', async () => {
  const liveDay = '2026-12-30'
  const seedNow = new Date('2026-12-31T22:00:00+08:00')
  const retryNow = new Date('2026-12-30T22:15:00+08:00')
  await writeTrackedStocksSnapshot(
    'me',
    buildTrackedStocksSnapshot({
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電' }],
      now: seedNow,
    })
  )

  // Seed a real complete snapshot for 2026-12-30 without writing a marker (historical-date path).
  expect(
    await runCollectChips(['--date', liveDay], {
      now: seedNow,
      deps: {
        ...deps,
        buildRecord: async (code, { date }) =>
          completeFixture({ code, inst: 100, margin: 3, big: null }, date),
      },
      report: () => {},
    })
  ).toBe(0)
  expect(await readdir(root)).not.toContain('last-success-collect-chips.json')

  // Live rerun sees complete today snapshot (must not re-fetch) and repairs missing marker.
  expect(
    await runCollectChips([], {
      now: retryNow,
      deps: {
        ...deps,
        buildRecord: async () => {
          throw new Error('must not re-fetch when today snapshot is already complete')
        },
      },
      report: () => {},
    })
  ).toBe(0)
  expect(
    JSON.parse(await readFile(path.join(root, 'last-success-collect-chips.json'), 'utf8'))
  ).toMatchObject({
    job: 'collect-chips',
    lastAttemptStatus: 'success',
    lastSuccessAt: retryNow.toISOString(),
  })
})

it('PD-102 T4: live rerun repairs stale yesterday success marker when today snapshot is already complete', async () => {
  const liveDay = '2026-12-30'
  const yesterdayNow = new Date('2026-12-29T22:00:00+08:00')
  const seedNow = new Date('2026-12-31T22:00:00+08:00')
  const retryNow = new Date('2026-12-30T22:15:00+08:00')
  const completeBuild = async (code, { date }) =>
    completeFixture({ code, inst: 100, margin: 3, big: null }, date)
  await writeTrackedStocksSnapshot(
    'me',
    buildTrackedStocksSnapshot({
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電' }],
      now: yesterdayNow,
    })
  )

  // Yesterday's live run wrote yesterday's success marker.
  expect(
    await runCollectChips([], {
      now: yesterdayNow,
      deps: { ...deps, buildRecord: completeBuild },
      report: () => {},
    })
  ).toBe(0)
  // Today's complete snapshot is already on disk, while the marker is still yesterday's success.
  expect(
    await runCollectChips(['--date', liveDay], {
      now: seedNow,
      deps: { ...deps, buildRecord: completeBuild },
      report: () => {},
    })
  ).toBe(0)
  expect(
    JSON.parse(await readFile(path.join(root, 'last-success-collect-chips.json'), 'utf8'))
  ).toMatchObject({
    lastAttemptStatus: 'success',
    lastSuccessAt: yesterdayNow.toISOString(),
  })

  // Today's live rerun takes already-collected path and updates marker to today's success.
  expect(
    await runCollectChips([], {
      now: retryNow,
      deps: {
        ...deps,
        buildRecord: async () => {
          throw new Error('must not re-fetch when today snapshot is already complete')
        },
      },
      report: () => {},
    })
  ).toBe(0)
  expect(
    JSON.parse(await readFile(path.join(root, 'last-success-collect-chips.json'), 'utf8'))
  ).toMatchObject({
    job: 'collect-chips',
    lastAttemptStatus: 'success',
    lastSuccessAt: retryNow.toISOString(),
  })
})

it('PD-102 T4: live rerun repairs corrupt lastSuccessAt marker when today snapshot is already complete', async () => {
  const liveDay = '2026-12-30'
  const seedNow = new Date('2026-12-31T22:00:00+08:00')
  const retryNow = new Date('2026-12-30T22:15:00+08:00')
  await writeTrackedStocksSnapshot(
    'me',
    buildTrackedStocksSnapshot({
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電' }],
      now: seedNow,
    })
  )

  expect(
    await runCollectChips(['--date', liveDay], {
      now: seedNow,
      deps: {
        ...deps,
        buildRecord: async (code, { date }) =>
          completeFixture({ code, inst: 100, margin: 3, big: null }, date),
      },
      report: () => {},
    })
  ).toBe(0)
  await writeFile(
    path.join(root, 'last-success-collect-chips.json'),
    JSON.stringify({ lastAttemptStatus: 'success', lastSuccessAt: 'not-a-date' }),
    'utf8'
  )

  // Freeze wall clock to liveDay so formatTaipeiDate's Invalid-Date fallback to new Date()
  // would falsely match liveDay if M2 were reverted.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(retryNow)
  try {
    expect(
      await runCollectChips([], {
        now: retryNow,
        deps: {
          ...deps,
          buildRecord: async () => {
            throw new Error('must not re-fetch when today snapshot is already complete')
          },
        },
        report: () => {},
      })
    ).toBe(0)
  } finally {
    vi.useRealTimers()
  }
  expect(
    JSON.parse(await readFile(path.join(root, 'last-success-collect-chips.json'), 'utf8'))
  ).toMatchObject({
    job: 'collect-chips',
    lastAttemptStatus: 'success',
    lastSuccessAt: retryNow.toISOString(),
  })
})
