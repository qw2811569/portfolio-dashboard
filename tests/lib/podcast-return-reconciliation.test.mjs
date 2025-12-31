// @ts-check
import { describe, it, expect } from 'vitest'
import {
  pickStartAndLatest,
  computeReturnRow,
  buildReturnReconciliation,
  renderReturnTableMarkdown,
  renderReturnTableCsv,
} from '../../scripts/lib/podcast-return-reconciliation.mjs'

// Oracle: the host's hand-made 2026-06-05 table (verified to match real FinMind).
const PODCAST_DATE = '2026-06-05'

describe('pickStartAndLatest', () => {
  it('start = open on first trading day strictly after join; latest = close on/<= podcastDate', () => {
    const rows = [
      { date: '2026-05-23', open: 1000, close: 1010 }, // join day — excluded
      { date: '2026-05-25', open: 1020, close: 1015 }, // first trading day after join
      { date: '2026-06-05', open: 940, close: 933 }, // latest
      { date: '2026-06-06', open: 930, close: 920 }, // after podcastDate — excluded
    ]
    const r = pickStartAndLatest(rows, '2026-05-23', PODCAST_DATE)
    expect(r.start_date).toBe('2026-05-25')
    expect(r.start_open).toBe(1020)
    expect(r.latest_date).toBe('2026-06-05')
    expect(r.latest_close).toBe(933)
  })
  it('weekend join (Sat 5/23) → first trading day Mon 5/25 (FinMind has trading days only)', () => {
    const rows = [
      { date: '2026-05-25', open: 149.5, close: 150 },
      { date: '2026-06-05', open: 170, close: 171 },
    ]
    expect(pickStartAndLatest(rows, '2026-05-23', PODCAST_DATE).start_open).toBe(149.5)
  })
  it('empty / malformed rows → nulls, no throw', () => {
    expect(pickStartAndLatest([], '2026-05-23', PODCAST_DATE).start_open).toBe(null)
    expect(pickStartAndLatest(/** @type {any} */ (null), '2026-05-23', PODCAST_DATE).latest_close).toBe(null)
  })
})

describe('computeReturnRow — reproduces the host hand-made numbers', () => {
  const cases = [
    { code: '3231', name: '緯創', join: '2026-05-25', open: 149.5, close: 171, ret: 14.38 },
    { code: '3037', name: '欣興', join: '2026-05-23', open: 1020, close: 933, ret: -8.53 },
    { code: '8046', name: '南電', join: '2026-05-23', open: 940, close: 845, ret: -10.11 },
    { code: '2356', name: '英業達', join: '2026-05-25', open: 69, close: 76.8, ret: 11.3 },
    { code: '6669', name: '緯穎', join: '2026-05-25', open: 5600, close: 5660, ret: 1.07 },
  ]
  for (const c of cases) {
    it(`${c.code} ${c.name} → ${c.ret}%`, () => {
      const start = c.join === '2026-05-23' ? '2026-05-25' : '2026-05-26'
      const rows = [
        { date: start, open: c.open, close: c.open + 1 },
        { date: PODCAST_DATE, open: c.close - 1, close: c.close },
      ]
      const row = computeReturnRow({ code: c.code, name: c.name, joined_date: c.join }, rows, {
        podcastDate: PODCAST_DATE,
      })
      expect(row.start_open).toBe(c.open)
      expect(row.latest_close_official).toBe(c.close)
      expect(row.return_pct).toBe(c.ret)
      expect(row.latest_source).toBe('FinMind')
      expect(row.incomplete).toBe(false)
    })
  }

  it('official cross-check: when official close given, headline uses it + records Δ vs FinMind', () => {
    const rows = [
      { date: '2026-05-29', open: 168.5, close: 169 },
      { date: PODCAST_DATE, open: 157, close: 156 }, // FinMind close 156
    ]
    const row = computeReturnRow({ code: '8086', name: '宏捷科', joined_date: '2026-05-28' }, rows, {
      podcastDate: PODCAST_DATE,
      officialClose: 156, // TPEx official agrees
      officialSource: 'TPEx OpenAPI',
    })
    expect(row.latest_source).toBe('TPEx OpenAPI')
    expect(row.finmind_close_check).toBe(156)
    expect(row.official_minus_finmind).toBe(0)
    expect(row.return_pct).toBe(-7.42)
  })

  it('incomplete data (no price rows) → return null + incomplete flag (never a silent 0%)', () => {
    const row = computeReturnRow({ code: '9999', name: 'x', joined_date: '2026-05-25' }, [], {
      podcastDate: PODCAST_DATE,
    })
    expect(row.return_pct).toBe(null)
    expect(row.incomplete).toBe(true)
  })

  it('legacy return_pct is finite-or-null and the CSV never serializes Infinity (Codex N7)', () => {
    // A subnormal (but > 0) raw start_open overflows the division to Infinity.
    const rows = [
      { date: '2026-05-25', open: 5e-324, close: 5e-324 },
      { date: PODCAST_DATE, open: 1, close: 1 },
    ]
    const row = computeReturnRow({ code: '4444', name: 'x', joined_date: '2026-05-23' }, rows, {
      podcastDate: PODCAST_DATE,
    })
    expect(row.return_pct).toBeNull() // never Infinity
    const csv = renderReturnTableCsv([row])
    expect(csv).not.toContain('Infinity')
    expect(csv).not.toContain('NaN')
  })
})

describe('buildReturnReconciliation + renderers', () => {
  const stocks = [
    { code: '3231', name: '緯創', primary_label: '便宜還沒被搶光', joined_date: '2026-05-25' },
    { code: '3037', name: '欣興', primary_label: 'ABF 第3層', joined_date: '2026-05-23' },
  ]
  const priceByCode = {
    '3231': [
      { date: '2026-05-26', open: 149.5, close: 150 },
      { date: '2026-06-05', open: 170, close: 171 },
    ],
    '3037': [
      { date: '2026-05-25', open: 1020, close: 1015 },
      { date: '2026-06-05', open: 940, close: 933 },
    ],
  }

  it('builds rows via injected fetcher; a per-stock fetch throw degrades that row only', async () => {
    const rows = await buildReturnReconciliation(stocks, PODCAST_DATE, {
      fetchPriceRows: async (code) => {
        if (code === '3037') throw new Error('rate limited')
        return priceByCode[code]
      },
    })
    expect(rows).toHaveLength(2)
    expect(rows[0].return_pct).toBe(14.38) // 緯創 ok
    expect(rows[1].incomplete).toBe(true) // 欣興 fetch failed → degraded, not crashed
  })

  it('markdown table + CSV contain the returns', async () => {
    const rows = await buildReturnReconciliation(stocks, PODCAST_DATE, {
      fetchPriceRows: async (code) => priceByCode[code],
    })
    const md = renderReturnTableMarkdown(rows, PODCAST_DATE)
    expect(md).toContain('十檔報酬對帳')
    // PR-3a: headline column is now 含息總報酬. No adjusted rows are injected in
    // this case, so the headline is withheld (含息待補) and the raw price return is
    // shown as 價差 in the note — never as the headline total return.
    expect(md).toContain('含息總報酬')
    expect(md).toContain('含息待補')
    expect(md).toContain('+14.38%') // raw price return, labeled 價差
    expect(md).toContain('-8.53%')
    expect(md).not.toContain('FinMind 為主源')
    const csv = renderReturnTableCsv(rows)
    // Additive schema: legacy return_pct kept AND new total_return_pct appended.
    expect(csv.split('\n')[0]).toContain('return_pct')
    expect(csv.split('\n')[0]).toContain('total_return_pct')
    expect(csv).toContain('3231,緯創')
    expect(csv).toContain(',14.38') // legacy raw return_pct preserved
  })

  it('total-return path: injected adjusted + events → 含息 headline, algo-crosschecked, raw kept separate', async () => {
    const rows = await buildReturnReconciliation(
      [{ code: 'T1', name: 'x', joined_date: '2024-06-30' }],
      '2025-07-20',
      {
        fetchPriceRows: async () => [
          { date: '2024-07-01', open: 100, close: 100 },
          { date: '2025-07-18', open: 95, close: 95 },
        ],
        // adjusted start 90 → end 95 = +5.56% total return
        fetchAdjustedPriceRows: async () => [
          { date: '2024-07-01', open: 90, close: 90 },
          { date: '2025-07-18', open: 95, close: 95 },
        ],
        // one cash dividend: factor after/before = 90/100 = 0.9 → B1 reconstruct
        // adjStartEquiv 100×0.9=90; 95/90-1 = +5.56% (matches A → algo-crosschecked)
        fetchCorporateActionEvents: async () => ({
          dividendResultRows: [
            { date: '2024-10-01', before_price: 100, after_price: 90, stock_or_cache_dividend: '息' },
          ],
          splitRows: [],
          capitalReductionRows: [],
          parValueChangeRows: [],
          sourceStatus: { dividendResult: 'ok', split: 'ok', capitalReduction: 'ok', parValueChange: 'ok' },
        }),
        fetchParValueTable: async () => ({ rows: [], status: 'ok' }),
      }
    )
    const r = rows[0]
    expect(r.total_return_pct).toBe(5.56) // 含息 headline (method A)
    expect(r.return_basis).toBe('adjusted-total')
    expect(r.confidence).toBe('algo-crosschecked')
    expect(r.crosscheck_independence).toBe('same-vendor')
    expect(r.crosscheck_delta_pp).toBe(0) // A ≈ B1
    expect(r.price_return_pct).toBe(-5) // raw (95-100)/100 — NOT the headline
    expect(r.freshness).toBe('stale') // effective 2025-07-18 < requested 2025-07-20
    expect(r.effective_as_of_label).toBe('2025-07-18(週五)')
  })

  it('event-fetch THROW → coverage incomplete → single-source-adjusted (never false algo-crosschecked · Codex B3)', async () => {
    const rows = await buildReturnReconciliation(
      [{ code: 'T3', name: 'z', joined_date: '2024-06-30' }],
      '2025-07-20',
      {
        fetchPriceRows: async () => [
          { date: '2024-07-01', open: 100, close: 100 },
          { date: '2025-07-18', open: 110, close: 110 },
        ],
        fetchAdjustedPriceRows: async () => [
          { date: '2024-07-01', open: 100, close: 100 },
          { date: '2025-07-18', open: 110, close: 110 },
        ],
        fetchCorporateActionEvents: async () => {
          throw new Error('event outage')
        },
        fetchParValueTable: async () => ({ rows: [], status: 'ok' }),
      }
    )
    const r = rows[0]
    expect(r.total_return_pct).toBe(10) // A headline still shown
    expect(r.confidence).toBe('single-source-adjusted') // NOT algo-crosschecked
    expect(r.return_warning).toBe('algorithm_check_unavailable')
  })

  it('markdown shows the ADJUSTED start, never a raw start_open beside a 含息 headline (Codex B4)', async () => {
    const rows = await buildReturnReconciliation(
      [{ code: '0050', name: '元大台灣50', joined_date: '2024-06-30' }],
      '2025-07-20',
      {
        fetchPriceRows: async () => [
          { date: '2024-07-01', open: 186.55, close: 186.55 },
          { date: '2025-07-18', open: 51.45, close: 51.45 },
        ],
        fetchAdjustedPriceRows: async () => [
          { date: '2024-07-01', open: 44.54, close: 44.54 },
          { date: '2025-07-18', open: 50.07, close: 50.07 },
        ],
        fetchCorporateActionEvents: async () => ({
          dividendResultRows: [],
          splitRows: [{ date: '2025-06-18', type: '分割', before_price: 188.65, after_price: 47.16 }],
          capitalReductionRows: [],
          parValueChangeRows: [],
          sourceStatus: { dividendResult: 'ok', split: 'ok', capitalReduction: 'ok', parValueChange: 'ok' },
        }),
        fetchParValueTable: async () => ({ rows: [], status: 'ok' }),
      }
    )
    const md = renderReturnTableMarkdown(rows, '2025-07-20')
    expect(md).toContain('44.54') // adjusted start
    expect(md).not.toContain('186.55') // raw start never beside the adjusted headline
  })

  it('N3: crosscheck-endpoint-misalignment renders a VISIBLE note, never blank', async () => {
    const rows = await buildReturnReconciliation(
      [{ code: 'T4', name: 'w', joined_date: '2024-06-30' }],
      '2025-07-20',
      {
        // raw window ends 2025-07-17 (hole), adjusted ends 2025-07-18 → endpoints differ
        fetchPriceRows: async () => [
          { date: '2024-07-01', open: 100, close: 100 },
          { date: '2025-07-17', open: 105, close: 105 },
        ],
        fetchAdjustedPriceRows: async () => [
          { date: '2024-07-01', open: 100, close: 100 },
          { date: '2025-07-18', open: 110, close: 110 },
        ],
        fetchCorporateActionEvents: async () => ({
          dividendResultRows: [],
          splitRows: [],
          capitalReductionRows: [],
          parValueChangeRows: [],
          sourceStatus: { dividendResult: 'ok', split: 'ok', capitalReduction: 'ok', parValueChange: 'ok' },
        }),
        fetchParValueTable: async () => ({ rows: [], status: 'ok' }),
      }
    )
    expect(rows[0].return_warning).toBe('crosscheck-endpoint-misalignment')
    const md = renderReturnTableMarkdown(rows, '2025-07-20')
    expect(md).toContain('端點未對齊') // rendered, not silently dropped
  })

  it('N4: markdown pairs the adjusted start VALUE with the adjusted start DATE, not the raw start date', async () => {
    const rows = await buildReturnReconciliation(
      [{ code: 'T5', name: 'v', joined_date: '2024-06-30' }],
      '2025-07-20',
      {
        // raw series has a hole: its first post-join row is 2024-07-03 …
        fetchPriceRows: async () => [
          { date: '2024-07-03', open: 100, close: 100 },
          { date: '2025-07-18', open: 110, close: 110 },
        ],
        // … but the adjusted series starts 2024-07-01 at 90.
        fetchAdjustedPriceRows: async () => [
          { date: '2024-07-01', open: 90, close: 90 },
          { date: '2025-07-18', open: 99, close: 99 },
        ],
        fetchCorporateActionEvents: async () => ({
          dividendResultRows: [],
          splitRows: [],
          capitalReductionRows: [],
          parValueChangeRows: [],
          sourceStatus: { dividendResult: 'ok', split: 'ok', capitalReduction: 'ok', parValueChange: 'ok' },
        }),
        fetchParValueTable: async () => ({ rows: [], status: 'ok' }),
      }
    )
    expect(rows[0].adjusted_start_date).toBe('2024-07-01')
    const md = renderReturnTableMarkdown(rows, '2025-07-20')
    expect(md).toContain('2024-07-01') // adjusted start date shown
    expect(md).not.toContain('2024-07-03') // raw start date never paired with the adjusted value
  })

  it('par-value whole-table fetch failure → coverage incomplete → algorithm_check_unavailable', async () => {
    const rows = await buildReturnReconciliation(
      [{ code: 'T2', name: 'y', joined_date: '2024-06-30' }],
      '2025-07-20',
      {
        fetchPriceRows: async () => [
          { date: '2024-07-01', open: 100, close: 100 },
          { date: '2025-07-18', open: 110, close: 110 },
        ],
        fetchAdjustedPriceRows: async () => [
          { date: '2024-07-01', open: 100, close: 100 },
          { date: '2025-07-18', open: 110, close: 110 },
        ],
        fetchCorporateActionEvents: async (code, s, e, opts) => ({
          dividendResultRows: [],
          splitRows: [],
          capitalReductionRows: [],
          parValueChangeRows: [],
          // par-value whole-table failed → propagated as non-ok status
          sourceStatus: {
            dividendResult: 'ok',
            split: 'ok',
            capitalReduction: 'ok',
            parValueChange: opts.parValueTable?.status || 'unavailable',
          },
        }),
        fetchParValueTable: async () => {
          throw new Error('whole-table fetch failed')
        },
      }
    )
    const r = rows[0]
    expect(r.total_return_pct).toBe(10) // A headline still shown
    expect(r.confidence).toBe('single-source-adjusted') // B1 disqualified
    expect(r.return_warning).toBe('algorithm_check_unavailable')
  })
})

describe('computeReturnRow — Method B2 shadow (PR-3b-2, additive info-only)', () => {
  const stock = { code: '1101', name: '台泥', joined_date: '2024-06-25' }
  const podcastDate = '2024-07-05'
  // A (adjusted) + price rows so the headline total_return_pct is a finite number.
  const adjRows = [
    { date: '2024-06-26', open: 33.0, close: 33.0 },
    { date: '2024-07-05', open: 33.5, close: 34.0 },
  ]
  const priceRows = adjRows
  const officialFactorEvents = { events: [{ date: '2024-07-01', factor: 0.97, before: 34, reference: 33 }], coverage: 'complete' }
  const b2OhlcRows = [
    { date: '2024-06-26', open: 34.0, close: 34.0 },
    { date: '2024-07-01', open: 33.0, close: 33.2 },
    { date: '2024-07-05', open: 33.4, close: 34.0 },
  ]

  it('without B2 opts → not-computed, no shadow label, A/B1 headline unchanged', () => {
    const r = computeReturnRow(stock, priceRows, { podcastDate, adjRows })
    expect(r.b2_coverage).toBe('not-computed')
    expect(r.b2_shadow_label).toBeNull()
    expect(r.a_b2_delta_pp).toBeNull()
    expect(r.total_return_pct).not.toBeNull() // A headline still computed
  })

  it('with complete B2 inputs → b2-delta-logged + EXACT delta, headline byte-identical to B2-off', () => {
    const off = computeReturnRow(stock, priceRows, { podcastDate, adjRows })
    const on = computeReturnRow(stock, priceRows, { podcastDate, adjRows, officialFactorEvents, b2OhlcRows, b2OhlcComplete: true })
    expect(on.b2_coverage).toBe('complete')
    // A start_open=33 close=34 → A=3.03. B2 start_open=34 close=34 factor 0.97 →
    // 34/(34×0.97)−1 = 3.09. delta = |3.03−3.09| = 0.06. Exact values kill a
    // dropped/reversed-factor mutant at the integration seam (Codex H-e).
    expect(on.b2_total_return_pct).toBe(3.09)
    expect(on.a_b2_delta_pp).toBe(0.06)
    expect(on.b2_shadow_label).toBe('b2-delta-logged')
    expect(on.b2_shadow_label).not.toBe('verified-dual') // PR-3b-2 must NEVER emit it
    expect(on.b2_event_count).toBe(1) // the 2024-07-01 dividend (join before ex)
    // ADDITIVE invariant: the B2 block changes NOTHING in the A/B1 headline.
    expect(on.total_return_pct).toBe(off.total_return_pct)
    expect(on.confidence).toBe(off.confidence)
    expect(on.return_warning).toBe(off.return_warning)
    expect(on.total_return_pct).not.toBeNull()
  })

  it('B2 window ≠ A window → number computed but shadow WITHHELD (endpoint-misaligned) — Codex P1-1', () => {
    // B2's first post-join row is 06-27, A's is 06-26 → different start → the delta
    // would be endpoint drift, not source divergence, so it must NOT be logged.
    const misalignedOhlc = [
      { date: '2024-06-27', open: 34.0, close: 34.0 },
      { date: '2024-07-01', open: 33.0, close: 33.2 },
      { date: '2024-07-05', open: 33.4, close: 34.0 },
    ]
    const r = computeReturnRow(stock, priceRows, { podcastDate, adjRows, officialFactorEvents, b2OhlcRows: misalignedOhlc, b2OhlcComplete: true })
    expect(r.b2_total_return_pct).not.toBeNull() // B2's own window is valid
    expect(r.b2_shadow_label).toBeNull() // …but the A-vs-B2 delta is withheld
    expect(r.a_b2_delta_pp).toBeNull()
    expect(r.b2_reason_codes).toContain('b2:endpoint-misaligned')
    expect(r.total_return_pct).not.toBeNull() // A headline unaffected
  })

  it('incomplete B2 OHLC → b2 withheld, no shadow label', () => {
    const r = computeReturnRow(stock, priceRows, { podcastDate, adjRows, officialFactorEvents, b2OhlcRows, b2OhlcComplete: false })
    expect(r.b2_coverage).toBe('incomplete')
    expect(r.b2_total_return_pct).toBeNull()
    expect(r.b2_shadow_label).toBeNull()
  })
})

describe('buildReturnReconciliation — B2 shadow dep (PR-3b-2, additive/optional)', () => {
  const stocks = [{ code: '1101', name: '台泥', joined_date: '2024-06-25' }]
  const priceRows = [
    { date: '2024-06-26', open: 33.0, close: 33.0 },
    { date: '2024-07-05', open: 33.5, close: 34.0 },
  ]
  const baseDeps = {
    fetchPriceRows: async () => priceRows,
    fetchAdjustedPriceRows: async () => priceRows, // A computes → headline finite
  }
  const b2Inputs = {
    officialFactorEvents: { events: [{ date: '2024-07-01', factor: 0.97, before: 34, reference: 33 }], coverage: 'complete' },
    b2OhlcRows: [
      { date: '2024-06-26', open: 34.0, close: 34.0 },
      { date: '2024-07-01', open: 33.0, close: 33.2 },
      { date: '2024-07-05', open: 33.4, close: 34.0 },
    ],
    b2OhlcComplete: true,
  }

  it('without fetchB2Inputs → rows carry b2_coverage:not-computed', async () => {
    const rows = await buildReturnReconciliation(stocks, '2024-07-05', baseDeps)
    expect(rows[0].b2_coverage).toBe('not-computed')
    expect(rows[0].b2_shadow_label).toBeNull()
  })
  it('with fetchB2Inputs → b2-delta-logged threaded through, never verified-dual', async () => {
    const rows = await buildReturnReconciliation(stocks, '2024-07-05', { ...baseDeps, fetchB2Inputs: async () => b2Inputs })
    expect(rows[0].b2_coverage).toBe('complete')
    expect(rows[0].b2_shadow_label).toBe('b2-delta-logged')
    expect(rows[0].b2_shadow_label).not.toBe('verified-dual')
    expect(typeof rows[0].a_b2_delta_pp).toBe('number')
  })
  it('a fetchB2Inputs throw degrades to no-shadow, row still built (fail closed)', async () => {
    const rows = await buildReturnReconciliation(stocks, '2024-07-05', { ...baseDeps, fetchB2Inputs: async () => { throw new Error('boom') } })
    expect(rows).toHaveLength(1)
    expect(rows[0].b2_coverage).toBe('not-computed')
    expect(rows[0].total_return_pct).not.toBeNull() // A/B1 headline unaffected
  })
})

describe('computeReturnRow — B2 asymmetric partial inject (Qwen H1)', () => {
  const stock = { code: '1101', name: '台泥', joined_date: '2024-06-25' }
  const podcastDate = '2024-07-05'
  const adjRows = [{ date: '2024-06-26', open: 33, close: 33 }, { date: '2024-07-05', open: 33.5, close: 34 }]
  const events = { events: [{ date: '2024-07-01', factor: 0.97, before: 34, reference: 33 }], coverage: 'complete' }
  const ohlc = [{ date: '2024-06-26', open: 34, close: 34 }, { date: '2024-07-05', open: 33.4, close: 34 }]

  it('events present but OHLC absent → incomplete, no shadow (never a fabricated number)', () => {
    const r = computeReturnRow(stock, adjRows, { podcastDate, adjRows, officialFactorEvents: events })
    expect(r.b2_coverage).toBe('incomplete')
    expect(r.b2_total_return_pct).toBeNull()
    expect(r.b2_shadow_label).toBeNull()
  })
  it('OHLC present but events absent → incomplete, no shadow', () => {
    const r = computeReturnRow(stock, adjRows, { podcastDate, adjRows, b2OhlcRows: ohlc, b2OhlcComplete: true })
    expect(r.b2_coverage).toBe('incomplete')
    expect(r.b2_total_return_pct).toBeNull()
    expect(r.b2_shadow_label).toBeNull()
  })
})
