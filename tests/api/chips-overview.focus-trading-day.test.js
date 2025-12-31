// @vitest-environment node

// #1386 · The §3 focus card's as-of is a trading day on every read path. The real handler
// and the real local snapshot store run against files on disk; every expected day is a
// literal with its weekday, never derived from the calendar code under test.

import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { completeSnapshot } from '../fixtures/chips-complete-day.js'

vi.mock('../../api/_lib/chips/publication-check.js', async (original) => ({
  ...(await original()),
  readPublicationReadiness: async () => ({ listed: false, otc: false }),
}))
vi.mock('../../api/_lib/chips/retarget-day.js', () => ({
  readRetargetDay: async () => null,
  resetRetargetDaysForTest: () => {},
}))
vi.mock('../../api/_lib/twse-market-data.js', () => ({
  fetchListedStocksCatalog: async () => [],
}))
vi.mock('../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: () => ({ id: 'me', role: 'admin', owner: 'local-dev' }),
  PortfolioAccessError: class extends Error {},
}))

const { default: handler } = await import('../../api/chips-overview.js')
const { classifyMarketDate } = await import('../../src/lib/twse-holidays.js')
const { resetDayBuildAttemptsForTest } = await import('../../api/_lib/chips/holdings-day-reader.js')

let root

beforeEach(async () => {
  resetDayBuildAttemptsForTest()
  root = await mkdtemp(path.join(os.tmpdir(), 'chips-focus-owning-day-'))
  vi.stubEnv('CHIPS_SNAPSHOT_DATA_DIR', root)
  vi.stubEnv('STORAGE_PRIMARY_CHIPS_SNAPSHOT', 'local')
  vi.stubEnv('STORAGE_SHADOW_READ_CHIPS_SNAPSHOT', 'false')
  vi.stubEnv('STORAGE_SHADOW_WRITE_CHIPS_SNAPSHOT', 'false')
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', '')
  vi.stubEnv('GCS_BUCKET_PRIVATE', '')
  vi.stubGlobal('fetch', async () => {
    throw new Error('Unexpected external I/O')
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

const cards = (headline) => ({
  version: 1,
  cards: [{ code: '2330', name: '台積電', headline, body: headline }],
  scope: { type: 'portfolio', portfolioId: 'me', universeCodes: ['2330'] },
  provenance: { coverage: { mode: 'full', scanned: 1, of: 1 } },
})

/** One stored day; `focus` names the portfolio that has cards that day, or null. */
async function seed(date, focus = 'me') {
  await writeFile(
    path.join(root, `${date}.json`),
    JSON.stringify(
      completeSnapshot({
        date,
        generatedAt: `${date}T14:00:00.000Z`,
        holdings: {},
        focusSeriesByPortfolio: focus ? { [focus]: cards(date) } : {},
      })
    )
  )
}

/** A key that lists but cannot be read back: truncated bytes. */
const seedUnreadable = (date) => writeFile(path.join(root, `${date}.json`), '{"date":')

async function request(clock, date) {
  vi.setSystemTime(new Date(clock))
  let status = 200
  let body
  const res = {
    setHeader() {},
    status(code) {
      status = code
      return this
    },
    json(payload) {
      body = JSON.parse(JSON.stringify(payload))
    },
  }
  await handler(
    { method: 'POST', body: { portfolioId: 'me', codes: ['2330'], ...(date ? { date } : {}) } },
    res
  )
  expect(status).toBe(200)
  return { body, focus: body.focusSeries, section: body.meta.sections.focus }
}

const MONDAY_MORNING = '2026-12-28T08:30:00+08:00' // 2026-12-28(Mon), before the 22:00 cron

describe('weekday market holiday 2026-12-25(Fri)', () => {
  it('walk-back: Monday morning shows 2026-12-24(Thu), not the stored holiday', async () => {
    await seed('2026-12-24')
    await seed('2026-12-25')
    const { body, focus, section } = await request(MONDAY_MORNING)
    expect(body.date).toBe('2026-12-28')
    expect(focus).toMatchObject({
      asOf: '2026-12-24',
      isFallback: true,
      cards: [expect.objectContaining({ headline: '2026-12-24' })],
    })
    expect(section).toMatchObject({
      status: 'walkback-resolved',
      resolvedDate: '2026-12-24',
      historyStatus: 'has-history',
    })
  })

  it('exact: an explicit date=2026-12-25 does not serve that day', async () => {
    await seed('2026-12-24')
    await seed('2026-12-25')
    const { body, focus, section } = await request(MONDAY_MORNING, '2026-12-25')
    expect(body.date).toBe('2026-12-25')
    expect(focus).toMatchObject({
      asOf: '2026-12-24',
      cards: [expect.objectContaining({ headline: '2026-12-24' })],
    })
    expect(section).toMatchObject({ resolvedDate: '2026-12-24', historyStatus: 'has-history' })
  })

  it('inventory: beyond 16 days, 2026-10-09(Fri) is skipped for 2026-10-08(Thu)', async () => {
    await seed('2026-10-08')
    await seed('2026-10-09')
    const { focus, section } = await request(MONDAY_MORNING)
    expect(section.scannedDates).toContain('2026-12-12') // the 16-day window ran out first
    expect(focus).toMatchObject({
      asOf: '2026-10-08',
      isFallback: true,
      cards: [expect.objectContaining({ headline: '2026-10-08' })],
    })
    expect(section).toMatchObject({
      status: 'walkback-resolved',
      resolvedDate: '2026-10-08',
      historyStatus: 'has-history',
    })
  })

  it('leaves the stored holiday file byte-for-byte alone', async () => {
    await seed('2026-12-24')
    await seed('2026-12-25')
    const before = await readFile(path.join(root, '2026-12-25.json'), 'utf8')
    await request(MONDAY_MORNING)
    await request(MONDAY_MORNING, '2026-12-25')
    expect(await readFile(path.join(root, '2026-12-25.json'), 'utf8')).toBe(before)
    expect((await readdir(root)).sort()).toEqual(['2026-12-24.json', '2026-12-25.json'])
  })
})

// closed day · the trading day before it · a morning inside the 16-day walk-back · one beyond it
const KINDS = [
  ['weekday holiday', '2026-10-09', '2026-10-08', '2026-10-12', '2026-11-16'],
  ['weekend', '2026-06-14', '2026-06-12', '2026-06-15', '2026-07-13'],
  ['settlement-only', '2026-02-13', '2026-02-11', '2026-02-23', '2026-03-16'],
  // No annual table: 2099-01-02(Fri), 2099-01-03(Sat), 2099-01-05(Mon), 2099-02-02(Mon).
  ['uncovered-year weekend', '2099-01-03', '2099-01-02', '2099-01-05', '2099-02-02'],
]

describe.each(KINDS)('%s %s', (_kind, closed, open, near, far) => {
  const at = (day) => `${day}T08:30:00+08:00`

  it.each([
    ['walk-back', near, undefined],
    ['exact date', near, closed],
    ['inventory', far, undefined],
  ])('%s shows the trading day before it', async (_path, clock, date) => {
    await seed(open)
    await seed(closed)
    const { focus, section } = await request(at(clock), date)
    expect(focus).toMatchObject({
      asOf: open,
      cards: [expect.objectContaining({ headline: open })],
    })
    expect(section).toMatchObject({ resolvedDate: open, historyStatus: 'has-history' })
  })

  it.each([
    ['walk-back', near, undefined],
    ['exact date', near, closed],
    ['inventory', far, undefined],
  ])('%s: an unreadable closed day does not hide it', async (_path, clock, date) => {
    await seed(open)
    await seedUnreadable(closed)
    expect((await request(at(clock), date)).focus.asOf).toBe(open)
  })

  it.each([
    ['walk-back', near, undefined],
    ['exact date', near, closed],
    ['inventory', far, undefined],
  ])('%s: the closed day alone is neither a date nor zero history', async (_path, clock, date) => {
    await seed(closed)
    const { focus, section } = await request(at(clock), date)
    expect(focus).toBeNull()
    expect(section).toMatchObject({ status: 'window-exhausted', historyStatus: 'unknown' })
  })
})

describe('calendar evidence behind the kinds', () => {
  it('a settlement-only run is skipped as a whole', async () => {
    expect(classifyMarketDate('2026-02-12').status).toBe('settlement-only')
    for (const day of ['2026-02-11', '2026-02-12', '2026-02-13']) await seed(day)
    expect((await request('2026-02-23T08:30:00+08:00')).focus.asOf).toBe('2026-02-11')
  })

  // Same meaning as the shared calendar: an uncovered weekday is still a trading day.
  it('an uncovered-year weekday 2099-01-01(Thu) is served, and its read failure stops', async () => {
    expect(classifyMarketDate('2099-01-01').status).toBe('unknown')
    expect(classifyMarketDate('2099-01-03').status).toBe('unknown')
    await seed('2099-01-01')
    expect((await request('2099-01-05T08:30:00+08:00')).focus.asOf).toBe('2099-01-01')
    expect((await request('2099-01-05T08:30:00+08:00', '2099-01-01')).focus.asOf).toBe('2099-01-01')
    expect((await request('2099-02-02T08:30:00+08:00')).focus.asOf).toBe('2099-01-01')
    await seedUnreadable('2099-01-01')
    expect((await request('2099-01-05T08:30:00+08:00')).section).toMatchObject({
      status: 'read-error',
      failedDate: '2099-01-01',
    })
  })
})

describe('normal days are unchanged', () => {
  it('exact day wins and is not a fallback', async () => {
    await seed('2026-12-24')
    await seed('2026-12-28')
    const { focus, section } = await request('2026-12-28T22:30:00+08:00')
    expect(focus).toMatchObject({ asOf: '2026-12-28', isFallback: false })
    expect(section.status).toBe('resolved')
  })

  it('during the holiday itself the default bound is already 2026-12-24(Thu)', async () => {
    await seed('2026-12-24')
    await seed('2026-12-25')
    const { body, focus } = await request('2026-12-26T10:00:00+08:00')
    expect(body.date).toBe('2026-12-24')
    expect(focus).toMatchObject({ asOf: '2026-12-24', isFallback: false })
  })

  it('a trading day without cards walks back to the previous trading day', async () => {
    await seed('2026-12-23')
    await seed('2026-12-24', null)
    expect((await request(MONDAY_MORNING)).focus.asOf).toBe('2026-12-23')
  })
})

describe('read failures', () => {
  it('a trading-day failure stops; an older day is not substituted', async () => {
    await seed('2026-12-23')
    await seedUnreadable('2026-12-24')
    const { focus, section } = await request(MONDAY_MORNING)
    expect(focus).toBeNull()
    expect(section).toMatchObject({
      status: 'read-error',
      historyStatus: 'unknown',
      failedDate: '2026-12-24',
    })
  })

  it('a closed-day failure cannot hide the trading day before it', async () => {
    await seed('2026-12-24')
    await seedUnreadable('2026-12-25')
    expect((await request(MONDAY_MORNING)).focus.asOf).toBe('2026-12-24')
  })

  it('inventory: the same two rules hold past the 16-day window', async () => {
    await seed('2026-10-07')
    await seedUnreadable('2026-10-08')
    expect((await request(MONDAY_MORNING)).section).toMatchObject({
      status: 'read-error',
      historyStatus: 'unknown',
      failedDate: '2026-10-08',
    })
    await rm(path.join(root, '2026-10-08.json'))
    await seedUnreadable('2026-10-09')
    expect((await request(MONDAY_MORNING)).focus.asOf).toBe('2026-10-07')
  })
})

describe('zero history is only claimed when there is none', () => {
  const unresolved = async () => {
    const { focus, section } = await request(MONDAY_MORNING)
    expect(focus).toBeNull()
    expect(section.status).toBe('window-exhausted')
    return section.historyStatus
  }

  it('empty store', async () => {
    expect(await unresolved()).toBe('zero-history')
    expect((await request(MONDAY_MORNING, '2026-12-25')).section.historyStatus).toBe('zero-history')
  })

  it.each([['2026-12-25'], ['2026-10-09']])(
    'the only focus sits on closed day %s: no date, and not zero history',
    async (day) => {
      await seed(day)
      expect(await unresolved()).toBe('unknown')
    }
  )

  it('an unreadable closed day proves nothing', async () => {
    await seedUnreadable('2026-12-25')
    expect(await unresolved()).toBe('unknown')
  })

  it("another portfolio's cards on a closed day are not this portfolio's history", async () => {
    await seed('2026-12-25', 'someone-else')
    await seed('2026-12-24', 'someone-else')
    expect(await unresolved()).toBe('zero-history')
  })
})
