// @vitest-environment node

import { describe, expect, it, vi } from 'vitest'
import {
  computeFocusSeriesByPortfolio,
  buildInstitutionalCumulativeSeries,
  hashCodes,
} from '../../../../api/_lib/chips/focus-cron.js'

const DATES = Array.from({ length: 8 }, (_, i) => `2026-06-0${i + 1}`)

// Diverging fixture: price up, inst cumulative down → 出貨-style divergence.
function priceUp() {
  return DATES.map((date, i) => ({ date, close: 100 + i * 10 }))
}
function instRowsDown() {
  // daily nets all negative → cumulative falls (股, /1000 → 張)
  return DATES.map((date) => ({ date, foreign: -800_000, investment: -100_000, dealer: -100_000 }))
}

function deps(over = {}) {
  return {
    fetchPriceSeries: vi.fn(async () => priceUp()),
    fetchInstRows: vi.fn(async () => ({ data: instRowsDown() })),
    logger: { info: vi.fn(), warn: vi.fn() },
    ...over,
  }
}

const baseInput = {
  snapshotDate: '2026-06-08',
  startDate: '2026-06-01',
  generatedAt: '2026-06-08T14:00:00.000Z',
}

describe('buildInstitutionalCumulativeSeries', () => {
  it('cumulates daily nets 股→張 ascending by date', () => {
    const out = buildInstitutionalCumulativeSeries([
      { date: '2026-06-02', foreign: 1_000_000, investment: 0, dealer: 0 }, // +1000 張
      { date: '2026-06-01', foreign: 500_000, investment: 0, dealer: 0 }, // +500 張
    ])
    expect(out).toEqual({
      series: [
        { date: '2026-06-01', value: 500 },
        { date: '2026-06-02', value: 1500 },
      ],
      incompleteDates: [],
    })
  })

  it('skips undated rows; a non-numeric component makes the day incomplete', () => {
    expect(
      buildInstitutionalCumulativeSeries([{ foreign: 1 }, { date: '2026-06-01', foreign: 'x' }])
    ).toEqual({ series: [], incompleteDates: ['2026-06-01'] })
  })

  it('delegates to institutionalRowNetShares: honors official total and alternate actor keys', () => {
    const out = buildInstitutionalCumulativeSeries([
      { date: '2026-06-01', foreign: null, investment: 100_000, dealer: 50_000, total: 500_000 },
      { date: '2026-06-02', foreign: 0, investment: null, dealer: 0, total: 0 },
      {
        date: '2026-06-03',
        Foreign_Investor: 300_000,
        Investment_Trust: 200_000,
        Dealer_self: -100_000,
      },
    ])
    expect(out).toEqual({
      series: [
        { date: '2026-06-01', value: 500 },
        { date: '2026-06-02', value: 500 },
        { date: '2026-06-03', value: 900 },
      ],
      incompleteDates: [],
    })
  })

  it('preserves sub-lot fractions in cumulative series (600 shares -> 0.6 lots)（原本就對、不能弄壞）', () => {
    const out = buildInstitutionalCumulativeSeries([
      { date: '2026-06-01', foreign: 600, investment: 0, dealer: 0 },
      { date: '2026-06-02', foreign: 600, investment: 0, dealer: 0 },
    ])
    expect(out.incompleteDates).toEqual([])
    expect(out.series[0]).toEqual({ date: '2026-06-01', value: 0.6 })
    expect(out.series[1].date).toBe('2026-06-02')
    expect(out.series[1].value).toBeCloseTo(1.2, 10)
  })

  it('delegates 股→張 conversion to canonical sharesToLots (reverting to /1000 fails)', async () => {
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
      const freshFocusCron = await import('../../../../api/_lib/chips/focus-cron.js')
      const out = freshFocusCron.buildInstitutionalCumulativeSeries([
        { date: '2026-06-01', foreign: 600, investment: 0, dealer: 0 },
        { date: '2026-06-02', foreign: 400, investment: 0, dealer: 0 },
      ])
      expect(out).toEqual({
        series: [
          { date: '2026-06-01', value: 46_200 },
          { date: '2026-06-02', value: 77_000 },
        ],
        incompleteDates: [],
      })
      expect(sentinel).toHaveBeenCalledWith(600)
      expect(sentinel).toHaveBeenCalledWith(400)
    } finally {
      vi.doUnmock('../../../../src/lib/institutionalUnits.js')
      vi.resetModules()
    }
  })
})

describe('computeFocusSeriesByPortfolio', () => {
  it('produces a validated per-portfolio payload with cards for divergent holdings', async () => {
    const d = deps()
    const out = await computeFocusSeriesByPortfolio({
      ...baseInput,
      portfolios: [{ portfolioId: 'me', stocks: [{ code: '2330', name: '台積電' }] }],
      deps: d,
    })
    const focus = out.me
    expect(focus).not.toBeNull()
    expect(focus.version).toBe(1)
    expect(focus.scope).toMatchObject({ type: 'portfolio', portfolioId: 'me', codeCount: 1 })
    expect(focus.cards.length).toBeGreaterThan(0)
    expect(focus.cards[0].chartLabel).toBe('法人累計買賣超（日）')
    expect(focus.provenance.coverage.mode).toBe('full')
  })

  it('cards:[] with reason no_qualified_candidates when nothing diverges', async () => {
    // price and chips both rising together → weak signal → no cards.
    const d = deps({
      fetchInstRows: vi.fn(async () => ({
        data: DATES.map((date) => ({ date, foreign: 800_000, investment: 0, dealer: 0 })),
      })),
    })
    const out = await computeFocusSeriesByPortfolio({
      ...baseInput,
      portfolios: [{ portfolioId: 'me', stocks: [{ code: '2330' }] }],
      deps: d,
    })
    expect(out.me.cards).toEqual([])
    expect(out.me.provenance.coverage.reason).toBe('no_qualified_candidates')
  })

  it('PRIMARY first + budget guard: expired deadline → others null with warn, primary computed', async () => {
    let t = 0
    const d = deps({
      now: () => t,
      // each series load advances the clock past the deadline
      fetchPriceSeries: vi.fn(async () => {
        t += 200
        return priceUp()
      }),
    })
    const out = await computeFocusSeriesByPortfolio({
      ...baseInput,
      deadlineMs: 100, // expires after the first stock's fetch
      portfolios: [
        { portfolioId: 'other', stocks: [{ code: '1101' }] },
        { portfolioId: 'me', stocks: [{ code: '2330' }] }, // primary — must run FIRST
      ],
      deps: d,
    })
    // primary ran (its fetch is what burned the budget) …
    expect(out.me).not.toBeNull()
    // … the non-primary then hit the guard → null.
    expect(out.other).toBeNull()
    expect(d.logger.warn).toHaveBeenCalled()
  })

  it('dedupes series fetches for codes shared across portfolios', async () => {
    const d = deps()
    await computeFocusSeriesByPortfolio({
      ...baseInput,
      portfolios: [
        { portfolioId: 'me', stocks: [{ code: '2330' }] },
        { portfolioId: 'fund', stocks: [{ code: '2330' }] }, // same code
      ],
      deps: d,
    })
    expect(d.fetchPriceSeries).toHaveBeenCalledTimes(1) // cached for the second portfolio
    expect(d.fetchInstRows).toHaveBeenCalledTimes(1)
  })

  it('HONESTY: all series fetches failing → focus UNAVAILABLE (null), never「no divergence」', async () => {
    // Qwen R39: a FinMind outage must NOT render the (false) empty-state claim
    //「本期沒有背離標的」— unavailable → null → UI shows the labeled fallback.
    let call = 0
    const d = deps({
      fetchPriceSeries: vi.fn(async () => {
        call += 1
        if (call === 1) return { rows: [], error: 'rate_limited' } // primary: outage
        return { rows: priceUp(), error: null }
      }),
      fetchInstRows: vi.fn(async () => {
        if (call === 1) throw new Error('finmind down')
        return { data: instRowsDown() }
      }),
    })
    const out = await computeFocusSeriesByPortfolio({
      ...baseInput,
      portfolios: [
        { portfolioId: 'me', stocks: [{ code: '2330' }] },
        { portfolioId: 'fund', stocks: [{ code: '1101' }] },
      ],
      deps: d,
    })
    expect(out.me).toBeNull() // unavailable, NOT cards:[]
    expect(out.fund).not.toBeNull() // isolation: the second portfolio computed fine
    expect(out.fund.cards.length).toBeGreaterThan(0)
  })

  it('W0 {rows,error} contract: successful fetch flows through to cards + seriesErrors=0', async () => {
    const d = deps({
      fetchPriceSeries: vi.fn(async () => ({ rows: priceUp(), error: null })),
    })
    const out = await computeFocusSeriesByPortfolio({
      ...baseInput,
      portfolios: [{ portfolioId: 'me', stocks: [{ code: '2330' }] }],
      deps: d,
    })
    expect(out.me.cards.length).toBeGreaterThan(0)
    expect(out.me.provenance.coverage.seriesErrors).toBe(0)
  })
})

describe('hashCodes', () => {
  it('is order-insensitive and trims', () => {
    expect(hashCodes(['2454', ' 2330 '])).toBe(hashCodes(['2330', '2454']))
  })
})

describe('Codex R44 blocker regressions', () => {
  const DATES8 = Array.from({ length: 8 }, (_, i) => `2026-06-0${i + 1}`)
  const priceUp8 = () => DATES8.map((date, i) => ({ date, close: 100 + i * 10 }))

  it('B1: a RESOLVED fallback SourceResult counts as fetch error → unavailable, not「no divergence」', async () => {
    // T86 outage: adapter resolves { data: [], provenance: { freshness:'fallback',
    // fallbackReason:'twse-failed' } } — price healthy. Old code saw "clean
    // empty chips" → cards:[] →「沒有背離」. Must be null (unavailable).
    const d = {
      fetchPriceSeries: vi.fn(async () => ({ rows: priceUp8(), error: null })),
      fetchInstRows: vi.fn(async () => ({
        data: [],
        provenance: { freshness: 'fallback', fallbackReason: 'twse-failed' },
      })),
      logger: { info: vi.fn(), warn: vi.fn() },
    }
    const out = await computeFocusSeriesByPortfolio({
      snapshotDate: '2026-06-08',
      startDate: '2026-06-01',
      generatedAt: '2026-06-08T14:00:00.000Z',
      portfolios: [{ portfolioId: 'me', stocks: [{ code: '2330' }] }],
      deps: d,
    })
    expect(out.me).toBeNull()
    expect(d.logger.warn).toHaveBeenCalled()
  })

  it('B3: deadline mid-portfolio with zero cards → unavailable (an incomplete scan is not a verdict)', async () => {
    let t = 0
    const d = {
      now: () => t,
      fetchPriceSeries: vi.fn(async () => {
        t += 500 // first stock's fetch burns past the deadline
        return { rows: priceUp8(), error: null }
      }),
      // aligned series → no divergence → no cards from the one scanned stock
      fetchInstRows: vi.fn(async () => ({
        data: DATES8.map((date) => ({ date, foreign: 800_000, investment: 0, dealer: 0 })),
      })),
      logger: { info: vi.fn(), warn: vi.fn() },
    }
    const out = await computeFocusSeriesByPortfolio({
      snapshotDate: '2026-06-08',
      startDate: '2026-06-01',
      generatedAt: '2026-06-08T14:00:00.000Z',
      deadlineMs: 100,
      portfolios: [
        { portfolioId: 'me', stocks: [{ code: '2330' }, { code: '2454' }, { code: '2317' }] },
      ],
      deps: d,
    })
    // 1 of 3 scanned (no divergence found), 2 unscanned → must NOT claim
    //「no qualified candidates」over a 1/3 scan.
    expect(out.me).toBeNull()
  })

  it('scope.universeCodes carries the FULL pre-denylist universe for the endpoint check (B2)', async () => {
    const d = {
      fetchPriceSeries: vi.fn(async () => ({ rows: priceUp8(), error: null })),
      fetchInstRows: vi.fn(async () => ({
        data: DATES8.map((date) => ({ date, foreign: -800_000, investment: 0, dealer: 0 })),
      })),
      logger: { info: vi.fn(), warn: vi.fn() },
    }
    const out = await computeFocusSeriesByPortfolio({
      snapshotDate: '2026-06-08',
      startDate: '2026-06-01',
      generatedAt: '2026-06-08T14:00:00.000Z',
      portfolios: [
        {
          portfolioId: 'me',
          stocks: [{ code: '2330' }], // post-denylist
          universeCodes: ['2330', '702157'], // pre-denylist (warrant included)
        },
      ],
      deps: d,
    })
    expect(out.me.scope.universeCodes).toEqual(['2330', '702157'])
  })
})
