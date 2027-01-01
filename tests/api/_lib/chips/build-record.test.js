// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// --- Mock adapters at module level ---
const tdccAdapterMock = {
  getTdccHoldingRowsForStock: vi.fn(),
}
const instAdapterMock = {
  fetchInstitutionalFromOfficialSourceResult: vi.fn(),
}
const marginAdapterMock = {
  fetchMarginFromOfficialSourceResult: vi.fn(),
}

vi.mock('../../../../src/lib/dataAdapters/tdccLargeHolderAdapter.js', () => tdccAdapterMock)
// Existing adapter mocks model canonical success; stored legacy snapshots remain untouched.
vi.mock('../../../../src/lib/dataAdapters/twseInstitutionalAdapter.js', () => ({
  fetchInstitutionalFromOfficialSourceResult: async (...args) =>
    officialResult(await instAdapterMock.fetchInstitutionalFromOfficialSourceResult(...args)),
}))
// Existing adapter mocks model canonical success; stored legacy snapshots remain untouched.
vi.mock('../../../../src/lib/dataAdapters/twseMarginAdapter.js', () => ({
  fetchMarginFromOfficialSourceResult: async (...args) =>
    officialResult(await marginAdapterMock.fetchMarginFromOfficialSourceResult(...args)),
}))

const { createSourceResult } = await import('../../../../src/lib/dataAdapters/sourceAdapter.js')
const { classifyChipRecordGap } = await import('../../../../src/lib/chipsSourceResult.js')
function officialResult(value) {
  if (value.provenance) return value
  return createSourceResult(value.data, {
    source: 'twse',
    freshness: 'live',
    fetchedAt: '2026-06-10T10:00:00Z',
  })
}

// Import the module under test AFTER mocks are registered
const {
  buildHoldingChipRecord,
  fetchChipDataForCode,
  todayTaipeiIso,
  computeStartDateForTrailingWindow,
  computePriceWindowDeltaPct,
  FETCH_TIMEOUT_MS,
  CRON_FETCH_TIMEOUT_MS,
  recordHasUsableCoreSignals,
} = await import('../../../../api/_lib/chips/build-record.js')

function tdccHoldingWeek(date, largeHolderPct, stockId = '2330') {
  return Array.from({ length: 15 }, (_, index) => {
    const level = index + 1
    return {
      date,
      stock_id: stockId,
      HoldingSharesLevel: level,
      people: 100 + level,
      percent: level === 15 ? largeHolderPct : Number((level * 0.37).toFixed(2)),
      largeHolderPct,
      unit: 1000 * level,
      source: 'tdcc',
    }
  })
}

function tdccHoldingWeeks(weeks, stockId = '2330') {
  return weeks.flatMap(({ date, pct }) => tdccHoldingWeek(date, pct, stockId))
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('todayTaipeiIso · UTC+8 date math', () => {
  it('returns Taipei date when called with no argument (uses now)', () => {
    const result = todayTaipeiIso()
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    // Should be within one day of current UTC date
    const now = new Date()
    const tpe = new Date(now.getTime() + 8 * 60 * 60 * 1000)
    const expected = tpe.toISOString().slice(0, 10)
    expect(result).toBe(expected)
  })

  it('returns correct Taipei date for a given UTC time near midnight boundary', () => {
    // 2026-06-10 16:00 UTC = 2026-06-11 00:00 Taipei (UTC+8)
    const utcTime = new Date('2026-06-10T16:00:00Z')
    const result = todayTaipeiIso(utcTime)
    expect(result).toBe('2026-06-11')
  })

  it('returns same date for midday UTC (still same Taipei day)', () => {
    // 2026-06-10 12:00 UTC = 2026-06-10 20:00 Taipei
    const utcTime = new Date('2026-06-10T12:00:00Z')
    const result = todayTaipeiIso(utcTime)
    expect(result).toBe('2026-06-10')
  })

  it('rolls back for early morning UTC (before Taipei midnight)', () => {
    // 2026-06-10 05:00 UTC = 2026-06-10 13:00 Taipei → still June 10
    const utcTime = new Date('2026-06-10T05:00:00Z')
    const result = todayTaipeiIso(utcTime)
    expect(result).toBe('2026-06-10')

    // 2026-06-10 00:00 UTC = 2026-06-10 08:00 Taipei → still June 10
    const utcTime2 = new Date('2026-06-10T00:00:00Z')
    const result2 = todayTaipeiIso(utcTime2)
    expect(result2).toBe('2026-06-10')
  })

  it('HOSTILE: UTC 14:00 = Taipei 22:00 same day — edge case from spec', () => {
    // This is the explicit hostile angle: UTC 14:00 should still be Taipei same day
    const utcTime = new Date('2026-06-10T14:00:00Z')
    const result = todayTaipeiIso(utcTime)
    expect(result).toBe('2026-06-10') // 22:00 Taipei, still June 10
  })

  it('HOSTILE: UTC 17:00 = Taipei 01:00 next day — crosses midnight', () => {
    const utcTime = new Date('2026-06-10T17:00:00Z')
    const result = todayTaipeiIso(utcTime)
    expect(result).toBe('2026-06-11') // 01:00 Taipei on June 11
  })
})

describe('computeStartDateForTrailingWindow · pure date math', () => {
  it('trails back N calendar days from endIso', () => {
    const result = computeStartDateForTrailingWindow('2026-06-10', 9)
    expect(result).toBe('2026-06-01')
  })

  it('handles month boundary correctly', () => {
    const result = computeStartDateForTrailingWindow('2026-06-05', 10)
    expect(result).toBe('2026-05-26')
  })

  it('handles year boundary correctly', () => {
    const result = computeStartDateForTrailingWindow('2026-01-05', 10)
    expect(result).toBe('2025-12-26')
  })

  it('returns endIso when calendarDaysBack is 0', () => {
    const result = computeStartDateForTrailingWindow('2026-06-10', 0)
    expect(result).toBe('2026-06-10')
  })

  it('returns endIso for invalid input (defensive)', () => {
    const result = computeStartDateForTrailingWindow('invalid', 9)
    expect(result).toBe('invalid')
  })

  it('HOSTILE: leap year February boundary', () => {
    // 2024 is a leap year; Feb has 29 days
    const result = computeStartDateForTrailingWindow('2024-03-05', 10)
    expect(result).toBe('2024-02-24') // Feb 29 exists in 2024
  })

  it('HOSTILE: non-leap year February boundary', () => {
    // 2025 is NOT a leap year; Feb has 28 days
    const result = computeStartDateForTrailingWindow('2025-03-05', 10)
    expect(result).toBe('2025-02-23') // No Feb 29 in 2025
  })
})

describe('computePriceWindowDeltaPct · fetched price window delta', () => {
  it('uses first/last valid closes in ascending date order', () => {
    expect(
      computePriceWindowDeltaPct([
        { date: '2026-06-12', close: 92 },
        { date: '2026-06-10', close: 100 },
        { date: '2026-06-11', close: 97 },
      ])
    ).toBeCloseTo(-8, 4)
  })

  it('returns null for sparse, non-finite, or zero-baseline rows', () => {
    expect(computePriceWindowDeltaPct([{ date: '2026-06-10', close: 100 }])).toBeNull()
    expect(
      computePriceWindowDeltaPct([
        { date: '2026-06-10', close: 0 },
        { date: '2026-06-11', close: 10 },
      ])
    ).toBeNull()
    expect(
      computePriceWindowDeltaPct([
        { date: '2026-06-10', close: 'x' },
        { date: '2026-06-11', close: 10 },
      ])
    ).toBeNull()
  })
})

describe('fetchChipDataForCode · parallel fetch with timeout + resilience', () => {
  it('threads range retry profile to official institutional and margin without builder serialization', async () => {
    const started = []
    let releaseOfficialFetches
    const officialGate = new Promise((resolve) => {
      releaseOfficialFetches = resolve
    })
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockImplementation(
      async (_code, options) => {
        started.push({ source: 'institutional', options })
        await officialGate
        return { data: [] }
      }
    )
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockImplementation(
      async (_code, options) => {
        started.push({ source: 'margin', options })
        await officialGate
        return { data: [] }
      }
    )
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue([])

    const options = {
      date: '2026-06-12',
      startDate: '2026-06-08',
      endDate: '2026-06-12',
      timeoutMs: 5_000,
    }
    const promise = fetchChipDataForCode('2330', options)

    expect(started.map((entry) => entry.source)).toEqual(['institutional', 'margin'])
    for (const entry of started) {
      expect(entry.options).toMatchObject({
        date: '2026-06-12',
        startDate: '2026-06-08',
        endDate: '2026-06-12',
        retryProfile: 'range',
      })
    }
    expect(options).not.toHaveProperty('retryProfile')

    releaseOfficialFetches()
    const result = await promise
    expect(result.institutional.ok).toBe(true)
    expect(result.margin.ok).toBe(true)
  })

  it('returns all three datasets when all succeed', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({
      data: [{ date: '2026-06-10', foreign: 1000 }],
    })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [{ date: '2026-06-10', marginBalance: 10000 }],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue([
      { date: '2026-06-08', Percent: 56.0 },
    ])

    const result = await fetchChipDataForCode('2330', {
      date: '2026-06-10',
      startDate: '2026-06-01',
      endDate: '2026-06-10',
    })

    expect(result.institutional.ok).toBe(true)
    expect(result.institutional.rows).toHaveLength(1)
    expect(result.margin.ok).toBe(true)
    expect(result.margin.rows).toHaveLength(1)
    expect(result.tdcc.ok).toBe(true)
    expect(result.tdcc.rows).toHaveLength(1)
  })

  it('returns ok=false for institutional when adapter throws', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockRejectedValue(new Error('429'))
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [{ date: '2026-06-10', marginBalance: 10000 }],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue([
      { date: '2026-06-08', Percent: 56.0 },
    ])

    const result = await fetchChipDataForCode('2330')

    expect(result.institutional.ok).toBe(false)
    expect(result.institutional.error).toContain('429')
    expect(result.institutional.rows).toEqual([])
    expect(result.margin.ok).toBe(true)
    expect(result.tdcc.ok).toBe(true)
  })

  it('returns ok=false for margin when adapter throws', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({
      data: [{ date: '2026-06-10', foreign: 1000 }],
    })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockRejectedValue(new Error('500'))
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue([
      { date: '2026-06-08', Percent: 56.0 },
    ])

    const result = await fetchChipDataForCode('2330')

    expect(result.institutional.ok).toBe(true)
    expect(result.margin.ok).toBe(false)
    expect(result.margin.rows).toEqual([])
    expect(result.tdcc.ok).toBe(true)
  })

  it('returns ok=false for TDCC when adapter throws', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({
      data: [{ date: '2026-06-10', foreign: 1000 }],
    })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [{ date: '2026-06-10', marginBalance: 10000 }],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockRejectedValue(new Error('Sponsor-gated'))

    const result = await fetchChipDataForCode('6505')

    expect(result.institutional.ok).toBe(true)
    expect(result.margin.ok).toBe(true)
    expect(result.tdcc.ok).toBe(false)
    expect(result.tdcc.error).toContain('Sponsor-gated')
  })

  it('HOSTILE: single source failure does NOT block siblings (partial resilience)', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockRejectedValue(new Error('500'))
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', marginBalance: 1100 },
        { date: '2026-06-09', marginBalance: 1000 },
      ],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue([
      { date: '2026-06-08', Percent: 56.0 },
      { date: '2026-05-25', Percent: 55.0 },
    ])

    const result = await fetchChipDataForCode('2330')

    // Institutional failed but others succeeded
    expect(result.institutional.ok).toBe(false)
    expect(result.margin.ok).toBe(true)
    expect(result.tdcc.ok).toBe(true)
    // Rows from failed source should be empty array (not null/undefined)
    expect(result.institutional.rows).toEqual([])
  })

  it('HOSTILE: timeout simulation — per-dataset race returns timedOut flag', async () => {
    // Simulate a dataset that hangs (never resolves before FETCH_TIMEOUT_MS)
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockImplementation(
      () => new Promise(() => {}) // never resolves
    )
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [{ date: '2026-06-10', marginBalance: 10000 }],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue([
      { date: '2026-06-08', Percent: 56.0 },
    ])

    const start = Date.now()
    const result = await fetchChipDataForCode('2330')
    const elapsed = Date.now() - start

    expect(result.institutional.ok).toBe(false)
    expect(result.institutional.error).toBe('timeout')
    expect(result.institutional.source).toEqual({
      status: 'failed',
      errors: [{ date: null, reason: 'timeout' }],
    })
    // timedOut is on the intermediate result, not propagated to final output
    // but we can verify the error message indicates timeout
    expect(result.institutional.error).toBe('timeout')
    // Should not wait longer than FETCH_TIMEOUT_MS + small buffer
    expect(elapsed).toBeLessThan(FETCH_TIMEOUT_MS + 2000)
    expect(elapsed).toBeGreaterThanOrEqual(FETCH_TIMEOUT_MS - 500)
    // Other datasets should still succeed
    expect(result.margin.ok).toBe(true)
    expect(result.tdcc.ok).toBe(true)
  }, 20_000) // Give vitest enough time for the timeout race

  it('respects a custom timeoutMs: slow margin times out under a tight budget, lands under a generous one', async () => {
    // margin resolves after ~80ms (simulates a slow high-volume-stock range fetch)
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ data: [{ date: '2026-06-10', marginBalance: 1 }] }), 80)
        )
    )
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({ data: [] })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue([])

    const tight = await fetchChipDataForCode('2330', { timeoutMs: 20 })
    expect(tight.margin.ok).toBe(false)
    expect(tight.margin.error).toBe('timeout')

    const generous = await fetchChipDataForCode('2330', { timeoutMs: 500 })
    expect(generous.margin.ok).toBe(true)
    expect(generous.margin.rows).toHaveLength(1)
  })

  it('CRON_FETCH_TIMEOUT_MS is longer than the on-demand FETCH_TIMEOUT_MS', () => {
    expect(CRON_FETCH_TIMEOUT_MS).toBeGreaterThan(FETCH_TIMEOUT_MS)
  })

  it('coerces a stringy timeoutMs and falls back safely on 0 / negative / NaN / Infinity', async () => {
    // margin resolves after ~80ms
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ data: [{ date: '2026-06-10', marginBalance: 1 }] }), 80)
        )
    )
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({ data: [] })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue([])

    // String "500" coerces to 500ms → margin lands.
    const stringy = await fetchChipDataForCode('2330', { timeoutMs: '500' })
    expect(stringy.margin.ok).toBe(true)

    // 0 / negative / NaN / Infinity all fall back to the 15s default (safe),
    // so an 80ms margin lands rather than firing immediately or never.
    for (const bad of [0, -1, NaN, Infinity]) {
      const r = await fetchChipDataForCode('2330', { timeoutMs: bad })
      expect(r.margin.ok, `timeoutMs=${bad} should use default`).toBe(true)
    }
  })

  it('recordHasUsableCoreSignals checks the METRIC, not the source status', () => {
    // Clean-empty: source resolved ok but the aggregated metric is null.
    expect(
      recordHasUsableCoreSignals({
        status: 'partial',
        inst: null,
        margin: -2,
        sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
      })
    ).toBe(false)
    expect(
      recordHasUsableCoreSignals({
        status: 'partial',
        inst: 100,
        margin: null,
        sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
      })
    ).toBe(false)
    // Both core metrics present (TDCC gap is fine) → usable.
    expect(
      recordHasUsableCoreSignals({ status: 'partial', inst: 100, margin: -2, big: null })
    ).toBe(true)
    // Zero is real data, not missing.
    expect(recordHasUsableCoreSignals({ status: 'ok', inst: 0, margin: 0 })).toBe(true)
    // fetch_failed / null → not usable.
    expect(recordHasUsableCoreSignals({ status: 'fetch_failed', inst: 1, margin: 1 })).toBe(false)
    expect(recordHasUsableCoreSignals(null)).toBe(false)
    // Number.isFinite rejects NaN / Infinity / strings (never valid metrics).
    expect(recordHasUsableCoreSignals({ inst: NaN, margin: 1 })).toBe(false)
    expect(recordHasUsableCoreSignals({ inst: 1, margin: Infinity })).toBe(false)
    expect(recordHasUsableCoreSignals({ inst: '5', margin: 1 })).toBe(false)
  })

  it('HOSTILE: all three sources fail → returns empty rows for all', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockRejectedValue(new Error('429'))
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockRejectedValue(new Error('500'))
    tdccAdapterMock.getTdccHoldingRowsForStock.mockRejectedValue(new Error('boom'))

    const result = await fetchChipDataForCode('XYZW')

    expect(result.institutional.ok).toBe(false)
    expect(result.institutional.rows).toEqual([])
    expect(result.margin.ok).toBe(false)
    expect(result.margin.rows).toEqual([])
    expect(result.tdcc.ok).toBe(false)
    expect(result.tdcc.rows).toEqual([])
  })
})

describe('buildHoldingChipRecord · status classification + verdict pipeline', () => {
  it('defaults price sanity off: no price fetch, record shape carries null', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', foreign: 500_000 },
        { date: '2026-06-09', foreign: 500_000 },
      ],
    })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', marginBalance: 9700 },
        { date: '2026-06-09', marginBalance: 10000 },
      ],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue([
      { date: '2026-06-08', Percent: 55.0 },
      { date: '2026-05-25', Percent: 55.0 },
    ])
    const fetchPriceSeries = vi.fn(async () => ({
      rows: [
        { date: '2026-06-10', close: 100 },
        { date: '2026-06-12', close: 92 },
      ],
      error: null,
    }))

    const record = await buildHoldingChipRecord('2330', { fetchPriceSeries })

    expect(fetchPriceSeries).not.toHaveBeenCalled()
    expect(record.priceWindowDeltaPct).toBeNull()
  })

  it('includePriceSanity=true: foreign exiting (5d<0) washed by 投信 + price -8% → 觀察', async () => {
    // 投信 buying keeps the 3-party total positive (集中 base), but foreign is
    // gradually exiting (5d -1,500張, latest only -300 so Tier-2a doesn't fire) and
    // price is down -8% → Tier-2b's confirmation-gated soft-degrade fires.
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-12', foreign: -300_000, investment: 1_000_000, dealer: 0 },
        { date: '2026-06-11', foreign: -300_000, investment: 1_000_000, dealer: 0 },
        { date: '2026-06-10', foreign: -300_000, investment: 1_000_000, dealer: 0 },
        { date: '2026-06-09', foreign: -300_000, investment: 1_000_000, dealer: 0 },
        { date: '2026-06-08', foreign: -300_000, investment: 1_000_000, dealer: 0 },
      ],
    })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-12', marginBalance: 9700 },
        { date: '2026-06-11', marginBalance: 9800 },
        { date: '2026-06-10', marginBalance: 9900 },
        { date: '2026-06-09', marginBalance: 9950 },
        { date: '2026-06-08', marginBalance: 10000 },
      ],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue(
      tdccHoldingWeeks([
        { date: '2026-06-08', pct: 55.0 },
        { date: '2026-06-01', pct: 55.0 },
        { date: '2026-05-25', pct: 55.0 },
      ])
    )
    const fetchPriceSeries = vi.fn(async () => ({
      rows: [
        { date: '2026-06-10', close: 100 },
        { date: '2026-06-11', close: 97 },
        { date: '2026-06-12', close: 92 },
      ],
      error: null,
    }))

    const record = await buildHoldingChipRecord('2330', {
      includePriceSanity: true,
      priceStartDate: '2026-05-29',
      priceEndDate: '2026-06-12',
      fetchPriceSeries,
    })

    expect(fetchPriceSeries).toHaveBeenCalledWith('2330', {
      startDate: '2026-05-29',
      endDate: '2026-06-12',
      timeoutMs: 15000,
    })
    expect(record.priceWindowDeltaPct).toBeCloseTo(-8, 4)
    expect(record.verdict).toBe('觀察')
    expect(record.tone).toBe('iron')
    expect(record.reason).toContain('外資退場')
    expect(record.reason).toContain('股價同步走弱')
    expect(record.reason).not.toContain('籌碼轉空')
  })

  it('ROOT-B: price sanity WITHOUT an explicit priceStartDate resolves the canonical 14-day window (cron/live parity, not the 9-day chip window)', async () => {
    // The live cache-miss path (chips-overview) opts into price sanity but passes only
    // the 9-day CHIP window as startDate. The builder must resolve the price window to
    // the canonical 14 calendar days (= the cron's) — otherwise fetchPriceWindowDeltaPct
    // would fall through to the 9-day chip window and the delta (→ 集中/觀察 downgrade)
    // would drift between the live verdict and the cron snapshot.
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({
      data: [{ date: '2026-06-20', foreign: 500_000, investment: 200_000 }],
    })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [{ date: '2026-06-20', marginBalance: 10_000 }],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue([])
    const fetchPriceSeries = vi.fn(async () => ({
      rows: [
        { date: '2026-06-06', close: 100 },
        { date: '2026-06-20', close: 93 },
      ],
      error: null,
    }))

    const record = await buildHoldingChipRecord('2330', {
      includePriceSanity: true,
      date: '2026-06-20',
      startDate: '2026-06-11', // 9-day chip window — must NOT be used for price sanity
      endDate: '2026-06-20',
      fetchPriceSeries,
    })

    // 2026-06-20 minus PRICE_SANITY_CALENDAR_DAYS_BACK (14) = 2026-06-06, NOT the
    // 9-day chip window (2026-06-11).
    expect(fetchPriceSeries).toHaveBeenCalledWith('2330', {
      startDate: '2026-06-06',
      endDate: '2026-06-20',
      timeoutMs: 15000,
    })
    // Live path now actually computes the delta (no longer the silent on-demand null).
    expect(record.priceWindowDeltaPct).toBeCloseTo(-7, 4)
  })

  it('ROOT-B: price-sanity timeout is pinned to the shared budget regardless of the caller chip-data timeoutMs (cron/live parity)', async () => {
    // Codex #604: the cron passes timeoutMs=30000 (for slow margin ranges) which used to
    // leak into the price fetch, while the live path fell to FinMind's 8s default — so the
    // same fetch could resolve for the cron (→ downgrade) but null for live (→ skip). The
    // price-sanity timeout must be the SAME for both, independent of the chip-data budget.
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({
      data: [{ date: '2026-06-20', foreign: 500_000, investment: 200_000 }],
    })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [{ date: '2026-06-20', marginBalance: 10_000 }],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue([])
    const fetchPriceSeries = vi.fn(async () => ({
      rows: [
        { date: '2026-06-06', close: 100 },
        { date: '2026-06-20', close: 93 },
      ],
      error: null,
    }))

    await buildHoldingChipRecord('2330', {
      includePriceSanity: true,
      date: '2026-06-20',
      endDate: '2026-06-20',
      timeoutMs: 30000, // cron-style chip-data budget — must NOT reach the price fetch
      fetchPriceSeries,
    })

    // Price fetch uses the shared PRICE_SANITY_TIMEOUT_MS (15000), not the 30000 budget.
    expect(fetchPriceSeries).toHaveBeenCalledWith('2330', {
      startDate: '2026-06-06',
      endDate: '2026-06-20',
      timeoutMs: 15000,
    })
  })

  it('status="ok" when all three datasets succeed', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', foreign: 1_000_000, investment: 100_000, dealer: 20_000 },
        { date: '2026-06-09', foreign: 800_000, investment: 100_000, dealer: 30_000 },
        { date: '2026-06-08', foreign: 500_000, investment: 0, dealer: 0 },
        { date: '2026-06-05', foreign: 400_000, investment: 50_000, dealer: 10_000 },
        { date: '2026-06-04', foreign: 300_000, investment: 100_000, dealer: 20_000 },
      ],
    })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', marginBalance: 9700 },
        { date: '2026-06-09', marginBalance: 9750 },
        { date: '2026-06-08', marginBalance: 9800 },
        { date: '2026-06-05', marginBalance: 9900 },
        { date: '2026-06-04', marginBalance: 10000 },
      ],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue(
      tdccHoldingWeeks([
        { date: '2026-06-08', pct: 56.2 },
        { date: '2026-06-01', pct: 55.8 },
        { date: '2026-05-25', pct: 55.0 },
      ])
    )

    const record = await buildHoldingChipRecord('2330', { date: '2026-06-10' })

    expect(record.code).toBe('2330')
    expect(record.status).toBe('ok')
    expect(record.inst).toBe(3430) // 3,430,000 股 → 3430 張
    expect(record.latestForeignLots).toBe(1000)
    expect(record.institutional).toEqual({
      foreign: 3000,
      investment: 350,
      dealer: 80,
      total: 3430,
    })
    expect(record.margin).toBeCloseTo(-3, 1)
    expect(record.big).toBeCloseTo(1.2, 1)
    expect(['集中', '沉澱']).toContain(record.verdict)
    expect(record.sources.institutional.status).toBe('ok')
    expect(record.sources.margin.status).toBe('ok')
    expect(record.sources.tdcc.status).toBe('ok')
    // Per-metric asOf: 法人/融資 are daily (latest 2026-06-10) but 大戶 is TDCC
    // weekly (latest 2026-06-08) — the record must carry DIFFERENT dates so the
    // §3 大戶 kicker never inherits the daily snapshot date.
    expect(record.asOf).toEqual({
      inst: '2026-06-10',
      margin: '2026-06-10',
      big: '2026-06-08',
    })
  })

  it('passes latestForeignLots + institutional breakdown into verdict and record', async () => {
    // Genuine foreign exit washed out by 投信 buying: 5-day foreign net is
    // NEGATIVE (-4,100張) while the 3-party total stays positive (+4,900張). This
    // is the real Tier-2a case (a bullish total hiding a foreign retreat), so the
    // persistence-gated degrade to 觀察 fires. (A latest -1,600 day inside a 5-day
    // BUYING window would NOT degrade — that path is covered in verdict.test.js.)
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-12', foreign: -1_600_000, investment: 5_000_000, dealer: 0 },
        { date: '2026-06-11', foreign: -1_000_000, investment: 1_000_000, dealer: 0 },
        { date: '2026-06-10', foreign: -1_000_000, investment: 1_000_000, dealer: 0 },
        { date: '2026-06-09', foreign: -1_000_000, investment: 1_000_000, dealer: 0 },
        { date: '2026-06-08', foreign: 500_000, investment: 1_000_000, dealer: 0 },
      ],
    })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-12', marginBalance: 9700 },
        { date: '2026-06-11', marginBalance: 9800 },
        { date: '2026-06-10', marginBalance: 9900 },
        { date: '2026-06-09', marginBalance: 9950 },
        { date: '2026-06-08', marginBalance: 10000 },
      ],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue(
      tdccHoldingWeeks([
        { date: '2026-06-08', pct: 56.2 },
        { date: '2026-06-01', pct: 55.8 },
        { date: '2026-05-25', pct: 55.0 },
      ])
    )

    const record = await buildHoldingChipRecord('2313', { date: '2026-06-12' })

    expect(record.inst).toBe(4900)
    expect(record.latestForeignLots).toBe(-1600)
    expect(record.institutional).toEqual({
      foreign: -4100,
      investment: 9000,
      dealer: 0,
      total: 4900,
    })
    expect(record.verdict).toBe('觀察')
    expect(record.tone).toBe('iron')
    expect(record.reason).toContain('外資單日大賣')
    expect(record.status).toBe('ok')
  })

  it('#1109: foreign unknown on every day → inst/total null (not the investment-only sum), record partial', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', foreign: null, investment: 1_000_000, dealer: null },
        { date: '2026-06-09', foreign: null, investment: 800_000, dealer: null },
        { date: '2026-06-08', foreign: null, investment: 700_000, dealer: null },
        { date: '2026-06-05', foreign: null, investment: 0, dealer: null },
        { date: '2026-06-04', foreign: null, investment: 0, dealer: null },
      ],
    })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', marginBalance: 9700 },
        { date: '2026-06-09', marginBalance: 9800 },
        { date: '2026-06-08', marginBalance: 9900 },
        { date: '2026-06-07', marginBalance: 9950 },
        { date: '2026-06-06', marginBalance: 10000 },
      ],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue(
      tdccHoldingWeeks([
        { date: '2026-06-08', pct: 56.0 },
        { date: '2026-06-01', pct: 55.5 },
        { date: '2026-05-25', pct: 55.0 },
      ])
    )

    const record = await buildHoldingChipRecord('2330')

    // Pre-#1109 this printed inst = 2500 張 (投信 only) as the 法人 5 日 total.
    expect(record.inst).toBeNull()
    expect(record.latestForeignLots).toBeNull()
    expect(record.institutional).toEqual({
      foreign: null,
      investment: 2500,
      dealer: null,
      total: null,
    })
    expect(record.status).toBe('partial')
  })

  it('unknown source completeness keeps three finite metrics partial and usable', async () => {
    // Consumer-boundary drift fixture: the producer result omits isPartial.
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', foreign: 0, investment: 1_000_000, dealer: 0 },
        { date: '2026-06-09', foreign: 0, investment: 800_000, dealer: 0 },
        { date: '2026-06-08', foreign: 0, investment: 700_000, dealer: 0 },
        { date: '2026-06-05', foreign: 0, investment: 0, dealer: 0 },
        { date: '2026-06-04', foreign: 0, investment: 0, dealer: 0 },
      ],
      provenance: { source: 'twse', freshness: 'live', fetchedAt: '2026-06-10T10:00:00Z' },
    })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', marginBalance: 9700 },
        { date: '2026-06-09', marginBalance: 9800 },
        { date: '2026-06-08', marginBalance: 9900 },
        { date: '2026-06-07', marginBalance: 9950 },
        { date: '2026-06-06', marginBalance: 10000 },
      ],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue(
      tdccHoldingWeeks([
        { date: '2026-06-08', pct: 56.0 },
        { date: '2026-06-01', pct: 55.5 },
        { date: '2026-05-25', pct: 55.0 },
      ])
    )
    const record = await buildHoldingChipRecord('2330')
    expect(record.sources.institutional.status).toBe('unknown')
    expect([record.inst, record.margin, record.big].every(Number.isFinite)).toBe(true)
    expect(record.status).toBe('partial')
    expect(recordHasUsableCoreSignals(record)).toBe(true)
    expect(classifyChipRecordGap(record)).toBe('core')
  })

  it('status="partial" when one dataset fails but others produce metrics', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockRejectedValue(new Error('429'))
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', marginBalance: 1100 },
        { date: '2026-06-09', marginBalance: 1000 },
      ],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue(
      tdccHoldingWeeks([
        { date: '2026-06-08', pct: 56.0 },
        { date: '2026-06-01', pct: 55.5 },
        { date: '2026-05-25', pct: 55.0 },
      ])
    )

    const record = await buildHoldingChipRecord('2330')

    expect(record.status).toBe('partial')
    expect(record.sources.institutional.status).toBe('failed')
    expect(record.sources.margin.status).toBe('ok')
    expect(record.sources.tdcc.status).toBe('ok')
    // Should still have a verdict from the two working datasets
    expect(record.verdict).toBeDefined()
  })

  it('status="partial" when TDCC adapter throws (not returns null) but others work', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', foreign: 1000, investment: 0, dealer: 0 },
        { date: '2026-06-09', foreign: 0, investment: 0, dealer: 0 },
        { date: '2026-06-08', foreign: 0, investment: 0, dealer: 0 },
        { date: '2026-06-05', foreign: 0, investment: 0, dealer: 0 },
        { date: '2026-06-04', foreign: 0, investment: 0, dealer: 0 },
      ],
    })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', marginBalance: 1100 },
        { date: '2026-06-09', marginBalance: 1000 },
      ],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockRejectedValue(new Error('Sponsor-gated'))

    const record = await buildHoldingChipRecord('6505')

    expect(record.status).toBe('partial')
    expect(record.big).toBeNull()
    expect(record.isFallback).toBe(true)
    expect(record.sources.tdcc.status).toBe('failed')
    // TDCC failed → no rows → big.asOf is null (honest unknown freshness), while
    // the working datasets still stamp their own dates.
    expect(record.asOf.big).toBeNull()
    expect(record.asOf.inst).toBe('2026-06-10')
  })

  it('status="fetch_failed" when ALL datasets fail', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockRejectedValue(new Error('429'))
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockRejectedValue(new Error('500'))
    tdccAdapterMock.getTdccHoldingRowsForStock.mockRejectedValue(new Error('boom'))

    const record = await buildHoldingChipRecord('XYZW')

    expect(record.status).toBe('fetch_failed')
    expect(record.latestForeignLots).toBeNull()
    expect(record.priceWindowDeltaPct).toBeNull()
    expect(record.institutional).toEqual({
      foreign: null,
      investment: null,
      dealer: null,
      total: null,
    })
    expect(record.verdict).toBe('觀察')
    expect(record.tone).toBe('iron')
    // reason comes from computeChipVerdict, not hardcoded
    expect(record.reason).toBeDefined()
    expect(record.isFallback).toBe(true)
    expect(record.sources.institutional.status).toBe('failed')
    expect(record.sources.margin.status).toBe('failed')
    expect(record.sources.tdcc.status).toBe('failed')
  })

  it('HOSTILE: two out of three fail → still partial, not fetch_failed', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockRejectedValue(new Error('500'))
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockRejectedValue(new Error('500'))
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue(
      tdccHoldingWeeks([
        { date: '2026-06-08', pct: 56.0 },
        { date: '2026-06-01', pct: 55.5 },
        { date: '2026-05-25', pct: 55.0 },
      ])
    )

    const record = await buildHoldingChipRecord('2330')

    expect(record.status).toBe('partial')
    expect(record.big).toBeCloseTo(1.0, 1)
    expect(record.inst).toBeNull()
    expect(record.margin).toBeNull()
  })

  it('HOSTILE: institutional succeeds but returns empty data → counts as okCount=0 for that source', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({ data: [] })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', marginBalance: 1100 },
        { date: '2026-06-09', marginBalance: 1000 },
      ],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue(
      tdccHoldingWeeks([
        { date: '2026-06-08', pct: 56.0 },
        { date: '2026-06-01', pct: 55.5 },
        { date: '2026-05-25', pct: 55.0 },
      ])
    )

    const record = await buildHoldingChipRecord('2330')

    // inst returned ok but data was empty → aggregate returns null → okCount drops
    expect(record.inst).toBeNull()
    // margin + tdcc still work → partial
    expect(record.status).toBe('partial')
  })

  it('verdict string matches computeChipVerdict output for strong_sell case', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', foreign: -400_000, investment: 0, dealer: 0 },
        { date: '2026-06-09', foreign: -400_000, investment: 0, dealer: 0 },
        { date: '2026-06-08', foreign: -400_000, investment: 0, dealer: 0 },
        { date: '2026-06-05', foreign: -400_000, investment: 0, dealer: 0 },
        { date: '2026-06-04', foreign: -400_000, investment: 0, dealer: 0 },
      ],
    })
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [
        { date: '2026-06-10', marginBalance: 10000 },
        { date: '2026-06-09', marginBalance: 10000 },
      ],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockResolvedValue(
      tdccHoldingWeeks([
        { date: '2026-06-08', pct: 55.0 },
        { date: '2026-06-01', pct: 55.0 },
        { date: '2026-05-25', pct: 55.0 },
      ])
    )

    const record = await buildHoldingChipRecord('2330')

    expect(record.inst).toBe(-2000)
    expect(record.verdict).toBe('鬆動')
    expect(record.tone).toBe('negative')
  })

  it('sources object correctly populated with error messages on failure', async () => {
    instAdapterMock.fetchInstitutionalFromOfficialSourceResult.mockRejectedValue(
      new Error('429 Too Many Requests')
    )
    marginAdapterMock.fetchMarginFromOfficialSourceResult.mockResolvedValue({
      data: [{ date: '2026-06-10', marginBalance: 10000 }],
    })
    tdccAdapterMock.getTdccHoldingRowsForStock.mockRejectedValue(new Error('Sponsor required'))

    const record = await buildHoldingChipRecord('2330')

    expect(record.sources.institutional.errors[0].reason).toContain('429')
    expect(record.sources.margin.status).toBe('ok')
    expect(record.sources.tdcc.errors[0].reason).toContain('Sponsor')
  })
})

describe('FETCH_TIMEOUT_MS · constant sanity', () => {
  it('is a reasonable timeout value (10-30 seconds)', () => {
    expect(FETCH_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000)
    expect(FETCH_TIMEOUT_MS).toBeLessThanOrEqual(30_000)
  })
})
