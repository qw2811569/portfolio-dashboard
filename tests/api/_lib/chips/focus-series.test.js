// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fetchChipPriceSeries,
  assertFocusCardSchema,
  assertFocusSeriesPayload,
  _resetChipPriceSeriesCacheForTest,
  _setChipPriceSeriesClockForTest,
  _PRICE_SERIES_TTL_MS_FOR_TEST,
} from '../../../../api/_lib/chips/focus-series.js'

function validCard(over = {}) {
  return {
    code: '2330',
    name: '台積電',
    tone: 'good',
    tag: '籌碼健康',
    headline: '股價10日 +5.0%，大戶 3 週 +1.2pp',
    chartLabel: '大戶持股（週）',
    price: Array.from({ length: 10 }, (_, i) => i * 10),
    chips: Array.from({ length: 10 }, (_, i) => i * 8),
    body: '...',
    metricRefs: [{ id: 'price.deltaPct', rawPath: 'metrics.price.deltaPct', text: '+5.0%' }],
    ...over,
  }
}

describe('fetchChipPriceSeries · server-side governed price fetch', () => {
  beforeEach(() => {
    _resetChipPriceSeriesCacheForTest()
    _setChipPriceSeriesClockForTest(null)
  })
  afterEach(() => {
    _resetChipPriceSeriesCacheForTest()
    _setChipPriceSeriesClockForTest(null)
  })

  it('normalizes to {rows, error:null} ascending, finite close only', async () => {
    const query = vi.fn(async () => [
      { date: '2026-06-12', close: '105.5' },
      { date: '2026-06-10', close: 100 },
      { date: '2026-06-11', close: 'NaN' }, // dropped (non-finite)
    ])
    const out = await fetchChipPriceSeries('2330', {
      startDate: '2026-06-01',
      endDate: '2026-06-12',
      query,
    })
    expect(query).toHaveBeenCalledWith('price', expect.objectContaining({ code: '2330' }))
    expect(out.error).toBeNull()
    expect(out.rows).toEqual([
      { date: '2026-06-10', close: 100 },
      { date: '2026-06-12', close: 105.5 },
    ])
  })

  it('accepts FinMind Capitalization (Date/Close/closing_price)', async () => {
    const query = vi.fn(async () => [{ Date: '2026-06-10', closing_price: 99 }])
    const out = await fetchChipPriceSeries('2330', { query })
    expect(out.rows).toEqual([{ date: '2026-06-10', close: 99 }])
  })

  it('HONESTY: a thrown fetch returns a CLASSIFIED error, distinct from genuine no-data', async () => {
    const rateLimited = Object.assign(new Error('quota exceeded'), { status: 429 })
    const out429 = await fetchChipPriceSeries('2330', {
      query: vi.fn(async () => {
        throw rateLimited
      }),
    })
    expect(out429).toEqual({ rows: [], error: 'rate_limited' })

    _resetChipPriceSeriesCacheForTest()
    const outTimeout = await fetchChipPriceSeries('2330', {
      query: vi.fn(async () => {
        throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
      }),
    })
    expect(outTimeout.error).toBe('timeout')

    // FinMind's REAL quota error shape (Codex R40 probe): status 402 +
    // code 'rate_limited' + 'requests reached upper limit'.
    _resetChipPriceSeriesCacheForTest()
    const finmindQuota = Object.assign(new Error('requests reached upper limit'), {
      status: 402,
      code: 'rate_limited',
      name: 'FinMindApiError',
    })
    const out402 = await fetchChipPriceSeries('2330', {
      query: vi.fn(async () => {
        throw finmindQuota
      }),
    })
    expect(out402.error).toBe('rate_limited')

    // Each structured field alone is sufficient.
    _resetChipPriceSeriesCacheForTest()
    const outCodeOnly = await fetchChipPriceSeries('2330', {
      query: vi.fn(async () => {
        throw Object.assign(new Error('x'), { code: 'rate_limited' })
      }),
    })
    expect(outCodeOnly.error).toBe('rate_limited')

    _resetChipPriceSeriesCacheForTest()
    const outUpperLimitText = await fetchChipPriceSeries('2330', {
      query: vi.fn(async () => {
        throw new Error('requests reached upper limit')
      }),
    })
    expect(outUpperLimitText.error).toBe('rate_limited')

    _resetChipPriceSeriesCacheForTest()
    const outOther = await fetchChipPriceSeries('2330', {
      query: vi.fn(async () => {
        throw new Error('boom')
      }),
    })
    expect(outOther.error).toBe('fetch_failed')

    // Genuine empty: rows [] but error null — a DIFFERENT truth.
    _resetChipPriceSeriesCacheForTest()
    const outEmpty = await fetchChipPriceSeries('2330', { query: vi.fn(async () => []) })
    expect(outEmpty).toEqual({ rows: [], error: null })
  })

  it('blank code → {rows:[], error:null} without calling the query', async () => {
    const query = vi.fn()
    expect(await fetchChipPriceSeries('', { query })).toEqual({ rows: [], error: null })
    expect(query).not.toHaveBeenCalled()
  })

  it('handles a {data:[...]} envelope too', async () => {
    const query = vi.fn(async () => ({ data: [{ date: '2026-06-10', close: 50 }] }))
    const out = await fetchChipPriceSeries('2330', { query })
    expect(out.rows).toEqual([{ date: '2026-06-10', close: 50 }])
  })

  it('DEDUPE: same code|start|end → ONE query (singleflight + TTL cache)', async () => {
    let calls = 0
    const query = vi.fn(async () => {
      calls += 1
      return [{ date: '2026-06-10', close: 100 }]
    })
    const opts = { startDate: '2026-06-01', endDate: '2026-06-12', query }
    // concurrent
    const [a, b] = await Promise.all([
      fetchChipPriceSeries('2330', opts),
      fetchChipPriceSeries('2330', opts),
    ])
    expect(calls).toBe(1)
    expect(a).toBe(b) // shared promise result
    // sequential within TTL → cache hit
    await fetchChipPriceSeries('2330', opts)
    expect(calls).toBe(1)
    // different range → separate fetch
    await fetchChipPriceSeries('2330', { ...opts, startDate: '2026-05-01' })
    expect(calls).toBe(2)
  })

  it('DEDUPE: failures are NOT cached — the next call retries', async () => {
    let calls = 0
    const query = vi.fn(async () => {
      calls += 1
      if (calls === 1) throw new Error('boom')
      return [{ date: '2026-06-10', close: 100 }]
    })
    const opts = { startDate: '2026-06-01', endDate: '2026-06-12', query }
    const first = await fetchChipPriceSeries('2330', opts)
    expect(first.error).toBe('fetch_failed')
    const second = await fetchChipPriceSeries('2330', opts)
    expect(second.error).toBeNull()
    expect(calls).toBe(2)
  })

  it('TTL expiry → refetch', async () => {
    let now = 1_000_000
    _setChipPriceSeriesClockForTest(() => now)
    let calls = 0
    const query = vi.fn(async () => {
      calls += 1
      return [{ date: '2026-06-10', close: 100 }]
    })
    const opts = { startDate: '2026-06-01', endDate: '2026-06-12', query }
    await fetchChipPriceSeries('2330', opts)
    now += _PRICE_SERIES_TTL_MS_FOR_TEST + 1
    await fetchChipPriceSeries('2330', opts)
    expect(calls).toBe(2)
  })
})

describe('assertFocusCardSchema', () => {
  it('passes a valid card', () => {
    expect(assertFocusCardSchema(validCard())).toBe(true)
  })

  it('rejects bad tone / missing code / missing chartLabel', () => {
    expect(() => assertFocusCardSchema(validCard({ tone: 'bull' }))).toThrow(/tone/)
    expect(() => assertFocusCardSchema(validCard({ code: '' }))).toThrow(/code/)
    expect(() => assertFocusCardSchema(validCard({ chartLabel: '' }))).toThrow(/chartLabel/)
  })

  it('rejects wrong-length or non-finite price/chips walks', () => {
    expect(() => assertFocusCardSchema(validCard({ price: [1, 2, 3] }))).toThrow(/price/)
    expect(() =>
      assertFocusCardSchema(validCard({ chips: [...Array(9).fill(1), Infinity] }))
    ).toThrow(/chips/)
  })

  it('requires metricRefs (the honesty ledger)', () => {
    expect(() => assertFocusCardSchema(validCard({ metricRefs: undefined }))).toThrow(/metricRefs/)
  })
})

describe('assertFocusSeriesPayload', () => {
  const valid = {
    version: 1,
    generatedAt: '2026-06-13T14:00:00.000Z',
    scope: { type: 'portfolio', portfolioId: 'me', codeCount: 3 },
    cards: [validCard()],
    provenance: { source: 'live' },
  }

  it('passes a valid payload', () => {
    expect(assertFocusSeriesPayload(valid)).toBe(true)
  })

  it('rejects wrong version / missing scope.portfolioId / non-array cards', () => {
    expect(() => assertFocusSeriesPayload({ ...valid, version: 2 })).toThrow(/version/)
    expect(() => assertFocusSeriesPayload({ ...valid, scope: { type: 'global' } })).toThrow(/scope/)
    expect(() => assertFocusSeriesPayload({ ...valid, cards: null })).toThrow(/cards/)
  })

  it('rejects a payload whose card is malformed (validates each card)', () => {
    expect(() =>
      assertFocusSeriesPayload({ ...valid, cards: [validCard({ price: [1] })] })
    ).toThrow(/price/)
  })

  it('requires provenance.source', () => {
    expect(() => assertFocusSeriesPayload({ ...valid, provenance: {} })).toThrow(/provenance/)
  })

  it('HONESTY: cards:[] without a reason is REJECTED (no-divergence vs cannot-fetch must differ)', () => {
    expect(() =>
      assertFocusSeriesPayload({ ...valid, cards: [], provenance: { source: 'live' } })
    ).toThrow(/reason/)
  })

  it('cards:[] passes WITH a coverage reason (or a top-level provenance.reason)', () => {
    expect(
      assertFocusSeriesPayload({
        ...valid,
        cards: [],
        provenance: { source: 'live', coverage: { reason: 'no_qualified_candidates' } },
      })
    ).toBe(true)
    expect(
      assertFocusSeriesPayload({
        ...valid,
        cards: [],
        provenance: { source: 'live', reason: 'series_unavailable' },
      })
    ).toBe(true)
  })
})

describe('Qwen R46 refinements', () => {
  it('chartLabel without a cadence（日/週）is rejected', () => {
    expect(() => assertFocusCardSchema(validCard({ chartLabel: '大戶持股' }))).toThrow(/cadence/)
  })
})
