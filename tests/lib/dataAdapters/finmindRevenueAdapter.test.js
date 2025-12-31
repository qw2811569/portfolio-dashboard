import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { fetchFinMindRevenueRow } from '../../../src/lib/dataAdapters/finmindRevenueAdapter.js'

const RAW_LAGGING_FINMIND = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'tests/fixtures/finmind/monthly-revenue-8227-lagging.json'),
    'utf8'
  )
)

describe('dataAdapters/finmindRevenueAdapter', () => {
  it('treats lagging raw FinMind month revenue as unpublished for the requested period', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => RAW_LAGGING_FINMIND,
    }))

    const result = await fetchFinMindRevenueRow('8227', 2026, 5, {
      fetchImpl,
      origin: 'http://127.0.0.1:3000',
    })

    expect(result).toMatchObject({
      value: null,
      fetchedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      freshness: 'unpublished',
      reason: 'lagging-primary',
    })
    const calledUrl = fetchImpl.mock.calls[0][0]
    expect(calledUrl).toBeInstanceOf(URL)
    expect(calledUrl.origin).toBe('http://127.0.0.1:3000')
    expect(calledUrl.pathname).toBe('/api/finmind')
    expect(calledUrl.searchParams.get('dataset')).toBe('revenue')
    expect(calledUrl.searchParams.get('code')).toBe('8227')
    expect(calledUrl.searchParams.get('start_date')).toBe('2026-05-01')
    expect(calledUrl.searchParams.get('end_date')).toBe('2026-06-15')
  })

  it('rejects array-valued FinMind period and revenue fields', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [
          {
            revenue_year: [2026],
            revenue_month: [5],
            revenue: [1000],
            revenue_year_growth_rate: [10],
            revenue_month_growth_rate: [0],
          },
        ],
      }),
    }))

    const result = await fetchFinMindRevenueRow('2330', 2026, 5, {
      fetchImpl,
      origin: 'http://127.0.0.1:3000',
    })

    expect(result).toMatchObject({
      value: null,
      freshness: 'unpublished',
      reason: 'lagging-primary',
      period: '2026-05',
    })
  })

  it('rejects boolean FinMind period fields', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [
          {
            revenue_year: 2026,
            revenue_month: true,
            revenue: 1000,
            revenue_year_growth_rate: 10,
            revenue_month_growth_rate: 0,
          },
        ],
      }),
    }))

    const result = await fetchFinMindRevenueRow('2330', 2026, 1, {
      fetchImpl,
      origin: 'http://127.0.0.1:3000',
    })

    expect(result.value).toBeNull()
  })

  it('rejects array-valued revenue metrics even when the period is scalar', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [
          {
            revenue_year: 2026,
            revenue_month: 5,
            revenue: [1000],
            revenue_year_growth_rate: [10],
            revenue_month_growth_rate: [0],
          },
        ],
      }),
    }))

    const result = await fetchFinMindRevenueRow('2330', 2026, 5, {
      fetchImpl,
      origin: 'http://127.0.0.1:3000',
    })

    expect(result.value).toBeNull()
  })

  it('preserves real zero and numeric strings from FinMind revenue rows', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [
          {
            revenue_year: '2026',
            revenue_month: '5',
            revenue: '0',
            revenue_year_growth_rate: '12.5',
            revenue_month_growth_rate: 0,
          },
        ],
      }),
    }))

    const result = await fetchFinMindRevenueRow('2330', 2026, 5, {
      fetchImpl,
      origin: 'http://127.0.0.1:3000',
    })

    expect(result.value).toMatchObject({
      revenue: 0,
      revenueYoY: 12.5,
      revenueMoM: 0,
      period: '2026-05',
    })
  })

  it('keeps present revenue when YoY/MoM are missing and marks only those fields missing', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [
          {
            revenue_year: 2026,
            revenue_month: 5,
            revenue: '123456',
            revenue_year_growth_rate: '--',
            revenue_month_growth_rate: null,
            date: '2026-06-10',
          },
        ],
      }),
    }))

    const result = await fetchFinMindRevenueRow('2330', 2026, 5, {
      fetchImpl,
      origin: 'http://127.0.0.1:3000',
    })

    expect(result.value).toMatchObject({
      revenue: 123456,
      revenueYoY: null,
      revenueMoM: null,
      period: '2026-05',
    })
    expect(result).toMatchObject({
      rows: [result.value],
      asOf: '2026-06-10',
      source: 'finmind',
      isPartial: true,
      missingFields: ['revenueYoY', 'revenueMoM'],
      errors: [],
      freshness: 'fresh',
    })
  })
})
