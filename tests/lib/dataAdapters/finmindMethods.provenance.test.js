import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  fetchFinMindDatasetSourceResult,
  fetchInstitutionalChip,
  fetchStockDossierDataState,
} from '../../../src/lib/dataAdapters/finmindMethods.js'

describe('finmindMethods provenance', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-17T08:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    global.fetch = originalFetch
  })

  it('FinMind result includes provenance with source=finmind', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{ date: '2026-05-15', foreign: 100 }],
        source: 'finmind',
        fetchedAt: '2026-05-17T07:59:00.000Z',
      }),
    })

    const rows = await fetchInstitutionalChip('2330', 5)

    expect(rows).toEqual([{ date: '2026-05-15', foreign: 100 }])
    expect(rows.provenance).toMatchObject({
      source: 'finmind',
      freshness: 'live',
      preliminary: false,
      fallbackReason: null,
    })
  })

  it('wraps a single FinMind dataset as SourceResult', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{ date: '2026-05-15', close: 950 }],
        source: 'finmind',
        fetchedAt: '2026-05-17T07:59:00.000Z',
      }),
    })

    const data = [{ date: '2026-05-15', close: 950 }]
    await expect(fetchFinMindDatasetSourceResult('price', '2330', { days: 2 })).resolves.toEqual({
      rows: data,
      asOf: '2026-05-15',
      source: 'finmind',
      isPartial: false,
      missingFields: [],
      errors: [],
      data,
      provenance: expect.objectContaining({
        source: 'finmind',
        freshness: 'live',
      }),
    })
  })

  it('passes market context through the route URL for price fallbacks', async () => {
    let calledUrl = ''
    global.fetch = vi.fn(async (input) => {
      calledUrl = String(input)
      return {
        ok: true,
        json: async () => ({
          data: [{ date: '2026-05-15', close: 150 }],
          source: 'finmind',
          fetchedAt: '2026-05-17T07:59:00.000Z',
        }),
      }
    })

    await fetchFinMindDatasetSourceResult('price', '5483', { days: 2, market: 'otc' })

    const params = new URL(calledUrl, 'http://localhost').searchParams
    expect(params.get('dataset')).toBe('price')
    expect(params.get('code')).toBe('5483')
    expect(params.get('market')).toBe('otc')
  })

  it('keeps provenance shape for failed dossier datasets', async () => {
    global.fetch = vi.fn(async (input) => {
      const dataset = new URL(String(input), 'http://localhost').searchParams.get('dataset')
      if (dataset === 'margin') {
        return {
          ok: false,
          json: async () => ({ error: 'quota upper limit exceeded' }),
        }
      }
      return {
        ok: true,
        json: async () => ({
          data: [{ dataset }],
          source: 'finmind',
          fetchedAt: '2026-05-17T07:59:00.000Z',
        }),
      }
    })

    const state = await fetchStockDossierDataState('2330')

    expect(state.provenance).toMatchObject({
      source: 'finmind',
      freshness: 'fallback',
      fallbackReason: 'quota-exhausted',
    })
    expect(state.datasets.institutional.provenance).toMatchObject({
      source: 'finmind',
      freshness: 'live',
    })
    expect(state.datasets.margin.provenance).toMatchObject({
      source: 'finmind',
      freshness: 'fallback',
      fallbackReason: 'quota-exhausted',
    })
  })
})

describe('#1478 real normalizer → aggregator → history projection', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })
  it.each(['quota-exceeded', 'api-timeout', 'upstream-schema-error'])(
    '%s is preserved per dataset and never borrowed from the first scope',
    async (reason) => {
      localStorage.clear()
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('dataset=revenue')
            ? {
                success: true,
                data: [{ date: '2026-10-15', revenue: 0 }],
                degraded: true,
                degradedMeta: { reason },
                fetchedAt: '2026-10-17T12:00:00+08:00',
              }
            : { success: true, data: [] },
      }))
      const state = await fetchStockDossierDataState('2330', {
        datasetKeys: ['revenue', 'financials'],
        forceFresh: true,
      })
      const { mergeFinmindHistory, buildFinmindFailureRows } =
        await import('../../../src/lib/finmindHistory.js')
      const finmind = mergeFinmindHistory(null, state.data, state.datasets, '2330')
      const rows = buildFinmindFailureRows([{ code: '2330', finmind }])
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        code: '2330',
        dataset: 'revenue',
        reason: reason === 'upstream-schema-error' ? 'schema-error' : reason,
        history: { sourceDate: '2026-10-15', values: ['營收: 0'] },
      })
      expect(finmind.datasets.financials.error).toBeNull()
    }
  )
})

it('#1478 rejected dataset with no error text is still a failure and preserves history', async () => {
  localStorage.clear()
  const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error())
  try {
    const state = await fetchStockDossierDataState('2330', {
      datasetKeys: ['revenue'],
      forceFresh: true,
    })
    expect(state.datasets.revenue.error.reason).toBe('analysis-unavailable')
    const { mergeFinmindHistory } = await import('../../../src/lib/finmindHistory.js')
    const old = [{ date: '2026-10-15', revenue: 0 }]
    expect(mergeFinmindHistory({ revenue: old }, state.data, state.datasets, '2330').revenue).toBe(
      old
    )
  } finally {
    spy.mockRestore()
  }
})
