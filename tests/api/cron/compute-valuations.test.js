// @ts-check
import { beforeEach, describe, expect, it, vi } from 'vitest'

import handler, { collectValuationSnapshots } from '../../../api/cron/compute-valuations.js'

// RC2 handler-path mocks (added 2026-07-13): drive the default export so we can
// observe the 3-state freshness marker. These mocks do NOT affect the existing
// collectValuationSnapshots test below, which injects its own loadClosePrices /
// computeSnapshot / writeSnapshot and never reaches these modules.
const { markCronOutcomeMock, loadTrackedStocksMock, fetchValuationMock, readClosePricesMock } =
  vi.hoisted(() => ({
    markCronOutcomeMock: vi.fn().mockResolvedValue(undefined),
    loadTrackedStocksMock: vi.fn(),
    fetchValuationMock: vi.fn(),
    readClosePricesMock: vi.fn(),
  }))

vi.mock('../../../api/cron/collect-target-prices.js', () => ({
  isAuthorized: () => true,
  resolveRequestOrigin: () => 'http://x',
  isSkippedInstrumentType: () => false,
  loadTrackedStocks: loadTrackedStocksMock,
}))

vi.mock('../../../api/_lib/close-price-store.js', () => ({
  readClosePrices: readClosePricesMock,
}))

vi.mock('../../../src/lib/dataAdapters/finmindValuationAdapter.js', () => ({
  fetchHistoricalPerBandValuation: fetchValuationMock,
}))

vi.mock('../../../src/lib/cronLastSuccess.js', () => ({
  markCronOutcome: markCronOutcomeMock,
}))

vi.mock('../../../api/_lib/last-success-store.js', () => ({
  readLastSuccess: vi.fn().mockResolvedValue(null),
  writeLastSuccess: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../../api/_lib/blob-tokens.js', () => ({
  getPrivateBlobToken: () => 'test-token',
}))

describe('api/cron/compute-valuations', () => {
  it('resolves one Shioaji close-price snapshot and injects per-code currentPrice quotes', async () => {
    const loadClosePrices = vi.fn(async (date) => ({
      date,
      asOf: `${date}T13:30:00+08:00`,
      basis: 'shioaji-raw',
      prices: {
        2330: { close: 950, ts: `${date}T13:30:00+08:00`, exchange: 'TSE' },
        8069: { close: 225, ts: `${date}T13:30:00+08:00`, exchange: 'OTC' },
      },
    }))
    const computeSnapshot = vi.fn(async (code, options) => ({
      code,
      method: 'historical-per-band',
      sampleSize: 30,
      confidence: 'low',
      injectedPrice: options.currentPriceQuote?.price ?? null,
    }))
    const writeSnapshot = vi.fn(async () => undefined)

    const summary = await collectValuationSnapshots({
      trackedStocks: [
        { code: '2330', name: '台積電', type: '股票' },
        { code: '8069', name: '元太', type: '股票' },
      ],
      now: new Date('2026-07-03T08:10:00+08:00'),
      pauseMs: 0,
      loadClosePrices,
      computeSnapshot,
      writeSnapshot,
      logger: { info: vi.fn(), error: vi.fn() },
    })

    expect(loadClosePrices).toHaveBeenCalledTimes(1)
    expect(loadClosePrices).toHaveBeenCalledWith('2026-07-03')
    expect(computeSnapshot).toHaveBeenNthCalledWith(
      1,
      '2330',
      expect.objectContaining({
        currentPriceResolvedDate: '2026-07-03',
        currentPriceRequestedDate: '2026-07-03',
        currentPriceQuote: expect.objectContaining({
          price: 950,
          source: 'shioaji',
          basis: 'shioaji-raw',
          asOf: '2026-07-03',
          exchange: 'TSE',
        }),
      })
    )
    expect(computeSnapshot).toHaveBeenNthCalledWith(
      2,
      '8069',
      expect.objectContaining({
        currentPriceResolvedDate: '2026-07-03',
        currentPriceRequestedDate: '2026-07-03',
        currentPriceQuote: expect.objectContaining({
          price: 225,
          source: 'shioaji',
          basis: 'shioaji-raw',
          asOf: '2026-07-03',
          exchange: 'OTC',
        }),
      })
    )
    expect(writeSnapshot).toHaveBeenCalledTimes(2)
    expect(summary).toEqual({ processed: 2, succeeded: 2, failed: 0, skipped: 0 })
  })
})

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader: vi.fn(function setHeader(key, value) {
      this.headers[key] = value
    }),
    status: vi.fn(function status(code) {
      this.statusCode = code
      return this
    }),
    json: vi.fn(function json(payload) {
      this.payload = payload
      return this
    }),
    end: vi.fn(function end() {
      return this
    }),
  }
}

// RC2 freshness-contract tests (2026-07-13): the default handler must mark the
// 'compute-valuations' cron marker as a FAILURE (produced:false) rather than
// advancing lastSuccessAt when a whole run produced nothing. Pre-RC2 the handler
// called markCronSuccess unconditionally on completion and wrote NO marker in the
// catch block — so both assertions below can only pass on the new 3-state code.
describe('api/cron/compute-valuations handler freshness marker (RC2)', () => {
  beforeEach(() => {
    markCronOutcomeMock.mockClear()
    loadTrackedStocksMock.mockReset()
    fetchValuationMock.mockReset()
    readClosePricesMock.mockReset()
  })

  it('marks FAILURE (produced:false) when every tracked stock valuation throws (total-failure path)', async () => {
    loadTrackedStocksMock.mockResolvedValue({
      trackedStocks: [{ code: '2330', name: 'x', type: '股票' }],
    })
    // Usable close-price snapshot so the pre-loop price resolve succeeds and we
    // actually enter the per-stock try/catch loop (where the adapter blows up).
    readClosePricesMock.mockResolvedValue({
      prices: { 2330: { close: 1000, exchange: 'TSE' } },
      date: '2026-07-10',
      basis: 'shioaji-raw',
    })
    fetchValuationMock.mockRejectedValue(new Error('adapter down'))

    const res = createMockResponse()
    await handler({ method: 'POST', headers: {} }, res)

    // Load-bearing: the run still completes (200) with an all-failed summary, so
    // the ONLY signal of the outage is the produced:false marker below.
    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({ processed: 1, succeeded: 0, failed: 1 })
    // Marker was actually written (not 0 times) AND written as a failure.
    expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'compute-valuations',
      expect.objectContaining({ produced: false })
    )
  })

  it('marks FAILURE (produced:false) and returns 500 when loadTrackedStocks throws (handler catch path)', async () => {
    loadTrackedStocksMock.mockRejectedValue(new Error('tracked-stock load down'))

    const res = createMockResponse()
    await handler({ method: 'POST', headers: {} }, res)

    expect(res.statusCode).toBe(500)
    // Pre-RC2 the catch block wrote no marker at all — this call proves the new
    // catch-path markCronOutcome({produced:false}) fired.
    expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'compute-valuations',
      expect.objectContaining({ produced: false })
    )
  })

  it('preserves a close-price read-error cause on the handler failure-marker + 500 path', async () => {
    const cause = new Error('valuation close-price storage down')
    loadTrackedStocksMock.mockResolvedValue({
      trackedStocks: [{ code: '2330', name: 'x', type: '股票' }],
    })
    readClosePricesMock.mockRejectedValue(cause)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    const res = createMockResponse()
    await handler({ method: 'POST', headers: {} }, res)

    expect(res.statusCode).toBe(500)
    expect(res.payload).toEqual({ error: 'valuation close-price storage down' })
    expect(fetchValuationMock).not.toHaveBeenCalled()
    expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'compute-valuations',
      expect.objectContaining({ produced: false, error: cause })
    )
    consoleError.mockRestore()
  })
})
