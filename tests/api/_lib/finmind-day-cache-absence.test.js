// @ts-check
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  getDayCacheCoverage,
  getDayCachePath,
  readDayCacheRange,
  writeDayCacheRange,
} from '../../../api/_lib/finmind-day-cache.js'

let root = ''
const now = new Date('2026-10-10T06:00:00Z')
const row = (date) => ({ date, code: '2330', close: 100 })
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'day-absence-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
async function seed(date, payload, dataset = 'price') {
  const file = getDayCachePath(root, dataset, '2330', date)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(
    file,
    JSON.stringify({ ts: now.getTime(), dataset, code: '2330', date, ...payload })
  )
}
const read = (startDate, endDate, dataset = 'price') =>
  readDayCacheRange(root, dataset, '2330', { startDate, endDate, now })

describe('#1294 day-cache absence evidence', () => {
  it('rows outside the requested range never reach a closed-only window (empty-chart guard)', () => {
    // 2026-10-03(Sat)–2026-10-04(Sun) are calendar-closed, so coverage alone is complete;
    // the caller's `rows.length === 0` guard is the only thing stopping an empty-chart
    // cache hit, and out-of-range rows must not defeat it.
    const result = getDayCacheCoverage('price', [row('2026-10-02'), row('2026-10-05')], {
      startDate: '2026-10-03',
      endDate: '2026-10-04',
      now,
    })
    expect(result.coverage).toEqual({ has: 2, total: 2 })
    expect(result.missingDays).toEqual([])
    expect(result.rows).toEqual([])
  })

  it.each([{ dataset: 'margin' }, { code: '2317' }, { date: '2026-10-07' }])(
    'cache identity mismatch stays unknown: %j',
    async (identity) => {
      await seed('2026-10-07', { row: row('2026-10-07') })
      await seed('2026-10-08', { row: row('2026-10-08'), ...identity })
      const result = await read('2026-10-07', '2026-10-08')
      expect(result?.coverage).toEqual({ has: 1, total: 2 })
      expect(result?.missingDays).toEqual(['2026-10-08'])
      expect(result?.rows).toEqual([row('2026-10-07')])
    }
  )

  it('range missing a historical trading day stays unknown on disk and on read', async () => {
    const result = await writeDayCacheRange(root, 'price', '2330', {
      startDate: '2026-10-07',
      endDate: '2026-10-08',
      rows: [row('2026-10-07')],
      now,
    })
    expect(result.emptyMarked).toBe(0)
    await expect(
      readFile(getDayCachePath(root, 'price', '2330', '2026-10-08'))
    ).rejects.toMatchObject({ code: 'ENOENT' })
    const resultRead = await read('2026-10-07', '2026-10-08')
    expect(resultRead?.coverage).toEqual({ has: 1, total: 2 })
    expect(resultRead?.missingDays).toEqual(['2026-10-08'])
  })

  it.each(['price', 'institutional', 'margin', 'valuation', 'shareholding'])(
    'writes only real rows, without closed-day markers: %s',
    async (dataset) => {
      const result = await writeDayCacheRange(root, dataset, '2330', {
        startDate: '2026-10-08',
        endDate: '2026-10-09',
        rows: [row('2026-10-08')],
        now,
      })
      expect(result.written).toBe(1)
      expect(result.emptyMarked).toBe(0)
      await expect(
        readFile(getDayCachePath(root, dataset, '2330', '2026-10-09'))
      ).rejects.toMatchObject({ code: 'ENOENT' })
    }
  )

  it.each(['2026-10-08', '2026-10-09'])(
    'later omission cannot overwrite an existing real row: %s',
    async (date) => {
      await seed(date, { row: row(date) })
      const file = getDayCachePath(root, 'price', '2330', date)
      const before = await readFile(file, 'utf8')
      await writeDayCacheRange(root, 'price', '2330', {
        startDate: date,
        endDate: date,
        rows: [],
        now,
      })
      expect(await readFile(file, 'utf8')).toBe(before)
    }
  )

  it.each([undefined, { version: 1, type: 'market-closed', date: '2026-10-08' }, true, []])(
    'legacy or forged evidence cannot confirm a trading-day null: %j',
    async (absenceEvidence) => {
      await seed('2026-10-07', { row: row('2026-10-07') })
      await seed('2026-10-08', { row: null, absenceEvidence })
      const result = await read('2026-10-07', '2026-10-08')
      expect(result?.missingDays).toEqual(['2026-10-08'])
      expect(result?.coverage).toEqual({ has: 1, total: 2 })
    }
  )

  it('revalidates a legacy holiday marker without modifying its bytes', async () => {
    await seed('2026-10-08', { row: row('2026-10-08') })
    await seed('2026-10-09', { row: null })
    const file = getDayCachePath(root, 'price', '2330', '2026-10-09')
    const before = await readFile(file, 'utf8')
    expect((await read('2026-10-08', '2026-10-09'))?.coverage).toEqual({ has: 2, total: 2 })
    expect(await readFile(file, 'utf8')).toBe(before)
  })

  it('uses calendar evidence for a missing holiday file, but keeps an actual holiday row', async () => {
    await seed('2026-10-08', { row: row('2026-10-08') })
    expect((await read('2026-10-08', '2026-10-09'))?.missingDays).toEqual([])
    await seed('2026-10-09', { row: row('2026-10-09') })
    expect((await read('2026-10-08', '2026-10-09'))?.rows).toEqual([
      row('2026-10-08'),
      row('2026-10-09'),
    ])
  })

  it.each(['2025-12-25', '2028-01-03'])(
    'calendar outside covered year remains unknown: %s',
    async (date) => {
      await seed(date, { row: null })
      expect(await read(date, date)).toBeNull()
      const result = await writeDayCacheRange(root, 'price', '2330', {
        startDate: date,
        endDate: date,
        rows: [],
        now: new Date('2029-01-01T06:00:00Z'),
      })
      expect(result.emptyMarked).toBe(0)
    }
  )

  it('very old legacy trading-day markers remain unknown without an age cutoff', async () => {
    await seed('2026-01-06', { row: row('2026-01-06') })
    await seed('2026-01-07', { row: null })
    expect((await read('2026-01-06', '2026-01-07'))?.missingDays).toEqual(['2026-01-07'])
  })

  it.each([
    ['2025-12-26', '2025-12-28'],
    ['2028-01-07', '2028-01-09'],
  ])(
    'canonical weekends outside the holiday table year still avoid refetch: %s..%s',
    async (startDate, endDate) => {
      const laterNow = new Date('2029-01-01T06:00:00Z')
      await seed(startDate, { ts: laterNow.getTime(), row: row(startDate) })
      const result = await readDayCacheRange(root, 'price', '2330', {
        startDate,
        endDate,
        now: laterNow,
      })
      expect(result?.coverage).toEqual({ has: 3, total: 3 })
      expect(result?.missingDays).toEqual([])
    }
  )

  it('a 2027 weekday closure from the official tables is proven absent, not refetched', async () => {
    const laterNow = new Date('2027-06-01T06:00:00Z')
    await seed('2027-01-04', { ts: laterNow.getTime(), row: row('2027-01-04') })
    const result = await readDayCacheRange(root, 'price', '2330', {
      startDate: '2027-01-01',
      endDate: '2027-01-04',
      now: laterNow,
    })
    expect(result?.coverage).toEqual({ has: 4, total: 4 })
    expect(result?.missingDays).toEqual([])
  })

  it('a weekday beyond published holiday evidence remains unknown', async () => {
    const laterNow = new Date('2029-01-01T06:00:00Z')
    await seed('2028-01-10', { ts: laterNow.getTime(), row: row('2028-01-10') })
    const result = await readDayCacheRange(root, 'price', '2330', {
      startDate: '2028-01-07',
      endDate: '2028-01-10',
      now: laterNow,
    })
    expect(result?.coverage).toEqual({ has: 3, total: 4 })
    expect(result?.missingDays).toEqual(['2028-01-07'])
  })

  it('shareholding weekday holiday absence stays unknown; weekend absence is calendar-proven', async () => {
    await seed('2026-10-08', { row: row('2026-10-08') }, 'shareholding')
    expect((await read('2026-10-08', '2026-10-09', 'shareholding'))?.missingDays).toEqual([
      '2026-10-09',
    ])
    const laterNow = new Date('2026-10-12T06:00:00Z')
    const result = await readDayCacheRange(root, 'shareholding', '2330', {
      startDate: '2026-10-08',
      endDate: '2026-10-11',
      now: laterNow,
    })
    expect(result?.missingDays).toEqual(['2026-10-09'])
    expect(result?.coverage).toEqual({ has: 3, total: 4 })
  })

  it('weekly dataset absence is unknown even on a covered holiday', async () => {
    await seed('2026-10-08', { row: row('2026-10-08') }, 'holdingDistribution')
    await seed('2026-10-09', { row: null }, 'holdingDistribution')
    expect((await read('2026-10-08', '2026-10-09', 'holdingDistribution'))?.missingDays).toEqual([
      '2026-10-09',
    ])
    const result = await writeDayCacheRange(root, 'holdingDistribution', '2330', {
      startDate: '2026-10-09',
      endDate: '2026-10-09',
      rows: [],
      now,
    })
    expect(result.emptyMarked).toBe(0)
  })

  it.each(['2026-10-10', '2026-10-11'])(
    'today/future weekend cannot confirm absence: %s',
    async (date) => {
      await seed('2026-10-08', { row: row('2026-10-08') })
      await seed(date, { row: null, absenceEvidence: { version: 1, type: 'market-closed', date } })
      expect((await read('2026-10-08', date))?.missingDays).toContain(date)
      const result = await writeDayCacheRange(root, 'price', '2330', {
        startDate: date,
        endDate: date,
        rows: [],
        now,
      })
      expect(result.emptyMarked).toBe(0)
    }
  )

  it.each([{}, true, ['2026-10-08'], { date: '2026-10-07' }])(
    'malformed cached rows cannot cover a trading day: %j',
    async (badRow) => {
      await seed('2026-10-07', { row: row('2026-10-07') })
      await seed('2026-10-08', { row: badRow })
      expect((await read('2026-10-07', '2026-10-08'))?.missingDays).toEqual(['2026-10-08'])
    }
  )

  it('fully empty trading-day range creates no markers', async () => {
    const result = await writeDayCacheRange(root, 'price', '2330', {
      startDate: '2026-10-07',
      endDate: '2026-10-08',
      rows: [],
      now,
    })
    expect(result.emptyMarked).toBe(0)
    expect(await read('2026-10-07', '2026-10-08')).toBeNull()
  })
})
