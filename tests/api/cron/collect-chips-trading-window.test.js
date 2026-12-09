// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import handler, { computeTrailingTradingDates } from '../../../api/cron/collect-chips.js'
import { buildSectorFlow } from '../../../api/_lib/chips/sector-flow-builder.js'
import { readChipsSnapshot } from '../../../api/_lib/chips-snapshot-store.js'
import { classifyMarketDate } from '../../../src/lib/twse-holidays.js'

// Use a single-market closure, not the production dual-market rows. Otherwise
// accidentally switching the sector window back to the generic API passes.
vi.mock('../../../src/lib/twse-holidays.js', async (importOriginal) => {
  const actual = await importOriginal()
  const { holidays: TAIWAN_MARKET_HOLIDAYS, ...api } = actual.buildMarketCalendar({
    records: actual.MARKET_CALENDAR_RECORDS,
    closures: [{ date: '2026-10-23', market: 'TWSE', refs: ['fixture'] }],
  })
  return { ...actual, ...api, TAIWAN_MARKET_HOLIDAYS }
})

// Frozen pre-calendar-expansion fixture, independent of runtime calendar and
// producer code. Do not derive expected dates from isTradingDay or the output.
const fixture = JSON.parse(
  readFileSync(new URL('../../../config/market-calendar/2026-compatibility.json', import.meta.url))
)
// 2027-12-31 is transcribed from the official 2027 tables (make-up for Sat 2028-01-01); the frozen
// 2026 fixture stays untouched.
const nonTradingWeekdays = new Set([...fixture.nonTradingWeekdays, '2027-12-31'])
const oracleDates = (end) => {
  const dates = []
  const cursor = new Date(`${end}T00:00:00Z`)
  while (dates.length < 5) {
    const key = cursor.toISOString().slice(0, 10)
    if (![0, 6].includes(cursor.getUTCDay()) && !nonTradingWeekdays.has(key)) dates.unshift(key)
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }
  return dates
}
const STORE_OPTIONS = {
  storagePolicyOverride: { primary: 'local', shadowRead: false, shadowWrite: false },
}
let root

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'chips-trading-window-'))
  vi.stubEnv('CHIPS_SNAPSHOT_DATA_DIR', root)
  vi.stubEnv('STORAGE_PRIMARY_CHIPS_SNAPSHOT', 'local')
  vi.stubEnv('STORAGE_SHADOW_READ_CHIPS_SNAPSHOT', 'false')
  vi.stubEnv('STORAGE_SHADOW_WRITE_CHIPS_SNAPSHOT', 'false')
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', '')
  vi.stubEnv('GCS_BUCKET_PRIVATE', '')
  vi.stubEnv('CRON_SECRET', 'trading-window-fixture-secret')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('Unexpected external I/O')
    })
  )
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

async function run(
  date,
  { empty = false, missingDate = null, failure = false, skipped = false } = {}
) {
  let status
  let body
  const fetchCloses = vi.fn(async (key) =>
    empty || key === missingDate || nonTradingWeekdays.has(key)
      ? new Map()
      : new Map([['2330', 100]])
  )
  const fetchT86 = vi.fn(async () => [{ code: '2330', totalNet: 1_000_000 }])
  await handler(
    { method: 'POST', headers: { authorization: 'Bearer trading-window-fixture-secret' } },
    {
      setHeader() {},
      status(code) {
        status = code
        return this
      },
      json(value) {
        body = JSON.parse(JSON.stringify(value))
      },
      end() {},
    },
    {
      date,
      now: `${date}T08:00:00Z`,
      pauseMs: 0,
      sectorOuterBudgetMs: skipped ? 0 : 300_000,
      withCronLock: async (_name, _options, fn) => fn(),
      logger: { info() {}, warn() {}, error() {} },
      loadTrackedStocks: async () => ({ trackedStocks: [{ code: '2330' }], records: [] }),
      buildRecord: async (code) => ({ code, inst: 1, margin: 1, big: 1, status: 'ok' }),
      pruneSnapshots: async () => ({ deleted: [] }),
      markCronSuccessImpl: async () => {},
      markCronFailureImpl: async () => {},
      buildSectorFlow: async (options) => {
        if (failure) throw new Error('fixture build failure')
        return buildSectorFlow({
          ...options,
          listedCatalog: [{ code: '2330', name: 'fixture-stock', industryCode: '24' }],
          fetchCloses,
          fetchT86,
        })
      },
    }
  )
  // Observe serialized cron response AND persisted bytes through real CAS/store.
  const disk = JSON.parse(await readFile(path.join(root, `${date}.json`), 'utf8'))
  expect(await readChipsSnapshot(date, STORE_OPTIONS)).toEqual(disk)
  expect(status).toBe(200)
  return { body, disk, fetchCloses, fetchT86 }
}

describe('#1338 producer trading window', () => {
  it('the TWSE-only five-day window skips a single-market closure without disclosing it as selected', async () => {
    const expected = ['2026-10-20', '2026-10-21', '2026-10-22', '2026-10-27', '2026-10-28']
    expect(classifyMarketDate('2026-10-23').status).toBe('unknown')
    const { body, disk, fetchCloses, fetchT86 } = await run('2026-10-28')
    expect(fetchCloses.mock.calls.map(([key]) => key)).toEqual(expected)
    expect(fetchT86.mock.calls.map(([key]) => key)).toEqual(expected)
    expect(disk.sectorFlow.window.dates).toEqual(expected)
    expect(body.calendarUnknownDates).toEqual([])
    expect(disk.sectorFlow.provenance.calendarUnknownDates).toEqual([])
  })
  it.each([
    ['2026-09-29(Tue)', ['2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24', '2026-09-29']],
    ['2026-02-23(Mon)', ['2026-02-06', '2026-02-09', '2026-02-10', '2026-02-11', '2026-02-23']],
  ])('excludes canonical closures and fills five dates ending %s', async (label, expected) => {
    const date = label.slice(0, 10)
    expect(oracleDates(date)).toEqual(expected)
    for (const closed of date.startsWith('2026-09')
      ? ['2026-09-25', '2026-09-28']
      : ['2026-02-16', '2026-02-20']) {
      expect(classifyMarketDate(closed).status).toBe('closed')
    }
    if (date.startsWith('2026-02')) {
      expect(classifyMarketDate('2026-02-12').status).toBe('settlement-only')
      expect(classifyMarketDate('2026-02-13').status).toBe('settlement-only')
    }
    const { body, disk, fetchCloses, fetchT86 } = await run(date)
    expect(fetchCloses.mock.calls.map(([key]) => key)).toEqual(expected)
    expect(fetchT86.mock.calls.map(([key]) => key)).toEqual(expected)
    expect(disk.sectorFlow.window).toEqual({
      start: expected[0],
      end: expected[4],
      dates: expected,
      expected: 5,
      actual: 5,
    })
    expect(disk.sectorFlow.provenance.contributingDates).toEqual({
      expected,
      actual: expected,
      dropped: [],
    })
    expect(body.calendarUnknownDates).toEqual([])
    expect(disk.sectorFlow.provenance.calendarUnknownDates).toEqual([])
    expect(body.sectorFlowCoverage).toBe('full')
  })

  // #1386: a run whose own day is proven closed writes nothing, so there is no disk or
  // response left to observe; the window itself is still what #1338 fixed it to be.
  it('excludes a closed end date 2026-09-25(Fri) from its own window', () => {
    const expected = ['2026-09-18', '2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24']
    expect(classifyMarketDate('2026-09-25').status).toBe('closed')
    expect(oracleDates('2026-09-25')).toEqual(expected)
    expect(computeTrailingTradingDates('2026-09-25')).toEqual(expected)
  })

  it.each([
    ['2028-01-07(Fri)', ['2028-01-03', '2028-01-04', '2028-01-05', '2028-01-06', '2028-01-07']],
    ['2028-01-09(Sun)', ['2028-01-03', '2028-01-04', '2028-01-05', '2028-01-06', '2028-01-07']],
    ['2028-01-04(Tue)', ['2028-01-03', '2028-01-04']],
  ])(
    'retains unknown weekday candidates and discloses only selected dates %s',
    async (label, unknown) => {
      const date = label.slice(0, 10)
      const expected = oracleDates(date)
      expect(classifyMarketDate('2028-01-08').status).toBe('unknown')
      for (const key of unknown) expect(classifyMarketDate(key).status).toBe('unknown')
      const { body, disk, fetchCloses } = await run(date)
      expect(fetchCloses.mock.calls.map(([key]) => key)).toEqual(expected)
      expect(disk.sectorFlow.window.dates).toEqual(expected)
      expect(body.calendarUnknownDates).toEqual(unknown)
      expect(disk.sectorFlow.provenance.calendarUnknownDates).toEqual(unknown)
      expect(body.sectorFlowCoverage).toBe('full') // Data coverage and calendar certainty are separate.
    }
  )

  it('missing unknown date remains disclosed even when builder drops it', async () => {
    const expected = oracleDates('2028-01-07')
    const { body, disk } = await run('2028-01-07', { missingDate: '2028-01-05' })
    expect(body.calendarUnknownDates).toEqual(expected)
    expect(disk.sectorFlow.provenance.calendarUnknownDates).toEqual(expected)
    expect(disk.sectorFlow.provenance.contributingDates.dropped).toEqual([
      { date: '2028-01-05', reason: 'missing_close' },
    ])
    expect(body.sectorFlowCoverage).toBe('partial')
  })

  it.each([{ empty: true }, { failure: true }])(
    'discloses selected unknown dates in non-publishing outcome %j',
    async (options) => {
      const { body, disk } = await run('2028-01-07', options)
      expect(body.calendarUnknownDates).toEqual(oracleDates('2028-01-07'))
      expect(disk.sectorFlow).toBeUndefined()
      expect(disk.sectorFlowSource.status).toBe(options.empty ? 'empty' : 'failed')
    }
  )

  it('does not certify calendar knowledge when sector phase is skipped', async () => {
    const { body, disk, fetchCloses } = await run('2028-01-07', { skipped: true })
    expect(body).not.toHaveProperty('calendarUnknownDates')
    expect(fetchCloses).not.toHaveBeenCalled()
    expect(disk.sectorFlowSource.status).toBe('skipped')
  })
})
