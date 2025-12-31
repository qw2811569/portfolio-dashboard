import { describe, expect, it } from 'vitest'

import {
  attachAdapterResultMetadata,
  createSourceResult,
  createStockDataSource,
  fetchMonthlyRevenueMultiSource,
  isSourceProvenance,
  normalizeFallbackReason,
  normalizeSourceProvenance,
} from '../../../src/lib/dataAdapters/sourceAdapter.js'

describe('sourceAdapter contract', () => {
  it('SourceProvenance shape validation', () => {
    const provenance = normalizeSourceProvenance({
      source: 'twse',
      fetchedAt: '2026-05-17T01:02:03.000Z',
      freshness: 'live',
      preliminary: false,
      fallbackReason: null,
    })

    expect(isSourceProvenance(provenance)).toBe(true)
    const data = [{ code: '2330' }]
    expect(createSourceResult(data, provenance)).toEqual({
      rows: data,
      asOf: null,
      source: 'twse',
      isPartial: false,
      missingFields: [],
      errors: [],
      data,
      provenance,
    })
  })

  it('accepts RSS as a source-state provenance source', () => {
    const provenance = normalizeSourceProvenance({
      source: 'rss',
      fetchedAt: '2026-05-17T01:02:03.000Z',
      freshness: 'live',
      preliminary: false,
      fallbackReason: null,
    })

    expect(provenance.source).toBe('rss')
    expect(isSourceProvenance(provenance)).toBe(true)
  })

  it('returns a valid fallback provenance when a wrapped fetcher fails', async () => {
    const adapter = createStockDataSource({
      name: 'twse:test',
      source: 'twse',
      async fetch() {
        throw new Error('TWSE request failed (503)')
      },
    })

    await expect(adapter.fetch({ code: '2330' })).resolves.toEqual({
      rows: [],
      asOf: null,
      source: 'twse',
      isPartial: false,
      missingFields: [],
      errors: [{ date: null, reason: 'http-5xx' }],
      data: null,
      provenance: expect.objectContaining({
        source: 'twse',
        freshness: 'fallback',
        preliminary: false,
        fallbackReason: 'http-5xx',
      }),
    })
  })

  it('classifies parse failures before bounded HTTP status tokens', () => {
    expect(normalizeFallbackReason(new SyntaxError('JSON parse failed at position 500'))).toBe(
      'parse-failed'
    )
    expect(normalizeFallbackReason('not found after reading 503 rows')).toBe('parse-failed')
    expect(normalizeFallbackReason('worker latency reached 5000ms')).toBe(
      'worker latency reached 5000ms'
    )
    expect(normalizeFallbackReason('upstream request failed (503)')).toBe('http-5xx')
    expect(
      normalizeFallbackReason('request failed (503) for https://example.test/data?response=json')
    ).toBe('http-5xx')
    expect(normalizeFallbackReason('Unexpected end of JSON input at byte 500')).toBe('parse-failed')
  })

  it('returns a complete typed adapter result even when the legacy input array is frozen', () => {
    const frozenRows = Object.freeze([{ date: '2026-07-24', value: 0 }])
    const result = attachAdapterResultMetadata(frozenRows, { source: 'twse' })

    expect(result).not.toBe(frozenRows)
    expect(result).toEqual(frozenRows)
    expect(result.rows).toBe(result)
    expect(result).toMatchObject({
      asOf: '2026-07-24',
      source: 'twse',
      isPartial: false,
      missingFields: [],
      errors: [],
    })
  })

  it('fetchMonthlyRevenueMultiSource keeps MOPS as primary and records FinMind shadow provenance', async () => {
    const result = await fetchMonthlyRevenueMultiSource('8227', 2026, 5, {
      fetchMops: async () => ({
        revenue: 12_000_000,
        value: 12_000_000,
        revenueYoY: 25.3,
        revenueMoM: 4.3,
        period: '2026-05',
        fetchedAt: '2026-06-07T02:30:00.000Z',
        freshness: 'fresh',
      }),
      fetchFinMind: async () => ({
        value: null,
        fetchedAt: '2026-06-07T02:31:00.000Z',
        freshness: 'unpublished',
        reason: 'lagging-primary',
      }),
    })

    expect(result).toMatchObject({
      value: {
        revenue: 12_000_000,
        revenueYoY: 25.3,
        revenueMoM: 4.3,
        period: '2026-05',
      },
      source: 'mops',
      fetchedAt: '2026-06-07T02:30:00.000Z',
      freshness: 'fresh',
      fallbackRank: 0,
      shadowSources: [
        {
          source: 'finmind',
          freshness: 'unpublished',
          reason: 'lagging-primary',
        },
      ],
    })
  })

  it('shadow timeout bounds primary return to under shadow budget + 50ms slack', async () => {
    const start = Date.now()
    const result = await fetchMonthlyRevenueMultiSource('8227', 2026, 5, {
      shadowTimeoutMs: 100,
      fetchMops: () => Promise.resolve({ value: 100, freshness: 'fresh', source: 'mops' }),
      fetchFinMind: async () => new Promise(() => {}),
    })
    const elapsed = Date.now() - start

    expect(result.value).toBe(100)
    expect(result.shadowSources?.[0]?.status).toBe('timeout')
    expect(elapsed).toBeLessThan(100 + 50)
    expect(elapsed).toBeGreaterThanOrEqual(80)
  })

  it('SWEEP-40: a degraded /api/mops-revenue FinMind fallback flows end-to-end as source=finmind/freshness=fallback (not mops/fresh)', async () => {
    // Locks the full harm path: raw endpoint payload → twsePublicAdapter → tryMultiSource.
    // Pre-fix the adapter dropped source (→ defaulted 'mops') and folded 'fallback' → 'fresh'.
    const degradedPayload = {
      available: true,
      revenue: 180_817_000,
      degraded: true,
      freshness: 'fallback',
      source: 'FinMind fallback',
      value: { revenue: 180_817_000, source: 'finmind', freshness: 'fallback', period: '2026-04' },
      provenance: { source: 'fallback', freshness: 'fallback', fallbackReason: 'mops-failed' },
      fetchedAt: '2026-05-07T00:00:00.000Z',
    }
    const result = await fetchMonthlyRevenueMultiSource('2330', 2026, 4, {
      includeShadow: false,
      fetchImpl: async () => ({
        ok: true,
        async json() {
          return degradedPayload
        },
      }),
    })

    expect(result.source).toBe('finmind')
    expect(result.source).not.toBe('mops')
    expect(result.freshness).toBe('fallback')
    expect(result.freshness).not.toBe('fresh')
    expect(result.value).toMatchObject({ revenue: 180_817_000 })
  })
})
