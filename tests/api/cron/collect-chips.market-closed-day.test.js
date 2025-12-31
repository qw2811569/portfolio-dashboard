// @vitest-environment node

// #1386 · collect-chips writes nothing under a key the calendar proves has no session. The
// real handler, real CAS store and real marker logic run; results are read back from disk.

import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleCollectChips } from '../../../api/cron/collect-chips.js'
import { classifyMarketDate } from '../../../src/lib/twse-holidays.js'

const FOCUS = { me: { version: 1, cards: [], scope: {}, provenance: {} } }
const FLOW = {
  version: 1,
  rows: [{ sectorCode: '24', sector: 'fixture-sector', amt: 1 }],
  provenance: {
    sources: {},
    coverage: { mode: 'full' },
    contributingDates: { actual: [], dropped: [] },
  },
}
let root
let markers

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'chips-market-closed-'))
  markers = new Map()
  vi.stubEnv('CHIPS_SNAPSHOT_DATA_DIR', root)
  vi.stubEnv('STORAGE_PRIMARY_CHIPS_SNAPSHOT', 'local')
  vi.stubEnv('STORAGE_SHADOW_READ_CHIPS_SNAPSHOT', 'false')
  vi.stubEnv('STORAGE_SHADOW_WRITE_CHIPS_SNAPSHOT', 'false')
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', '')
  vi.stubEnv('GCS_BUCKET_PRIVATE', '')
  vi.stubEnv('CRON_SECRET', 'market-closed-secret')
  vi.stubGlobal('fetch', async () => {
    throw new Error('Unexpected external I/O')
  })
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

/** The 22:00 Taipei timer run of `day`, through the HTTP handler. */
async function runCron(day, overrides = {}) {
  vi.setSystemTime(new Date(`${day}T22:00:00+08:00`))
  const work = {
    loadTrackedStocks: vi.fn(async () => ({
      trackedStocks: [{ code: '2330', name: 'fixture-stock' }],
      records: [{ portfolioId: 'me', trackedStocks: [{ code: '2330' }] }],
    })),
    buildRecord: vi.fn(async (code) => ({ code, inst: 1, margin: 1, big: 1, status: 'ok' })),
    computeFocus: vi.fn(async () => FOCUS),
    buildSectorFlow: vi.fn(async () => structuredClone(FLOW)),
    pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
  }
  let status
  let body
  await handleCollectChips(
    { method: 'POST', headers: { authorization: 'Bearer market-closed-secret' } },
    {
      setHeader() {},
      status(code) {
        status = code
        return this
      },
      json(payload) {
        body = JSON.parse(JSON.stringify(payload))
      },
      end() {},
    },
    {
      pauseMs: 0,
      withCronLock: async (_name, _options, fn) => fn(),
      logger: { info() {}, warn() {}, error() {} },
      readLastSuccessImpl: async (job) => markers.get(job) ?? null,
      writeLastSuccessImpl: async (job, _date, payload) => void markers.set(job, payload),
      ...work,
      ...overrides,
    }
  )
  return { status, body, work, files: (await readdir(root)).sort() }
}

const marker = () => markers.get('collect-chips')
const success = (iso) => ({ lastSuccessAt: iso, lastAttemptAt: iso, lastAttemptStatus: 'success' })

describe('a day the calendar proves closed', () => {
  it.each([
    ['2026-12-25(Fri)', 'closed'],
    ['2026-10-09(Fri)', 'closed'],
    ['2026-02-12(Thu)', 'settlement-only'],
    ['2026-02-13(Fri)', 'settlement-only'],
    ['2026-12-26(Sat)', 'closed'],
  ])('%s (%s): no file, no work, HTTP 200 skipped', async (label, calendarStatus) => {
    const day = label.slice(0, 10)
    const { status, body, work, files } = await runCron(day)
    expect(status).toBe(200)
    expect(body).toMatchObject({
      date: day,
      status: 'skipped',
      reason: 'market_closed_day',
      calendarStatus,
    })
    expect(files).toEqual([])
    for (const step of Object.values(work)) expect(step).not.toHaveBeenCalled()
  })

  // 2026-10-01 is past the 20-day retention; the real prune is in place and must not run.
  it('leaves every stored file byte-for-byte alone, expired ones included', async () => {
    const days = ['2026-10-01', '2026-12-24', '2026-12-25']
    const bytes = (day) => `{"date":"${day}","holdings":{},"note":"pre-existing"}\n`
    for (const day of days) await writeFile(path.join(root, `${day}.json`), bytes(day))
    const { body, files } = await runCron('2026-12-25', { pruneSnapshots: undefined })
    expect(body.status).toBe('skipped')
    expect(files).toEqual(days.map((day) => `${day}.json`))
    for (const day of days)
      expect(await readFile(path.join(root, `${day}.json`), 'utf8')).toBe(bytes(day))
  })

  it('judges the same key the writer would use when a date is passed in', async () => {
    const { body, files } = await runCron('2026-12-24', { date: '2026-12-25' })
    expect(body).toMatchObject({ date: '2026-12-25', status: 'skipped' })
    expect(files).toEqual([])
  })

  it('still requires authorization first', async () => {
    vi.stubEnv('CRON_SECRET', 'another-secret')
    expect((await runCron('2026-12-25')).status).toBe(401)
  })
})

describe('days that must keep writing', () => {
  it.each([['2026-12-24(Thu)'], ['2026-12-28(Mon)']])('%s: normal trading day', async (label) => {
    const day = label.slice(0, 10)
    const { status, body, work, files } = await runCron(day)
    expect(status).toBe(200)
    expect(body.status).not.toBe('skipped')
    expect(files).toEqual([`${day}.json`])
    expect(work.computeFocus).toHaveBeenCalledOnce()
    const disk = JSON.parse(await readFile(path.join(root, `${day}.json`), 'utf8'))
    expect(disk).toMatchObject({ date: day, focusSeriesByPortfolio: FOCUS })
    expect(disk.sectorFlow.rows).toHaveLength(1)
    expect(body.calendarUnknownDates).toEqual([])
  })

  // 2099-01-01(Thu) and 2099-01-03(Sat): no annual table, so nothing is proven.
  it.each([['2099-01-01'], ['2099-01-03']])(
    'uncovered year %s writes and keeps the disclosure',
    async (day) => {
      expect(classifyMarketDate(day).status).toBe('unknown')
      const { body, files } = await runCron(day)
      expect(body.status).not.toBe('skipped')
      expect(files).toEqual([`${day}.json`])
      expect(body.calendarUnknownDates).toContain('2099-01-01')
    }
  )
})

describe('the skip and the cron marker', () => {
  it('carries a healthy marker forward', async () => {
    markers.set('collect-chips', success('2026-12-24T14:00:00.000Z'))
    const { body } = await runCron('2026-12-25')
    expect(body.heartbeatCarried).toBe(true)
    expect(marker()).toMatchObject({
      lastSuccessAt: '2026-12-25T14:00:00.000Z',
      lastAttemptStatus: 'success',
    })
  })

  it.each([
    // The last success is recent enough in both, so only the failed status can decide.
    [
      'a failed re-run after a good one',
      {
        lastSuccessAt: '2026-12-24T14:00:00.000Z',
        lastAttemptAt: '2026-12-24T15:00:00.000Z',
        lastAttemptStatus: 'failed',
        error: 'cron degraded',
      },
    ],
    [
      'a run still marked running',
      {
        lastSuccessAt: '2026-12-24T14:00:00.000Z',
        lastAttemptAt: '2026-12-25T13:59:00.000Z',
        lastAttemptStatus: 'running',
      },
    ],
    ['a missed run (2026-12-24 never ran)', success('2026-12-23T14:00:00.000Z')],
    ['an unreadable success time', { lastSuccessAt: 'not-a-time', lastAttemptStatus: 'success' }],
  ])('does not clear %s', async (_label, previous) => {
    markers.set('collect-chips', previous)
    const { status, body } = await runCron('2026-12-25')
    expect([status, body.heartbeatCarried]).toEqual([200, false])
    expect(marker()).toBe(previous)
  })

  it.each([
    ['2026-11-28(Sat) after a Friday that never ran', '2026-11-28', '2026-11-26', false],
    ['2026-11-28(Sat) after a good Friday', '2026-11-28', '2026-11-27', true],
    [
      '2026-02-20(Fri) after a closure whose earlier skips never ran',
      '2026-02-20',
      '2026-02-11',
      true,
    ],
  ])('%s', async (_label, day, lastSuccess, carried) => {
    const previous = success(`${lastSuccess}T14:00:00.000Z`)
    markers.set('collect-chips', previous)
    expect((await runCron(day)).body.heartbeatCarried).toBe(carried)
    if (carried) expect(marker().lastSuccessAt).toBe(`${day}T14:00:00.000Z`)
    else expect(marker()).toBe(previous)
  })

  it('a closed date passed in on an unwritten trading day does not mark that day', async () => {
    const previous = success('2026-12-23T14:00:00.000Z')
    markers.set('collect-chips', previous)
    expect((await runCron('2026-12-24', { date: '2026-12-25' })).body.heartbeatCarried).toBe(false)
    expect(marker()).toBe(previous)
  })

  it('does not invent a success when there has never been one', async () => {
    const { status, body } = await runCron('2026-12-25')
    expect([status, body.heartbeatCarried]).toEqual([200, false])
    expect(marker()).toBeUndefined()
  })

  it('a marker store outage is a failed run, not a quiet skip', async () => {
    const { status, files } = await runCron('2026-12-25', {
      readLastSuccessImpl: async () => {
        throw new Error('marker store down')
      },
    })
    expect(status).toBe(500)
    expect(files).toEqual([])
  })

  it('stays healthy across the 2026 Lunar New Year closure', async () => {
    markers.set('collect-chips', success('2026-02-11T14:00:00.000Z'))
    for (const day of ['12', '13', '16', '17', '18', '19', '20'])
      expect((await runCron(`2026-02-${day}`)).body.heartbeatCarried).toBe(true)
    expect(marker().lastSuccessAt).toBe('2026-02-20T14:00:00.000Z')
    expect((await runCron('2026-02-23')).body.status).not.toBe('skipped')
    expect(marker().lateness.late).toBe(false)
  })
})
