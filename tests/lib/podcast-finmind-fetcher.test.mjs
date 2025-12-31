// @ts-check
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { queryFinMindDataset } = vi.hoisted(() => ({
  queryFinMindDataset: vi.fn(),
}))
const { getTdccHoldingRowsForStock } = vi.hoisted(() => ({
  getTdccHoldingRowsForStock: vi.fn(),
}))

vi.mock('../../api/_lib/finmind-governor.js', () => ({
  queryFinMindDataset,
}))
vi.mock('../../src/lib/dataAdapters/tdccLargeHolderAdapter.js', () => {
  function normalizeIsoDate(value) {
    const text = String(value || '').trim()
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null
  }

  function isoWeek(value) {
    const date = new Date(`${value}T00:00:00Z`)
    const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
    const day = target.getUTCDay() || 7
    target.setUTCDate(target.getUTCDate() + 4 - day)
    const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1))
    const week = Math.ceil(((target.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
    return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
  }

  return {
    TDCC_FINMIND_TOLERANCE_PCT: 2,
    compareLargeHolderMetas: (finmindMeta, tdccMeta, { tolerancePct = 2 } = {}) => {
      const finmindDate = normalizeIsoDate(finmindMeta?.latest_as_of)
      const tdccDate = normalizeIsoDate(tdccMeta?.latest_as_of)
      if (!finmindDate || !tdccDate || isoWeek(finmindDate) !== isoWeek(tdccDate)) {
        return {
          comparable: false,
          sourceConflict: false,
          diffPct: null,
          reason: 'date_mismatch',
          finmindDate,
          tdccDate,
        }
      }

      const finmind = Number(finmindMeta?.latest_pct)
      const tdcc = Number(tdccMeta?.latest_pct)
      if (!Number.isFinite(finmind) || !Number.isFinite(tdcc)) {
        return {
          comparable: false,
          sourceConflict: false,
          diffPct: null,
          reason: 'latest_pct unavailable',
        }
      }
      const diffPct = Number(Math.abs(finmind - tdcc).toFixed(4))
      return {
        comparable: true,
        sourceConflict: diffPct > tolerancePct,
        diffPct,
        reason: `finmind=${finmind} tdcc=${tdcc} diff=${diffPct}`,
      }
    },
    getTdccHoldingRowsForStock,
  }
})

import {
  buildMonthEndPriceByMonth,
  buildRevenueByMonth,
  buildInvestmentTrustNetSeries,
  computeRevenueYoYSeries,
  extractLargeHolderPctSeries,
  fetchStockSnapshot,
} from '../../scripts/lib/podcast-finmind-fetcher.mjs'

beforeEach(() => {
  queryFinMindDataset.mockReset()
  getTdccHoldingRowsForStock.mockReset()
  getTdccHoldingRowsForStock.mockResolvedValue([])
})

describe('podcast-finmind-fetcher revenue helpers', () => {
  it('buildMonthEndPriceByMonth uses the last valid raw close per month without carry-forward', () => {
    const result = buildMonthEndPriceByMonth([
      { date: '2025-03-03', close: 30 },
      { date: '2025-01-03', close: 10 },
      { date: '2025-01-31', close: 'bad' },
      { date: '2025-01-28', close: 12 },
      { date: '2025-01-30', close: '13' },
      { date: '2024-12-31', close: 9 },
      { date: '2025-03-31', close: null },
    ])

    expect(result).toEqual({
      '2024-12': 9,
      '2025-01': 13,
      '2025-03': 30,
    })
    expect(result).not.toHaveProperty('2025-02')
  })

  it('buildRevenueByMonth uses revenue_year/revenue_month, not announcement date', () => {
    const result = buildRevenueByMonth([
      { date: '2026-02-10', revenue_year: 2026, revenue_month: 1, revenue: 100 },
      { date: '2026-07-10', revenue_year: '2026', revenue_month: '6', revenue: '260' },
      { date: '2026-08-10', revenue_year: 2026, revenue_month: 13, revenue: 999 },
      { date: '2026-09-10', revenue_year: 2026, revenue_month: 8, revenue: null },
    ])

    expect(result).toEqual({
      '2026-01': 100,
      '2026-06': 260,
    })
    expect(result).not.toHaveProperty('2026-02')
  })

  it('preserves null when latest month has no prior-year comparison', () => {
    const result = computeRevenueYoYSeries([
      { revenue_year: 2026, revenue_month: 4, revenue: 200 },
      { revenue_year: 2026, revenue_month: 3, revenue: 150 },
      { revenue_year: 2025, revenue_month: 3, revenue: 100 },
    ])

    expect(result.latestYoY).toBeNull()
    expect(result.history12mYoY[0]).toBeNull()
    expect(result.history12mYoY[1]).toBe(50)
  })

  it('latest month with null revenue → latestYoY null (no stale older month); null/boolean not zeroed', () => {
    const result = computeRevenueYoYSeries([
      { revenue_year: 2026, revenue_month: 4, revenue: null },
      { revenue_year: false, revenue_month: 3, revenue: 150 },
      { revenue_year: 2026, revenue_month: 2, revenue: 180 },
      { revenue_year: 2025, revenue_month: 2, revenue: 90 },
    ])

    // 2026-04 not yet reported → latest YoY is null, NOT Feb's +100% (Codex P1#1).
    expect(result.latestYoY).toBeNull()
    expect(result.history12mYoY).toEqual([null, 100, null])
  })
})

describe('podcast-finmind-fetcher institutional helpers', () => {
  it('builds investment-trust 5d net lots only, preserving zero values and date order', () => {
    const result = buildInvestmentTrustNetSeries([
      { date: '2026-06-03', name: 'Foreign_Investor', buy: 9_000, sell: 1_000 },
      { date: '2026-06-03', name: 'Investment_Trust', buy: 7_000, sell: 5_000 },
      { date: '2026-06-01', name: 'Investment_Trust', buy: 1_000, sell: 1_000 },
      { date: '2026-06-02', name: 'Investment_Trust', buy: 0, sell: 3_000 },
    ])

    expect(result).toEqual([
      { date: '2026-06-01', net: 0 },
      { date: '2026-06-02', net: -3 },
      { date: '2026-06-03', net: 2 },
    ])
  })
})

describe('podcast-finmind-fetcher holding-distribution helpers', () => {
  it('uses only TDCC level 15, excluding levels 14, 16, and 17 total rows', () => {
    const result = extractLargeHolderPctSeries([
      { date: '2026-05-29', stock_id: '3231', HoldingSharesLevel: 14, percent: 2.4 },
      { date: '2026-05-29', stock_id: '3231', HoldingSharesLevel: 15, percent: 58.18 },
      { date: '2026-05-29', stock_id: '3231', HoldingSharesLevel: 16, percent: 0 },
      { date: '2026-05-29', stock_id: '3231', HoldingSharesLevel: 17, percent: 100 },
      { date: '2026-06-05', stock_id: '3231', HoldingSharesLevel: 14, percent: 2.1 },
      { date: '2026-06-05', stock_id: '3231', HoldingSharesLevel: 15, percent: 61.68 },
      { date: '2026-06-05', stock_id: '3231', HoldingSharesLevel: 16, percent: 0 },
      { date: '2026-06-05', stock_id: '3231', HoldingSharesLevel: 17, percent: 100 },
    ])

    expect(result).toMatchObject({
      latest_pct: 61.68,
      prev_pct: 58.18,
      latest_as_of: '2026-06-05',
      prev_as_of: '2026-05-29',
      status: 'ok',
    })
    expect(result.delta).toBeCloseTo(3.5, 5)
  })

  it('parses text bands by lower bound, excluding 800001-1000000 and including 1,000,001以上', () => {
    const result = extractLargeHolderPctSeries([
      { date: '2026-05-30', HoldingSharesLevel: '800001-1000000', percent: 99 },
      { date: '2026-05-30', HoldingSharesLevel: '1,000,001以上', percent: 36.25 },
      { date: '2026-06-06', HoldingSharesLevel: '800,001-1,000,000', percent: 99 },
      { date: '2026-06-06', HoldingSharesLevel: '１，０００，００１以上', percent: 41.75 },
      { date: '2026-06-06', HoldingSharesLevel: '合計', percent: 100 },
    ])

    expect(result).toMatchObject({
      latest_pct: 41.75,
      prev_pct: 36.25,
      delta: 5.5,
      status: 'ok',
    })
  })

  it('returns null delta and warnings for invalid percent, missing previous week, and empty rows', () => {
    for (const badPercent of ['N/A', '—', '']) {
      const invalid = extractLargeHolderPctSeries([
        { date: '2026-05-30', HoldingSharesLevel: 15, percent: 58.18 },
        { date: '2026-06-06', HoldingSharesLevel: 15, percent: badPercent },
      ])
      expect(invalid).toMatchObject({
        latest_pct: null,
        prev_pct: 58.18,
        delta: null,
        status: 'warning',
        warning: 'invalid_percent',
      })
    }

    const missingPrev = extractLargeHolderPctSeries([
      { date: '2026-06-06', HoldingSharesLevel: 15, percent: 61.68 },
    ])
    expect(missingPrev).toMatchObject({
      latest_pct: 61.68,
      prev_pct: null,
      delta: null,
      status: 'warning',
      warning: 'missing_previous_week',
    })

    expect(extractLargeHolderPctSeries([])).toMatchObject({
      latest_pct: null,
      prev_pct: null,
      delta: null,
      status: 'warning',
      warning: 'no_rows',
    })
  })

  it('returns null delta when latest and previous rows are not adjacent weeks', () => {
    const result = extractLargeHolderPctSeries([
      { date: '2026-05-30', HoldingSharesLevel: 15, percent: 58.18 },
      { date: '2026-06-13', HoldingSharesLevel: 15, percent: 61.68 },
    ])

    expect(result).toMatchObject({
      latest_pct: 61.68,
      prev_pct: 58.18,
      delta: null,
      status: 'warning',
    })
    expect(result.warning).toContain('non_adjacent_week_gap')
  })

  it('preserves negative large-holder delta as a valid distribution signal', () => {
    const result = extractLargeHolderPctSeries([
      { date: '2026-05-30', HoldingSharesLevel: 15, percent: 61.68 },
      { date: '2026-06-06', HoldingSharesLevel: 15, percent: 58.18 },
    ])

    expect(result).toMatchObject({
      latest_pct: 58.18,
      prev_pct: 61.68,
      delta: -3.5,
      status: 'ok',
    })
  })

  it('week-gap boundaries: 5d & 9d → ok; 4d & 10d → null (Qwen #3 off-by-one)', () => {
    const mk = (latestDate) =>
      extractLargeHolderPctSeries([
        { date: '2026-05-30', HoldingSharesLevel: 15, percent: 58 },
        { date: latestDate, HoldingSharesLevel: 15, percent: 60 },
      ])
    expect(mk('2026-06-04').status).toBe('ok') // 5 days
    expect(mk('2026-06-08').status).toBe('ok') // 9 days
    expect(mk('2026-06-03').delta).toBeNull() // 4 days
    expect(mk('2026-06-03').warning).toContain('non_adjacent_week_gap')
    expect(mk('2026-06-09').delta).toBeNull() // 10 days
  })

  it('sums multiple large-holder bands on the same date (Qwen #2 aggregation)', () => {
    const result = extractLargeHolderPctSeries([
      { date: '2026-05-30', HoldingSharesLevel: '1,000,001-5,000,000', percent: 30 },
      { date: '2026-05-30', HoldingSharesLevel: '5,000,001以上', percent: 25 },
      { date: '2026-06-06', HoldingSharesLevel: '1,000,001-5,000,000', percent: 32 },
      { date: '2026-06-06', HoldingSharesLevel: '5,000,001以上', percent: 26 },
    ])
    expect(result.prev_pct).toBeCloseTo(55, 5)
    expect(result.latest_pct).toBeCloseTo(58, 5)
    expect(result.delta).toBeCloseTo(3, 5)
    expect(result.status).toBe('ok')
  })

  it('returns null delta when the PREVIOUS week percent is invalid, not just latest (Qwen #4)', () => {
    const result = extractLargeHolderPctSeries([
      { date: '2026-05-30', HoldingSharesLevel: 15, percent: 'N/A' },
      { date: '2026-06-06', HoldingSharesLevel: 15, percent: 61.68 },
    ])
    expect(result.latest_pct).toBe(61.68)
    expect(result.prev_pct).toBeNull()
    expect(result.delta).toBeNull()
    expect(result.warning).toBe('invalid_percent')
  })
})

describe('fetchStockSnapshot optional holdingDistribution', () => {
  function mockCoreDatasets({
    priceRows,
    adjustedPriceRows,
    longPriceRows,
    longPriceError,
    revenueRows,
    holdingDistributionRows,
    holdingDistributionError,
  } = {}) {
    let priceCalls = 0
    queryFinMindDataset.mockImplementation(async (datasetKey) => {
      if (datasetKey === 'price') {
        priceCalls += 1
        if (priceCalls === 2 && longPriceError) throw longPriceError
        if (priceCalls === 2 && longPriceRows) return longPriceRows
        return (
          priceRows || [
            { date: '2026-06-02', close: 10 },
            { date: '2026-06-03', close: 11 },
          ]
        )
      }
      if (datasetKey === 'adjustedPrice') {
        return (
          adjustedPriceRows || priceRows || [
            { date: '2026-06-02', close: 10 },
            { date: '2026-06-03', close: 11 },
          ]
        )
      }
      if (datasetKey === 'institutional') {
        return [
          { date: '2026-06-02', name: 'Foreign_Investor', buy: 3_000, sell: 1_000 },
          { date: '2026-06-03', name: 'Foreign_Investor', buy: 5_000, sell: 7_000 },
          { date: '2026-06-03', name: 'Investment_Trust', buy: 6_000, sell: 1_000 },
        ]
      }
      if (datasetKey === 'valuation') {
        return [{ date: '2026-06-03', PER: '15', PBR: '1.2' }]
      }
      if (datasetKey === 'revenue') {
        return [
          ...(revenueRows || [
            { revenue_year: 2026, revenue_month: 4, revenue: 125 },
            { revenue_year: 2025, revenue_month: 4, revenue: 100 },
          ]),
        ]
      }
      if (datasetKey === 'holdingDistribution') {
        if (holdingDistributionError) throw holdingDistributionError
        return (
          holdingDistributionRows || [
            { date: '2026-05-30', stock_id: '2330', HoldingSharesLevel: 15, percent: 58.18 },
            { date: '2026-06-06', stock_id: '2330', HoldingSharesLevel: 15, percent: 61.68 },
          ]
        )
      }
      throw new Error(`unexpected dataset ${datasetKey}`)
    })
  }

  function monthKeys(startYear, startMonth, count) {
    const keys = []
    for (let i = 0; i < count; i += 1) {
      const date = new Date(Date.UTC(startYear, startMonth - 1 + i, 1))
      keys.push(`${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`)
    }
    return keys
  }

  function monthlyPriceRows(months, close = 100) {
    return months.map((month, i) => ({
      date: `${month}-28`,
      close: close + i,
    }))
  }

  function monthlyRevenueRows(months, revenue = 1000) {
    return months.map((month) => ({
      date: `${month}-10`,
      revenue_year: Number(month.slice(0, 4)),
      revenue_month: Number(month.slice(5, 7)),
      revenue,
    }))
  }

  it('marks 2026-06-18 close fresh on Dragon Boat holiday 2026-06-19 despite raw age', async () => {
    mockCoreDatasets({
      priceRows: [{ date: '2026-06-18', close: 11 }],
    })

    const snapshot = await fetchStockSnapshot('2330', {
      now: new Date('2026-06-19T08:00:00+08:00'),
    })

    expect(snapshot.snapshot_as_of).toBe('2026-06-18')
    expect(snapshot.snapshot_age_minutes).toBeGreaterThan(360)
    expect(snapshot.snapshot_freshness_status).toBe('fresh')
    expect(snapshot.snapshot_freshness_reason).toBe('fresh')
    expect(snapshot.snapshot_lag_trading_days).toBe(0)
    expect(snapshot.fields.adjusted_price).toBe(11)
    expect(snapshot.series.adjustedPriceHistory20d).toEqual([11])
    expect(snapshot.series.adjustedPriceBasis).toBe('adjusted')
  })

  it('keeps 2026-06-18 close fresh on Monday 2026-06-22 after the holiday weekend', async () => {
    mockCoreDatasets({
      priceRows: [{ date: '2026-06-18', close: 11 }],
    })

    const snapshot = await fetchStockSnapshot('2330', {
      now: new Date('2026-06-22T16:00:00+08:00'),
    })

    expect(snapshot.snapshot_age_minutes).toBeGreaterThan(360)
    expect(snapshot.snapshot_freshness_status).toBe('fresh')
    expect(snapshot.snapshot_freshness_reason).toBe('fresh')
    expect(snapshot.snapshot_lag_trading_days).toBe(1)
  })

  it('marks 2026-06-18 close stale on Tuesday 2026-06-23', async () => {
    mockCoreDatasets({
      priceRows: [{ date: '2026-06-18', close: 11 }],
    })

    const snapshot = await fetchStockSnapshot('2330', {
      now: new Date('2026-06-23T16:00:00+08:00'),
    })

    expect(snapshot.snapshot_freshness_status).toBe('stale')
    expect(snapshot.snapshot_freshness_reason).toBe('business-stale')
    expect(snapshot.snapshot_lag_trading_days).toBe(2)
  })

  it('calls short price at 90d and optional long price / revenue at 1500d', async () => {
    mockCoreDatasets()

    const now = new Date('2026-06-23T08:00:00Z')
    await fetchStockSnapshot('2330', { now })

    const startFor = (days) => {
      const d = new Date(now.getTime())
      d.setUTCDate(d.getUTCDate() - days)
      return d.toISOString().slice(0, 10)
    }
    const priceCalls = queryFinMindDataset.mock.calls.filter(([datasetKey]) => datasetKey === 'price')
    const revenueCall = queryFinMindDataset.mock.calls.find(([datasetKey]) => datasetKey === 'revenue')

    expect(priceCalls).toHaveLength(2)
    expect(priceCalls[0][1]).toMatchObject({
      code: '2330',
      startDate: startFor(90),
      endDate: '2026-06-23',
    })
    expect(priceCalls[1][1]).toMatchObject({
      code: '2330',
      startDate: startFor(1500),
      endDate: '2026-06-23',
    })
    expect(revenueCall[1]).toMatchObject({
      code: '2330',
      startDate: startFor(1500),
      endDate: '2026-06-23',
    })
  })

  it('keeps optional long-price failure out of top-level failed/rateLimited telemetry', async () => {
    mockCoreDatasets({
      longPriceError: new Error('long price timeout'),
    })

    const snapshot = await fetchStockSnapshot('2330', { now: new Date('2026-06-23T08:00:00Z') })

    expect(snapshot.fields.price).toBe(11)
    expect(snapshot.series.psMonths).toBeUndefined()
    expect(snapshot.failed).toEqual([])
    expect(snapshot.rateLimited).toEqual([])
  })

  it('does not attach PS proxy series when 12+ intersecting months yield fewer than 24 usable TTM windows', async () => {
    const sparseMonths = monthKeys(2022, 1, 48).filter((_, i) => i % 2 === 0)
    expect(sparseMonths.length).toBeGreaterThanOrEqual(12)
    mockCoreDatasets({
      longPriceRows: monthlyPriceRows(sparseMonths),
      revenueRows: monthlyRevenueRows(sparseMonths),
    })

    const snapshot = await fetchStockSnapshot('2330', { now: new Date('2026-06-23T08:00:00Z') })

    expect(snapshot.series.psMonths).toBeUndefined()
    expect(snapshot.series.revenueByMonth).toBeUndefined()
    expect(snapshot.series.priceByMonth).toBeUndefined()
    expect(snapshot.failed).toEqual([])
  })

  it('attaches the latest 48 PS proxy months when at least 24 TTM windows are usable', async () => {
    const months = monthKeys(2022, 1, 60)
    mockCoreDatasets({
      longPriceRows: monthlyPriceRows(months),
      revenueRows: monthlyRevenueRows(months),
    })

    const snapshot = await fetchStockSnapshot('2330', { now: new Date('2026-06-23T08:00:00Z') })

    expect(snapshot.series.psMonths).toHaveLength(48)
    expect(snapshot.series.psMonths[0]).toBe(months[12])
    expect(snapshot.series.psMonths.at(-1)).toBe(months.at(-1))
    expect(Object.keys(snapshot.series.revenueByMonth)).toEqual(snapshot.series.psMonths)
    expect(Object.keys(snapshot.series.priceByMonth)).toEqual(snapshot.series.psMonths)
  })

  it('degrades holdingDistribution permission failure without changing existing fields or top-level failures', async () => {
    mockCoreDatasets({
      holdingDistributionError: new Error(
        'Your level is free, please upgrade to use TaiwanStockHoldingSharesPer'
      ),
    })

    const snapshot = await fetchStockSnapshot('2330', { now: new Date('2026-06-04T02:00:00Z') })

    expect(snapshot.fields).toMatchObject({
      price: 11,
      foreign_net_shares: -2,
      per: 15,
      pbr: 1.2,
      rev_yoy_pct: 25,
    })
    expect(snapshot.series.foreignRecent5d).toEqual([2, -2])
    expect(snapshot.series.investmentRecent5d).toEqual([5])
    expect(snapshot.series.investmentHistory60d).toEqual([5])
    expect(snapshot.series.largeHolderPctPointChange).toBeNull()
    expect(snapshot.series.holdingDistributionMeta).toMatchObject({
      latest_as_of: null,
      prev_as_of: null,
      latest_pct: null,
      prev_pct: null,
      delta: null,
      status: 'unavailable',
    })
    expect(snapshot.series.holdingDistributionMeta.error).toContain('Your level is free')
    expect(snapshot.failed).toEqual([])
    expect(snapshot.rateLimited).toEqual([])
  })

  it('keeps FinMind primary when TDCC shadow is within tolerance', async () => {
    mockCoreDatasets()
    getTdccHoldingRowsForStock.mockResolvedValue([
      { date: '2026-05-30', stock_id: '2330', HoldingSharesLevel: 15, percent: 58 },
      { date: '2026-06-06', stock_id: '2330', HoldingSharesLevel: 15, percent: 60.9 },
    ])

    const snapshot = await fetchStockSnapshot('2330', { now: new Date('2026-06-04T02:00:00Z') })

    expect(snapshot.series.largeHolderPctPointChange).toBeCloseTo(3.5, 5)
    expect(snapshot.series.holdingDistributionMeta).toMatchObject({
      source: 'finmind',
      source_conflict: false,
      latest_pct: 61.68,
      shadow: {
        source: 'tdcc',
        latest_pct: 60.9,
      },
    })
    expect(snapshot.sources).toEqual(expect.arrayContaining(['FinMind', 'TDCC']))
  })

  it('downgrades source conflict to flow-only input when FinMind and TDCC differ beyond tolerance', async () => {
    mockCoreDatasets()
    getTdccHoldingRowsForStock.mockResolvedValue([
      { date: '2026-05-30', stock_id: '2330', HoldingSharesLevel: 15, percent: 54 },
      { date: '2026-06-06', stock_id: '2330', HoldingSharesLevel: 15, percent: 55 },
    ])

    const snapshot = await fetchStockSnapshot('2330', { now: new Date('2026-06-04T02:00:00Z') })

    expect(snapshot.series.largeHolderPctPointChange).toBeNull()
    expect(snapshot.series.holdingDistributionMeta).toMatchObject({
      source: 'finmind',
      source_conflict: true,
      status: 'warning',
      warning: 'source_conflict',
      shadow: {
        source: 'tdcc',
        latest_pct: 55,
      },
    })
    expect(snapshot.series.holdingDistributionMeta.reason).toContain('diff=')
  })

  it('preserves FinMind delta when TDCC shadow is from an older week', async () => {
    mockCoreDatasets()
    getTdccHoldingRowsForStock.mockResolvedValue([
      { date: '2026-05-22', stock_id: '2330', HoldingSharesLevel: 15, percent: 54 },
      { date: '2026-05-29', stock_id: '2330', HoldingSharesLevel: 15, percent: 55 },
    ])

    const snapshot = await fetchStockSnapshot('2330', { now: new Date('2026-06-04T02:00:00Z') })

    expect(snapshot.series.largeHolderPctPointChange).toBeCloseTo(3.5, 5)
    expect(snapshot.series.holdingDistributionMeta).toMatchObject({
      source: 'finmind',
      source_conflict: false,
      latest_as_of: '2026-06-06',
      shadow: {
        source: 'tdcc',
        latest_as_of: '2026-05-29',
        warning: 'shadow_date_mismatch',
      },
    })
  })

  it('falls back to TDCC when FinMind holdingDistribution is unavailable', async () => {
    mockCoreDatasets({
      holdingDistributionError: new Error(
        'Your level is free, please upgrade to use TaiwanStockHoldingSharesPer'
      ),
    })
    getTdccHoldingRowsForStock.mockResolvedValue([
      { date: '2026-05-30', stock_id: '2330', HoldingSharesLevel: 15, percent: 58.18 },
      { date: '2026-06-06', stock_id: '2330', HoldingSharesLevel: 15, percent: 61.68 },
    ])

    const snapshot = await fetchStockSnapshot('2330', { now: new Date('2026-06-04T02:00:00Z') })

    expect(snapshot.series.largeHolderPctPointChange).toBeCloseTo(3.5, 5)
    expect(snapshot.series.holdingDistributionMeta).toMatchObject({
      source: 'tdcc',
      latest_pct: 61.68,
      prev_pct: 58.18,
      status: 'ok',
    })
    expect(snapshot.sources).toEqual(expect.arrayContaining(['TDCC']))
    expect(snapshot.failed).toEqual([])
  })

  it('returns unavailable holdingDistribution when both FinMind and TDCC are unavailable', async () => {
    mockCoreDatasets({
      holdingDistributionError: new Error(
        'Your level is free, please upgrade to use TaiwanStockHoldingSharesPer'
      ),
    })
    getTdccHoldingRowsForStock.mockResolvedValue(null)

    const snapshot = await fetchStockSnapshot('2330', { now: new Date('2026-06-04T02:00:00Z') })

    expect(snapshot.series.largeHolderPctPointChange).toBeNull()
    expect(snapshot.series.holdingDistributionMeta).toMatchObject({
      source: null,
      latest_pct: null,
      prev_pct: null,
      delta: null,
      status: 'unavailable',
    })
    expect(snapshot.series.holdingDistributionMeta.error).toContain('TaiwanStockHoldingSharesPer')
  })
})
