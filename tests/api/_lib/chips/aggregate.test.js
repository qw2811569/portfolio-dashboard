// @vitest-environment node

import { describe, expect, it, vi } from 'vitest'
import {
  aggregateInstitutionalNet,
  aggregateInstitutionalBreakdown,
  aggregateLatestForeignNet,
  aggregateMarginChangePct,
  aggregateLargeHolderDelta,
  institutionalWindowDates,
  latestRowDate,
  marginWindowDates,
} from '../../../../api/_lib/chips/aggregate.js'

describe('window-date helpers (cross-source reconcile window membership)', () => {
  it('institutionalWindowDates: the dates of the most-recent ≤5 trading days, newest→oldest', () => {
    const rows = [
      '2026-06-12',
      '2026-06-18',
      '2026-06-15',
      '2026-06-16',
      '2026-06-17',
      '2026-06-11',
    ].map((date) => ({ date, foreign: 1 }))
    // 6 rows → 5 trading days ending 06-18; oldest (06-11) excluded.
    expect(institutionalWindowDates(rows)).toEqual([
      '2026-06-18',
      '2026-06-17',
      '2026-06-16',
      '2026-06-15',
      '2026-06-12',
    ])
    expect(institutionalWindowDates([])).toEqual([])
    expect(institutionalWindowDates(null)).toEqual([])
  })

  it('marginWindowDates requires the full N-row window before naming endpoints', () => {
    const full = [
      '2026-06-18',
      '2026-06-17',
      '2026-06-16',
      '2026-06-13',
      '2026-06-12',
      '2026-06-11',
    ].map((date) => ({ date, marginBalance: 1 }))
    // baseline = sorted[min(4, len-1)] = sorted[4] = 06-12.
    expect(marginWindowDates(full)).toEqual(['2026-06-18', '2026-06-12'])
    // Fewer than 5 rows → no honest 5-day window.
    expect(
      marginWindowDates([
        { date: '2026-06-18', marginBalance: 1 },
        { date: '2026-06-17', marginBalance: 1 },
      ])
    ).toEqual([])
    expect(marginWindowDates([])).toEqual([])
  })
})

describe('aggregateInstitutionalNet · returns 張 (lots)', () => {
  it('sums foreign + investment + dealer over the last 5 days and converts 股 → 張', () => {
    // 1 張 = 1000 股. Upstreams return 股.
    const rows = [
      { date: '2026-06-10', foreign: 1_000_000, investment: 200_000, dealer: 50_000 },
      { date: '2026-06-09', foreign: 800_000, investment: 100_000, dealer: 30_000 },
      { date: '2026-06-08', foreign: -200_000, investment: 50_000, dealer: 10_000 },
      { date: '2026-06-05', foreign: 500_000, investment: 0, dealer: 0 },
      { date: '2026-06-04', foreign: 300_000, investment: 100_000, dealer: 20_000 },
    ]
    // Sum of 股: 2,960,000 → 張: 2960
    expect(aggregateInstitutionalNet(rows)).toBe(2960)
  })

  it('respects FinMind alternate field names + still divides 股 → 張', () => {
    const rows = [
      {
        date: '2026-06-10',
        Foreign_Investor: 1_000_000,
        Investment_Trust: 100_000,
        Dealer_self: 50_000,
      },
      {
        date: '2026-06-09',
        Foreign_Investor: 200_000,
        Investment_Trust: 50_000,
        Dealer_self: 10_000,
      },
      {
        date: '2026-06-08',
        Foreign_Investor: 0,
        Investment_Trust: 0,
        Dealer_self: 0,
      },
      {
        date: '2026-06-05',
        Foreign_Investor: 0,
        Investment_Trust: 0,
        Dealer_self: 0,
      },
      {
        date: '2026-06-04',
        Foreign_Investor: 0,
        Investment_Trust: 0,
        Dealer_self: 0,
      },
    ]
    // 1,410,000 股 → 1410 張
    expect(aggregateInstitutionalNet(rows)).toBe(1410)
  })

  it('returns null for empty / non-array input', () => {
    expect(aggregateInstitutionalNet([])).toBeNull()
    expect(aggregateInstitutionalNet(null)).toBeNull()
    expect(aggregateInstitutionalNet(undefined)).toBeNull()
  })

  it('skips rows where all 3 components are non-numeric, returns null if every row skipped', () => {
    const rows = [
      { date: '2026-06-10', foreign: 'NaN', investment: 'x' },
      { date: '2026-06-09', foreign: null, investment: null },
    ]
    expect(aggregateInstitutionalNet(rows)).toBeNull()
  })

  it('#1109: a missing component makes the window total unknown, not a partial sum', () => {
    const rows = [
      { date: '2026-06-10', foreign: 1_000_000 }, // investment / dealer missing
      { date: '2026-06-09', foreign: 500_000, dealer: 50_000 },
    ]
    // pre-#1109 printed 1550 張 (only the actors that happened to be present)
    expect(aggregateInstitutionalNet(rows)).toBeNull()
  })

  it('sorts by date desc — older rows beyond the window are ignored', () => {
    const rows = [
      { date: '2026-06-10', foreign: 100_000, investment: 0, dealer: 0 },
      { date: '2025-01-01', foreign: 99_999_000, investment: 0, dealer: 0 }, // way older
      { date: '2026-06-09', foreign: 200_000, investment: 0, dealer: 0 },
      { date: '2026-06-08', foreign: 300_000, investment: 0, dealer: 0 },
      { date: '2026-06-05', foreign: 400_000, investment: 0, dealer: 0 },
      { date: '2026-06-04', foreign: 500_000, investment: 0, dealer: 0 },
    ]
    // 5 latest: 1,500,000 股 → 1500 張 (excludes the 99,999,000 from 2025)
    expect(aggregateInstitutionalNet(rows)).toBe(1500)
  })
})

describe('aggregateLatestForeignNet · latest-day 外資 in 張', () => {
  it('uses the latest date, converts 股 → 張, and ignores older rows', () => {
    const rows = [
      { date: '2026-06-10', foreign: 2_000_000 },
      { date: '2026-06-12', foreign: -1_600_000 },
      { date: '2026-06-11', foreign: 9_999_000 },
    ]
    expect(aggregateLatestForeignNet(rows)).toBe(-1600)
  })

  it('sums duplicate rows on the same latest date', () => {
    const rows = [
      { date: '2026-06-12', foreign: -1_000_000 },
      { date: '2026-06-12', foreign: -500_000 },
      { date: '2026-06-11', foreign: 2_000_000 },
    ]
    expect(aggregateLatestForeignNet(rows)).toBe(-1500)
  })

  it('returns null for empty, undated, or latest rows without usable foreign fields', () => {
    expect(aggregateLatestForeignNet([])).toBeNull()
    expect(aggregateLatestForeignNet(null)).toBeNull()
    expect(aggregateLatestForeignNet([{ foreign: 1_000_000 }])).toBeNull()
    expect(
      aggregateLatestForeignNet([
        { date: '2026-06-12', investment: 1_000_000 },
        { date: '2026-06-11', foreign: 1_000_000 },
      ])
    ).toBeNull()
  })

  it('accepts FinMind alternate foreign keys and Date capitalization', () => {
    expect(
      aggregateLatestForeignNet([
        { Date: '2026-06-11', Foreign_Investor: 800_000 },
        { Date: '2026-06-12', foreignNet: -1_250_000 },
      ])
    ).toBe(-1250)
  })
})

describe('aggregateInstitutionalBreakdown · actor split in 張', () => {
  it('returns foreign/investment/dealer/total and total matches aggregateInstitutionalNet', () => {
    const rows = [
      { date: '2026-06-10', foreign: 1_000_000, investment: 200_000, dealer: 50_000 },
      { date: '2026-06-09', foreign: 800_000, investment: 100_000, dealer: 30_000 },
      { date: '2026-06-08', foreign: -200_000, investment: 50_000, dealer: 10_000 },
      { date: '2026-06-05', foreign: 500_000, investment: 0, dealer: 0 },
      { date: '2026-06-04', foreign: 300_000, investment: 100_000, dealer: 20_000 },
      { date: '2025-01-01', foreign: 99_999_000, investment: 99_999_000, dealer: 99_999_000 },
    ]
    const breakdown = aggregateInstitutionalBreakdown(rows)
    expect(breakdown).toEqual({
      foreign: 2400,
      investment: 450,
      dealer: 110,
      total: 2960,
    })
    expect(breakdown?.total).toBe(aggregateInstitutionalNet(rows))
  })

  it('keeps missing actor buckets null and total null (total requires every actor every day)', () => {
    const rows = [
      { date: '2026-06-10', investment: 1_000_000 },
      { date: '2026-06-09', investment: 500_000 },
      { date: '2026-06-08', investment: 0 },
      { date: '2026-06-05', investment: 0 },
      { date: '2026-06-04', investment: 0 },
    ]
    const breakdown = aggregateInstitutionalBreakdown(rows)
    expect(breakdown).toEqual({
      foreign: null,
      investment: 1500,
      dealer: null,
      total: null,
    })
    expect(breakdown?.total).toBe(aggregateInstitutionalNet(rows))
  })

  it('accepts FinMind alternate actor keys and Date capitalization', () => {
    const rows = [
      {
        Date: '2026-06-12',
        Foreign_Investor: -1_600_000,
        Investment_Trust: 300_000,
        Dealer_Hedging: 50_000,
      },
      {
        Date: '2026-06-11',
        Foreign_Investor: 2_000_000,
        Investment_Trust: 100_000,
        Dealer_Hedging: 20_000,
      },
      {
        Date: '2026-06-10',
        Foreign_Investor: 0,
        Investment_Trust: 0,
        Dealer_Hedging: 0,
      },
      {
        Date: '2026-06-09',
        Foreign_Investor: 0,
        Investment_Trust: 0,
        Dealer_Hedging: 0,
      },
      {
        Date: '2026-06-08',
        Foreign_Investor: 0,
        Investment_Trust: 0,
        Dealer_Hedging: 0,
      },
    ]
    const breakdown = aggregateInstitutionalBreakdown(rows)
    expect(breakdown).toEqual({
      foreign: 400,
      investment: 400,
      dealer: 70,
      total: 870,
    })
    expect(breakdown?.total).toBe(aggregateInstitutionalNet(rows))
  })

  it('returns null when no dated row has any institutional component', () => {
    expect(aggregateInstitutionalBreakdown([])).toBeNull()
    expect(aggregateInstitutionalBreakdown([{ date: '2026-06-10', foreign: 'x' }])).toBeNull()
  })

  it('preserves sub-lot fractions (600 shares -> 0.6 lots)（原本就對、不能弄壞）', () => {
    const rows = [
      { date: '2026-06-10', foreign: 600, investment: 0, dealer: 0 },
      { date: '2026-06-09', foreign: 0, investment: 0, dealer: 0 },
      { date: '2026-06-08', foreign: 0, investment: 0, dealer: 0 },
      { date: '2026-06-05', foreign: 0, investment: 0, dealer: 0 },
      { date: '2026-06-04', foreign: 0, investment: 0, dealer: 0 },
    ]
    expect(aggregateInstitutionalBreakdown(rows)).toEqual({
      foreign: 0.6,
      investment: 0,
      dealer: 0,
      total: 0.6,
    })
    expect(aggregateInstitutionalNet(rows)).toBe(0.6)
    expect(aggregateLatestForeignNet(rows)).toBe(0.6)
  })

  it('delegates 股→張 conversion to canonical sharesToLots (reverting any /1000 fails)', async () => {
    vi.resetModules()
    const sentinel = vi.fn((shares) => (shares == null ? null : shares * 77))
    vi.doMock('../../../../src/lib/institutionalUnits.js', async (importOriginal) => {
      const actual = await importOriginal()
      return {
        ...actual,
        sharesToLots: sentinel,
      }
    })
    try {
      const freshAggregate = await import('../../../../api/_lib/chips/aggregate.js')
      const rows = [
        { date: '2026-06-10', foreign: 600, investment: 200, dealer: 100 },
        { date: '2026-06-09', foreign: 0, investment: 0, dealer: 0 },
        { date: '2026-06-08', foreign: 0, investment: 0, dealer: 0 },
        { date: '2026-06-05', foreign: 0, investment: 0, dealer: 0 },
        { date: '2026-06-04', foreign: 0, investment: 0, dealer: 0 },
      ]
      expect(freshAggregate.aggregateInstitutionalBreakdown(rows)).toEqual({
        foreign: 46_200,
        investment: 15_400,
        dealer: 7_700,
        total: 69_300,
      })
      expect(freshAggregate.aggregateInstitutionalNet(rows)).toBe(69_300)
      expect(freshAggregate.aggregateLatestForeignNet(rows)).toBe(46_200)
      expect(sentinel).toHaveBeenCalledWith(600)
      expect(sentinel).toHaveBeenCalledWith(200)
      expect(sentinel).toHaveBeenCalledWith(100)
      expect(sentinel).toHaveBeenCalledWith(900)
    } finally {
      vi.doUnmock('../../../../src/lib/institutionalUnits.js')
      vi.resetModules()
    }
  })
})

describe('aggregateMarginChangePct', () => {
  it('computes pct change vs 5 days ago', () => {
    const rows = [
      { date: '2026-06-10', marginBalance: 11000 },
      { date: '2026-06-09', marginBalance: 10800 },
      { date: '2026-06-08', marginBalance: 10500 },
      { date: '2026-06-07', marginBalance: 10200 },
      { date: '2026-06-06', marginBalance: 10000 }, // baseline (5 days ago)
    ]
    expect(aggregateMarginChangePct(rows)).toBeCloseTo(10, 1) // (11000-10000)/10000 = 10%
  })

  it('returns null when latest or baseline missing', () => {
    expect(aggregateMarginChangePct([{ date: '2026-06-10' }])).toBeNull()
    expect(aggregateMarginChangePct([])).toBeNull()
  })

  it('returns null when baseline balance is 0', () => {
    const rows = [
      { date: '2026-06-10', marginBalance: 1000 },
      { date: '2026-06-09', marginBalance: 0 },
    ]
    expect(aggregateMarginChangePct(rows, 2)).toBeNull()
  })

  it('accepts MarginPurchaseTodayBalance (FinMind shape)', () => {
    const rows = [
      { date: '2026-06-10', MarginPurchaseTodayBalance: 1100 },
      { date: '2026-06-09', MarginPurchaseTodayBalance: 1000 },
    ]
    expect(aggregateMarginChangePct(rows, 2)).toBeCloseTo(10, 1)
  })

  it('returns null rather than relabeling a two-day move as a five-day move', () => {
    const rows = [
      { date: '2026-06-10', marginBalance: 1100 },
      { date: '2026-06-09', marginBalance: 1000 },
    ]
    expect(aggregateMarginChangePct(rows, 5)).toBeNull()
  })
})

function tdccHoldingWeek(date, largeHolderPct, overrides = {}) {
  return Array.from({ length: 15 }, (_, index) => {
    const level = index + 1
    return {
      date,
      stock_id: overrides.stockId || '2330',
      HoldingSharesLevel: level,
      people: 100 + level,
      percent: level === 15 ? largeHolderPct : Number((level * 0.37).toFixed(2)),
      unit: 1000 * level,
      source: 'tdcc',
      ...(overrides.includeLargeHolderPct ? { largeHolderPct } : {}),
    }
  })
}

describe('aggregateLargeHolderDelta', () => {
  it('groups real TDCC multi-level rows by date before comparing weekly large-holder pct', () => {
    const rows = [
      ...tdccHoldingWeek('2026-06-08', 56.2),
      ...tdccHoldingWeek('2026-06-01', 55.8),
      ...tdccHoldingWeek('2026-05-25', 55.0), // baseline: third distinct weekly snapshot
    ]
    expect(rows.filter((row) => row.date === '2026-06-08')).toHaveLength(15)
    expect(rows[0]).toMatchObject({ HoldingSharesLevel: 1, percent: 0.37 })
    expect(rows[2]).toMatchObject({ HoldingSharesLevel: 3, percent: 1.11 })
    expect(aggregateLargeHolderDelta(rows)).toBeCloseTo(1.2, 1)
  })

  it('returns negative when 大戶 dispersed', () => {
    const rows = [
      ...tdccHoldingWeek('2026-06-08', 54.0),
      ...tdccHoldingWeek('2026-06-01', 54.5),
      ...tdccHoldingWeek('2026-05-25', 55.0),
    ]
    expect(aggregateLargeHolderDelta(rows)).toBeCloseTo(-1.0, 1)
  })

  it('ignores TDCC level 16/17 (持股淨額/總計) rows — only level 15 is the 大戶 bucket (Qwen F2)', () => {
    // Real TDCC CSV carries level 16 (持股淨額) + 17 (總計) with their own `percent`. If these
    // leaked in, the latest-week pct would jump to ~99/100 and the delta would be garbage.
    const rows = [
      ...tdccHoldingWeek('2026-06-08', 56.2),
      {
        date: '2026-06-08',
        stock_id: '2330',
        HoldingSharesLevel: 16,
        percent: 99.0,
        source: 'tdcc',
      },
      {
        date: '2026-06-08',
        stock_id: '2330',
        HoldingSharesLevel: 17,
        percent: 100.0,
        source: 'tdcc',
      },
      ...tdccHoldingWeek('2026-06-01', 55.8),
      ...tdccHoldingWeek('2026-05-25', 55.0),
    ]
    // Still level-15 only: 56.2 − 55.0 = 1.2; the 99/100 from levels 16/17 never leak in.
    expect(aggregateLargeHolderDelta(rows)).toBeCloseTo(1.2, 1)
  })

  it('weeks param: non-finite/≤0 falls back to default 3, fractional floors then clamps to ≥2 (Qwen F1/F3)', () => {
    const rows = [
      ...tdccHoldingWeek('2026-06-08', 56.2),
      ...tdccHoldingWeek('2026-06-01', 55.8),
      ...tdccHoldingWeek('2026-05-25', 55.0),
    ]
    // weeks=0 / NaN are falsy → `|| TRAILING_BIG_WEEKS` → default 3 → latest vs 3rd (56.2 − 55.0 = 1.2).
    expect(aggregateLargeHolderDelta(rows, 0)).toBeCloseTo(1.2, 1)
    expect(aggregateLargeHolderDelta(rows, Number.NaN)).toBeCloseTo(1.2, 1)
    // weeks=-1 is truthy → kept → Math.max(2, -1) = 2 → latest vs 2nd (56.2 − 55.8 = 0.4); clamped, not crashed.
    expect(aggregateLargeHolderDelta(rows, -1)).toBeCloseTo(0.4, 1)
    // weeks=1.7 → floor 1 → clamp 2 → latest vs 2nd snapshot (56.2 − 55.8 = 0.4).
    expect(aggregateLargeHolderDelta(rows, 1.7)).toBeCloseTo(0.4, 1)
  })

  it('prefers adapter largeHolderPct when present on each level row', () => {
    const rows = [
      ...tdccHoldingWeek('2026-06-08', 56.2, { includeLargeHolderPct: true }),
      ...tdccHoldingWeek('2026-06-01', 55.8, { includeLargeHolderPct: true }),
      ...tdccHoldingWeek('2026-05-25', 55.0, { includeLargeHolderPct: true }),
    ].map((row) => (row.HoldingSharesLevel === 15 ? { ...row, percent: 12.34 } : row))

    expect(aggregateLargeHolderDelta(rows)).toBeCloseTo(1.2, 1)
  })

  it('accepts latest_pct (TDCC adapter older alias)', () => {
    const rows = [
      { date: '2026-06-08', latest_pct: 56.2 },
      { date: '2026-05-25', latest_pct: 55.0 },
    ]
    expect(aggregateLargeHolderDelta(rows, 2)).toBeCloseTo(1.2, 1)
  })

  it('returns null when no rows or no pct fields', () => {
    expect(aggregateLargeHolderDelta([])).toBeNull()
    expect(aggregateLargeHolderDelta([{ date: '2026-06-08' }])).toBeNull()
  })

  it('returns null when only one snapshot is available', () => {
    expect(aggregateLargeHolderDelta([{ date: '2026-06-08', Percent: 56.0 }])).toBeNull()
  })

  it('returns null when the requested weekly baseline is missing', () => {
    expect(
      aggregateLargeHolderDelta([
        ...tdccHoldingWeek('2026-06-08', 56.2),
        ...tdccHoldingWeek('2026-06-01', 55.8),
      ])
    ).toBeNull()
  })
})

describe('latestRowDate · per-metric asOf', () => {
  it('returns the most recent date regardless of input order', () => {
    const rows = [
      { date: '2026-06-06', foreign: 1 },
      { date: '2026-06-10', foreign: 2 }, // newest, but not first
      { date: '2026-06-08', foreign: 3 },
    ]
    expect(latestRowDate(rows)).toBe('2026-06-10')
  })

  it('matches the aggregator recency rule (same latest row drives value AND asOf)', () => {
    // The aggregator takes sorted[0]; latestRowDate must agree so a metric and
    // its freshness are never derived from different rows.
    const rows = [
      { date: '2026-06-09', marginBalance: 1000 },
      { date: '2026-06-12', marginBalance: 1100 },
    ]
    expect(latestRowDate(rows)).toBe('2026-06-12')
  })

  it('accepts the FinMind/TWSE `Date` capitalization', () => {
    expect(
      latestRowDate([
        { Date: '2026-05-25', Percent: 55 },
        { Date: '2026-06-01', Percent: 56 },
      ])
    ).toBe('2026-06-01')
  })

  it('skips undated rows but still returns the latest dated one', () => {
    const rows = [{ foreign: 1 }, { date: '2026-06-07', foreign: 2 }, { Foreign_Investor: 3 }]
    expect(latestRowDate(rows)).toBe('2026-06-07')
  })

  it('returns null for empty / non-array / fully undated input (honest unknown freshness)', () => {
    expect(latestRowDate([])).toBeNull()
    expect(latestRowDate(null)).toBeNull()
    expect(latestRowDate(undefined)).toBeNull()
    expect(latestRowDate([{ foreign: 1 }, { Percent: 2 }])).toBeNull()
  })

  it('sorts correctly across a year boundary (localeCompare on canonical YYYY-MM-DD)', () => {
    // '2026-01-01' > '2025-12-31' lexically because the YYYY prefix dominates —
    // the same reason the aggregators can localeCompare ISO dates safely.
    expect(
      latestRowDate([
        { date: '2025-12-31', v: 1 },
        { date: '2026-01-01', v: 2 },
      ])
    ).toBe('2026-01-01')
    expect(
      latestRowDate([{ date: '2026-01-01' }, { date: '2025-12-31' }, { date: '2025-06-30' }])
    ).toBe('2026-01-01')
  })
})

describe('PD-92 chips aggregate 5 trading-day window contract', () => {
  const COMPLETE_5D_ROWS = [
    { date: '2026-11-12', foreign: 1_000_000, investment: 200_000, dealer: -50_000 },
    { date: '2026-11-11', foreign: -300_000, investment: 100_000, dealer: 20_000 },
    { date: '2026-11-10', foreign: 500_000, investment: 0, dealer: 0 },
    { date: '2026-11-09', foreign: 200_000, investment: 50_000, dealer: 10_000 },
    { date: '2026-11-06', foreign: -100_000, investment: 150_000, dealer: -30_000 },
  ]

  it('test 1: complete 5 trading days match exact pre-fix outputs', () => {
    expect(institutionalWindowDates(COMPLETE_5D_ROWS)).toEqual([
      '2026-11-12',
      '2026-11-11',
      '2026-11-10',
      '2026-11-09',
      '2026-11-06',
    ])
    expect(aggregateInstitutionalBreakdown(COMPLETE_5D_ROWS)).toEqual({
      foreign: 1300,
      investment: 500,
      dealer: -50,
      total: 1750,
    })
    expect(aggregateInstitutionalNet(COMPLETE_5D_ROWS)).toBe(1750)
  })

  it('test 2: missing interior 11/06 (with 11/05 present) returns null and omits 11/05 from windowDates', () => {
    const rows = [
      ...COMPLETE_5D_ROWS.slice(0, 4),
      { date: '2026-11-05', foreign: 9_000_000, investment: 9_000_000, dealer: 9_000_000 },
    ]
    expect(institutionalWindowDates(rows)).toEqual([
      '2026-11-12',
      '2026-11-11',
      '2026-11-10',
      '2026-11-09',
    ])
    expect(aggregateInstitutionalNet(rows)).toBeNull()
    expect(aggregateInstitutionalBreakdown(rows)).toBeNull()
  })

  it('test 3 & 4: official total is honored when one actor is blank; without total it is null', () => {
    const withTotal = COMPLETE_5D_ROWS.map((row) =>
      row.date === '2026-11-06'
        ? { date: '2026-11-06', foreign: null, investment: 150_000, dealer: -30_000, total: 20_000 }
        : row
    )
    expect(aggregateInstitutionalBreakdown(withTotal)).toEqual({
      foreign: null,
      investment: 500,
      dealer: -50,
      total: 1750,
    })
    expect(aggregateInstitutionalNet(withTotal)).toBe(1750)

    const withoutTotal = COMPLETE_5D_ROWS.map((row) =>
      row.date === '2026-11-06' ? { ...row, foreign: '' } : row
    )
    expect(aggregateInstitutionalBreakdown(withoutTotal)).toEqual({
      foreign: null,
      investment: 500,
      dealer: -50,
      total: null,
    })
    expect(aggregateInstitutionalNet(withoutTotal)).toBeNull()
  })

  it('test 5 & 7: cross-year skips 2027-01-01, shuffled input and duplicate day handled properly', () => {
    const nyRows = [
      { date: '2026-12-29', foreign: 400_000, investment: 0, dealer: 0 },
      { date: '2027-01-04', foreign: 100_000, investment: 0, dealer: 0 },
      { date: '2026-12-28', foreign: 500_000, investment: 0, dealer: 0 },
      { date: '2026-12-31', foreign: 200_000, investment: 0, dealer: 0 },
      { date: '2026-12-30', foreign: 300_000, investment: 0, dealer: 0 },
    ]
    expect(institutionalWindowDates(nyRows)).toEqual([
      '2027-01-04',
      '2026-12-31',
      '2026-12-30',
      '2026-12-29',
      '2026-12-28',
    ])
    expect(aggregateInstitutionalNet(nyRows)).toBe(1500)

    const withDup = [
      ...COMPLETE_5D_ROWS,
      { date: '2026-11-10', foreign: 1, investment: 2, dealer: 3 },
    ]
    expect(institutionalWindowDates(withDup)).toEqual([
      '2026-11-12',
      '2026-11-11',
      '2026-11-09',
      '2026-11-06',
    ])
    expect(aggregateInstitutionalNet(withDup)).toBeNull()
    expect(aggregateInstitutionalBreakdown(withDup)).toBeNull()
  })
})

describe('PD-92 fix-1 · aggregate.js reader parity with institutionalUnits', () => {
  const DATES_5 = ['2026-11-12', '2026-11-11', '2026-11-10', '2026-11-09', '2026-11-06']
  const ALIAS_SPECS = [
    { key: 'foreign', actor: 'foreign' },
    { key: 'Foreign_Investor', actor: 'foreign' },
    { key: 'foreignNet', actor: 'foreign' },
    { key: 'investment', actor: 'investment' },
    { key: 'Investment_Trust', actor: 'investment' },
    { key: 'investmentNet', actor: 'investment' },
    { key: 'dealer', actor: 'dealer' },
    { key: 'Dealer_self', actor: 'dealer' },
    { key: 'Dealer_Hedging', actor: 'dealer' },
    { key: 'dealerNet', actor: 'dealer' },
  ]
  const VALUE_CASES = [
    { label: 'positive', input: 200_000, expectedLot: 200 },
    { label: 'negative', input: -150_000, expectedLot: -150 },
    { label: 'real zero', input: 0, expectedLot: 0 },
    { label: 'empty string', input: '', expectedLot: null },
    { label: 'double dash', input: '--', expectedLot: null },
    { label: 'boolean true', input: true, expectedLot: null },
    { label: 'boolean false', input: false, expectedLot: null },
    { label: 'null', input: null, expectedLot: null },
  ]

  it('matches all 10 original aliases across valid, zero, and malformed values', () => {
    for (const { key, actor } of ALIAS_SPECS) {
      for (const { input, expectedLot } of VALUE_CASES) {
        const rows = DATES_5.map((date, idx) => {
          const base = { date, foreign: 0, investment: 0, dealer: 0 }
          delete base[actor]
          base[key] = idx === 0 ? input : 0
          return base
        })

        const expectedBreakdown = {
          foreign: actor === 'foreign' ? expectedLot : 0,
          investment: actor === 'investment' ? expectedLot : 0,
          dealer: actor === 'dealer' ? expectedLot : 0,
          total: expectedLot,
        }
        expect(aggregateInstitutionalBreakdown(rows)).toEqual(expectedBreakdown)
        expect(aggregateInstitutionalNet(rows)).toBe(expectedLot)
        if (actor === 'foreign') {
          expect(aggregateLatestForeignNet(rows)).toBe(expectedLot)
        }
      }
    }
  })

  it('documents superset aliases and dirty-primary fallback now honored via institutionalComponentShares', () => {
    // 1) Superset aliases present in institutionalUnits.js (foreignInvestor / investmentTrust / trust)
    const supersetRows = DATES_5.map((date, idx) => ({
      date,
      foreignInvestor: idx === 0 ? 100_000 : 0,
      investmentTrust: idx === 0 ? 200_000 : 0,
      dealer: 0,
    }))
    expect(aggregateInstitutionalBreakdown(supersetRows)).toEqual({
      foreign: 100,
      investment: 200,
      dealer: 0,
      total: 300,
    })
    expect(aggregateLatestForeignNet(supersetRows)).toBe(100)

    const trustRows = DATES_5.map((date, idx) => ({
      date,
      foreign: 0,
      trust: idx === 0 ? 50_000 : 0,
      dealer: 0,
    }))
    expect(aggregateInstitutionalBreakdown(trustRows)).toEqual({
      foreign: 0,
      investment: 50,
      dealer: 0,
      total: 50,
    })

    // 2) Mixed-alias row: dirty primary ('') falls through to valid secondary alias (500_000)
    const mixedRows = DATES_5.map((date, idx) =>
      idx === 0
        ? { date, foreign: '', Foreign_Investor: 500_000, investment: 0, dealer: 0 }
        : { date, foreign: 0, investment: 0, dealer: 0 }
    )
    expect(aggregateInstitutionalBreakdown(mixedRows)).toEqual({
      foreign: 500,
      investment: 0,
      dealer: 0,
      total: 500,
    })
    expect(aggregateLatestForeignNet(mixedRows)).toBe(500)
  })
})
