import { describe, it, expect, vi } from 'vitest'
import { createB2InputsFetcher } from '../../scripts/lib/podcast-b2-inputs.mjs'

// A twse equity registry row (real TaiwanStockInfo shape) + a matching listing date,
// so `buildB2Identity` certifies status:'ok'. Sources stay `{}` so the normalizer
// legitimately stays `incomplete` (a full 'complete' path is exercised by the
// normalizer's own suite); here we prove the ORCHESTRATION wiring + fail-closedness.
const infoRow = { industry_category: '電子工業', stock_id: '2330', stock_name: '台積電', type: 'twse', date: '2026-07-23' }
const CTX = { startDate: '2024-06-25', podcastDate: '2026-07-17', joinDate: '2025-01-02', asOfDate: '2026-07-17' }
const stock = { code: '2330' }

function deps(over = {}) {
  return {
    fetchOfficialTables: vi.fn(async () => ({ sources: {} })),
    fetchStockInfo: vi.fn(async () => [infoRow]),
    fetchFirstTradingDate: vi.fn(async () => '2010-01-04'),
    fetchOhlcBoundary: vi.fn(async () => ({ complete: true, rows: [{ date: '2025-01-03', open: 1000, close: 1010 }] })),
    ...over,
  }
}

describe('createB2InputsFetcher — B2 shadow input orchestrator', () => {
  it('fetches the official corporate-action tables ONCE per run window across many stocks', async () => {
    const d = deps()
    const fetchB2Inputs = createB2InputsFetcher(d)
    await fetchB2Inputs({ code: '2330' }, CTX)
    await fetchB2Inputs({ code: '2317' }, CTX)
    await fetchB2Inputs({ code: '2330' }, CTX)
    expect(d.fetchOfficialTables).toHaveBeenCalledTimes(1)
    expect(d.fetchOfficialTables).toHaveBeenCalledWith({ startDate: CTX.startDate, endDate: CTX.podcastDate })
    // per-stock fetchers still run per call
    expect(d.fetchStockInfo).toHaveBeenCalledTimes(3)
  })

  it('threads OHLC boundary through to b2OhlcRows / b2OhlcComplete', async () => {
    const fetchB2Inputs = createB2InputsFetcher(deps())
    const out = await fetchB2Inputs(stock, CTX)
    expect(out.b2OhlcComplete).toBe(true)
    expect(out.b2OhlcRows).toEqual([{ date: '2025-01-03', open: 1000, close: 1010 }])
    // OHLC boundary is per-stock (join..asOf), NOT the run window
    expect(out.officialFactorEvents).toHaveProperty('coverage')
  })

  it('empty official sources → officialFactorEvents coverage incomplete (never fabricates complete)', async () => {
    const fetchB2Inputs = createB2InputsFetcher(deps())
    const out = await fetchB2Inputs(stock, CTX)
    expect(out.officialFactorEvents.coverage).toBe('incomplete')
    expect(Array.isArray(out.officialFactorEvents.events)).toBe(true)
  })

  it('OHLC fetch THROWS → b2OhlcRows null + incomplete, but factor events still computed (granular fail-closed)', async () => {
    const fetchB2Inputs = createB2InputsFetcher(deps({ fetchOhlcBoundary: vi.fn(async () => { throw new Error('twse down') }) }))
    const out = await fetchB2Inputs(stock, CTX)
    expect(out.b2OhlcRows).toBe(null)
    expect(out.b2OhlcComplete).toBe(false)
    expect(out.officialFactorEvents).toHaveProperty('coverage') // events path unaffected
  })

  it('official-tables fetch THROWS → empty sources → incomplete (batch not rejected)', async () => {
    const fetchB2Inputs = createB2InputsFetcher(deps({ fetchOfficialTables: vi.fn(async () => { throw new Error('rwd 500') }) }))
    const out = await fetchB2Inputs(stock, CTX)
    expect(out.officialFactorEvents.coverage).toBe('incomplete')
    // OHLC still resolves independently
    expect(out.b2OhlcComplete).toBe(true)
  })

  it('OHLC returns junk (non-array rows) → b2OhlcRows null, complete false', async () => {
    const fetchB2Inputs = createB2InputsFetcher(deps({ fetchOhlcBoundary: vi.fn(async () => ({ complete: 'yes', rows: 'nope' })) }))
    const out = await fetchB2Inputs(stock, CTX)
    expect(out.b2OhlcRows).toBe(null)
    expect(out.b2OhlcComplete).toBe(false)
  })
})
