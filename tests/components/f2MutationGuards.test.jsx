// @vitest-environment jsdom
import { createElement as h, useState } from 'react'
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePortfolioBootstrap } from '../../src/hooks/usePortfolioBootstrap.js'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import { usePortfolioPanelsContextComposer } from '../../src/hooks/usePortfolioPanelsContextComposer.js'
import { createPortfolioReadingsOwner } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import {
  __resetHoldingFinancialsCacheForTests,
  useHoldingFinancials,
} from '../../src/hooks/useHoldingFinancials.js'
import {
  __resetBodyLockForTests,
  OverlayProvider,
} from '../../src/components/common/AppOverlay.jsx'
import HoldingDetailPane from '../../src/components/holdings/HoldingDetailPane.jsx'
import { PricePositionBar } from '../../src/components/holdings/PricePositionBar.jsx'
import { MorningNoteSection } from '../../src/components/reports/MorningNoteSection.jsx'
import TradeWizardStep3Preview from '../../src/components/trade/TradeWizardStep3Preview.jsx'
import {
  __resetHoldingsCloudSyncRuntimeForTests,
  createCleanHoldingsSyncMeta,
  stableHashHoldingsForCloudSync,
  writeHoldingsSyncMeta,
} from '../../src/lib/holdingsSync.js'
import { __resetPortfolioRealtimeSyncForTests } from '../../src/lib/portfolioRealtimeSync.js'
import {
  createPersonalTargetOrigin,
  hasPersonalTargetOrigin,
} from '../../src/lib/targetProvenance.js'
import { OWNER_PORTFOLIO_ID, PORTFOLIO_VIEW_MODE } from '../../src/constants.js'
import { SWEEP_LEGACY_MORNING_NOTE, SWEEP_TOKENS } from '../lib/aggregateOnlySweepFixture.js'

function installRealStorage() {
  const map = new Map()
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(String(k), String(v)),
    removeItem: (k) => map.delete(String(k)),
    key: (i) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size
    },
    clear: () => map.clear(),
  }
  vi.stubGlobal('localStorage', storage)
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage })
  return map
}

function flushMicrotasks() {
  return new Promise((resolve) => {
    Promise.resolve()
      .then(() => Promise.resolve())
      .then(() => Promise.resolve())
      .then(resolve)
  })
}

afterEach(() => {
  __resetHoldingFinancialsCacheForTests()
  __resetHoldingsCloudSyncRuntimeForTests()
  __resetPortfolioRealtimeSyncForTests()
  __resetBodyLockForTests()
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('F2 Q8 mutation guards (all 11 surviving review mutations)', () => {
  it('Q8-1: startup bootstrap merges cloud targetOrigin into local holdings even when cloud hash matches local (!replaced)', async () => {
    const store = installRealStorage()
    const localRows = [
      { code: '9901', name: '甲股', qty: 1000, cost: 90, price: 100, targetPrice: 120 },
    ]
    const cloudRows = [
      {
        ...localRows[0],
        targetOrigin: createPersonalTargetOrigin('9901', 120),
      },
    ]
    writeHoldingsSyncMeta(OWNER_PORTFOLIO_ID, createCleanHoldingsSyncMeta('v1', localRows))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ holdings: cloudRows, version: 'v1' }),
      }))
    )

    const setHoldings = vi.fn()
    const savePortfolioData = vi.fn(async (pid, suffix, value) => {
      store.set(`pf-${pid}-${suffix}`, JSON.stringify(value))
    })
    const portfolioTransitionRef = {
      current: { isHydrating: false, fromPid: OWNER_PORTFOLIO_ID, toPid: OWNER_PORTFOLIO_ID },
    }
    const bootRuntimeRef = {
      current: {
        activePortfolioId: OWNER_PORTFOLIO_ID,
        marketPriceQuotes: { 9901: { price: 100 } },
        applyPortfolioSnapshot: vi.fn(),
        setPortfolios: vi.fn(),
        setActivePortfolioId: vi.fn(),
        setViewMode: vi.fn(),
        portfolioTransitionRef,
        getCurrentHoldings: () => localRows,
      },
    }

    renderHook(() =>
      usePortfolioBootstrap({
        bootRuntimeRef,
        portfolioTransitionRef,
        setReady: vi.fn(),
        setBootstrapState: vi.fn(),
        setCloudSync: vi.fn(),
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
        setHoldings,
        setStrategyBrain: vi.fn(),
        setNewsEvents: vi.fn(),
        setAnalysisHistory: vi.fn(),
        setAnalysisHistoryStatus: vi.fn(),
        setDailyReport: vi.fn(),
        setResearchHistory: vi.fn(),
        setResearchHistoryStatus: vi.fn(),
        setHoldingsSyncConflict: vi.fn(),
        restoreTabForPortfolio: vi.fn(),
        migrateLegacyPortfolioStorageIfNeeded: vi.fn().mockResolvedValue(false),
        seedDemoinsiderIfNeeded: vi.fn().mockResolvedValue(undefined),
        ensurePortfolioRegistry: vi.fn().mockResolvedValue({
          portfolios: [{ id: OWNER_PORTFOLIO_ID, name: '我' }],
          activePortfolioId: OWNER_PORTFOLIO_ID,
          viewMode: PORTFOLIO_VIEW_MODE,
        }),
        applyTradeBackfillPatchesIfNeeded: vi.fn().mockResolvedValue(0),
        loadPortfolioSnapshot: vi.fn().mockResolvedValue({
          holdings: localRows,
          analysisHistory: [],
          researchHistory: [],
          newsEvents: [],
          strategyBrain: null,
          dailyReport: null,
        }),
        readSyncAt: vi.fn().mockReturnValue(0),
        writeSyncAt: vi.fn(),
        normalizeHoldings: vi.fn((rows) => rows),
        buildHoldingPriceHints: vi.fn().mockReturnValue({}),
        getPortfolioFallback: vi.fn().mockReturnValue([]),
        savePortfolioData,
        normalizeStrategyBrain: vi.fn((v) => v),
        normalizeNewsEvents: vi.fn((v) => v),
        normalizeAnalysisHistoryEntries: vi.fn((v) => v),
        normalizeDailyReportEntry: vi.fn((v) => v),
      })
    )

    await waitFor(() => {
      const saved = JSON.parse(store.get('pf-me-holdings-v2') || 'null')
      expect(saved).toBeTruthy()
      expect(hasPersonalTargetOrigin(saved[0], '9901')).toBe(true)
    })
    expect(setHoldings).toHaveBeenCalled()
    const mergedArg = setHoldings.mock.calls.find(
      (call) => Array.isArray(call[0]) && hasPersonalTargetOrigin(call[0][0], '9901')
    )
    expect(mergedArg).toBeTruthy()
  })

  it('Q8-2: overwriteCloudWithLocal writes preserved cloud targetOrigin back to screen and localStorage', async () => {
    const store = installRealStorage()
    const start = [
      { code: '9901', name: '甲股', qty: 1000, cost: 90, price: 100, targetPrice: 120 },
    ]
    const host = [{ ...start[0], qty: 2000, targetOrigin: createPersonalTargetOrigin('9901', 120) }]
    writeHoldingsSyncMeta('me', {
      ...createCleanHoldingsSyncMeta('v1', start),
      dirty: true,
      conflict: {
        kind: 'concurrent',
        cloudVersion: 'v2',
        cloudFingerprint: stableHashHoldingsForCloudSync(host),
        detectedAt: '2026-12-30T00:00:00.000Z',
      },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        if (String(url) !== '/api/brain') {
          return { ok: true, status: 200, json: async () => ({ ok: true }) }
        }
        const body = JSON.parse(init.body)
        if (body.action === 'load-holdings') {
          return { ok: true, status: 200, json: async () => ({ holdings: host, version: 'v2' }) }
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, version: 'v3' }) }
      })
    )
    const savePortfolioData = vi.fn(async (pid, suffix, v) => {
      store.set(`pf-${pid}-${suffix}`, JSON.stringify(v))
    })

    const { result } = renderHook(() => {
      const [holdings, setHoldings] = useState(start)
      return {
        holdings,
        p: usePortfolioPersistence({
          activePortfolioId: 'me',
          canPersistPortfolioData: true,
          canUseCloud: true,
          tab: 'holdings',
          holdings,
          tradeLog: null,
          targets: null,
          fundamentals: null,
          watchlist: null,
          analystReports: null,
          reportRefreshMeta: null,
          holdingDossiers: [],
          newsEvents: null,
          analysisHistory: null,
          dailyReport: null,
          reversalConditions: null,
          strategyBrain: null,
          brainValidation: null,
          researchHistory: null,
          portfolioNotes: null,
          marketPriceCache: { prices: {} },
          marketPriceSync: null,
          setHoldingDossiers: vi.fn(),
          setAnalysisHistory: vi.fn(),
          setAnalysisHistoryStatus: vi.fn(),
          setDailyReport: vi.fn(),
          setResearchHistory: vi.fn(),
          setResearchHistoryStatus: vi.fn(),
          setHoldings,
          setHoldingsSyncConflict: vi.fn(),
          setSaved: vi.fn(),
          cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
          cloudSaveTimersRef: { current: {} },
          normalizeHoldings: vi.fn((rows) => rows),
          savePortfolioData,
          buildHoldingDossiers: vi.fn(() => []),
          applyMarketQuotesToHoldings: vi.fn((rows) => rows),
          normalizeHoldingDossiers: vi.fn((rows) => rows || []),
          normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
          normalizeDailyReportEntry: vi.fn((row) => row),
          readSyncAt: vi.fn().mockReturnValue(0),
          writeSyncAt: vi.fn(),
        }),
      }
    })

    await act(async () => {
      await flushMicrotasks()
      await result.current.p.overwriteCloudWithLocal()
      await flushMicrotasks()
    })

    expect(hasPersonalTargetOrigin(result.current.holdings[0], '9901')).toBe(true)
    const persisted = JSON.parse(store.get('pf-me-holdings-v2') || 'null')
    expect(persisted).toBeTruthy()
    expect(hasPersonalTargetOrigin(persisted[0], '9901')).toBe(true)
  })

  it('Q8-3: HoldingDetailPane hides 這是我設的 when readOnly=true and shows it when readOnly=false', () => {
    const detail = {
      code: '9901',
      displayName: '甲股',
      pillarStatus: 'intact',
      position: {
        code: '9901',
        qty: 1000,
        cost: 90,
        price: 100,
        targetPrice: 120,
        value: 100000,
        pnl: 10000,
        pct: 11.11,
      },
      valuation: { currentPrice: 100, targetPrice: 120 },
      targetDossier: { code: '9901', targets: {} },
      freshness: { statuses: {} },
      thesis: { text: '', pillars: [] },
      recentDailyMentions: [],
      relatedEvents: [],
    }
    const ro = render(
      h(
        OverlayProvider,
        null,
        h(HoldingDetailPane, {
          detail,
          open: true,
          viewMode: 'retail',
          readOnly: true,
          onClose: () => {},
          onUpdateTarget: vi.fn(),
        })
      )
    )
    expect(ro.baseElement.textContent).toContain('甲股')
    expect(ro.baseElement.textContent).not.toContain('這是我設的')
    expect(screen.queryByRole('button', { name: '這是我設的' })).toBeNull()
    ro.unmount()

    const rw = render(
      h(
        OverlayProvider,
        null,
        h(HoldingDetailPane, {
          detail,
          open: true,
          viewMode: 'retail',
          readOnly: false,
          onClose: () => {},
          onUpdateTarget: vi.fn(),
        })
      )
    )
    expect(rw.baseElement.textContent).toContain('甲股')
    expect(screen.getByRole('button', { name: '這是我設的' })).toBeTruthy()
    rw.unmount()
  })

  it('Q8-4 & Q8-5: TradeWizardStep3Preview hides 前：/後： and 新標的 in aggregate-only mode and shows them otherwise', () => {
    const preview = {
      trades: [{ code: '9901', name: '甲股', action: '買進', qty: 1000, price: 100 }],
      changes: [
        {
          code: '9901',
          name: '甲股',
          beforeQty: 0,
          afterQty: 1000,
          beforeValue: 0,
          afterValue: 100000,
        },
      ],
      after: [{ code: '9901', qty: 1000, value: 100000 }],
      realizedPnl: 0,
      realizedUnknownCount: 0,
      blockReasons: [],
    }
    const agg = render(
      h(TradeWizardStep3Preview, {
        preview,
        onBack: () => {},
        onApply: () => {},
        onRequestDisclaimer: () => {},
        disclaimerAcked: true,
        aggregateOnly: true,
      })
    )
    expect(agg.container.textContent).not.toContain('前：')
    expect(agg.container.textContent).not.toContain('後：')
    expect(agg.container.textContent).not.toContain('新標的')
    expect(agg.container.querySelector('[data-testid="trade-diff-new"]')).toBeNull()
    agg.unmount()

    const normal = render(
      h(TradeWizardStep3Preview, {
        preview,
        onBack: () => {},
        onApply: () => {},
        onRequestDisclaimer: () => {},
        disclaimerAcked: true,
        aggregateOnly: false,
      })
    )
    expect(normal.container.textContent).toContain('前：')
    expect(normal.container.textContent).toContain('後：')
    expect(normal.container.textContent).toContain('新標的')
    expect(normal.container.querySelector('[data-testid="trade-diff-new"]')).not.toBeNull()
    normal.unmount()
  })

  it('Q8-6 & Q8-7: usePortfolioPanelsContextComposer hides focus, attentionSummary, and refreshBacklogItems in aggregate-only mode', () => {
    const makeTradeCapture = () => ({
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
    })

    const buildContext = (renderViewMode) => {
      const pid = renderViewMode === 'insider-compressed' ? 'demoinsider' : 'alpha'
      const owner = createPortfolioReadingsOwner({ activePortfolioId: pid })
      const token = owner.begin(pid, ['analysisHistory'], { foreground: true })
      owner.acceptEvent(token, 'analysisHistory', null)
      const { result } = renderHook(() =>
        usePortfolioPanelsContextComposer({
          portfolioReadings: owner.getSnapshot(),
          activePortfolioId: pid,
          overviewPortfolios: [],
          overviewTotalValue: 0,
          overviewTotalPnl: 0,
          overviewDuplicateHoldings: [],
          overviewPendingItems: [],
          holdings: [{ code: '9901', name: '甲股', qty: 1000, cost: 90, price: 100 }],
          watchlist: [{ code: '9911', name: '觀察股', entryPrice: 120 }],
          holdingDossiers: [],
          totalVal: 100000,
          totalCost: 90000,
          todayTotalPnl: 1000,
          todayPnlHasPriceData: true,
          todayPnlIsStale: false,
          urgentCount: 0,
          todayAlertSummary: '甲股提醒',
          winners: [],
          losers: [],
          top5: [],
          holdingsIntegrityIssues: [],
          showReversal: false,
          reversalConditions: [],
          reviewingEvent: null,
          attentionCount: 2,
          attentionSummary: '甲股 需注意',
          pendingCount: 0,
          targetUpdateCount: 1,
          scanQuery: '',
          scanFilter: 'all',
          sortBy: 'code',
          expandedStock: null,
          detailStockCode: null,
          watchlistFocus: {
            item: { code: '9911', name: '觀察股' },
            summary: '觀察股接近進場',
            upside: 2.5,
          },
          watchlistRows: [],
          filterType: '全部',
          filteredEvents: [],
          catalystFilter: 'all',
          morningNote: null,
          dailySnapshotStatus: null,
          dailyReport: { date: '2026/12/24', aiInsight: '甲股走強' },
          analysisHistory: [],
          analyzing: false,
          analyzeStep: '',
          stressResult: null,
          stressTesting: false,
          dailyExpanded: false,
          newsEvents: [],
          dataRefreshRows: [{ code: '9901', targetStatus: 'missing' }],
          tradeCapture: makeTradeCapture(),
          setDetailStockCode: vi.fn(),
          setExpandedStock: vi.fn(),
          setTab: vi.fn(),
          refreshAnalystReports: vi.fn(),
          renderViewMode,
        })
      )
      return result.current.portfolioPanelsData.events.operatingContext
    }

    const aggCtx = buildContext('insider-compressed')
    expect(aggCtx.focus).toBeNull()
    expect(aggCtx.attentionSummary).toBe('')
    expect(aggCtx.refreshBacklogItems).toEqual([])
    expect(aggCtx.latestInsightSummary).toBeNull()

    const normalCtx = buildContext('retail')
    expect(normalCtx.focus?.code).toBe('9911')
    expect(normalCtx.attentionSummary).toBe('甲股 需注意')
    expect(normalCtx.refreshBacklogItems.length).toBe(1)
    expect(normalCtx.latestInsightSummary).toBe('甲股走強')
  })

  it('Q8-8: MorningNoteSection uses aggregate-only redaction in insider-compressed mode and renders prose in retail mode', () => {
    const agg = render(
      h(MorningNoteSection, {
        morningNote: SWEEP_LEGACY_MORNING_NOTE,
        viewMode: 'insider-compressed',
        holdings: [{ code: SWEEP_TOKENS.holdingMain.code, name: SWEEP_TOKENS.holdingMain.name }],
      })
    )
    expect(agg.container.textContent).not.toContain(SWEEP_TOKENS.legacyMorning.name)
    expect(agg.container.textContent).toContain('美國 CPI 公布')
    agg.unmount()

    const normal = render(
      h(MorningNoteSection, {
        morningNote: SWEEP_LEGACY_MORNING_NOTE,
        viewMode: 'retail',
        holdings: [{ code: SWEEP_TOKENS.holdingMain.code, name: SWEEP_TOKENS.holdingMain.name }],
      })
    )
    expect(normal.container.textContent).toContain(SWEEP_TOKENS.legacyMorning.name)
    normal.unmount()
  })

  it('Q8-9: PricePositionBar switches short-window label strictly between 199 and 200 trading days', () => {
    const short199 = render(
      h(PricePositionBar, {
        low52w: 70,
        high52w: 110,
        cost: 85,
        currentPrice: 95,
        targetPrice: 120,
        rangeSampleCount: 199,
      })
    )
    expect(short199.container.textContent).toContain('近 199 天最低')
    expect(short199.container.textContent).not.toContain('52W 低')
    short199.unmount()

    const full200 = render(
      h(PricePositionBar, {
        low52w: 70,
        high52w: 110,
        cost: 85,
        currentPrice: 95,
        targetPrice: 120,
        rangeSampleCount: 200,
      })
    )
    expect(full200.container.textContent).toContain('52W 低')
    expect(full200.container.textContent).not.toContain('近 200 天最低')
    full200.unmount()
  })

  it('Q8-10: useHoldingFinancials caches resolved responses so mounting twice only fetches once', async () => {
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ date: '2026-09-30', type: 'EPS', value: 10 }] }),
    }))
    vi.stubGlobal('fetch', fetchSpy)

    const first = renderHook(() => useHoldingFinancials('9901'))
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    first.unmount()

    const second = renderHook(() => useHoldingFinancials('9901'))
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    second.unmount()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('Q8-11: useHoldingFinancials passes an AbortSignal and settles as error on timeout', async () => {
    vi.useFakeTimers()
    let seenSignal = null
    vi.stubGlobal(
      'fetch',
      vi.fn((_url, init) => {
        seenSignal = init?.signal ?? null
        return new Promise((_resolve, reject) => {
          seenSignal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          )
        })
      })
    )

    const { result } = renderHook(() => useHoldingFinancials('9902'))
    expect(seenSignal).toBeTruthy()
    expect(seenSignal.aborted).toBe(false)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_001)
      await Promise.resolve()
    })

    expect(seenSignal.aborted).toBe(true)
    expect(result.current.status).toBe('error')
  })
})
