import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchStockDossierDataState } from '../../src/lib/dataAdapters/finmindAdapter.js'
import { buildHoldingDetailDossier } from '../../src/lib/holdingDetailDossier.js'

const FETCHED_AT = '2026-05-16T08:00:00.000Z'

function sourceProvenance(source) {
  return {
    source,
    fetchedAt: FETCHED_AT,
    freshness: 'live',
    preliminary: false,
    fallbackReason: null,
  }
}

function defaultRows(dataset) {
  if (dataset === 'institutional') {
    return [{ date: '2026-05-16', foreign: 100, investment: 10, dealer: -5 }]
  }
  if (dataset === 'valuation') {
    return [{ date: '2026-05-16', per: 24.5, pbr: 7.2 }]
  }
  if (dataset === 'revenue') {
    return [{ revenue_year: 2026, revenue_month: 4, revenue: 1000 }]
  }
  if (dataset === 'news') {
    return [{ date: '2026-05-16', title: 'material event' }]
  }
  return [{ date: '2026-05-16', dataset }]
}

function mockFinMindRoute({ shareholdingSource = 'finmind', shareholdingProvenance = null } = {}) {
  global.fetch = vi.fn(async (input) => {
    const dataset = new URL(String(input), 'http://localhost').searchParams.get('dataset')
    const data =
      dataset === 'shareholding'
        ? [{ date: '2026-05-16', foreignShareRatio: 72.4 }]
        : defaultRows(dataset)

    return {
      ok: true,
      json: async () => ({
        success: true,
        dataset,
        data,
        source: dataset === 'shareholding' ? shareholdingSource : 'finmind',
        fetchedAt: FETCHED_AT,
        ...(dataset === 'shareholding' && shareholdingProvenance
          ? { provenance: shareholdingProvenance }
          : {}),
      }),
    }
  })
}

async function buildDetailFromFinMindRoute(code) {
  const state = await fetchStockDossierDataState(code, { forceFresh: true })

  return buildHoldingDetailDossier({
    code,
    holdings: [{ code, name: code, qty: 1, cost: 100, price: 120 }],
    holdingDossiers: [
      {
        code,
        name: code,
        finmind: state.data,
      },
    ],
  })
}

describe('holdingDetailDossier provenance end-to-end', () => {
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

  it('TWSE shareholding propagates source=twse to dossier.sources.shareholding', async () => {
    mockFinMindRoute({
      shareholdingSource: 'official-shareholding',
      shareholdingProvenance: sourceProvenance('twse'),
    })

    const detail = await buildDetailFromFinMindRoute('2330')

    expect(detail.sources.shareholding).toMatchObject({ source: 'twse' })
  })

  it('TPEx OTC stock propagates source=tpex to dossier.sources.shareholding', async () => {
    mockFinMindRoute({
      shareholdingSource: 'official-shareholding',
      shareholdingProvenance: sourceProvenance('tpex'),
    })

    const detail = await buildDetailFromFinMindRoute('6488')

    expect(detail.sources.shareholding).toMatchObject({ source: 'tpex' })
  })

  it('FinMind primary shareholding path keeps source=finmind', async () => {
    mockFinMindRoute({
      shareholdingSource: 'finmind',
    })

    const detail = await buildDetailFromFinMindRoute('2330')

    expect(detail.sources.shareholding).toMatchObject({ source: 'finmind' })
  })
})
