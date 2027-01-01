// @ts-check
/**
 * Wave 6.2.1 — verifies /api/finmind cache_ok=1 routes through the
 * day-cache primitive for row-per-date eligible datasets.
 *
 * Read path: pre-populate per-day files → request multi-day range → assert
 * response served from day-cache (`source: 'day-cache-hit'`).
 *
 * Write path: mock upstream fetch → assert per-day files are written.
 *
 * Fallback: non-eligible datasets (financials / news / risk) still go through
 * the legacy range-cache.
 */
import { afterEach, beforeEach, describe, expect, it as registerTest, vi } from 'vitest'
import { mkdir, rm, writeFile, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { installDayCacheFixture } from '../helpers/day-cache-fixture.mjs'

const { list, get } = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
}))

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobList: list,
  blobGet: get,
}))

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {},
  }
}

// #1349: afterEach cancels seed and drains the entire body before removing
// its per-case root or restoring globals. A failed drain quarantines the scope.
let cacheFixture
function getDayCacheRoot() {
  return path.join(cacheFixture.root, 'day')
}
function getDayCacheFilePath(dataset, code, date) {
  return path.join(getDayCacheRoot(), dataset, code, `${date}.json`)
}
function seedDayCache(dataset, code, dateToRow) {
  return cacheFixture.seedDayCache(dataset, code, dateToRow)
}

describe('api/finmind · day-cache routing (Wave 6.2.1)', () => {
  const originalFetch = global.fetch
  cacheFixture = installDayCacheFixture({
    it: registerTest,
    beforeEach,
    afterEach,
    setup() {
      vi.restoreAllMocks()
      // finmind.js captures FINMIND_CACHE_DIR at module load; each case must
      // import it again after the new root has been installed.
      vi.resetModules()
      list.mockReset()
      get.mockReset()
      process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-05-18T06:00:00.000Z'))
    },
    teardown() {
      vi.useRealTimers()
      global.fetch = originalFetch
    },
  })
  const { it } = cacheFixture

  // #1294: exercise the actual handler and filesystem, including range-cache fallback.
  const absenceRange = { start_date: '2026-05-04', end_date: '2026-05-13' }
  const missingTradingDay = '2026-05-12'
  function absenceRows() {
    return Array.from({ length: 10 }, (_, i) => {
      const date = new Date('2026-05-04T00:00:00Z')
      date.setUTCDate(date.getUTCDate() + i)
      return { date: date.toISOString().slice(0, 10), code: '2330', foreign_buy: 15 }
    }).filter((row) => row.date !== missingTradingDay)
  }
  async function requestAbsenceRange(handler, dataset = 'institutional') {
    const response = createMockResponse()
    await handler(
      { method: 'GET', query: { dataset, code: '2330', ...absenceRange, cache_ok: '1' } },
      response
    )
    return response
  }
  function mockPartialProvider() {
    const providerCalls = []
    global.fetch = vi.fn(async (url) => {
      if (!String(url).includes('finmindtrade.com')) throw new Error('official daily source failed')
      providerCalls.push(String(url))
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 200,
          msg: 'success',
          data: absenceRows().map((row) => ({
            date: row.date,
            stock_id: '2330',
            name: 'Foreign_Investor',
            buy: 15,
            sell: 5,
          })),
        }),
      }
    })
    return providerCalls
  }

  it.each([false, true])(
    '#1294 historical unknown forces refresh at high coverage (legacy null=%s)',
    async (withMarker) => {
      const seeds = Object.fromEntries(absenceRows().map((row) => [row.date, row]))
      if (withMarker) seeds[missingTradingDay] = null
      await seedDayCache('institutional', '2330', seeds)
      const providerCalls = mockPartialProvider()
      const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
      const response = await requestAbsenceRange(handler)
      expect(response.payload?.source).not.toBe('day-cache-hit')
      expect(providerCalls.length).toBeGreaterThan(0)
    }
  )

  it('#1294 partial upstream replay is bounded by exact-range TTL and never writes absence', async () => {
    const providerCalls = mockPartialProvider()
    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const first = await requestAbsenceRange(handler)
    expect(first.statusCode).toBe(200)
    expect(first.payload?.data.length).toBeGreaterThan(0)
    const firstCalls = providerCalls.length
    expect(firstCalls).toBeGreaterThan(0)
    await expect(
      readFile(getDayCacheFilePath('institutional', '2330', missingTradingDay))
    ).rejects.toMatchObject({ code: 'ENOENT' })
    const second = await requestAbsenceRange(handler)
    expect(second.payload?.source).toBe('finmind')
    expect(second.payload?.cacheHit).toBe(true)
    expect(providerCalls.length).toBe(firstCalls)
    // Exact-key replay does not stitch shifted requests into confirmed absence.
    const shifted = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-05',
          end_date: '2026-05-13',
          cache_ok: '1',
        },
      },
      shifted
    )
    expect(shifted.payload?.source).not.toBe('day-cache-hit')
    expect(providerCalls.length).toBeGreaterThan(firstCalls)
    const beforeExpiryCalls = providerCalls.length
    vi.setSystemTime(new Date('2026-05-18T12:00:00.001Z'))
    const expired = await requestAbsenceRange(handler)
    expect(expired.payload?.cacheHit).not.toBe(true)
    expect(providerCalls.length).toBeGreaterThan(beforeExpiryCalls)
    await expect(
      readFile(getDayCacheFilePath('institutional', '2330', missingTradingDay))
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('#1294 swallowed official failure cannot permanently hide a recovered trading day', async () => {
    mockPartialProvider() // Official daily calls fail, FinMind returns an incomplete range.
    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const partial = await requestAbsenceRange(handler)
    expect(partial.statusCode).toBe(200)
    expect(partial.payload?.data.some((row) => row.date === missingTradingDay)).toBe(false)
    await expect(
      readFile(getDayCacheFilePath('institutional', '2330', missingTradingDay))
    ).rejects.toMatchObject({ code: 'ENOENT' })

    vi.setSystemTime(new Date('2026-05-18T12:00:00.001Z')) // Past the exact-range cache's 6h TTL.
    const recoveryCalls = []
    global.fetch = vi.fn(async (url) => {
      if (!String(url).includes('finmindtrade.com')) throw new Error('official still unavailable')
      recoveryCalls.push(String(url))
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 200,
          msg: 'success',
          data: [...absenceRows(), { date: missingTradingDay }].map((row) => ({
            date: row.date,
            stock_id: '2330',
            name: 'Foreign_Investor',
            buy: 15,
            sell: 5,
          })),
        }),
      }
    })
    const recovered = await requestAbsenceRange(handler)
    expect(recoveryCalls.length).toBeGreaterThan(0)
    expect(recovered.payload?.data.some((row) => row.date === missingTradingDay)).toBe(true)
    const dayFile = JSON.parse(
      await readFile(getDayCacheFilePath('institutional', '2330', missingTradingDay), 'utf8')
    )
    expect(dayFile.row.date).toBe(missingTradingDay)
    const replay = await requestAbsenceRange(handler)
    expect(replay.payload?.source).toBe('day-cache-hit')
    expect(replay.payload?.data.some((row) => row.date === missingTradingDay)).toBe(true)
  })

  function calendarFixture(endDate, lookbackDays) {
    const start = new Date(`${endDate}T00:00:00Z`)
    start.setUTCDate(start.getUTCDate() - lookbackDays)
    return Array.from({ length: lookbackDays + 1 }, (_, i) => {
      const date = new Date(start)
      date.setUTCDate(date.getUTCDate() + i)
      return { date: date.toISOString().slice(0, 10), code: '2330', per: 10 }
    })
  }

  // Seeds 1,825 day-cache files for a five-year calendar window. CI runs it in 1.7–2.5 s; on the
  // shared dev VM under load it took 15.5 s (2026-10-11, twice), past the 15 s default, and the
  // afterEach cleanup then raced the still-running writes (ENOTEMPTY). Only this case gets 60 s.
  const FIVE_YEAR_BUDGET_MS = 60_000

  it(
    '#1294 five-year valuation range with an unlisted weekday gap refreshes instead of claiming absence',
    async () => {
      vi.setSystemTime(new Date('2026-10-10T06:00:00Z'))
      // Synthetic calendar rows: this witness does not certify historical TWSE holidays.
      const { isTradingDay } = await import('../../src/lib/market.js')
      expect(isTradingDay('2025-12-24')).toBe(true) // keep this negative control a trading weekday
      const rows = calendarFixture('2026-10-08', 1825).filter((row) => row.date !== '2025-12-24')
      await seedDayCache(
        'valuation',
        '2330',
        Object.fromEntries(rows.map((row) => [row.date, row]))
      )
      const calls = []
      global.fetch = vi.fn(async (url) => {
        if (!String(url).includes('finmindtrade.com')) throw new Error('official unavailable')
        calls.push(String(url))
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: rows.map((row) => ({ date: row.date, stock_id: '2330', PER: 10, PBR: 1 })),
          }),
        }
      })
      const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
      const response = createMockResponse()
      await handler(
        {
          method: 'GET',
          query: {
            dataset: 'valuation',
            code: '2330',
            start_date: rows[0].date,
            end_date: '2026-10-08',
            market: 'listed',
            cache_ok: '1',
          },
        },
        response
      )
      expect(response.statusCode).toBe(200)
      expect(response.payload?.source).not.toBe('day-cache-hit')
      expect(calls.length).toBeGreaterThan(0)
      await expect(
        readFile(getDayCacheFilePath('valuation', '2330', '2025-12-24'))
      ).rejects.toMatchObject({ code: 'ENOENT' })
    },
    FIVE_YEAR_BUDGET_MS
  )

  it('#1327 shareholding unknown only refetches the gap; #900 partial envelope cannot become range hit', async () => {
    vi.setSystemTime(new Date('2026-10-10T06:00:00Z'))
    const rows = calendarFixture('2026-10-08', 90).filter((row) => row.date !== '2026-09-25')
    await seedDayCache(
      'shareholding',
      '2330',
      Object.fromEntries(rows.map((row) => [row.date, { ...row, foreignShareRatio: 20 }]))
    )
    const calls = { official: 0, finmind: 0 }
    global.fetch = vi.fn(async (url) => {
      const address = String(url)
      if (!address.includes('finmindtrade.com')) {
        if (address.includes('MI_QFIIS')) calls.official += 1
        throw new Error('official daily unavailable')
      }
      calls.finmind += 1
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 200,
          msg: 'success',
          data: rows.map((row) => ({
            date: row.date,
            stock_id: '2330',
            ForeignInvestmentSharesRatio: 20,
          })),
        }),
      }
    })
    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const request = async () => {
      const response = createMockResponse()
      await handler(
        {
          method: 'GET',
          query: {
            dataset: 'shareholding',
            code: '2330',
            start_date: rows[0].date,
            end_date: '2026-10-08',
            market: 'listed',
            cache_ok: '1',
          },
        },
        response
      )
      return response
    }
    const first = await request()
    expect(first.statusCode).toBe(200)
    expect(first.payload?.source).not.toBe('day-cache-hit')
    expect(calls.official).toBe(1) // Cached positives survive the unknown holiday gap.
    expect(calls.finmind).toBe(0)
    expect(first.payload?.data).toHaveLength(rows.length)
    expect(first.payload?.source).toBe('shareholding-cache-stitched')
    expect(first.payload?.provenance?.freshness).toBe('fallback')
    const beforeReplay = { ...calls }
    const replay = await request()
    expect(replay.payload?.source).toBe('shareholding-cache-stitched')
    expect(replay.payload?.cacheHit).not.toBe(true)
    expect(calls).toEqual({ official: beforeReplay.official + 1, finmind: 0 })
    await expect(
      readFile(getDayCacheFilePath('shareholding', '2330', '2026-09-25'))
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each([false, true])(
    '#1294 holiday gap costs zero provider calls on repeated reads (legacy null=%s)',
    async (withMarker) => {
      const seeds = { '2026-05-15': { date: '2026-05-15', code: '2330', foreign_buy: 15 } }
      if (withMarker) {
        seeds['2026-05-16'] = null
        seeds['2026-05-17'] = null
      }
      await seedDayCache('institutional', '2330', seeds)
      global.fetch = vi.fn(async () => {
        throw new Error('must not fetch')
      })
      const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
      for (let i = 0; i < 2; i++) {
        const response = createMockResponse()
        await handler(
          {
            method: 'GET',
            query: {
              dataset: 'institutional',
              code: '2330',
              start_date: '2026-05-15',
              end_date: '2026-05-17',
              cache_ok: '1',
            },
          },
          response
        )
        expect(response.payload?.source).toBe('day-cache-hit')
        expect(response.payload?.coverage).toEqual({ has: 3, total: 3 })
      }
      expect(global.fetch).not.toHaveBeenCalled()
    }
  )

  it('#1294 price official end-month slice cannot suppress a cross-month refresh', async () => {
    const providerCalls = []
    const officialCalls = []
    global.fetch = vi.fn(async (url) => {
      const address = String(url)
      if (address.includes('STOCK_DAY')) {
        officialCalls.push(address)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            stat: 'OK',
            data: [['115/05/04', '100', '10000', '100', '100', '100', '100', '0', '1']],
          }),
        }
      }
      if (address.includes('finmindtrade.com')) {
        providerCalls.push(address)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-04', stock_id: '2330', close: 100 }],
          }),
        }
      }
      throw new Error('unexpected provider')
    })
    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const response = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'price',
          code: '2330',
          start_date: '2026-04-27',
          end_date: '2026-05-04',
          cache_ok: '1',
        },
      },
      response
    )
    expect(officialCalls.length).toBeGreaterThan(0)
    expect(providerCalls.length).toBeGreaterThan(0)
    expect(response.payload?.source).toBe('finmind')
  })

  it('#1294 partial price disk cache also cannot suppress FinMind refresh', async () => {
    await mkdir(cacheFixture.root, { recursive: true })
    await writeFile(
      path.join(cacheFixture.root, 'price-2330.json'),
      JSON.stringify(absenceRows().map((row) => ({ date: row.date, close: 100 })))
    )
    const providerCalls = []
    global.fetch = vi.fn(async (url) => {
      if (!String(url).includes('finmindtrade.com')) throw new Error('official unavailable')
      providerCalls.push(String(url))
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 200,
          msg: 'success',
          data: [{ date: '2026-05-13', stock_id: '2330', close: 100 }],
        }),
      }
    })
    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    await requestAbsenceRange(handler, 'price')
    expect(providerCalls.length).toBeGreaterThan(0)
  })

  const octoberTradingDays = [
    '2026-10-01',
    '2026-10-02',
    '2026-10-05',
    '2026-10-06',
    '2026-10-07',
    '2026-10-08',
  ]
  function mockPriceSources(dates) {
    const calls = { official: 0, finmind: 0 }
    global.fetch = vi.fn(async (url) => {
      const address = String(url)
      if (address.includes('STOCK_DAY')) {
        calls.official += 1
        return {
          ok: true,
          status: 200,
          json: async () => ({
            stat: 'OK',
            data: dates.map((date) => [
              `${Number(date.slice(0, 4)) - 1911}/${date.slice(5, 7)}/${date.slice(8, 10)}`,
              '1000',
              '100000',
              '100',
              '101',
              '99',
              '100',
              '0',
              '10',
            ]),
          }),
        }
      }
      if (address.includes('finmindtrade.com')) {
        calls.finmind += 1
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: dates.map((date) => ({ date, stock_id: '2330', close: 100 })),
          }),
        }
      }
      throw new Error(`unexpected provider ${address}`)
    })
    return calls
  }
  async function requestPriceRange(handler, query) {
    const response = createMockResponse()
    await handler(
      { method: 'GET', query: { dataset: 'price', code: '2330', cache_ok: '1', ...query } },
      response
    )
    return response
  }

  const closedTodayMissingCases = [
    { now: '2026-10-09T10:00:00Z', endDate: '2026-10-09', dates: octoberTradingDays },
    {
      now: '2026-10-17T06:00:00Z',
      endDate: '2026-10-17',
      dates: [
        ...octoberTradingDays,
        '2026-10-12',
        '2026-10-13',
        '2026-10-14',
        '2026-10-15',
        '2026-10-16',
      ],
    },
  ].flatMap(({ now, endDate, dates }) =>
    dates.flatMap((missingDate) =>
      [false, true].map((disk) => ({ now, endDate, dates, missingDate, disk }))
    )
  )
  it.each(closedTodayMissingCases)(
    '#1294 closed today $endDate cannot hide missing $missingDate (disk=$disk)',
    async ({ now, endDate, dates, missingDate, disk }) => {
      vi.setSystemTime(new Date(now))
      const partialDates = dates.filter((date) => date !== missingDate)
      if (disk) {
        await mkdir(cacheFixture.root, { recursive: true })
        await writeFile(
          path.join(cacheFixture.root, 'price-2330.json'),
          JSON.stringify(partialDates.map((date) => ({ date, close: 100 })))
        )
      }
      const calls = mockPriceSources(partialDates)
      const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
      const response = await requestPriceRange(handler, {
        start_date: '2026-10-01',
        end_date: endDate,
      })
      expect(response.payload?.source).toBe('finmind')
      expect(calls.finmind).toBeGreaterThan(0)
    }
  )

  it.each([
    ['Saturday explicit today', '2026-10-10T06:00:00Z', '2026-10-10'],
    ['Saturday open end', '2026-10-10T06:00:00Z', undefined],
    ['weekday holiday after publish window', '2026-10-09T10:00:00Z', '2026-10-09'],
    ['trading today complete', '2026-10-08T10:00:00Z', '2026-10-08'],
    ['past range including holiday and weekend', '2026-10-10T06:00:00Z', '2026-10-09'],
  ])('#1294 complete official price range avoids FinMind: %s', async (_, now, endDate) => {
    vi.setSystemTime(new Date(now))
    const calls = mockPriceSources(octoberTradingDays)
    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const query = { start_date: '2026-10-01', ...(endDate ? { end_date: endDate } : {}) }
    const response = await requestPriceRange(handler, query)
    expect(response.statusCode).toBe(200)
    expect(response.payload?.source).toBe('twse-stock-day')
    expect(response.payload?.count).toBe(octoberTradingDays.length)
    expect(calls.official).toBeGreaterThan(0)
    expect(calls.finmind).toBe(0)
  })

  it('#1294 complete price disk range includes calendar gaps without provider calls', async () => {
    await mkdir(cacheFixture.root, { recursive: true })
    await writeFile(
      path.join(cacheFixture.root, 'price-2330.json'),
      JSON.stringify(['2026-05-08', '2026-05-11'].map((date) => ({ date, close: 100 })))
    )
    const calls = mockPriceSources([])
    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const response = await requestPriceRange(handler, {
      start_date: '2026-05-08',
      end_date: '2026-05-11',
    })
    expect(response.payload?.source).toBe('finmind-cache')
    expect(response.payload?.count).toBe(2)
    expect(calls).toEqual({ official: 0, finmind: 0 })
  })

  it('#1294 trading today missing after publish window still refreshes price', async () => {
    vi.setSystemTime(new Date('2026-10-08T10:00:00Z'))
    const calls = mockPriceSources(octoberTradingDays.filter((date) => date !== '2026-10-08'))
    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const response = await requestPriceRange(handler, {
      start_date: '2026-10-01',
      end_date: '2026-10-08',
    })
    expect(response.payload?.source).toBe('finmind')
    expect(calls.finmind).toBeGreaterThan(0)
  })

  it('#1294 future closed price end remains unknown', async () => {
    vi.setSystemTime(new Date('2026-10-10T06:00:00Z'))
    const calls = mockPriceSources(octoberTradingDays)
    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const response = await requestPriceRange(handler, {
      start_date: '2026-10-01',
      end_date: '2026-10-11',
    })
    expect(response.payload?.source).toBe('finmind')
    expect(calls.finmind).toBeGreaterThan(0)
  })

  it('#1294 all-closed price range without rows cannot fabricate a cache hit', async () => {
    const calls = mockPriceSources([])
    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const response = await requestPriceRange(handler, {
      start_date: '2026-05-16',
      end_date: '2026-05-17',
    })
    expect(response.payload?.source).not.toBe('finmind-cache')
    expect(response.payload?.cached).not.toBe(true)
    expect(calls.finmind).toBeGreaterThan(0)
  })

  it('institutional cache_ok=1 serves from day-cache when coverage ≥ 90% (past-only range · pre-publish-window)', async () => {
    // Wave 6.4a R7 (Codex 2026-05-18): the prior version of this test used
    // end_date=2026-05-18 (today TPE), which under R7's new "skip day-cache
    // for ranges ending today" invariant correctly falls through to upstream.
    // Updated to end_date=2026-05-17 (a past trading day) so we still
    // exercise the normal day-cache-hit path for historical ranges.
    await seedDayCache('institutional', '2330', {
      '2026-05-13': { date: '2026-05-13', code: '2330', foreign_buy: 900 },
      '2026-05-14': { date: '2026-05-14', code: '2330', foreign_buy: 1000 },
      '2026-05-15': { date: '2026-05-15', code: '2330', foreign_buy: 1500 },
      '2026-05-16': { date: '2026-05-16', code: '2330', foreign_buy: 1200 },
      '2026-05-17': { date: '2026-05-17', code: '2330', foreign_buy: 1800 },
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-13',
          end_date: '2026-05-17',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).toBe('day-cache-hit')
    expect(res.payload?.cacheHit).toBe(true)
    expect(res.payload?.data).toHaveLength(5)
    expect(res.payload?.coverage).toEqual({ has: 5, total: 5 })
  })

  it('#1294 short publish-window range with only today missing below 90% refreshes', async () => {
    vi.setSystemTime(new Date('2026-05-18T06:00:00.000Z'))
    await seedDayCache('institutional', '2330', {
      '2026-05-14': { date: '2026-05-14', code: '2330', foreign_buy: 1000 },
      '2026-05-15': { date: '2026-05-15', code: '2330', foreign_buy: 1500 },
    })
    // 2026-05-16(Sat) and 2026-05-17(Sun) are calendar absence.
    // Only 2026-05-18(Mon) is missing: 4/5 still fails the preserved 90% threshold.
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 200, msg: 'success', data: [] }),
    }))
    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-14',
          end_date: '2026-05-18',
          cache_ok: '1',
        },
      },
      res
    )
    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).not.toBe('day-cache-hit')
    expect(global.fetch).toHaveBeenCalled()
  })

  it('serves warmed cache when 20/21 days seeded + only today missing inside publish window', async () => {
    // Codex Round 5 (2026-06-15): before today's official row exists, forcing
    // an upstream refresh just cold-fetches the full range and still cannot
    // fill today. A warmed 20/21 range (95.2%) is good enough when the ONLY
    // missing file is today's publish-window slot.
    const seedData = {}
    for (let i = 0; i < 20; i += 1) {
      const day = new Date('2026-04-28T00:00:00Z')
      day.setUTCDate(day.getUTCDate() + i)
      const iso = day.toISOString().slice(0, 10)
      seedData[iso] = { date: iso, code: '2330', foreign_buy: 1000 + i }
    }
    // 2026-04-28 .. 2026-05-17 = 20 past days. Today (2026-05-18) NOT seeded.
    // Coverage = 20/21 = 95.2%, well above 90% threshold.
    await seedDayCache('institutional', '2330', seedData)

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-18', code: '2330', foreign_buy: 999 }],
          }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-04-28',
          end_date: '2026-05-18',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).toBe('day-cache-hit')
    expect(res.payload?.coverage).toEqual({ has: 20, total: 21 })
    expect(res.payload?.missingDays).toEqual(['2026-05-18'])
    expect(res.payload?.data).toHaveLength(20)
    expect(fetchCalls).toBe(0)
  })

  it('SWEEP-45e: h24 ICU midnight keeps midnight IN the publish window (serves warmed cache, no wasteful refetch)', async () => {
    // Route-level h24 regression (Codex 45e review). Mirrors the "warmed 20/21, only today
    // missing, inside publish window → serve" test above, but at TPE MIDNIGHT on the VM's
    // hourCycle-h24 ICU. There TPE 00:07 reads hour "24"; the raw Number("24")*60+7 = 1447
    // falls PAST institutional's 16:30+60 window → isInPublishUncertaintyWindow=false → the
    // 20/21 (today-missing) cache is judged insufficient → forced upstream refetch (quota
    // burn that still can't fill today). normalizeClockHour folds 24→0 (nowMin=7 < 1050) so
    // midnight stays IN the window → the warmed cache is served. Simulate the h24 ICU via a
    // global Intl.DateTimeFormat wrapper that rewrites ONLY the hour part "00"->"24".
    const RealDTF = Intl.DateTimeFormat
    function StubDTF(...args) {
      const inst = new RealDTF(...args)
      const realFTP = inst.formatToParts.bind(inst)
      inst.formatToParts = (date) => {
        const parts = realFTP(date)
        return inst.resolvedOptions().hour !== undefined
          ? parts.map((p) => (p.type === 'hour' && p.value === '00' ? { ...p, value: '24' } : p))
          : parts
      }
      return inst
    }
    StubDTF.prototype = RealDTF.prototype
    Object.setPrototypeOf(StubDTF, RealDTF)
    try {
      vi.stubGlobal('Intl', { ...Intl, DateTimeFormat: StubDTF })
      // UTC 2026-05-17T16:07Z = Asia/Taipei 2026-05-18 (Mon) 00:07 — TPE midnight, a weekday.
      vi.setSystemTime(new Date('2026-05-17T16:07:00.000Z'))

      const seedData = {}
      for (let i = 0; i < 20; i += 1) {
        const day = new Date('2026-04-28T00:00:00Z')
        day.setUTCDate(day.getUTCDate() + i)
        const iso = day.toISOString().slice(0, 10)
        seedData[iso] = { date: iso, code: '2330', foreign_buy: 1000 + i }
      }
      // 2026-04-28 .. 2026-05-17 = 20 past days seeded; today (2026-05-18) NOT seeded.
      await seedDayCache('institutional', '2330', seedData)

      let fetchCalls = 0
      global.fetch = vi.fn(async () => {
        fetchCalls += 1
        return {
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              status: 200,
              msg: 'success',
              data: [{ date: '2026-05-18', code: '2330', foreign_buy: 2222 }],
            }),
        }
      })

      const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
      const res = createMockResponse()
      await handler(
        {
          method: 'GET',
          query: {
            dataset: 'institutional',
            code: '2330',
            start_date: '2026-04-28',
            end_date: '2026-05-18',
            cache_ok: '1',
          },
        },
        res
      )

      expect(res.statusCode).toBe(200)
      // fail-on-old: raw Number("24")=24 → nowMin=1447 → PAST publish window →
      // allowMissingToday=false → 20/21 today-missing cache judged insufficient → forced
      // refetch (source ≠ day-cache-hit, fetchCalls > 0). The 24→0 fold keeps midnight
      // in-window → warmed cache served with no fetch.
      expect(res.payload?.source).toBe('day-cache-hit')
      expect(res.payload?.coverage).toEqual({ has: 20, total: 21 })
      expect(res.payload?.missingDays).toEqual(['2026-05-18'])
      expect(fetchCalls).toBe(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('serves shareholding day-cache for start_date-only open-ended ranges', async () => {
    const seedData = {}
    for (let i = 0; i < 20; i += 1) {
      const day = new Date('2026-04-28T00:00:00Z')
      day.setUTCDate(day.getUTCDate() + i)
      const iso = day.toISOString().slice(0, 10)
      seedData[iso] = { date: iso, code: '2330', foreign_ownership_pct: 74 + i / 10 }
    }
    await seedDayCache('shareholding', '2330', seedData)

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-18', code: '2330', foreign_ownership_pct: 76 }],
          }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'shareholding',
          code: '2330',
          start_date: '2026-04-28',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).toBe('day-cache-hit')
    expect(res.payload?.endDate).toBe('2026-05-18')
    expect(res.payload?.coverage).toEqual({ has: 20, total: 21 })
    expect(res.payload?.missingDays).toEqual(['2026-05-18'])
    expect(res.payload?.data).toHaveLength(20)
    expect(fetchCalls).toBe(0)
  })

  it('reader treats persistent row:null markers for today/future as missing (Codex R5 P1a fix)', async () => {
    // R5 caught: pre-existing row:null markers on disk (from before R3's
    // writer-skip landed) would count toward `has` and not appear in
    // `missingDays`, so the R4 gate's missingDays check never triggered.
    // Live VM was already in this broken state. R5 fix: reader treats
    // null-marker entries with date >= todayTPE as missing.
    //
    // Seed 20 past days + 1 today row:null marker (the pre-R3 state):
    const baseDir = getDayCacheRoot()
    for (let i = 0; i < 20; i += 1) {
      const day = new Date('2026-04-28T00:00:00Z')
      day.setUTCDate(day.getUTCDate() + i)
      const iso = day.toISOString().slice(0, 10)
      const file = getDayCacheFilePath('institutional', '2330', iso)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(
        file,
        JSON.stringify({
          ts: Date.now(),
          dataset: 'institutional',
          code: '2330',
          date: iso,
          row: { date: iso, code: '2330', foreign_buy: 1000 + i },
        })
      )
    }
    // Today (2026-05-18) as persistent null marker.
    const todayFile = getDayCacheFilePath('institutional', '2330', '2026-05-18')
    await mkdir(path.dirname(todayFile), { recursive: true })
    await writeFile(
      todayFile,
      JSON.stringify({
        ts: Date.now(),
        dataset: 'institutional',
        code: '2330',
        date: '2026-05-18',
        row: null,
      })
    )

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-18', code: '2330', foreign_buy: 999 }],
          }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-04-28',
          end_date: '2026-05-18',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    // Persistent null marker for today is treated as missing; Round 5 allows
    // that exact publish-window gap to serve the warmed historical cache.
    expect(res.payload?.source).toBe('day-cache-hit')
    expect(res.payload?.missingDays).toEqual(['2026-05-18'])
    expect(fetchCalls).toBe(0)
  })

  it('skips legacy exact-range server cache when endDate >= todayTPE (Codex R5 P1b fix)', async () => {
    // R5 caught: after day-cache declines, route falls through to legacy
    // server cache which has no publish-window awareness. A pre-existing
    // partial-range payload writes the legacy cache, then `cache_ok=1`
    // returns `cache-ok-server` with `fetchCalls=0`. R5 fix: skip both
    // read and write of legacy cache when endDate falls in publish-window.
    //
    // Seed legacy server cache only (NO day-cache files).
    // Codex R6 caught: original fixture was the raw payload; `readServerCachePayload`
    // expects the wrapper shape `{ ts, payload }`. Test would have passed for
    // the WRONG reason (unreadable fixture → fell through to upstream anyway).
    const baseDir = cacheFixture.root
    const legacyFile = path.join(baseDir, 'api-institutional-2330-2026-04-28-2026-05-18.json')
    await mkdir(baseDir, { recursive: true })
    await writeFile(
      legacyFile,
      JSON.stringify({
        ts: Date.now(),
        payload: {
          success: true,
          dataset: 'institutional',
          code: '2330',
          startDate: '2026-04-28',
          endDate: '2026-05-18',
          count: 1,
          data: [{ date: '2026-04-30', code: '2330', foreign_buy: 100, legacy: true }],
          source: 'finmind',
          fetchedAt: new Date().toISOString(),
          provenance: {
            source: 'finmind',
            fetchedAt: new Date().toISOString(),
            freshness: 'live',
            preliminary: false,
            fallbackReason: null,
          },
          cacheHit: false,
        },
      })
    )

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-18', code: '2330', foreign_buy: 999 }],
          }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-04-28',
          end_date: '2026-05-18',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    // Legacy cache must be skipped (endDate=today) → upstream refresh.
    expect(res.payload?.source).not.toBe('cache-ok-server')
    expect(fetchCalls).toBeGreaterThan(0)
  })

  it('falls through to upstream when day-cache coverage is below threshold', async () => {
    // Only 1 of 10 days cached → coverage 10%, below 90% threshold
    await seedDayCache('institutional', '2330', {
      '2026-05-09': { date: '2026-05-09', code: '2330', foreign_buy: 100 },
    })

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 200,
          msg: 'success',
          data: [
            { date: '2026-05-09', stock_id: '2330', Foreign_Investor: 100 },
            { date: '2026-05-10', stock_id: '2330', Foreign_Investor: 200 },
          ],
        }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-09',
          end_date: '2026-05-18',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).not.toBe('day-cache-hit')
    expect(fetchCalls).toBeGreaterThan(0)
  })

  it('writes day-cache after a cache_ok=1 fall-through sent WITHOUT end_date (write gate uses effectiveEndDate)', async () => {
    // Regression (deep-bug-hunt R3): the day-cache WRITE gate previously tested the raw `endDate`,
    // which is '' for the common `days=N&cache_ok=1` warmer pattern (no explicit end_date). The READ
    // gate and the upstream fetch both use effectiveEndDate (= todayTpe), so rows were fetched from
    // FinMind but ZERO day-cache files were written → every repeat re-hit upstream (quota waste) and
    // the stitcher stayed empty. Empty cache here → falls through to upstream, which returns past-day
    // rows that MUST now be persisted.
    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 200,
          msg: 'success',
          data: [
            { date: '2026-05-11', stock_id: '2330', Foreign_Investor: 100 },
            { date: '2026-05-12', stock_id: '2330', Foreign_Investor: 200 },
            { date: '2026-05-13', stock_id: '2330', Foreign_Investor: 300 },
            { date: '2026-05-14', stock_id: '2330', Foreign_Investor: 400 },
            { date: '2026-05-15', stock_id: '2330', Foreign_Investor: 500 },
          ],
        }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-11',
          // NO end_date — the bug trigger. effectiveEndDate resolves to todayTpe (2026-05-18).
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(fetchCalls).toBeGreaterThan(0) // fell through to upstream

    // Each fetched PAST-day row must now be on disk. readFile throws if the write was skipped
    // (the pre-fix behavior), so these assertions fail without the effectiveEndDate write gate.
    for (const date of ['2026-05-11', '2026-05-12', '2026-05-13', '2026-05-14', '2026-05-15']) {
      const raw = await readFile(getDayCacheFilePath('institutional', '2330', date), 'utf8')
      expect(raw).toContain(date)
    }
  })

  it('non-eligible dataset (financials) skips day-cache routing', async () => {
    // Pre-seed day-cache for financials — should be ignored
    await seedDayCache('financials', '2330', {
      '2026-05-15': { date: '2026-05-15', code: '2330', eps: 5 },
    })

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 200,
          msg: 'success',
          data: [
            {
              date: '2026-03-31',
              stock_id: '2330',
              type: 'EPS',
              value: 8.5,
              origin_name: 'EPS',
            },
          ],
        }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'financials',
          code: '2330',
          start_date: '2026-01-01',
          end_date: '2026-05-18',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    // financials NEVER goes through day-cache regardless of seeded files
    expect(res.payload?.source).not.toBe('day-cache-hit')
  })

  it('successful upstream fetch writes per-day files for eligible datasets', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: 200,
        msg: 'success',
        data: [
          {
            date: '2026-05-15',
            stock_id: '2330',
            Foreign_Investor: 1500,
            name: 'Foreign_Investor',
          },
          {
            date: '2026-05-16',
            stock_id: '2330',
            Foreign_Investor: 1200,
            name: 'Foreign_Investor',
          },
        ],
      }),
    }))

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-15',
          end_date: '2026-05-16',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    // Day-cache files should now exist
    const file15 = getDayCacheFilePath('institutional', '2330', '2026-05-15')
    const file16 = getDayCacheFilePath('institutional', '2330', '2026-05-16')
    const day15 = JSON.parse(await readFile(file15, 'utf8'))
    const day16 = JSON.parse(await readFile(file16, 'utf8'))
    expect(day15.row).toBeDefined()
    expect(day16.row).toBeDefined()
    expect(day15.dataset).toBe('institutional')
    expect(day15.code).toBe('2330')
    expect(day15.date).toBe('2026-05-15')
  })

  it('upstream fetch without end_date DOES write past-day day-cache (write gate uses effectiveEndDate)', async () => {
    // UPDATED (deep-bug-hunt R3): this test previously asserted fileCount===0, characterizing the
    // raw-`endDate` write guard. But Wave 6.2.1's stated intent (commit 67e5ba1c) is to "lazily
    // populate day-cache on successful upstream fetches" so any later overlapping-range request
    // avoids re-hitting FinMind. The raw `endDate` is '' when no end_date is sent — i.e. exactly the
    // open-ended `days=N` requests the feature targets — so the old guard skipped the write for them,
    // burning quota on every repeat while the stitcher stayed empty (the read gate + upstream fetch
    // both already use effectiveEndDate). The gate now uses effectiveEndDate (= todayTpe for eligible
    // datasets); 2026-05-15 is a past day so it IS persisted (skipTodayRowWrite only suppresses today's
    // preliminary row during the publish window).
    const code = `N${randomUUID().replaceAll('-', '').slice(0, 5).toUpperCase()}`
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: 200,
        msg: 'success',
        data: [{ date: '2026-05-15', stock_id: code, Foreign_Investor: 1500 }],
      }),
    }))

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code,
          // no end_date — effectiveEndDate now resolves to todayTpe so the past-day row is written
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    // Concrete assertion: the fetched past-day row IS now persisted to day-cache.
    const stockDir = path.join(getDayCacheRoot(), 'institutional', code)
    const { readdir } = await import('node:fs/promises')
    const entries = await readdir(stockDir)
    const files = entries.filter((f) => f.endsWith('.json'))
    expect(files).toContain('2026-05-15.json')
  })

  it('all-empty-markers does NOT serve as cache hit (falls through)', async () => {
    // Seed day-cache where every day is an empty marker (FinMind returned
    // nothing). Coverage looks complete (has === total) but no rows.
    const dir = path.join(getDayCacheRoot(), 'institutional', '2330')
    await mkdir(dir, { recursive: true })
    for (const date of ['2026-05-14', '2026-05-15', '2026-05-16', '2026-05-17', '2026-05-18']) {
      await writeFile(
        path.join(dir, `${date}.json`),
        JSON.stringify({ ts: Date.now(), dataset: 'institutional', code: '2330', date, row: null }),
        'utf8'
      )
    }

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 200,
          msg: 'success',
          data: [{ date: '2026-05-15', stock_id: '2330', Foreign_Investor: 1500 }],
        }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-14',
          end_date: '2026-05-18',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    // Critical: must NOT report day-cache-hit with empty data
    expect(res.payload?.source).not.toBe('day-cache-hit')
    expect(fetchCalls).toBeGreaterThan(0)
  })

  it('today-inclusive AFTER publishWindowTPE + grace serves from day-cache (Codex R8 P1 quota fix)', async () => {
    // R7 introduced a blanket "today-inclusive → bypass cache" rule that
    // forced ~31-41 FinMind calls per cold dashboard load (P1 quota cost).
    // R8 narrows the bypass: only fires when we're inside the dataset's
    // publish-uncertainty window (before publishWindowTPE + 60min grace,
    // on a TPE weekday). Outside that window, today's cached row is
    // trustworthy and the route serves day-cache-hit.
    //
    // institutional publishWindowTPE = 16:30 TPE. We're freezing time to
    // 14:00 TPE (06:00Z) which is BEFORE publish → bypass. Override to a
    // POST-publish time so this test exercises the trust-cache branch.
    vi.setSystemTime(new Date('2026-05-18T10:00:00.000Z')) // 18:00 TPE, after 16:30+60min=17:30

    await seedDayCache('institutional', '2330', {
      '2026-05-14': { date: '2026-05-14', code: '2330', foreign_buy: 1000 },
      '2026-05-15': { date: '2026-05-15', code: '2330', foreign_buy: 1500 },
      '2026-05-16': { date: '2026-05-16', code: '2330', foreign_buy: 1200 },
      '2026-05-17': { date: '2026-05-17', code: '2330', foreign_buy: 1800 },
      '2026-05-18': { date: '2026-05-18', code: '2330', foreign_buy: 2000 },
    })

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: () => Promise.resolve({ status: 200, msg: 'success', data: [] }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-14',
          end_date: '2026-05-18',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).toBe('day-cache-hit')
    expect(res.payload?.coverage).toEqual({ has: 5, total: 5 })
    expect(fetchCalls).toBe(0)
  })

  it('today-inclusive on weekend serves from cache (Codex R8 P1 · no publish-uncertainty on Sat/Sun)', async () => {
    // R8: weekends in TPE → no publish today → cache trustworthy.
    // 2026-05-16 was a Saturday in TPE. With end_date=2026-05-16 we're
    // today-inclusive but not in publish-uncertainty.
    vi.setSystemTime(new Date('2026-05-16T03:00:00.000Z')) // Sat 11:00 TPE

    await seedDayCache('institutional', '2330', {
      '2026-05-13': { date: '2026-05-13', code: '2330', foreign_buy: 900 },
      '2026-05-14': { date: '2026-05-14', code: '2330', foreign_buy: 1000 },
      '2026-05-15': { date: '2026-05-15', code: '2330', foreign_buy: 1500 },
      '2026-05-16': { date: '2026-05-16', code: '2330', foreign_buy: 0, isWeekend: true },
    })

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: () => Promise.resolve({ status: 200, msg: 'success', data: [] }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-13',
          end_date: '2026-05-16',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.payload?.source).toBe('day-cache-hit')
    expect(fetchCalls).toBe(0)
  })

  it('respects publishWindowTPE.monthDays applicability (Codex R9 fix · revenue dataset)', async () => {
    // R9: revenue dataset has `publishWindowTPE: { hour: 19, minute: 30, monthDays: [10..15] }`.
    // Outside monthDays (e.g., May 18 not in [10..15]), today is NOT publish-uncertain
    // regardless of the clock. Cache should be trusted.
    //
    // Faked time: 2026-05-18 (month-day = 18, NOT in monthDays [10..15]). At 14:00 TPE
    // (06:00Z), the clock IS before 19:30+60min=20:30 → without monthDays check the
    // helper would say uncertain. With R9 monthDays check → not uncertain → trust cache.
    //
    // Note: revenue isn't in DAY_CACHE_ELIGIBLE_DATASETS so it uses legacy cache path.
    // But this test verifies the helper boolean correctness via the route's
    // legacy-cache-skip gate. We seed a legacy cache for revenue with endDate=today
    // and assert it IS served (proving the helper said "not uncertain").
    const baseDir = cacheFixture.root
    const legacyFile = path.join(baseDir, 'api-revenue-2330-2026-04-01-2026-05-18.json')
    await mkdir(baseDir, { recursive: true })
    await writeFile(
      legacyFile,
      JSON.stringify({
        ts: Date.now(),
        payload: {
          success: true,
          dataset: 'revenue',
          code: '2330',
          startDate: '2026-04-01',
          endDate: '2026-05-18',
          count: 1,
          data: [{ revenue_year: 2026, revenue_month: 4, revenue: 100000 }],
          source: 'finmind',
          fetchedAt: new Date().toISOString(),
          provenance: {
            source: 'finmind',
            fetchedAt: new Date().toISOString(),
            freshness: 'live',
            preliminary: false,
            fallbackReason: null,
          },
        },
      })
    )

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: () => Promise.resolve({ status: 200, msg: 'success', data: [] }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'revenue',
          code: '2330',
          start_date: '2026-04-01',
          end_date: '2026-05-18',
          cache_ok: '1',
        },
      },
      res
    )

    // 2026-05-18 is NOT in revenue's monthDays [10..15] → cache trusted → served from legacy.
    expect(res.payload?.source).toBe('finmind')
    expect(res.payload?.cacheHit).toBe(true)
    expect(fetchCalls).toBe(0)
  })

  it('malformed range (start > end) returns 400 (Codex R8 P3 fix)', async () => {
    global.fetch = vi.fn()
    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-18',
          end_date: '2026-05-13',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(400)
    expect(res.payload?.success).toBe(false)
    expect(res.payload?.error).toMatch(/start_date must be on or before end_date/)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('days=N price (no end_date) is treated as today-ending and bypasses cache (Codex R7 P1 fix)', async () => {
    // R7 caught: `days=N` requests leave `endDate=''` in query, so the raw
    // endDate check `endDate >= todayTpe` was false, bypassing the
    // publish-window guard. Real production callers (e.g.
    // useTaiexProxyTodayPct.js:64) hit this with `dataset=price&days=7&cache_ok=1`.
    // Fix: derive `effectiveEndDate = endDate || todayTpe` when daysRequested > 1.
    //
    // Seed price disk-cache with stale row.
    const baseDir = cacheFixture.root
    const priceCacheFile = path.join(baseDir, 'price-2330.json')
    await mkdir(baseDir, { recursive: true })
    await writeFile(
      priceCacheFile,
      JSON.stringify([{ date: '2026-05-17', code: '2330', close: 600, stale: true }])
    )

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-18', code: '2330', close: 610 }],
          }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'price',
          code: '2330',
          days: '7',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    // days=N with no end_date must NOT serve stale disk cache. effectiveEndDate=today.
    expect(res.payload?.source).not.toBe('finmind-cache')
    expect(res.payload?.source).not.toBe('twse-stock-day')
    expect(fetchCalls).toBeGreaterThan(0)
  })

  it('full day-cache with today row STILL bypasses inside publish window (preliminary-row hazard)', async () => {
    // R7 caught: when today's row IS in day-cache (e.g., from a preliminary
    // upstream response written earlier), `missingDays=[]` and the R5 gate
    // accepted it as covered → `day-cache-hit`. The row may be preliminary
    // or stale. Round 5 only allows the publish-window fast path when today is
    // missing; a cached today row still forces upstream.
    //
    // Seed a complete day-cache including a row for today.
    await seedDayCache('institutional', '2330', {
      '2026-05-15': { date: '2026-05-15', code: '2330', foreign_buy: 1500, preliminary: false },
      '2026-05-16': { date: '2026-05-16', code: '2330', foreign_buy: 1200, preliminary: false },
      '2026-05-17': { date: '2026-05-17', code: '2330', foreign_buy: 1800, preliminary: false },
      '2026-05-18': { date: '2026-05-18', code: '2330', foreign_buy: 999, preliminary: true },
    })

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-18', code: '2330', foreign_buy: 2000, preliminary: false }],
          }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-15',
          end_date: '2026-05-18',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).not.toBe('day-cache-hit')
    expect(fetchCalls).toBeGreaterThan(0)
  })

  it('catch-fallback for price skips stale disk-cache when endDate >= todayTPE (Codex R7 P1 fix · R8 test tightening)', async () => {
    // R7 caught: the degraded catch block for `dataset === 'price'` has its
    // own price-${code}.json fallback that wasn't gated by isInPublishWindow.
    // R8 (Codex 2026-05-18) tightened this test: cache_ok='1', text() mock,
    // fetchCalls > 0 assertion. Needs publish-uncertainty (pre-publish time)
    // to force cache bypass → upstream → catch. Faking only Date so the
    // retry sleep() inside queryFinMindDatasetWithRetry still uses real
    // setTimeout and doesn't hang.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-05-18T05:00:00.000Z')) // 13:00 TPE, before price publish 15:30
    const baseDir = cacheFixture.root
    const priceCacheFile = path.join(baseDir, 'price-2330.json')
    await mkdir(baseDir, { recursive: true })
    await writeFile(
      priceCacheFile,
      JSON.stringify([{ date: '2026-05-17', code: '2330', close: 600, stale: true }])
    )
    list.mockResolvedValue({ blobs: [], cursor: null })

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: false,
        status: 503,
        text: async () => '{"status":503,"msg":"Service unavailable"}',
        json: () => Promise.resolve({ status: 503, msg: 'Service unavailable' }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'price',
          code: '2330',
          start_date: '2026-05-15',
          end_date: '2026-05-18',
          cache_ok: '1',
        },
      },
      res
    )

    expect(fetchCalls).toBeGreaterThan(0)
    expect(res.payload?.source).not.toBe('finmind-cache')
    expect(res.payload?.source).not.toBe('twse-stock-day')
  })

  it('price degraded catch rescues OTC rows from TPEx stock-day when FinMind is down', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-05-18T06:00:00.000Z'))
    list.mockResolvedValue({ blobs: [], cursor: null })

    const urls = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('api.finmindtrade.com')) {
        return {
          ok: false,
          status: 503,
          text: async () => '{"status":503,"msg":"Service unavailable"}',
        }
      }
      if (url.includes('tpex.org.tw')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            stat: 'ok',
            tables: [
              {
                fields: [
                  '日 期',
                  '成交張數',
                  '成交仟元',
                  '開盤',
                  '最高',
                  '最低',
                  '收盤',
                  '漲跌',
                  '筆數',
                ],
                data: [
                  [
                    '115/05/15',
                    '12,345',
                    '1,851,750',
                    '149.50',
                    '153.00',
                    '148.00',
                    '150.00',
                    '1.50',
                    '8,765',
                  ],
                ],
              },
            ],
          }),
        }
      }
      throw new Error(`unexpected fetch: ${url}`)
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'price',
          code: '5483',
          start_date: '2026-05-15',
          end_date: '2026-05-15',
          instrument_type: '上櫃',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).toBe('tpex-stock-day')
    expect(res.payload?.degraded).toBe(true)
    expect(res.payload?.data?.[0]).toMatchObject({
      date: '2026-05-15',
      code: '5483',
      close: 150,
    })
    expect(res.payload?.data?.[0]).not.toHaveProperty('open')
    expect(res.payload?.data?.[0]).not.toHaveProperty('high')
    expect(res.payload?.data?.[0]).not.toHaveProperty('low')
    expect(res.payload?.data?.[0]).not.toHaveProperty('spread')
    expect(res.payload?.data?.[0]).not.toHaveProperty('volume')
    expect(urls.some((url) => url.includes('api.finmindtrade.com'))).toBe(true)
    expect(urls.some((url) => url.includes('tpex.org.tw'))).toBe(true)
    expect(urls.some((url) => url.includes('twse.com.tw'))).toBe(false)
  })

  it('price degraded TPEx rescue uses row fields metadata and still returns close-only rows', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-05-18T06:00:00.000Z'))
    list.mockResolvedValue({ blobs: [], cursor: null })

    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('api.finmindtrade.com')) {
        return {
          ok: false,
          status: 503,
          text: async () => '{"status":503,"msg":"Service unavailable"}',
        }
      }
      if (url.includes('tpex.org.tw')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            stat: 'ok',
            tables: [
              {
                fields: ['日 期', '收盤', '成交張數', '成交仟元'],
                data: [['115/05/15', '151.50', '12,345', '1,851,750']],
              },
            ],
          }),
        }
      }
      throw new Error(`unexpected fetch: ${url}`)
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'price',
          code: '5483',
          start_date: '2026-05-15',
          end_date: '2026-05-15',
          market: 'otc',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).toBe('tpex-stock-day')
    expect(res.payload?.data).toEqual([{ date: '2026-05-15', code: '5483', close: 151.5 }])
  })

  it('price degraded TPEx rescue fails CLOSED when the 收盤 label is absent (no positional guess)', async () => {
    // deep-scan R4: if TPEx omits/renames the 收盤 column, the rescue must NOT positionally
    // guess an index (a reorder would surface a wrong price). The close fallback is -1, so the
    // row is dropped → no tpex-stock-day row with a bogus close. Here index 6 holds 漲跌 '+2.5';
    // a positional guess would wrongly emit close 2.5.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-05-18T06:00:00.000Z'))
    list.mockResolvedValue({ blobs: [], cursor: null })

    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('api.finmindtrade.com')) {
        return { ok: false, status: 503, text: async () => '{"status":503,"msg":"down"}' }
      }
      if (url.includes('tpex.org.tw')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            stat: 'ok',
            tables: [
              {
                fields: ['日 期', '開盤', '最高', '最低', '成交張數', '成交仟元', '漲跌'],
                data: [['115/05/15', '150', '152', '149', '12,345', '1,851,750', '+2.5']],
              },
            ],
          }),
        }
      }
      throw new Error(`unexpected fetch: ${url}`)
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'price',
          code: '5483',
          start_date: '2026-05-15',
          end_date: '2026-05-15',
          market: 'otc',
        },
      },
      res
    )

    // No row should carry the positionally-guessed close (2.5). The fail-closed drop means
    // TPEx yields no usable rows, so this is not served as a tpex-stock-day price.
    const rows = Array.isArray(res.payload?.data) ? res.payload.data : []
    expect(rows.some((r) => Number(r?.close) === 2.5)).toBe(false)
    expect(res.payload?.source).not.toBe('tpex-stock-day')
  })

  it('price degraded auto market tries TWSE STOCK_DAY before TPEx stock-day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-05-18T06:00:00.000Z'))
    list.mockResolvedValue({ blobs: [], cursor: null })

    const urls = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('api.finmindtrade.com')) {
        return {
          ok: false,
          status: 503,
          text: async () => '{"status":503,"msg":"Service unavailable"}',
        }
      }
      if (url.includes('twse.com.tw')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ stat: 'OK', data: [] }),
        }
      }
      if (url.includes('tpex.org.tw')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            stat: 'ok',
            tables: [
              {
                fields: [
                  '日 期',
                  '成交張數',
                  '成交仟元',
                  '開盤',
                  '最高',
                  '最低',
                  '收盤',
                  '漲跌',
                  '筆數',
                ],
                data: [
                  [
                    '115/05/15',
                    '12,345',
                    '1,851,750',
                    '149.50',
                    '153.00',
                    '148.00',
                    '150.00',
                    '1.50',
                    '8,765',
                  ],
                ],
              },
            ],
          }),
        }
      }
      throw new Error(`unexpected fetch: ${url}`)
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'price',
          code: '5483',
          start_date: '2026-05-15',
          end_date: '2026-05-15',
        },
      },
      res
    )

    const twseIndex = urls.findIndex((url) => url.includes('twse.com.tw'))
    const tpexIndex = urls.findIndex((url) => url.includes('tpex.org.tw'))
    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).toBe('tpex-stock-day')
    expect(res.payload?.data).toEqual([{ date: '2026-05-15', code: '5483', close: 150 }])
    expect(twseIndex).toBeGreaterThan(-1)
    expect(tpexIndex).toBeGreaterThan(twseIndex)
  })

  it('price cache_ok OTC TPEx failure gracefully falls through to live FinMind', async () => {
    const urls = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('tpex.org.tw')) {
        return {
          ok: false,
          status: 503,
          json: async () => ({ stat: 'service unavailable' }),
        }
      }
      if (url.includes('api.finmindtrade.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [
              {
                date: '2026-05-15',
                stock_id: '5483',
                open: 148,
                max: 151,
                min: 147,
                close: 149,
                Trading_Volume: 1000,
              },
            ],
          }),
        }
      }
      throw new Error(`unexpected fetch: ${url}`)
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'price',
          code: '5483',
          start_date: '2026-05-15',
          end_date: '2026-05-15',
          cache_ok: '1',
          market: 'otc',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).toBe('finmind')
    expect(res.payload?.degraded).not.toBe(true)
    expect(res.payload?.data?.[0]).toMatchObject({
      date: '2026-05-15',
      code: '5483',
      close: 149,
    })
    expect(urls.some((url) => url.includes('tpex.org.tw'))).toBe(true)
    expect(urls.some((url) => url.includes('api.finmindtrade.com'))).toBe(true)
  })

  it('price cache_ok listed fallback still uses TWSE STOCK_DAY and does not call TPEx', async () => {
    const urls = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('twse.com.tw')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            stat: 'OK',
            data: [
              [
                '115/05/15',
                '31,000,000',
                '29,760,000,000',
                '950.00',
                '968.00',
                '948.00',
                '960.00',
                '10.00',
                '42,000',
              ],
            ],
          }),
        }
      }
      throw new Error(`unexpected fetch: ${url}`)
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'price',
          code: '2330',
          start_date: '2026-05-15',
          end_date: '2026-05-15',
          cache_ok: '1',
          instrument_type: '上市',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).toBe('twse-stock-day')
    expect(res.payload?.data?.[0]).toMatchObject({
      date: '2026-05-15',
      code: '2330',
      close: 960,
    })
    expect(urls.some((url) => url.includes('twse.com.tw'))).toBe(true)
    expect(urls.some((url) => url.includes('tpex.org.tw'))).toBe(false)
    expect(urls.some((url) => url.includes('api.finmindtrade.com'))).toBe(false)
  })

  it('price cache_ok explicit listed market is not overridden by OTC instrument type', async () => {
    const urls = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('twse.com.tw')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            stat: 'OK',
            data: [
              [
                '115/05/15',
                '31,000,000',
                '29,760,000,000',
                '950.00',
                '968.00',
                '948.00',
                '960.00',
                '10.00',
                '42,000',
              ],
            ],
          }),
        }
      }
      throw new Error(`unexpected fetch: ${url}`)
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'price',
          code: '5483',
          start_date: '2026-05-15',
          end_date: '2026-05-15',
          cache_ok: '1',
          market: 'listed',
          instrument_type: '上櫃',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).toBe('twse-stock-day')
    expect(res.payload?.data?.[0]).toMatchObject({
      date: '2026-05-15',
      code: '5483',
      close: 960,
      volume: 31000000,
    })
    expect(urls.some((url) => url.includes('twse.com.tw'))).toBe(true)
    expect(urls.some((url) => url.includes('tpex.org.tw'))).toBe(false)
    expect(urls.some((url) => url.includes('api.finmindtrade.com'))).toBe(false)
  })

  it('skips price disk-cache + TWSE STOCK_DAY fallback when endDate >= todayTPE (Codex R6 P1 fix)', async () => {
    // R6 caught: priceCacheOk path (readPriceCacheRows + fetchTwseStockDayPriceRows)
    // runs AFTER the day-cache + legacy guards and has NO publish-window
    // awareness. Returns partial cached / TWSE rows without today's row and
    // reports as success. Fix: skip the priceCacheOk path entirely when
    // endDate is in the publish-uncertainty window.
    //
    // Seed price disk-cache with stale row from yesterday (no day-cache files).
    const baseDir = cacheFixture.root
    const priceCacheFile = path.join(baseDir, 'price-2330.json')
    await mkdir(baseDir, { recursive: true })
    await writeFile(
      priceCacheFile,
      JSON.stringify([{ date: '2026-05-17', code: '2330', close: 600, priceCacheStale: true }])
    )

    let fetchCalls = 0
    global.fetch = vi.fn(async () => {
      fetchCalls += 1
      return {
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-18', code: '2330', close: 610 }],
          }),
      }
    })

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'price',
          code: '2330',
          start_date: '2026-05-15',
          end_date: '2026-05-18',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    // Must NOT serve from stale price disk cache (endDate=today).
    expect(res.payload?.source).not.toBe('finmind-cache')
    expect(res.payload?.source).not.toBe('twse-stock-day')
    expect(fetchCalls).toBeGreaterThan(0)
  })

  it('day-cache miss falls through to legacy range-cache (range fully in the past · pre-publish-window)', async () => {
    // Wave 6.4a R5 (2026-05-18): legacy range-cache is skipped when endDate
    // falls inside the publish-uncertainty window (>= todayTPE). So this
    // test uses end_date=2026-05-16 (a past weekend day) to exercise the
    // pre-R5 legacy-cache fallthrough behavior that's still valid for
    // historical ranges.
    const legacyPath = path.join(
      cacheFixture.root,
      'api-institutional-2330-2026-05-13-2026-05-16.json'
    )
    await mkdir(path.dirname(legacyPath), { recursive: true })
    await writeFile(
      legacyPath,
      JSON.stringify({
        ts: Date.now(),
        payload: {
          success: true,
          dataset: 'institutional',
          code: '2330',
          startDate: '2026-05-13',
          endDate: '2026-05-16',
          count: 1,
          data: [{ date: '2026-05-13', stock_id: '2330', legacy: true }],
          source: 'finmind',
          fetchedAt: new Date().toISOString(),
          provenance: {
            source: 'finmind',
            fetchedAt: new Date().toISOString(),
            freshness: 'live',
            preliminary: false,
            fallbackReason: null,
          },
        },
      }),
      'utf8'
    )

    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-13',
          end_date: '2026-05-16',
          cache_ok: '1',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload?.source).toBe('finmind')
    expect(res.payload?.cacheHit).toBe(true)
    expect(res.payload?.data?.[0]?.legacy).toBe(true)
  })

  // #1327 integration: the deployed handler (withApiAuth + shareholding coalescer), the real
  // filesystem and the real calendar must answer complete cross-year 52-week / 5-year windows from
  // day-cache with zero provider traffic. Expected values never come from the code under test:
  // weekends are arithmetic, and weekday non-trading days are every TWSE row dated
  // 2021-10-09..2026-10-09 in config/market-calendar/raw/twse-YYYY.body, classified by hand from
  // its 名稱／說明. Settlement-only days count as non-trading for price and valuation. Shareholding
  // is out of scope: its weekday holidays stay unknown (api/_lib/finmind-day-cache.js).
  describe('#1327 integration: cross-year long windows', () => {
    const OFFICIAL_WEEKDAY_NON_TRADING = [
      ['2021-10-11', 'twse-2021#row=25'],
      ['2021-12-31', 'twse-2021#row=26'],
      ['2022-01-27', 'twse-2022#row=3'], // settlement-only
      ['2022-01-28', 'twse-2022#row=4'], // settlement-only
      ['2022-01-31', 'twse-2022#row=5'],
      ['2022-02-01', 'twse-2022#row=6'],
      ['2022-02-02', 'twse-2022#row=7'],
      ['2022-02-03', 'twse-2022#row=8'],
      ['2022-02-04', 'twse-2022#row=9'],
      ['2022-02-28', 'twse-2022#row=11'],
      ['2022-04-04', 'twse-2022#row=12'],
      ['2022-04-05', 'twse-2022#row=13'],
      ['2022-05-02', 'twse-2022#row=15'],
      ['2022-06-03', 'twse-2022#row=16'],
      ['2022-09-09', 'twse-2022#row=17'],
      ['2022-10-10', 'twse-2022#row=19'],
      ['2023-01-02', 'twse-2023#row=1'],
      ['2023-01-18', 'twse-2023#row=4'], // settlement-only
      ['2023-01-19', 'twse-2023#row=5'], // settlement-only
      ['2023-01-20', 'twse-2023#row=6'],
      ['2023-01-23', 'twse-2023#row=9'],
      ['2023-01-24', 'twse-2023#row=10'],
      ['2023-01-25', 'twse-2023#row=11'],
      ['2023-01-26', 'twse-2023#row=12'],
      ['2023-01-27', 'twse-2023#row=13'],
      ['2023-02-27', 'twse-2023#row=15'],
      ['2023-02-28', 'twse-2023#row=16'],
      ['2023-04-03', 'twse-2023#row=17'],
      ['2023-04-04', 'twse-2023#row=18'],
      ['2023-04-05', 'twse-2023#row=19'],
      ['2023-05-01', 'twse-2023#row=20'],
      ['2023-06-22', 'twse-2023#row=21'],
      ['2023-06-23', 'twse-2023#row=22'],
      ['2023-09-29', 'twse-2023#row=23'],
      ['2023-10-09', 'twse-2023#row=24'],
      ['2023-10-10', 'twse-2023#row=25'],
      ['2024-01-01', 'twse-2024#row=0'],
      ['2024-02-06', 'twse-2024#row=3'], // settlement-only
      ['2024-02-07', 'twse-2024#row=4'], // settlement-only
      ['2024-02-08', 'twse-2024#row=5'],
      ['2024-02-09', 'twse-2024#row=6'],
      ['2024-02-12', 'twse-2024#row=9'],
      ['2024-02-13', 'twse-2024#row=10'],
      ['2024-02-14', 'twse-2024#row=11'],
      ['2024-02-28', 'twse-2024#row=13'],
      ['2024-04-04', 'twse-2024#row=14'],
      ['2024-04-05', 'twse-2024#row=15'],
      ['2024-05-01', 'twse-2024#row=16'],
      ['2024-06-10', 'twse-2024#row=17'],
      ['2024-09-17', 'twse-2024#row=18'],
      ['2024-10-10', 'twse-2024#row=19'],
      ['2025-01-01', 'twse-2025#row=0'],
      ['2025-01-23', 'twse-2025#row=3'], // settlement-only
      ['2025-01-24', 'twse-2025#row=4'], // settlement-only
      ['2025-01-27', 'twse-2025#row=5'],
      ['2025-01-28', 'twse-2025#row=6'],
      ['2025-01-29', 'twse-2025#row=7'],
      ['2025-01-30', 'twse-2025#row=8'],
      ['2025-01-31', 'twse-2025#row=9'],
      ['2025-02-28', 'twse-2025#row=11'],
      ['2025-04-03', 'twse-2025#row=12'],
      ['2025-04-04', 'twse-2025#row=13'],
      ['2025-05-01', 'twse-2025#row=14'],
      ['2025-05-30', 'twse-2025#row=15'],
      ['2025-09-29', 'twse-2025#row=18'],
      ['2025-10-06', 'twse-2025#row=19'],
      ['2025-10-10', 'twse-2025#row=20'],
      ['2025-10-24', 'twse-2025#row=21'],
      ['2025-12-25', 'twse-2025#row=23'],
      ['2026-01-01', 'twse-2026#row=0'],
      ['2026-02-12', 'twse-2026#row=3'], // settlement-only
      ['2026-02-13', 'twse-2026#row=4'], // settlement-only
      ['2026-02-16', 'twse-2026#row=6'],
      ['2026-02-17', 'twse-2026#row=7'],
      ['2026-02-18', 'twse-2026#row=8'],
      ['2026-02-19', 'twse-2026#row=9'],
      ['2026-02-20', 'twse-2026#row=10'],
      ['2026-02-27', 'twse-2026#row=12'],
      ['2026-04-03', 'twse-2026#row=14'],
      ['2026-04-06', 'twse-2026#row=17'],
      ['2026-05-01', 'twse-2026#row=18'],
      ['2026-06-19', 'twse-2026#row=19'],
      ['2026-09-25', 'twse-2026#row=20'],
      ['2026-09-28', 'twse-2026#row=21'],
      ['2026-10-09', 'twse-2026#row=22'],
    ]
    const OFFICIAL_WEEKDAY_TRADING_ROWS = [
      ['2022-01-03', 'twse-2022#row=1'],
      ['2022-01-26', 'twse-2022#row=2'],
      ['2022-02-07', 'twse-2022#row=10'],
      ['2023-01-03', 'twse-2023#row=2'],
      ['2023-01-17', 'twse-2023#row=3'],
      ['2023-01-30', 'twse-2023#row=14'],
      ['2024-01-02', 'twse-2024#row=1'],
      ['2024-02-05', 'twse-2024#row=2'],
      ['2024-02-15', 'twse-2024#row=12'],
      ['2025-01-02', 'twse-2025#row=1'],
      ['2025-01-22', 'twse-2025#row=2'],
      ['2025-02-03', 'twse-2025#row=10'],
      ['2026-01-02', 'twse-2026#row=1'],
      ['2026-02-11', 'twse-2026#row=2'],
      ['2026-02-23', 'twse-2026#row=11'],
    ]
    const ORACLE_SPAN = { start: '2021-10-09', end: '2026-10-09' }
    const W1 = {
      start: '2025-10-08',
      end: '2026-10-08',
      days: 366,
      tradingDays: 244,
      weekdayNonTradingByYear: { 2025: 3, 2026: 15 },
    }
    const W2 = {
      start: '2021-10-09',
      end: '2026-10-08',
      days: 1826,
      tradingDays: 1220,
      weekdayNonTradingByYear: { 2021: 2, 2022: 14, 2023: 20, 2024: 15, 2025: 18, 2026: 15 },
    }
    const W3 = {
      start: '2025-10-08',
      end: '2026-10-09',
      days: 367,
      tradingDays: 244,
      weekdayNonTradingByYear: { 2025: 3, 2026: 16 },
    }
    // W2a/W2b seed 1,220 files and read 1,826 days: 1.1–2.6 s each on the shared dev VM
    // (2026-10-15, load 5–10). Same 60 s ceiling as FIVE_YEAR_BUDGET_MS, for the same load risk.
    const CROSS_YEAR_BUDGET_MS = 60_000
    const nonTradingWeekdays = new Set(OFFICIAL_WEEKDAY_NON_TRADING.map(([date]) => date))

    function utcDays(start, end) {
      const days = []
      const last = Date.parse(`${end}T00:00:00Z`)
      for (let t = Date.parse(`${start}T00:00:00Z`); t <= last; t += 86_400_000) {
        days.push(new Date(t).toISOString().slice(0, 10))
      }
      return days
    }
    function isWeekend(date) {
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay()
      return weekday === 0 || weekday === 6
    }
    const oracleIsTradingDay = (date) => !isWeekend(date) && !nonTradingWeekdays.has(date)
    const oracleTradingDays = ({ start, end }) => utcDays(start, end).filter(oracleIsTradingDay)
    async function readOfficialRows(year) {
      const file = path.resolve(`config/market-calendar/raw/twse-${year}.body`)
      return JSON.parse(await readFile(file, 'utf8')).data
    }

    const priceRow = (date) => ({ date, code: '2330', close: 100 })
    const valuationRow = (date) => ({ date, code: '2330', per: 10, pbr: 1, dividendYield: 3 })
    // Seeds, then returns the raw bytes of every seeded day file, taken before the handler runs.
    async function seedRows(dataset, dates, toRow) {
      await seedDayCache(dataset, '2330', Object.fromEntries(dates.map((d) => [d, toRow(d)])))
      return Object.fromEntries(
        await Promise.all(
          dates.map(async (date) => [
            date,
            await readFile(path.join(getDayCacheRoot(), dataset, '2330', `${date}.json`)),
          ])
        )
      )
    }
    function installFailClosedFetch() {
      const providerCalls = []
      global.fetch = vi.fn(async (url) => {
        const { host, pathname } = new URL(String(url))
        providerCalls.push(`${host}${pathname}`)
        // Never timeout-like: api/finmind.js retries those through a sleep fake timers never fire.
        throw new Error(`#1327 fail-closed stub refused ${host}`)
      })
      return providerCalls
    }
    async function requestFinMind(query) {
      const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
      const response = createMockResponse()
      await handler({ method: 'GET', query: { code: '2330', cache_ok: '1', ...query } }, response)
      return response
    }
    function expectZeroProviderHit(response, providerCalls, window, tradingDays) {
      expect(providerCalls).toEqual([])
      expect(response.statusCode).toBe(200)
      expect(response.payload?.source).toBe('day-cache-hit')
      expect(response.payload?.endDate).toBe(window.end)
      expect(response.payload?.coverage).toEqual({ has: window.days, total: window.days })
      expect(response.payload?.missingDays).toEqual([])
      expect(response.payload?.count).toBe(window.tradingDays)
      expect(response.payload?.data.map((row) => row.date)).toEqual(tradingDays)
    }
    // Filename set (no new, deleted or renamed cache file: no absence marker, no legacy exact-range
    // or price disk cache file) AND the bytes of every seeded day JSON are unchanged. A same-name
    // overwrite with different bytes fails here; a rewrite with identical bytes is not detectable.
    async function expectCacheUntouched(dataset, seededBytes) {
      const seededDates = Object.keys(seededBytes).sort()
      expect(await readdir(cacheFixture.root)).toEqual(['day'])
      expect(await readdir(getDayCacheRoot())).toEqual([dataset])
      const files = await readdir(path.join(getDayCacheRoot(), dataset, '2330'))
      expect(files.sort()).toEqual(seededDates.map((date) => `${date}.json`))
      for (const date of seededDates) {
        const after = await readFile(path.join(getDayCacheRoot(), dataset, '2330', `${date}.json`))
        expect(after.equals(seededBytes[date]), `${dataset}/${date}.json bytes changed`).toBe(true)
      }
    }

    it('#1327 integration: P0 oracle matches archived TWSE text and the runtime calendar', async () => {
      const rowsByYear = new Map()
      for (let year = 2021; year <= 2026; year++) rowsByYear.set(year, await readOfficialRows(year))
      const classified = [...OFFICIAL_WEEKDAY_NON_TRADING, ...OFFICIAL_WEEKDAY_TRADING_ROWS]
      for (const [date, ref] of classified) {
        const [, year, index] = /^twse-(\d{4})#row=(\d+)$/.exec(ref)
        expect(rowsByYear.get(Number(year))[Number(index)]?.[0], ref).toBe(date)
      }
      // The hand classification is exhaustive: every archived weekday row in the span, once.
      const archived = []
      for (const [year, rows] of rowsByYear) {
        rows.forEach(([date], index) => {
          if (date >= ORACLE_SPAN.start && date <= ORACLE_SPAN.end && !isWeekend(date)) {
            archived.push(`${date} twse-${year}#row=${index}`)
          }
        })
      }
      expect(classified.map(([date, ref]) => `${date} ${ref}`).sort()).toEqual(archived.sort())
      expect(new Set(classified.map(([date]) => date)).size).toBe(classified.length)

      const { TAIWAN_MARKET_HOLIDAYS } = await import('../../src/lib/twse-holidays.js')
      const { isTradingDay } = await import('../../src/lib/market.js')
      for (const window of [W1, W2, W3]) {
        const days = utcDays(window.start, window.end)
        const oracleNonTrading = days.filter((date) => nonTradingWeekdays.has(date))
        const byYear = {}
        for (const date of oracleNonTrading) {
          const year = date.slice(0, 4)
          byYear[year] = (byYear[year] ?? 0) + 1
        }
        expect(days).toHaveLength(window.days)
        expect(byYear).toEqual(window.weekdayNonTradingByYear)
        expect(oracleTradingDays(window)).toHaveLength(window.tradingDays)
        const runtimeHolidays = [...TAIWAN_MARKET_HOLIDAYS].filter(
          (date) => date >= window.start && date <= window.end
        )
        expect(runtimeHolidays.sort()).toEqual(oracleNonTrading)
        expect(days.filter((date) => isTradingDay(date) !== oracleIsTradingDay(date))).toEqual([])
      }
      // N1's removed day is a scheduled-open weekday by both authorities.
      expect([oracleIsTradingDay('2025-12-24'), isTradingDay('2025-12-24')]).toEqual([true, true])
    })

    it('#1327 integration: W1 52-week price window is a zero-provider day-cache hit', async () => {
      vi.setSystemTime(new Date('2026-10-08T12:00:00Z')) // Thu 20:00 TPE, past price 15:30 + 60
      const tradingDays = oracleTradingDays(W1)
      const seededBytes = await seedRows('price', tradingDays, priceRow)
      const providerCalls = installFailClosedFetch()
      // useHolding52wRange shape: today-inclusive end_date, no market.
      const response = await requestFinMind({
        dataset: 'price',
        start_date: W1.start,
        end_date: W1.end,
      })
      expectZeroProviderHit(response, providerCalls, W1, tradingDays)
      await expectCacheUntouched('price', seededBytes)
    })

    it(
      '#1327 integration: W2a 5-year valuation window (explicit end, listed) is a zero-provider hit',
      async () => {
        vi.setSystemTime(new Date('2026-10-08T12:00:00Z')) // past valuation 18:00 + 60
        const tradingDays = oracleTradingDays(W2)
        const seededBytes = await seedRows('valuation', tradingDays, valuationRow)
        const providerCalls = installFailClosedFetch()
        const response = await requestFinMind({
          dataset: 'valuation',
          start_date: W2.start,
          end_date: W2.end,
          market: 'listed',
        })
        expectZeroProviderHit(response, providerCalls, W2, tradingDays)
        await expectCacheUntouched('valuation', seededBytes)
      },
      CROSS_YEAR_BUDGET_MS
    )

    it(
      '#1327 integration: W2b open-ended 5-year valuation window resolves to today and hits',
      async () => {
        vi.setSystemTime(new Date('2026-10-08T12:00:00Z'))
        const tradingDays = oracleTradingDays(W2)
        const seededBytes = await seedRows('valuation', tradingDays, valuationRow)
        const providerCalls = installFailClosedFetch()
        // finmindClient dossier shape when no end_date is sent: the handler fills todayTpe.
        const response = await requestFinMind({ dataset: 'valuation', start_date: W2.start })
        expectZeroProviderHit(response, providerCalls, W2, tradingDays)
        await expectCacheUntouched('valuation', seededBytes)
      },
      CROSS_YEAR_BUDGET_MS
    )

    it('#1327 integration: W3 past window ending on a weekday holiday hits on a Saturday', async () => {
      vi.setSystemTime(new Date('2026-10-10T06:00:00Z')) // Sat; 2026-10-09 is 國慶日 (Fri)
      const tradingDays = oracleTradingDays(W3)
      expect(tradingDays).toEqual(oracleTradingDays(W1))
      const seededBytes = await seedRows('price', tradingDays, priceRow)
      const providerCalls = installFailClosedFetch()
      const response = await requestFinMind({
        dataset: 'price',
        start_date: W3.start,
        end_date: W3.end,
      })
      expectZeroProviderHit(response, providerCalls, W3, tradingDays)
      await expectCacheUntouched('price', seededBytes)
    })

    it('#1327 integration: N1 one missing scheduled-open weekday still reaches FinMind', async () => {
      vi.setSystemTime(new Date('2026-10-08T12:00:00Z'))
      const seeded = oracleTradingDays(W1).filter((date) => date !== '2025-12-24')
      expect(seeded).toHaveLength(W1.tradingDays - 1)
      await seedRows('price', seeded, priceRow)
      const calls = { finmind: 0, official: [] }
      global.fetch = vi.fn(async (url) => {
        const { host, pathname } = new URL(String(url))
        if (!host.endsWith('finmindtrade.com')) {
          calls.official.push(`${host}${pathname}`)
          throw new Error(`#1327 official source refused ${host}`)
        }
        calls.finmind += 1
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: seeded.map((date) => ({ date, stock_id: '2330', close: 100 })),
          }),
        }
      })
      const response = await requestFinMind({
        dataset: 'price',
        start_date: W1.start,
        end_date: W1.end,
      })
      expect(response.payload?.source).not.toBe('day-cache-hit')
      expect(calls.finmind).toBeGreaterThanOrEqual(1)
      expect(response.statusCode).toBe(200)
      await expect(
        readFile(getDayCacheFilePath('price', '2330', '2025-12-24'))
      ).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })

  describe('PD-96 B6: TWSE and TPEx official price fallback share positive-close guard', () => {
    it('skips TWSE rows with missing/null/empty/dash/zero close and parses "1,080" as 1080', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-05-20T07:00:00Z'))
      try {
        global.fetch = vi.fn(async (input) => {
          const url = String(input)
          if (url.includes('twse.com.tw')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                stat: 'OK',
                data: [
                  ['115/05/11', '0', '0', '--', '--', '--', '--', '0.00', '0'],
                  ['115/05/12', '0', '0', '—', '—', '—', '—', '—', '0'],
                  ['115/05/13', '0', '0', '', '', '', '', '', '0'],
                  ['115/05/14', '0', '0', null, null, null, null, null, '0'],
                  ['115/05/15', '0', '0', '0', '0', '0', '0', '0', '0'],
                  ['115/05/18', '1,000', '1,080,000', '1,070', '1,090', '1,060'], // missing close col
                  [
                    '115/05/19',
                    '10,000',
                    '10,800,000',
                    '1,070',
                    '1,090',
                    '1,060',
                    '1,080',
                    '0.00',
                    '50',
                  ],
                ],
              }),
            }
          }
          throw new Error(`unexpected fetch: ${url}`)
        })

        const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
        const res = createMockResponse()
        await handler(
          {
            method: 'GET',
            query: {
              dataset: 'price',
              code: '2330',
              start_date: '2026-05-11',
              end_date: '2026-05-19',
              cache_ok: '1',
              market: 'listed',
            },
          },
          res
        )

        expect(res.statusCode).toBe(200)
        expect(res.payload?.source).toBe('twse-stock-day')
        expect(res.payload?.data).toHaveLength(1)
        expect(res.payload?.data?.[0]).toEqual({
          date: '2026-05-19',
          code: '2330',
          open: 1070,
          high: 1090,
          low: 1060,
          close: 1080,
          spread: 0,
          volume: 10000,
        })
      } finally {
        vi.useRealTimers()
      }
    })

    it('applies the same guard to TPEx rows (skips missing/null/empty/dash/zero, parses "1,080")', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-05-20T07:00:00Z'))
      try {
        global.fetch = vi.fn(async (input) => {
          const url = String(input)
          if (url.includes('tpex.org.tw')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                stat: 'ok',
                tables: [
                  {
                    fields: ['日 期', '成交仟股', '成交仟元', '開盤', '最高', '最低', '收盤'],
                    data: [
                      ['115/05/11', '0', '0', '--', '--', '--', '--'],
                      ['115/05/12', '0', '0', '—', '—', '—', '—'],
                      ['115/05/13', '0', '0', '', '', '', ''],
                      ['115/05/14', '0', '0', null, null, null, null],
                      ['115/05/15', '0', '0', '0', '0', '0', '0'],
                      ['115/05/18', '10', '10,800', '1,070', '1,090', '1,060'], // missing close col
                      ['115/05/19', '10', '10,800', '1,070', '1,090', '1,060', '1,080'],
                    ],
                  },
                ],
              }),
            }
          }
          throw new Error(`unexpected fetch: ${url}`)
        })

        const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
        const res = createMockResponse()
        await handler(
          {
            method: 'GET',
            query: {
              dataset: 'price',
              code: '2317',
              start_date: '2026-05-11',
              end_date: '2026-05-19',
              cache_ok: '1',
              market: 'otc',
            },
          },
          res
        )

        expect(res.statusCode).toBe(200)
        expect(res.payload?.source).toBe('tpex-stock-day')
        expect(res.payload?.data).toEqual([{ date: '2026-05-19', code: '2317', close: 1080 }])
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
