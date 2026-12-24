import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  fetchMonthlyRevenue,
  fetchQuotes,
} from '../../../src/lib/dataAdapters/twsePublicAdapter.js'

const ORIGINAL_INTERNAL_API_ORIGIN = process.env.INTERNAL_API_ORIGIN

describe('twsePublicAdapter', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    if (ORIGINAL_INTERNAL_API_ORIGIN == null) delete process.env.INTERNAL_API_ORIGIN
    else process.env.INTERNAL_API_ORIGIN = ORIGINAL_INTERNAL_API_ORIGIN
  })

  it('reads INTERNAL_API_ORIGIN env override and falls back to localhost', async () => {
    vi.stubGlobal('window', undefined)

    const requestedOrigins = []
    const fetchImpl = async (url) => {
      requestedOrigins.push(url.origin)
      return {
        ok: true,
        async json() {
          return {
            value: {
              revenue: 123,
              revenueYoY: 1.2,
              revenueMoM: 0.3,
              period: '2026-05',
            },
            fetchedAt: '2026-06-07T00:00:00.000Z',
          }
        },
      }
    }

    process.env.INTERNAL_API_ORIGIN = 'http://custom-internal:5000'
    await fetchMonthlyRevenue('2330', 2026, 5, { fetchImpl })

    delete process.env.INTERNAL_API_ORIGIN
    await fetchMonthlyRevenue('2330', 2026, 5, { fetchImpl })

    expect(requestedOrigins).toEqual(['http://custom-internal:5000', 'http://127.0.0.1:3002'])
  })

  it('requests both listed and OTC quote channels for each code', async () => {
    const requestedUrls = []
    vi.stubGlobal('fetch', async (url) => {
      requestedUrls.push(String(url))
      return {
        ok: true,
        async json() {
          return {
            msgArray: [{ c: '6244', z: '10.5', y: '10', v: '123' }],
          }
        },
      }
    })

    const quotes = await fetchQuotes(['2330', '6244'])

    const requestedUrl = new URL(requestedUrls[0], 'http://localhost')
    expect(requestedUrl.searchParams.get('ex_ch')).toBe(
      'tse_2330.tw|otc_2330.tw|tse_6244.tw|otc_6244.tw'
    )
    expect(quotes['6244']).toEqual({
      price: 10.5,
      change: 0.5,
      changePct: 5,
      volume: 123,
    })
  })

  it('the empty cross-exchange row does not overwrite the real quote (first-valid-writer-wins, Qwen P2)', async () => {
    // Querying tse_+otc_ for an OTC code 6244 → TWSE returns an empty tse_ row (z/y:'-', price 0)
    // AND the real otc_ row. Order them empty-first so a naive last-writer-wins would zero it out.
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      async json() {
        return {
          msgArray: [
            { c: '6244', z: '-', y: '-', v: '-' }, // empty tse_ row (price-less)
            { c: '6244', z: '10.5', y: '10', v: '123' }, // real otc_ row
          ],
        }
      },
    }))

    const quotes = await fetchQuotes(['6244'])
    expect(quotes['6244']).toEqual({ price: 10.5, change: 0.5, changePct: 5, volume: 123 })
  })

  it('SWEEP-45: a priced row with no 昨收 (y) gets change:null, not a fabricated flat 0', async () => {
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      async json() {
        return { msgArray: [{ c: '2330', z: '952', v: '100' }] } // price but no y baseline
      },
    }))
    const quotes = await fetchQuotes(['2330'])
    // change null → the today-metric gate excludes it; 0 would masquerade as a real flat day.
    expect(quotes['2330'].change).toBeNull()
    expect(quotes['2330'].price).toBe(952)
  })

  it('SWEEP-40: preserves a degraded fallback source + freshness (does not fold to mops/fresh)', async () => {
    vi.stubGlobal('window', undefined)
    const fetchImpl = async () => ({
      ok: true,
      async json() {
        return {
          available: true,
          revenue: 180817000,
          degraded: true,
          freshness: 'fallback',
          source: 'FinMind fallback',
          value: {
            revenue: 180817000,
            source: 'finmind',
            freshness: 'fallback',
            period: '2026-04',
          },
          provenance: { source: 'fallback', freshness: 'fallback', fallbackReason: 'mops-failed' },
          fetchedAt: '2026-05-07T00:00:00.000Z',
        }
      },
    })

    const result = await fetchMonthlyRevenue('2330', 2026, 4, { fetchImpl })
    expect(result.freshness).toBe('fallback')
    expect(result.freshness).not.toBe('fresh')
    expect(result.source).toBe('finmind')
    expect(result.source).not.toBeUndefined()
  })

  it('SWEEP-40: normalizes a top-level uppercase source (MOPS) to the lowercase canonical name', async () => {
    vi.stubGlobal('window', undefined)
    // Real handler / older payloads carry only a top-level uppercase `source: 'MOPS'`
    // with no value.source; downstream trace/provenance expects lowercase 'mops'.
    const fetchImpl = async () => ({
      ok: true,
      async json() {
        return {
          source: 'MOPS',
          available: true,
          value: { revenue: 12_000_000, revenueYoY: 25.3, revenueMoM: 4.3, period: '2026-05' },
          revenue: 12_000_000,
          freshness: 'fresh',
          fetchedAt: '2026-06-07T02:30:00.000Z',
        }
      },
    })

    const result = await fetchMonthlyRevenue('8227', 2026, 5, { fetchImpl })
    expect(result.source).toBe('mops')
    expect(result.source).not.toBe('MOPS')
  })

  it('B-2: ignores intraday high (h) and open (o) when z is missing so no fake daily change is emitted', async () => {
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      async json() {
        return { msgArray: [{ c: '2330', z: '-', h: '1050', o: '1005', y: '1000', v: '100' }] }
      },
    }))
    const quotes = await fetchQuotes(['2330'])
    expect(quotes['2330']).toMatchObject({
      price: 1000,
      change: null,
      changePct: null,
    })
  })

  it('parses comma-formatted TWSE quote prices and volumes and skips unreadable rows', async () => {
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      async json() {
        return {
          msgArray: [
            { c: '9901', z: '1,080', y: '1,050', v: '1,234' },
            { c: '9902', z: '—', y: '—', v: '—' },
          ],
        }
      },
    }))
    const quotes = await fetchQuotes(['9901', '9902'])
    expect(quotes['9901']).toEqual({
      price: 1080,
      change: 30,
      changePct: (30 / 1050) * 100,
      volume: 1234,
    })
    expect(quotes['9902']).toBeUndefined()
  })
})
