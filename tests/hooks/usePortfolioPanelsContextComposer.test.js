import { createPortfolioReadingsOwner } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import { createElement as h } from 'react'
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockFetchOfficialClosePrices = vi.hoisted(() => vi.fn())

vi.mock('../../src/lib/officialCloseOverlay.js', () => ({
  fetchOfficialClosePrices: () => mockFetchOfficialClosePrices(),
}))

import { NewsAnalysisPanel } from '../../src/components/news/NewsPanel.jsx'
import { OverviewPanel } from '../../src/components/overview/OverviewPanel.jsx'
import {
  backfillHoldingNamesFromQuotes,
  usePortfolioPanelsContextComposer,
} from '../../src/hooks/usePortfolioPanelsContextComposer.js'
import {
  readDayValuation,
  summarizeDayValuation,
  tagDayQuotes,
} from '../../src/lib/dayValuation.js'
import { applyMarketQuotesToHoldings } from '../../src/lib/holdings.js'

describe('backfillHoldingNamesFromQuotes (6239 name fix)', () => {
  const prices = { 6239: { name: '力成', price: 184.5 }, 2330: { name: '台積電' } }

  it('backfills a holding whose name equals its code from the quote name', () => {
    const out = backfillHoldingNamesFromQuotes([{ code: '6239', name: '6239', qty: 1 }], prices)
    expect(out[0].name).toBe('力成')
    expect(out[0].qty).toBe(1) // other fields preserved
  })

  it('backfills a holding with an empty name', () => {
    const out = backfillHoldingNamesFromQuotes([{ code: '6239', name: '', qty: 1 }], prices)
    expect(out[0].name).toBe('力成')
  })

  it('leaves a real name untouched and returns the SAME ref (stable for useMemo)', () => {
    const input = [{ code: '2330', name: '台積電(自訂)', qty: 1 }]
    const out = backfillHoldingNamesFromQuotes(input, prices)
    expect(out[0].name).toBe('台積電(自訂)')
    expect(out).toBe(input)
  })

  it('returns the SAME ref when nothing changes (code not quoted / no prices)', () => {
    const input = [{ code: '9999', name: '9999' }]
    expect(backfillHoldingNamesFromQuotes(input, prices)).toBe(input)
    expect(backfillHoldingNamesFromQuotes(input, null)).toBe(input)
  })

  it('does not replace a code with a quote name that is itself the code', () => {
    const out = backfillHoldingNamesFromQuotes([{ code: '6239', name: '6239' }], {
      6239: { name: '6239' },
    })
    expect(out[0].name).toBe('6239')
  })
})

function makeTradeCapture() {
  return {
    setDragOver: vi.fn(),
    processFile: vi.fn(),
    processFiles: vi.fn(),
    parseShot: vi.fn(),
    setParsed: vi.fn(),
    setTradeDate: vi.fn(),
    setMemoIn: vi.fn(),
    submitMemo: vi.fn(),
    selectUpload: vi.fn(),
    removeUpload: vi.fn(),
    clearUploads: vi.fn(),
    setTpCode: vi.fn(),
    setTpFirm: vi.fn(),
    setTpVal: vi.fn(),
    setFundamentalDraft: vi.fn(),
    upsertTargetReport: vi.fn(),
    upsertFundamentalsEntry: vi.fn(),
    createDefaultFundamentalDraft: vi.fn(),
    toSlashDate: vi.fn(),
  }
}

function renderComposer(overrides = {}) {
  return renderHook(
    (currentOverrides) =>
      usePortfolioPanelsContextComposer({
        activePortfolioId: 'me',
        overviewPortfolios: [],
        overviewDuplicateHoldings: [],
        overviewPendingItems: [],
        holdings: [],
        watchlist: [],
        holdingDossiers: [],
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        dataRefreshRows: [],
        watchlistRows: [],
        filteredEvents: [],
        pendingCount: 0,
        attentionCount: 0,
        urgentCount: 0,
        targetUpdateCount: 0,
        todayTotalPnl: 0,
        totalVal: 0,
        totalCost: 0,
        tradeCapture: makeTradeCapture(),
        setDetailStockCode: vi.fn(),
        setExpandedStock: vi.fn(),
        setTab: vi.fn(),
        refreshAnalystReports: vi.fn(),
        ...currentOverrides,
        portfolioReadings:
          currentOverrides.portfolioReadings ??
          (() => {
            const owner = createPortfolioReadingsOwner()
            const pid = currentOverrides.activePortfolioId || 'me'
            const token = owner.begin(pid, ['analysisHistory'], { foreground: true })
            owner.acceptEvent(token, 'analysisHistory', currentOverrides.analysisHistory ?? null)
            return { activePortfolioId: pid, fields: owner.getPortfolio(pid).fields }
          })(),
      }),
    { initialProps: overrides }
  )
}

describe('hooks/usePortfolioPanelsContextComposer.js', () => {
  beforeEach(() => {
    cleanup()
    vi.clearAllMocks()
    mockFetchOfficialClosePrices.mockResolvedValue({ prices: {}, asOf: null })
  })

  it('gives the trade page what its row check compares with: the watchlist and the Taipei date', () => {
    const watchlist = [{ code: '0050', name: '元大台灣50', price: 195 }]
    const { result } = renderComposer({ watchlist })
    expect(result.current.portfolioPanelsData.trade.watchlist).toBe(watchlist)
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-22T17:00:00Z'))
      expect(result.current.portfolioPanelsActions.trade.toSlashDate()).toBe('2026/12/23')
    } finally {
      vi.useRealTimers()
    }
  })

  it('PR-H propagates the dated-only rate and breakdown to dashboard and daily', () => {
    const { result } = renderComposer({
      analysisHistory: [
        { id: 1, hitRate: 100 },
        { id: 2, date: '2026-10-01', hitRate: 0 },
      ],
      marketPriceCache: { marketDate: '2026-10-08' },
    })
    expect(result.current.portfolioPanelsData.dashboard.weeklyHitRate).toBe(0)
    expect(result.current.portfolioPanelsData.dashboard.weeklyHitRateDetails).toMatchObject({
      selectedRecordDays: ['2026-10-01'],
      periodStart: '2026-10-01',
      periodEnd: '2026-10-01',
      resolvedTradingDay: '2026-10-01',
      excludedEntries: 1,
      scoredEntries: 1,
    })
    expect(result.current.portfolioPanelsData.daily.weeklyHitRate).toBe(0)
    expect(result.current.portfolioPanelsData.daily.weeklyHitRateBreakdown).toEqual({
      hits: 0,
      total: 1,
    })
  })

  it('D3 leaves missing history unconfirmed instead of fabricating confirmed empty', () => {
    const { result } = renderComposer({ analysisHistory: null })
    expect(result.current.portfolioPanelsData.dashboard.weeklyHitRate).toBeNull()
    expect(result.current.portfolioPanelsData.dashboard.weeklyHitRateDetails).toBeNull()
  })

  it('HPI: overview and dashboard receive the very same holdingsPriceIndexState object', () => {
    const state = { status: 'ready', data: { status: 'ready' }, error: null }
    const { result } = renderComposer({ holdingsPriceIndexState: state })
    expect(result.current.portfolioPanelsData.overview.holdingsPriceIndexState).toBe(state)
    expect(result.current.portfolioPanelsData.dashboard.holdingsPriceIndexState).toBe(state)
  })

  it('derives pendingEventsCount from rows when the explicit count is null', () => {
    const { result } = renderComposer({
      overviewPortfolios: [
        {
          id: 'me',
          pendingEventsCount: null,
          pendingEvents: [{ id: 'evt-1' }, { id: 'evt-2' }],
        },
      ],
    })

    expect(result.current.portfolioPanelsData.overview.portfolios[0].pendingEventsCount).toBe(2)
  })

  it('clearing detail stock also clears expandedStock when codes match', () => {
    const setDetailStockCode = vi.fn()
    const setExpandedStock = vi.fn()
    const { result } = renderComposer({
      detailStockCode: '2330',
      expandedStock: '2330',
      setDetailStockCode,
      setExpandedStock,
    })

    result.current.portfolioPanelsActions.holdingsTable.onCloseDetail()

    expect(setDetailStockCode).toHaveBeenCalledWith(null, { replace: true })
    expect(setExpandedStock).toHaveBeenCalledWith(null)
  })

  it('clearing detail stock does NOT clear watchlist expandedStock (w-prefix preserved)', () => {
    const setDetailStockCode = vi.fn()
    const setExpandedStock = vi.fn()
    const { result } = renderComposer({
      detailStockCode: '2330',
      expandedStock: 'w-2330',
      setDetailStockCode,
      setExpandedStock,
    })

    result.current.portfolioPanelsActions.holdingsTable.onCloseDetail()

    expect(setDetailStockCode).toHaveBeenCalledWith(null, { replace: true })
    expect(setExpandedStock).not.toHaveBeenCalled()
  })

  // Sprint 5 Phase 1 D1 R1 (Codex review P1 #1) — canonical AppPanels
  // path must surface `analysisHistory` to the Research panel so the
  // accuracy hero can render the measured state. Previously only the
  // standalone route page was wired; the main app's Research tab stayed
  // in `absent` state regardless of actual history.
  it('passes analysisHistory into portfolioPanelsData.research so the AppPanels path renders real accuracy', () => {
    const analysisHistory = [
      { id: 1, date: '2026-05-19', eventAssessments: [{ correct: true }] },
      { id: 2, date: '2026-05-16', eventAssessments: [{ correct: false }] },
    ]
    const { result } = renderComposer({ analysisHistory })
    const researchData = result.current.portfolioPanelsData?.research
    expect(researchData).toBeDefined()
    expect(researchData.analysisHistory).toBe(analysisHistory)
    expect(Array.isArray(researchData.analysisHistory)).toBe(true)
    expect(researchData.analysisHistory.length).toBe(2)
  })

  it('defaults research.analysisHistory to an array when caller passes empty list', () => {
    const { result } = renderComposer({ analysisHistory: [] })
    expect(result.current.portfolioPanelsData.research.analysisHistory).toEqual([])
  })

  // Workflow audit PR #483 F3: the chips §1 kicker (ChipsPanel) renders on the canonical
  // App.jsx→AppPanels (research) path. The resolved trading day must be threaded into
  // research DATA here, else the live kicker gets resolvedTradingDay=null on weekends. The
  // ChipsPanel component test injects the prop directly and cannot catch this caller gap.
  it('threads portfolio identity and resolvedTradingDay into research for the live chips query', () => {
    const { result } = renderComposer({
      activePortfolioId: 'family-income',
      marketPriceCache: { marketDate: '2026-06-13' },
    })
    expect(result.current.portfolioPanelsData.research.portfolioId).toBe('family-income')
    expect(result.current.portfolioPanelsData.research.resolvedTradingDay).toBe('2026-06-13')
  })

  it('research.resolvedTradingDay falls back to marketPriceSync.marketDate, then null', () => {
    const synced = renderComposer({
      marketPriceCache: null,
      marketPriceSync: { marketDate: '2026-06-12' },
    })
    expect(synced.result.current.portfolioPanelsData.research.resolvedTradingDay).toBe('2026-06-12')

    const none = renderComposer({ marketPriceCache: null, marketPriceSync: null })
    expect(none.result.current.portfolioPanelsData.research.resolvedTradingDay).toBeNull()
  })

  it('threads resolvedTradingDay and fallback state into overview/news as-of surfaces', () => {
    const fallback = renderComposer({
      marketPriceCache: { marketDate: '20260612' },
      marketPriceSync: { marketDate: '20260612', serverToday: '2026-06-15' },
    })

    expect(fallback.result.current.portfolioPanelsData.overview.resolvedTradingDay).toBe('20260612')
    expect(fallback.result.current.portfolioPanelsData.overview.asOfIsFallback).toBe(true)
    expect(fallback.result.current.portfolioPanelsData.news.resolvedTradingDay).toBe('20260612')
    expect(fallback.result.current.portfolioPanelsData.news.asOfIsFallback).toBe(true)

    const synced = renderComposer({
      marketPriceCache: null,
      marketPriceSync: { marketDate: '2026-06-12' },
    })
    expect(synced.result.current.portfolioPanelsData.overview.resolvedTradingDay).toBe('2026-06-12')
    expect(synced.result.current.portfolioPanelsData.news.resolvedTradingDay).toBe('2026-06-12')
  })

  it('hands the news page the items that saved reports really used', () => {
    const { result } = renderComposer({
      dailyReport: { date: '2026/12/23', promptNewsKeys: ['k-today'] },
      analysisHistory: [
        { date: '2026/12/22', promptNewsKeys: ['k-before'] },
        { date: '2026/11/26' },
      ],
    })
    expect([...result.current.portfolioPanelsData.news.reportedNewsKeys]).toEqual([
      'k-today',
      'k-before',
    ])
  })

  it('self-heals live overview/news panel kickers from close-price asOf when market dates are cold-start null', async () => {
    // Weekday walk-back: asOf=Fri 6/12, serverToday=Mon 6/15 (a trading day) → genuine
    // 停在前一交易日. The hook computes the marker trading-day-aware via isMarketDateFallback,
    // NOT the endpoint's raw date-mismatch flag (which would also fire on weekends).
    mockFetchOfficialClosePrices.mockResolvedValue({
      status: 'walkback-resolved',
      prices: { 2330: { close: 950 } },
      asOf: '2026-06-12',
      isFallback: true,
      serverToday: '2026-06-15',
    })

    const { result } = renderComposer({
      marketPriceCache: null,
      marketPriceSync: null,
    })

    expect(result.current.portfolioPanelsData.overview.resolvedTradingDay).toBeNull()
    expect(result.current.portfolioPanelsData.news.resolvedTradingDay).toBeNull()

    await waitFor(() => {
      expect(result.current.portfolioPanelsData.overview.resolvedTradingDay).toBe('2026-06-12')
      expect(result.current.portfolioPanelsData.news.resolvedTradingDay).toBe('2026-06-12')
    })
    // deep-scan R4 regression lock: stuck on Fri's close while Mon IS a trading day → the
    // cold-start path MUST surface the marker (the hook previously dropped this, shipping
    // stale-as-current).
    expect(result.current.portfolioPanelsData.overview.asOfIsFallback).toBe(true)
    expect(result.current.portfolioPanelsData.news.asOfIsFallback).toBe(true)

    const overview = render(h(OverviewPanel, result.current.portfolioPanelsData.overview))
    expect(screen.getByText('截至 6/12 · 停在前一交易日')).toBeInTheDocument()
    overview.unmount()

    render(h(NewsAnalysisPanel, result.current.portfolioPanelsData.news))
    expect(screen.getByText('情報脈絡 · 截至 6/12 · 停在前一交易日')).toBeInTheDocument()
  })

  it('cold-start normal weekend (Sat serverToday) shows date WITHOUT the 停在前一交易日 marker', async () => {
    // deep-scan R4 (Codex): a normal weekend Sat→Fri walk-back is NOT a degraded fallback —
    // Fri IS the latest close. The endpoint's raw isFallback is true (date-mismatch), but the
    // hook must use isMarketDateFallback(asOf, serverToday=Sat) → false (Sat is not a trading day),
    // so no false marker. Consistent with the state-populated weekend test above.
    mockFetchOfficialClosePrices.mockResolvedValue({
      status: 'walkback-resolved',
      prices: { 2330: { close: 950 } },
      asOf: '2026-06-12',
      isFallback: true,
      serverToday: '2026-06-13',
    })

    const { result } = renderComposer({ marketPriceCache: null, marketPriceSync: null })

    await waitFor(() => {
      expect(result.current.portfolioPanelsData.overview.resolvedTradingDay).toBe('2026-06-12')
    })
    expect(result.current.portfolioPanelsData.overview.asOfIsFallback).toBe(false)
    render(h(OverviewPanel, result.current.portfolioPanelsData.overview))
    expect(screen.getByText('截至 6/12')).toBeInTheDocument()
  })

  it('threads one display-ready soft-unavailable state on cold-start window exhaustion', async () => {
    mockFetchOfficialClosePrices.mockResolvedValue({
      status: 'window-exhausted',
      prices: {},
      asOf: null,
      errorCode: 'CLOSE_PRICE_WINDOW_EXHAUSTED',
      retryable: true,
    })

    const { result } = renderComposer({
      marketPriceCache: null,
      marketPriceSync: null,
    })

    // Flake fix: the availability projection updates asynchronously AFTER the fetch RESOLVES (fetch
    // called -> window-exhausted envelope -> projection). Waiting only for the fetch to be CALLED
    // raced the settled value under slow CI, capturing the initial 'available' frame. Wait for the
    // availability itself to settle — that implies the fetch both fired and resolved.
    await waitFor(() => {
      expect(result.current.portfolioPanelsData.overview.asOfUpdateAvailability).toBe(
        'temporarily-unavailable'
      )
    })
    expect(mockFetchOfficialClosePrices).toHaveBeenCalled()
    expect(result.current.portfolioPanelsData.overview.resolvedTradingDay).toBeNull()
    expect(result.current.portfolioPanelsData.overview.asOfIsFallback).toBe(false)
    expect(result.current.portfolioPanelsData.news.resolvedTradingDay).toBeNull()
    expect(result.current.portfolioPanelsData.news.asOfIsFallback).toBe(false)
    expect(result.current.portfolioPanelsData.dashboard.asOfUpdateAvailability).toBe(
      'temporarily-unavailable'
    )
    expect(result.current.portfolioPanelsData.news.asOfUpdateAvailability).toBe(
      'temporarily-unavailable'
    )

    const overview = render(h(OverviewPanel, result.current.portfolioPanelsData.overview))
    expect(overview.queryByText(/截至/)).toBeNull()
    expect(overview.getByText('暫時無法更新')).toBeInTheDocument()
    overview.unmount()

    const news = render(h(NewsAnalysisPanel, result.current.portfolioPanelsData.news))
    expect(news.container.querySelector('.news-canonical-kicker')).toHaveTextContent(
      '情報脈絡 · 暫時無法更新'
    )
    expect(news.queryByText(/截至/)).toBeNull()
  })

  it('threads dashboard asOfIsFallback from marketPriceSync.serverToday with normalized date comparison', () => {
    const fallback = renderComposer({
      marketPriceCache: { marketDate: '20260612' },
      marketPriceSync: { marketDate: '20260612', serverToday: '2026-06-15' },
    })
    expect(fallback.result.current.portfolioPanelsData.dashboard.resolvedTradingDay).toBe(
      '20260612'
    )
    expect(fallback.result.current.portfolioPanelsData.dashboard.asOfIsFallback).toBe(true)

    const sameDay = renderComposer({
      marketPriceCache: { marketDate: '20260615' },
      marketPriceSync: { marketDate: '20260615', serverToday: '2026-06-15' },
    })
    expect(sameDay.result.current.portfolioPanelsData.dashboard.asOfIsFallback).toBe(false)

    const missingServerToday = renderComposer({
      marketPriceCache: { marketDate: '20260613' },
      marketPriceSync: { marketDate: '20260613' },
    })
    expect(missingServerToday.result.current.portfolioPanelsData.dashboard.asOfIsFallback).toBe(
      false
    )
  })

  it('builds news priceChangePctByCode from quote-day report only for held codes', () => {
    const { result } = renderComposer({
      holdings: [
        { code: '2330', qty: 100 },
        { code: '2454', qty: 100 },
        { code: '2603', qty: 100 },
      ],
      marketPriceCache: {
        marketDate: '2026-12-29',
        prices: {
          2330: { price: 103.2, yesterday: 100, change: 3.2, asOf: '2026-12-29' },
          2454: { price: 1000, yesterday: null, change: null, asOf: '2026-12-29' },
          2603: { price: 97.29, yesterday: 100, change: -2.71, asOf: '2026-12-29' },
          9999: { price: 109.1, yesterday: 100, change: 9.1, asOf: '2026-12-29' },
        },
      },
      dailyReport: {
        date: '2026/12/28',
        changes: [
          { code: '2330', changePct: 9.9 },
          { code: '9999', changePct: 9.1 },
        ],
      },
    })

    expect(result.current.portfolioPanelsData.news.priceChangePctByCode['2330']).toBeCloseTo(3.2, 5)
    expect(result.current.portfolioPanelsData.news.priceChangePctByCode['2603']).toBeCloseTo(
      -2.71,
      5
    )
    expect(result.current.portfolioPanelsData.news.priceChangePctByCode).not.toHaveProperty('2454')
    expect(result.current.portfolioPanelsData.news.priceChangePctByCode).not.toHaveProperty('9999')
  })

  it('keeps zero today pct as real news ticker data', () => {
    const { result } = renderComposer({
      holdings: [{ code: '2330', qty: 100 }],
      marketPriceCache: {
        marketDate: '2026-12-29',
        prices: {
          2330: { price: 100, yesterday: 100, change: 0, asOf: '2026-12-29' },
        },
      },
    })

    expect(result.current.portfolioPanelsData.news.priceChangePctByCode).toEqual({
      2330: 0,
    })
  })

  it('matches holdings quote-day change when dailyReport is older and hides pct when quotes are missing', () => {
    const olderReport = {
      id: 'daily-2026-12-28',
      date: '2026/12/28',
      analysisStatus: 'succeeded',
      analysisStage: 't1-confirmed',
      finmindDataCount: 1,
      changes: [{ code: '2330', name: '台積電', changePct: 3.16, todayPnl: 3160 }],
    }

    const withNewerQuotes = renderComposer({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }],
      dailyReport: olderReport,
      marketPriceCache: {
        marketDate: '2026-12-29',
        prices: {
          2330: {
            price: 918.4,
            yesterday: 1000,
            change: -81.6,
            asOf: '2026-12-29',
          },
        },
      },
      marketPriceSync: { marketDate: '2026-12-29', serverToday: '2026-12-29' },
    })

    const holdingsPct =
      withNewerQuotes.result.current.portfolioPanelsData.holdings.quoteDay?.report?.changes.find(
        (row) => row.code === '2330'
      )?.changePct
    expect(holdingsPct).toBeCloseTo(-8.16, 4)
    expect(
      withNewerQuotes.result.current.portfolioPanelsData.news.priceChangePctByCode['2330']
    ).toBeCloseTo(holdingsPct, 4)

    const withoutQuotes = renderComposer({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }],
      dailyReport: olderReport,
      marketPriceCache: null,
    })

    expect(withoutQuotes.result.current.portfolioPanelsData.news.priceChangePctByCode).toEqual({})
  })

  it('treats totalTodayPnlPct=null as missing and uses home todayRetPct instead of pnl over total value', () => {
    const { result } = renderComposer({
      dailyReport: { id: 'daily-2026-06-20', totalTodayPnlPct: null },
      todayTotalPnl: 500,
      todayRetPct: 5,
      totalVal: 20000,
    })

    expect(result.current.portfolioPanelsData.dashboard.portfolioFloatPct).toBe(5)
    expect(result.current.portfolioPanelsData.daily.portfolioFloatPct).toBe(5)
    expect(result.current.portfolioPanelsData.daily.marketSnapshot.portfolioFloatPct).toBe(5)
  })

  it('returns null instead of dividing pnl by today total value when todayRetPct and totalTodayPnlPct are missing', () => {
    const { result } = renderComposer({
      dailyReport: { id: 'daily-2026-06-20', totalTodayPnlPct: null },
      todayTotalPnl: 500,
      totalVal: 20000,
    })

    expect(result.current.portfolioPanelsData.dashboard.portfolioFloatPct).toBeNull()
    expect(result.current.portfolioPanelsData.daily.portfolioFloatPct).toBeNull()
    expect(result.current.portfolioPanelsData.daily.marketSnapshot.portfolioFloatPct).toBe('—')
  })

  it('forwards live todayRetPct without dividing by totalVal', () => {
    const holdings = [
      { code: '2330', name: '台積電', qty: 100, cost: 900 },
      { code: '2317', name: '鴻海', qty: 100, cost: 180 },
      { code: '2454', name: '聯發科', qty: 10, cost: 1000 },
      { code: '2308', name: '台達電', qty: 100, cost: 300 },
    ]
    const priceCache = {
      marketDate: '2026-12-23',
      prices: {
        2330: { price: 1020, yesterday: 1000, change: 20, asOf: '2026-12-23' },
        2317: { price: 205, yesterday: 200, change: 5, asOf: '2026-12-23' },
        2454: { price: 1030, yesterday: 1000, change: 30, asOf: '2026-12-23' },
        // 2308 has current price only (no yesterday/change) -> included in totalValue, excluded from today pnl
        2308: { price: 320, asOf: '2026-12-23' },
      },
    }
    const valuation = summarizeDayValuation(tagDayQuotes(holdings, priceCache))
    const wrongTodayValuePct = (valuation.today.todayTotalPnl / valuation.totalValue) * 100
    expect(valuation.today.todayRetPct).not.toBeNull()
    expect(valuation.today.todayRetPct).not.toBeCloseTo(wrongTodayValuePct, 2)

    const { result } = renderComposer({
      dailyReport: { id: 'daily-2026-12-23', totalTodayPnlPct: null },
      todayTotalPnl: valuation.today.todayTotalPnl,
      todayRetPct: valuation.today.todayRetPct,
      totalVal: valuation.totalValue,
    })

    expect(result.current.portfolioPanelsData.dashboard.portfolioFloatPct).toBe(
      valuation.today.todayRetPct
    )
    expect(result.current.portfolioPanelsData.daily.portfolioFloatPct).toBe(
      valuation.today.todayRetPct
    )
    expect(result.current.portfolioPanelsData.daily.marketSnapshot.portfolioFloatPct).toBe(
      valuation.today.todayRetPct
    )
  })

  it('forwards todayTradingDay to daily panel data and updates when the day changes', () => {
    const { result, rerender } = renderComposer({ todayTradingDay: '2026-12-23' })
    expect(result.current.portfolioPanelsData.daily.todayTradingDay).toBe('2026-12-23')

    rerender({ todayTradingDay: '2026-12-24' })
    expect(result.current.portfolioPanelsData.daily.todayTradingDay).toBe('2026-12-24')
  })

  it('gives dashboard and daily the exact same today pct when a warrant has no daily change', () => {
    const day = '2026-12-28'
    const baseHoldings = [
      { code: '2330', name: '甲', qty: 1000, cost: 500, price: 960 },
      { code: '2317', name: '乙', qty: 2000, cost: 200, price: 200 },
      { code: '2454', name: '丙', qty: 100, cost: 1000, price: 1000 },
      { code: '039999', name: '示範購01', type: '權證', qty: 100000, cost: 1, price: 2 },
    ]
    const cache = {
      marketDate: day,
      syncedAt: `${day}T14:00:00+08:00`,
      prices: {
        2330: { price: 980, yesterday: 960, change: 20, changePct: (20 / 960) * 100, asOf: day },
        2317: { price: 205, yesterday: 200, change: 5, changePct: 2.5, asOf: day },
        2454: { price: 1010, yesterday: 1000, change: 10, changePct: 1, asOf: day },
        '039999': { price: 2.2, yesterday: null, change: null, changePct: null, asOf: day },
      },
    }
    const sync = {
      marketDate: day,
      serverToday: day,
      syncedAt: `${day}T14:00:00+08:00`,
      status: 'success',
      codes: ['2330', '2317', '2454', '039999'],
      failedCodes: [],
    }
    const holdings = applyMarketQuotesToHoldings(baseHoldings, cache.prices)
    const valuation = readDayValuation(holdings, cache, sync)
    const owner = createPortfolioReadingsOwner()
    const token = owner.begin('me', ['holdings'], { foreground: true })
    owner.acceptEvent(token, 'holdings', holdings)
    const portfolio = owner.getPortfolio('me')
    const { result } = renderComposer({
      holdings,
      totalVal: valuation.totalValue,
      totalCost: valuation.costBasis,
      todayTotalPnl: valuation.today.todayTotalPnl,
      todayRetPct: valuation.today.todayRetPct,
      marketPriceCache: cache,
      marketPriceSync: sync,
      portfolioReadings: {
        activePortfolioId: 'me',
        fields: portfolio.fields,
        byPortfolio: { me: portfolio },
      },
    })

    const homePct = valuation.today.todayRetPct
    const naivePct = (valuation.today.todayTotalPnl / valuation.totalValue) * 100
    expect(result.current.portfolioPanelsData.dashboard.portfolioFloatPct).toBe(homePct)
    expect(result.current.portfolioPanelsData.daily.portfolioFloatPct).toBe(homePct)
    expect(result.current.portfolioPanelsData.daily.portfolioFloatPct).not.toBeCloseTo(naivePct, 2)

    const withReport = renderComposer({
      dailyReport: { id: 'daily-2026-12-28', totalTodayPnlPct: null },
      holdings,
      totalVal: valuation.totalValue,
      totalCost: valuation.costBasis,
      todayTotalPnl: valuation.today.todayTotalPnl,
      todayRetPct: valuation.today.todayRetPct,
      marketPriceCache: cache,
      marketPriceSync: sync,
      portfolioReadings: {
        activePortfolioId: 'me',
        fields: portfolio.fields,
        byPortfolio: { me: portfolio },
      },
    })
    expect(
      withReport.result.current.portfolioPanelsData.daily.marketSnapshot.portfolioFloatPct
    ).toBe(homePct)
    expect(
      withReport.result.current.portfolioPanelsData.daily.marketSnapshot.portfolioFloatPct
    ).not.toBeCloseTo(naivePct, 2)
  })

  it('keeps totalTodayPnlPct=0 as a real flat portfolio pct', () => {
    const { result } = renderComposer({
      dailyReport: { id: 'daily-2026-06-20', totalTodayPnlPct: 0 },
      todayTotalPnl: 500,
      totalVal: 10000,
    })

    expect(result.current.portfolioPanelsData.dashboard.portfolioFloatPct).toBe(0)
    expect(result.current.portfolioPanelsData.daily.marketSnapshot.portfolioFloatPct).toBe(0)
  })

  it('PD-93 A1: ignores report totalTodayPnlPct when legacy report has all-missing todayPnl rows', () => {
    const { result } = renderComposer({
      portfolioReadings: null,
      dailyReport: {
        id: 'daily-2026-05-07',
        totalTodayPnl: 0,
        totalTodayPnlPct: 0,
        changes: Array.from({ length: 20 }, (_, i) => ({
          code: String(2300 + i),
          todayPnl: null,
        })),
      },
      todayTotalPnl: null,
      todayRetPct: 1.5,
      totalVal: 20000,
    })

    expect(result.current.portfolioPanelsData.daily.portfolioFloatPct).toBe(1.5)
    expect(result.current.portfolioPanelsData.daily.marketSnapshot.portfolioFloatCoverageNote).toBe(
      '20 檔今日無報價，未計入'
    )
  })

  it('uses todayRetPct or null (never pnl/totalVal) before holdings are confirmed', () => {
    const withoutPct = renderComposer({
      portfolioReadings: null,
      dailyReport: { id: 'daily-2026-12-28', totalTodayPnlPct: null },
      todayTotalPnl: 500,
      todayRetPct: null,
      totalVal: 20000,
    })
    expect(withoutPct.result.current.portfolioPanelsData.daily.portfolioFloatPct).toBeNull()
    expect(
      withoutPct.result.current.portfolioPanelsData.daily.marketSnapshot.portfolioFloatPct
    ).toBe('—')

    const withPct = renderComposer({
      portfolioReadings: null,
      dailyReport: { id: 'daily-2026-12-28', totalTodayPnlPct: null },
      todayTotalPnl: 500,
      todayRetPct: 2.12,
      totalVal: 20000,
    })
    expect(withPct.result.current.portfolioPanelsData.daily.portfolioFloatPct).toBe(2.12)
    expect(withPct.result.current.portfolioPanelsData.daily.marketSnapshot.portfolioFloatPct).toBe(
      2.12
    )
  })

  it('marks shared dossier freshness as holdings-scoped on the daily panel contract', () => {
    const { result } = renderComposer({
      dailyReport: {
        id: 'daily-2026-07-23-t1',
        date: '2026/07/23',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        aiInsight: '完整收盤分析',
      },
      holdingDossiers: [
        {
          code: '2330',
          targets: [{ firm: '參考', target: 100, date: null }],
          freshness: {
            prices: 'fresh',
            targets: 'missing',
            fundamentals: 'aging',
          },
        },
      ],
    })

    expect(result.current.portfolioPanelsData.daily).toMatchObject({
      staleStatus: 'stale',
      staleStatusScope: 'holdings',
    })
  })

  it('walks back only the canonical holdings daily report while daily keeps the raw pending report', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-18T01:00:00.000Z'))

    try {
      const rawPendingReport = {
        id: 'daily-2026-06-18-pending',
        date: '2026/06/18',
        analysisStatus: 'pending',
        changes: [],
      }
      const fallbackReport = {
        id: 'daily-2026-06-17-confirmed',
        date: '2026/06/17',
        analysisStatus: 'succeeded',
        analysisStage: 't1-confirmed',
        finmindDataCount: 1,
        changes: [
          { code: '1503', name: '士電', todayPnl: 108, changePct: 1.2 },
          { code: '2308', name: '台達電', todayPnl: -130, changePct: -0.7 },
        ],
      }

      const { result } = renderComposer({
        dailyReport: rawPendingReport,
        analysisHistory: [fallbackReport],
        todayTradingDay: '2026-06-18',
      })

      expect(result.current.portfolioPanelsData.holdings.dailyReport?.id).toBe(
        'daily-2026-06-17-confirmed'
      )
      expect(result.current.portfolioPanelsData.holdings.dailyReportFreshness).toMatchObject({
        resolvedTradingDay: '2026/06/17',
        isFallback: true,
        emptyReason: null,
      })
      expect(result.current.portfolioPanelsData.holdings.resolvedTradingDay).toBe('2026/06/17')
      expect(result.current.portfolioPanelsData.holdings.dailyReportIsFallback).toBe(true)
      expect(result.current.portfolioPanelsData.daily.dailyReport).toBe(rawPendingReport)
    } finally {
      vi.useRealTimers()
    }
  })

  it('recomputes holdings fallback freshness when explicit todayTradingDay changes', () => {
    const rawPendingReport = {
      id: 'daily-2026-06-18-pending',
      date: '2026/06/18',
      analysisStatus: 'pending',
      changes: [],
    }
    const fallbackReport = {
      id: 'daily-2026-06-17-confirmed',
      date: '2026/06/17',
      analysisStatus: 'succeeded',
      analysisStage: 't1-confirmed',
      finmindDataCount: 1,
      changes: [{ code: '1503', name: '士電', todayPnl: 108, changePct: 1.2 }],
    }

    const { result, rerender } = renderComposer({
      dailyReport: rawPendingReport,
      analysisHistory: [fallbackReport],
      todayTradingDay: '2026-06-17',
    })

    expect(result.current.portfolioPanelsData.holdings.dailyReport?.id).toBe(
      'daily-2026-06-17-confirmed'
    )
    expect(result.current.portfolioPanelsData.holdings.dailyReportIsFallback).toBe(false)

    rerender({
      dailyReport: rawPendingReport,
      analysisHistory: [fallbackReport],
      todayTradingDay: '2026-06-18',
    })

    expect(result.current.portfolioPanelsData.holdings.dailyReport?.id).toBe(
      'daily-2026-06-17-confirmed'
    )
    expect(result.current.portfolioPanelsData.holdings.dailyReportIsFallback).toBe(true)
    expect(result.current.portfolioPanelsData.dashboard.holdingsResolvedTradingDay).toBe(
      '2026/06/17'
    )
  })

  it('does not feed a 6/11 row-P&L report into 7/14 holdings or dashboard data', () => {
    const currentWithoutRowPnl = {
      id: 'daily-2026-07-14-without-row-pnl',
      date: '2026/07/14',
      analysisStatus: 'succeeded',
      aiInsight: '7/14 tier-valid summary',
      totalTodayPnl: 520,
      changes: [{ code: '2330', name: '台積電', changePct: 0.8 }],
    }
    const staleRowPnlReport = {
      id: 'daily-2026-06-11-with-row-pnl',
      date: '2026/06/11',
      analysisStatus: 'succeeded',
      aiInsight: '6/11 tier-valid summary',
      totalTodayPnl: 1680,
      stockSignalMeta: { validCount: 1, source: 'ai-stock-signals', status: 'ok' },
      changes: [{ code: '2330', name: '台積電', todayPnl: 1680, changePct: 1.2 }],
    }

    const { result } = renderComposer({
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      dailyReport: currentWithoutRowPnl,
      analysisHistory: [staleRowPnlReport],
      todayTradingDay: '2026-07-14',
      marketPriceCache: { marketDate: '2026-07-14' },
      marketPriceSync: { marketDate: '2026-07-14', serverToday: '2026-07-14' },
    })

    expect(result.current.portfolioPanelsData.holdings.dailyReport).toBeNull()
    expect(result.current.portfolioPanelsData.holdings.dailyReportFreshness).toMatchObject({
      data: null,
      resolvedTradingDay: null,
      isFallback: false,
      tradingDayLag: 0,
      emptyReason: 'stale-report',
      staleReportTradingDay: '2026/06/11',
      staleReportTradingDayLag: 22,
    })
    expect(result.current.portfolioPanelsData.dashboard.resolvedTradingDay).toBe('2026-07-14')
    expect(result.current.portfolioPanelsData.dashboard.holdingsResolvedTradingDay).not.toBe(
      '2026/06/11'
    )
  })

  // SWEEP-38b — the operating-context focus.upsideLabel (rendered by
  // OperatingContextCard) is the same watchlist-focus distance label; it must round
  // before choosing the sign so a sub-precision negative renders "距進場 +0.0%".
  describe('SWEEP-38b operatingContext focus upsideLabel signed-zero', () => {
    it('rounds a sub-precision negative distance to 距進場 +0.0%, not 距進場 -0.0%', () => {
      const { result } = renderComposer({
        watchlistFocus: {
          item: { code: '2330', name: '台積電' },
          upside: -0.04,
          relatedEvents: [],
        },
      })
      const focus = result.current.portfolioPanelsData.holdings.operatingContext.focus
      expect(focus.upsideLabel).toBe('距進場 +0.0%')
    })

    it('keeps a genuine negative upside and the empty label for null', () => {
      const neg = renderComposer({
        watchlistFocus: { item: { code: '2330', name: '台積電' }, upside: -8.3, relatedEvents: [] },
      })
      expect(
        neg.result.current.portfolioPanelsData.holdings.operatingContext.focus.upsideLabel
      ).toBe('距進場 -8.3%')

      const nul = renderComposer({
        watchlistFocus: { item: { code: '2330', name: '台積電' }, upside: null, relatedEvents: [] },
      })
      expect(
        nul.result.current.portfolioPanelsData.holdings.operatingContext.focus.upsideLabel
      ).toBe('')
    })
  })
})

it('D3 recomputes the complete daily value with selected holdings/version and exposes partial coverage', () => {
  const owner = createPortfolioReadingsOwner()
  const token = owner.begin('me', ['holdings'], { foreground: true })
  const holdings = [
    { code: '2330', qty: 2, cost: 10, price: 20 },
    { code: '0050', qty: 1, cost: 10, price: 20 },
    { code: '0001', qty: 0, cost: 10, price: 20 },
  ]
  owner.acceptEvent(token, 'holdings', holdings)
  owner.acceptEvent(owner.begin('me', ['analysisHistory']), 'analysisHistory', [])
  const readings = { activePortfolioId: 'me', fields: owner.getPortfolio('me').fields }
  const selected = readings.fields.holdings.selected
  const { result, rerender } = renderComposer({
    holdings,
    portfolioReadings: readings,
    todayTotalPnl: 9999,
    marketPriceCache: { marketDate: '2026-04-23', prices: { 2330: { price: 20, change: 1 } } },
  })
  expect(result.current.portfolioPanelsData.dashboard.dashboardMetricRead).toMatchObject({
    portfolioId: 'me',
    requestId: selected.requestId,
    dataVersion: selected.dataVersion,
    daily: { todayTotalPnl: 2, expectedCount: 2, coveredCount: 1, isFullyCovered: false },
  })
  rerender({
    holdings,
    portfolioReadings: readings,
    marketPriceCache: {
      marketDate: '2026-04-23',
      prices: {
        2330: { price: 20, change: 1 },
        '0050': { price: 20, change: 0 },
      },
    },
  })
  expect(result.current.portfolioPanelsData.dashboard.dashboardMetricRead.daily).toMatchObject({
    todayTotalPnl: 2,
    expectedCount: 2,
    coveredCount: 2,
    isFullyCovered: true,
  })
})

it('#881 financial-only gaps leave all legacy target-only counters and next-action copy unchanged', () => {
  const { result } = renderComposer({
    dataRefreshRows: [],
    holdingDossiers: [
      {
        code: '2330',
        position: { code: '2330' },
        targets: [{ targetPrice: 120 }],
        fundamentals: null,
        freshness: { fundamentals: 'missing' },
      },
    ],
  })
  const data = result.current.portfolioPanelsData
  expect(data.holdings.operatingContext.refreshBacklogCount).toBe(0)
  expect(data.holdings.operatingContext.refreshBacklogItems).toEqual([])
  expect(data.overview.missingTargetCount).toBe(0)
  expect(data.holdings.operatingContext.nextActionReason).not.toContain('財報')
})

it('#881 EventsPanel actual default consumer badge explicitly names target-price gaps', async () => {
  const { EventsPanel } = await import('../../src/components/events/EventsPanel.jsx')
  const { result } = renderComposer({
    dataRefreshRows: [{ code: '2330', targetStatus: 'missing' }],
  })
  render(
    h(EventsPanel, {
      filteredEvents: [],
      operatingContext: result.current.portfolioPanelsData.events.operatingContext,
    })
  )
  expect(screen.getByTestId('events-panel')).toHaveTextContent('還有 1 檔尚未取得目標價')
  expect(screen.getByTestId('events-panel')).not.toHaveTextContent('資料沒補齊')
})

it('an insight older than the last market day may not become the next action', () => {
  const nextAction = (reportDate) =>
    renderComposer({
      dailyReport: { date: reportDate, insight: '虛構的收盤分析內容。' },
      marketPriceCache: { marketDate: '2026-12-22', prices: {} },
    }).result.current.portfolioPanelsData.events.operatingContext.nextActionLabel

  expect(nextAction('2026-12-22')).toBe('先延續最近一次收盤分析的結論')
  expect(nextAction('2026-11-26')).not.toBe('先延續最近一次收盤分析的結論')
})

it('D4: intraday 10:00 quote expires at 20:00 after POST_CLOSE_SYNC_MINUTES (815), never stuck as intraday', () => {
  const { result } = renderComposer({
    holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 500, price: 980 }],
    marketPriceCache: {
      marketDate: '2026-12-29',
      syncedAt: '2026-12-29T10:00:00+08:00',
      prices: {
        2330: {
          price: 980,
          yesterday: 960,
          change: 20,
          asOf: '2026-12-29',
          fetchedAt: '2026-12-29T10:00:00+08:00',
          source: 'twse',
        },
      },
    },
    todayMarketClock: { marketDate: '2026-12-29', minutes: 1200, isWeekend: false },
    todayTradingDay: '2026-12-29',
  })
  const rows = result.current.portfolioPanelsData.holdings.holdings
  expect(rows[0].dayQuote.current).toBe(false)
})

it('threads todayMarketClock into dayQuoteHoldings and dashboardMetricRead valuation (10:00 vs 13:35)', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-29T14:00:00+08:00'))
  try {
    const owner = createPortfolioReadingsOwner()
    const token = owner.begin('me', ['holdings'], { foreground: true })
    const holdings = [{ code: '9901', name: '測試甲', qty: 100, cost: 90, price: 100 }]
    owner.acceptEvent(token, 'holdings', holdings)
    owner.acceptEvent(owner.begin('me', ['analysisHistory']), 'analysisHistory', [])
    const portfolioReadings = { activePortfolioId: 'me', fields: owner.getPortfolio('me').fields }
    const marketPriceCache = {
      marketDate: '2026-12-29',
      prices: {
        9901: {
          price: 104,
          change: 2,
          asOf: '2026-12-29',
          fetchedAt: '2026-12-29T10:00:00+08:00',
        },
      },
    }

    const { result, rerender } = renderComposer({
      holdings,
      portfolioReadings,
      marketPriceCache,
      todayMarketClock: { marketDate: '2026-12-29', minutes: 600, isWeekend: false },
    })

    expect(result.current.portfolioPanelsData.holdings.holdings[0]?.dayQuote).toMatchObject({
      current: true,
      intraday: true,
    })
    expect(
      result.current.portfolioPanelsData.dashboard.dashboardMetricRead?.valuation?.isIntraday
    ).toBe(true)

    rerender({
      holdings,
      portfolioReadings,
      marketPriceCache,
      todayMarketClock: { marketDate: '2026-12-29', minutes: 815, isWeekend: false },
    })

    expect(result.current.portfolioPanelsData.holdings.holdings[0]?.dayQuote?.current).toBe(false)
    expect(result.current.portfolioPanelsData.holdings.holdings[0]?.dayQuote?.intraday).toBeFalsy()
    expect(
      result.current.portfolioPanelsData.dashboard.dashboardMetricRead?.valuation?.isIntraday
    ).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it('M4: sharedStaleStatus ignores expired statistic-only target freshness (stays fresh)', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-30T04:00:00Z'))
  try {
    const url =
      'https://marketinfo.api.cnyes.com/mi/api/v1/financialIndicator/targetPrice/TWS:9901:STOCK'
    const { result } = renderComposer({
      holdingDossiers: [
        {
          code: '9901',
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
          freshness: { prices: 'fresh', fundamentals: 'fresh' },
        },
      ],
    })
    expect(result.current.portfolioPanelsData.overview.staleStatus).toBe('fresh')
    expect(result.current.portfolioPanelsData.holdingsTable.staleStatus).toBe('fresh')
    expect(result.current.portfolioPanelsData.daily.staleStatus).toBe('fresh')
  } finally {
    vi.useRealTimers()
  }
})

it('M4 control: sharedStaleStatus becomes stale when an owner-attested broker report is expired', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-30T04:00:00Z'))
  try {
    const sourceUrl = 'https://reports.example/9901'
    const { result } = renderComposer({
      holdingDossiers: [
        {
          code: '9901',
          targets: [
            {
              code: '9901',
              firm: '測試券商',
              target: 140,
              date: '2026-11-01',
              sourceUrl,
              provenance: {
                evidenceKind: 'owner-attested',
                ingestionChannel: 'owner-form',
                attestedBy: 'owner',
                attestationId: 'att-9901-stale',
                binding: {
                  code: '9901',
                  firm: '測試券商',
                  target: 140,
                  reportDate: '2026-11-01',
                  source: sourceUrl,
                },
              },
            },
          ],
          freshness: { prices: 'fresh', fundamentals: 'fresh' },
        },
      ],
    })
    expect(result.current.portfolioPanelsData.overview.staleStatus).toBe('stale')
    expect(result.current.portfolioPanelsData.holdingsTable.staleStatus).toBe('stale')
    expect(result.current.portfolioPanelsData.daily.staleStatus).toBe('stale')
  } finally {
    vi.useRealTimers()
  }
})
