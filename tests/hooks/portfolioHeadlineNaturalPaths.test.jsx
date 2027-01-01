// @ts-check
import { officialFixture, mis, response as quoteResponse } from '../fixtures/price-envelope.js'
import { useAppRuntimePortfolioDerivedData } from '../../src/hooks/useAppRuntimePortfolioDerivedData.js'
import { useAppRuntimeHeaderProps } from '../../src/hooks/useAppRuntimeHeaderProps.js'
import {
  PORTFOLIO_DERIVED_HELPERS,
  PORTFOLIO_DERIVED_CONSTANTS,
} from '../../src/hooks/useAppRuntime.js'
vi.mock('../../src/lib/reportRefreshRuntime.js', () => ({ buildReportRefreshCandidates: () => [] }))
vi.mock('../../src/lib/dataAdapters/finmindAdapter.js', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchStockDossierDataState: async () => ({ data: null, datasets: {} }),
}))
vi.mock('../../src/lib/dataAdapters/cronTargetsAdapter.js', () => ({
  fetchCronTargets: async () => null,
  isCronTargetUsable: () => false,
}))
import { act, renderHook, waitFor } from '@testing-library/react'
import { useMemo, useRef, useState } from 'react'
import { JSDOM } from 'jsdom'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PORTFOLIO_STORAGE_FIELDS } from '../../src/constants.js'
import { APP_RUNTIME_CORE_LIFECYCLE_HELPERS } from '../../src/hooks/useAppRuntimeHelperCatalog.js'
import { useAppRuntimeCoreLifecycle } from '../../src/hooks/useAppRuntimeCoreLifecycle.js'
import { __resetPortfolioRealtimeSyncForTests } from '../../src/lib/portfolioRealtimeSync.js'

const boundary = vi.hoisted(() => ({
  market: { marketPriceCache: null, marketPriceSync: null },
  owner: null,
  noop: () => {},
}))
// Instrument the real owner for a deferred read; its lifecycle and projections stay real.
vi.mock('../../src/hooks/usePortfolioReadingsRuntime.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    usePortfolioReadingsRuntime: () => {
      const runtime = actual.usePortfolioReadingsRuntime()
      boundary.owner = runtime.owner
      return runtime
    },
  }
})
vi.mock('../../src/hooks/useAutoEventCalendar.js', () => ({
  useAutoEventCalendar: () => ({ fetchAutoEvents: boundary.noop }),
}))
vi.mock('../../src/hooks/useDeferredAutoEventsFetch.js', () => ({
  useDeferredAutoEventsFetch: () => {},
}))
vi.mock('../../src/hooks/useTrackedStocksSync.js', () => ({ useTrackedStocksSync: () => {} }))
vi.mock('../../src/hooks/useWatchlistStorageSync.js', () => ({ useWatchlistStorageSync: () => {} }))
vi.mock('../../src/hooks/useEventLifecycleSync.js', () => ({ useEventLifecycleSync: () => {} }))
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((a, b) => {
    resolve = a
    reject = b
  })
  return { promise, resolve, reject }
}
const response = (data, ok = true, status = 200) => ({ ok, status, json: async () => data })

function useHarness(helpers, tab = 'holdings') {
  const [state, setState] = useState(() => ({
    ...Object.fromEntries(PORTFOLIO_STORAGE_FIELDS.map((f) => [f.alias, f.emptyFallback()])),
    ready: false,
    tab,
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
              setState((prev) => ({
                ...prev,
                [field]: typeof value === 'function' ? value(prev[field]) : value,
              })),
          ]
        )
      ),
    []
  )
  const activePortfolioIdRef = useRef('me')
  const viewModeRef = useRef('portfolio')
  const portfoliosRef = useRef([])
  const portfolioSetterRef = useRef({})
  const bootRuntimeRef = useRef(null)
  const cloudSyncStateRef = useRef({ enabled: false, syncedAt: 0 })
  const cloudSaveTimersRef = useRef({})
  const ui = useMemo(
    () => ({
      restoreTabForPortfolio: boundary.noop,
      resetTransientUiState: boundary.noop,
      setReviewingEvent: boundary.noop,
      setReviewForm: boundary.noop,
    }),
    []
  )
  const runtime = useMemo(
    () => ({ flashSaved: boundary.noop, requestAppConfirmation: boundary.noop }),
    []
  )
  const core = useAppRuntimeCoreLifecycle({
    state: { ...state, tab },
    setters,
    ui,
    runtime,
    refs: {
      activePortfolioIdRef,
      viewModeRef,
      portfoliosRef,
      portfolioSetterRef,
      bootRuntimeRef,
      cloudSyncStateRef,
      cloudSaveTimersRef,
    },
    helpers,
  })
  const derived = useAppRuntimePortfolioDerivedData({
    data: { ...state, ...core, runtimeTaipeiClock: { marketDate: '2026-10-07', minutes: 1000 } },
    helperFns: PORTFOLIO_DERIVED_HELPERS,
    constants: PORTFOLIO_DERIVED_CONSTANTS,
  })
  const header = useAppRuntimeHeaderProps({
    theme: {},
    sync: {},
    pnl: derived,
    portfolio: { readings: core.portfolioReadings },
    overview: {},
    notes: {},
    tabs: {},
    dialogs: {},
    constants: {},
  })
  return { ...core, state, rawSetters: setters, activePortfolioIdRef, header, derived }
}

describe('QD R2 bootstrap + real QP fetch + derived/header natural path (synthetic 2026-10-07(Wed))', () => {
  let dom
  let helpers
  let storage
  beforeEach(() => {
    dom = new JSDOM('', { url: 'https://portfolio.test/' })
    storage = dom.window.localStorage
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('crypto', webcrypto)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options) => {
        if (String(url).includes('/api/twse'))
          return quoteResponse({ msgArray: [mis()], serverToday: '2026-10-07' })
        if (String(url).includes('/api/close-price'))
          return quoteResponse(officialFixture({ 2330: 110 }))
        const action = options?.body ? JSON.parse(options.body).action : ''
        if (action === 'load-holdings') return response({ holdings: [], version: 'v1' })
        if (action === 'load-events') return response({ events: [] })
        if (String(url).includes('action=history')) return response({ history: [] })
        if (String(url).includes('research')) return response({ reports: [] })
        return response({ brain: null, ok: true, version: 'v2' })
      })
    )
    for (const pid of ['me', 'b', 'c'])
      for (const field of PORTFOLIO_STORAGE_FIELDS)
        storage.setItem(`pf-${pid}-${field.suffix}`, JSON.stringify(field.emptyFallback()))
    storage.setItem(
      'pf-me-holdings-v2',
      JSON.stringify([{ code: '2330', name: '台積電', qty: 1, cost: 100, price: 150 }])
    )
    helpers = {
      ...APP_RUNTIME_CORE_LIFECYCLE_HELPERS,
      migrateLegacyPortfolioStorageIfNeeded: async () => {},
      seedDemoinsiderIfNeeded: async () => {},
      applyTradeBackfillPatchesIfNeeded: async () => 0,
      ensurePortfolioRegistry: async () => ({
        portfolios: [
          { id: 'me', name: '我' },
          { id: 'b', name: 'B' },
          { id: 'c', name: 'C' },
        ],
        activePortfolioId: 'me',
        viewMode: 'portfolio',
      }),
    }
  })
  afterEach(() => {
    __resetPortfolioRealtimeSyncForTests()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    dom.window.close()
  })

  it('real bootstrap and price fetch carry delayed, LKG/current edits and incomplete scope to isolated composer', async () => {
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    expect(result.current.header.portfolioHeadlineEnvelope).toMatchObject({
      money: null,
      asOf: null,
      state: 'incomplete',
    })
    const gate = deferred()
    const originalFetch = fetch.getMockImplementation()
    fetch.mockImplementation((url, options) =>
      String(url).includes('/api/twse') ? gate.promise : originalFetch(url, options)
    )
    let task
    act(() => {
      task = result.current.syncPostClosePrices({ force: true, silent: false })
    })
    await waitFor(() => expect(result.current.portfolioReadings.priceRead.status).toBe('loading'))
    expect(result.current.header.portfolioHeadlineEnvelope).toMatchObject({
      state: 'loading',
      asOf: null,
    })
    await act(async () => {
      gate.resolve(quoteResponse({ msgArray: [mis()], serverToday: '2026-10-07' }))
      await task
    })
    expect(result.current.header.portfolioHeadlineEnvelope).toMatchObject({
      money: 10,
      percent: 10,
      asOf: '2026-10-07',
    })
    const selectedPrice = result.current.header.portfolioHeadlineEnvelope.priceVersion
    act(() =>
      result.current.fieldSetters.setHoldings([
        { code: '2330', qty: 3, cost: 120, price: 999, pnl: 8888 },
      ])
    )
    await waitFor(() => expect(result.current.header.portfolioHeadlineEnvelope.money).toBe(-30))
    fetch.mockImplementation((url, options) =>
      /\/api\/(twse|close-price)/.test(String(url))
        ? quoteResponse({ msgArray: [] })
        : originalFetch(url, options)
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ force: true, silent: false })
    })
    expect(result.current.header.portfolioHeadlineEnvelope).toMatchObject({
      money: -30,
      updateFailure: true,
      priceVersion: selectedPrice,
      asOf: '2026-10-07',
    })
    const retryGate = deferred()
    fetch.mockImplementation((url, options) =>
      String(url).includes('/api/twse') ? retryGate.promise : originalFetch(url, options)
    )
    let retry
    act(() => {
      retry = result.current.syncPostClosePrices({ force: true, silent: false })
    })
    await waitFor(() => expect(result.current.portfolioReadings.priceRead.status).toBe('loading'))
    expect(result.current.header.portfolioHeadlineEnvelope).toMatchObject({
      money: -30,
      state: 'available',
      updateFailure: false,
      asOf: '2026-10-07',
      priceVersion: selectedPrice,
    })
    await act(async () => {
      retryGate.resolve(quoteResponse({ msgArray: [mis()], serverToday: '2026-10-07' }))
      await retry
    })
    expect(result.current.header.portfolioHeadlineEnvelope).toMatchObject({
      money: -30,
      updateFailure: false,
    })
    act(() =>
      result.current.fieldSetters.setHoldings([
        { code: '2330', qty: 3, cost: 120, price: 999 },
        { code: '2317', qty: 1, cost: 10, price: 500 },
      ])
    )
    // A holding added without a quote is left out and counted; it does not blank the header.
    await waitFor(() =>
      expect(result.current.header.portfolioHeadlineEnvelope.quoteCoverage).toEqual({
        quotedCount: 1,
        quotableCount: 2,
      })
    )
    expect(result.current.header.portfolioHeadlineEnvelope).toMatchObject({
      money: -30,
      priceComplete: false,
      asOf: '2026-10-07',
    })
    expect(result.current.derived).toMatchObject({ totalPnl: -30, missingPriceCount: 1 })
    expect(result.current.header.portfolioHeadlineEnvelope.money).toBe(
      result.current.derived.totalPnl
    )
  })
  it('real delayed portfolio switch hides old numbers and overview preserves a component read lifecycle', async () => {
    storage.setItem(
      'pf-b-holdings-v2',
      JSON.stringify([{ code: '2330', qty: 2, cost: 120, price: 999 }])
    )
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    await act(async () => {
      await result.current.syncPostClosePrices({ force: true, silent: false })
    })
    expect(result.current.header.portfolioHeadlineEnvelope.money).toBe(10)
    const owner = boundary.owner
    const originalRead = owner.readSnapshot
    const gate = deferred()
    vi.spyOn(owner, 'readSnapshot').mockImplementation((pid) =>
      pid === 'b' ? gate.promise : originalRead(pid)
    )
    let task
    act(() => {
      task = result.current.switchPortfolio('b')
    })
    await waitFor(() => expect(result.current.portfolioReadings.activePortfolioId).toBe('b'))
    expect(result.current.activePortfolioId).toBe('me')
    expect(result.current.header.portfolioHeadlineEnvelope).toMatchObject({
      portfolioId: 'b',
      displayPortfolioId: 'me',
      state: 'loading',
      money: null,
      percent: null,
      asOf: null,
    })
    await act(async () => {
      gate.resolve(await originalRead('b'))
      await task
    })
    expect(result.current.header.portfolioHeadlineEnvelope).toMatchObject({
      portfolioId: 'b',
      state: 'available',
      money: -20,
      asOf: '2026-10-07',
    })
    await act(async () => {
      await result.current.openOverview()
    })
    expect(result.current.header.portfolioHeadlineEnvelope).toMatchObject({
      scope: 'overview',
      money: -10,
    })
    let token
    act(() => {
      token = owner.begin('c', ['holdings'], { foreground: false })
    })
    expect(result.current.header.portfolioHeadlineEnvelope).toMatchObject({
      scope: 'overview',
      state: 'loading',
      money: null,
      percent: null,
      asOf: null,
    })
    act(() => {
      owner.fail(token)
    })
    expect(result.current.header.portfolioHeadlineEnvelope).toMatchObject({
      scope: 'overview',
      state: 'available',
      money: -10,
      asOf: '2026-10-07',
      holdingsFailure: true,
    })
  })
  it('the real useAppRuntime root forwards the producer envelope before holdings are confirmed', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }))
    )
    const { useAppRuntime } = await import('../../src/hooks/useAppRuntime.js')
    const { result } = renderHook(() => useAppRuntime())
    expect(result.current.headerProps.portfolioHeadlineEnvelope).toMatchObject({
      scope: 'portfolio',
      money: null,
      percent: null,
      asOf: null,
    })
  })
})
