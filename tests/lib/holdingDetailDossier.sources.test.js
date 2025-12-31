import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildHoldingDetailDossier } from '../../src/lib/holdingDetailDossier.js'
import {
  attachSourceProvenance,
  normalizeSourceProvenance,
} from '../../src/lib/dataAdapters/sourceAdapter.js'

const FINMIND_PROVENANCE = normalizeSourceProvenance({
  source: 'finmind',
  fetchedAt: '2026-05-17T08:00:00.000Z',
  freshness: 'live',
  preliminary: false,
  fallbackReason: null,
})

const TWSE_PROVENANCE = normalizeSourceProvenance({
  source: 'twse',
  fetchedAt: '2026-05-17T08:00:00.000Z',
  freshness: 'live',
  preliminary: false,
  fallbackReason: null,
})

const MOPS_PROVENANCE = normalizeSourceProvenance({
  source: 'mops',
  fetchedAt: '2026-05-17T08:00:00.000Z',
  freshness: 'live',
  preliminary: false,
  fallbackReason: null,
})

const RSS_PROVENANCE = normalizeSourceProvenance({
  source: 'rss',
  fetchedAt: '2026-05-17T08:00:00.000Z',
  freshness: 'live',
  preliminary: false,
  fallbackReason: null,
})

const CNYES_PROVENANCE = normalizeSourceProvenance({
  source: 'cnyes',
  fetchedAt: '2026-05-17T08:00:00.000Z',
  freshness: 'live',
  preliminary: false,
  fallbackReason: null,
})

describe('holdingDetailDossier sources map', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('dossier.sources map all fields with provenance', () => {
    const position = attachSourceProvenance({ price: 950 }, TWSE_PROVENANCE)
    const targets = attachSourceProvenance(
      [{ firm: 'Cnyes consensus', target: 1100, date: '2026-05-16' }],
      CNYES_PROVENANCE
    )
    const finmind = {
      institutional: attachSourceProvenance(
        [{ date: '2026-05-16', foreign: 100, investment: 10, dealer: -5 }],
        FINMIND_PROVENANCE
      ),
      shareholding: attachSourceProvenance(
        [{ date: '2026-05-16', foreignShareRatio: 70.6 }],
        TWSE_PROVENANCE
      ),
      valuation: attachSourceProvenance(
        [{ date: '2026-05-16', per: 24.5, pbr: 7.2 }],
        FINMIND_PROVENANCE
      ),
      margin: attachSourceProvenance(
        [{ date: '2026-05-16', marginBalance: 1000 }],
        FINMIND_PROVENANCE
      ),
      revenue: attachSourceProvenance(
        [{ revenue_year: 2026, revenue_month: 4, revenue: 1000 }],
        MOPS_PROVENANCE
      ),
      news: attachSourceProvenance([{ date: '2026-05-16', title: '重大訊息' }], MOPS_PROVENANCE),
    }

    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position,
          targets,
          targetAggregate: attachSourceProvenance(
            { medianTarget: 1100, firmsCount: 5 },
            CNYES_PROVENANCE
          ),
          fundamentals: attachSourceProvenance(
            {
              revenueMonth: '2026/04',
              revenueYoY: 12.3,
              updatedAt: '2026-05-17T08:00:00.000Z',
            },
            MOPS_PROVENANCE
          ),
          finmind,
        },
      ],
    })

    expect(Object.keys(result.sources)).toEqual([
      'price',
      'institutional',
      'shareholding',
      'valuation',
      'margin',
      'revenue',
      'news',
      'target',
    ])
    expect(result.sources).toMatchObject({
      price: { source: 'twse' },
      institutional: { source: 'finmind' },
      shareholding: { source: 'twse' },
      valuation: { source: 'finmind' },
      margin: { source: 'finmind' },
      revenue: { source: 'mops' },
      news: { source: 'mops' },
      target: { source: 'cnyes' },
    })
    expect(result.completeness).toMatchObject({
      institutional: 'present',
      valuation: 'present',
      targets: 'present',
    })
  })

  it('missing dataset -> sources[field] = null (not stale provenance)', () => {
    const staleMarginProvenance = normalizeSourceProvenance({
      source: 'finmind',
      fetchedAt: '2026-01-01T00:00:00.000Z',
      freshness: 'stale',
      preliminary: false,
      fallbackReason: null,
    })

    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          finmind: {
            margin: [],
          },
          sources: {
            margin: staleMarginProvenance,
          },
        },
      ],
    })

    expect(result.sources.margin).toBeNull()
    expect(result.completeness).toHaveProperty('institutional')
  })

  it('dossier.sources.revenue carries mops provenance when MOPS revenue fetched', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          sources: {
            revenue: FINMIND_PROVENANCE,
          },
          finmind: {
            revenue: attachSourceProvenance(
              [{ revenue_year: 2026, revenue_month: 4, revenue: 1000 }],
              FINMIND_PROVENANCE
            ),
          },
          fundamentals: attachSourceProvenance(
            { revenueMonth: '2026/04', revenue: 1200 },
            MOPS_PROVENANCE
          ),
        },
      ],
    })

    expect(result.sources.revenue).toMatchObject({ source: 'mops' })
  })

  it('dossier.sources.revenue falls back to finmind when MOPS empty', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          finmind: {
            revenue: attachSourceProvenance(
              [{ revenue_year: 2026, revenue_month: 4, revenue: 1000 }],
              FINMIND_PROVENANCE
            ),
          },
        },
      ],
    })

    expect(result.sources.revenue).toMatchObject({ source: 'finmind' })
  })

  it('prefers MOPS over FinMind revenue when both sources are fresh', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-17T12:00:00.000Z'))
    const freshMopsProvenance = normalizeSourceProvenance({
      source: 'mops',
      fetchedAt: '2026-05-15T08:00:00.000Z',
      freshness: 'live',
      preliminary: false,
      fallbackReason: null,
    })
    const fresherFinmindProvenance = normalizeSourceProvenance({
      source: 'finmind',
      fetchedAt: '2026-05-16T08:00:00.000Z',
      freshness: 'live',
      preliminary: false,
      fallbackReason: null,
    })

    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          finmind: {
            revenue: attachSourceProvenance(
              [{ revenue_year: 2026, revenue_month: 4, revenue: 1000 }],
              fresherFinmindProvenance
            ),
          },
          fundamentals: attachSourceProvenance(
            { revenueMonth: '2026/04', revenue: 1200 },
            freshMopsProvenance
          ),
        },
      ],
    })

    expect(result.sources.revenue).toMatchObject({
      source: 'mops',
      fetchedAt: '2026-05-15T08:00:00.000Z',
    })
  })

  it('falls back to FinMind revenue when MOPS is over 30 days stale and FinMind is fresher', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-17T12:00:00.000Z'))
    const staleMopsProvenance = normalizeSourceProvenance({
      source: 'mops',
      fetchedAt: '2026-03-01T08:00:00.000Z',
      freshness: 'stale',
      preliminary: false,
      fallbackReason: null,
    })
    const freshFinmindProvenance = normalizeSourceProvenance({
      source: 'finmind',
      fetchedAt: '2026-05-15T08:00:00.000Z',
      freshness: 'live',
      preliminary: false,
      fallbackReason: null,
    })

    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          finmind: {
            revenue: attachSourceProvenance(
              [{ revenue_year: 2026, revenue_month: 4, revenue: 1000 }],
              freshFinmindProvenance
            ),
          },
          fundamentals: attachSourceProvenance(
            { revenueMonth: '2026/04', revenue: 1200 },
            staleMopsProvenance
          ),
        },
      ],
    })

    expect(result.sources.revenue).toMatchObject({
      source: 'finmind',
      fetchedAt: '2026-05-15T08:00:00.000Z',
    })
  })

  it('dossier.sources.news = mops when announcement present', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          finmind: {
            news: attachSourceProvenance(
              [{ date: '2026-05-16', title: 'RSS 新聞' }],
              RSS_PROVENANCE
            ),
          },
        },
      ],
      newsEvents: [
        {
          id: 'mops-1',
          title: '台積電重大訊息',
          date: '2026-05-17T08:00:00.000Z',
          source: 'mops',
          relatedStocks: [{ code: '2330', name: '台積電' }],
        },
      ],
    })

    expect(result.sources.news).toMatchObject({ source: 'mops' })
  })

  it('dossier.sources.news = rss when only RSS available', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [{ code: '2330', name: '台積電' }],
      newsEvents: [
        {
          id: 'rss-1',
          recordType: 'news',
          title: '台積電先進封裝接單升溫',
          date: '2026-05-10T07:30:00.000Z',
          source: '經濟日報',
          relatedStocks: [{ code: '2330', name: '台積電' }],
          link: 'https://example.com/rss-1',
        },
      ],
    })

    expect(result.sources.news).toMatchObject({ source: 'rss' })
  })

  it('does not classify auto-calendar event as news', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [{ code: '2330', name: '台積電' }],
      newsEvents: [
        {
          id: 'e1',
          source: 'auto-calendar',
          eventType: 'earnings',
          title: '財報季提醒',
          date: '2026-05-17T08:00:00.000Z',
          relatedStocks: [{ code: '2330', name: '台積電' }],
        },
      ],
    })

    expect(result.sources.news).toBeNull()
  })

  it('does not classify finmind-dividend event as news', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [{ code: '2330', name: '台積電' }],
      newsEvents: [
        {
          id: 'e1',
          source: 'finmind-dividend',
          recordType: 'event',
          eventType: 'dividend',
          title: '台積電除息基準日',
          date: '2026-05-17T08:00:00.000Z',
          relatedStocks: [{ code: '2330', name: '台積電' }],
        },
      ],
    })

    expect(result.sources.news).toBeNull()
  })
})
