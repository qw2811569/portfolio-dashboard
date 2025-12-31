import { T86_FIELDS } from '../fixtures/twse-t86.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { marginNoData, marginPayload } from '../fixtures/twse-margin.js'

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

function mockJsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }
}

function isOfficialUrl(input) {
  const url = String(input)
  return (
    url.includes('openapi.twse.com.tw') ||
    url.includes('www.twse.com.tw') ||
    url.includes('twse.com.tw') ||
    url.includes('tpex.org.tw')
  )
}

function twseInstitutionalPayload(date = '20260511') {
  return {
    stat: 'OK',
    fields: T86_FIELDS,
    date,
    data: [
      [
        '2330',
        '台積電',
        '1,000',
        '900',
        '100',
        '40',
        '10',
        '30',
        '50',
        '70',
        '-20',
        '30',
        '20',
        '5',
        '15',
        '25',
        '10',
        '15',
        '110',
      ],
    ],
  }
}

function finmindInstitutionalRows() {
  return [
    { date: '2026-05-15', name: 'Foreign_Investor', buy: 10, sell: 3 },
    { date: '2026-05-14', name: 'Foreign_Investor', buy: 8, sell: 1 },
  ]
}

function twseRiskNoticePayload() {
  return [
    {
      Date: '1150517',
      Code: '2330',
      Name: '台積電',
      NumberOfAnnouncement: '1',
      TradingInfoForAttention: '股價異常波動',
    },
  ]
}

async function settleWithFakeRetryTimers(promise) {
  await vi.runAllTimersAsync()
  return promise
}

async function flushMicrotasks(times = 8) {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve()
  }
}

describe('api/finmind official-first datasets', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-17T08:00:00.000Z'))
    vi.restoreAllMocks()
    list.mockReset()
    get.mockReset()
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
  })

  afterEach(() => {
    vi.useRealTimers()
    global.fetch = originalFetch
    delete process.env.BLOB_READ_WRITE_TOKEN
  })

  it('/api/finmind?dataset=institutional start_date === end_date emits provenance.source=twse for listed', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        return mockJsonResponse(twseInstitutionalPayload())
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: {
        dataset: 'institutional',
        code: '2330',
        start_date: '2026-05-11',
        end_date: '2026-05-11',
        market: 'listed',
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      success: true,
      dataset: 'institutional',
      code: '2330',
      count: 1,
      source: 'official-institutional',
      provenance: {
        source: 'twse',
        freshness: 'live',
      },
      data: [
        {
          date: '2026-05-11',
          foreign: 130,
          investment: -20,
          dealer: 30,
        },
      ],
    })
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('/api/finmind start_date only with institutional fans out TWSE T86 per-day to today · PR #165 R1 P1.1 fix', async () => {
    // Wave 6.4b R1 P1.1 (Codex 2026-05-18): pre-fix, `start_date` only with
    // no `days` / no `end_date` would leave queryRange.endDate empty → the
    // adapter range-mode branch (`start < end`) was false → single-day
    // fallthrough → returned 1 TWSE row.
    // Fixed: handler fills queryRange.endDate = todayTpe for RANGE_CAPABLE
    // datasets with `start_date && !endDate`. Adapter fans out per-day to
    // today. Success-path mock returns rows for each probed date.
    const t86DateCalls = []
    const seedDates = [
      '20260427',
      '20260428',
      '20260429',
      '20260430',
      '20260505',
      '20260506',
      '20260507',
      '20260508',
      '20260512',
      '20260513',
      '20260514',
      '20260515',
    ]
    const seedSet = new Set(seedDates)
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        const dateMatch = url.match(/date=(\d{8})/)
        if (dateMatch) t86DateCalls.push(dateMatch[1])
        // Return a row for trading days, empty for holidays/weekends.
        if (dateMatch && seedSet.has(dateMatch[1])) {
          return mockJsonResponse(twseInstitutionalPayload(dateMatch[1]))
        }
        return mockJsonResponse({
          stat: 'OK',
          date: new URL(url).searchParams.get('date'),
          fields: T86_FIELDS,
          data: [],
        })
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({ status: 200, msg: 'success', data: [] })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: {
        dataset: 'institutional',
        code: '2330',
        start_date: '2026-04-27',
        market: 'listed',
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    // Adapter fanned out across the open-ended range (was 1 single-day pre-fix).
    expect(t86DateCalls.length).toBeGreaterThan(1)
    // Distinct dates (no duplicate latest-day rows).
    const distinctDates = new Set(t86DateCalls)
    expect(distinctDates.size).toBe(t86DateCalls.length)
    // Source is the official adapter, not FinMind fallback.
    expect(res.payload.source).toBe('official-institutional')
  })

  it('/api/finmind days=1 explicit uses official-first for a single start_date', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) return mockJsonResponse(twseInstitutionalPayload())
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: {
        dataset: 'institutional',
        code: '2330',
        start_date: '2026-05-11',
        days: '1',
        market: 'listed',
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'official-institutional',
      provenance: {
        source: 'twse',
      },
    })
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(String(global.fetch.mock.calls[0][0])).toContain('/rwd/zh/fund/T86')
  })

  it('/api/finmind?dataset=risk returns official-only TWSE risk rows', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/announcement/notice')) return mockJsonResponse(twseRiskNoticePayload())
      if (url.includes('/announcement/punish') || url.includes('/announcement/measures')) {
        return mockJsonResponse([])
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: {
        dataset: 'risk',
        code: '2330',
        market: 'listed',
      },
    }
    const res = createMockResponse()

    await settleWithFakeRetryTimers(handler(req, res))

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      success: true,
      dataset: 'risk',
      code: '2330',
      source: 'official-risk',
      count: 1,
      provenance: {
        source: 'twse',
        freshness: 'live',
      },
      data: [
        {
          code: '2330',
          name: '台積電',
          type: 'warning',
          startDate: '2026-05-17',
          endDate: '2026-05-17',
          daysRemaining: 0,
        },
      ],
    })
    expect(global.fetch).toHaveBeenCalledTimes(3)
  })

  it('/api/finmind end_date only with institutional resolves to single-day TWSE probe · Wave 6.4b', async () => {
    // Wave 6.4b (2026-05-18): institutional is RANGE_CAPABLE. With end_date
    // only (no start_date, no days), resolveOfficialFirstQueryRange picks
    // single-day mode for the given endDate, so adapter does ONE TWSE call.
    // Mocked TWSE failure → fall back to FinMind.
    const officialProbeCalls = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (isOfficialUrl(input)) {
        officialProbeCalls.push(input)
        throw new Error(`mocked TWSE failure for ${url}`)
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({
          status: 200,
          msg: 'success',
          data: finmindInstitutionalRows(),
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: {
        dataset: 'institutional',
        code: '2330',
        end_date: '2026-05-15',
        market: 'listed',
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.source).toBe('finmind')
    expect(res.payload.data).toHaveLength(2)
    // Adapter attempted TWSE before falling back
    expect(officialProbeCalls.length).toBeGreaterThanOrEqual(1)
  })

  it('/api/finmind multi-day margin range NOW probes TWSE first (Wave 6.4a) then falls back when TWSE empty', async () => {
    // Wave 6.4a (2026-05-18): margin moved from "official skipped for range"
    // to "official tried per-day for range". Adapter fans out one TWSE call
    // per calendar day; if all return empty, code falls back to FinMind.
    //
    // Wave 6.4c follow-up (Codex PR #166 R2): `fallbackReason` is now `null`
    // for empty-but-successful official responses. TWSE returning 200-empty
    // is not a "failure"; only freshness='fallback' or explicit fallbackReason
    // qualifies as twse-failed.
    const officialProbeCalls = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('twse.com.tw') || url.includes('tpex.org.tw')) {
        officialProbeCalls.push(input)
        // R1's stat-only MI_MARGN sentinel is a successful empty response.
        return mockJsonResponse(marginNoData)
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({
          status: 200,
          msg: 'success',
          data: Array.from({ length: 14 }, (_, index) => ({
            date: `2026-05-${String(15 - index).padStart(2, '0')}`,
            MarginPurchaseBuy: index + 1,
          })),
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: {
        dataset: 'margin',
        code: '2330',
        start_date: '2026-04-27',
        end_date: '2026-05-15',
        market: 'listed',
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      count: 14,
      provenance: {
        source: 'finmind',
        // Wave 6.4c follow-up: TWSE empty success is NOT a failure → null
        fallbackReason: null,
      },
    })
    expect(officialProbeCalls.length).toBeGreaterThan(0)
  })

  it('/api/finmind margin range with days=N (no end_date) routes to TWSE fan-out · Codex R1 P1.1 fix', async () => {
    // Caller passes ?dataset=margin&code=2330&days=3 without explicit end_date.
    // Old behavior: adapter sees endDate='' → skips range → returns 1 row.
    // Fixed: api/finmind passes queryRange.endDate (today TPE) so adapter
    // loops day-by-day for the resolved 3-day window.
    const twseDateCalls = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('twse.com.tw')) {
        const dateMatch = url.match(/date=(\d{8})/)
        if (dateMatch) twseDateCalls.push(dateMatch[1])
        return mockJsonResponse(marginPayload(new URL(url).searchParams.get('date')))
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({ status: 200, msg: 'success', data: [] })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      { method: 'GET', query: { dataset: 'margin', code: '2330', days: '3', market: 'listed' } },
      res
    )

    // 3-day window → >1 TWSE date probe (the fix). Previously was 1.
    expect(twseDateCalls.length).toBeGreaterThan(1)
    expect(res.payload).toMatchObject({
      source: 'official-margin',
      provenance: { source: 'twse', freshness: 'live' },
    })
  })

  it('/api/finmind margin OTC range fans out per-day (Codex R1 P1.2 fix)', async () => {
    // Pre-fix: OTC range returned only end-date row. After fix, fetchOtcMargin
    // mirrors listed adapter's range loop.
    // PR #165 R1 update: TPEx util now uses GET with `?date=YYYY/MM/DD`, so
    // probe URL not POST body.
    const tpexDateCalls = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('tpex.org.tw')) {
        // URLSearchParams encodes `/` as `%2F`. TPEx accepts both forms;
        // production sends the encoded version.
        const dateMatch = url.match(/[?&]date=(\d{4}(?:\/|%2F)\d{2}(?:\/|%2F)\d{2})/)
        if (dateMatch) tpexDateCalls.push(decodeURIComponent(dateMatch[1]))
        return mockJsonResponse({ tables: [{ data: [] }] })
      }
      if (url.includes('api.finmindtrade.com')) {
        return mockJsonResponse({ status: 200, msg: 'success', data: [{ date: '2026-05-15' }] })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'margin',
          code: '6531',
          start_date: '2026-05-13',
          end_date: '2026-05-15',
          market: 'otc',
        },
      },
      createMockResponse()
    )

    // 3-day window → >1 TPEx date probe (the fix). Previously was 1.
    expect(tpexDateCalls.length).toBeGreaterThan(1)
  })

  it('/api/finmind margin range with TWSE 5xx mid-loop degrades to FinMind · Codex R1 P2 fix', async () => {
    // Old behavior: per-day .catch(() => []) swallowed 5xx → partial data
    // looked like full success → never fell back to FinMind. Fixed: any hard
    // error during the loop marks the result as 'fallback' so /api/finmind
    // routes to FinMind.
    let twseCallCount = 0
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('twse.com.tw')) {
        twseCallCount += 1
        if (twseCallCount === 1) {
          return mockJsonResponse(marginPayload(new URL(url).searchParams.get('date')))
        }
        // Simulate transient HTTP 503 mid-range
        return { ok: false, status: 503, json: () => Promise.resolve({}) }
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({
          status: 200,
          msg: 'success',
          data: [{ date: '2026-05-13' }, { date: '2026-05-14' }, { date: '2026-05-15' }],
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'margin',
          code: '2330',
          start_date: '2026-05-13',
          end_date: '2026-05-15',
          market: 'listed',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      provenance: { fallbackReason: 'twse-failed' },
    })
    expect(res.payload.errors).toEqual([
      { date: '2026-05-14', reason: 'http-5xx' },
      { date: '2026-05-15', reason: 'http-5xx' },
    ])
    expect(res.payload.rangeCoverage).toEqual({
      source: 'twse',
      requestedDays: ['2026-05-13', '2026-05-14', '2026-05-15'],
      attempted: ['2026-05-13', '2026-05-14', '2026-05-15'],
      succeeded: ['2026-05-13'],
      absence: [],
      failed: ['2026-05-14', '2026-05-15'],
      notAttempted: [],
      stopReason: 'failfast',
    })
    // The first response is valid; a later probe must actually emit the 503.
    expect(twseCallCount).toBeGreaterThan(1)
  })

  it('/api/finmind successful margin range retains coverage in official JSON branch', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('twse.com.tw')) {
        return mockJsonResponse(marginPayload(new URL(url).searchParams.get('date')))
      }
      throw new Error(`unexpected fallback ${url}`)
    })
    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'margin',
          code: '2330',
          market: 'listed',
          start_date: '2026-05-11',
          end_date: '2026-05-12',
        },
      },
      res
    )
    expect(res.payload).toMatchObject({
      success: true,
      source: 'official-margin',
      provenance: { source: 'twse', freshness: 'live' },
      errors: [],
      rangeCoverage: {
        source: 'twse',
        requestedDays: ['2026-05-11', '2026-05-12'],
        attempted: ['2026-05-11', '2026-05-12'],
        succeeded: ['2026-05-11', '2026-05-12'],
        failed: [],
        notAttempted: [],
        stopReason: null,
      },
    })
    expect(res.payload.data).toHaveLength(2)
  })

  it('/api/finmind malformed margin range fallback preserves economic-day attribution in JSON', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('twse.com.tw')) return mockJsonResponse({ stat: 'OK', tables: [] })
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({
          status: 200,
          msg: 'success',
          data: [
            { date: '2026-05-11', MarginPurchaseTodayBalance: 100 },
            { date: '2026-05-12', MarginPurchaseTodayBalance: 110 },
          ],
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })
    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')
    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'margin',
          code: '2330',
          market: 'listed',
          start_date: '2026-05-11',
          end_date: '2026-05-12',
        },
      },
      res
    )
    const payload = JSON.parse(JSON.stringify(res.payload))
    expect(payload.success).toBe(true)
    expect(payload.source).toBe('finmind')
    expect(payload.data).toHaveLength(2)
    expect(payload.provenance).toMatchObject({ source: 'finmind', freshness: 'fallback' })
    expect(payload.errors).toEqual([
      { date: '2026-05-11', reason: 'shape-mismatch' },
      { date: '2026-05-12', reason: 'shape-mismatch' },
    ])
    expect(payload.rangeCoverage.failed).toEqual(['2026-05-11', '2026-05-12'])
    expect(payload.rangeCoverage.notAttempted).toEqual([])
  })

  it('/api/finmind margin days=90 routes to TWSE (not FinMind) · Codex R3 P3 fix', async () => {
    // Codex R3 caught: defaultStartDate(90) produces 91 inclusive days
    // because subtraction is N not N-1. With R2 cap at 90, days=90 silently
    // bypassed official. R3 bumped both adapter cap and API gate to 92 so
    // the common 90-day request still benefits from TWSE.
    const twseDateCalls = new Set()
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('twse.com.tw')) {
        const dateMatch = url.match(/[?&]date=(\d{8})/)
        if (dateMatch) twseDateCalls.add(dateMatch[1])
        return mockJsonResponse(marginPayload(new URL(url).searchParams.get('date')))
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({
          status: 200,
          msg: 'success',
          data: [{ date: '2026-05-15' }],
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'margin',
          code: '2330',
          days: '90',
          market: 'listed',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    // days=90 must go through TWSE adapter (multi-day probes), not be
    // bypassed to FinMind by the cap guard.
    expect(twseDateCalls.size).toBeGreaterThan(1)
    expect(res.payload).toMatchObject({
      source: 'official-margin',
      provenance: { source: 'twse', freshness: 'live' },
    })
  })

  it('/api/finmind margin range > 92 days bypasses TWSE adapter and routes to FinMind · Codex R2 P2 fix', async () => {
    // Adapter caps fan-out at 92 calendar days (twseMarginAdapter.js:
    // enumerateCalendarDaysIso · R3 bump from 90). Without an API-level
    // guard, longer ranges silently returned cap-truncated rows marked
    // freshness:'live'. Fix: api/finmind.js MAX_RANGE_FANOUT_DAYS gate
    // routes overlong ranges straight to FinMind (which has no cap).
    const twseCalls = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('twse.com.tw')) {
        twseCalls.push(url)
        return mockJsonResponse(marginNoData)
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({
          status: 200,
          msg: 'success',
          data: [{ date: '2026-04-30' }, { date: '2026-05-01' }, { date: '2026-05-02' }],
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'margin',
          code: '2330',
          start_date: '2026-01-01',
          end_date: '2026-05-18',
          market: 'listed',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({ source: 'finmind' })
    // TWSE adapter must NOT be called at all when range exceeds 90-day cap.
    expect(twseCalls.length).toBe(0)
  })

  it('valuation-api-shape: real producer rejection retains twse-failed attribution', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/exchangeReport/BWIBBU_ALL')) {
        return mockJsonResponse({ data: [] })
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({
          status: 200,
          msg: 'success',
          data: [{ date: '2026-05-10', PER: '24.8', PBR: '6.1', dividend_yield: '2.0' }],
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: {
        dataset: 'valuation',
        code: '2330',
        start_date: '2026-05-11',
        end_date: '2026-05-11',
        market: 'listed',
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      count: 1,
      provenance: {
        source: 'finmind',
        // Malformed wrapper is a source failure, distinct from legal bare [].
        fallbackReason: 'twse-failed',
      },
      data: [
        {
          date: '2026-05-10',
          per: 24.8,
          pbr: 6.1,
          dividendYield: 2,
        },
      ],
    })
    expect(global.fetch).toHaveBeenCalledTimes(2)
  })

  it('/api/finmind?dataset=valuation falls back to FinMind with official fallback reason', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/exchangeReport/BWIBBU_ALL')) {
        return mockJsonResponse([])
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({
          status: 200,
          msg: 'success',
          data: [{ date: '2026-05-10', PER: '24.8', PBR: '6.1', dividend_yield: '2.0' }],
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: {
        dataset: 'valuation',
        code: '2330',
        start_date: '2026-05-11',
        end_date: '2026-05-11',
        market: 'listed',
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      count: 1,
      provenance: {
        source: 'finmind',
        // Wave 6.4c follow-up: TWSE BWIBBU_ALL returned empty (not failed) → null
        fallbackReason: null,
      },
      data: [
        {
          date: '2026-05-10',
          per: 24.8,
          pbr: 6.1,
          dividendYield: 2,
        },
      ],
    })
    expect(global.fetch).toHaveBeenCalledTimes(2)
  })

  it('/api/finmind auto market fallback source records twse-failed', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        return mockJsonResponse({}, { ok: false, status: 404 })
      }
      if (url.includes('/www/zh-tw/insti/dailyTrade')) {
        return mockJsonResponse({}, { ok: false, status: 404 })
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({
          status: 200,
          msg: 'success',
          data: [
            { date: '2026-05-10', name: 'Foreign_Investor', buy: 30, sell: 19 },
            { date: '2026-05-10', name: 'Investment_Trust', buy: 1, sell: 4 },
            { date: '2026-05-10', name: 'Dealer_self', buy: 4, sell: 2 },
          ],
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: {
        dataset: 'institutional',
        code: '2330',
        start_date: '2026-05-11',
        end_date: '2026-05-11',
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      provenance: {
        source: 'finmind',
        fallbackReason: 'twse-failed',
      },
      data: [
        {
          date: '2026-05-10',
          foreign: 11,
          investment: -3,
          dealer: 2,
        },
      ],
    })
    expect(global.fetch).toHaveBeenCalledTimes(3)
  })

  it('/api/finmind institutional range with days=N fans out TWSE T86 · Wave 6.4b', async () => {
    // Wave 6.4b (2026-05-18): institutional now range-capable. days=N with no
    // end_date should resolve endDate=todayTpe and probe TWSE T86 per-day.
    const twseDateCalls = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        const dateMatch = url.match(/date=(\d{8})/)
        if (dateMatch) twseDateCalls.push(dateMatch[1])
        return mockJsonResponse(twseInstitutionalPayload(dateMatch?.[1]))
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({ status: 200, msg: 'success', data: [] })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    await handler(
      {
        method: 'GET',
        query: { dataset: 'institutional', code: '2330', days: '3', market: 'listed' },
      },
      createMockResponse()
    )

    // 3-day window → >1 TWSE T86 date probe.
    expect(twseDateCalls.length).toBeGreaterThan(1)
  })

  it('/api/finmind institutional range forwards retryProfile=range so T86 days do not serialize on shared spacing', async () => {
    let releaseFetches
    const gate = new Promise((resolve) => {
      releaseFetches = resolve
    })
    const startedDates = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        const date = url.match(/date=(\d{8})/)?.[1] || ''
        startedDates.push(date)
        await gate
        return mockJsonResponse(twseInstitutionalPayload(date))
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const pending = handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-11',
          end_date: '2026-05-14',
          market: 'listed',
        },
      },
      createMockResponse()
    )

    await flushMicrotasks()
    const startedBeforeFirstResponse = startedDates.length

    releaseFetches()
    await vi.runAllTimersAsync()
    await pending

    expect(startedBeforeFirstResponse).toBe(4)
  })

  it('/api/finmind institutional OTC range fans out per-day with YYYY/MM/DD format · Wave 6.4b + R1 P1.2 fix', async () => {
    // R1 P1.2 (Codex 2026-05-18): TPEx insti/dailyTrade ignores compact
    // YYYYMMDD and POST → returns LATEST day for every probe. Live curl
    // confirmed YYYY/MM/DD via GET is the working contract. This test
    // asserts:
    //   1. Each per-day probe uses GET URL with date=YYYY/MM/DD
    //   2. Probed dates match the requested range distinctly (no duplicates)
    //   3. Adapter returns rows whose dates fall within [start, end]
    //   4. No out-of-range row leaks through the new re-filter
    const tpexDateCalls = []
    // Map of YYYY/MM/DD → TPEx row for that day.
    const seedByDate = {
      '2026/05/13': [
        '6531',
        'Stock-6531',
        '',
        '',
        '',
        '',
        '',
        '',
        '5',
        '1',
        '4',
        '',
        '',
        '0',
        '0',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '4',
      ],
      '2026/05/14': [
        '6531',
        'Stock-6531',
        '',
        '',
        '',
        '',
        '',
        '',
        '6',
        '2',
        '4',
        '',
        '',
        '1',
        '0',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '5',
      ],
      '2026/05/15': [
        '6531',
        'Stock-6531',
        '',
        '',
        '',
        '',
        '',
        '',
        '7',
        '0',
        '7',
        '',
        '',
        '2',
        '0',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '9',
      ],
    }
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/www/zh-tw/insti/dailyTrade')) {
        const dateMatch = url.match(/[?&]date=(\d{4}(?:\/|%2F)\d{2}(?:\/|%2F)\d{2})/)
        const decodedDate = dateMatch ? decodeURIComponent(dateMatch[1]) : null
        if (decodedDate) tpexDateCalls.push(decodedDate)
        const seedRow = decodedDate ? seedByDate[decodedDate] : null
        return mockJsonResponse({
          stat: 'ok',
          tables: [
            {
              date: decodedDate ? decodedDate.replace('2026/', '115/') : null,
              data: seedRow ? [seedRow] : [],
            },
          ],
        })
      }
      if (url.includes('api.finmindtrade.com')) {
        return mockJsonResponse({
          status: 200,
          msg: 'success',
          data: [{ date: '2026-05-15', name: 'Foreign_Investor', buy: 5, sell: 1 }],
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '6531',
          start_date: '2026-05-13',
          end_date: '2026-05-15',
          market: 'otc',
        },
      },
      res
    )

    // Each probed date is distinct YYYY/MM/DD (not duplicated latest-day).
    expect(tpexDateCalls.length).toBe(3)
    expect(new Set(tpexDateCalls).size).toBe(3)
    expect(tpexDateCalls).toEqual(
      expect.arrayContaining(['2026/05/13', '2026/05/14', '2026/05/15'])
    )
    // Adapter returned rows whose dates ARE inside the requested range.
    expect(res.payload.source).toBe('official-institutional')
    const returnedDates = (res.payload?.data || []).map((row) => row.date).sort()
    expect(returnedDates).toEqual(['2026-05-13', '2026-05-14', '2026-05-15'])
  })

  it('/api/finmind institutional range keeps official successes after a TWSE 5xx', async () => {
    // B8 R2: one failed date marks official provenance partial, but must not
    // erase the successful official dates or replace them with FinMind rows.
    let twseCallCount = 0
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        twseCallCount += 1
        if (twseCallCount === 1) {
          return mockJsonResponse(twseInstitutionalPayload('20260513'))
        }
        return { ok: false, status: 503, json: () => Promise.resolve({}) }
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({
          status: 200,
          msg: 'success',
          data: [{ date: '2026-05-14', name: 'Foreign_Investor', buy: 7, sell: 2 }],
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-05-13',
          end_date: '2026-05-15',
          market: 'listed',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'official-institutional',
      count: 1,
      provenance: {
        source: 'twse',
        freshness: 'fallback',
        fallbackReason: 'twse-partial',
      },
    })
    expect(res.payload.data.map((row) => row.date)).toEqual(['2026-05-13'])
  })

  it('/api/finmind institutional with future start_date does NOT trigger open-ended fan-out · PR #165 R2 P3 fix', async () => {
    // R2 (Codex 2026-05-18): isOpenEndedRange should NOT fill endDate=todayTpe
    // when startDate is already in the future (start > today). If we filled,
    // the range becomes start>end and the adapter would still try a per-day
    // fan-out. Instead: leave endDate empty, let the single-day fallback +
    // FinMind fallback handle the (very unusual) future-date case.
    let t86DateCalls = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        const dateMatch = url.match(/date=(\d{8})/)
        if (dateMatch) t86DateCalls.push(dateMatch[1])
        return mockJsonResponse({
          stat: 'OK',
          date: new URL(url).searchParams.get('date'),
          fields: T86_FIELDS,
          data: [],
        })
      }
      if (url.includes('api.finmindtrade.com')) {
        return mockJsonResponse({ status: 200, msg: 'success', data: [] })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2027-01-01',
          market: 'listed',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    // No range fan-out: at most 1 single-day TWSE probe, not multi-day.
    expect(t86DateCalls.length).toBeLessThanOrEqual(1)
  })

  it('/api/finmind institutional range > 92 days bypasses TWSE adapter and routes to FinMind · Wave 6.4b cap', async () => {
    // Shared MAX_RANGE_FANOUT_DAYS=92 in api/finmind.js applies to institutional
    // now that it's RANGE_CAPABLE. 138-day range → 0 TWSE calls → FinMind.
    const twseCalls = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        twseCalls.push(url)
        return mockJsonResponse({
          stat: 'OK',
          date: new URL(url).searchParams.get('date'),
          fields: T86_FIELDS,
          data: [],
        })
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return mockJsonResponse({
          status: 200,
          msg: 'success',
          data: [{ date: '2026-04-30', name: 'Foreign_Investor', buy: 1, sell: 1 }],
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '2330',
          start_date: '2026-01-01',
          end_date: '2026-05-18',
          market: 'listed',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({ source: 'finmind' })
    expect(twseCalls.length).toBe(0)
  })
})
