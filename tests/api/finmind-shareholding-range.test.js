// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it as registerTest, vi } from 'vitest'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { watch } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { classifyMarketDate } from '../../src/lib/twse-holidays.js'
import { queryFinMindDataset } from '../../api/_lib/finmind-governor.js'
import { installDayCacheFixture } from '../helpers/day-cache-fixture.mjs'

vi.mock('../../api/_lib/auth-middleware.js', () => ({ withApiAuth: (handler) => handler }))
vi.mock('../../api/_lib/vercel-blob-store.js', () => ({ blobList: vi.fn(), blobGet: vi.fn() }))
vi.mock('../../api/_lib/silentDropLog.js', () => ({ recordSilentDrop: vi.fn() }))
vi.mock('../../api/_lib/finmind-governor.js', () => ({
  carryFinMindEmptyEvidence: (_raw, rows) => rows,
  isFinMindRateLimitError: () => false,
  readFinMindEmptyEvidence: () => null,
  queryFinMindDataset: vi.fn(async () => {
    throw new Error('unexpected FinMind provider')
  }),
}))

const start = '2026-01-05'
const end = '2026-04-05'
const hole = '2026-01-20'
function response() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value
    },
    status(value) {
      this.statusCode = value
      return this
    },
    json(value) {
      this.payload = value
      return value
    },
    end() {},
  }
}
function isoLabel(date) {
  return `${date}(${new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))})`
}

// HTTP-boundary fixture: neither the handler nor the official adapter is mocked.
function officialProbe({
  omit = new Set(),
  mismatch = false,
  status = 'OK',
  calendarClosed = false,
  closedShape = 'empty',
} = {}) {
  const calls = []
  let active = 0
  let peak = 0
  global.fetch = vi.fn(async (url) => {
    const parsed = new URL(String(url))
    if (parsed.hostname !== 'www.twse.com.tw' || parsed.pathname !== '/fund/MI_QFIIS') {
      throw new Error(`unexpected outbound URL: ${parsed.hostname}${parsed.pathname}`)
    }
    const compact = parsed.searchParams.get('date')
    const date = `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`
    calls.push({ date: isoLabel(date), active: ++active })
    peak = Math.max(peak, active)
    await delay(3)
    active -= 1
    return {
      ok: true,
      status: 200,
      json: async () => ({
        stat:
          calendarClosed && classifyMarketDate(date).status === 'closed' && closedShape === 'non-ok'
            ? 'fixture unavailable'
            : status,
        date:
          calendarClosed &&
          classifyMarketDate(date).status === 'closed' &&
          closedShape === 'missing-date'
            ? undefined
            : mismatch
              ? '20260105'
              : compact,
        data:
          omit.has(date) ||
          [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()) ||
          (calendarClosed && classifyMarketDate(date).status === 'closed')
            ? []
            : [['2330', 'fixture', '', '100', '20', '80', '20', '80', '100', '', '', '']],
      }),
    }
  })
  return {
    calls,
    get peak() {
      return peak
    },
  }
}
async function request(handler, query = {}) {
  const res = response()
  await handler(
    {
      method: 'GET',
      query: {
        dataset: 'shareholding',
        code: '2330',
        market: 'listed',
        start_date: start,
        end_date: end,
        cache_ok: '1',
        ...query,
      },
    },
    res
  )
  expect(res.statusCode).toBe(200)
  return res.payload
}

let handler
const fixture = installDayCacheFixture({
  it: registerTest,
  beforeEach,
  afterEach,
  async setup() {
    vi.resetModules()
    queryFinMindDataset.mockClear()
    vi.stubEnv('VITE_SHAREHOLDING_SOURCE', 'official-first')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-12T04:00:00Z'))
    handler = (await import('../../api/finmind.js')).default
  },
  teardown() {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  },
})
const { it } = fixture
const originalFetch = global.fetch
const receipts = []
afterEach(() => {
  global.fetch = originalFetch
})

async function measure(name, run) {
  const probe = officialProbe()
  try {
    await run(probe)
  } finally {
    receipts.push({
      name,
      range: [isoLabel(start), isoLabel(end)],
      officialRequests: probe.calls.length,
      peak: probe.peak,
      calls: probe.calls,
    })
  }
}

describe('#1327 actual handler range measurement', () => {
  it('cold and exact hot window', async () => {
    const probe = officialProbe()
    const cold = await request(handler)
    const coldCount = probe.calls.length
    const hot = await request(handler)
    receipts.push({
      name: 'cold-hot',
      range: [isoLabel(start), isoLabel(end)],
      cold: coldCount,
      hot: probe.calls.length - coldCount,
      peak: probe.peak,
      sources: [cold.source, hot.source],
      calls: probe.calls,
    })
    expect(cold.data.length).toBe(65)
    expect(probe.calls.length - coldCount).toBe(0)
  })
  it('two simultaneous identical cold windows', async () => {
    const warn = vi.spyOn(console, 'warn')
    const dir = path.join(fixture.root, 'day/shareholding/2330')
    await mkdir(dir, { recursive: true })
    // Observe cache publications through the filesystem, outside the handler.
    const tempNames = new Set()
    const observer = watch(dir, (_event, name) => {
      if (String(name).endsWith('.tmp')) tempNames.add(String(name))
    })
    try {
      await measure('two-identical', async (probe) => {
        const results = await Promise.all([request(handler), request(handler)])
        expect(global.fetch).toHaveBeenCalledTimes(65)
        expect(results.map((r) => r.data.length)).toEqual([65, 65])
        expect(probe.peak).toBeLessThanOrEqual(5)
        expect(results.map((r) => r.source)).toEqual([
          'official-shareholding',
          'official-shareholding',
        ])
      })
      await delay(10) // Drain delivered inotify events after the last rename.
      expect(tempNames.size).toBe(65)
    } finally {
      observer.close()
    }
    expect(
      warn.mock.calls.filter(([message]) =>
        String(message).includes('day-cache partial write failures')
      )
    ).toHaveLength(0)
  })
  it('hot shifted partial window with unknown weekday', async () => {
    const probe = officialProbe({ omit: new Set([hole]) })
    await request(handler)
    const cold = probe.calls.length
    const shifted = await request(handler, { end_date: '2026-04-04' })
    receipts.push({
      name: 'shifted-unknown',
      cold,
      shifted: probe.calls.length - cold,
      peak: probe.peak,
      calls: probe.calls,
    })
    expect(probe.calls.length - cold).toBe(1)
    expect(probe.calls.every((call) => !/\((Sat|Sun)\)/.test(call.date))).toBe(true)
    expect(queryFinMindDataset).not.toHaveBeenCalled()
    expect(shifted.rangeCoverage.missingDays).toEqual([hole])
    expect(shifted.provenance.freshness).toBe('fallback')
    await expect(
      readFile(path.join(fixture.root, 'day/shareholding/2330', `${hole}.json`))
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('unknown empty is retried on a shifted window after publication; cached TTL unchanged', async () => {
    const probe = officialProbe({ omit: new Set([hole]) })
    await request(handler)
    const cachedPath = path.join(fixture.root, 'day/shareholding/2330', '2026-01-05.json')
    const cachedBefore = await readFile(cachedPath, 'utf8')
    vi.setSystemTime(new Date('2026-10-12T05:00:00Z'))
    const published = officialProbe()
    const result = await request(handler, { end_date: '2026-04-04' })
    expect(published.calls.map((call) => call.date)).toEqual([isoLabel(hole)])
    expect(result.data.some((row) => row.date === hole)).toBe(true)
    expect(result.rangeCoverage.missingDays).not.toContain(hole)
    expect(await readFile(cachedPath, 'utf8')).toBe(cachedBefore)
    expect(
      JSON.parse(await readFile(path.join(fixture.root, 'day/shareholding/2330', `${hole}.json`)))
        .row.date
    ).toBe(hole)
    expect(probe.calls.length).toBe(65)
  })
  it('settlement-only positive row is fetched and persists; calendar does not suppress it', async () => {
    const { classifyMarketDate } = await import('../../src/lib/twse-holidays.js')
    expect(classifyMarketDate('2026-02-12').status).toBe('settlement-only')
    const probe = officialProbe()
    const cold = await request(handler, { start_date: '2026-02-11', end_date: '2026-02-13' })
    expect(cold.data.map((row) => row.date)).toContain('2026-02-12')
    expect(probe.calls).toHaveLength(3)
    const hot = await request(handler, { start_date: '2026-02-11', end_date: '2026-02-13' })
    expect(hot.source).toBe('day-cache-hit')
    expect(probe.calls).toHaveLength(3)
  })
  it('today and future remain unknown and are not reused by partial stitching', async () => {
    await fixture.seedDayCache('shareholding', '2330', {
      '2026-10-09': { date: '2026-10-09', foreignShares: 1 },
      '2026-10-12': { date: '2026-10-12', foreignShares: 999 },
      '2026-10-13': { date: '2026-10-13', foreignShares: 999 },
    })
    const probe = officialProbe({ omit: new Set(['2026-10-12', '2026-10-13']) })
    const result = await request(handler, { start_date: '2026-10-08', end_date: '2026-10-13' })
    expect(probe.calls.map((call) => call.date)).toContain(isoLabel('2026-10-12'))
    expect(probe.calls.map((call) => call.date)).toContain(isoLabel('2026-10-13'))
    expect(result.data.some((row) => row.date >= '2026-10-12')).toBe(false)
    const { getDayCacheCoverage } = await import('../../api/_lib/finmind-day-cache.js')
    expect(
      getDayCacheCoverage('shareholding', result.data, {
        startDate: '2026-10-08',
        endDate: '2026-10-13',
      }).missingDays
    ).toEqual(['2026-10-12', '2026-10-13'])
  })
  it('wrong-date or missing echo never pollutes partial range day-cache', async () => {
    await fixture.seedDayCache('shareholding', '2330', {
      '2026-01-05': { date: '2026-01-05', foreignShares: 1 },
    })
    queryFinMindDataset.mockResolvedValueOnce([
      { date: '2026-01-05', stock_id: '2330', ForeignInvestmentSharesRatio: 1 },
    ])
    officialProbe({ mismatch: true })
    const result = await request(handler, { start_date: '2026-01-05', end_date: '2026-01-06' })
    expect(result.data.map((row) => row.date)).toEqual(['2026-01-05'])
    expect(result.data[0].foreignShareRatio).toBe(1)
    expect(result.provenance.fallbackReason).toBeTruthy()
    await expect(
      readFile(path.join(fixture.root, 'day/shareholding/2330', '2026-01-06.json'))
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('partial cache read is opt-in; cache_ok=0 still probes full window', async () => {
    await fixture.seedDayCache('shareholding', '2330', {
      '2026-01-05': { date: '2026-01-05', foreignShares: 1 },
    })
    const probe = officialProbe()
    await request(handler, { start_date: '2026-01-05', end_date: '2026-01-06', cache_ok: '0' })
    expect(probe.calls).toHaveLength(2)
  })
  it('auto shifted unknown probes both markets without repeatedly probing weekends', async () => {
    const probe = officialProbe({ omit: new Set([hole]) })
    await request(handler)
    const twseFetch = global.fetch
    let otcCalls = 0
    global.fetch = vi.fn(async (url, options) => {
      if (String(url).includes('tpex.org.tw')) {
        otcCalls += 1
        const date = new URL(String(url)).searchParams.get('d')
        return { ok: true, status: 200, json: async () => ({ tables: [{ date, data: [] }] }) }
      }
      return twseFetch(url, options)
    })
    const before = probe.calls.length
    const shifted = await request(handler, { market: 'auto', end_date: '2026-04-04' })
    expect(probe.calls.length - before).toBe(1)
    expect(otcCalls).toBe(1)
    expect(shifted.data.length).toBe(64)
  })
  it('coalesced failure is evicted and the same query can recover', async () => {
    const query = {
      dataset: 'shareholding',
      code: '2330',
      market: 'listed',
      start_date: '2026-01-05',
      end_date: '2026-01-06',
      cache_ok: '1',
    }
    global.fetch = vi.fn(async () => {
      throw new Error('fixture transport failure')
    })
    const failed = [response(), response()]
    await Promise.all(failed.map((res) => handler({ method: 'GET', query }, res)))
    expect(failed[0].payload).toEqual(failed[1].payload)
    expect(failed[0].headers).toEqual(failed[1].headers)
    expect(failed[0].payload.success).not.toBe(true)
    officialProbe()
    const recovered = response()
    await handler({ method: 'GET', query }, recovered)
    expect(recovered.statusCode).toBe(200)
    expect(recovered.payload.data).toHaveLength(2)
    expect(global.fetch).toHaveBeenCalledTimes(2)
  })
  it('query coalescer keeps distinct market queries and response headers separate', async () => {
    const probe = officialProbe()
    const listedFetch = global.fetch
    let otc = 0
    global.fetch = vi.fn(async (url, options) => {
      if (!String(url).includes('tpex.org.tw')) return listedFetch(url, options)
      otc += 1
      const date = new URL(String(url)).searchParams.get('d')
      await delay(3)
      return {
        ok: true,
        status: 200,
        json: async () => ({
          tables: [
            { date, data: [['1', '2330', 'otc-fixture', '100', '20', '80', '20', '80', '100']] },
          ],
        }),
      }
    })
    const results = await Promise.all(
      ['listed', 'otc'].map((market) =>
        request(handler, { market, start_date: '2026-01-05', end_date: '2026-01-06' })
      )
    )
    expect(results.map((r) => r.data[0].stockName)).toEqual(['fixture', 'otc-fixture'])
    expect(probe.calls).toHaveLength(2)
    expect(otc).toBe(2)
  })
  it.each(['empty', 'non-ok', 'missing-date'])(
    'calendar closed gaps stay unknown without spending FinMind for %s',
    async (closedShape) => {
      const probe = officialProbe({ calendarClosed: true, closedShape })
      const cold = await request(handler)
      expect(cold.data).toHaveLength(58)
      expect(probe.calls).toHaveLength(65)
      const hot = await request(handler)
      expect(hot.source).toBe(
        closedShape === 'empty' ? 'official-shareholding' : 'shareholding-cache-stitched'
      )
      expect(hot.provenance.source).toBe(
        closedShape === 'empty' ? cold.provenance.source : 'fallback'
      )
      const before = probe.calls.length
      const shifted = await request(handler, { end_date: '2026-04-04' })
      expect(probe.calls.length - before).toBe(7)
      expect(shifted.data).toHaveLength(58)
      expect(queryFinMindDataset).not.toHaveBeenCalled()
      expect(shifted.rangeCoverage.missingDays).toHaveLength(7)
      expect(shifted.provenance.freshness).toBe(closedShape === 'empty' ? 'cached' : 'fallback')
      for (const date of shifted.rangeCoverage.missingDays) {
        expect(classifyMarketDate(date).status).toBe('closed')
        await expect(
          readFile(path.join(fixture.root, 'day/shareholding/2330', `${date}.json`))
        ).rejects.toMatchObject({ code: 'ENOENT' })
      }
      receipts.push({
        name: `calendar-closed-${closedShape}`,
        range: [isoLabel(start), isoLabel(end)],
        cold: 65,
        hot: 0,
        shifted: probe.calls.length - before,
        peak: probe.peak,
        publishedRows: 58,
        missingDays: shifted.rangeCoverage.missingDays.map(isoLabel),
        calls: probe.calls,
      })
    }
  )
  it('calendar closed plus one unknown open day only probes eight dates', async () => {
    const probe = officialProbe({ calendarClosed: true, omit: new Set([hole]) })
    await request(handler)
    const before = probe.calls.length
    const shifted = await request(handler, { end_date: '2026-04-04' })
    expect(probe.calls.length - before).toBe(8)
    expect(shifted.rangeCoverage.missingDays).toHaveLength(8)
    receipts.push({
      name: 'calendar-plus-open-unknown',
      range: [isoLabel(start), isoLabel(end)],
      cold: before,
      shifted: probe.calls.length - before,
      peak: probe.peak,
      calls: probe.calls,
    })
  })
  it('legacy slash-date range leaves enumeration to the official adapter', async () => {
    const probe = officialProbe()
    const result = await request(handler, { start_date: '2026/01/05', end_date: '2026/01/09' })
    expect(result.data).toHaveLength(5)
    expect(probe.calls).toHaveLength(5)
    expect(queryFinMindDataset).not.toHaveBeenCalled()
  })
  it('unknown scheduled-open error still recovers through FinMind', async () => {
    const cachedDate = '2026-01-05'
    const failedDate = '2026-01-06'
    await fixture.seedDayCache('shareholding', '2330', {
      [cachedDate]: { date: cachedDate, foreignShareRatio: 1 },
    })
    queryFinMindDataset.mockResolvedValueOnce([
      { date: cachedDate, stock_id: '2330', ForeignInvestmentSharesRatio: 1 },
      { date: failedDate, stock_id: '2330', ForeignInvestmentSharesRatio: 2 },
    ])
    const probe = officialProbe({ status: 'fixture unavailable' })
    const result = await request(handler, { start_date: cachedDate, end_date: failedDate })
    expect(probe.calls).toHaveLength(1)
    expect(queryFinMindDataset).toHaveBeenCalledTimes(1)
    expect(result.source).toBe('finmind')
    expect(result.data.map((row) => row.date).sort()).toEqual([cachedDate, failedDate])
  })
  it('keeps cached rows stitched without full FinMind fallback when official only errors on settlement-only day', async () => {
    const cachedDate = '2026-02-11'
    const settlementOnlyDate = '2026-02-12'
    await fixture.seedDayCache('shareholding', '2330', {
      [cachedDate]: { date: cachedDate, foreignShareRatio: 1 },
    })
    const probe = officialProbe({ status: 'fixture unavailable' })
    const result = await request(handler, { start_date: cachedDate, end_date: settlementOnlyDate })
    expect(probe.calls).toHaveLength(1)
    expect(queryFinMindDataset).not.toHaveBeenCalled()
    expect(result.source).toBe('shareholding-cache-stitched')
    expect(result.data.map((row) => row.date)).toEqual([cachedDate])
    expect(result.rangeCoverage.missingDays).toEqual([settlementOnlyDate])
  })
  it.each([
    ['scheduled-open', '2026-01-01', '2026-01-06', ['2026-01-02', '2026-01-05'], true],
    ['settlement-only', '2026-02-16', '2026-02-12', ['2026-02-11', '2026-02-13'], false],
  ])(
    'auto carries OTC %s errors past listed closed-day errors',
    async (_label, closedDate, failedDate, cachedDates, expectFinMindFallback) => {
      const days = [closedDate, failedDate, ...cachedDates].sort()
      await fixture.seedDayCache(
        'shareholding',
        '6488',
        Object.fromEntries(cachedDates.map((date) => [date, { date, foreignShareRatio: 1 }]))
      )
      if (expectFinMindFallback) {
        queryFinMindDataset.mockResolvedValueOnce(
          [...cachedDates, failedDate].map((date) => ({
            date,
            stock_id: '6488',
            ForeignInvestmentSharesRatio: 2,
          }))
        )
      }
      global.fetch = vi.fn(async (url) => {
        const parsed = new URL(String(url))
        const listed = parsed.hostname === 'www.twse.com.tw'
        if (!listed && parsed.hostname !== 'www.tpex.org.tw')
          throw new Error('unexpected outbound URL')
        const raw = parsed.searchParams.get(listed ? 'date' : 'd')
        const date = listed
          ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
          : `${Number(raw.split('/')[0]) + 1911}-${raw.split('/')[1]}-${raw.split('/')[2]}`
        if (!listed && date === failedDate)
          return { ok: false, status: 503, json: async () => null }
        return {
          ok: true,
          status: 200,
          json: async () =>
            listed
              ? {
                  stat: date === closedDate ? 'fixture closed-day unavailable' : 'OK',
                  date: raw,
                  data: [],
                }
              : { tables: [{ date: raw, data: [] }] },
        }
      })
      const { fetchShareholdingFromOfficial } =
        await import('../../src/lib/dataAdapters/twseShareholdingAdapter.js')
      const rangeResult = await fetchShareholdingFromOfficial('6488', {
        startDate: days[0],
        endDate: days.at(-1),
        market: 'auto',
        requestedDates: new Set([closedDate, failedDate]),
        retryOptions: { maxAttempts: 1, minSpacingMs: 0 },
        silentDropRecorder: () => {},
      })
      expect(rangeResult.errors.map((error) => error.date)).toContain(failedDate)
      expect(rangeResult.errors.map((error) => error.date)).toContain(closedDate)
      const result = await request(handler, {
        code: '6488',
        market: 'auto',
        start_date: days[0],
        end_date: days.at(-1),
      })
      if (expectFinMindFallback) {
        expect(queryFinMindDataset).toHaveBeenCalledTimes(1)
        expect(result.source).toBe('finmind')
        expect(result.data.some((row) => row.date === failedDate)).toBe(true)
      } else {
        expect(queryFinMindDataset).not.toHaveBeenCalled()
        expect(result.source).toBe('shareholding-cache-stitched')
        expect(result.data.map((row) => row.date).sort()).toEqual([...cachedDates].sort())
      }
    }
  )
  it('write measurement receipt', async () => {
    if (process.env.ITEM3_MEASUREMENT_OUTPUT) {
      await writeFile(
        process.env.ITEM3_MEASUREMENT_OUTPUT,
        JSON.stringify(
          {
            evidence:
              'local synthetic HTTP boundary, real handler/adapter/filesystem; no live market data',
            receipts,
          },
          null,
          2
        )
      )
    }
  })
})
