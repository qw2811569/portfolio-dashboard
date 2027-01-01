// @vitest-environment node

// #1109 殘餘 1：法人淨額的「沒有資料」不是 0，缺任一類法人的那天也不是完整的一天。
// 每個 expected 都手算寫死（股 → 張 = ÷1000），不從被測函式反推。

import { describe, expect, it, vi } from 'vitest'
import {
  aggregateInstitutionalBreakdown,
  aggregateInstitutionalNet,
} from '../../../../api/_lib/chips/aggregate.js'
import {
  buildInstitutionalCumulativeSeries,
  computeFocusSeriesByPortfolio,
} from '../../../../api/_lib/chips/focus-cron.js'

// 四種列（股）。
// Note: 5-day aggregator tests use 5 consecutive trading days (2026-06-04, 06-05, 06-08, 06-09, 06-10).
const COMPLETE_A = { date: '2026-06-01', foreign: 1_000_000, investment: 200_000, dealer: 50_000 } // +1250 張
const DEALER_NULL = { date: '2026-06-02', foreign: 300_000, investment: 100_000, dealer: null }
const ALL_NULL = { date: '2026-06-03', foreign: null, investment: null, dealer: null }
const EMPTY_STRING = { date: '2026-06-04', foreign: 500_000, investment: '', dealer: 10_000 }
const COMPLETE_B = { date: '2026-06-05', foreign: -200_000, investment: 50_000, dealer: 10_000 } // −140 張
const COMPLETE_C = { date: '2026-06-08', foreign: 400_000, investment: 0, dealer: 0 } // +400 張（真 0）
const COMPLETE_D = { date: '2026-06-09', foreign: 100_000, investment: 100_000, dealer: 100_000 } // +300 張
const COMPLETE_E = { date: '2026-06-10', foreign: 0, investment: 0, dealer: 0 } // 0 張（真 0）

const WIN_COMPLETE_A = { ...COMPLETE_A, date: '2026-06-04' }
const WIN_DEALER_NULL = { ...DEALER_NULL, date: '2026-06-04' }
const WIN_ALL_NULL = { ...ALL_NULL, date: '2026-06-04' }

describe('aggregateInstitutionalNet · incomplete day is not a full day', () => {
  it('normal: five complete days sum, real zeros stay zero', () => {
    // 1250 − 140 + 400 + 300 + 0 = 1810
    expect(
      aggregateInstitutionalNet([WIN_COMPLETE_A, COMPLETE_B, COMPLETE_C, COMPLETE_D, COMPLETE_E])
    ).toBe(1810)
  })

  it('dealer null inside the window → null (not foreign+investment as the whole day)', () => {
    expect(
      aggregateInstitutionalNet([WIN_DEALER_NULL, COMPLETE_B, COMPLETE_C, COMPLETE_D, COMPLETE_E])
    ).toBeNull()
  })

  it('all three null inside the window → null (not a 4-day sum labeled 5-day)', () => {
    expect(
      aggregateInstitutionalNet([WIN_ALL_NULL, COMPLETE_B, COMPLETE_C, COMPLETE_D, COMPLETE_E])
    ).toBeNull()
  })

  it("empty string inside the window → null (Number('') is not 0 股)", () => {
    expect(
      aggregateInstitutionalNet([EMPTY_STRING, COMPLETE_B, COMPLETE_C, COMPLETE_D, COMPLETE_E])
    ).toBeNull()
  })

  it('incomplete day older than the 5-row window does not poison it', () => {
    // window = B..E + WIN_COMPLETE_A (06-04..06-10); DEALER_NULL (06-02) is older than the 5-day window
    // 1250 − 140 + 400 + 300 + 0 = 1810
    expect(
      aggregateInstitutionalNet([
        WIN_COMPLETE_A,
        DEALER_NULL,
        COMPLETE_B,
        COMPLETE_C,
        COMPLETE_D,
        COMPLETE_E,
      ])
    ).toBe(1810)
  })
})

describe('aggregateInstitutionalBreakdown · per-actor sums stay consistent with total', () => {
  it('normal: per-actor sums and total', () => {
    const rows = [WIN_COMPLETE_A, COMPLETE_B, COMPLETE_C, COMPLETE_D, COMPLETE_E]
    // foreign 1000−200+400+100+0=1300; investment 200+50+0+100+0=350; dealer 50+10+0+100+0=160
    expect(aggregateInstitutionalBreakdown(rows)).toEqual({
      foreign: 1300,
      investment: 350,
      dealer: 160,
      total: 1810,
    })
  })

  it('dealer null one day: dealer + total null, foreign/investment (present every day) kept', () => {
    const rows = [WIN_DEALER_NULL, COMPLETE_B, COMPLETE_C, COMPLETE_D, COMPLETE_E]
    // foreign 300−200+400+100+0=600; investment 100+50+0+100+0=250
    const breakdown = aggregateInstitutionalBreakdown(rows)
    expect(breakdown).toEqual({ foreign: 600, investment: 250, dealer: null, total: null })
    expect(breakdown?.total).toBe(aggregateInstitutionalNet(rows))
  })

  it('all-null day: every actor + total null → null', () => {
    const rows = [WIN_ALL_NULL, COMPLETE_B, COMPLETE_C, COMPLETE_D, COMPLETE_E]
    expect(aggregateInstitutionalBreakdown(rows)).toBeNull()
    expect(aggregateInstitutionalNet(rows)).toBeNull()
  })

  it("empty-string investment: investment + total null; '' never becomes 0", () => {
    const rows = [EMPTY_STRING, COMPLETE_B, COMPLETE_C, COMPLETE_D, COMPLETE_E]
    // foreign 500−200+400+100+0=800; dealer 10+10+0+100+0=120
    expect(aggregateInstitutionalBreakdown(rows)).toEqual({
      foreign: 800,
      investment: null,
      dealer: 120,
      total: null,
    })
  })
})

describe('buildInstitutionalCumulativeSeries · no 0-substitution, no splice across a gap', () => {
  it('normal: cumulates every complete day', () => {
    // 1250, 1250−140=1110, 1110+400=1510
    expect(buildInstitutionalCumulativeSeries([COMPLETE_C, COMPLETE_A, COMPLETE_B])).toEqual({
      series: [
        { date: '2026-06-01', value: 1250 },
        { date: '2026-06-05', value: 1110 },
        { date: '2026-06-08', value: 1510 },
      ],
      incompleteDates: [],
    })
  })

  it('dealer null day: series restarts after it and the date is reported', () => {
    // pre-fix would count 06-02 as 300+100+0 = 400 張 and cumulate through it
    expect(
      buildInstitutionalCumulativeSeries([COMPLETE_A, DEALER_NULL, COMPLETE_B, COMPLETE_C])
    ).toEqual({
      series: [
        { date: '2026-06-05', value: -140 },
        { date: '2026-06-08', value: 260 },
      ],
      incompleteDates: ['2026-06-02'],
    })
  })

  it('all-null day: not a 0-net day', () => {
    expect(buildInstitutionalCumulativeSeries([COMPLETE_A, ALL_NULL, COMPLETE_B])).toEqual({
      series: [{ date: '2026-06-05', value: -140 }],
      incompleteDates: ['2026-06-03'],
    })
  })

  it('empty-string component: the day is incomplete', () => {
    expect(buildInstitutionalCumulativeSeries([EMPTY_STRING, COMPLETE_B])).toEqual({
      series: [{ date: '2026-06-05', value: -140 }],
      incompleteDates: ['2026-06-04'],
    })
  })

  it('latest day incomplete: nothing after it can be cumulated honestly', () => {
    expect(
      buildInstitutionalCumulativeSeries([
        COMPLETE_A,
        COMPLETE_B,
        { ...ALL_NULL, date: '2026-06-09' },
      ])
    ).toEqual({
      series: [],
      incompleteDates: ['2026-06-09'],
    })
  })
})

describe('computeFocusSeriesByPortfolio · consumer acts on incomplete chips days', () => {
  const DATES = Array.from({ length: 8 }, (_, i) => `2026-06-0${i + 1}`)
  const baseInput = {
    snapshotDate: '2026-06-08',
    startDate: '2026-06-01',
    generatedAt: '2026-06-08T14:00:00.000Z',
  }
  const logger = { info: vi.fn(), warn: vi.fn() }
  const priceUp = async () => DATES.map((date, i) => ({ date, close: 100 + i * 10 }))
  // price and chips rising together → no divergence card
  const instTogether = (incompleteIndex) =>
    DATES.map((date, i) =>
      i === incompleteIndex
        ? { date, foreign: 800_000, investment: 0, dealer: null }
        : { date, foreign: 800_000, investment: 0, dealer: 0 }
    )

  it('only holding has an incomplete day and no card → focus unavailable, not「沒有背離」', async () => {
    const out = await computeFocusSeriesByPortfolio({
      ...baseInput,
      portfolios: [{ portfolioId: 'me', stocks: [{ code: '2330' }] }],
      deps: {
        fetchPriceSeries: priceUp,
        fetchInstRows: async () => ({ data: instTogether(4) }),
        logger,
      },
    })
    expect(out.me).toBeNull()
  })

  // FIX1 (Codex R1 F1): this used to publish cards:[] + partial_series_unavailable
  // with mode:'full', which the API served and the UI rendered as「沒有背離」.
  it('a clean holding + an incomplete holding with no cards → focus unavailable (null)', async () => {
    const out = await computeFocusSeriesByPortfolio({
      ...baseInput,
      portfolios: [{ portfolioId: 'me', stocks: [{ code: '2330' }, { code: '2317' }] }],
      deps: {
        fetchPriceSeries: priceUp,
        fetchInstRows: async (code) => ({ data: instTogether(code === '2317' ? 4 : -1) }),
        logger,
      },
    })
    expect(out.me).toBeNull()
  })

  it('a clean holding + a fetch-failed holding with no cards → focus unavailable (null)', async () => {
    const out = await computeFocusSeriesByPortfolio({
      ...baseInput,
      portfolios: [{ portfolioId: 'me', stocks: [{ code: '2330' }, { code: '2317' }] }],
      deps: {
        fetchPriceSeries: priceUp,
        fetchInstRows: async (code) => {
          if (code === '2317') throw new Error('fixture outage')
          return { data: instTogether(-1) }
        },
        logger,
      },
    })
    expect(out.me).toBeNull()
  })

  it('all holdings clean with no cards → still a real「沒有背離」answer', async () => {
    const out = await computeFocusSeriesByPortfolio({
      ...baseInput,
      portfolios: [{ portfolioId: 'me', stocks: [{ code: '2330' }, { code: '2317' }] }],
      deps: {
        fetchPriceSeries: priceUp,
        fetchInstRows: async () => ({ data: instTogether(-1) }),
        logger,
      },
    })
    expect(out.me.cards).toEqual([])
    expect(out.me.provenance.coverage).toMatchObject({
      usable: 2,
      seriesErrors: 0,
      reason: 'no_qualified_candidates',
    })
  })

  it('a card built from the post-gap tail starts its window after the incomplete day', async () => {
    const out = await computeFocusSeriesByPortfolio({
      ...baseInput,
      portfolios: [{ portfolioId: 'me', stocks: [{ code: '2330' }] }],
      deps: {
        fetchPriceSeries: priceUp,
        fetchInstRows: async () => ({
          data: DATES.map((date, i) =>
            i === 0
              ? { date, foreign: -800_000, investment: null, dealer: -100_000 }
              : { date, foreign: -800_000, investment: -100_000, dealer: -100_000 }
          ),
        }),
        logger,
      },
    })
    expect(out.me.cards).toHaveLength(1)
    // 7 complete days 06-02..06-08, each −1000 張: cumulative −1000 … −7000 → delta −6000
    expect(out.me.cards[0].metrics.chips).toMatchObject({ start: -1000, end: -7000, delta: -6000 })
    expect(out.me.cards[0].body).toContain('視窗 2026-06-02→2026-06-08')
  })
})
