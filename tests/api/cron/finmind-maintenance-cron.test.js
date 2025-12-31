// PD-8 R2: HTTP-reachable cron handlers (manual only on the live host; no scheduler runs them) under the
// FinMind Sunday [00:00, 07:00) Asia/Taipei window, driven through the REAL valuation adapter → governor →
// single FinMind transport. Only the outbound fetch (global, FinMind host), stores and markers are fixtures.
// Every assertion is on an observable effect: FinMind fetch count, valuation writes, markers, HTTP status.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  FINMIND_MAINTENANCE_REASON,
  __setFinMindMaintenanceClockForTests,
} from '../../../api/_lib/finmind-maintenance.js'

const { markCronOutcomeMock, loadTrackedStocksMock, readClosePricesMock, writeValuationMock } =
  vi.hoisted(() => ({
    markCronOutcomeMock: vi.fn().mockResolvedValue(undefined),
    loadTrackedStocksMock: vi.fn(),
    readClosePricesMock: vi.fn(),
    writeValuationMock: vi.fn().mockResolvedValue({ ok: true }),
  }))
vi.mock('../../../api/cron/collect-target-prices.js', () => ({
  isAuthorized: () => true,
  resolveRequestOrigin: () => 'http://x',
  isSkippedInstrumentType: () => false,
  loadTrackedStocks: loadTrackedStocksMock,
}))
vi.mock('../../../api/_lib/close-price-store.js', () => ({ readClosePrices: readClosePricesMock }))
vi.mock('../../../src/lib/cronLastSuccess.js', () => ({
  markCronOutcome: markCronOutcomeMock,
  markCronSuccess: vi.fn().mockResolvedValue(undefined),
  markCronFailure: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../../../api/_lib/last-success-store.js', () => ({
  readLastSuccess: vi.fn().mockResolvedValue(null),
  writeLastSuccess: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../../../api/_lib/blob-tokens.js', () => ({ getPrivateBlobToken: () => 'test-token' }))
vi.mock('../../../api/_lib/valuation-store.js', () => ({
  writeValuationSnapshot: writeValuationMock,
}))
vi.mock('../../../api/_lib/silentDropLog.js', () => ({
  recordSilentDrop: vi.fn().mockResolvedValue(undefined),
}))

import computeValuationsHandler, {
  collectValuationSnapshots,
} from '../../../api/cron/compute-valuations.js'
import { createFinMindHealthHandler } from '../../../api/cron/finmind-health.js'

const T = {
  SAT_235959: Date.parse('2026-12-05T15:59:59.000Z'), // 2026-12-05(Sat) 23:59:59 Asia/Taipei
  SAT_LAST: Date.parse('2026-12-05T15:59:59.999Z'), // 2026-12-05(Sat) 23:59:59.999
  SUN_000000: Date.parse('2026-12-05T16:00:00.000Z'), // 2026-12-06(Sun) 00:00:00
  SUN_065959: Date.parse('2026-12-05T22:59:59.000Z'), // 2026-12-06(Sun) 06:59:59
  SUN_070000: Date.parse('2026-12-05T23:00:00.000Z'), // 2026-12-06(Sun) 07:00:00
  WED_000000: Date.parse('2026-12-01T16:00:00.000Z'), // 2026-12-02(Wed) 00:00:00
}
const RESUME_AT = '2026-12-05T23:00:00.000Z' // 2026-12-06(Sun) 07:00 Asia/Taipei

function mockRes() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(k, v) {
      this.headers[k] = v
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
const CLOSE = {
  prices: { 2330: { close: 1000 }, 2317: { close: 200 } },
  date: '2026-12-04',
  basis: 'shioaji-raw',
}

/** FinMind rows good enough for the adapter to compute a snapshot (PER history, statements, revenue, price) */
function finmindRowsFor(dataset, code) {
  if (dataset === 'TaiwanStockPER')
    return Array.from({ length: 24 }, (_, i) => ({
      date: `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-15`,
      stock_id: code,
      PER: 15 + (i % 5),
      PBR: 2,
      dividend_yield: 3,
    }))
  if (dataset === 'TaiwanStockPrice')
    return [{ date: '2026-12-04', stock_id: code, close: 1000, open: 990, max: 1010, min: 980 }]
  return []
}

let finmindCalls
let onFinMind
// PD-12: a case that crosses midnight samples the same controllable clock it gives the governor,
// at the moment each request reaches the mock transport. Never the host wall clock.
let transportClock
const originalFetch = globalThis.fetch
beforeEach(() => {
  finmindCalls = []
  onFinMind = null
  transportClock = null
  markCronOutcomeMock.mockClear()
  writeValuationMock.mockClear()
  loadTrackedStocksMock.mockReset()
  readClosePricesMock.mockReset()
  globalThis.fetch = vi.fn(async (input, init) => {
    const url = new URL(String(input))
    if (!url.hostname.endsWith('finmindtrade.com'))
      throw new Error(`unexpected host ${url.hostname}`)
    finmindCalls.push({
      dataset: url.searchParams.get('dataset'),
      at: transportClock ? transportClock() : null,
    })
    if (onFinMind) return onFinMind(url, init)
    return new Response(
      JSON.stringify({
        status: 200,
        msg: 'success',
        data: finmindRowsFor(url.searchParams.get('dataset'), url.searchParams.get('data_id')),
      }),
      { status: 200 }
    )
  })
})
afterEach(() => {
  globalThis.fetch = originalFetch
  transportClock = null
})

describe('compute-valuations through the real adapter → governor → transport', () => {
  it.each([
    ['2026-12-06(Sun) 00:00:00', T.SUN_000000],
    ['2026-12-06(Sun) 06:59:59', T.SUN_065959],
  ])(
    '%s Asia/Taipei: zero FinMind transport, deferred, no write, marker untouched',
    async (_l, at) => {
      __setFinMindMaintenanceClockForTests(() => at)
      loadTrackedStocksMock.mockResolvedValue({
        trackedStocks: [
          { code: '2330', name: 'a', type: '股票' },
          { code: '2317', name: 'b', type: '股票' },
        ],
      })
      readClosePricesMock.mockResolvedValue(CLOSE)
      const res = mockRes()
      await computeValuationsHandler({ method: 'POST', headers: {} }, res)
      expect(finmindCalls).toEqual([])
      expect(res.statusCode).toBe(200)
      expect(res.payload).toMatchObject({
        deferred: 2,
        deferredReason: FINMIND_MAINTENANCE_REASON,
        resumeAt: RESUME_AT,
        succeeded: 0,
        failed: 0,
      })
      expect(writeValuationMock).not.toHaveBeenCalled()
      expect(markCronOutcomeMock).not.toHaveBeenCalled()
    }
  )

  it('R2 blocker 1: first PER times out at Sat 23:59:59.999; its 250 ms retry and every later request after midnight send nothing', async () => {
    let now = T.SAT_LAST
    // every maintenance-window check reads this clock; count the reads made once midnight has passed
    const guardReadsAfterMidnight = []
    __setFinMindMaintenanceClockForTests(() => {
      if (now >= T.SUN_000000) guardReadsAfterMidnight.push(now)
      return now
    })
    transportClock = () => now
    // PD-12 review: hold the first PER until the batch's other three requests have reached the mock before
    // midnight, so none of them is refused early and the batch can only settle through PER's real delayed
    // retry. The wait drains the event loop a bounded number of turns (no wall-clock sleep) and always ends.
    const BATCH = [
      'TaiwanStockPER',
      'TaiwanStockFinancialStatements',
      'TaiwanStockMonthRevenue',
      'TaiwanStockPrice',
    ]
    let perTimedOut = false
    let othersBeforeTimeout = null
    onFinMind = async (url, init) => {
      void init
      const dataset = url.searchParams.get('dataset')
      if (dataset === 'TaiwanStockPER' && finmindCalls.length === 1) {
        for (let turn = 0; turn < 50 && finmindCalls.length < BATCH.length; turn += 1)
          await new Promise((resolve) => setImmediate(resolve))
        othersBeforeTimeout = finmindCalls.slice(1).map((call) => call.dataset)
        // its own timeout signal fires, then midnight passes
        now = T.SUN_000000
        perTimedOut = true
        throw Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'TimeoutError',
        })
      }
      return new Response(JSON.stringify({ status: 200, msg: 'success', data: [] }), {
        status: 200,
      })
    }
    const summary = await collectValuationSnapshots({
      trackedStocks: [
        { code: '2330', name: 'a', type: '股票' },
        { code: '2317', name: 'b', type: '股票' },
      ],
      now: new Date(T.SAT_235959),
      pauseMs: 0,
      writeSnapshot: writeValuationMock,
      loadClosePrices: async () => CLOSE,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    // only the requests already sent before midnight left the process (≤ the 4 parallel first attempts,
    // all at Sat 23:59:59.999); the retry and stock 2 sent nothing
    expect(finmindCalls.length).toBeGreaterThanOrEqual(1)
    expect(finmindCalls.length).toBeLessThanOrEqual(4)
    for (const call of finmindCalls) {
      expect(typeof call.at).toBe('number')
      expect(call.at).toBeLessThan(T.SUN_000000)
    }
    expect(summary).toMatchObject({ succeeded: 0, failed: 0, deferred: 2, resumeAt: RESUME_AT })
    expect(writeValuationMock).not.toHaveBeenCalled()
    // the batch's other three were already sent before midnight, and the run settled only after PER's
    // delayed retry was checked against the window (the single check after midnight) and refused
    expect(perTimedOut).toBe(true)
    expect([...othersBeforeTimeout].sort()).toEqual(BATCH.slice(1).sort())
    expect(finmindCalls.map((call) => call.dataset).sort()).toEqual([...BATCH].sort())
    expect(guardReadsAfterMidnight).toEqual([T.SUN_000000])
  })

  it('R2 major 1: a close-price store EIO inside the window still fails (500 + failure marker), zero FinMind', async () => {
    __setFinMindMaintenanceClockForTests(() => T.SUN_000000)
    loadTrackedStocksMock.mockResolvedValue({
      trackedStocks: [{ code: '2330', name: 'a', type: '股票' }],
    })
    readClosePricesMock.mockRejectedValue(
      Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
    )
    const res = mockRes()
    await computeValuationsHandler({ method: 'POST', headers: {} }, res)
    expect(res.statusCode).toBe(500)
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'compute-valuations',
      expect.objectContaining({ produced: false })
    )
    expect(finmindCalls).toEqual([])
  })

  it('2026-12-06(Sun) 07:00 and weekday: the governed fetchers reach FinMind and the snapshot is written', async () => {
    for (const at of [T.SUN_070000, T.WED_000000]) {
      __setFinMindMaintenanceClockForTests(() => at)
      finmindCalls.length = 0
      writeValuationMock.mockClear()
      markCronOutcomeMock.mockClear()
      loadTrackedStocksMock.mockResolvedValue({
        trackedStocks: [{ code: '2330', name: 'a', type: '股票' }],
      })
      readClosePricesMock.mockResolvedValue(CLOSE)
      const res = mockRes()
      await computeValuationsHandler({ method: 'POST', headers: {} }, res)
      expect(finmindCalls.map((c) => c.dataset).sort()).toEqual([
        'TaiwanStockFinancialStatements',
        'TaiwanStockMonthRevenue',
        'TaiwanStockPER',
        'TaiwanStockPrice',
      ])
      expect(res.payload).toMatchObject({ processed: 1, succeeded: 1 })
      expect(writeValuationMock).toHaveBeenCalledTimes(1)
      expect(markCronOutcomeMock).toHaveBeenCalledWith(
        'compute-valuations',
        expect.objectContaining({ produced: true })
      )
    }
  })
})

describe('finmind-health handler through the transport (manual HTTP on the live host)', () => {
  const healthDeps = (overrides = {}) => ({
    writeHealthMarker: vi.fn(async () => {}),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    runCheck: (opts) =>
      import('../../../api/cron/finmind-health.js').then(({ runFinMindHealthCheck }) =>
        runFinMindHealthCheck({ ...opts, token: 'fixture', writeHealthMarker: vi.fn() })
      ),
    ...overrides,
  })

  it.each([
    ['2026-12-06(Sun) 00:00:00', T.SUN_000000],
    ['2026-12-06(Sun) 06:59:59', T.SUN_065959],
  ])('%s Asia/Taipei: zero user_info, no marker, HTTP 200 維護中', async (_l, at) => {
    __setFinMindMaintenanceClockForTests(() => at)
    const deps = healthDeps()
    const res = mockRes()
    await createFinMindHealthHandler(deps)({ method: 'GET' }, res)
    expect(finmindCalls).toEqual([])
    expect(deps.writeHealthMarker).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      deferred: true,
      status: 'maintenance',
      label: 'FinMind 維護中',
      resumeAt: RESUME_AT,
    })
  })

  it('outside the window a real failure keeps critical marker + HTTP 500 (positive control)', async () => {
    __setFinMindMaintenanceClockForTests(() => T.WED_000000)
    onFinMind = async () => new Response('boom', { status: 500 })
    const deps = healthDeps()
    const res = mockRes()
    await createFinMindHealthHandler(deps)({ method: 'GET' }, res)
    expect(finmindCalls).toHaveLength(1)
    expect(res.statusCode).toBe(500)
    expect(deps.writeHealthMarker).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'finmind-health-check-failed', severity: 'critical' })
    )
  })
})

describe('collect-daily-events news (governor → transport)', () => {
  it('2026-12-06(Sun) 00:00: zero news transport, counted as maintenance (not failure); weekday control sends once per code', async () => {
    const { fetchFinMindNewsEvents, resolveDailyEventsCronOutcome } =
      await import('../../../api/cron/collect-daily-events.js')
    __setFinMindMaintenanceClockForTests(() => T.SUN_000000)
    const stats = {}
    await fetchFinMindNewsEvents(['2330', '2454'], { stats })
    expect(finmindCalls).toEqual([])
    expect(stats).toMatchObject({ attempted: 2, failed: 0, maintenance: 2, resumeAt: RESUME_AT })
    // the window is not a "total outage" (the handler additionally skips write + marker on maintenance)
    expect(
      resolveDailyEventsCronOutcome({ eventCount: 0, finmindAttempted: 2, finmindFailed: 0 })
        .produced
    ).toBe(true)

    __setFinMindMaintenanceClockForTests(() => T.WED_000000)
    const weekday = {}
    await fetchFinMindNewsEvents(['2330', '2454'], { stats: weekday })
    expect(finmindCalls.map((c) => c.dataset)).toEqual(['TaiwanStockNews', 'TaiwanStockNews'])
    expect(weekday).toMatchObject({ attempted: 2, failed: 0, maintenance: 0 })
  })
})

describe('chips price series (focus-series) · R2 major 3', () => {
  it('a query that rejects synchronously in the window does not leave a settled promise for the key; 07:00 queries again', async () => {
    const { fetchChipPriceSeries } = await import('../../../api/_lib/chips/focus-series.js')
    const { createFinMindMaintenanceError } =
      await import('../../../api/_lib/finmind-maintenance.js')
    const opts = { startDate: '2026-11-20', endDate: '2026-12-04' }
    const refusing = vi.fn(() => {
      throw createFinMindMaintenanceError(T.SUN_065959)
    })
    const first = await fetchChipPriceSeries('9999', { ...opts, query: refusing })
    expect(first).toEqual({ rows: [], error: 'finmind_maintenance' })
    await Promise.resolve() // let the cleanup run
    const ok = vi.fn(async () => [{ date: '2026-12-04', close: 10 }])
    const second = await fetchChipPriceSeries('9999', { ...opts, query: ok })
    expect(ok).toHaveBeenCalledTimes(1)
    expect(second).toEqual({ rows: [{ date: '2026-12-04', close: 10 }], error: null })
  })

  it('through the real governor: window → finmind_maintenance with zero transport; 07:00 → fetched', async () => {
    const { fetchChipPriceSeries } = await import('../../../api/_lib/chips/focus-series.js')
    const opts = { startDate: '2026-11-21', endDate: '2026-12-04' }
    __setFinMindMaintenanceClockForTests(() => T.SUN_065959)
    expect(await fetchChipPriceSeries('8888', opts)).toEqual({
      rows: [],
      error: 'finmind_maintenance',
    })
    expect(finmindCalls).toEqual([])
    __setFinMindMaintenanceClockForTests(() => T.SUN_070000)
    const resumed = await fetchChipPriceSeries('8888', opts)
    expect(finmindCalls).toHaveLength(1)
    expect(resumed.error).toBeNull()
  })
})
