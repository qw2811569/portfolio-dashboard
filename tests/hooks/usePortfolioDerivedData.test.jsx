import { createElement as h } from 'react'
import { render, renderHook, act, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DuplicateHoldings } from '../../src/components/overview/OverviewPanel.jsx'
import {
  needsFinmindEnrichment,
  missingRequiredFinmindDatasets,
  buildDossierFetchOptions,
  sortCodesByHoldingValueDesc,
  PRIORITY_BACKGROUND_ENRICHMENT_LIMIT,
  DEFERRED_ENRICHMENT_DELAY_MS,
} from '../../src/hooks/usePortfolioDerivedData.js'

// Mock the external module-level imports
vi.mock('../../src/lib/dataAdapters/finmindAdapter.js', () => ({
  fetchStockDossierData: vi.fn(async () => null),
  fetchStockDossierDataState: vi.fn(async () => ({
    data: null,
    datasets: {},
    isStale: false,
    error: null,
    degraded: false,
    fallbackSnapshot: null,
  })),
}))

vi.mock('../../src/lib/dataAdapters/cronTargetsAdapter.js', () => ({
  fetchCronTargets: vi.fn(async () => null),
  isCronTargetUsable: vi.fn(() => false),
}))

vi.mock('../../src/lib/reportRefreshRuntime.js', () => ({
  buildReportRefreshCandidates: vi.fn(() => []),
}))

import { usePortfolioDerivedData } from '../../src/hooks/usePortfolioDerivedData.js'
import { applyMarketQuotesToHoldings } from '../../src/lib/holdings.js'
import { hydrateLegacyPriceCache } from '../../src/lib/dayValuation.js'
import { buildReportRefreshCandidates } from '../../src/lib/reportRefreshRuntime.js'
import { fetchStockDossierDataState } from '../../src/lib/dataAdapters/finmindAdapter.js'
import {
  fetchCronTargets,
  isCronTargetUsable,
} from '../../src/lib/dataAdapters/cronTargetsAdapter.js'

// Test-local attestation: bind the original row, including malformed raw values.
function attestedTargetRow({
  code,
  firm,
  target,
  date,
  source = 'https://reports.example/synthetic-a',
}) {
  return {
    firm,
    target,
    date,
    sourceUrl: source,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: 'att-synthetic-1',
      binding: { code, firm, target, reportDate: date, source },
    },
  }
}

// ---------------------------------------------------------------------------
// Shared helpers/constants stubs
// ---------------------------------------------------------------------------

const stubHelpers = () => ({
  normalizeHoldingDossiers: vi.fn((v) => (Array.isArray(v) ? v : [])),
  buildHoldingDossiers: vi.fn(({ holdings, watchlist }) =>
    [...(holdings || []), ...(watchlist || [])].map((item) => ({
      code: item.code,
      name: item.name,
      freshness: {},
    }))
  ),
  getHoldingMarketValue: vi.fn((item) => (Number(item?.price) || 0) * (Number(item?.qty) || 0)),
  getHoldingCostBasis: vi.fn((item) => (Number(item?.cost) || 0) * (Number(item?.qty) || 0)),
  getHoldingUnrealizedPnl: vi.fn(
    (item) => ((Number(item?.price) || 0) - (Number(item?.cost) || 0)) * (Number(item?.qty) || 0)
  ),
  getHoldingReturnPct: vi.fn((item) => {
    const cost = (Number(item?.cost) || 0) * (Number(item?.qty) || 0)
    if (cost <= 0) return 0
    return (
      (((Number(item?.price) || 0) - (Number(item?.cost) || 0)) / (Number(item?.cost) || 1)) * 100
    )
  }),
  applyMarketQuotesToHoldings: vi.fn((holdings) => holdings || []),
  clonePortfolioNotes: vi.fn(() => ({ riskProfile: '', preferences: '', customNotes: '' })),
  normalizeNewsEvents: vi.fn((v) => (Array.isArray(v) ? v : [])),
  getEventStockCodes: vi.fn((event) =>
    (Array.isArray(event?.stocks) ? event.stocks : [])
      .map((stock) => String(stock || '').match(/(?<![A-Z0-9])\d{4,6}[A-Z]?L?(?![A-Z0-9])/i)?.[0])
      .filter(Boolean)
  ),
  isClosedEvent: vi.fn(() => false),
  parseFlexibleDate: vi.fn(() => null),
  todayStorageDate: vi.fn(() => '2026-04-04'),
  formatDateToStorageDate: vi.fn(() => '2026-04-04'),
  getTaipeiClock: vi.fn(() => ({
    marketDate: '2026-04-04',
    minutes: 810,
    isWeekend: false,
  })),
  parseStoredDate: vi.fn((v) => (v ? new Date(v) : null)),
  readStorageValue: vi.fn(() => null),
  pfKey: vi.fn((pid, suffix) => `pf-${pid}-${suffix}`),
  getPortfolioFallback: vi.fn(() => []),
})

const stubConstants = () => ({
  OWNER_PORTFOLIO_ID: 'me',
  PORTFOLIO_VIEW_MODE: 'portfolio',
  OVERVIEW_VIEW_MODE: 'overview',
  POST_CLOSE_SYNC_MINUTES: 815,
  STOCK_META: {},
  C: { amber: '#f59e0b', olive: '#84cc16', textMute: '#888' },
})

const mockHoldings = [
  { code: '2330', name: '台積電', qty: 1000, cost: 550, price: 600 },
  { code: '2382', name: '廣達', qty: 500, cost: 1400, price: 1500 },
]

const defaultProps = (overrides = {}) => ({
  holdings: mockHoldings,
  watchlist: [{ code: '2454', name: '聯發科', price: 1200, target: 1400 }],
  sortBy: 'value',
  holdingDossiers: [],
  targets: {},
  fundamentals: {},
  analystReports: {},
  theses: [],
  newsEvents: [],
  researchHistory: [],
  strategyBrain: null,
  marketPriceCache: null,
  marketPriceSync: null,
  activePortfolioId: 'me',
  portfolioSummaries: [],
  viewMode: 'portfolio',
  portfolioNotes: {},
  reportRefreshMeta: {},
  helpers: stubHelpers(),
  constants: stubConstants(),
  ...overrides,
})

function asFinMindState(data, overrides = {}) {
  return {
    data,
    datasets: {},
    isStale: false,
    error: null,
    degraded: false,
    fallbackSnapshot: null,
    ...overrides,
  }
}

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000
function formatDateDaysAgo(days, separator = '-') {
  const value = new Date(Date.now() + TAIPEI_OFFSET_MS - days * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10)
  return separator === '/' ? value.replace(/-/g, '/') : value
}

afterEach(() => {
  vi.useRealTimers()
})

describe('usePortfolioDerivedData', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('smoke test — render without crash', () => {
    it('renders with full props without crashing', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps()))
      expect(result.current).toBeDefined()
    })

    it('renders with empty/null holdings without crashing', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps({ holdings: null })))
      expect(result.current).toBeDefined()
      expect(result.current.H).toEqual([])
    })

    it('renders with empty watchlist without crashing', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps({ watchlist: [] })))
      expect(result.current).toBeDefined()
      expect(result.current.W).toEqual([])
    })
  })

  describe('thesis canonicalization', () => {
    it('hydrates thesis onto normalized holding dossiers when storage payload is missing it', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 550, price: 600 }],
            holdingDossiers: [{ code: '2330', name: '台積電', freshness: {} }],
            theses: [
              {
                id: 'thesis-2330',
                stockId: '2330',
                statement: 'AI 需求延續，先進製程稼動率維持高檔。',
                pillars: [{ id: 'p-1', text: 'CoWoS 擴產', status: 'on_track' }],
              },
            ],
          })
        )
      )

      expect(result.current.dossierByCode.get('2330')?.thesis).toMatchObject({
        stockId: '2330',
        statement: 'AI 需求延續，先進製程稼動率維持高檔。',
      })
    })
  })

  describe('returned structure — all expected keys present', () => {
    it('returns all top-level keys', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps()))
      const keys = Object.keys(result.current)

      const expectedKeys = [
        'H',
        'W',
        'D',
        'dossierByCode',
        'currentNewsEvents',
        'totalVal',
        'totalCost',
        'totalPnl',
        'retPct',
        'todayMarketClock',
        'activeMarketDate',
        'marketPriceSync',
        'todayPnlHasPriceData',
        'todayPnlIsStale',
        'holdingsIntegrityIssues',
        'missingTrackedQuoteCodes',
        'shouldTriggerPostCloseSelfHeal',
        'overviewPortfolios',
        'overviewTotalValue',
        'overviewTotalPnl',
        'overviewPnlReason',
        'overviewQuoteDates',
        'overviewDuplicateHoldings',
        'overviewPendingItems',
        'urgentCount',
        'todayAlertSummary',
        'viewMode',
        'coverageState',
        'watchlistRows',
        'watchlistFocus',
        'scanRows',
        'top5',
        'winners',
        'losers',
        'attentionCount',
        'pendingCount',
        'targetUpdateCount',
        'dataRefreshRows',
        'todayRefreshKey',
        'reportRefreshCandidates',
      ]

      expectedKeys.forEach((key) => {
        expect(keys, `missing key: ${key}`).toContain(key)
      })
    })
  })

  describe('holdingDossiers (D) and dossierByCode', () => {
    it('D is an array with entries per holding+watchlist when holdingDossiers is empty', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps()))
      expect(Array.isArray(result.current.D)).toBe(true)
      // buildHoldingDossiers stub creates one entry per holding + watchlist item
      expect(result.current.D.length).toBeGreaterThanOrEqual(mockHoldings.length)
    })

    it('dossierByCode is a Map keyed by code', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps()))
      expect(result.current.dossierByCode).toBeInstanceOf(Map)
      expect(result.current.dossierByCode.has('2330')).toBe(true)
    })
  })

  describe('PnL computations', () => {
    const priced = { code: '2330', name: '台積電', qty: 3, cost: 10, price: 12 }
    const other = { ...priced, code: '2317', name: '鴻海' }
    const unknown = { ...priced, cost: null }
    const unpriced = { ...other, price: null }
    it.each([
      ['unknown cost', [unknown], 36, null],
      ['partial cost', [unknown, other], 72, 30],
      ['zero cost', [{ ...priced, cost: 0 }], 36, 0],
      ['unknown price', [unpriced], null, null],
      ['partial price', [priced, unpriced], 36, 30],
      ['no holdings', [], 0, 0],
      ['zero shares', [{ ...priced, qty: 0 }], 0, 0],
    ])('shares active and overview totals for %s', (_, holdings, value, cost) => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-12-23T15:00:00+08:00'))
      const prices = Object.fromEntries(
        holdings.filter((row) => row.price != null).map((row) => [row.code, { price: row.price }])
      )
      const props = defaultProps({
        holdings,
        marketPriceCache: { marketDate: '2026-12-23', prices },
        helpers: {
          ...stubHelpers(),
          getTaipeiClock: () => ({ marketDate: '2026-12-23', minutes: 900, isWeekend: false }),
        },
        portfolioSummaries: [{ id: 'me', name: '我' }],
      })
      const { result } = renderHook(() => usePortfolioDerivedData(props))
      expect(result.current.totalVal).toBe(value)
      expect(result.current.totalCost).toBe(cost)
      expect(result.current.overviewPortfolios[0].totalValue).toBe(value)
      expect(result.current.overviewPortfolios[0].totalCost).toBe(cost)
    })

    it('computes totalVal, totalCost, totalPnl, retPct from holdings', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            marketPriceCache: { prices: { 2330: { price: 600 }, 2382: { price: 1500 } } },
          })
        )
      )
      // 2330: 600*1000=600000, 2382: 1500*500=750000
      expect(result.current.totalVal).toBe(600000 + 750000)
      // 2330: 550*1000=550000, 2382: 1400*500=700000
      expect(result.current.totalCost).toBe(550000 + 700000)
      expect(result.current.totalPnl).toBe(result.current.totalVal - result.current.totalCost)
      expect(result.current.retPct).toBeCloseTo(
        (result.current.totalPnl / result.current.totalCost) * 100,
        2
      )
    })

    it('SWEEP-44: retPct is null (undefined return) for an empty portfolio, not a fabricated 0', () => {
      // No holdings → no costed cost basis → the return is undefined (0/0), rendered as '—' by
      // formatPortfolioReturnPct. The old `?? 0` fabricated a +0.0% "flat" for an empty book. A
      // REAL flat portfolio (cost>0, pnl=0) still returns a genuine 0 (covered elsewhere).
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps({ holdings: [] })))
      expect(result.current.retPct).toBeNull()
    })

    it('uses priced-subset sums for partial coverage and nulls every all-unpriced aggregate', () => {
      const partial = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [
              { code: '2317', name: '鴻海', qty: 10, cost: 100, price: 120 },
              { code: '6488', name: '環球晶', qty: 100, cost: 600, price: null },
            ],
            marketPriceCache: { prices: { 2317: { price: 120, change: 1 } } },
          })
        )
      ).result
      expect(partial.current).toMatchObject({
        totalVal: 1200,
        totalPnl: 200,
        retPct: 20,
        missingPriceCount: 1,
      })

      const allMissing = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [
              { code: '6488', name: '環球晶', qty: 100, cost: 600, price: null },
              { code: '3661', name: '世芯-KY', qty: 10, cost: 3000, price: 0 },
            ],
          })
        )
      ).result
      expect(allMissing.current).toMatchObject({
        totalVal: null,
        totalPnl: null,
        retPct: null,
        missingPriceCount: 2,
      })
    })

    it('N2: a flat quote (real price, change 0) is real price data — today pnl 0, not stale', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 90, price: 100 }],
            marketPriceCache: {
              prices: {
                2330: { price: 100, change: 0, changePct: 0, yesterday: null },
              },
            },
          })
        )
      )

      // A real quote with a flat (0) change is NOT stale — today's P&L is exactly 0. This mirrors
      // the server-side usable-delta contract; the old assertion (todayTotalPnl null / stale true) encoded
      // the very bug N2 fixes (all-flat portfolio rendered "—" instead of 0.00%).
      expect(result.current.todayTotalPnl).toBe(0)
      expect(result.current.todayPnlHasPriceData).toBe(true)
      expect(result.current.todayPnlIsStale).toBe(false)
    })

    it('N2: a genuinely missing change (no change field) stays stale — flat fix does not mask missing', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 90, price: 100 }],
            marketPriceCache: {
              prices: {
                2330: { price: 100 }, // price but no change → toNullableNumber → null → not usable
              },
            },
          })
        )
      )

      expect(result.current.todayTotalPnl).toBeNull()
      expect(result.current.todayPnlHasPriceData).toBe(false)
      expect(result.current.todayPnlIsStale).toBe(true)
    })

    it('preserves null watchlist deltas for a valid no-trade reference price', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            marketPriceCache: {
              marketDate: '2026-04-04',
              prices: {
                2454: { price: 1200, change: null, changePct: null, yesterday: 1200 },
              },
            },
          })
        )
      )

      expect(result.current.W[0]).toMatchObject({
        code: '2454',
        currentPrice: 1200,
        asOf: '2026-04-04',
        priceSource: 'market',
        change: null,
        changePct: null,
      })
    })

    it('does not lend the package day to an unconfirmed watchlist quote', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            watchlist: [
              {
                code: '2454',
                name: '聯發科',
                currentPrice: 1200,
                target: 1150,
                asOf: '2026-04-01',
              },
            ],
            marketPriceCache: {
              marketDate: '2026-04-04',
              prices: { 2454: { price: 1300, yesterday: 1200, unconfirmed: true } },
            },
          })
        )
      )

      expect(result.current.W[0]).toMatchObject({
        currentPrice: 1200,
        asOf: '2026-04-01',
        priceSource: 'manual',
      })
    })

    it('matches watchlist quote right after sync and after reload for an unanswered no-trade row', () => {
      const watchlist = [
        {
          code: '9901',
          name: '無成交測試股',
          currentPrice: 70,
          entryPrice: 68,
          asOf: '2026-12-20',
        },
      ]
      const rawMarketPriceCache = {
        marketDate: '2026-12-24',
        syncedAt: '2026-12-24T15:00:00+08:00',
        prices: {
          2330: { price: 1000, yesterday: 990, change: 10, asOf: '2026-12-24' },
          9901: { price: 88, yesterday: 88, change: null },
        },
      }
      const marketPriceSync = {
        marketDate: '2026-12-24',
        serverToday: '2026-12-24',
        status: 'partial',
        unquotedCodes: ['9901'],
      }

      const rightAfterSync = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            watchlist,
            marketPriceCache: rawMarketPriceCache,
            marketPriceSync,
          })
        )
      )
      const afterReload = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            watchlist,
            marketPriceCache: hydrateLegacyPriceCache(rawMarketPriceCache, marketPriceSync),
            marketPriceSync,
          })
        )
      )

      expect(rightAfterSync.result.current.W[0]).toMatchObject({
        currentPrice: 70,
        asOf: '2026-12-20',
        priceSource: 'manual',
      })
      expect(afterReload.result.current.W[0]).toEqual(rightAfterSync.result.current.W[0])
    })

    it('F-#92: a no-quote watchlist row stays canonical and marks its saved price as manual/stale', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            watchlist: [
              {
                code: '2454',
                name: '聯發科',
                price: 1200,
                target: 1150,
                updatedAt: '2026-07-18T08:00:00+08:00',
              },
            ],
            marketPriceCache: { prices: {} },
          })
        )
      )

      expect(result.current.W[0]).toMatchObject({
        code: '2454',
        entryPrice: 1150,
        currentPrice: 1200,
        asOf: '2026-07-18',
        priceSource: 'manual',
      })
      expect(result.current.W[0]).not.toHaveProperty('price')
      expect(result.current.W[0]).not.toHaveProperty('target')
    })

    it('F-#92: an undated cached quote cannot borrow the sync date to pose as a market close', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            watchlist: [
              {
                code: '2454',
                name: '聯發科',
                currentPrice: 1200,
                entryPrice: 1150,
                asOf: '2026-07-18',
              },
            ],
            marketPriceCache: {
              marketDate: null,
              prices: { 2454: { price: 1300 } },
            },
            marketPriceSync: {
              marketDate: '2026-07-24',
              serverToday: '2026-07-24',
            },
          })
        )
      )

      expect(result.current.W[0]).toMatchObject({
        currentPrice: 1200,
        asOf: '2026-07-18',
        priceSource: 'manual',
      })
    })
  })

  describe('portfolioHeadlineEnvelope scope and removal of dead displayed* fields', () => {
    it('in portfolio mode, portfolioHeadlineEnvelope scope is portfolio and dead fields are absent', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(defaultProps({ viewMode: 'portfolio' }))
      )
      expect(result.current.portfolioHeadlineEnvelope.scope).toBe('portfolio')
      expect('displayedTotalPnl' in result.current).toBe(false)
      expect('displayedRetPct' in result.current).toBe(false)
      expect('overviewRetPct' in result.current).toBe(false)
    })

    it('in overview mode, portfolioHeadlineEnvelope scope is overview', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(defaultProps({ viewMode: 'overview' }))
      )
      expect(result.current.portfolioHeadlineEnvelope.scope).toBe('overview')
    })
  })

  describe('resolved render view mode', () => {
    it('returns owner mode for the default me portfolio context', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps()))
      expect(result.current.viewMode).toBe('owner')
      expect(result.current.coverageState).toBe('full')
    })

    it('returns insider-compressed coverage for insider portfolio ids', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            activePortfolioId: '9990',
            portfolioSummaries: [{ id: '9990', name: '示範乙', isOwner: false }],
          })
        )
      )

      expect(result.current.viewMode).toBe('insider-compressed')
      expect(result.current.coverageState).toBe('aggregate-only')
    })
  })

  describe('scanRows structure', () => {
    it('produces one scanRow per holding', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps()))
      expect(result.current.scanRows).toHaveLength(mockHoldings.length)
    })

    it('each scanRow has expected shape', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps()))
      const row = result.current.scanRows[0]
      expect(row).toHaveProperty('h')
      expect(row).toHaveProperty('meta')
      expect(row).toHaveProperty('T')
      expect(row).toHaveProperty('relatedEvents')
      expect(row).toHaveProperty('hasPending')
      expect(row).toHaveProperty('needsAttention')
      expect(row).toHaveProperty('priority')
    })
  })

  describe('top5, winners, losers', () => {
    it('top5 is sorted by market value descending', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps()))
      expect(result.current.top5.length).toBeLessThanOrEqual(5)
      if (result.current.top5.length >= 2) {
        const helpers_ = stubHelpers()
        const v0 = helpers_.getHoldingMarketValue(result.current.top5[0])
        const v1 = helpers_.getHoldingMarketValue(result.current.top5[1])
        expect(v0).toBeGreaterThanOrEqual(v1)
      }
    })

    it('winners only includes positive PnL holdings', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps()))
      result.current.winners.forEach((item) => {
        const pnl = ((Number(item.price) || 0) - (Number(item.cost) || 0)) * (Number(item.qty) || 0)
        expect(pnl).toBeGreaterThan(0)
      })
    })
  })

  describe('watchlistRows', () => {
    it('describes a watched stock with counts or the saved note, never with trading advice', () => {
      const actionFor = (item, newsEvents) =>
        renderHook(() => usePortfolioDerivedData(defaultProps({ watchlist: [item], newsEvents })))
          .result.current.watchlistRows[0].action
      const stock = { code: '2454', name: '聯發科', status: '⚡', note: '等法說' }
      const event = (id, status) => ({ id, status, stocks: ['聯發科 2454'], title: '虛構事件' })

      expect(actionFor(stock, [event('a', 'tracking'), event('b', 'pending')])).toBe(
        '1 件事件追蹤中，1 件事件還沒到'
      )
      expect(actionFor(stock, [])).toBe('等法說')
      expect(actionFor({ ...stock, note: '' }, [])).toBe('還沒寫觀察重點')
    })

    it('produces watchlistRows from watchlist items', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps()))
      expect(result.current.watchlistRows).toHaveLength(1)
      expect(result.current.watchlistRows[0]).toHaveProperty('item')
      expect(result.current.watchlistRows[0]).toHaveProperty('priority')
      expect(result.current.watchlistRows[0]).toHaveProperty('upside')
    })
  })

  describe('overviewPortfolios', () => {
    it('returns empty array when portfolioSummaries is empty', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps()))
      expect(result.current.overviewPortfolios).toEqual([])
    })

    it('maps portfolioSummaries into enriched objects', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            portfolioSummaries: [{ id: 'me', name: '我', totalValue: 100000, totalPnl: 5000 }],
          })
        )
      )
      expect(result.current.overviewPortfolios).toHaveLength(1)
      expect(result.current.overviewPortfolios[0]).toHaveProperty('holdings')
      expect(result.current.overviewPortfolios[0]).toHaveProperty('newsEvents')
      expect(result.current.overviewPortfolios[0]).toHaveProperty('pendingEvents')
    })

    it('excludes news records from overviewPortfolios pendingEvents and overviewPendingItems', () => {
      const newsItems = Array.from({ length: 5 }, (_, index) => ({
        id: `news-${index + 1}`,
        recordType: 'news',
        status: 'pending',
        date: '2026/12/24',
        title: `新聞 ${index + 1}`,
      }))
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 90, price: 100 }],
            newsEvents: newsItems,
            marketPriceCache: {
              prices: {
                2330: { change: 1, price: 100 },
              },
            },
            portfolioSummaries: [{ id: 'me', name: '我', totalValue: 1000, totalPnl: 100 }],
          })
        )
      )

      expect(result.current.overviewPortfolios[0].pendingEvents).toEqual([])
      expect(result.current.overviewPortfolios[0].pendingEventsCount).toBe(0)
      expect(result.current.overviewPendingItems).toEqual([])
    })

    it('adds pending event counts and daily compare metrics for overview consumers', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 90, price: 100 }],
            newsEvents: [{ id: 'evt-1', status: 'pending', title: '法說追蹤' }],
            marketPriceCache: {
              prices: {
                2330: { change: 1, price: 100 },
              },
            },
            portfolioSummaries: [{ id: 'me', name: '我', totalValue: 1000, totalPnl: 100 }],
          })
        )
      )

      expect(result.current.overviewPortfolios[0]).toMatchObject({
        pendingEventsCount: 1,
        todayTotalPnl: 10,
      })
      expect(result.current.overviewPortfolios[0].todayRetPct).toBeCloseTo(1.01, 2)
      expect(result.current.overviewPortfolios[0].todayTopContributor).toMatchObject({
        code: '2330',
        name: '台積電',
      })
    })

    it('SWEEP-45: overview todayRetPct excludes no-change holdings from the denominator (not diluted)', () => {
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [
              { code: '2330', name: '台積電', qty: 1000, cost: 500, price: 950 }, // priced, NO change quote
              { code: '2317', name: '鴻海', qty: 100, cost: 100, price: 105 },
            ],
            marketPriceCache: { prices: { 2317: { price: 105, change: 2 } } }, // 2330 absent
            portfolioSummaries: [{ id: 'me', name: '我', totalValue: 960500, totalPnl: 0 }],
          })
        )
      )
      // only 2317 has a usable delta: 200 / (10500 - 200) ≈ 1.94%. 2330's 950,000 prior value must
      // NOT enter the denominator (pre-fix it diluted this to ≈0.02%).
      expect(result.current.overviewPortfolios[0].todayTotalPnl).toBe(200)
      expect(result.current.overviewPortfolios[0].todayRetPct).toBeCloseTo(1.9417, 2)
    })

    it('SWEEP-44: overview headline percent uses the costed subset — a gifted holding does not inflate it', () => {
      const rows = [
        { code: '2330', name: '台積電', qty: 1, cost: 100, price: 120 },
        { code: 'GIFT', name: '贈股', qty: 1, cost: 0, price: 1000 },
      ]
      const helpers = stubHelpers()
      helpers.getTaipeiClock.mockReturnValue({
        marketDate: '2026-01-05',
        minutes: 900,
        isWeekend: false,
      })
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            viewMode: 'overview',
            holdings: rows,
            portfolioReadings: {
              activePortfolioId: 'me',
              byPortfolio: {
                me: {
                  portfolioId: 'me',
                  effectiveHoldings: rows,
                  fields: {
                    holdings: {
                      selected: { status: 'confirmed', portfolioId: 'me', value: rows },
                    },
                  },
                  legacy: { holdings: rows, newsEvents: [], portfolioNotes: {} },
                },
              },
            },
            marketPriceCache: {
              marketDate: '2026-01-05',
              syncedAt: '2026-01-05T14:00:00+08:00',
              prices: {
                2330: { price: 120, asOf: '2026-01-05', fetchedAt: '2026-01-05T14:00:00+08:00' },
                GIFT: { price: 1000, asOf: '2026-01-05', fetchedAt: '2026-01-05T14:00:00+08:00' },
              },
            },
            marketPriceSync: {
              marketDate: '2026-01-05',
              status: 'success',
              serverToday: '2026-01-05',
            },
            portfolioSummaries: [{ id: 'me', name: '我', totalValue: 1120, totalPnl: 1020 }],
            helpers,
          })
        )
      )
      // Return on invested capital: 20/100 = 20%, NOT (20+1000)/100 = 1020%; total money stays 1020.
      expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
        scope: 'overview',
        state: 'available',
        asOf: '2026-01-05',
        money: 1020,
        percentCoverage: { complete: true, zeroCostCount: 1 },
      })
      expect(result.current.portfolioHeadlineEnvelope.percent).toBeCloseTo(20, 5)
      expect(result.current.overviewPortfolios[0].retPct).toBeCloseTo(20, 5)
      expect(result.current.overviewTotalPnl).toBe(1020)
    })

    it('SWEEP-44: overview headline percent is null (undefined) for an all-zero-cost overview, not 0', () => {
      const rows = [{ code: 'GIFT', name: '贈股', qty: 1, cost: 0, price: 1000 }]
      const helpers = stubHelpers()
      helpers.getTaipeiClock.mockReturnValue({
        marketDate: '2026-01-05',
        minutes: 900,
        isWeekend: false,
      })
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            viewMode: 'overview',
            holdings: rows,
            portfolioReadings: {
              activePortfolioId: 'me',
              byPortfolio: {
                me: {
                  portfolioId: 'me',
                  effectiveHoldings: rows,
                  fields: {
                    holdings: {
                      selected: { status: 'confirmed', portfolioId: 'me', value: rows },
                    },
                  },
                  legacy: { holdings: rows, newsEvents: [], portfolioNotes: {} },
                },
              },
            },
            marketPriceCache: {
              marketDate: '2026-01-05',
              syncedAt: '2026-01-05T14:00:00+08:00',
              prices: {
                GIFT: { price: 1000, asOf: '2026-01-05', fetchedAt: '2026-01-05T14:00:00+08:00' },
              },
            },
            marketPriceSync: {
              marketDate: '2026-01-05',
              status: 'success',
              serverToday: '2026-01-05',
            },
            portfolioSummaries: [{ id: 'me', name: '我', totalValue: 1000, totalPnl: 1000 }],
            helpers,
          })
        )
      )
      expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
        scope: 'overview',
        state: 'available',
        asOf: '2026-01-05',
        money: 1000,
        percent: null,
        percentCoverage: { reason: 'no-return-basis' },
      })
      expect(result.current.overviewPortfolios[0].retPct).toBeNull()
      expect(result.current.overviewTotalPnl).toBe(1000)
    })

    it('returns null overview value/pnl/return when every holding in every portfolio is unpriced', () => {
      const allMissingHoldings = [
        { code: '6488', name: '環球晶', qty: 100, cost: 600, price: null },
        { code: '3661', name: '世芯-KY', qty: 10, cost: 3000, price: 0 },
      ]
      const helpers = stubHelpers()
      helpers.readStorageValue.mockImplementation((key) =>
        String(key).endsWith('holdings-v2') ? allMissingHoldings : null
      )
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            viewMode: 'overview',
            portfolioReadings: {
              byPortfolio: {
                me: {
                  fields: {
                    holdings: { selected: { status: 'confirmed', value: allMissingHoldings } },
                  },
                  legacy: { holdings: allMissingHoldings, newsEvents: [], portfolioNotes: {} },
                },
              },
            },
            holdings: allMissingHoldings,
            portfolioSummaries: [{ id: 'me', name: '我' }],
            helpers,
          })
        )
      )

      expect(result.current.overviewPortfolios[0]).toMatchObject({
        totalValue: null,
        totalPnl: null,
        retPct: null,
        missingPriceCount: 2,
      })
      expect(result.current.overviewTotalValue).toBeNull()
      expect(result.current.overviewTotalPnl).toBeNull()
      expect(result.current.portfolioHeadlineEnvelope.money).toBeNull()
      expect(result.current.portfolioHeadlineEnvelope.percent).toBeNull()
    })
  })

  describe('reportRefreshCandidates delegation', () => {
    it('calls buildReportRefreshCandidates', () => {
      renderHook(() => usePortfolioDerivedData(defaultProps()))
      expect(buildReportRefreshCandidates).toHaveBeenCalled()
    })
  })

  describe('urgentCount and todayAlertSummary', () => {
    it('urgentCount is 0 when no holdings have alerts', () => {
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps()))
      expect(result.current.urgentCount).toBe(0)
      expect(result.current.todayAlertSummary).toBe('')
    })

    it('todayAlertSummary reflects alert text', () => {
      const holdingsWithAlert = [
        { code: '2330', name: '台積電', qty: 1000, cost: 550, price: 600, alert: '法說會' },
      ]
      const { result } = renderHook(() =>
        usePortfolioDerivedData(defaultProps({ holdings: holdingsWithAlert }))
      )
      expect(result.current.urgentCount).toBe(1)
      expect(result.current.todayAlertSummary).toContain('台積電')
      expect(result.current.todayAlertSummary).toContain('法說')
    })

    // Audit Phase 4C F10 R3 — hook-level combined urgent count (the canonical
    // path feeding the AppShell Header). The focused eventUtils test covers
    // the shared helper; this asserts the hook plumbs through correctly.
    // The hook imports `countPendingEventsForToday` from eventUtils, which
    // calls the real `todayStorageDate()` (not the stub).
    // So we use the real today's value.
    const realTodayStorageDate = () => {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Taipei',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(new Date())
      const v = Object.fromEntries(parts.map((p) => [p.type, p.value]))
      return `${v.year}-${v.month}-${v.day}`
    }

    it('combines holding alerts and pending events into urgentCount', () => {
      const today = realTodayStorageDate()
      const newsEvents = [
        { status: 'pending', eventDate: today },
        { status: 'pending', eventDate: today },
      ]
      const holdingsWithAlert = [
        { code: '2330', name: '台積電', qty: 100, cost: 500, price: 600, alert: '⚡ 法說' },
      ]
      const { result } = renderHook(() =>
        usePortfolioDerivedData(defaultProps({ holdings: holdingsWithAlert, newsEvents }))
      )
      expect(result.current.urgentCount).toBe(3)
      expect(result.current.todayAlertSummary).toContain('2 件事件')
      expect(result.current.todayAlertSummary).toContain('台積電')
    })

    it('does NOT silently count calendar-invalid ISO eventDate as today', () => {
      const newsEvents = [{ status: 'pending', eventDate: '2026-02-31' }]
      const { result } = renderHook(() => usePortfolioDerivedData(defaultProps({ newsEvents })))
      expect(result.current.urgentCount).toBe(0)
    })

    it('does NOT dedup when same stock has both a holding alert and a pending event', () => {
      const today = realTodayStorageDate()
      const newsEvents = [{ status: 'pending', eventDate: today, stocks: ['2330'] }]
      const holdingsWithAlert = [
        { code: '2330', name: '台積電', qty: 100, cost: 500, price: 600, alert: '⚡ 法說' },
      ]
      const { result } = renderHook(() =>
        usePortfolioDerivedData(defaultProps({ holdings: holdingsWithAlert, newsEvents }))
      )
      expect(result.current.urgentCount).toBe(2)
    })
  })

  describe('targets freshness from buildHoldingDossiers', () => {
    it('clears targets severity at initial render when holding has a recent seed report', () => {
      const now = new Date()
      const recentDate = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10)
        .replace(/-/g, '/')
      // Use the real buildHoldingDossiers (not the stub) by providing holdingDossiers
      // with freshness already computed — this simulates what the real function
      // produces when given seed target reports.
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            watchlist: [],
            helpers: {
              ...stubHelpers(),
              buildHoldingDossiers: vi.fn(({ holdings }) =>
                holdings.map((item) => ({
                  code: item.code,
                  name: item.name,
                  targets: [{ firm: '元大', target: 700, date: recentDate }],
                  freshness: { targets: 'fresh', fundamentals: 'fresh' },
                }))
              ),
            },
          })
        )
      )

      const row = result.current.dataRefreshRows.find((r) => r.code === '2330')
      // Severity 0 means the row never made it into the backlog at all.
      expect(row).toBeUndefined()
    })

    it('skips ETF and warrant dossiers from dataRefreshRows even when freshness is missing', () => {
      const holdingDossiers = [
        {
          code: '0050',
          name: '元大台灣50',
          position: { code: '0050', name: '元大台灣50', type: 'ETF' },
          freshness: { targets: 'missing', fundamentals: 'missing' },
        },
        {
          code: '053848',
          name: '亞翔凱基5B購',
          position: { code: '053848', name: '亞翔凱基5B購', type: '權證' },
          freshness: { targets: 'stale', fundamentals: 'missing' },
        },
        {
          code: '2330',
          name: '台積電',
          position: { code: '2330', name: '台積電', type: '股票' },
          freshness: { targets: 'missing', fundamentals: 'stale' },
        },
      ]

      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [
              { code: '0050', name: '元大台灣50', type: 'ETF', qty: 1000, cost: 100, price: 105 },
              {
                code: '053848',
                name: '亞翔凱基5B購',
                type: '權證',
                qty: 8000,
                cost: 1.8,
                price: 2.2,
              },
              { code: '2330', name: '台積電', type: '股票', qty: 100, cost: 900, price: 950 },
            ],
            watchlist: [],
            holdingDossiers,
          })
        )
      )

      expect(result.current.dataRefreshRows).toHaveLength(1)
      expect(result.current.dataRefreshRows.map((row) => row.code)).toEqual(['2330'])
    })
  })

  describe('FinMind enrichment flows into dataRefreshRows', () => {
    it('adds a PER-band derived target to a holding without seed targets after enrichment', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-10-05T04:00:00Z'))
      fetchStockDossierDataState.mockResolvedValue(
        asFinMindState({
          revenue: [
            {
              date: '2026-03-31',
              revenueMonth: 3,
              revenueYear: 2026,
              revenue: 1000000,
              revenueYoY: 12.5,
              revenueMoM: -2.3,
            },
          ],
          financials: [
            { date: '2025-12-31', EPS: 40, Revenue: 1000000, GrossProfit: 500000 },
            { date: '2025-09-30', EPS: 10, Revenue: 950000, GrossProfit: 470000 },
            { date: '2025-06-30', EPS: 9, Revenue: 900000, GrossProfit: 430000 },
            { date: '2025-03-31', EPS: 8, Revenue: 850000, GrossProfit: 410000 },
          ],
          balanceSheet: [{ date: '2025-12-31', Equity: 1500000 }],
          valuation: [
            { date: '2026-03-01', per: 15 },
            { date: '2026-02-01', per: 18 },
            { date: '2026-01-01', per: 20 },
            { date: '2025-12-01', per: 22 },
            { date: '2025-11-01', per: 25 },
          ],
        })
      )

      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            watchlist: [],
          })
        )
      )

      // PER-derived observations remain references and never gain verified freshness.
      const initialRow = result.current.dataRefreshRows.find((r) => r.code === '2330')
      expect(initialRow).toBeDefined()
      expect(initialRow.targetStatus).toBe('missing')

      // After enrichment, PER-band targets remain reference-only and unverified.
      // With fundamentals populated, the row exits the refresh backlog without
      // promoting the derived targets to verified fresh reports.
      await waitFor(
        () => {
          const row = result.current.dataRefreshRows.find((r) => r.code === '2330')
          expect(row).toBeUndefined()
        },
        { timeout: 2000 }
      )

      const enrichedDossier = result.current.dossierByCode.get('2330')
      expect(enrichedDossier.targets.length).toBeGreaterThan(0)
      expect(enrichedDossier.targets[0].firm).toMatch(/歷史PE/)
      expect(enrichedDossier.freshness.targets).toBe('unverified')
      expect(enrichedDossier.targetPresence).toBe('reference-only')
      vi.useRealTimers()
    })

    it('PER-labelled rows with a forged complete owner binding stay reference-only', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-06-10T04:00:00Z'))
      try {
        const forged = (firm, target) => ({
          ...attestedTargetRow({ code: 'SYNPER', firm, target, date: '2026-06-01' }),
        })
        const { result } = renderHook(() =>
          usePortfolioDerivedData(
            defaultProps({
              holdings: [
                { code: 'SYNPER', name: '合成', qty: 1, cost: 10, price: 10, asOf: '2026-06-01' },
              ],
              watchlist: [],
              holdingDossiers: [
                {
                  code: 'SYNPER',
                  name: '合成',
                  targets: [forged('歷史PE均值', 12)],
                  freshness: { targets: 'fresh' },
                },
              ],
            })
          )
        )
        const dossier = result.current.dossierByCode.get('SYNPER')
        expect(dossier.targets).toHaveLength(1)
        expect(dossier.freshness.targets).toBe('unverified')
        expect(dossier.targetPresence).toBe('reference-only')
        const { result: control } = renderHook(() =>
          usePortfolioDerivedData(
            defaultProps({
              holdings: [
                { code: 'SYNPER', name: '合成', qty: 1, cost: 10, price: 10, asOf: '2026-06-01' },
              ],
              watchlist: [],
              holdingDossiers: [
                {
                  code: 'SYNPER',
                  name: '合成',
                  targets: [forged('合成券商', 12)],
                  freshness: { targets: 'fresh' },
                },
              ],
            })
          )
        )
        expect(control.current.dossierByCode.get('SYNPER').freshness.targets).not.toBe('unverified')
      } finally {
        vi.useRealTimers()
      }
    })

    it('clears fundamentals severity on a holding after FinMind enrichment resolves', async () => {
      // Full FinMind fixture — revenue + financials + balance sheet all present.
      // Mapper should classify this as 'fresh' and set freshness.fundamentals='fresh'.
      // Use mockResolvedValue (not Once) so every enrichment effect re-run returns
      // the fixture and state converges on enriched.
      fetchStockDossierDataState.mockResolvedValue(
        asFinMindState({
          revenue: [
            {
              date: '2026-03-31',
              revenueMonth: 3,
              revenueYear: 2026,
              revenue: 1000000,
              revenueYoY: 12.5,
              revenueMoM: -2.3,
            },
          ],
          financials: [
            {
              date: '2025-12-31',
              EPS: 8.25,
              Revenue: 850000,
              GrossProfit: 450000,
              NetIncome: 200000,
            },
          ],
          balanceSheet: [{ date: '2025-12-31', Equity: 1500000 }],
        })
      )

      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            watchlist: [],
          })
        )
      )

      // Initial render — both targets and fundamentals are 'missing' in the raw dossier,
      // severity is 4, so the row is in the backlog.
      const initialRow = result.current.dataRefreshRows.find((r) => r.code === '2330')
      expect(initialRow).toBeDefined()
      expect(initialRow.fundamentalStatus).toBe('missing')
      expect(initialRow.severity).toBe(4)

      // Wait for the async enrichment effect to resolve and for dataRefreshRows
      // to reflect the enriched dossier. THIS IS THE REGRESSION GUARD: if
      // dataRefreshRows reads from D instead of dossiersToUse, the
      // fundamentalStatus will stay 'missing' forever even though the enrichment
      // effect correctly wrote to enrichedDossiers.
      await waitFor(
        () => {
          const row = result.current.dataRefreshRows.find((r) => r.code === '2330')
          expect(row?.fundamentalStatus).toBe('fresh')
        },
        { timeout: 2000 }
      )

      // Targets are still missing (no RSS+AI refresh in this test), so severity
      // should drop from 4 to 2 — fundamentals cleared, targets still contributing.
      const enrichedRow = result.current.dataRefreshRows.find((r) => r.code === '2330')
      expect(enrichedRow.fundamentalStatus).toBe('fresh')
      expect(enrichedRow.severity).toBe(2)
    })

    it('replaces stale existing fundamentals when newer FinMind fundamentals arrive', async () => {
      fetchStockDossierDataState.mockResolvedValue(
        asFinMindState({
          revenue: [
            {
              date: '2026-03-31',
              revenueMonth: 3,
              revenueYear: 2026,
              revenue: 1000000,
              revenueYoY: 12.5,
              revenueMoM: -2.3,
            },
          ],
          financials: [
            {
              date: '2025-12-31',
              EPS: 8.25,
              Revenue: 850000,
              GrossProfit: 450000,
              NetIncome: 200000,
            },
          ],
          balanceSheet: [{ date: '2025-12-31', Equity: 1500000 }],
        })
      )
      fetchCronTargets.mockResolvedValue(null)
      isCronTargetUsable.mockReturnValue(false)

      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            watchlist: [],
            holdingDossiers: [
              {
                code: '2330',
                name: '台積電',
                freshness: { targets: 'missing', fundamentals: 'stale' },
                fundamentals: {
                  source: 'seed',
                  updatedAt: '2025-01-01',
                  note: 'old seed fundamentals',
                },
              },
            ],
          })
        )
      )

      await waitFor(
        () => {
          const dossier = result.current.dossierByCode.get('2330')
          expect(dossier.fundamentals.source).toBe('finmind')
          expect(dossier.freshness.fundamentals).toBe('fresh')
        },
        { timeout: 2000 }
      )
    })
  })

  describe('cron target-price pipeline integration', () => {
    const finmindFixture = {
      revenue: [
        {
          date: '2026-03-31',
          revenueMonth: 3,
          revenueYear: 2026,
          revenue: 1000000,
          revenueYoY: 12.5,
          revenueMoM: -2.3,
        },
      ],
      financials: [
        { date: '2025-12-31', EPS: 40, Revenue: 1000000, GrossProfit: 500000 },
        { date: '2025-09-30', EPS: 10, Revenue: 950000, GrossProfit: 470000 },
        { date: '2025-06-30', EPS: 9, Revenue: 900000, GrossProfit: 430000 },
        { date: '2025-03-31', EPS: 8, Revenue: 850000, GrossProfit: 410000 },
      ],
      balanceSheet: [{ date: '2025-12-31', Equity: 1500000 }],
      valuation: [
        { date: '2026-03-01', per: 15 },
        { date: '2026-02-01', per: 18 },
        { date: '2026-01-01', per: 20 },
        { date: '2025-12-01', per: 22 },
        { date: '2025-11-01', per: 25 },
      ],
    }

    it('prefers fresh cron analyst targets over PER-band when both are available', async () => {
      const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
      const cronSnapshot = {
        code: '2330',
        name: '台積電',
        collectedAt: twoDaysAgo.toISOString(),
        targets: {
          reports: [{ firm: '元大', target: 1200, date: '2026/04/10' }],
          updatedAt: twoDaysAgo.toISOString(),
          source: 'analyst-reports',
        },
      }

      fetchStockDossierDataState.mockResolvedValue(asFinMindState(finmindFixture))
      fetchCronTargets.mockResolvedValue(cronSnapshot)
      isCronTargetUsable.mockReturnValue(true)

      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            watchlist: [],
          })
        )
      )

      await waitFor(
        () => {
          const dossier = result.current.dossierByCode.get('2330')
          expect(dossier.targets).toBeDefined()
          expect(dossier.targets.length).toBeGreaterThan(0)
          // Cron analyst target should win, not PER-band
          expect(dossier.targets[0].firm).toBe('元大')
        },
        { timeout: 2000 }
      )
    })

    it('merges newer cron references while preserving manual history', async () => {
      const freshTargetDate = formatDateDaysAgo(2, '/')
      const cronSnapshot = {
        code: '2330',
        name: '台積電',
        collectedAt: new Date().toISOString(),
        targets: {
          reports: [{ firm: '元大', target: 1200, date: freshTargetDate }],
          updatedAt: new Date().toISOString(),
          source: 'analyst-reports',
        },
      }

      fetchStockDossierDataState.mockResolvedValue(asFinMindState(finmindFixture))
      fetchCronTargets.mockResolvedValue(cronSnapshot)
      isCronTargetUsable.mockReturnValue(true)

      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            watchlist: [],
            holdingDossiers: [
              {
                code: '2330',
                name: '台積電',
                freshness: { targets: 'stale', fundamentals: 'missing' },
                targets: [
                  attestedTargetRow({
                    code: '2330',
                    firm: 'seed',
                    target: 800,
                    date: '2025/01/05',
                  }),
                ],
                targetSource: 'seed',
              },
            ],
          })
        )
      )

      await waitFor(
        () => {
          const dossier = result.current.dossierByCode.get('2330')
          expect(dossier.targets).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ firm: 'seed', target: 800, date: '2025/01/05' }),
              expect.objectContaining({ firm: '元大', target: 1200, date: freshTargetDate }),
            ])
          )
          expect(dossier.targetSource).toBe('seed')
          expect(dossier.freshness.targets).toBe('stale')
          expect(dossier.targetPresence).toBe('eligible-source')
        },
        { timeout: 2000 }
      )
    })

    it('keeps newer seed targets when a usable cron snapshot only has older report dates', async () => {
      const newerSeedDate = formatDateDaysAgo(2, '/')
      const olderCronDate = formatDateDaysAgo(12, '/')
      const cronSnapshot = {
        code: '2330',
        name: '台積電',
        collectedAt: new Date().toISOString(),
        targets: {
          reports: [{ firm: '元大', target: 1200, date: olderCronDate }],
          updatedAt: new Date().toISOString(),
          source: 'analyst-reports',
        },
      }

      fetchStockDossierDataState.mockResolvedValue(asFinMindState(finmindFixture))
      fetchCronTargets.mockResolvedValue(cronSnapshot)
      isCronTargetUsable.mockReturnValue(true)

      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            watchlist: [],
            holdingDossiers: [
              {
                code: '2330',
                name: '台積電',
                freshness: { targets: 'fresh', fundamentals: 'missing' },
                targets: [
                  attestedTargetRow({
                    code: '2330',
                    firm: 'seed',
                    target: 800,
                    date: newerSeedDate,
                  }),
                ],
                targetSource: 'seed',
              },
            ],
          })
        )
      )

      await waitFor(
        () => {
          expect(fetchCronTargets).toHaveBeenCalledWith('2330')
          const dossier = result.current.dossierByCode.get('2330')
          expect(dossier.targets).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ firm: 'seed', target: 800, date: newerSeedDate }),
              expect.objectContaining({ firm: '元大', target: 1200, date: olderCronDate }),
            ])
          )
          expect(dossier.targetSource).toBe('seed')
          expect(dossier.freshness.targets).toBe('fresh')
        },
        { timeout: 2000 }
      )
    })

    it('promotes aggregate-only cron snapshots into labeled consensus targets', async () => {
      const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
      const aggregateCronSnapshot = {
        code: '2330',
        name: '台積電',
        collectedAt: twoDaysAgo.toISOString(),
        targets: {
          reports: [],
          aggregate: {
            medianTarget: 1700,
            meanTarget: 1650,
            min: 1500,
            max: 2000,
            firmsCount: 7,
            numEst: 7,
            rateDate: '2026-04-07',
          },
          updatedAt: twoDaysAgo.toISOString(),
          source: 'cnyes',
        },
      }

      fetchStockDossierDataState.mockResolvedValue(asFinMindState(finmindFixture))
      fetchCronTargets.mockResolvedValue(aggregateCronSnapshot)
      isCronTargetUsable.mockReturnValue(true)

      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            watchlist: [],
          })
        )
      )

      await waitFor(
        () => {
          const dossier = result.current.dossierByCode.get('2330')
          expect(dossier.targets).toEqual([])
          expect(dossier.targetAggregate).toMatchObject({
            medianTarget: 1700,
            firmsCount: 7,
          })
          expect(dossier.targetSource).toBe('cnyes')
        },
        { timeout: 2000 }
      )
    })

    it('falls back to PER-band when cron targets are stale (>30 days)', async () => {
      // Keep the fixed financial quarters within the PER mapper's recency window.
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-04-04T04:00:00Z'))
      const fortyDaysAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
      const staleCronSnapshot = {
        code: '2330',
        name: '台積電',
        collectedAt: fortyDaysAgo.toISOString(),
        targets: {
          reports: [{ firm: '元大', target: 1200, date: '2026/03/03' }],
          updatedAt: fortyDaysAgo.toISOString(),
          source: 'analyst-reports',
        },
      }

      fetchStockDossierDataState.mockResolvedValue(asFinMindState(finmindFixture))
      fetchCronTargets.mockResolvedValue(staleCronSnapshot)
      isCronTargetUsable.mockReturnValue(false)

      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            watchlist: [],
          })
        )
      )

      await waitFor(
        () => {
          const dossier = result.current.dossierByCode.get('2330')
          expect(dossier.targets).toBeDefined()
          expect(dossier.targets.length).toBeGreaterThan(0)
          // Should be PER-band, not cron
          expect(dossier.targets[0].firm).toMatch(/歷史PE/)
        },
        { timeout: 2000 }
      )
    })

    it('falls back to PER-band when cron targets fetch returns null', async () => {
      // Keep the fixed financial quarters within the PER mapper's recency window.
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-04-04T04:00:00Z'))
      fetchStockDossierDataState.mockResolvedValue(asFinMindState(finmindFixture))
      fetchCronTargets.mockResolvedValue(null)
      isCronTargetUsable.mockReturnValue(false)

      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            watchlist: [],
          })
        )
      )

      await waitFor(
        () => {
          const dossier = result.current.dossierByCode.get('2330')
          expect(dossier.targets).toBeDefined()
          expect(dossier.targets.length).toBeGreaterThan(0)
          expect(dossier.targets[0].firm).toMatch(/歷史PE/)
        },
        { timeout: 2000 }
      )
    })
  })

  describe('warrant → underlying stock target mapping', () => {
    it('uses underlying stock PER-band targets for a warrant holding', async () => {
      // Keep the fixed financial quarters within the PER mapper's recency window.
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-04-04T04:00:00Z'))
      // FinMind returns null for the warrant code but valid data for underlyingCode
      fetchStockDossierDataState.mockImplementation(async (code) => {
        if (code === '6139') {
          return asFinMindState({
            revenue: [
              {
                date: '2026-03-31',
                revenueMonth: 3,
                revenueYear: 2026,
                revenue: 500000,
                revenueYoY: 8,
                revenueMoM: 1,
              },
            ],
            financials: [
              { date: '2025-12-31', EPS: 12, Revenue: 500000, GrossProfit: 200000 },
              { date: '2025-09-30', EPS: 3, Revenue: 470000, GrossProfit: 185000 },
              { date: '2025-06-30', EPS: 2.8, Revenue: 450000, GrossProfit: 175000 },
              { date: '2025-03-31', EPS: 2.6, Revenue: 430000, GrossProfit: 165000 },
            ],
            balanceSheet: [{ date: '2025-12-31', Equity: 800000 }],
            valuation: [
              { date: '2026-03-01', per: 10 },
              { date: '2026-02-01', per: 12 },
              { date: '2026-01-01', per: 14 },
              { date: '2025-12-01', per: 16 },
            ],
          })
        }
        return asFinMindState(null)
      })
      fetchCronTargets.mockResolvedValue(null)
      isCronTargetUsable.mockReturnValue(false)

      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [
              {
                code: '053848',
                name: '亞翔凱基5B購',
                qty: 8000,
                cost: 1.81,
                price: 2.23,
                type: '權證',
              },
            ],
            watchlist: [],
            constants: {
              ...stubConstants(),
              STOCK_META: {
                '053848': { strategy: '權證', underlying: '亞翔', underlyingCode: '6139' },
              },
            },
          })
        )
      )

      await waitFor(
        () => {
          const dossier = result.current.dossierByCode.get('053848')
          expect(dossier.targets).toBeDefined()
          expect(dossier.targets.length).toBeGreaterThan(0)
          // Should have PER-band targets derived from the underlying stock
          expect(dossier.targets[0].firm).toMatch(/歷史PE/)
          expect(dossier.underlyingCode).toBe('6139')
          expect(dossier.underlyingName).toBe('亞翔')
        },
        { timeout: 2000 }
      )
    })
  })

  describe('stale enrichment invalidation — dossiersToUse updates when D changes', () => {
    it('updates dossiersToUse when holdings data changes after enrichment resolves', async () => {
      // Setup: FinMind enrichment returns data so enrichedDossiers gets populated
      fetchStockDossierDataState.mockResolvedValue(
        asFinMindState({
          revenue: [
            {
              date: '2026-03-31',
              revenueMonth: 3,
              revenueYear: 2026,
              revenue: 1000000,
              revenueYoY: 12.5,
              revenueMoM: -2.3,
            },
          ],
          financials: [
            { date: '2025-12-31', EPS: 40, Revenue: 1000000, GrossProfit: 500000 },
            { date: '2025-09-30', EPS: 10, Revenue: 950000, GrossProfit: 470000 },
            { date: '2025-06-30', EPS: 9, Revenue: 900000, GrossProfit: 430000 },
            { date: '2025-03-31', EPS: 8, Revenue: 850000, GrossProfit: 410000 },
          ],
          balanceSheet: [{ date: '2025-12-31', Equity: 1500000 }],
          valuation: [
            { date: '2026-03-01', per: 15 },
            { date: '2026-02-01', per: 18 },
            { date: '2026-01-01', per: 20 },
            { date: '2025-12-01', per: 22 },
            { date: '2025-11-01', per: 25 },
          ],
        })
      )

      const helpers = stubHelpers()
      // buildHoldingDossiers propagates position data from holdings so we can
      // detect when dossiersToUse reflects fresh vs stale position values.
      helpers.buildHoldingDossiers = vi.fn(({ holdings }) =>
        (holdings || []).map((item) => ({
          code: item.code,
          name: item.name,
          position: { qty: item.qty, cost: item.cost, price: item.price },
          freshness: {},
        }))
      )
      // getHoldingMarketValue uses position.price * position.qty
      helpers.getHoldingMarketValue = vi.fn(
        (pos) => (Number(pos?.price) || 0) * (Number(pos?.qty) || 0)
      )

      const initialHoldings = [
        { code: '2330', name: '台積電', qty: 1000, cost: 550, price: 600 },
        { code: '2382', name: '廣達', qty: 500, cost: 1400, price: 1500 },
      ]

      const props = defaultProps({
        holdings: initialHoldings,
        watchlist: [],
        helpers,
      })

      const { result, rerender } = renderHook(
        (currentProps) => usePortfolioDerivedData(currentProps),
        { initialProps: props }
      )

      // Wait for enrichment to complete — enrichedDossiers gets populated
      await waitFor(
        () => {
          const dossier = result.current.dossierByCode.get('2330')
          expect(dossier.finmind).toBeTruthy()
        },
        { timeout: 2000 }
      )

      // Record the position data from dossiersToUse at this point
      const dossierBefore = result.current.dossierByCode.get('2330')
      expect(dossierBefore.position.price).toBe(600)

      // Now simulate a market price change: 2330 price goes from 600 to 700.
      // The codes stay the same, so codesToEnrichKey does NOT change, and the
      // enrichment effect does NOT re-fire. The bug was that enrichedBase would
      // still hold the stale enrichedDossiers (with price=600) instead of
      // reflecting the fresh D (with price=700).
      const updatedHoldings = [
        { code: '2330', name: '台積電', qty: 1000, cost: 550, price: 700 },
        { code: '2382', name: '廣達', qty: 500, cost: 1400, price: 1600 },
      ]

      rerender({
        ...props,
        holdings: updatedHoldings,
      })

      // dossiersToUse should reflect the new price from D, merged with the
      // cached finmind enrichment data
      const dossierAfter = result.current.dossierByCode.get('2330')
      expect(dossierAfter.position.price).toBe(700)
      // Enrichment should still be intact
      expect(dossierAfter.finmind).toBeTruthy()

      // Also verify the other holding updated
      const dossier2382 = result.current.dossierByCode.get('2382')
      expect(dossier2382.position.price).toBe(1600)
    })

    it('updates classification ranking when market values change', async () => {
      fetchStockDossierDataState.mockResolvedValue(asFinMindState(null))

      const helpers = stubHelpers()
      helpers.buildHoldingDossiers = vi.fn(({ holdings }) =>
        (holdings || []).map((item) => ({
          code: item.code,
          name: item.name,
          position: { qty: item.qty, cost: item.cost, price: item.price },
          freshness: {},
        }))
      )
      helpers.getHoldingMarketValue = vi.fn(
        (pos) => (Number(pos?.price) || 0) * (Number(pos?.qty) || 0)
      )

      // With 2 holdings, rank 1 = pct 0.5 → 衛星, rank 2 = pct 1.0 → 戰術.
      // Initially 2330 is rank 1 (higher value), 2382 is rank 2.
      const initialHoldings = [
        { code: '2330', name: '台積電', qty: 1000, cost: 550, price: 600 },
        { code: '2382', name: '廣達', qty: 500, cost: 100, price: 100 },
      ]

      const props = defaultProps({
        holdings: initialHoldings,
        watchlist: [],
        helpers,
      })

      const { result, rerender } = renderHook(
        (currentProps) => usePortfolioDerivedData(currentProps),
        { initialProps: props }
      )

      // 2330 is rank 1 (value=600k) → 衛星, 2382 is rank 2 (value=50k) → 戰術
      expect(result.current.dossierByCode.get('2330').classification.position.value).toBe('衛星')
      expect(result.current.dossierByCode.get('2382').classification.position.value).toBe('戰術')

      // Swap rankings: make 2382 the highest value holding
      const swappedHoldings = [
        { code: '2330', name: '台積電', qty: 1000, cost: 550, price: 10 },
        { code: '2382', name: '廣達', qty: 500, cost: 100, price: 10000 },
      ]

      rerender({
        ...props,
        holdings: swappedHoldings,
      })

      // After swap: 2382 becomes rank 1 → 衛星, 2330 becomes rank 2 → 戰術
      expect(result.current.dossierByCode.get('2382').classification.position.value).toBe('衛星')
      expect(result.current.dossierByCode.get('2330').classification.position.value).toBe('戰術')
    })

    it('preserves finmind enrichment while base dossier fields update', async () => {
      const finmindData = {
        revenue: [
          {
            date: '2026-03-31',
            revenueMonth: 3,
            revenueYear: 2026,
            revenue: 1000000,
            revenueYoY: 12.5,
            revenueMoM: -2.3,
          },
        ],
        financials: [{ date: '2025-12-31', EPS: 40, Revenue: 1000000, GrossProfit: 500000 }],
        balanceSheet: [{ date: '2025-12-31', Equity: 1500000 }],
      }
      fetchStockDossierDataState.mockResolvedValue(asFinMindState(finmindData))

      const helpers = stubHelpers()
      helpers.buildHoldingDossiers = vi.fn(({ holdings }) =>
        (holdings || []).map((item) => ({
          code: item.code,
          name: item.name,
          position: { qty: item.qty, cost: item.cost, price: item.price },
          freshness: {},
          customField: item.customField || 'initial',
        }))
      )
      helpers.getHoldingMarketValue = vi.fn(
        (pos) => (Number(pos?.price) || 0) * (Number(pos?.qty) || 0)
      )

      const props = defaultProps({
        holdings: [
          { code: '2330', name: '台積電', qty: 1000, cost: 550, price: 600, customField: 'v1' },
        ],
        watchlist: [],
        helpers,
      })

      const { result, rerender } = renderHook(
        (currentProps) => usePortfolioDerivedData(currentProps),
        { initialProps: props }
      )

      // Wait for enrichment
      await waitFor(
        () => {
          expect(result.current.dossierByCode.get('2330').finmind).toBeTruthy()
        },
        { timeout: 2000 }
      )

      // Re-render with changed base data
      rerender({
        ...props,
        holdings: [
          { code: '2330', name: '台積電', qty: 1000, cost: 550, price: 800, customField: 'v2' },
        ],
      })

      const dossier = result.current.dossierByCode.get('2330')
      // Base fields from D should be fresh
      expect(dossier.position.price).toBe(800)
      expect(dossier.customField).toBe('v2')
      // Enrichment data should still be present
      expect(dossier.finmind).toBeTruthy()
      expect(dossier.finmind.revenue).toBeDefined()
      expect(dossier.fundamentals).toBeDefined()
    })
  })

  // PR-B (2026-05-26): drawer was stuck at 資料完整度 1/6 because the
  // previous enrichment gate `!d.finmind` skipped any dossier that
  // already had ANY truthy `finmind` object. That meant a dossier
  // with only valuation could never re-fetch institutional / revenue
  // / FlowBars data. The new gate `needsFinmindEnrichment` checks
  // each critical dataset individually.
  describe('PR-B needsFinmindEnrichment dataset-aware gate (BUG-001 + BUG-002 root cause)', () => {
    it('returns true when dossier has no finmind object', () => {
      expect(needsFinmindEnrichment({ code: '2330' })).toBe(true)
      expect(needsFinmindEnrichment({ code: '2330', finmind: null })).toBe(true)
      expect(needsFinmindEnrichment({ code: '2330', finmind: undefined })).toBe(true)
    })

    it('returns true when finmind object exists but institutional is missing (was the bug)', () => {
      // Pre-PR-B this was FALSE — partial finmind blocked all refresh.
      const dossier = {
        code: '2330',
        finmind: {
          valuation: [{ date: '2026-05-20', per: 18 }],
          // institutional: missing
        },
      }
      expect(needsFinmindEnrichment(dossier)).toBe(true)
    })

    it('returns true when finmind.institutional exists but is empty array', () => {
      const dossier = {
        code: '2330',
        finmind: {
          institutional: [],
          valuation: [{ date: '2026-05-20', per: 18 }],
          revenue: [{ date: '2026-04-30', revenue: 1000 }],
        },
      }
      expect(needsFinmindEnrichment(dossier)).toBe(true)
    })

    it('returns true when finmind has institutional but no valuation', () => {
      const dossier = {
        code: '2330',
        finmind: {
          institutional: [{ date: '2026-05-20', foreign: 100 }],
          revenue: [{ date: '2026-04-30', revenue: 1000 }],
          // valuation: missing
        },
      }
      expect(needsFinmindEnrichment(dossier)).toBe(true)
    })

    it('returns false when all REQUIRED datasets have populated arrays', () => {
      const dossier = {
        code: '2330',
        finmind: {
          institutional: [{ date: '2026-05-20', foreign: 100 }],
          valuation: [{ date: '2026-05-20', per: 18 }],
          revenue: [{ date: '2026-04-30', revenue: 1000 }],
          // shareholding / news / margin can be missing — not in REQUIRED set
        },
      }
      expect(needsFinmindEnrichment(dossier)).toBe(false)
    })

    it('returns true for invalid dossier shapes (defensive)', () => {
      expect(needsFinmindEnrichment(null)).toBe(true)
      expect(needsFinmindEnrichment(undefined)).toBe(true)
      expect(needsFinmindEnrichment('not an object')).toBe(true)
      expect(needsFinmindEnrichment(42)).toBe(true)
    })
  })

  // PR-B R2 (Codex PR-B R1 P0): per-code commit so the drawer doesn't
  // wait for the whole portfolio batch. Pre-R2 used a batch barrier
  // → 2313 drawer stuck at 1/6 for 60s while other codes resolved.
  describe('PR-B R2 per-code commit', () => {
    it('writes enriched data per code — first resolution updates dossierByCode immediately', async () => {
      // Deferred-promise pattern. Active-code priority means the
      // queue awaits the first promise BEFORE firing the rest, so
      // mock-call 2 only fires after mock-call 1 resolves.
      const deferred = []
      const makeDeferred = () => {
        let resolveFn
        const promise = new Promise((r) => {
          resolveFn = r
        })
        return { promise, resolveFn }
      }
      fetchStockDossierDataState.mockImplementation(() => {
        const d = makeDeferred()
        deferred.push(d)
        return d.promise
      })

      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [
              { code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 },
              { code: '2454', name: '聯發科', qty: 50, cost: 1000, price: 1200 },
            ],
          })
        )
      )

      // Wait for the FIRST mock invocation (priority queue: active first).
      await waitFor(() => expect(deferred.length).toBeGreaterThanOrEqual(1), { timeout: 3000 })

      // Resolve the first; per-code commit should write its row before
      // the second mock even fires.
      await act(async () => {
        deferred[0].resolveFn(
          asFinMindState({ institutional: [{ date: '2026-05-20', foreign: 100 }] })
        )
        await new Promise((r) => setTimeout(r, 50))
      })

      // One dossier now has institutional data (per-code commit landed).
      await waitFor(
        () => {
          const enriched = Array.from(result.current.dossierByCode.values()).find(
            (d) => d?.finmind?.institutional?.length === 1
          )
          expect(enriched).toBeTruthy()
        },
        { timeout: 3000 }
      )

      // Wait for the second mock to fire after the first resolves.
      await waitFor(() => expect(deferred.length).toBeGreaterThanOrEqual(2), { timeout: 3000 })

      // While the second is pending, one dossier already has data
      // (proves we don't wait for the whole batch).
      const stillEmpty = Array.from(result.current.dossierByCode.values()).filter(
        (d) => !d?.finmind?.institutional?.length
      )
      expect(stillEmpty.length).toBeGreaterThanOrEqual(1)

      // Cleanup: resolve the pending second to avoid open handles.
      await act(async () => {
        if (deferred[1]) {
          deferred[1].resolveFn(asFinMindState({ institutional: [] }))
        }
        await new Promise((r) => setTimeout(r, 50))
      })
    })
  })

  // PR-B R3 (Codex PR-B R2 P1): R3 closes 3 of the 5 production-
  // breakage scenarios:
  //   #4 — `?drawer=` URL alias missing from active-code priority
  //   #2 — TTL stamped pre-queue could lock codes never fetched
  //   #3 — portfolio switch left stale enrichment overlay on same
  //         code, even with new portfolio's data underneath.
  describe('PR-B R3 closes Codex R2 P1 #2/#3/#4', () => {
    it('R3 #4: portfolio switch clears enrichment cache so portfolio-A overlay does NOT leak into portfolio-B', async () => {
      // Mock fetchStockDossierDataState so the enrichment effect fires
      // with deterministic shape.
      fetchStockDossierDataState.mockImplementation(async () =>
        asFinMindState({
          institutional: [{ date: '2026-05-20', foreign: 100 }],
          valuation: [{ date: '2026-05-20', per: 18 }],
          revenue: [{ date: '2026-04-30', revenue: 1000 }],
        })
      )

      const { result, rerender } = renderHook(
        ({ activePortfolioId }) =>
          usePortfolioDerivedData(
            defaultProps({
              activePortfolioId,
              holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            })
          ),
        { initialProps: { activePortfolioId: 'portfolio-a' } }
      )

      // Wait for enrichment to land for portfolio-a
      await waitFor(
        () => {
          const enriched = result.current.dossierByCode.get('2330')
          expect(enriched?.finmind?.institutional?.length).toBe(1)
        },
        { timeout: 3000 }
      )

      // Switch to portfolio-b — enrichment cache MUST clear.
      // Pre-R3 the overlay leaked portfolio-a's targets/freshness
      // onto portfolio-b's same-code (2330) dossier.
      rerender({ activePortfolioId: 'portfolio-b' })

      // The reset effect should have cleared enrichedDossiers.
      // We assert via the public surface — a fresh portfolio
      // re-triggers enrichment from scratch.
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50))
      })

      // fetchStockDossierDataState should have been called again
      // for the new portfolio (more than once total).
      expect(fetchStockDossierDataState.mock.calls.length).toBeGreaterThanOrEqual(2)
    })
  })

  // PR-B R5 (Codex R2 P0): selective dataset fetch. Pre-R5 every
  // enrichment burned the full 12-dataset plan. R5 introduces
  // `missingRequiredFinmindDatasets(dossier)` + a `datasetKeys`
  // option on `fetchStockDossierDataState` so partial dossiers only
  // refetch the specifically-missing datasets.
  describe('PR-B R5: missingRequiredFinmindDatasets selective fetch', () => {
    it('returns null when dossier has no finmind object yet (fetch full plan)', () => {
      expect(missingRequiredFinmindDatasets(null)).toBeNull()
      expect(missingRequiredFinmindDatasets({ code: '2330' })).toBeNull()
      expect(missingRequiredFinmindDatasets({ code: '2330', finmind: null })).toBeNull()
    })

    it('returns the specific missing keys when finmind is partial', () => {
      const dossier = {
        code: '2330',
        finmind: {
          institutional: [], // empty (missing)
          valuation: [{ date: '2026-05-20', per: 18 }],
          // revenue: absent
        },
      }
      expect(missingRequiredFinmindDatasets(dossier).sort()).toEqual(
        ['institutional', 'revenue'].sort()
      )
    })

    it('returns empty array when all REQUIRED datasets are present', () => {
      const dossier = {
        code: '2330',
        finmind: {
          institutional: [{ date: '2026-05-20', foreign: 100 }],
          valuation: [{ date: '2026-05-20', per: 18 }],
          revenue: [{ date: '2026-04-30', revenue: 1000 }],
        },
      }
      expect(missingRequiredFinmindDatasets(dossier)).toEqual([])
    })

    it('hook passes datasetKeys option for partial dossiers (selective fan-out)', async () => {
      // Mock a "partial" baseline dossier so the hook resolves
      // `missingRequiredFinmindDatasets` to a non-empty list.
      vi.mocked(fetchStockDossierDataState).mockClear()

      renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            holdingDossiers: [
              {
                code: '2330',
                name: '台積電',
                freshness: {},
                finmind: {
                  // institutional + revenue missing → R5 should
                  // only fetch those 2 keys, not the full 12.
                  valuation: [{ date: '2026-05-20', per: 18 }],
                },
              },
            ],
            helpers: {
              ...stubHelpers(),
              // Echo the input dossier so the partial finmind survives normalization.
              buildHoldingDossiers: vi.fn(({ holdings, holdingDossiers }) => {
                const map = new Map((holdingDossiers || []).map((entry) => [entry.code, entry]))
                return (holdings || []).map((holding) => ({
                  code: holding.code,
                  name: holding.name,
                  freshness: {},
                  finmind: map.get(holding.code)?.finmind || null,
                }))
              }),
              normalizeHoldingDossiers: vi.fn((v) => (Array.isArray(v) ? v : [])),
            },
          })
        )
      )

      await waitFor(() => expect(fetchStockDossierDataState).toHaveBeenCalled(), {
        timeout: 3000,
      })

      const [, opts] = fetchStockDossierDataState.mock.calls[0]
      expect(opts).toBeDefined()
      expect(Array.isArray(opts.datasetKeys)).toBe(true)
      expect(opts.datasetKeys.sort()).toEqual(['institutional', 'revenue'].sort())
      // Wave 1 (Codex Round 12 LGTM v4): scoped fetch must also opt
      // into route day-cache / exact-range server cache so the next
      // mount can hit the warm cache instead of re-running the slow
      // TWSE per-day fan-out.
      expect(opts.cacheOk).toBe(true)
    })

    it('promotes mapped quarterly, balance sheet, and cash flow into canonical fundamentals', async () => {
      vi.mocked(fetchStockDossierDataState).mockClear()
      fetchStockDossierDataState.mockResolvedValueOnce(
        asFinMindState({
          institutional: [{ date: '2026-06-05', foreign: 100 }],
          valuation: [{ date: '2026-06-05', per: 20 }],
          revenue: [{ date: '2026-06-01', revenueYear: 2026, revenueMonth: 5, revenueYoY: 25.3 }],
          financials: [
            {
              date: '2026-03-31',
              quarter: '2026Q1',
              EPS: 2.5,
              Revenue: 1000,
              GrossProfit: 500,
              NetIncome: 516_117_836_127,
            },
          ],
          balanceSheet: [
            {
              date: '2026-03-31',
              TotalAssets: 8_660_949_685_000,
              Liabilities: 2_728_560_764_000,
              Equity: 5_932_388_921_000,
            },
          ],
          cashFlow: [
            {
              date: '2026-03-31',
              NetCashInflowFromOperatingActivities: 698_976_265_000,
              CashProvidedByInvestingActivities: -356_853_756_000,
              CashFlowsProvidedFromFinancingActivities: -119_910_612_000,
            },
          ],
        })
      )

      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '8227', name: '巨有科技', qty: 100, cost: 300, price: 312 }],
            watchlist: [],
          })
        )
      )

      await waitFor(
        () => {
          const fundamentals = result.current.dossierByCode.get('8227')?.fundamentals
          expect(fundamentals?.quarterly).toMatchObject({
            period: '2026Q1',
            eps: 2.5,
            roe: 8.7,
            source: 'finmind',
          })
          expect(fundamentals?.balanceSheet?.[0]).toMatchObject({
            quarter: '2026Q1',
            totalAssets: 8_660_949_685_000,
            shareholderEquity: 5_932_388_921_000,
          })
          expect(fundamentals?.cashFlow?.[0]).toMatchObject({
            quarter: '2026Q1',
            operatingCF: 698_976_265_000,
          })
        },
        { timeout: 3000 }
      )
    })
  })

  // Wave 1 (Codex Round 12 LGTM v4): hook fetchOptions three-state
  // datasetKeys contract + `cacheOk: true` opt-in for route day-cache.
  //
  // Three states the hook must preserve when calling
  // `fetchStockDossierDataState(code, opts)`:
  //   1. `opts.datasetKeys === undefined` (omitted) → full plan
  //      - For underlying warrant fetches (no prior dossier on file)
  //      - `missingRequiredFinmindDatasets` returns `null` (no finmind
  //        object at all) → hook overrides to `[...REQUIRED]` so the
  //        fetch still scopes to the drawer's 3 datasets, NOT a full plan
  //   2. `opts.datasetKeys === [k1, k2, …]` → scoped fetch
  //   3. `opts.datasetKeys === []` → empty plan (already complete)
  //
  // Pre-v4 the hook collapsed `datasetKeys=[]` into `fetchOptions={}`,
  // which the adapter interprets as "fetch everything" — violating the
  // documented "empty array = fetch nothing" contract at
  // `missingRequiredFinmindDatasets`.
  describe('Wave 1: cacheOk + datasetKeys three-state contract', () => {
    it('cacheOk: true always present when calling fetchStockDossierDataState', async () => {
      vi.mocked(fetchStockDossierDataState).mockClear()

      renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            holdingDossiers: [
              {
                code: '2330',
                name: '台積電',
                freshness: {},
                // No finmind at all → hook scopes to REQUIRED 3 keys.
                finmind: null,
              },
            ],
            helpers: {
              ...stubHelpers(),
              buildHoldingDossiers: vi.fn(({ holdings, holdingDossiers }) => {
                const map = new Map((holdingDossiers || []).map((entry) => [entry.code, entry]))
                return (holdings || []).map((holding) => ({
                  code: holding.code,
                  name: holding.name,
                  freshness: {},
                  finmind: map.get(holding.code)?.finmind || null,
                }))
              }),
              normalizeHoldingDossiers: vi.fn((v) => (Array.isArray(v) ? v : [])),
            },
          })
        )
      )

      await waitFor(() => expect(fetchStockDossierDataState).toHaveBeenCalled(), {
        timeout: 3000,
      })

      const [, opts] = fetchStockDossierDataState.mock.calls[0]
      expect(opts).toBeDefined()
      expect(opts.cacheOk).toBe(true)
      // No-finmind dossier → hook overrides to full REQUIRED set.
      expect(Array.isArray(opts.datasetKeys)).toBe(true)
      expect(opts.datasetKeys.sort()).toEqual(['institutional', 'revenue', 'valuation'].sort())
    })

    it('underlying-warrant fetch passes cacheOk: true with NO datasetKeys (full plan)', async () => {
      vi.mocked(fetchStockDossierDataState).mockClear()

      renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            // 053848 is a warrant; STOCK_META overrides expose
            // underlyingCode 6139 so hook's underlying detection
            // (`src/hooks/usePortfolioDerivedData.js:705-707`) fires
            // and datasetKeys is null → full plan for the underlying.
            holdings: [{ code: '053848', name: '亞翔凱基5B購', qty: 1000, cost: 1, price: 1 }],
            holdingDossiers: [
              {
                code: '053848',
                name: '亞翔凱基5B購',
                freshness: {},
                finmind: null,
              },
            ],
            constants: {
              ...stubConstants(),
              STOCK_META: {
                '053848': { strategy: '權證', underlying: '亞翔', underlyingCode: '6139' },
              },
            },
            helpers: {
              ...stubHelpers(),
              buildHoldingDossiers: vi.fn(({ holdings, holdingDossiers }) => {
                const map = new Map((holdingDossiers || []).map((entry) => [entry.code, entry]))
                return (holdings || []).map((holding) => ({
                  code: holding.code,
                  name: holding.name,
                  freshness: {},
                  finmind: map.get(holding.code)?.finmind || null,
                }))
              }),
              normalizeHoldingDossiers: vi.fn((v) => (Array.isArray(v) ? v : [])),
            },
          })
        )
      )

      await waitFor(() => expect(fetchStockDossierDataState).toHaveBeenCalled(), {
        timeout: 3000,
      })

      // Underlying fetch is for code '6139' (per STOCK_META mapping).
      // Find the call that targeted the underlying.
      const underlyingCall = fetchStockDossierDataState.mock.calls.find(([code]) => code === '6139')
      expect(underlyingCall).toBeDefined()
      const [, opts] = underlyingCall
      expect(opts.cacheOk).toBe(true)
      // Underlying path: datasetKeys explicitly omitted (full plan).
      expect(opts.datasetKeys).toBeUndefined()
    })

    it('empty-array datasetKeys is preserved (NOT collapsed to full plan)', () => {
      // Wave 1 review iteration (Codex Round 1 CHANGES REQUESTED):
      // Originally this test built its own copy of the fetchOptions
      // construction logic. Codex mutation-tested by reverting JUST
      // the production three-state branch back to the pre-v4 snippet
      // and the local-snippet test still passed — the regression was
      // not locked. Fix: exercise the production exported helper
      // `buildDossierFetchOptions` directly so any future revert of
      // its three-state semantics fails this assertion.

      // 1. null → fetchOptions omits datasetKeys (full plan downstream)
      const nullOpts = buildDossierFetchOptions(null)
      expect(nullOpts.cacheOk).toBe(true)
      expect(nullOpts.datasetKeys).toBeUndefined()
      expect('datasetKeys' in nullOpts).toBe(false)
      // 2. [] → fetchOptions keeps datasetKeys: [] (empty plan downstream)
      const emptyOpts = buildDossierFetchOptions([])
      expect(emptyOpts.cacheOk).toBe(true)
      expect(emptyOpts.datasetKeys).toEqual([])
      expect('datasetKeys' in emptyOpts).toBe(true)
      // 3. [keys] → scoped fetch
      const scopedOpts = buildDossierFetchOptions(['institutional', 'valuation'])
      expect(scopedOpts.cacheOk).toBe(true)
      expect(scopedOpts.datasetKeys).toEqual(['institutional', 'valuation'])
    })
  })

  // PR-B R10 (Codex R9): regression tests for the
  // `finmindFetchedKeys = []` failure path and the back-compat
  // overlay branch. Codex R8 verdict caught the null →
  // back-compat regression; R9 fixed it; R10 locks it.
  describe('PR-B R10: failed-fetch overlay preserves fresh base', () => {
    it('failed enrichment fetch + later fresh base → result has fresh valuation (not stale)', async () => {
      // Fetch rejects → fmState null → finmindFetchedKeys = []
      // (R9 fix; pre-R9 was null which triggered back-compat).
      fetchStockDossierDataState.mockRejectedValue(new Error('FinMind timeout'))

      const helpers = stubHelpers()
      // Pre-load the dossier with a stale valuation so the
      // overlay has something to (potentially) overwrite.
      helpers.buildHoldingDossiers = vi.fn(({ holdings }) =>
        (holdings || []).map((item) => ({
          code: item.code,
          name: item.name,
          freshness: {},
          finmind: item.finmind || null,
        }))
      )

      const initialHoldings = [
        {
          code: '2330',
          name: '台積電',
          qty: 100,
          cost: 500,
          price: 600,
          finmind: { valuation: [{ date: 'old', per: 10 }] },
        },
      ]

      const props = defaultProps({
        holdings: initialHoldings,
        helpers,
      })
      const { result, rerender } = renderHook(
        (currentProps) => usePortfolioDerivedData(currentProps),
        { initialProps: props }
      )

      // Wait for the failed enrichment to commit (TTL stamps).
      await waitFor(
        () => {
          expect(fetchStockDossierDataState).toHaveBeenCalled()
        },
        { timeout: 2000 }
      )

      // Allow the commit + overlay to settle.
      await act(async () => {
        await new Promise((r) => setTimeout(r, 100))
      })

      // Now refresh the base dossier with a FRESH valuation.
      const freshHoldings = [
        {
          code: '2330',
          name: '台積電',
          qty: 100,
          cost: 500,
          price: 600,
          finmind: { valuation: [{ date: 'fresh', per: 20 }] },
        },
      ]
      rerender({ ...props, holdings: freshHoldings })

      await act(async () => {
        await new Promise((r) => setTimeout(r, 50))
      })

      // CRITICAL: the overlay must use the fresh valuation,
      // not the stale cached one. Pre-R9 the null path
      // triggered back-compat all-key merge → stale won.
      const dossier = result.current.dossierByCode.get('2330')
      expect(dossier?.finmind?.valuation?.[0]?.date).toBe('fresh')
    })
  })

  // Codex Wave 4 R1 mutation gap: surviving mutation "remove hook
  // priority injection at usePortfolioDerivedData.js:799-802". The
  // existing Wave 1 contract tests asserted cacheOk + datasetKeys
  // but didn't verify the `priority` field, so removing it from
  // production code left all 56 tests green. This describe block
  // locks the active-vs-normal priority assignment.
  describe('Wave 4: active-priority injection (Codex Round 12 v4 review-loop)', () => {
    it('non-active code gets priority: "normal" in fetchOptions', async () => {
      vi.mocked(fetchStockDossierDataState).mockClear()

      renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
            holdingDossiers: [
              {
                code: '2330',
                name: '台積電',
                freshness: {},
                finmind: null,
              },
            ],
            // No URL with ?stock= → activeStockCode is empty →
            // 2330 is NOT the active code → priority should be 'normal'.
            helpers: {
              ...stubHelpers(),
              buildHoldingDossiers: vi.fn(({ holdings, holdingDossiers }) => {
                const map = new Map((holdingDossiers || []).map((entry) => [entry.code, entry]))
                return (holdings || []).map((holding) => ({
                  code: holding.code,
                  name: holding.name,
                  freshness: {},
                  finmind: map.get(holding.code)?.finmind || null,
                }))
              }),
              normalizeHoldingDossiers: vi.fn((v) => (Array.isArray(v) ? v : [])),
            },
          })
        )
      )

      await waitFor(() => expect(fetchStockDossierDataState).toHaveBeenCalled(), {
        timeout: 3000,
      })

      const [, opts] = fetchStockDossierDataState.mock.calls[0]
      expect(opts.priority).toBe('normal')
    })

    it('active drawer code gets priority: "active" in fetchOptions', async () => {
      vi.mocked(fetchStockDossierDataState).mockClear()
      // Simulate `?stock=2330` URL — hook reads `window.location.search`
      // via `readActiveDrawerStockCode`.
      const originalSearch = window.location.search
      Object.defineProperty(window, 'location', {
        value: { ...window.location, search: '?stock=2330' },
        writable: true,
      })

      try {
        renderHook(() =>
          usePortfolioDerivedData(
            defaultProps({
              holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600 }],
              holdingDossiers: [
                {
                  code: '2330',
                  name: '台積電',
                  freshness: {},
                  finmind: null,
                },
              ],
              helpers: {
                ...stubHelpers(),
                buildHoldingDossiers: vi.fn(({ holdings, holdingDossiers }) => {
                  const map = new Map((holdingDossiers || []).map((entry) => [entry.code, entry]))
                  return (holdings || []).map((holding) => ({
                    code: holding.code,
                    name: holding.name,
                    freshness: {},
                    finmind: map.get(holding.code)?.finmind || null,
                  }))
                }),
                normalizeHoldingDossiers: vi.fn((v) => (Array.isArray(v) ? v : [])),
              },
            })
          )
        )

        await waitFor(() => expect(fetchStockDossierDataState).toHaveBeenCalled(), {
          timeout: 3000,
        })

        const activeCall = fetchStockDossierDataState.mock.calls.find(([code]) => code === '2330')
        expect(activeCall).toBeDefined()
        const [, opts] = activeCall
        expect(opts.priority).toBe('active')
      } finally {
        // Restore location.search to avoid leaking into other tests.
        Object.defineProperty(window, 'location', {
          value: { ...window.location, search: originalSearch },
          writable: true,
        })
      }
    })
  })

  describe('Item 2 · Top-N priority + deferred wave (Codex R1 + Qwen R3 reconciled)', () => {
    it('sortCodesByHoldingValueDesc orders by qty*price descending with alphabetic tiebreak', () => {
      const D = [
        { code: '2330', qty: 100, price: 600 }, // 60_000
        { code: '2382', qty: 50, price: 1500 }, // 75_000
        { code: '2454', qty: 10, price: 1200 }, // 12_000
        { code: '0050', qty: 100, price: 600 }, // 60_000 — ties 2330 → alphabetic 0050 < 2330
      ]
      const sorted = sortCodesByHoldingValueDesc(D, ['2330', '2382', '2454', '0050'])
      expect(sorted).toEqual(['2382', '0050', '2330', '2454'])
    })

    it('falls back to cost when price is absent so cold visits still get a stable ordering', () => {
      const D = [
        { code: 'AAA', qty: 10, cost: 100 }, // 1_000
        { code: 'BBB', qty: 5, cost: 300 }, // 1_500
      ]
      expect(sortCodesByHoldingValueDesc(D, ['AAA', 'BBB'])).toEqual(['BBB', 'AAA'])
    })

    it('returns an empty list for empty inputs without throwing', () => {
      expect(sortCodesByHoldingValueDesc([], [])).toEqual([])
      expect(sortCodesByHoldingValueDesc([], ['2330'])).toEqual(['2330'])
      expect(sortCodesByHoldingValueDesc(null, null)).toEqual([])
    })

    it('first wave enriches active code + top-N by value when no cache and many holdings', async () => {
      vi.useFakeTimers()
      try {
        const big = [
          { code: 'A1', qty: 1, cost: 10, price: 10 }, // value 10
          { code: 'A2', qty: 1, cost: 10, price: 10 }, // value 10
          { code: 'A3', qty: 1, cost: 10, price: 10 }, // value 10
          { code: 'TOP1', qty: 1000, cost: 100, price: 100 }, // value 100_000
          { code: 'TOP2', qty: 500, cost: 100, price: 100 }, // value 50_000
          { code: 'TOP3', qty: 100, cost: 100, price: 100 }, // value 10_000
          { code: 'ACTIVE', qty: 1, cost: 10, price: 10 }, // value 10 · active
        ]
        const originalSearch = window.location.search
        Object.defineProperty(window, 'location', {
          value: { ...window.location, search: '?stock=ACTIVE' },
          writable: true,
        })

        try {
          fetchStockDossierDataState.mockImplementation(async () => asFinMindState(null))
          renderHook(() =>
            usePortfolioDerivedData(
              defaultProps({
                holdings: big,
                holdingDossiers: big.map((h) => ({
                  code: h.code,
                  name: h.code,
                  qty: h.qty,
                  cost: h.cost,
                  price: h.price,
                  freshness: {},
                  finmind: null,
                })),
                helpers: {
                  ...stubHelpers(),
                  buildHoldingDossiers: vi.fn(({ holdings, holdingDossiers }) => {
                    const map = new Map((holdingDossiers || []).map((entry) => [entry.code, entry]))
                    return (holdings || []).map((holding) => ({
                      code: holding.code,
                      name: holding.name,
                      qty: holding.qty,
                      cost: holding.cost,
                      price: holding.price,
                      freshness: {},
                      finmind: map.get(holding.code)?.finmind || null,
                    }))
                  }),
                  normalizeHoldingDossiers: vi.fn((v) => (Array.isArray(v) ? v : [])),
                },
              })
            )
          )

          await act(async () => {
            await vi.advanceTimersByTimeAsync(2600)
          })

          const firstWaveCodes = fetchStockDossierDataState.mock.calls.map(([code]) => code)
          // active + top 3 by value = 4 codes total
          expect(firstWaveCodes.sort()).toEqual(['ACTIVE', 'TOP1', 'TOP2', 'TOP3'])
          // ACTIVE must be the first call (active priority preserved)
          expect(fetchStockDossierDataState.mock.calls[0][0]).toBe('ACTIVE')

          // Deferred wave runs after DEFERRED_ENRICHMENT_DELAY_MS
          await act(async () => {
            await vi.advanceTimersByTimeAsync(DEFERRED_ENRICHMENT_DELAY_MS + 100)
          })
          const allCodes = fetchStockDossierDataState.mock.calls.map(([code]) => code).sort()
          expect(allCodes).toEqual(['A1', 'A2', 'A3', 'ACTIVE', 'TOP1', 'TOP2', 'TOP3'])
        } finally {
          Object.defineProperty(window, 'location', {
            value: { ...window.location, search: originalSearch },
            writable: true,
          })
        }
      } finally {
        vi.useRealTimers()
      }
    })

    it('first wave enriches top-N by value when no active code is set', async () => {
      vi.useFakeTimers()
      try {
        const big = [
          { code: 'TINY', qty: 1, cost: 10, price: 10 },
          { code: 'BIG', qty: 1000, cost: 100, price: 100 },
          { code: 'MID', qty: 100, cost: 100, price: 100 },
          { code: 'SMALL', qty: 10, cost: 100, price: 100 },
          { code: 'EXTRA1', qty: 1, cost: 10, price: 10 },
          { code: 'EXTRA2', qty: 1, cost: 10, price: 10 },
        ]
        fetchStockDossierDataState.mockImplementation(async () => asFinMindState(null))
        renderHook(() =>
          usePortfolioDerivedData(
            defaultProps({
              holdings: big,
              holdingDossiers: big.map((h) => ({
                code: h.code,
                name: h.code,
                qty: h.qty,
                cost: h.cost,
                price: h.price,
                freshness: {},
                finmind: null,
              })),
              helpers: {
                ...stubHelpers(),
                buildHoldingDossiers: vi.fn(({ holdings, holdingDossiers }) => {
                  const map = new Map((holdingDossiers || []).map((entry) => [entry.code, entry]))
                  return (holdings || []).map((holding) => ({
                    code: holding.code,
                    name: holding.name,
                    qty: holding.qty,
                    cost: holding.cost,
                    price: holding.price,
                    freshness: {},
                    finmind: map.get(holding.code)?.finmind || null,
                  }))
                }),
                normalizeHoldingDossiers: vi.fn((v) => (Array.isArray(v) ? v : [])),
              },
            })
          )
        )

        await act(async () => {
          await vi.advanceTimersByTimeAsync(2600)
        })

        const firstWaveCodes = fetchStockDossierDataState.mock.calls.map(([code]) => code).sort()
        // PRIORITY_BACKGROUND_ENRICHMENT_LIMIT = 3 · no active code · top 3 by value
        expect(firstWaveCodes).toEqual(['BIG', 'MID', 'SMALL'])

        await act(async () => {
          await vi.advanceTimersByTimeAsync(DEFERRED_ENRICHMENT_DELAY_MS + 100)
        })
        const allCodes = fetchStockDossierDataState.mock.calls.map(([code]) => code).sort()
        expect(allCodes).toEqual(['BIG', 'EXTRA1', 'EXTRA2', 'MID', 'SMALL', 'TINY'])
      } finally {
        vi.useRealTimers()
      }
    })

    it('does not schedule a deferred wave when all eligible codes fit in the first wave', async () => {
      vi.useFakeTimers()
      try {
        const small = [
          { code: 'A', qty: 10, cost: 100, price: 100 },
          { code: 'B', qty: 10, cost: 100, price: 100 },
        ]
        fetchStockDossierDataState.mockImplementation(async () => asFinMindState(null))
        renderHook(() =>
          usePortfolioDerivedData(
            defaultProps({
              holdings: small,
              holdingDossiers: small.map((h) => ({
                code: h.code,
                name: h.code,
                qty: h.qty,
                cost: h.cost,
                price: h.price,
                freshness: {},
                finmind: null,
              })),
              helpers: {
                ...stubHelpers(),
                buildHoldingDossiers: vi.fn(({ holdings, holdingDossiers }) => {
                  const map = new Map((holdingDossiers || []).map((entry) => [entry.code, entry]))
                  return (holdings || []).map((holding) => ({
                    code: holding.code,
                    name: holding.name,
                    qty: holding.qty,
                    cost: holding.cost,
                    price: holding.price,
                    freshness: {},
                    finmind: map.get(holding.code)?.finmind || null,
                  }))
                }),
                normalizeHoldingDossiers: vi.fn((v) => (Array.isArray(v) ? v : [])),
              },
            })
          )
        )

        await act(async () => {
          await vi.advanceTimersByTimeAsync(2600)
        })
        const firstWave = fetchStockDossierDataState.mock.calls.length
        await act(async () => {
          await vi.advanceTimersByTimeAsync(DEFERRED_ENRICHMENT_DELAY_MS + 100)
        })
        // No deferred wave because all eligible codes were in first wave
        expect(fetchStockDossierDataState.mock.calls.length).toBe(firstWave)
      } finally {
        vi.useRealTimers()
      }
    })

    it('cancels the deferred wave when the effect cleans up before it fires', async () => {
      vi.useFakeTimers()
      try {
        const big = [
          { code: 'A', qty: 1, cost: 10, price: 10 },
          { code: 'B', qty: 1, cost: 10, price: 10 },
          { code: 'TOP1', qty: 1000, cost: 100, price: 100 },
          { code: 'TOP2', qty: 500, cost: 100, price: 100 },
          { code: 'TOP3', qty: 100, cost: 100, price: 100 },
        ]
        fetchStockDossierDataState.mockImplementation(async () => asFinMindState(null))
        const { unmount } = renderHook(() =>
          usePortfolioDerivedData(
            defaultProps({
              holdings: big,
              holdingDossiers: big.map((h) => ({
                code: h.code,
                name: h.code,
                qty: h.qty,
                cost: h.cost,
                price: h.price,
                freshness: {},
                finmind: null,
              })),
              helpers: {
                ...stubHelpers(),
                buildHoldingDossiers: vi.fn(({ holdings, holdingDossiers }) => {
                  const map = new Map((holdingDossiers || []).map((entry) => [entry.code, entry]))
                  return (holdings || []).map((holding) => ({
                    code: holding.code,
                    name: holding.name,
                    qty: holding.qty,
                    cost: holding.cost,
                    price: holding.price,
                    freshness: {},
                    finmind: map.get(holding.code)?.finmind || null,
                  }))
                }),
                normalizeHoldingDossiers: vi.fn((v) => (Array.isArray(v) ? v : [])),
              },
            })
          )
        )

        await act(async () => {
          await vi.advanceTimersByTimeAsync(2600)
        })
        const callCountBeforeUnmount = fetchStockDossierDataState.mock.calls.length
        unmount()
        // Advance past the deferred delay — no new calls should fire because cleanup cancelled the timer
        await act(async () => {
          await vi.advanceTimersByTimeAsync(DEFERRED_ENRICHMENT_DELAY_MS + 100)
        })
        expect(fetchStockDossierDataState.mock.calls.length).toBe(callCountBeforeUnmount)
      } finally {
        vi.useRealTimers()
      }
    })

    it('exports priority limit and deferred delay constants for downstream consumers and tests', () => {
      expect(typeof PRIORITY_BACKGROUND_ENRICHMENT_LIMIT).toBe('number')
      expect(PRIORITY_BACKGROUND_ENRICHMENT_LIMIT).toBeGreaterThan(0)
      expect(typeof DEFERRED_ENRICHMENT_DELAY_MS).toBe('number')
      expect(DEFERRED_ENRICHMENT_DELAY_MS).toBeGreaterThanOrEqual(1000)
    })

    it('clears the deferred-wave clearTimeout handle on unmount (Qwen R5 explicit verify)', async () => {
      vi.useFakeTimers()
      const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
      try {
        const big = [
          { code: 'A', qty: 1, cost: 10, price: 10 },
          { code: 'B', qty: 1, cost: 10, price: 10 },
          { code: 'TOP1', qty: 1000, cost: 100, price: 100 },
          { code: 'TOP2', qty: 500, cost: 100, price: 100 },
          { code: 'TOP3', qty: 100, cost: 100, price: 100 },
        ]
        fetchStockDossierDataState.mockImplementation(async () => asFinMindState(null))
        const { unmount } = renderHook(() =>
          usePortfolioDerivedData(
            defaultProps({
              holdings: big,
              holdingDossiers: big.map((h) => ({
                code: h.code,
                name: h.code,
                qty: h.qty,
                cost: h.cost,
                price: h.price,
                freshness: {},
                finmind: null,
              })),
              helpers: {
                ...stubHelpers(),
                buildHoldingDossiers: vi.fn(({ holdings, holdingDossiers }) => {
                  const map = new Map((holdingDossiers || []).map((entry) => [entry.code, entry]))
                  return (holdings || []).map((holding) => ({
                    code: holding.code,
                    name: holding.name,
                    qty: holding.qty,
                    cost: holding.cost,
                    price: holding.price,
                    freshness: {},
                    finmind: map.get(holding.code)?.finmind || null,
                  }))
                }),
                normalizeHoldingDossiers: vi.fn((v) => (Array.isArray(v) ? v : [])),
              },
            })
          )
        )

        // Let first wave complete + schedule deferred wave
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2600)
        })
        const clearCountBeforeUnmount = clearTimeoutSpy.mock.calls.length
        unmount()
        // Cleanup must call clearTimeout at least once to release the deferred handle
        expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(clearCountBeforeUnmount)
      } finally {
        clearTimeoutSpy.mockRestore()
        vi.useRealTimers()
      }
    })
  })

  it('leaves price-sync presentation to useMarketData, with no disconnected duplicate producer', () => {
    const { result } = renderHook(() => usePortfolioDerivedData(defaultProps()))
    for (const key of ['activePriceSyncAt', 'priceSyncStatusLabel', 'priceSyncStatusTone'])
      expect(result.current).not.toHaveProperty(key)
  })
})

// QD shadow has its own authority; legacy helpers/cache do not certify it.
describe('QD derived shadow envelope', () => {
  it('joins current R2 revision and QP version into the derived output', async () => {
    const { createPortfolioReadingsOwner, composePortfolioReadingsTransport } =
      await import('../../src/hooks/usePortfolioReadingsRuntime.js')
    const { officialFixture } = await import('../fixtures/price-envelope.js')
    const { createPriceAttempt, reconcilePriceEnvelope } =
      await import('../../src/lib/priceEnvelope.js')
    const owner = createPortfolioReadingsOwner()
    owner.edit('me', 'holdings', [{ code: '2330', qty: 2, cost: 100, price: 999 }])
    const proof = officialFixture({ 2330: 110 }).evidence.rows['2330']
    const identity = { requestId: 'qd-derived', generation: 'qd-derived' }
    const priceEvidence = reconcilePriceEnvelope(
      null,
      createPriceAttempt({
        ...identity,
        requestedCodes: ['2330'],
        rows: {
          2330: {
            code: '2330',
            price: 110,
            asOf: '2026-10-07',
            priceKind: 'close',
            source: 'shioaji-raw',
            evidenceVersion: 'v1',
            evidence: proof,
          },
        },
        settledAt: '2026-10-07T22:00:00+08:00',
      }),
      identity
    )
    let clock = { marketDate: '2026-10-07', minutes: 1000 }
    let serverToday = '2026-10-07'
    const input = () =>
      defaultProps({
        portfolioReadings: composePortfolioReadingsTransport(owner.getSnapshot(), {
          priceEvidence,
        }),
        runtimeTaipeiClock: clock,
        marketPriceSync: { serverToday },
      })
    const { result, rerender } = renderHook(() => usePortfolioDerivedData(input()))
    expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
      money: 20,
      percent: 10,
      holdingsRevision: 1,
      asOf: '2026-10-07',
    })
    owner.edit('me', 'holdings', [{ code: '2330', qty: 3, cost: 120, price: 999 }])
    rerender()
    expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
      money: -30,
      holdingsRevision: 2,
    })
    clock = { marketDate: '2026-10-08', minutes: 1000 }
    rerender()
    expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
      money: -30,
      asOf: '2026-10-07',
      targetSession: '2026-10-08',
      fallback: true,
      fallbackLag: 1,
    })
    clock = { marketDate: '2026-10-07', minutes: 1000 }
    serverToday = '2026-10-08'
    rerender()
    expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
      money: -30,
      asOf: '2026-10-07',
      targetSession: '2026-10-08',
      fallback: true,
      fallbackLag: 1,
    })
  })
})

it.each([
  ['2026-10-08', '2026-10-09', 1700],
  ['2026-10-10', '2026-10-09', 1500],
  ['2026-10-09', '2026-10-09', 1500],
  ['2026-10-08', null, 1500],
])(
  'selects aggregate by rateDate existing %s cron %s',
  async (existingDate, cronDate, expected) => {
    fetchCronTargets.mockResolvedValue({
      code: '2330',
      targets: {
        reports: [
          {
            code: '2330',
            firm: 'Cron enrichment witness',
            target: 1800,
            date: '2026-10-09',
            sourceUrl: 'https://example.test/aggregate-witness',
          },
        ],
        aggregate: { medianTarget: 1700, rateDate: cronDate, firmsCount: 7 },
        source: 'cnyes',
      },
    })
    isCronTargetUsable.mockReturnValue(true)
    const { result, unmount } = renderHook(() =>
      usePortfolioDerivedData(
        defaultProps({
          holdings: [{ code: '2330', name: 'Synthetic', qty: 1, cost: 100, price: 100 }],
          watchlist: [],
          holdingDossiers: [
            {
              code: '2330',
              targets: [],
              targetAggregate: { medianTarget: 1500, rateDate: existingDate, firmsCount: 7 },
            },
          ],
        })
      )
    )
    // Observe the async cron row before checking a value already present in initial state.
    await waitFor(() =>
      expect(result.current.dossierByCode.get('2330').targets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ firm: 'Cron enrichment witness', target: 1800 }),
        ])
      )
    )
    expect(result.current.dossierByCode.get('2330').targetAggregate?.medianTarget).toBe(expected)
    unmount()
  }
)

describe('#1478 hook history merge and scope', () => {
  const historyHelpers = () => ({
    ...stubHelpers(),
    buildHoldingDossiers: ({ holdingDossiers }) => holdingDossiers,
  })
  const makeProps = (rows, portfolioId = 'me') =>
    defaultProps({
      activePortfolioId: portfolioId,
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 1000 }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          freshness: { fundamentals: 'stale' },
          finmind: { valuation: rows },
        },
      ],
      helpers: historyHelpers(),
    })
  beforeEach(() => {
    vi.clearAllMocks()
  })
  for (const reason of ['api-timeout', 'quota-exceeded', 'upstream-schema-error']) {
    it(`keeps newer base through real hook enrichment/overlay on ${reason}`, async () => {
      fetchStockDossierDataState.mockResolvedValue(
        asFinMindState(
          { valuation: [] },
          {
            datasets: { valuation: { error: { reason }, degraded: true } },
            error: { reason },
            degraded: true,
          }
        )
      )
      const initial = makeProps([{ date: '2026-10-15', per: 20 }])
      const { result, rerender } = renderHook((props) => usePortfolioDerivedData(props), {
        initialProps: initial,
      })
      await waitFor(() =>
        expect(
          result.current.dossierByCode.get('2330')?.finmind?.datasets?.valuation?.error?.reason
        ).toBe(reason)
      )
      expect(result.current.dossierByCode.get('2330').finmind.valuation).toEqual([
        { date: '2026-10-15', per: 20 },
      ])
      rerender(makeProps([{ date: '2026-10-16', per: 21 }]))
      await waitFor(() =>
        expect(result.current.dossierByCode.get('2330').finmind.valuation).toEqual([
          { date: '2026-10-16', per: 21 },
        ])
      )
      expect(result.current.dossierByCode.get('2330').finmind.datasets.valuation.error.reason).toBe(
        reason
      )
    })
  }
  it('late response for same stock in previous portfolio cannot replace active values or failure', async () => {
    let resolveOld
    fetchStockDossierDataState
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve
          })
      )
      .mockResolvedValue(
        asFinMindState(
          { valuation: [] },
          {
            datasets: { valuation: { error: { reason: 'api-timeout' }, degraded: true } },
            error: { reason: 'api-timeout' },
            degraded: true,
          }
        )
      )
    const { result, rerender } = renderHook((props) => usePortfolioDerivedData(props), {
      initialProps: makeProps([{ date: '2026-10-15', per: 20 }]),
    })
    await waitFor(() => expect(resolveOld).toBeTypeOf('function'))
    rerender(makeProps([{ date: '2026-10-16', per: 21 }], 'jlc'))
    await waitFor(() =>
      expect(
        result.current.dossierByCode.get('2330')?.finmind?.datasets?.valuation?.error?.reason
      ).toBe('api-timeout')
    )
    await act(async () =>
      resolveOld(asFinMindState({ valuation: [{ date: '2026-10-17', per: 999 }] }))
    )
    expect(result.current.dossierByCode.get('2330').finmind.valuation).toEqual([
      { date: '2026-10-16', per: 21 },
    ])
    expect(result.current.dossierByCode.get('2330').finmind.datasets.valuation.error.reason).toBe(
      'api-timeout'
    )
  })
})

it('#1478 enrichment protects derived quarterly EPS before the overlay can repair raw rows', async () => {
  vi.clearAllMocks()
  fetchStockDossierDataState.mockResolvedValue(
    asFinMindState(
      { financials: [] },
      {
        datasets: { financials: { error: { reason: 'api-timeout' }, degraded: true } },
        error: { reason: 'api-timeout' },
        degraded: true,
      }
    )
  )
  const props = defaultProps({
    holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 1000 }],
    holdingDossiers: [
      {
        code: '2330',
        name: '台積電',
        finmind: { financials: [{ date: '2026-06-30', EPS: 3, Revenue: 100, GrossProfit: 40 }] },
        fundamentals: null,
        freshness: {},
      },
    ],
    helpers: { ...stubHelpers(), buildHoldingDossiers: ({ holdingDossiers }) => holdingDossiers },
  })
  const { result } = renderHook(() => usePortfolioDerivedData(props))
  await waitFor(() =>
    expect(result.current.dossierByCode.get('2330')?.fundamentals?.quarterly?.eps).toBe(3)
  )
  expect(result.current.dossierByCode.get('2330').finmind.financials[0].EPS).toBe(3)
})

describe('C-fix-14 item 1: event counts and exact code matching', () => {
  it('excludes pending revenue events and news from attention/pending counts and matches full stock codes', () => {
    const profitableHoldings = [
      { code: '9901', name: '甲股', qty: 1000, cost: 100, price: 110, type: '股票' },
      { code: '9902', name: '乙股', qty: 1000, cost: 50, price: 55, type: '股票' },
      { code: '9903', name: '丙股', qty: 1000, cost: 20, price: 22, type: '股票' },
    ]
    const revenueProps = defaultProps({
      holdings: profitableHoldings,
      newsEvents: [
        {
          id: 'rev-2027-01-11',
          status: 'pending',
          recordType: 'event',
          eventType: 'earnings',
          source: 'auto-calendar',
          pred: 'neutral',
          date: '2027-01-11',
          stocks: ['甲股 9901', '乙股 9902', '丙股 9903'],
        },
      ],
    })
    const { result: revResult } = renderHook(() => usePortfolioDerivedData(revenueProps))
    expect(revResult.current.attentionCount).toBe(0)
    expect(revResult.current.pendingCount).toBe(0)

    const newsOnlyProps = defaultProps({
      holdings: profitableHoldings,
      watchlist: [{ code: '1234', name: '觀察甲', entryPrice: 100, currentPrice: 105 }],
      newsEvents: [
        { id: 'n1', status: 'pending', recordType: 'news', date: '2026-04-04', stocks: ['9901'] },
        { id: 'n2', status: 'pending', recordType: 'news', date: '2026-04-04', stocks: ['9902'] },
        { id: 'n3', status: 'pending', recordType: 'news', date: '2026-04-04', stocks: ['1234'] },
        { id: 'n4', status: 'pending', recordType: 'news', date: '2026-04-05', stocks: ['9903'] },
        { id: 'n5', status: 'pending', recordType: 'news', date: '2026-04-06', stocks: ['1234'] },
        {
          id: 'warrant-evt',
          status: 'tracking',
          recordType: 'event',
          date: '2026-04-04',
          stocks: ['權證 031234'],
        },
      ],
    })
    const { result: newsResult } = renderHook(() => usePortfolioDerivedData(newsOnlyProps))
    expect(newsResult.current.pendingCount).toBe(0)
    expect(newsResult.current.attentionCount).toBe(0)
    expect(newsResult.current.watchlistRows[0].relatedEvents).toEqual([])
    expect(newsResult.current.watchlistRows[0].trackingCount).toBe(0)
    expect(newsResult.current.watchlistRows[0].pendingCount).toBe(0)
  })
})

it('D4: expires 10:00 intraday quotes at 20:00 using POST_CLOSE_SYNC_MINUTES (815), never stuck as intraday 4/4', () => {
  const holdings = [
    { code: '2330', name: '台積電', qty: 1000, cost: 500, price: 980 },
    { code: '2317', name: '鴻海', qty: 1000, cost: 180, price: 205 },
    { code: '2454', name: '聯發科', qty: 1000, cost: 900, price: 1010 },
    { code: '9901', name: '示範乙', qty: 1000, cost: 100, price: 105 },
  ]
  const quote = (price, yesterday) => ({
    price,
    yesterday,
    change: price - yesterday,
    asOf: '2026-12-29',
    fetchedAt: '2026-12-29T10:00:00+08:00',
    source: 'twse',
  })
  const props = defaultProps({
    holdings,
    marketPriceCache: {
      marketDate: '2026-12-29',
      syncedAt: '2026-12-29T10:00:00+08:00',
      prices: {
        2330: quote(980, 960),
        2317: quote(205, 200),
        2454: quote(1010, 1000),
        9901: quote(105, 100),
      },
    },
    runtimeTaipeiClock: { marketDate: '2026-12-29', minutes: 1200, isWeekend: false },
  })
  const { result } = renderHook(() => usePortfolioDerivedData(props))
  expect(result.current.totalVal).toBeNull()
  expect(result.current.missingPriceCount).toBe(4)
})

it('labels intraday watchlist quotes as intraday before close and expires them after close', () => {
  const watchlist = [{ code: '9901', name: '盤中觀察股', entryPrice: 110, currentPrice: 0 }]
  const intradayCache = {
    marketDate: '2026-12-29',
    syncedAt: '2026-12-29T10:00:00+08:00',
    prices: {
      9901: {
        price: 113.4,
        yesterday: 110,
        change: 3.4,
        asOf: '2026-12-29',
        fetchedAt: '2026-12-29T10:00:00+08:00',
        source: 'twse',
      },
    },
  }
  const closeCache = {
    marketDate: '2026-12-29',
    syncedAt: '2026-12-29T14:00:00+08:00',
    prices: {
      9901: {
        price: 115,
        yesterday: 110,
        change: 5,
        asOf: '2026-12-29',
        fetchedAt: '2026-12-29T14:00:00+08:00',
        source: 'twse',
      },
    },
  }

  const intraday = renderHook(() =>
    usePortfolioDerivedData(
      defaultProps({
        watchlist,
        marketPriceCache: intradayCache,
        runtimeTaipeiClock: { marketDate: '2026-12-29', minutes: 600, isWeekend: false },
      })
    )
  )
  expect(intraday.result.current.W[0]).toMatchObject({
    currentPrice: 113.4,
    asOf: '2026-12-29',
    priceSource: 'intraday',
    isIntraday: true,
  })

  const expired = renderHook(() =>
    usePortfolioDerivedData(
      defaultProps({
        watchlist,
        marketPriceCache: intradayCache,
        runtimeTaipeiClock: { marketDate: '2026-12-29', minutes: 840, isWeekend: false },
      })
    )
  )
  expect(expired.result.current.W[0]).toMatchObject({
    currentPrice: 0,
    priceSource: 'missing',
    isIntraday: false,
  })

  const closed = renderHook(() =>
    usePortfolioDerivedData(
      defaultProps({
        watchlist,
        marketPriceCache: closeCache,
        runtimeTaipeiClock: { marketDate: '2026-12-29', minutes: 840, isWeekend: false },
      })
    )
  )
  expect(closed.result.current.W[0]).toMatchObject({
    currentPrice: 115,
    asOf: '2026-12-29',
    priceSource: 'market',
    isIntraday: false,
  })
})

describe('wave-1 wiring: runtimeTaipeiClock threads valuationClock into totals, overview, and headline envelope', () => {
  it('switches intraday valuation across 10:00 vs 13:35 using runtimeTaipeiClock even when system Date is after close', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T14:00:00+08:00'))
    const holdings = [{ code: '9901', name: '測試甲', qty: 100, cost: 90, price: 100 }]
    const marketPriceCache = {
      marketDate: '2026-12-29',
      syncedAt: '2026-12-29T14:00:00+08:00',
      prices: {
        9901: {
          price: 104,
          change: 2,
          asOf: '2026-12-29',
          fetchedAt: '2026-12-29T10:00:00+08:00',
        },
      },
    }
    const marketPriceSync = { marketDate: '2026-12-29', serverToday: '2026-12-30' }
    const portfolioReadings = {
      activePortfolioId: 'me',
      byPortfolio: {
        me: {
          portfolioId: 'me',
          revision: 1,
          effectiveHoldings: holdings,
          fields: {
            holdings: {
              selected: { status: 'confirmed', portfolioId: 'me', dataVersion: 1, value: holdings },
            },
          },
        },
      },
    }
    const makeProps = (runtimeTaipeiClock) =>
      defaultProps({
        holdings,
        watchlist: [],
        marketPriceCache,
        marketPriceSync,
        portfolioReadings,
        portfolioSummaries: [{ id: 'me', name: '測試投組' }],
        runtimeTaipeiClock,
      })

    const { result, rerender } = renderHook((props) => usePortfolioDerivedData(props), {
      initialProps: makeProps({ marketDate: '2026-12-29', minutes: 600, isWeekend: false }),
    })

    expect(result.current.totalVal).toBe(10400)
    expect(result.current.todayTotalPnl).toBe(200)
    expect(result.current.overviewPortfolios[0]?.isIntraday).toBe(true)
    expect(result.current.portfolioHeadlineEnvelope?.isIntraday).toBe(true)

    rerender(makeProps({ marketDate: '2026-12-29', minutes: 815, isWeekend: false }))

    expect(result.current.totalVal).toBeNull()
    expect(result.current.todayTotalPnl).toBeNull()
    expect(result.current.overviewPortfolios[0]?.isIntraday).toBe(false)
    expect(result.current.portfolioHeadlineEnvelope?.isIntraday).toBeFalsy()
  })

  it('Item 8: excludes expired statistic-only dossiers from dataRefreshRows', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-30T04:00:00Z'))
    try {
      const url =
        'https://marketinfo.api.cnyes.com/mi/api/v1/financialIndicator/targetPrice/TWS:9901:STOCK'
      const { result } = renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [
              { code: '9901', name: '測試股', type: '股票', qty: 100, cost: 90, price: 100 },
            ],
            watchlist: [],
            holdingDossiers: [
              {
                code: '9901',
                name: '測試股',
                type: '股票',
                targets: [],
                targetAggregate: {
                  medianTarget: 130,
                  meanTarget: 120,
                  min: 100,
                  max: 160,
                  firmsCount: 6,
                  numEst: 6,
                  rateDate: '2024-11-08',
                  sourceUrl: url,
                  provenance: {
                    evidenceKind: 'verified-statistic',
                    ingestionChannel: 'cnyes',
                    sampleScope: '鉅亨網彙整的機構目標價',
                    binding: {
                      code: '9901',
                      source: url,
                      asOf: '2024-11-08',
                      value: 120,
                      sampleCount: 6,
                    },
                  },
                },
                stockMeta: { industry: '半導體', strategy: '成長' },
                fundamentals: { updatedAt: '2026-12-30T04:00:00Z' },
                freshness: { fundamentals: 'fresh' },
              },
            ],
          })
        )
      )
      expect(result.current.dataRefreshRows).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  describe('PD-96 B1: overviewDuplicateHoldings qty boundary via portfolioReadings.byPortfolio', () => {
    function buildPortfolioReading(portfolioId, holdings) {
      return {
        portfolioId,
        revision: 1,
        effectiveHoldings: holdings,
        fields: {
          holdings: {
            selected: { status: 'confirmed', portfolioId, dataVersion: 1, value: holdings },
          },
          newsEvents: {
            selected: { status: 'confirmed', portfolioId, dataVersion: 1, value: [] },
          },
          portfolioNotes: {
            selected: { status: 'confirmed', portfolioId, dataVersion: 1, value: {} },
          },
        },
      }
    }

    function buildTwoPortfolioOverview(
      meHolding,
      otherHolding = { code: '2330', name: '台積電', qty: 500, cost: 920, price: 1000 }
    ) {
      const helpers = stubHelpers()
      // Use the real applyMarketQuotesToHoldings so missing `qty` exercises the real normalization path.
      helpers.applyMarketQuotesToHoldings = applyMarketQuotesToHoldings
      helpers.getTaipeiClock = vi.fn(() => ({
        marketDate: '2026-12-24',
        minutes: 900,
        isWeekend: false,
      }))
      const portfolioReadings = {
        activePortfolioId: 'me',
        byPortfolio: {
          me: buildPortfolioReading('me', [meHolding]),
          second: buildPortfolioReading('second', [otherHolding]),
        },
      }
      return renderHook(() =>
        usePortfolioDerivedData(
          defaultProps({
            holdings: [meHolding],
            activePortfolioId: 'me',
            viewMode: 'overview',
            portfolioReadings,
            marketPriceCache: {
              marketDate: '2026-12-24',
              prices: {
                2330: { price: 1000, change: 10, asOf: '2026-12-24' },
              },
            },
            marketPriceSync: { marketDate: '2026-12-24', serverToday: '2026-12-24' },
            portfolioSummaries: [
              { id: 'me', name: '甲組合' },
              { id: 'second', name: '乙組合' },
            ],
            helpers,
          })
        )
      )
    }

    it.each([
      ['missing qty field', undefined, false],
      ['null qty', null, true],
      ['empty string qty', '', true],
      ['em-dash qty', '—', true],
    ])(
      'passes null qty to DuplicateHoldings, renders 股數讀不到, and discloses omitted count for %s',
      (_label, rawQty, hasQtyField) => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-12-24T07:00:00Z'))
        try {
          const meHolding = {
            code: '2330',
            name: '台積電',
            cost: 900,
            price: 1000,
            ...(hasQtyField ? { qty: rawQty } : {}),
          }
          const { result } = buildTwoPortfolioOverview(meHolding)
          const dup = result.current.overviewDuplicateHoldings.find((item) => item.code === '2330')
          expect(dup).toBeDefined()
          expect(dup.invalidQtyCount).toBe(1)
          expect(dup.totalValue).toBe(500000)
          const meLeg = dup.portfolios.find((p) => p.id === 'me')
          expect(meLeg.qty).toBeNull()
          expect(meLeg.value).toBeNull()

          const { container, unmount } = render(
            h(DuplicateHoldings, { holdings: result.current.overviewDuplicateHoldings })
          )
          expect(container.textContent).toContain('甲組合 · 股數讀不到 · —')
          expect(container.textContent).not.toContain('甲組合 · 0 股')
          expect(container.textContent).toContain('合計已知市值 500,000（1 檔股數讀不到未計入）')
          unmount()
        } finally {
          vi.useRealTimers()
        }
      }
    )

    it('sets duplicate group totalValue to null and renders 合計市值 — when all legs have unreadable qty', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-24T07:00:00Z'))
      try {
        const { result } = buildTwoPortfolioOverview(
          { code: '2330', name: '台積電', cost: 900, price: 1000 },
          { code: '2330', name: '台積電', qty: '—', cost: 920, price: 1000 }
        )
        const dup = result.current.overviewDuplicateHoldings.find((item) => item.code === '2330')
        expect(dup).toBeDefined()
        expect(dup.totalValue).toBeNull()
        expect(dup.invalidQtyCount).toBe(2)

        const { container, unmount } = render(
          h(DuplicateHoldings, { holdings: result.current.overviewDuplicateHoldings })
        )
        expect(container.textContent).toContain('合計市值 —')
        expect(container.textContent).not.toContain('合計市值 0')
        unmount()
      } finally {
        vi.useRealTimers()
      }
    })

    it('handles numeric code, whitespace-padded code, and same-portfolio duplicate-code rows independently (PD-96 M1)', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-24T07:00:00Z'))
      try {
        for (const rawCode of [2330, ' 2330 ']) {
          const { result } = buildTwoPortfolioOverview({
            code: rawCode,
            name: '台積電',
            cost: 900,
            price: 1000,
          })
          const dup = result.current.overviewDuplicateHoldings.find((item) => item.code === '2330')
          expect(dup).toBeDefined()
          expect(dup.invalidQtyCount).toBe(1)
          expect(dup.totalValue).toBe(500000)
          expect(dup.portfolios.find((p) => p.id === 'me')?.qty).toBeNull()
        }

        // Same portfolio holds two rows for 2330: row 0 missing qty, row 1 valid 200 shares.
        // Row 1 MUST still be counted (200*1000 + 500*1000 = 700,000) with invalidQtyCount === 1.
        const helpers = stubHelpers()
        helpers.applyMarketQuotesToHoldings = applyMarketQuotesToHoldings
        helpers.getTaipeiClock = vi.fn(() => ({
          marketDate: '2026-12-24',
          minutes: 900,
          isWeekend: false,
        }))
        const twoRowMe = [
          { code: ' 2330 ', name: '台積電', cost: 900, price: 1000 },
          { code: '2330', name: '台積電', qty: 200, cost: 910, price: 1000 },
        ]
        const other = [{ code: '2330', name: '台積電', qty: 500, cost: 920, price: 1000 }]
        const { result } = renderHook(() =>
          usePortfolioDerivedData(
            defaultProps({
              holdings: twoRowMe,
              activePortfolioId: 'me',
              viewMode: 'overview',
              portfolioReadings: {
                activePortfolioId: 'me',
                byPortfolio: {
                  me: buildPortfolioReading('me', twoRowMe),
                  second: buildPortfolioReading('second', other),
                },
              },
              marketPriceCache: {
                marketDate: '2026-12-24',
                prices: { 2330: { price: 1000, change: 10, asOf: '2026-12-24' } },
              },
              marketPriceSync: { marketDate: '2026-12-24', serverToday: '2026-12-24' },
              portfolioSummaries: [
                { id: 'me', name: '甲組合' },
                { id: 'second', name: '乙組合' },
              ],
              helpers,
            })
          )
        )
        const dup = result.current.overviewDuplicateHoldings.find((item) => item.code === '2330')
        expect(dup).toBeDefined()
        expect(dup.invalidQtyCount).toBe(1)
        expect(dup.totalValue).toBe(700000)
        const meLegs = dup.portfolios.filter((p) => p.id === 'me')
        expect(meLegs.map((leg) => leg.qty)).toEqual([null, 200])

        const view = render(
          h(DuplicateHoldings, { holdings: result.current.overviewDuplicateHoldings })
        )
        expect(view.container.textContent).toContain('甲組合 · 股數讀不到 · —')
        expect(view.container.textContent).toContain('甲組合 · 200 股')
        expect(view.container.textContent).toContain('合計已知市值 700,000（1 檔股數讀不到未計入）')
        view.unmount()
      } finally {
        vi.useRealTimers()
      }
    })

    it('parses formatted qty "1,080" as 1080（原本就對、不能弄壞）', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-24T07:00:00Z'))
      try {
        const formattedHook = buildTwoPortfolioOverview({
          code: '2330',
          name: '台積電',
          qty: '1,080',
          cost: 900,
          price: 1000,
        })
        const formattedDup = formattedHook.result.current.overviewDuplicateHoldings.find(
          (item) => item.code === '2330'
        )
        expect(formattedDup.portfolios.find((p) => p.id === 'me').qty).toBe(1080)
        const formattedView = render(
          h(DuplicateHoldings, { holdings: formattedHook.result.current.overviewDuplicateHoldings })
        )
        expect(formattedView.container.textContent).toContain('甲組合 · 1,080 股')
        expect(formattedView.container.textContent).toContain('乙組合 · 500 股')
        expect(formattedView.container.textContent).toContain('合計市值 1,580,000')
        formattedView.unmount()
      } finally {
        vi.useRealTimers()
      }
    })

    it('preserves genuine 0 as 0 股（原本就對、不能弄壞）', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-24T07:00:00Z'))
      try {
        const zeroHook = buildTwoPortfolioOverview({
          code: '2330',
          name: '台積電',
          qty: 0,
          cost: 900,
          price: 1000,
        })
        const zeroDup = zeroHook.result.current.overviewDuplicateHoldings.find(
          (item) => item.code === '2330'
        )
        expect(zeroDup.portfolios.find((p) => p.id === 'me').qty).toBe(0)
        expect(zeroDup.invalidQtyCount).toBe(0)
        const zeroView = render(
          h(DuplicateHoldings, { holdings: zeroHook.result.current.overviewDuplicateHoldings })
        )
        expect(zeroView.container.textContent).toContain('甲組合 · 0 股')
        zeroView.unmount()
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
