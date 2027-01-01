// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePortfolioDerivedData } from '../../src/hooks/usePortfolioDerivedData.js'
import {
  aggregateOverviewTotals,
  buildPortfolioHeadlineDisplay,
  headlineTargetSession,
} from '../../src/lib/portfolioHeadlineEnvelope.js'
import { createPriceAttempt, reconcilePriceEnvelope } from '../../src/lib/priceEnvelope.js'
import {
  composePortfolioReadingsTransport,
  createPortfolioEventOutcome,
  createPortfolioReadingsOwner,
} from '../../src/hooks/usePortfolioReadingsRuntime.js'
import { officialFixture } from '../fixtures/price-envelope.js'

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

function buildPriceEvidence(prices, date, id = `q-${date}`) {
  const fixture = officialFixture(prices, date)
  const identity = { requestId: id, generation: id }
  const rows = Object.fromEntries(
    Object.entries(prices).map(([code, price]) => [
      code,
      {
        code,
        price,
        asOf: date,
        source: 'shioaji-raw',
        priceKind: 'close',
        evidenceVersion: 'v1',
        evidence: fixture.evidence.rows[code],
      },
    ])
  )
  return reconcilePriceEnvelope(
    null,
    createPriceAttempt({
      ...identity,
      requestedCodes: Object.keys(prices),
      rows,
      settledAt: `${date}T22:00:00+08:00`,
    }),
    identity
  )
}

function buildDerivedProps(overrides = {}) {
  return {
    holdings: [],
    watchlist: [],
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
    portfolioSummaries: [
      { id: 'me', name: '我' },
      { id: 'alt', name: '乙組' },
    ],
    viewMode: 'overview',
    portfolioNotes: {},
    helpers: {
      normalizeHoldingDossiers: (v) => (Array.isArray(v) ? v : []),
      buildHoldingDossiers: () => [],
      getHoldingMarketValue: (item) => (item?.price || 0) * (item?.qty || 0),
      getHoldingCostBasis: (item) => (item?.cost || 0) * (item?.qty || 0),
      getHoldingUnrealizedPnl: (item) =>
        ((item?.price || 0) - (item?.cost || 0)) * (item?.qty || 0),
      getHoldingReturnPct: () => null,
      applyMarketQuotesToHoldings: (rows) => rows || [],
      clonePortfolioNotes: () => ({ riskProfile: '', preferences: '', customNotes: '' }),
      normalizeNewsEvents: (v) => (Array.isArray(v) ? v : []),
      getEventStockCodes: () => [],
      isClosedEvent: () => false,
      readStorageValue: () => null,
      pfKey: (pid, suffix) => `pf-${pid}-${suffix}`,
      getTaipeiClock: () => ({ marketDate: '2026-01-05', minutes: 900, isWeekend: false }),
      parseTaipeiDate: () => new Date('2026-01-05T07:00:00Z'),
      toSlashDate: () => '2026/01/05',
      formatDateToStorageKey: () => '2026-01-05',
    },
    constants: {
      OWNER_PORTFOLIO_ID: 'me',
      PORTFOLIO_VIEW_MODE: 'portfolio',
      OVERVIEW_VIEW_MODE: 'overview',
      STOCK_META: {},
      DEFAULT_FUNDAMENTALS: {},
      HOLDING_DOSSIERS_KEY: 'dossiers',
      PORTFOLIO_ALIAS_TO_SUFFIX: { holdings: 'holdings-v2', newsEvents: 'events-v1' },
      POST_CLOSE_SYNC_MINUTES: 815,
    },
    ...overrides,
  }
}

function buildOwnerReadings(holdingsByPortfolio, priceEvidence) {
  const owner = createPortfolioReadingsOwner()
  for (const [pid, rows] of Object.entries(holdingsByPortfolio)) {
    const token = owner.begin(pid, ['holdings'], { foreground: pid === 'me' })
    owner.settle(token, {
      holdings: createPortfolioEventOutcome(pid, 'holdings', rows, 'test'),
    })
  }
  return composePortfolioReadingsTransport(owner.getSnapshot(), { priceEvidence })
}

describe('D1 overview canonical aggregation (single source in portfolioHeadlineEnvelope)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('same quote day: overviewTotalPnl and headlineEnvelope agree exactly', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-05T15:00:00+08:00'))
    const readings = buildOwnerReadings(
      {
        me: [{ code: '2330', name: '台積電', qty: 2, cost: 100, price: 110 }],
        alt: [{ code: '2317', name: '鴻海', qty: 1, cost: 50, price: 65 }],
      },
      buildPriceEvidence({ 2330: 110, 2317: 65 }, '2026-01-05')
    )
    const { result } = renderHook(() =>
      usePortfolioDerivedData(
        buildDerivedProps({
          portfolioReadings: readings,
          marketPriceCache: {
            marketDate: '2026-01-05',
            syncedAt: '2026-01-05T14:00:00+08:00',
            prices: {
              2330: { price: 110, asOf: '2026-01-05', fetchedAt: '2026-01-05T14:00:00+08:00' },
              2317: { price: 65, asOf: '2026-01-05', fetchedAt: '2026-01-05T14:00:00+08:00' },
            },
          },
          marketPriceSync: {
            marketDate: '2026-01-05',
            status: 'success',
            serverToday: '2026-01-05',
          },
        })
      )
    )

    // me: (110-100)*2 = +20 on cost 200; alt: (65-50)*1 = +15 on cost 50 -> total +35, +14%
    expect(result.current.overviewTotalValue).toBe(285)
    expect(result.current.overviewTotalPnl).toBe(35)
    expect(result.current.overviewPnlReason).toBeNull()
    expect(result.current.overviewQuoteDates).toEqual([])
    expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
      scope: 'overview',
      state: 'available',
      money: 35,
      percent: expect.closeTo(14, 10),
      asOf: '2026-01-05',
      quoteDates: ['2026-01-05'],
    })
    // Dead unused fields are removed.
    expect('overviewRetPct' in result.current).toBe(false)
    expect('displayedRetPct' in result.current).toBe(false)
    expect('displayedTotalPnl' in result.current).toBe(false)
  })

  it('different quote dates (1/2 vs 1/5): refuses to sum overviewTotalPnl and headlineEnvelope, preserving real dates', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-05T15:00:00+08:00'))
    const evidenceJan2 = buildPriceEvidence({ 2317: 65 }, '2026-01-02')
    const evidenceJan5 = buildPriceEvidence({ 2330: 110 }, '2026-01-05')
    const mixedEvidence = {
      ...evidenceJan5,
      lastComplete: evidenceJan2.lastComplete,
    }
    const readings = buildOwnerReadings(
      {
        me: [{ code: '2330', name: '台積電', qty: 2, cost: 100, price: 110 }],
        alt: [{ code: '2317', name: '鴻海', qty: 1, cost: 50, price: 65 }],
      },
      mixedEvidence
    )
    const { result } = renderHook(() =>
      usePortfolioDerivedData(
        buildDerivedProps({
          portfolioReadings: readings,
          marketPriceCache: {
            marketDate: '2026-01-05',
            syncedAt: '2026-01-05T14:00:00+08:00',
            prices: {
              2330: { price: 110, asOf: '2026-01-05', fetchedAt: '2026-01-05T14:00:00+08:00' },
            },
          },
          marketPriceSync: {
            marketDate: '2026-01-05',
            status: 'partial',
            serverToday: '2026-01-05',
          },
        })
      )
    )

    expect(result.current.overviewTotalPnl).toBeNull()
    expect(result.current.overviewPnlReason).toBe('different-dates')
    expect(result.current.overviewQuoteDates).toEqual(['2026-01-02', '2026-01-05'])
    expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
      scope: 'overview',
      state: 'different-dates',
      money: null,
      percent: null,
      asOf: null,
      quoteDates: ['2026-01-02', '2026-01-05'],
      moneyCoverage: { complete: false, reason: 'different-dates' },
      percentCoverage: { complete: false, reason: 'different-dates' },
    })
  })

  it('one portfolio empty: ignores empty portfolio and returns the other portfolio totals', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-05T15:00:00+08:00'))
    const readings = buildOwnerReadings(
      {
        me: [{ code: '2330', name: '台積電', qty: 2, cost: 100, price: 110 }],
        alt: [],
      },
      buildPriceEvidence({ 2330: 110 }, '2026-01-05')
    )
    const { result } = renderHook(() =>
      usePortfolioDerivedData(
        buildDerivedProps({
          portfolioReadings: readings,
          marketPriceCache: {
            marketDate: '2026-01-05',
            syncedAt: '2026-01-05T14:00:00+08:00',
            prices: {
              2330: { price: 110, asOf: '2026-01-05', fetchedAt: '2026-01-05T14:00:00+08:00' },
            },
          },
          marketPriceSync: {
            marketDate: '2026-01-05',
            status: 'success',
            serverToday: '2026-01-05',
          },
        })
      )
    )

    expect(result.current.overviewTotalPnl).toBe(20)
    expect(result.current.overviewPnlReason).toBeNull()
    expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
      state: 'available',
      money: 20,
      percent: 10,
      asOf: '2026-01-05',
    })
  })

  it('one portfolio completely unquoted: sums quoted portfolio and counts unquoted holdings in coverage', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-05T15:00:00+08:00'))
    const readings = buildOwnerReadings(
      {
        me: [{ code: '2330', name: '台積電', qty: 2, cost: 100, price: 110 }],
        alt: [{ code: '2317', name: '鴻海', qty: 1, cost: 50, price: null }],
      },
      null
    )
    const { result } = renderHook(() =>
      usePortfolioDerivedData(
        buildDerivedProps({
          portfolioReadings: readings,
          marketPriceCache: {
            marketDate: '2026-01-05',
            syncedAt: '2026-01-05T14:00:00+08:00',
            prices: {
              2330: { price: 110, asOf: '2026-01-05', fetchedAt: '2026-01-05T14:00:00+08:00' },
            },
          },
          marketPriceSync: {
            marketDate: '2026-01-05',
            status: 'partial',
            serverToday: '2026-01-05',
          },
        })
      )
    )

    expect(result.current.overviewTotalPnl).toBe(20)
    expect(result.current.overviewPnlReason).toBeNull()
    expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
      state: 'available',
      money: 20,
      percent: 10,
      asOf: '2026-01-05',
      quoteCoverage: { quotedCount: 1, quotableCount: 2 },
    })
  })

  it('all portfolios unquoted: overviewTotalPnl and headlineEnvelope are both null', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-05T15:00:00+08:00'))
    const readings = buildOwnerReadings(
      {
        me: [{ code: '2330', name: '台積電', qty: 2, cost: 100, price: null }],
        alt: [{ code: '2317', name: '鴻海', qty: 1, cost: 50, price: null }],
      },
      null
    )
    const { result } = renderHook(() =>
      usePortfolioDerivedData(
        buildDerivedProps({
          portfolioReadings: readings,
          marketPriceCache: {
            marketDate: '2026-01-05',
            syncedAt: '2026-01-05T14:00:00+08:00',
            prices: {},
          },
          marketPriceSync: {
            marketDate: '2026-01-05',
            status: 'partial',
            serverToday: '2026-01-05',
          },
        })
      )
    )

    expect(result.current.overviewTotalPnl).toBeNull()
    expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
      state: 'incomplete',
      money: null,
      percent: null,
      asOf: null,
    })
  })

  it('weekend (Saturday 2026-01-03): resolves to Friday 2026-01-02 close and never fabricates Saturday date', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-03T10:00:00+08:00'))
    const targetSession = headlineTargetSession(
      { marketDate: '2026-01-03', minutes: 600 },
      null,
      815
    )
    expect(targetSession).toBe('2026-01-02')

    const readings = buildOwnerReadings(
      {
        me: [{ code: '2330', name: '台積電', qty: 2, cost: 100, price: 110 }],
        alt: [{ code: '2317', name: '鴻海', qty: 1, cost: 50, price: 65 }],
      },
      buildPriceEvidence({ 2330: 110, 2317: 65 }, '2026-01-02')
    )
    const display = buildPortfolioHeadlineDisplay({
      readings,
      activePortfolioId: 'me',
      portfolioIds: ['me', 'alt'],
      overview: true,
      marketPriceCache: {
        marketDate: '2026-01-02',
        syncedAt: '2026-01-02T14:00:00+08:00',
        prices: {
          2330: { price: 110, asOf: '2026-01-02', fetchedAt: '2026-01-02T14:00:00+08:00' },
          2317: { price: 65, asOf: '2026-01-02', fetchedAt: '2026-01-02T14:00:00+08:00' },
        },
      },
      marketPriceSync: { marketDate: '2026-01-02', status: 'success' },
      targetSession,
    })

    expect(display).toMatchObject({
      state: 'available',
      money: 35,
      percent: expect.closeTo(14, 10),
      asOf: '2026-01-02',
      fallback: false,
      quoteDates: ['2026-01-02'],
    })

    // Pure helper directly tested for weekend-date mismatch (2025-12-31 vs 2026-01-02):
    const mismatched = aggregateOverviewTotals([
      {
        quoteDay: '2026-01-02',
        money: 20,
        costBasis: 200,
        costedPnl: 20,
        moneyComplete: true,
        percentComplete: true,
      },
      {
        quoteDay: '2025-12-31',
        money: 15,
        costBasis: 50,
        costedPnl: 15,
        moneyComplete: true,
        percentComplete: true,
      },
    ])
    expect(mismatched).toMatchObject({
      sameDay: false,
      differentDates: true,
      quoteDates: ['2025-12-31', '2026-01-02'],
      money: null,
      percent: null,
      moneyReason: 'different-dates',
      percentReason: 'different-dates',
    })
  })

  it('M1: sold-out qty=0 portfolio is never treated as a second date; headline and summary agree (+20 / +10% / 220)', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-05T15:00:00+08:00'))
    const readings = buildOwnerReadings(
      {
        me: [{ code: '2330', name: '台積電', qty: 2, cost: 100, price: 110 }],
        alt: [{ code: '2317', name: '鴻海', qty: 0, cost: 50, price: 65 }],
      },
      null
    )
    const { result } = renderHook(() =>
      usePortfolioDerivedData(
        buildDerivedProps({
          portfolioReadings: readings,
          marketPriceCache: {
            marketDate: '2026-01-05',
            syncedAt: '2026-01-05T14:00:00+08:00',
            prices: {
              2330: { price: 110, asOf: '2026-01-05', fetchedAt: '2026-01-05T14:00:00+08:00' },
              2317: { price: 65, asOf: '2026-01-05', fetchedAt: '2026-01-05T14:00:00+08:00' },
            },
          },
          marketPriceSync: {
            marketDate: '2026-01-05',
            status: 'success',
            serverToday: '2026-01-05',
          },
        })
      )
    )

    expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
      scope: 'overview',
      state: 'available',
      money: 20,
      percent: 10,
      asOf: '2026-01-05',
    })
    expect(result.current.overviewTotalValue).toBe(220)
    expect(result.current.overviewTotalPnl).toBe(20)
    expect(result.current.overviewPnlReason).toBeNull()
    expect(result.current.overviewQuoteDates).toEqual([])

    // Direct check: a null quoteDay never counts as a second date in aggregateOverviewTotals.
    const withNullDate = aggregateOverviewTotals([
      {
        quoteDay: '2026-01-05',
        money: 20,
        costBasis: 200,
        costedPnl: 20,
        moneyComplete: true,
        percentComplete: true,
      },
      {
        quoteDay: null,
        money: 0,
        costBasis: 0,
        costedPnl: 0,
        moneyComplete: true,
        percentComplete: true,
      },
    ])
    expect(withNullDate.differentDates).toBe(false)
    expect(withNullDate.quoteDates).toEqual(['2026-01-05'])
  })

  it('m1: same-day verified fallback priceEvidence keeps base overviewTotalPnl (+20) and headline (+35 / +14%)', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-05T15:00:00+08:00'))
    const readings = buildOwnerReadings(
      {
        me: [{ code: '2330', name: '台積電', qty: 2, cost: 100, price: 110 }],
        alt: [{ code: '2317', name: '鴻海', qty: 1, cost: 50, price: 65 }],
      },
      buildPriceEvidence({ 2317: 65 }, '2026-01-05')
    )
    const { result } = renderHook(() =>
      usePortfolioDerivedData(
        buildDerivedProps({
          portfolioReadings: readings,
          marketPriceCache: {
            marketDate: '2026-01-05',
            syncedAt: '2026-01-05T14:00:00+08:00',
            prices: {
              2330: { price: 110, asOf: '2026-01-05', fetchedAt: '2026-01-05T14:00:00+08:00' },
            },
          },
          marketPriceSync: {
            marketDate: '2026-01-05',
            status: 'partial',
            serverToday: '2026-01-05',
          },
        })
      )
    )

    expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
      scope: 'overview',
      state: 'available',
      money: 35,
      percent: expect.closeTo(14, 10),
      asOf: '2026-01-05',
    })
    expect(result.current.overviewTotalValue).toBe(220)
    expect(result.current.overviewTotalPnl).toBe(20)
    expect(result.current.overviewPnlReason).toBeNull()
  })

  it('report Q2 row 3: cache quotes with two asOf dates and no verified fallback keeps +20 / +10% / 220 without false mismatch', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-05T15:00:00+08:00'))
    const readings = buildOwnerReadings(
      {
        me: [{ code: '2330', name: '台積電', qty: 2, cost: 100, price: 110 }],
        alt: [{ code: '2317', name: '鴻海', qty: 1, cost: 50, price: 65 }],
      },
      null
    )
    const { result } = renderHook(() =>
      usePortfolioDerivedData(
        buildDerivedProps({
          portfolioReadings: readings,
          marketPriceCache: {
            marketDate: '2026-01-05',
            syncedAt: '2026-01-05T14:00:00+08:00',
            prices: {
              2330: { price: 110, asOf: '2026-01-05', fetchedAt: '2026-01-05T14:00:00+08:00' },
              2317: { price: 65, asOf: '2026-01-02', fetchedAt: '2026-01-02T14:00:00+08:00' },
            },
          },
          marketPriceSync: {
            marketDate: '2026-01-05',
            status: 'partial',
            serverToday: '2026-01-05',
          },
        })
      )
    )

    expect(result.current.portfolioHeadlineEnvelope).toMatchObject({
      scope: 'overview',
      state: 'available',
      money: 20,
      percent: 10,
      asOf: '2026-01-05',
    })
    expect(result.current.overviewTotalValue).toBe(220)
    expect(result.current.overviewTotalPnl).toBe(20)
    expect(result.current.overviewPnlReason).toBeNull()
  })

  it('single-portfolio viewMode still uses buildPortfolioHeadlineDisplay(overview: true) for overviewTotalPnl different-dates verdict', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-05T15:00:00+08:00'))
    const evidenceJan2 = buildPriceEvidence({ 2317: 65 }, '2026-01-02')
    const evidenceJan5 = buildPriceEvidence({ 2330: 110 }, '2026-01-05')
    const mixedEvidence = { ...evidenceJan5, lastComplete: evidenceJan2.lastComplete }
    const readings = buildOwnerReadings(
      {
        me: [{ code: '2330', name: '台積電', qty: 2, cost: 100, price: 110 }],
        alt: [{ code: '2317', name: '鴻海', qty: 1, cost: 50, price: 65 }],
      },
      mixedEvidence
    )
    const { result } = renderHook(() =>
      usePortfolioDerivedData(
        buildDerivedProps({
          viewMode: 'portfolio',
          holdings: [{ code: '2330', name: '台積電', qty: 2, cost: 100, price: 110 }],
          portfolioReadings: readings,
          marketPriceCache: {
            marketDate: '2026-01-05',
            syncedAt: '2026-01-05T14:00:00+08:00',
            prices: {
              2330: { price: 110, asOf: '2026-01-05', fetchedAt: '2026-01-05T14:00:00+08:00' },
            },
          },
          marketPriceSync: {
            marketDate: '2026-01-05',
            status: 'partial',
            serverToday: '2026-01-05',
          },
        })
      )
    )

    expect(result.current.portfolioHeadlineEnvelope.scope).toBe('portfolio')
    expect(result.current.overviewTotalPnl).toBeNull()
    expect(result.current.overviewPnlReason).toBe('different-dates')
    expect(result.current.overviewQuoteDates).toEqual(['2026-01-02', '2026-01-05'])
  })
})
