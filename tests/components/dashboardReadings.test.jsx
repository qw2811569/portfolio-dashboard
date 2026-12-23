// @vitest-environment jsdom
// @ts-check
import { JSDOM } from 'jsdom'
import { createElement as h, useMemo, useRef, useState } from 'react'
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DashboardPanel } from '../../src/components/overview/DashboardPanel.jsx'
import { useAppRuntimeCoreLifecycle } from '../../src/hooks/useAppRuntimeCoreLifecycle.js'
import { __resetPortfolioRealtimeSyncForTests } from '../../src/lib/portfolioRealtimeSync.js'
import { usePortfolioBootstrap } from '../../src/hooks/usePortfolioBootstrap.js'
import { usePortfolioSnapshotRuntime } from '../../src/hooks/usePortfolioSnapshotRuntime.js'
import { createCleanHoldingsSyncMeta } from '../../src/lib/holdingsSync.js'
import { usePortfolioReadingsRuntime } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import { composePortfolioPanelsReadingsTransport } from '../../src/hooks/useAppRuntimeComposer.panels.js'
import { composePortfolioDerivedDataInput } from '../../src/hooks/useAppRuntimeComposer.derived.js'
import { usePortfolioDerivedData } from '../../src/hooks/usePortfolioDerivedData.js'
import {
  APP_RUNTIME_CORE_LIFECYCLE_HELPERS,
  APP_RUNTIME_WORKFLOW_HELPERS,
} from '../../src/hooks/useAppRuntimeHelperCatalog.js'
import * as portfolioConstants from '../../src/constants.js'
import * as datetime from '../../src/lib/datetime.js'
import { getHoldingMarketValue } from '../../src/lib/holdings.js'
import { C } from '../../src/theme.js'

const helpers = {
  ...APP_RUNTIME_CORE_LIFECYCLE_HELPERS,
  ...APP_RUNTIME_WORKFLOW_HELPERS,
  ...datetime,
  getHoldingMarketValue,
}

function useDashboardView(legacy, runtime, dashboardProps) {
  const derived = usePortfolioDerivedData(
    composePortfolioDerivedDataInput({
      data: {
        ...legacy,
        portfolioReadings: runtime,
        activePortfolioId: legacy.portfolioId,
        watchlist: [],
        holdingDossiers: [],
        targets: {},
        fundamentals: {},
        analystReports: {},
        theses: [],
        newsEvents: [],
        researchHistory: [],
        portfolioSummaries: [],
        portfolioNotes: {},
        reportRefreshMeta: {},
        viewMode: portfolioConstants.PORTFOLIO_VIEW_MODE,
      },
      helperFns: helpers,
      constants: { ...portfolioConstants, STOCK_META: {}, C },
    })
  )
  const panels = composePortfolioPanelsReadingsTransport(
    {
      dashboard: {
        ...legacy,
        ...dashboardProps,
        totalVal: derived.totalVal,
        totalCost: derived.totalCost,
        todayTotalPnl: derived.todayTotalPnl,
        todayRetPct: derived.todayRetPct,
        todayPnlHasPriceData: derived.todayPnlHasPriceData,
      },
    },
    runtime
  )
  return { panel: h(DashboardPanel, panels.dashboard), metrics: derived }
}

// Real typed localStorage read → subscribed hook → production composer → real panel.
// Keep the legacy projection until the read settles, as loadPortfolio does.
// No mock of readings, composer, DashboardPanel or its children.
function mountDashboard(
  initialPid = 'me',
  dashboardProps = { attentionCount: 3, latestInsight: 'R3 已確認持倉摘要' },
  transport = (readings) => readings
) {
  let runtime
  let metrics
  let apply
  let applySnapshot
  let updateHoldings
  function Harness() {
    runtime = usePortfolioReadingsRuntime()
    const [legacy, setLegacy] = useState({ portfolioId: initialPid, holdings: [] })
    apply = (pid) => setLegacy({ portfolioId: pid, ...runtime.owner.getPortfolio(pid).legacy })
    applySnapshot = (snapshot) => setLegacy(snapshot)
    updateHoldings = (holdings) => setLegacy((previous) => ({ ...previous, holdings }))
    const dashboard = useDashboardView(legacy, transport(runtime), dashboardProps)
    metrics = dashboard.metrics
    return dashboard.panel
  }
  const view = render(h(Harness))
  return {
    ...view,
    applySnapshot(snapshot) {
      applySnapshot(snapshot)
    },
    updateHoldings(holdings) {
      updateHoldings(holdings)
    },
    get readings() {
      return runtime
    },
    get metrics() {
      return metrics
    },
    apply(pid) {
      act(() => apply(pid))
    },
    async load(pid = 'me') {
      await act(async () => {
        await runtime.owner.load(pid, { foreground: true })
        apply(pid)
      })
    },
    start(pid = 'me') {
      let pending
      act(() => {
        pending = runtime.owner.load(pid, { foreground: true })
      })
      return async (applyResult = true) => {
        await act(async () => {
          await pending
          if (applyResult) apply(pid)
        })
      }
    },
  }
}

function observe(view, label) {
  const output = {
    label,
    status: view.readings.fields.holdings?.latestAttempt?.status ?? 'idle',
    selected: view.readings.fields.holdings?.selected?.status ?? null,
    latestRequestId: view.readings.fields.holdings?.latestAttempt?.requestId,
    selectedRequestId: view.readings.fields.holdings?.selected?.requestId,
    endorsedRequestId: view.readings.fields.holdings?.latestAttempt?.selectedRequestId,
    fieldDataVersion: view.readings.fields.holdings?.dataVersion,
    selectedDataVersion: view.readings.fields.holdings?.selected?.dataVersion,
    endorsedDataVersion: view.readings.fields.holdings?.latestAttempt?.selectedDataVersion,
    activePortfolioId: view.readings.activePortfolioId,
    producer: {
      todayTotalPnl: view.metrics.todayTotalPnl,
      todayRetPct: view.metrics.todayRetPct,
      todayPnlHasPriceData: view.metrics.todayPnlHasPriceData,
    },
    legacyHoldings: view.readings.byPortfolio[view.readings.activePortfolioId]?.legacy.holdings,
    empty: Boolean(view.container.querySelector('[data-empty-state="holdings"]')),
    pnl: view.container.querySelector('[data-testid="dashboard-today-pnl-value"]')?.textContent,
    assets: view.container.querySelector('[data-testid="dashboard-total-assets-value"]')
      ?.textContent,
    pullquote: view.container.querySelector('.editorial-pullquote')?.textContent,
    headline: view.container.querySelector('[data-testid="dashboard-headline"]')?.textContent,
    attention: view.container.querySelector('[data-testid="dashboard-attention-count-value"]')
      ?.textContent,
    attentionHelper: view.container.querySelector(
      '[data-testid="dashboard-attention-count-value-helper"]'
    )?.textContent,
    attentionColor: view.container.querySelector('[data-testid="dashboard-attention-count-value"]')
      ?.style.color,
    priorityMounted: Boolean(view.container.querySelector('[data-testid^="today-priority-"]')),
    morningMounted: Boolean(
      view.container.querySelector('[data-testid="dashboard-morning-note-shell"]')
    ),
    recapMounted: Boolean(view.container.querySelector('.dashboard-recap-section')),
    aiMounted: view.container.textContent.includes('R3 已確認持倉摘要'),
  }
  console.info('ISSUE_1419_WITNESS', JSON.stringify(output))
  return output
}

function expectNoSummaries(view) {
  expect(view.container.querySelector('[data-testid^="today-priority-"]')).toBeNull()
  expect(view.container.querySelector('[data-testid="dashboard-morning-note-shell"]')).toBeNull()
  expect(view.container.querySelector('.dashboard-recap-section')).toBeNull()
  expect(view.container.textContent).not.toContain('AI 快評')
  expect(view.container.textContent).not.toContain('R3 已確認持倉摘要')
}

function expectUnknown(view, label) {
  const output = observe(view, label)
  expect(output.empty).toBe(false)
  expect(output.pnl).toBe('—')
  expect(output.assets).toBe('—')
  expect(output.pullquote).toBe('目前沒有可核對的完整單日損益，先別據此判斷單日變動。')
  expect(view.container.querySelector('[data-testid="dashboard-headline"]')).toBeNull()
  expect(
    view.container.querySelector('[data-testid="dashboard-headline-confidence-chip"]')
  ).toBeNull()
  expect(view.container.querySelector('[data-testid="dashboard-hero-comparison-basis"]')).toBeNull()
  expect(
    view.container.querySelector('[data-testid="dashboard-today-pnl-metric"]')?.textContent
  ).toBe('—')
  expect(
    view.container.querySelector('[data-testid="dashboard-today-pnl-metric-helper"]')?.textContent
  ).toBe('目前無法確認這格的數字，先別據此判斷。')
  expect(
    view.container.querySelector('[data-testid="dashboard-total-assets-value-helper"]')?.textContent
  ).toBe('目前無法確認持倉，先別據此判斷曝險。')
  expect(
    view.container.querySelector('[data-testid="dashboard-attention-count-value"]')
  ).toHaveTextContent(/^—$/)
  expect(
    view.container.querySelector('[data-testid="dashboard-attention-count-value-helper"]')
  ).toHaveTextContent(/^目前無法確認待處理的數量。$/)
  expect(
    view.container.querySelector('[data-testid="dashboard-attention-count-value"]')
  ).toHaveStyle({ color: C.textMute })
  expectNoSummaries(view)
  expect(view.container.textContent).not.toMatch(/順風帶|上傳成交|今天都已對齊/)
  expect(view.container.textContent).toContain('目前無法確認持倉，先別據此判斷曝險。')
  expect(view.container.textContent).toContain('目前無法確認持倉，先別據此判斷風險。')
}

function bootstrapProps(owner, pid, overrides = {}) {
  return {
    readingsOwner: owner,
    bootRuntimeRef: {
      current: {
        activePortfolioId: pid,
        marketPriceQuotes: null,
        applyPortfolioSnapshot: overrides.applyPortfolioSnapshot,
        setPortfolios: vi.fn(),
        setActivePortfolioId: vi.fn(),
        setViewMode: vi.fn(),
        portfolioTransitionRef: { current: { isHydrating: false, fromPid: pid, toPid: pid } },
      },
    },
    setReady: vi.fn(),
    setBootstrapState: vi.fn(),
    setCloudSync: vi.fn(),
    cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
    setHoldings: vi.fn(),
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
      portfolios: [{ id: pid, name: 'x' }],
      activePortfolioId: pid,
      viewMode: portfolioConstants.PORTFOLIO_VIEW_MODE,
    }),
    applyTradeBackfillPatchesIfNeeded: vi.fn().mockResolvedValue(0),
    readSyncAt: vi.fn().mockReturnValue(Date.now()),
    writeSyncAt: vi.fn(),
    normalizeHoldings: (rows) => rows,
    buildHoldingPriceHints: () => ({}),
    getPortfolioFallback: () => [],
    savePortfolioData: vi.fn(),
    normalizeStrategyBrain: (v) => v,
    normalizeNewsEvents: (v) => v,
    normalizeAnalysisHistoryEntries: (v) => v,
    normalizeDailyReportEntry: (v) => v,
    ...overrides,
  }
}

// Exercise the actual conflict action and cross-tab listener, including their
// subscribed owner and legacy state. Only unrelated registry/migration work and
// external HTTP are bounded; no copied begin/settle or certification predicate.
function mountCoreDashboard() {
  let core
  let metrics
  function Harness() {
    const [state, setState] = useState(() => ({
      ...Object.fromEntries(
        portfolioConstants.PORTFOLIO_STORAGE_FIELDS.map((field) => [
          field.alias,
          field.emptyFallback(),
        ])
      ),
      ready: false,
      tab: 'holdings',
      brainValidation: {},
      analysisHistoryStatus: { status: 'idle' },
      researchHistoryStatus: { status: 'idle' },
    }))
    const setters = useMemo(
      () =>
        Object.fromEntries(
          [...Object.keys(state), 'bootstrapState', 'cloudSync', 'holdingsSyncConflict'].map(
            (field) => [
              `set${field[0].toUpperCase()}${field.slice(1)}`,
              (value) =>
                setState((previous) => ({
                  ...previous,
                  [field]: typeof value === 'function' ? value(previous[field]) : value,
                })),
            ]
          )
        ),
      []
    )
    const refs = {
      activePortfolioIdRef: useRef('me'),
      viewModeRef: useRef('portfolio'),
      portfoliosRef: useRef([]),
      portfolioSetterRef: useRef({}),
      bootRuntimeRef: useRef(null),
      cloudSyncStateRef: useRef({ enabled: false, syncedAt: 0 }),
      cloudSaveTimersRef: useRef({}),
    }
    const bounded = useMemo(
      () => ({
        helpers: {
          ...helpers,
          migrateLegacyPortfolioStorageIfNeeded: async () => {},
          seedDemoinsiderIfNeeded: async () => {},
          applyTradeBackfillPatchesIfNeeded: async () => 0,
          ensurePortfolioRegistry: async () => ({
            portfolios: [{ id: 'me', name: '我' }],
            activePortfolioId: 'me',
            viewMode: 'portfolio',
          }),
        },
        ui: {
          restoreTabForPortfolio: () => {},
          resetTransientUiState: () => {},
          setReviewingEvent: () => {},
          setReviewForm: () => {},
        },
        runtime: { flashSaved: () => {}, requestAppConfirmation: () => {} },
      }),
      []
    )
    core = useAppRuntimeCoreLifecycle({ state, setters, refs, ...bounded })
    const dashboard = useDashboardView(
      { ...state, portfolioId: core.activePortfolioId },
      core.portfolioReadings,
      { attentionCount: 3, latestInsight: 'R3 已確認持倉摘要' }
    )
    metrics = dashboard.metrics
    return dashboard.panel
  }
  return {
    ...render(h(Harness)),
    get core() {
      return core
    },
    get readings() {
      return core.portfolioReadings
    },
    get metrics() {
      return metrics
    },
  }
}

function expectPricedSummaries(view, label) {
  const output = observe(view, label)
  expect(output.empty).toBe(false)
  expect(output.assets).toBe('120')
  expect(output.priorityMounted).toBe(true)
  expect(output.morningMounted).toBe(true)
  expect(output.recapMounted).toBe(true)
  expect(output.aiMounted).toBe(true)
}

describe('#1419 R5 real conflict action and cross-tab reads', () => {
  let dom
  const priced = [{ code: '2330', name: '台積電', qty: 1, cost: 100, price: 120 }]
  beforeEach(() => {
    dom = new JSDOM('', { url: 'http://127.0.0.1:3002' })
    vi.stubGlobal('localStorage', dom.window.localStorage)
    for (const field of portfolioConstants.PORTFOLIO_STORAGE_FIELDS)
      localStorage.setItem(`pf-me-${field.suffix}`, JSON.stringify(field.emptyFallback()))
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      /** @type {Response} */ ({ ok: false, status: 503, json: async () => ({}) })
    )
  })
  afterEach(() => {
    cleanup()
    __resetPortfolioRealtimeSyncForTests()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    dom.window.close()
  })

  for (const rows of [priced, []]) {
    it(`R5-N5 real adoptCloudHoldings deferred preserves confirmed ${rows.length ? 'priced summaries' : 'empty state'}`, async () => {
      localStorage.setItem('pf-me-holdings-v2', JSON.stringify(rows))
      const view = mountCoreDashboard()
      await waitFor(() =>
        expect(view.readings.fields.holdings?.latestAttempt?.status).toBe('failed')
      )
      expect(view.readings.fields.holdings.latestAttempt.reason).toBe('bootstrap-cloud')
      await act(async () => {})
      if (rows.length) expectPricedSummaries(view, 'before explicit adopt')
      else expect(observe(view, 'empty before explicit adopt').empty).toBe(true)
      const before = localStorage.getItem('pf-me-holdings-v2')
      // Hold the real HTTP boundary to verify loading independently of failure.
      let rejectCloud
      vi.mocked(fetch).mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectCloud = reject
          })
      )
      let pending
      act(() => {
        pending = view.core.holdingsSyncActions.adoptCloudHoldings()
      })
      expect(view.readings.fields.holdings.latestAttempt.status).toBe('loading')
      expect(observe(view, 'explicit adopt loading').assets).toBe('—')
      expectNoSummaries(view)
      await act(async () => {
        rejectCloud(new TypeError('Failed to fetch'))
        expect((await pending).status).toBe('deferred')
      })
      expect(localStorage.getItem('pf-me-holdings-v2')).toBe(before)
      const field = view.readings.fields.holdings
      expect(field.latestAttempt.reason).toBe('adopt-cloud')
      expect(field.latestAttempt.status).toBe('failed')
      expect(view.core.readingsOwner.canPersist('me', 'holdings')).toBe(true)
      if (rows.length) expectPricedSummaries(view, 'explicit adopt deferred')
      else {
        expect(observe(view, 'empty explicit adopt deferred').empty).toBe(true)
        expect(view.container.textContent).toContain('上傳成交')
        expect(view.container.querySelector('[data-testid="dashboard-poster-hero"]')).toBeNull()
      }
      expect(field.selectionReadConfirmed).toBe(true)
      expect(field.latestAttempt.selectedRequestId).toBe(field.selected.requestId)
      expect(field.latestAttempt.selectedDataVersion).toBe(field.selected.dataVersion)
    })
  }

  for (const pendingAdoption of [false, true]) {
    it(`R5-N7 real realtime-storage corrupt read revokes a retained local book${pendingAdoption ? ' during adopt' : ' before adopt'}`, async () => {
      localStorage.setItem('pf-me-holdings-v2', JSON.stringify(priced))
      const view = mountCoreDashboard()
      await waitFor(() =>
        expect(view.readings.fields.holdings?.latestAttempt?.status).toBe('failed')
      )
      await act(async () => {})
      expectPricedSummaries(view, 'before corrupt cross-tab read')
      let pending
      let rejectCloud
      if (pendingAdoption) {
        vi.mocked(fetch).mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectCloud = reject
            })
        )
        act(() => {
          pending = view.core.holdingsSyncActions.adoptCloudHoldings()
        })
        expect(view.readings.fields.holdings.latestAttempt.status).toBe('loading')
      }
      const key = 'pf-me-holdings-v2'
      localStorage.setItem(key, '{}')
      await act(async () => {
        window.dispatchEvent(new StorageEvent('storage', { key }))
      })
      await waitFor(() =>
        expect(view.readings.fields.holdings.latestAttempt.reason).toBe('realtime-storage')
      )
      const field = view.readings.fields.holdings
      expect(field.latestAttempt.status).toBe('failed')
      expect(field.selected.status).toBe('confirmed')
      // The prior valid book remains as evidence, but no longer certifies exposure.
      const output = observe(view, 'corrupt cross-tab read')
      expect(output.assets).toBe('—')
      expect(output.attention).toBe('—')
      expect(output.empty).toBe(false)
      expectNoSummaries(view)
      expect(view.container.querySelector('[data-testid="dashboard-headline"]')).toBeNull()
      expect(
        view.container.querySelector('[data-testid="dashboard-headline-confidence-chip"]')
      ).toBeNull()
      expect(
        view.container.querySelector('[data-testid="dashboard-hero-comparison-basis"]')
      ).toBeNull()
      expect(field.selectionReadConfirmed).toBe(false)
      expect(field.latestAttempt.selectedRequestId).toBeNull()
      expect(field.latestAttempt.selectedDataVersion).toBeNull()
      await act(async () => {
        if (pendingAdoption) {
          rejectCloud(new TypeError('Failed to fetch'))
          expect((await pending).status).toBe('superseded')
        } else {
          expect((await view.core.holdingsSyncActions.adoptCloudHoldings()).status).toBe('deferred')
        }
      })
      const after = view.readings.fields.holdings
      expect(after.latestAttempt.reason).toBe(pendingAdoption ? 'realtime-storage' : 'adopt-cloud')
      expect(after.latestAttempt.status).toBe('failed')
      expect(after.selectionReadConfirmed).toBe(false)
      expect(after.latestAttempt.selectedRequestId).toBeNull()
      expect(after.latestAttempt.selectedDataVersion).toBeNull()
      expect(observe(view, 'local failure remains revoked after cloud failure').assets).toBe('—')
      expectNoSummaries(view)
    })
  }
})

describe('#1419 natural readings → composer → DashboardPanel', () => {
  let dom
  beforeEach(() => {
    dom = new JSDOM('', { url: 'http://127.0.0.1:3002' })
    vi.stubGlobal('localStorage', dom.window.localStorage)
    // External HTTP is the only substituted boundary; no model/API calls.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      /** @type {Response} */ ({ ok: false, status: 503, json: async () => ({}) })
    )
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    dom.window.close()
  })

  it('confirmed empty uses EmptyState with the real null daily PnL', async () => {
    localStorage.setItem('pf-me-holdings-v2', '[]')
    const view = mountDashboard()
    await view.load()
    const output = observe(view, 'confirmed-empty')
    expect(output.status).toBe('confirmed')
    expect(output.producer).toEqual({
      todayTotalPnl: null,
      todayRetPct: null,
      todayPnlHasPriceData: false,
    })
    expect(output.empty).toBe(true)
    expect(view.container.textContent).toContain('上傳成交')
    expect(view.container.querySelector('[data-testid="dashboard-poster-hero"]')).toBeNull()
  })

  it('failed read with legacy [] stays unknown, never confirmed empty or tailwind', async () => {
    localStorage.setItem('pf-me-holdings-v2', '{}')
    const view = mountDashboard()
    await view.load()
    expect(view.readings.fields.holdings.latestAttempt.status).toBe('failed')
    expect(view.readings.byPortfolio.me.legacy.holdings).toEqual([])
    expectUnknown(view, 'failed-legacy-empty')
  })

  it('loading before the first real read completes stays unknown', async () => {
    localStorage.setItem('pf-me-holdings-v2', '[]')
    const view = mountDashboard()
    const finish = view.start()
    expect(view.readings.fields.holdings.latestAttempt.status).toBe('loading')
    expectUnknown(view, 'loading')
    await finish()
    expect(observe(view, 'loading-complete').empty).toBe(true)
  })

  it('cached portfolio switch never reuses the old confirmed empty projection', async () => {
    localStorage.setItem('pf-me-holdings-v2', '[]')
    localStorage.setItem('pf-other-holdings-v2', '[]')
    const view = mountDashboard()
    await view.load('other')
    await view.load('me')
    const finish = view.start('other')
    expect(view.readings.activePortfolioId).toBe('other')
    expect(view.readings.fields.holdings.selected.status).toBe('confirmed')
    expectUnknown(view, 'switching-cached-other-with-me-props')
    await finish(false)
    expect(view.readings.fields.holdings.latestAttempt.status).toBe('confirmed')
    expectUnknown(view, 'switching-settled-other-with-me-props')
    view.apply('other')
    expect(observe(view, 'switching-complete').empty).toBe(true)
  })

  it('failed refresh retaining confirmed [] cannot offer upload or invent flat PnL', async () => {
    localStorage.setItem('pf-me-holdings-v2', '[]')
    const view = mountDashboard()
    await view.load()
    localStorage.setItem('pf-me-holdings-v2', '{}')
    await view.load()
    expect(view.readings.fields.holdings.selected.status).toBe('confirmed')
    expect(view.readings.fields.holdings.selectionReadConfirmed).toBe(false)
    expect(view.readings.fields.holdings.latestAttempt.selectedRequestId).toBeNull()
    expectUnknown(view, 'failed-refresh-retained-empty')
  })

  it('loading refresh retaining confirmed [] cannot offer upload', async () => {
    localStorage.setItem('pf-me-holdings-v2', '[]')
    const view = mountDashboard()
    await view.load()
    const finish = view.start()
    expect(view.readings.fields.holdings.selected.status).toBe('confirmed')
    expectUnknown(view, 'loading-refresh-retained-empty')
    await finish()
  })

  it('failed refresh retaining a priced confirmed holding preserves cumulative evidence', async () => {
    localStorage.setItem(
      'pf-me-holdings-v2',
      JSON.stringify([{ code: '2330', name: '台積電', qty: 1, cost: 100, price: 120 }])
    )
    const view = mountDashboard()
    await view.load()
    localStorage.setItem('pf-me-holdings-v2', '{}')
    await view.load()
    await act(async () => {})
    expectNoSummaries(view)
    const output = observe(view, 'failed-refresh-retained-priced')
    expect(output.empty).toBe(false)
    expect(output.assets).toBe('—')
    expect(output.pnl).toContain('20')
    expect(output.pullquote).toBe('上方是累積損益，不能當成單日變動。')
  })

  it('seed projection matching a retained real book cannot reuse its cumulative value', async () => {
    const rows = [{ code: '2330', qty: 1, cost: 100, price: 120 }]
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(rows))
    const view = mountDashboard()
    await view.load()
    expect(observe(view, 'before seed projection').pnl).toContain('20')
    localStorage.setItem(
      'pf-me-holdings-v2',
      JSON.stringify(rows.map((row) => ({ ...row, __seedFallback: true })))
    )
    await view.load()
    expect(view.readings.fields.holdings.latestAttempt.errorCode).toBe('seed-fallback')
    expect(view.readings.fields.holdings.selected.status).toBe('confirmed')
    expect(view.readings.byPortfolio.me.legacy.holdings[0].__seedFallback).toBe(true)
    expectUnknown(view, 'matching seed projection')
  })

  for (const key of ['selectedRequestId', 'selectedDataVersion']) {
    it(`a transport missing ${key} cannot certify a matching book`, async () => {
      localStorage.setItem(
        'pf-me-holdings-v2',
        JSON.stringify([{ code: '2330', qty: 1, cost: 100, price: 120 }])
      )
      // Defensive wire-contract witness, not a claimed production race: typed
      // identity must reach the consumer even when all displayed rows match.
      const view = mountDashboard('me', undefined, (readings) => ({
        ...readings,
        fields: {
          ...readings.fields,
          holdings: readings.fields.holdings && {
            ...readings.fields.holdings,
            latestAttempt: { ...readings.fields.holdings.latestAttempt, [key]: undefined },
          },
        },
      }))
      await view.load()
      expect(observe(view, `missing ${key}`).assets).toBe('—')
      expectNoSummaries(view)
    })
  }

  it('a settled new book cannot certify the previous legacy book during refresh', async () => {
    localStorage.setItem(
      'pf-me-holdings-v2',
      JSON.stringify([{ code: '2330', name: '台積電', qty: 1, cost: 100, price: 120 }])
    )
    const view = mountDashboard()
    await view.load()
    localStorage.setItem('pf-me-holdings-v2', '[]')
    const finish = view.start()
    await finish(false)
    expectUnknown(view, 'settled-empty-with-old-priced-book')
    view.apply('me')
    expect(observe(view, 'refreshed-book-applied').empty).toBe(true)
  })
})

// Production bootstrap + production snapshot loader + subscribed readings + production
// derived/composer + real DashboardPanel. Only HTTP/storage and unrelated boot side
// effects are bounded here; no copied begin/settle logic or mocked panel children.
describe('#1419 real usePortfolioBootstrap witnesses', () => {
  let dom
  beforeEach(() => {
    dom = new JSDOM('', { url: 'http://127.0.0.1:3002' })
    vi.stubGlobal('localStorage', dom.window.localStorage)
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    dom.window.close()
  })

  it('a missing holdings key uses seed display without certifying an empty book or totals', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      /** @type {Response} */ ({ ok: false, status: 503, json: async () => ({}) })
    )
    const view = mountDashboard('me')
    const props = bootstrapProps(view.readings.owner, 'me', {
      applyPortfolioSnapshot: view.applySnapshot,
    })
    renderHook(() => {
      const snapshot = usePortfolioSnapshotRuntime({ readingsOwner: view.readings.owner })
      usePortfolioBootstrap({ ...props, loadPortfolioSnapshot: snapshot.readPortfolioSnapshot })
    })
    await waitFor(() =>
      expect(props.bootRuntimeRef.current.portfolioTransitionRef.current.isHydrating).toBe(false)
    )
    await act(async () => {})
    expect(view.readings.fields.holdings.selected).toBeUndefined()
    expect(view.readings.fields.holdings.latestAttempt.status).toBe('failed')
    expectUnknown(view, 'bootstrap seed fallback')
  })

  const priced = [{ code: '2330', name: '台積電', qty: 1, cost: 100, price: 120 }]
  const other = [{ code: '2317', name: '鴻海', qty: 2, cost: 50, price: 80 }]
  for (const rows of [[], priced]) {
    it(`local read failure then cloud failure cannot certify retained ${rows.length ? 'priced' : 'empty'} holdings`, async () => {
      localStorage.setItem('pf-me-holdings-v2', JSON.stringify(rows))
      const view = mountDashboard('me')
      await view.load()
      localStorage.setItem('pf-me-holdings-v2', '{}')
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        /** @type {Response} */ ({ ok: false, status: 503, json: async () => ({}) })
      )
      const props = bootstrapProps(view.readings.owner, 'me', {
        applyPortfolioSnapshot: view.applySnapshot,
      })
      renderHook(() => {
        const snapshot = usePortfolioSnapshotRuntime({ readingsOwner: view.readings.owner })
        usePortfolioBootstrap({ ...props, loadPortfolioSnapshot: snapshot.readPortfolioSnapshot })
      })
      await waitFor(() =>
        expect(props.bootRuntimeRef.current.portfolioTransitionRef.current.isHydrating).toBe(false)
      )
      await act(async () => {})
      const field = view.readings.fields.holdings
      expect(field.selected.status).toBe('confirmed')
      expect(field.selectionReadConfirmed).toBe(false)
      expect(field.latestAttempt.status).toBe('failed')
      expect(field.latestAttempt.selectedRequestId).toBeNull()
      const output = observe(view, 'local read failed before cloud failure')
      expect(output.empty).toBe(false)
      expect(output.assets).toBe('—')
      expectNoSummaries(view)
    })
  }
  for (const scenario of [
    'non-owner backfill=0',
    'owner same fingerprint',
    'owner adopts cloud',
    'owner cloud 503',
    'owner cloud 401',
    'owner cloud offline',
    'owner cloud missing version',
    'owner conflict',
  ]) {
    for (const rows of [[], priced]) {
      it(`${scenario}: ${rows.length ? 'priced' : 'empty'} renders the settled boot outcome`, async () => {
        const pid = scenario.startsWith('non-owner') ? 'p-1' : 'me'
        const adopts = scenario === 'owner adopts cloud'
        const conflict = scenario === 'owner conflict'
        const failed = scenario.startsWith('owner cloud ')
        const missingVersion = scenario === 'owner cloud missing version'
        const status = scenario === 'owner cloud 401' ? 401 : 503
        // Adoption starts from the opposite confirmed local book, with a clean v1
        // baseline, and receives a newer v2. Conflict retains the original local book.
        const localRows = adopts ? (rows.length ? [] : other) : rows
        const cloudRows = conflict ? (rows.length ? [] : other) : rows
        localStorage.setItem(`pf-${pid}-holdings-v2`, JSON.stringify(localRows))
        if (adopts)
          localStorage.setItem(
            `pf-${pid}-holdings-sync-v1`,
            JSON.stringify(createCleanHoldingsSyncMeta('v1', helpers.normalizeHoldings(localRows)))
          )
        vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
          if (scenario === 'owner cloud offline') throw new TypeError('Failed to fetch')
          return /** @type {Response} */ ({
            ok: !failed || missingVersion,
            status: failed && !missingVersion ? status : 200,
            json: async () =>
              missingVersion
                ? { holdings: cloudRows }
                : { holdings: cloudRows, version: adopts ? 'v2' : 'v1' },
          })
        })
        const view = mountDashboard(pid)
        const props = bootstrapProps(view.readings.owner, pid, {
          applyPortfolioSnapshot: view.applySnapshot,
          setHoldings: view.updateHoldings,
          normalizeHoldings: helpers.normalizeHoldings,
          buildHoldingPriceHints: helpers.buildHoldingPriceHints,
          getPortfolioFallback: helpers.getPortfolioFallback,
          savePortfolioData: helpers.savePortfolioData,
          // Keep unrelated registry/backfill/migration work bounded.
          readSyncAt: () => Date.now(),
        })
        renderHook(() => {
          const snapshot = usePortfolioSnapshotRuntime({ readingsOwner: view.readings.owner })
          usePortfolioBootstrap({ ...props, loadPortfolioSnapshot: snapshot.readPortfolioSnapshot })
        })
        await waitFor(() => {
          expect(props.setReady).toHaveBeenCalledWith(true)
          expect(props.bootRuntimeRef.current.portfolioTransitionRef.current.isHydrating).toBe(
            false
          )
          expect(view.readings.fields.holdings.latestAttempt.status).not.toBe('loading')
        })
        await act(async () => {}) // drain the panel's already-settled HTTP effects
        const field = view.readings.fields.holdings
        expect(field.latestAttempt.reason).toBe(pid === 'me' ? 'bootstrap-cloud' : 'backfill')
        expect(field.latestAttempt.status).toBe(failed ? 'failed' : 'confirmed')
        if (failed)
          expect(field.latestAttempt.errorCode).toBe(
            missingVersion
              ? 'invalid-holdings-response'
              : scenario === 'owner cloud offline'
                ? 'Failed to fetch'
                : `http-${status}`
          )
        if (conflict)
          expect(props.setHoldingsSyncConflict).toHaveBeenCalledWith(
            expect.objectContaining({ kind: 'migration' })
          )
        const output = observe(view, `bootstrap ${scenario} ${rows.length ? 'priced' : 'empty'}`)
        if (!rows.length) {
          expect(output.empty).toBe(true)
          expect(view.container.textContent).toContain('上傳成交')
          expect(view.container.querySelector('[data-testid="dashboard-poster-hero"]')).toBeNull()
        } else {
          expect(output.empty).toBe(false)
          expect(output.assets).toBe('120')
          expect(
            view.container.querySelector('[data-testid="dashboard-total-assets-value-helper"]')
          ).toHaveTextContent('這些錢還在市場裡，會跟著漲跌')
          expect(view.container.querySelector('[data-testid^="today-priority-"]')).not.toBeNull()
          expect(
            view.container.querySelector('[data-testid="dashboard-morning-note-shell"]')
          ).not.toBeNull()
          expect(view.container.querySelector('.dashboard-recap-section')).not.toBeNull()
          expect(view.container.textContent).toContain('R3 已確認持倉摘要')
          // Quote writes bypass the readings owner in production; price changes
          // must retain the book's certification and render the updated number.
          act(() => view.updateHoldings(rows.map((row) => ({ ...row, price: 130 }))))
          expect(observe(view, `${scenario} after raw quote write`).assets).toBe('130')
        }
        expect(field.latestAttempt.selectedRequestId).toBe(field.selected.requestId)
        expect(field.latestAttempt.selectedDataVersion).toBe(field.selected.dataVersion)
      })
    }
  }
})

describe('fresh browser calendar fetch wiring', () => {
  let dom
  beforeEach(() => {
    vi.useFakeTimers()
    dom = new JSDOM('', { url: 'http://127.0.0.1:3002' })
    vi.stubGlobal('localStorage', dom.window.localStorage)
  })
  afterEach(() => {
    vi.useRealTimers()
    cleanup()
    __resetPortfolioRealtimeSyncForTests()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    dom.window.close()
  })

  it('sends no stock codes to /api/event-calendar while cloud holdings are still pending, even after a local edit', async () => {
    /** @type {string[]} */
    const calendarUrls = []
    /** @type {((value: Response) => void) | null} */
    let resolveLoadHoldings = null
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.startsWith('/api/event-calendar')) {
        calendarUrls.push(url)
        return /** @type {Response} */ ({
          ok: true,
          status: 200,
          json: async () => ({ events: [], sourceStatus: {} }),
        })
      }
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      if (body.action === 'load-holdings') {
        return new Promise((resolve) => {
          resolveLoadHoldings = resolve
        })
      }
      return /** @type {Response} */ ({
        ok: true,
        status: 200,
        json: async () => ({ events: [], history: [], reports: [], brain: null }),
      })
    })

    let core
    function Harness() {
      const [state, setState] = useState(() => ({
        ...Object.fromEntries(
          portfolioConstants.PORTFOLIO_STORAGE_FIELDS.map((field) => [
            field.alias,
            field.emptyFallback(),
          ])
        ),
        ready: false,
        cloudSync: false,
        tab: 'holdings',
        brainValidation: {},
        analysisHistoryStatus: { status: 'idle' },
        researchHistoryStatus: { status: 'idle' },
      }))
      const setters = useMemo(
        () =>
          Object.fromEntries(
            [...Object.keys(state), 'bootstrapState', 'cloudSync', 'holdingsSyncConflict'].map(
              (field) => [
                `set${field[0].toUpperCase()}${field.slice(1)}`,
                (value) =>
                  setState((previous) => ({
                    ...previous,
                    [field]: typeof value === 'function' ? value(previous[field]) : value,
                  })),
              ]
            )
          ),
        []
      )
      const refs = {
        activePortfolioIdRef: useRef('me'),
        viewModeRef: useRef('portfolio'),
        portfoliosRef: useRef([]),
        portfolioSetterRef: useRef({}),
        bootRuntimeRef: useRef(null),
        cloudSyncStateRef: useRef({ enabled: false, syncedAt: 0 }),
        cloudSaveTimersRef: useRef({}),
      }
      const bounded = useMemo(
        () => ({
          helpers: {
            ...helpers,
            migrateLegacyPortfolioStorageIfNeeded: async () => {},
            seedDemoinsiderIfNeeded: async () => {},
            applyTradeBackfillPatchesIfNeeded: async () => 0,
            ensurePortfolioRegistry: async () => ({
              portfolios: [{ id: 'me', name: '我' }],
              activePortfolioId: 'me',
              viewMode: 'portfolio',
            }),
          },
          ui: {
            restoreTabForPortfolio: () => {},
            resetTransientUiState: () => {},
            setReviewingEvent: () => {},
            setReviewForm: () => {},
          },
          runtime: { flashSaved: () => {}, requestAppConfirmation: () => {} },
        }),
        []
      )
      core = useAppRuntimeCoreLifecycle({ state, setters, refs, ...bounded })
      return null
    }

    render(h(Harness))
    await act(async () => {
      for (let i = 0; i < 50 && !resolveLoadHoldings; i += 1) {
        await Promise.resolve()
      }
    })
    expect(resolveLoadHoldings).not.toBeNull()

    // Edit one row while cloud is still unsettled so isUnverifiedBuiltInHoldings turns false;
    // only the cloudSettled: cloudSync wiring keeps /api/event-calendar market-wide.
    act(() => {
      core.fieldSetters.setHoldings((rows) =>
        (Array.isArray(rows) ? rows : []).map((row, index) =>
          index === 0 ? { ...row, qty: typeof row?.qty === 'number' ? row.qty + 1 : 1 } : row
        )
      )
    })

    await act(async () => {
      vi.advanceTimersByTime(5500)
      await Promise.resolve()
    })

    expect(calendarUrls.length).toBeGreaterThan(0)
    for (const reqUrl of calendarUrls) {
      const codes = new URL(reqUrl, 'http://127.0.0.1:3002').searchParams.get('codes')
      expect(codes || '').toBe('')
    }

    // Finish pending cloud fetch cleanly so nothing leaks across tests.
    const settleHoldings = resolveLoadHoldings
    if (settleHoldings) {
      await act(async () => {
        settleHoldings(
          /** @type {Response} */ ({
            ok: true,
            status: 200,
            json: async () => ({
              holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900 }],
              version: 'v1',
            }),
          })
        )
        await Promise.resolve()
      })
    }
  })
})
