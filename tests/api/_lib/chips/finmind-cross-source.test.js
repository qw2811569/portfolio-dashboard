import { describe, expect, it } from 'vitest'
import {
  deriveFinmindChipMetrics,
  getInstitutionalBucket,
  transformInstitutionalRows,
  transformMarginRows,
} from '../../../../api/_lib/chips/finmind-cross-source.js'
import {
  aggregateInstitutionalNet,
  aggregateMarginChangePct,
} from '../../../../api/_lib/chips/aggregate.js'

describe('finmind-cross-source · institutional bucketing (parity with /api/finmind)', () => {
  it('matches the route handler fixture exactly (foreign incl. foreign-dealer; dealer = self + hedging)', () => {
    // Same fixture as tests/api/finmind.test.js:543 — the single source of truth.
    const rows = [
      { date: '2026-04-10', name: 'Foreign_Investor', buy: 50000, sell: 19515 },
      { date: '2026-04-10', name: 'Foreign_Dealer_Self', buy: 3200, sell: 1200 },
      { date: '2026-04-10', name: 'Investment_Trust', buy: 1000, sell: 7000 },
      { date: '2026-04-10', name: 'Dealer_self', buy: 1000, sell: 2000 },
      { date: '2026-04-10', name: 'Dealer_Hedging', buy: 40000, sell: 6535 },
    ]
    expect(transformInstitutionalRows(rows)[0]).toEqual({
      date: '2026-04-10',
      foreign: 32485, // (50000-19515) + (3200-1200)
      investment: -6000, // 1000-7000
      dealer: 32465, // (1000-2000) + (40000-6535)
    })
  })

  it('getInstitutionalBucket: foreign is checked BEFORE dealer so foreign_dealer → foreign', () => {
    expect(getInstitutionalBucket('Foreign_Dealer_Self')).toBe('foreign')
    expect(getInstitutionalBucket('Foreign_Investor')).toBe('foreign')
    expect(getInstitutionalBucket('外資自營商')).toBe('foreign')
    expect(getInstitutionalBucket('Investment_Trust')).toBe('investment')
    expect(getInstitutionalBucket('投信')).toBe('investment')
    expect(getInstitutionalBucket('Dealer_self')).toBe('dealer')
    expect(getInstitutionalBucket('Dealer_Hedging')).toBe('dealer')
    expect(getInstitutionalBucket('自營商')).toBe('dealer')
    expect(getInstitutionalBucket('不明法人')).toBeNull()
    expect(getInstitutionalBucket('')).toBeNull()
  })

  it('groups multiple dates and sorts newest→oldest', () => {
    const rows = [
      { date: '2026-04-09', name: 'Foreign_Investor', buy: 1000, sell: 0 },
      { date: '2026-04-10', name: 'Foreign_Investor', buy: 2000, sell: 0 },
    ]
    const out = transformInstitutionalRows(rows)
    expect(out.map((r) => r.date)).toEqual(['2026-04-10', '2026-04-09'])
    expect(out[0].foreign).toBe(2000)
  })

  it('ignores rows without a date and unknown participant names', () => {
    const rows = [
      { name: 'Foreign_Investor', buy: 999, sell: 0 }, // no date → dropped
      { date: '2026-04-10', name: 'SomethingElse', buy: 100, sell: 0 }, // no bucket
      { date: '2026-04-10', name: 'Foreign_Investor', buy: 500, sell: 100 },
    ]
    const out = transformInstitutionalRows(rows)
    expect(out).toHaveLength(1)
    expect(out[0]).toEqual({ date: '2026-04-10', foreign: 400, investment: 0, dealer: 0 })
  })

  it('does not turn boolean/array buy-sell fields into non-zero institutional flow', () => {
    const [row] = transformInstitutionalRows([
      { date: '2026-04-10', name: 'Foreign_Investor', buy: true, sell: [5] },
      { date: '2026-04-10', name: 'Investment_Trust', buy: '10', sell: 0 },
    ])

    expect(row.foreign).toBe(0)
    expect(row.investment).toBe(10)
  })
})

describe('finmind-cross-source · margin', () => {
  it('maps MarginPurchaseTodayBalance → marginBalance (NOT yesterday, NOT short sale)', () => {
    const rows = [
      {
        date: '2026-04-10',
        MarginPurchaseTodayBalance: 10300,
        MarginPurchaseYesterdayBalance: 10000,
        ShortSaleTodayBalance: 500,
      },
    ]
    const out = transformMarginRows(rows)
    expect(out[0].marginBalance).toBe(10300)
    expect(out[0].marginPrevBalance).toBe(10000)
    expect(out[0].shortBalance).toBe(500)
  })

  it('keeps a missing balance field as null (not a fabricated 0) and sorts newest→oldest', () => {
    // ROOT-A: was `it('coerces missing numeric fields to 0')` asserting marginBalance===0.
    // That assertion enshrined the bug — a missing newest balance fed
    // aggregateMarginChangePct a real 0 and fabricated a −100% margin collapse.
    const rows = [
      { date: '2026-04-09', MarginPurchaseTodayBalance: 9000 },
      { date: '2026-04-10' }, // FinMind didn't publish today's balance → unknown
    ]
    const out = transformMarginRows(rows)
    expect(out.map((r) => r.date)).toEqual(['2026-04-10', '2026-04-09'])
    expect(out[0].marginBalance).toBeNull()
    // buy/sell stay 0 (present row, untraded side); only balances go null
    expect(out[0].marginBuy).toBe(0)
  })

  it('does not fabricate a −100% margin change when the newest balance is missing', () => {
    // The user-facing payoff: a stock whose latest margin balance simply was not
    // published must read "coverage gap" (null), never "融資崩塌 −100%".
    const out = transformMarginRows([
      { date: '2026-04-09', MarginPurchaseTodayBalance: 9000 },
      { date: '2026-04-10' }, // missing newest balance
    ])
    expect(aggregateMarginChangePct(out, 2)).toBeNull()
  })

  it('treats an empty-string / blank balance as unknown (canonical parser, not Number("")===0)', () => {
    // Codex review #592: a weak local toNullableNumber let Number('')===0 keep
    // fabricating the collapse. The canonical parser rejects ''/'-'/'N/A'.
    for (const blank of ['', '  ', '-', 'N/A']) {
      const out = transformMarginRows([
        { date: '2026-04-09', MarginPurchaseTodayBalance: 9000 },
        { date: '2026-04-10', MarginPurchaseTodayBalance: blank },
      ])
      expect(out[0].marginBalance).toBeNull()
      expect(aggregateMarginChangePct(out, 2)).toBeNull()
    }
  })

  it('keeps accumulator zero semantics without coercing boolean/array buy-sell fields', () => {
    const [row] = transformMarginRows([
      {
        date: '2026-04-10',
        MarginPurchaseBuy: true,
        MarginPurchaseSell: [2],
        ShortSaleBuy: '3',
        ShortSaleSell: 0,
      },
    ])

    expect(row).toMatchObject({
      marginBuy: 0,
      marginSell: 0,
      shortBuy: 3,
      shortSell: 0,
    })
  })
})

describe('finmind-cross-source · deriveFinmindChipMetrics (reuses the snapshot aggregators)', () => {
  it('derives inst (張) + margin (%) + per-metric asOf, identical to feeding transformed rows to the aggregators', () => {
    const instRaw = [
      { date: '2026-06-18', name: 'Foreign_Investor', buy: 1_200_000, sell: 0 }, // +1200 張
      { date: '2026-06-17', name: 'Investment_Trust', buy: 300_000, sell: 0 }, // +300 張
      { date: '2026-06-16', name: 'Foreign_Investor', buy: 0, sell: 0 },
      { date: '2026-06-15', name: 'Foreign_Investor', buy: 0, sell: 0 },
      { date: '2026-06-12', name: 'Foreign_Investor', buy: 0, sell: 0 },
    ]
    const marginRaw = [
      { date: '2026-06-18', MarginPurchaseTodayBalance: 10_300 },
      { date: '2026-06-17', MarginPurchaseTodayBalance: 10_200 },
      { date: '2026-06-16', MarginPurchaseTodayBalance: 10_100 },
      { date: '2026-06-15', MarginPurchaseTodayBalance: 10_050 },
      { date: '2026-06-14', MarginPurchaseTodayBalance: 10_000 },
    ]
    const got = deriveFinmindChipMetrics(instRaw, marginRaw)
    // inst = sum over recent 5 trading days / 1000 = (1_200_000 + 300_000)/1000 = 1500 張
    expect(got.inst).toBe(1500)
    // margin = (10300 - 10000)/10000 * 100 = 3 over the full five-row window.
    expect(got.margin).toBeCloseTo(3, 6)
    expect(got.asOf).toEqual({ inst: '2026-06-18', margin: '2026-06-18' })
    // asOfWindow = the exact dates each aggregator drew from (newest→oldest):
    // inst = 5 trading days; margin = [latest, fifth-row baseline].
    expect(got.asOfWindow.inst).toEqual([
      '2026-06-18',
      '2026-06-17',
      '2026-06-16',
      '2026-06-15',
      '2026-06-12',
    ])
    expect(got.asOfWindow.margin).toEqual(['2026-06-18', '2026-06-14'])

    // Parity: deriving === transform → aggregator (no hand-rolled aggregation).
    expect(got.inst).toBe(aggregateInstitutionalNet(transformInstitutionalRows(instRaw)))
    expect(got.margin).toBe(aggregateMarginChangePct(transformMarginRows(marginRaw)))
  })

  it('returns null metrics + empty windows for empty input', () => {
    const empty = {
      inst: null,
      margin: null,
      asOf: { inst: null, margin: null },
      asOfWindow: { inst: [], margin: [] },
    }
    expect(deriveFinmindChipMetrics([], [])).toEqual(empty)
    expect(deriveFinmindChipMetrics(null, undefined)).toEqual(empty)
  })
})
