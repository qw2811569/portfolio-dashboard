// PD-8 R3 counterexamples (verdict 757be218): wrong-stock valuation writes, valuation retry / throttle
// isolation, and maintenance refusals draining governor quota. Real handler → real valuation adapter →
// real valuation upstream fetchers / real governor → single FinMind transport. Only the outbound fetch,
// stores and markers are fixtures; every assertion is an observable effect (fetch calls, stored bytes,
// markers, silent-drop records, governor counters).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __setFinMindMaintenanceClockForTests } from '../../../api/_lib/finmind-maintenance.js'
import { _resetRetrySpacingForTest } from '../../../api/_lib/retry-with-backoff.js'
import { formatTaipeiDate } from '../../../src/lib/datetime.js'

const {
  markCronOutcomeMock,
  loadTrackedStocksMock,
  readClosePricesMock,
  store,
  recordSilentDropMock,
  lastSuccess,
} = vi.hoisted(() => ({
  markCronOutcomeMock: vi.fn().mockResolvedValue(undefined),
  lastSuccess: new Map(),
  loadTrackedStocksMock: vi.fn(),
  readClosePricesMock: vi.fn(),
  store: new Map(),
  recordSilentDropMock: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../../../api/cron/collect-target-prices.js', () => ({
  isAuthorized: () => true,
  resolveRequestOrigin: () => 'http://x',
  isSkippedInstrumentType: () => false,
  loadTrackedStocks: loadTrackedStocksMock,
}))
vi.mock('../../../api/_lib/close-price-store.js', () => ({ readClosePrices: readClosePricesMock }))
// R4: the REAL marker logic (spied) over an in-memory last-success store, so marker bytes can be read back
vi.mock('../../../src/lib/cronLastSuccess.js', async (importOriginal) => {
  const actual = await importOriginal()
  markCronOutcomeMock.mockImplementation((job, options) => actual.markCronOutcome(job, options))
  return { ...actual, markCronOutcome: markCronOutcomeMock }
})
vi.mock('../../../api/_lib/last-success-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readLastSuccess: vi.fn(async (job) => lastSuccess.get(job) ?? null),
  writeLastSuccess: vi.fn(async (job, _key, payload) => {
    lastSuccess.set(job, JSON.parse(JSON.stringify(payload)))
  }),
}))
vi.mock('../../../api/_lib/blob-tokens.js', () => ({ getPrivateBlobToken: () => 'test-token' }))
// an in-memory valuation store: the test reads back exactly what the handler wrote
vi.mock('../../../api/_lib/valuation-store.js', () => ({
  writeValuationSnapshot: vi.fn(async (code, snapshot) => {
    store.set(code, JSON.parse(JSON.stringify(snapshot)))
    return { ok: true }
  }),
}))
vi.mock('../../../api/_lib/silentDropLog.js', () => ({ recordSilentDrop: recordSilentDropMock }))

import computeValuationsHandler from '../../../api/cron/compute-valuations.js'
// the SAME governor module instance the API process shares between routes (static import, never reset)
import {
  getFinMindGovernorState as sharedGovernorState,
  queryFinMindDataset as sharedQuery,
} from '../../../api/_lib/finmind-governor.js'

const T = {
  SAT_LAST: Date.parse('2026-12-05T15:59:59.999Z'), // 2026-12-05(Sat) 23:59:59.999 Asia/Taipei
  SUN_000000: Date.parse('2026-12-05T16:00:00.000Z'), // 2026-12-06(Sun) 00:00:00
  SUN_065959: Date.parse('2026-12-05T22:59:59.000Z'), // 2026-12-06(Sun) 06:59:59
  SUN_070000: Date.parse('2026-12-05T23:00:00.000Z'), // 2026-12-06(Sun) 07:00:00
  WED_120000: Date.parse('2026-12-02T04:00:00.000Z'), // 2026-12-02(Wed) 12:00:00
}

function mockRes() {
  return {
    statusCode: 200,
    payload: null,
    setHeader() {},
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
const CLOSE = { prices: { 2330: { close: 1000 } }, date: '2026-12-01', basis: 'shioaji-raw' }
const PRIOR = {
  code: '2330',
  computedAt: '2026-11-30T22:00:00.000Z',
  currentPrice: 990,
  marker: 'prior',
}

function rows(dataset, id) {
  if (dataset === 'TaiwanStockPER')
    return Array.from({ length: 24 }, (_, i) => ({
      date: `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-15`,
      stock_id: id,
      PER: 15 + (i % 5),
      PBR: 2,
      dividend_yield: 3,
    }))
  if (dataset === 'TaiwanStockPrice')
    return [
      {
        date: '2026-12-01',
        stock_id: id,
        close: id === '2330' ? 1000 : 1500,
        open: 1,
        max: 1,
        min: 1,
      },
    ]
  return []
}
const ok = (payload) =>
  new Response(JSON.stringify({ status: 200, msg: 'success', ...payload }), { status: 200 })

let calls
let respond
const originalFetch = globalThis.fetch
beforeEach(() => {
  calls = []
  respond = null
  store.clear()
  store.set('2330', PRIOR)
  lastSuccess.clear()
  markCronOutcomeMock.mockClear()
  recordSilentDropMock.mockClear()
  loadTrackedStocksMock.mockReset()
  readClosePricesMock.mockReset()
  loadTrackedStocksMock.mockResolvedValue({
    trackedStocks: [{ code: '2330', name: 'a', type: '股票' }],
  })
  readClosePricesMock.mockResolvedValue(CLOSE)
  _resetRetrySpacingForTest()
  globalThis.fetch = vi.fn(async (input) => {
    const url = new URL(String(input))
    if (!url.hostname.endsWith('finmindtrade.com'))
      throw new Error(`unexpected host ${url.hostname}`)
    const dataset = url.searchParams.get('dataset')
    const id = url.searchParams.get('data_id')
    calls.push({ dataset, id, at: Date.now() })
    if (respond) {
      const custom = await respond(dataset, id, calls.filter((c) => c.dataset === dataset).length)
      if (custom) return custom
    }
    return ok({ data: rows(dataset, id) })
  })
})
afterEach(() => {
  globalThis.fetch = originalFetch
})

const run = async () => {
  const res = mockRes()
  await computeValuationsHandler({ method: 'POST', headers: {} }, res)
  return res
}
const markedProduced = () => markCronOutcomeMock.mock.calls.map(([, o]) => o.produced)

describe('R3 blocker: a valuation for 2330 is never written from another stock’s data', () => {
  beforeEach(() => __setFinMindMaintenanceClockForTests(() => T.WED_120000))

  it('HTTP 200 price payload naming 2454 (code + rows): zero write, prior snapshot intact, failure marker only', async () => {
    respond = (dataset) =>
      dataset === 'TaiwanStockPrice' ? ok({ code: '2454', data: rows(dataset, '2454') }) : null
    const res = await run()
    expect(res.payload).toMatchObject({ processed: 1, succeeded: 0, failed: 1 })
    expect(store.get('2330')).toEqual(PRIOR)
    expect(markedProduced()).toEqual([false])
  })

  it('rows naming 2454 without a payload code (and a PER payload naming 2454): still zero write', async () => {
    for (const bad of ['TaiwanStockPrice', 'TaiwanStockPER']) {
      store.set('2330', PRIOR)
      markCronOutcomeMock.mockClear()
      respond = (dataset) => (dataset === bad ? ok({ data: rows(dataset, '2454') }) : null)
      const res = await run()
      expect(res.payload).toMatchObject({ succeeded: 0, failed: 1 })
      expect(store.get('2330')).toEqual(PRIOR)
      expect(markedProduced()).toEqual([false])
    }
  })

  it('a price payload naming 2454 whose rows carry no stock_id: the payload code alone rejects it, zero write', async () => {
    respond = (dataset) =>
      dataset === 'TaiwanStockPrice'
        ? ok({ code: '2454', data: [{ date: '2026-12-01', close: 1500, open: 1, max: 1, min: 1 }] })
        : null
    const res = await run()
    expect(res.payload).toMatchObject({ succeeded: 0, failed: 1 })
    expect(store.get('2330')).toEqual(PRIOR)
    expect(markedProduced()).toEqual([false])
  })

  it('a non-array data payload is a schema failure: zero write', async () => {
    respond = (dataset) => (dataset === 'TaiwanStockPER' ? ok({ data: { not: 'rows' } }) : null)
    const res = await run()
    expect(res.payload).toMatchObject({ succeeded: 0, failed: 1 })
    expect(store.get('2330')).toEqual(PRIOR)
  })

  it('control: the right stock writes a fresh snapshot with its own price and dates, success marker', async () => {
    const res = await run()
    expect(res.payload).toMatchObject({ processed: 1, succeeded: 1, failed: 0 })
    const written = store.get('2330')
    expect(written.marker).toBeUndefined()
    expect(written.code).toBe('2330')
    expect(written.currentPrice).toBe(1000)
    expect(markedProduced()).toEqual([true])
  })
})

describe('R3 major: valuation retry / concurrency / throttle isolation on a normal day', () => {
  beforeEach(() => __setFinMindMaintenanceClockForTests(() => T.WED_120000))

  it('PER first answers 503, the retry succeeds: snapshot written', async () => {
    respond = (dataset, _id, n) =>
      dataset === 'TaiwanStockPER' && n === 1 ? new Response('busy', { status: 503 }) : null
    const res = await run()
    expect(calls.filter((c) => c.dataset === 'TaiwanStockPER')).toHaveLength(2)
    expect(res.payload).toMatchObject({ succeeded: 1, failed: 0 })
    expect(store.get('2330').marker).toBeUndefined()
  }, 20_000)

  it('valuation PER 429 does not block an unrelated governor dataset (news) afterwards', async () => {
    respond = (dataset) =>
      dataset === 'TaiwanStockPER' ? new Response('slow down', { status: 429 }) : null
    const res = await run()
    expect(res.payload).toMatchObject({ succeeded: 0, failed: 1 })
    expect(sharedGovernorState().globalBlockedUntil).toBe(0)
    expect(sharedGovernorState().blockedUntilByDataset).toEqual({})
    const before = calls.length
    await expect(sharedQuery('news', { code: '2330' })).resolves.toEqual([])
    expect(calls.length).toBe(before + 1)
  }, 30_000)

  it('every dispatch passes the transport: a 503 at Sat 23:59:59.999 whose retry wakes after midnight is not re-sent', async () => {
    const { fetchValuationCustomDataset } =
      await import('../../../api/_lib/finmind-valuation-upstream.js')
    let now = T.SAT_LAST
    __setFinMindMaintenanceClockForTests(() => now)
    respond = () => {
      now = T.SUN_000000
      return new Response('busy', { status: 503 })
    }
    await expect(
      fetchValuationCustomDataset('TaiwanStockPER', { code: '2330', startDate: '2026-01-01' })
    ).rejects.toMatchObject({ name: 'FinMindMaintenanceError' })
    expect(calls).toHaveLength(1)
  }, 20_000)

  it('inside the window the refusal is immediate: not retried with backoff (no 1 s+ wait), zero transport', async () => {
    const { fetchValuationCustomDataset } =
      await import('../../../api/_lib/finmind-valuation-upstream.js')
    __setFinMindMaintenanceClockForTests(() => T.SUN_000000)
    const started = performance.now()
    await expect(
      fetchValuationCustomDataset('TaiwanStockPER', { code: '2330', startDate: '2026-01-01' })
    ).rejects.toMatchObject({ name: 'FinMindMaintenanceError' })
    expect(performance.now() - started).toBeLessThan(500)
    expect(calls).toEqual([])
  })

  it('a request that waited for a slot and wakes after midnight is refused at dispatch (zero transport)', async () => {
    const { fetchValuationCustomDataset, _getValuationUpstreamSlotStateForTest } =
      await import('../../../api/_lib/finmind-valuation-upstream.js')
    let now = T.SAT_LAST
    __setFinMindMaintenanceClockForTests(() => now)
    const releases = []
    respond = () => new Promise((resolve) => releases.push(() => resolve(ok({ data: [] }))))
    const holders = Array.from({ length: 6 }, (_, i) =>
      fetchValuationCustomDataset('TaiwanStockPrice', { code: String(1000 + i) })
    )
    await vi.waitFor(() => expect(calls).toHaveLength(6))
    const waiter = fetchValuationCustomDataset('TaiwanStockPrice', { code: '2330' })
    expect(_getValuationUpstreamSlotStateForTest().pending).toBe(1)
    now = T.SUN_000000 // midnight passes while it waits for a slot
    releases.forEach((release) => release())
    await Promise.all(holders)
    await expect(waiter).rejects.toMatchObject({ name: 'FinMindMaintenanceError' })
    expect(calls).toHaveLength(6)
  })
})

describe('R3 major: maintenance refusals take no governor quota, set no cooldown, record nothing', () => {
  let gov
  beforeEach(async () => {
    vi.resetModules()
    gov = await import('../../../api/_lib/finmind-governor.js')
    recordSilentDropMock.mockClear()
  })

  it('1,601 calls at 2026-12-06(Sun) 06:59:59 on one instance: zero transport, bucket untouched, zero silent-drop; 07:00 sends at once', async () => {
    __setFinMindMaintenanceClockForTests(() => T.SUN_065959)
    const tokensBefore = gov.getFinMindGovernorState().tokens
    const results = await Promise.allSettled(
      Array.from({ length: 1601 }, () => gov.queryFinMindDataset('price', { code: '2330' }))
    )
    expect(
      results.every((r) => r.status === 'rejected' && r.reason?.name === 'FinMindMaintenanceError')
    ).toBe(true)
    expect(calls).toEqual([])
    expect(recordSilentDropMock).not.toHaveBeenCalled()
    const state = gov.getFinMindGovernorState()
    expect(state.tokens).toBeGreaterThanOrEqual(tokensBefore)
    expect(state.globalBlockedUntil).toBe(0)
    expect(state.blockedUntilByDataset).toEqual({})

    __setFinMindMaintenanceClockForTests(() => T.SUN_070000)
    await expect(gov.queryFinMindDataset('price', { code: '2330' })).resolves.toHaveLength(1)
    expect(calls).toHaveLength(1)
  })

  it('admitted at Sat 23:59:59.999, refused at dispatch after midnight: zero transport and the token is given back', async () => {
    let now = T.SAT_LAST
    __setFinMindMaintenanceClockForTests(() => now)
    const original = AbortSignal.timeout
    AbortSignal.timeout = (ms) => {
      now = T.SUN_000000 // midnight passes between admission and dispatch
      return original.call(AbortSignal, ms)
    }
    try {
      const tokensBefore = gov.getFinMindGovernorState().tokens
      await expect(gov.queryFinMindDataset('price', { code: '2330' })).rejects.toMatchObject({
        name: 'FinMindMaintenanceError',
      })
      expect(calls).toEqual([])
      expect(gov.getFinMindGovernorState().tokens).toBeGreaterThanOrEqual(tokensBefore)
      expect(recordSilentDropMock).not.toHaveBeenCalled()
    } finally {
      AbortSignal.timeout = original
    }
  })

  it('control: a real 429 on a weekday still sets the account lock and is recorded (original semantics)', async () => {
    __setFinMindMaintenanceClockForTests(() => T.WED_120000)
    respond = () => new Response('Too Many Requests', { status: 429 })
    await expect(gov.queryFinMindDataset('price', { code: '2330' })).rejects.toMatchObject({
      code: 'rate_limited',
      status: 429,
    })
    expect(recordSilentDropMock).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'rate_limited' })
    )
    await expect(gov.queryFinMindDataset('news', { code: '2330' })).rejects.toMatchObject({
      code: 'rate_limited_cached',
    })
    expect(calls).toHaveLength(1)
  })

  it('control: a close-price store EIO on a weekday still fails the valuation run (500 + failure marker)', async () => {
    __setFinMindMaintenanceClockForTests(() => T.WED_120000)
    readClosePricesMock.mockRejectedValue(Object.assign(new Error('EIO'), { code: 'EIO' }))
    const res = await run()
    expect(res.statusCode).toBe(500)
    expect(markedProduced()).toEqual([false])
    expect(store.get('2330')).toEqual(PRIOR)
  })
})

describe('R4: PER / price stock identity — payload and EVERY row, both `code` and `stock_id`', () => {
  // request 2330. Sentinel: the stored snapshot says currentPrice 97; the wrong stock trades at 733.
  const PRIOR_MARKER = {
    job: 'compute-valuations',
    lastSuccessAt: '2026-11-30T22:00:00.000Z',
    lastAttemptAt: '2026-11-30T22:00:00.000Z',
    lastAttemptStatus: 'success',
  }
  const SENTINEL = {
    code: '2330',
    computedAt: '2026-11-30T22:00:00.000Z',
    currentPrice: 97,
    marker: 'sentinel',
  }
  // the close store has no 2330 quote, so the written currentPrice comes from the FinMind price rows
  const CLOSE_WITHOUT_2330 = {
    prices: { 9999: { close: 5 } },
    date: '2026-12-01',
    basis: 'shioaji-raw',
  }
  // the handler resolves the close-price date from the real wall clock (its own `now`), and the FinMind price
  // fallback must be for that same date — so the fixture rows use it (the maintenance clock is separate)
  const resolvedDay = () => formatTaipeiDate(new Date())
  const priceRow = (fields) => ({
    date: resolvedDay(),
    close: 733,
    open: 1,
    max: 1,
    min: 1,
    ...fields,
  })
  const perRows = (fields, n = 24) =>
    Array.from({ length: n }, (_, i) => ({
      date: `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-15`,
      PER: 40,
      PBR: 2,
      dividend_yield: 3,
      ...(typeof fields === 'function' ? fields(i) : fields),
    }))
  const good2330Price = (fields = { stock_id: '2330' }) => [priceRow({ ...fields, close: 1000 })]

  beforeEach(() => {
    __setFinMindMaintenanceClockForTests(() => T.WED_120000)
    store.set('2330', SENTINEL)
    lastSuccess.set('compute-valuations', PRIOR_MARKER)
    readClosePricesMock.mockResolvedValue(CLOSE_WITHOUT_2330)
  })

  const serve = (dataset, payload) => {
    respond = (requested) => (requested === dataset ? ok(payload) : null)
  }
  const expectRejectedUntouched = async () => {
    const res = await run()
    expect(res.payload).toMatchObject({ processed: 1, succeeded: 0, failed: 1 })
    expect(store.get('2330')).toEqual(SENTINEL) // 97 stays, never 733
    expect(markedProduced()).toEqual([false]) // zero success marker (the contract's failure marker only)
    expect(lastSuccess.get('compute-valuations')).toMatchObject({
      lastSuccessAt: PRIOR_MARKER.lastSuccessAt, // old lastSuccessAt kept
      lastAttemptStatus: 'failed',
    })
  }

  const NEGATIVE = {
    TaiwanStockPrice: [
      ['① row code 2454 only', { data: [priceRow({ code: '2454' })] }],
      ['② row stock_id 2330 + code 2454', { data: [priceRow({ stock_id: '2330', code: '2454' })] }],
      ['② row stock_id 2454 + code 2330', { data: [priceRow({ stock_id: '2454', code: '2330' })] }],
      ['③ payload stock_id 2454 only', { stock_id: '2454', data: good2330Price() }],
      [
        '③ payload code 2330 vs stock_id 2454',
        { code: '2330', stock_id: '2454', data: good2330Price() },
      ],
      [
        '④ payload + first row right, a later row code 2454',
        {
          code: '2330',
          data: [...good2330Price(), priceRow({ date: '2026-11-30', code: '2454' })],
        },
      ],
      [
        '④ first row right, a later row stock_id 2454',
        { data: [...good2330Price(), priceRow({ date: '2026-11-30', stock_id: '2454' })] },
      ],
      ['⑤ non-object row [3]', { data: [3] }],
      ['⑤ a valid row followed by null', { data: [...good2330Price(), null] }],
      ['⑤ array row', { data: [['2026-12-02', 733]] }],
      [
        'leading zero is text: numeric 2330 ok but "02330" is another code',
        { data: [priceRow({ code: '02330' })] },
      ],
    ],
    TaiwanStockPER: [
      ['① row code 2454 only', { data: perRows({ code: '2454' }) }],
      ['② row stock_id 2330 + code 2454', { data: perRows({ stock_id: '2330', code: '2454' }) }],
      ['② row stock_id 2454 + code 2330', { data: perRows({ stock_id: '2454', code: '2330' }) }],
      ['③ payload stock_id 2454 only', { stock_id: '2454', data: perRows({ stock_id: '2330' }) }],
      [
        '③ payload code 2330 vs stock_id 2454',
        { code: '2330', stock_id: '2454', data: perRows({}) },
      ],
      [
        '④ first rows right, the last row code 2454',
        { code: '2330', data: perRows((i) => (i === 23 ? { code: '2454' } : { code: '2330' })) },
      ],
      [
        '④ first rows right, the last row stock_id 2454',
        { data: perRows((i) => (i === 23 ? { stock_id: '2454' } : { stock_id: '2330' })) },
      ],
      ['⑤ non-object row [3]', { data: [3] }],
      ['⑤ valid rows followed by a string', { data: [...perRows({ stock_id: '2330' }), 'x'] }],
    ],
  }

  for (const [dataset, cases] of Object.entries(NEGATIVE)) {
    it.each(cases)(
      `${dataset} %s → whole response rejected, sentinel kept, no success marker`,
      async (_l, payload) => {
        serve(dataset, payload)
        await expectRejectedUntouched()
      }
    )
  }

  const POSITIVE = [
    [
      'all four places name 2330',
      { code: '2330', stock_id: '2330', data: good2330Price({ code: '2330', stock_id: '2330' }) },
      { code: '2330', stock_id: '2330', data: perRows({ code: '2330', stock_id: '2330' }) },
    ],
    [
      'rows carry only stock_id',
      { data: good2330Price({ stock_id: '2330' }) },
      { data: perRows({ stock_id: '2330' }) },
    ],
    [
      'rows carry only code',
      { data: good2330Price({ code: '2330' }) },
      { data: perRows({ code: '2330' }) },
    ],
    [
      'payload code only, rows without identity',
      { code: '2330', data: good2330Price({}) },
      { code: '2330', data: perRows({}) },
    ],
    [
      'no identity anywhere (as accepted before)',
      { data: good2330Price({}) },
      { data: perRows({}) },
    ],
    [
      'numeric identity 2330',
      { code: 2330, data: good2330Price({ stock_id: 2330 }) },
      { data: perRows({ stock_id: 2330 }) },
    ],
  ]
  it.each(POSITIVE)(
    'legal: %s → written with 2330’s own price (1000) and PER rows (24), success marker',
    async (_l, pricePayload, perPayload) => {
      respond = (requested) =>
        requested === 'TaiwanStockPrice'
          ? ok(pricePayload)
          : requested === 'TaiwanStockPER'
            ? ok(perPayload)
            : null
      const res = await run()
      expect(res.payload).toMatchObject({ processed: 1, succeeded: 1, failed: 0 })
      const written = store.get('2330')
      expect(written.marker).toBeUndefined()
      expect(written.code).toBe('2330')
      expect(written.currentPrice).toBe(1000)
      expect(written.sampleSize).toBe(24)
      expect(markedProduced()).toEqual([true])
      expect(lastSuccess.get('compute-valuations').lastSuccessAt).not.toBe(
        PRIOR_MARKER.lastSuccessAt
      )
    }
  )

  it('"checking row.stock_id is enough" is false: a row with the right stock_id but code 2454 must still be rejected', async () => {
    serve('TaiwanStockPrice', { data: [priceRow({ stock_id: '2330', code: '2454' })] })
    await expectRejectedUntouched()
  })
})

describe('R4: identity is compared as text (leading zeros are never erased)', () => {
  beforeEach(() => __setFinMindMaintenanceClockForTests(() => T.WED_120000))
  it('request 0050: a numeric stock_id 50 is another code and rejected; the string "0050" is accepted', async () => {
    const { fetchValuationCustomDataset } =
      await import('../../../api/_lib/finmind-valuation-upstream.js')
    respond = () => ok({ data: [{ date: '2026-12-01', stock_id: 50, close: 150 }] })
    await expect(
      fetchValuationCustomDataset('TaiwanStockPrice', { code: '0050' })
    ).rejects.toMatchObject({
      code: 'upstream_schema_error',
    })
    respond = () => ok({ data: [{ date: '2026-12-01', stock_id: '0050', close: 150 }] })
    await expect(
      fetchValuationCustomDataset('TaiwanStockPrice', { code: '0050' })
    ).resolves.toHaveLength(1)
  })
})
