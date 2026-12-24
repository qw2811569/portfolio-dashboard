// @vitest-environment jsdom

import { useCallback, useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TradePanel } from '../../src/components/trade/TradePanel.jsx'
import {
  MARKET_PRICE_CACHE_KEY,
  MARKET_PRICE_SYNC_KEY,
  PORTFOLIO_STORAGE_FIELDS,
} from '../../src/constants.js'
import { useAppRuntime } from '../../src/hooks/useAppRuntime.js'
import { useAppTradeRuntime } from '../../src/hooks/useAppTradeRuntime.js'
import { usePortfolioPanelsContextComposer } from '../../src/hooks/usePortfolioPanelsContextComposer.js'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import { todayStorageDate } from '../../src/lib/datetime.js'
import {
  __resetHoldingsCloudSyncRuntimeForTests,
  createCleanHoldingsSyncMeta,
  writeHoldingsSyncMeta,
} from '../../src/lib/holdingsSync.js'
import { applyTradeEntryToHoldings, normalizeHoldings } from '../../src/lib/holdings.js'
import { TRADE_DISCLAIMER_STORAGE_KEY } from '../../src/lib/tradeCompliance.js'
import { createReportStorage } from '../support/dailyReportStorage.mjs'

vi.mock('../../src/hooks/useAutoEventCalendar.js', () => ({
  useAutoEventCalendar: () => ({ fetchAutoEvents: () => {} }),
}))
vi.mock('../../src/hooks/useDeferredAutoEventsFetch.js', () => ({
  useDeferredAutoEventsFetch: () => {},
}))
vi.mock('../../src/hooks/useTrackedStocksSync.js', () => ({ useTrackedStocksSync: () => {} }))
vi.mock('../../src/hooks/useWatchlistStorageSync.js', () => ({ useWatchlistStorageSync: () => {} }))
vi.mock('../../src/hooks/useEventLifecycleSync.js', () => ({ useEventLifecycleSync: () => {} }))
vi.mock('../../src/lib/dataAdapters/cronTargetsAdapter.js', () => ({
  fetchCronTargets: async () => null,
  isCronTargetUsable: () => false,
}))
vi.mock('../../src/hooks/useAppRuntimeHelperCatalog.js', async (original) => {
  const actual = await original()
  return {
    ...actual,
    APP_RUNTIME_CORE_LIFECYCLE_HELPERS: {
      ...actual.APP_RUNTIME_CORE_LIFECYCLE_HELPERS,
      migrateLegacyPortfolioStorageIfNeeded: async () => {},
      seedDemoinsiderIfNeeded: async () => {},
      applyTradeBackfillPatchesIfNeeded: async () => 0,
      ensurePortfolioRegistry: async () => ({
        portfolios: [
          { id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' },
          { id: 'demoinsider', name: '示範乙', isOwner: false, createdAt: '2026-04-01' },
        ],
        activePortfolioId: 'me',
        viewMode: 'portfolio',
      }),
    },
  }
})

const ACKED_AT = new Date().toISOString()
const TODAY_ISO = todayStorageDate()
const TODAY_SLASH = TODAY_ISO.replaceAll('-', '/')
const EMPTY_ARR = []
const EMPTY_OBJ = {}
const MARKET_PRICE_CACHE = { marketDate: TODAY_ISO, prices: {} }
const NOOP = () => {}
const SAVE_PORTFOLIO_DATA = (pid, suffix, value) => {
  window.localStorage.setItem(`pf-${pid}-${suffix}`, JSON.stringify(value))
}
const BUILD_HOLDING_DOSSIERS = () => []
const IDENTITY_ROWS = (rows) => rows
const READ_SYNC_AT = () => 0
const CREATE_DEFAULT_FUNDAMENTAL_DRAFT = () => ({})

const OWNER_HOLDINGS = [
  { code: '2330', name: '台積電', qty: 2000, cost: 900, price: 950 },
  { code: '2317', name: '鴻海', qty: 3000, cost: 150, price: 160 },
  { code: '2454', name: '聯發科', qty: 500, cost: 1100, price: 1150 },
  { code: '0050', name: '元大台灣50', qty: 5000, cost: 160, price: 170 },
  { code: '030001', name: '權證測試', qty: 10000, cost: 2, price: 2.1 },
]

const OWNER_TRADE_LOG = [
  {
    id: 'owner-log-1',
    date: '2026/12/20',
    code: '2330',
    name: '台積電',
    action: '買進',
    qty: 1000,
    price: 900,
  },
]

const DEMO_HOLDINGS = [
  { code: '9901', name: '測試甲', qty: 7000, cost: 50, price: 52 },
  { code: '2454', name: '聯發科', qty: 100, cost: 1100, price: 1150 },
  { code: '2317', name: '鴻海', qty: 1000, cost: 150, price: 160 },
  { code: '1101', name: '測試乙', qty: 2000, cost: 30, price: 31 },
]

const NORMALIZED_OWNER_HOLDINGS = normalizeHoldings(OWNER_HOLDINGS, {})
const NORMALIZED_DEMO_HOLDINGS = normalizeHoldings(DEMO_HOLDINGS, {})

function Harness({ initialPortfolioId = 'demoinsider', switchRef, cloudSyncRef }) {
  const [activePortfolioId, setActivePortfolioId] = useState(initialPortfolioId)
  const [holdingsByPid, setHoldingsByPid] = useState({
    me: NORMALIZED_OWNER_HOLDINGS,
    demoinsider: NORMALIZED_DEMO_HOLDINGS,
  })
  const [tradeLogByPid, setTradeLogByPid] = useState({
    me: OWNER_TRADE_LOG,
    demoinsider: [],
  })
  const cloudSyncStateRef = useRef({ enabled: false, syncedAt: 0 })
  const cloudSaveTimersRef = useRef({})

  const holdings = holdingsByPid[activePortfolioId]
  const tradeLog = tradeLogByPid[activePortfolioId]

  const setHoldings = useCallback(
    (next) => {
      setHoldingsByPid((prev) => ({
        ...prev,
        [activePortfolioId]: typeof next === 'function' ? next(prev[activePortfolioId]) : next,
      }))
    },
    [activePortfolioId]
  )
  const setTradeLog = useCallback(
    (next) => {
      setTradeLogByPid((prev) => ({
        ...prev,
        [activePortfolioId]: typeof next === 'function' ? next(prev[activePortfolioId]) : next,
      }))
    },
    [activePortfolioId]
  )

  usePortfolioPersistence({
    activePortfolioId,
    canPersistPortfolioData: true,
    canUseCloud: activePortfolioId === 'me',
    tab: 'trade',
    holdings,
    tradeLog,
    targets: EMPTY_OBJ,
    fundamentals: EMPTY_OBJ,
    watchlist: EMPTY_ARR,
    analystReports: EMPTY_OBJ,
    reportRefreshMeta: EMPTY_OBJ,
    holdingDossiers: EMPTY_ARR,
    newsEvents: EMPTY_ARR,
    analysisHistory: EMPTY_ARR,
    dailyReport: null,
    reversalConditions: EMPTY_OBJ,
    strategyBrain: null,
    brainValidation: null,
    researchHistory: EMPTY_ARR,
    portfolioNotes: EMPTY_OBJ,
    marketPriceCache: MARKET_PRICE_CACHE,
    marketPriceSync: null,
    setHoldingDossiers: NOOP,
    setAnalysisHistory: NOOP,
    setAnalysisHistoryStatus: NOOP,
    setDailyReport: NOOP,
    setResearchHistory: NOOP,
    setResearchHistoryStatus: NOOP,
    setHoldings,
    setHoldingsSyncConflict: NOOP,
    setSaved: NOOP,
    cloudSyncStateRef,
    cloudSaveTimersRef,
    normalizeHoldings: IDENTITY_ROWS,
    savePortfolioData: SAVE_PORTFOLIO_DATA,
    buildHoldingDossiers: BUILD_HOLDING_DOSSIERS,
    applyMarketQuotesToHoldings: IDENTITY_ROWS,
    normalizeHoldingDossiers: IDENTITY_ROWS,
    normalizeAnalysisHistoryEntries: IDENTITY_ROWS,
    readSyncAt: READ_SYNC_AT,
    writeSyncAt: NOOP,
  })

  const tradeCapture = useAppTradeRuntime({
    workflowArgs: {
      activePortfolioId,
      holdings,
      tradeLog,
      marketQuotes: null,
      setHoldings,
      setTradeLog,
      upsertTargetReport: NOOP,
      upsertFundamentalsEntry: NOOP,
      applyTradeEntryToHoldings,
      createDefaultFundamentalDraft: CREATE_DEFAULT_FUNDAMENTAL_DRAFT,
      toSlashDate: () => TODAY_SLASH,
      flashSaved: NOOP,
      setTab: NOOP,
      importPause: null,
    },
    refreshAnalystReportsRef: { current: null },
    refreshAnalystReports: NOOP,
    resetTradeCaptureRef: { current: null },
  })

  const { portfolioPanelsData, portfolioPanelsActions } = usePortfolioPanelsContextComposer({
    activePortfolioId,
    overviewPortfolios: EMPTY_ARR,
    overviewDuplicateHoldings: EMPTY_ARR,
    overviewPendingItems: EMPTY_ARR,
    holdings,
    watchlist: EMPTY_ARR,
    holdingDossiers: EMPTY_ARR,
    analysisHistory: EMPTY_ARR,
    researchHistory: EMPTY_ARR,
    newsEvents: EMPTY_ARR,
    dataRefreshRows: EMPTY_ARR,
    watchlistRows: EMPTY_ARR,
    filteredEvents: EMPTY_ARR,
    marketPriceCache: MARKET_PRICE_CACHE,
    pendingCount: 0,
    attentionCount: 0,
    urgentCount: 0,
    targetUpdateCount: 0,
    todayTotalPnl: 0,
    totalVal: 0,
    totalCost: 0,
    tradeLog,
    tradeCapture,
    setDetailStockCode: NOOP,
    setExpandedStock: NOOP,
  })

  if (switchRef) {
    switchRef.current = (nextPid) => {
      cloudSyncStateRef.current.enabled = nextPid === 'me'
      setActivePortfolioId(nextPid)
    }
  }
  if (cloudSyncRef) cloudSyncRef.current = cloudSyncStateRef.current

  return (
    <TradePanel
      {...portfolioPanelsData.trade}
      {...portfolioPanelsActions.trade}
      tradeDisclaimer={{ open: false, checked: false, mode: 'entry', ackedAt: ACKED_AT }}
    />
  )
}

function tickChecksAndPreview() {
  for (const testId of ['trade-batch-date-check', 'trade-row-check']) {
    for (const box of screen.queryAllByTestId(testId)) {
      if (!box.checked) fireEvent.click(box)
    }
  }
  fireEvent.click(screen.getByTestId('trade-wizard-to-preview'))
}

function findSaveHoldingsCalls(fetchSpy) {
  return fetchSpy.mock.calls.filter(([url, init]) => {
    if (!String(url).includes('/api/brain')) return false
    try {
      return JSON.parse(init?.body || '{}').action === 'save-holdings'
    } catch {
      return false
    }
  })
}

describe('C-fix-16 trade portfolio isolation (full path)', () => {
  beforeEach(() => {
    __resetHoldingsCloudSyncRuntimeForTests()
    vi.stubGlobal('localStorage', createReportStorage())
    window.sessionStorage.clear()
    window.sessionStorage.setItem('pf-redirect-done', '1')
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query) => ({
        matches: false,
        media: query,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent() {
          return false
        },
      }),
    })
    for (const pid of ['me', 'demoinsider']) {
      for (const field of PORTFOLIO_STORAGE_FIELDS) {
        window.localStorage.setItem(
          `pf-${pid}-${field.suffix}`,
          JSON.stringify(field.emptyFallback())
        )
      }
    }
    window.localStorage.setItem('pf-me-holdings-v2', JSON.stringify(NORMALIZED_OWNER_HOLDINGS))
    window.localStorage.setItem('pf-me-log-v2', JSON.stringify(OWNER_TRADE_LOG))
    window.localStorage.setItem(
      'pf-demoinsider-holdings-v2',
      JSON.stringify(NORMALIZED_DEMO_HOLDINGS)
    )
    window.localStorage.setItem('pf-demoinsider-log-v2', JSON.stringify([]))
    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('me-v1', NORMALIZED_OWNER_HOLDINGS))
    window.localStorage.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({ marketDate: TODAY_ISO, syncedAt: new Date().toISOString(), prices: {} })
    )
    window.localStorage.setItem(
      MARKET_PRICE_SYNC_KEY,
      JSON.stringify({ marketDate: TODAY_ISO, status: 'success' })
    )
    window.localStorage.setItem(TRADE_DISCLAIMER_STORAGE_KEY, ACKED_AT)
  })

  afterEach(() => {
    cleanup()
    __resetHoldingsCloudSyncRuntimeForTests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    delete window.matchMedia
  })

  it('buying in the second portfolio leaves owner holdings/log untouched and sends no save-holdings even after switching back for 30s', async () => {
    const ownerHoldingsBefore = window.localStorage.getItem('pf-me-holdings-v2')
    const ownerLogBefore = window.localStorage.getItem('pf-me-log-v2')
    expect(ownerHoldingsBefore).toBe(JSON.stringify(NORMALIZED_OWNER_HOLDINGS))
    expect(ownerLogBefore).toBe(JSON.stringify(OWNER_TRADE_LOG))
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ saved: true }),
    }))
    global.fetch = fetchSpy
    const switchRef = { current: null }

    render(<Harness initialPortfolioId="demoinsider" switchRef={switchRef} />)

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '2330' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '台積電' } })
    fireEvent.change(screen.getByTestId('manual-trade-date-input'), {
      target: { value: TODAY_ISO },
    })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '1000' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '960' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    expect(screen.getByTestId('trade-parse-results')).toBeInTheDocument()
    tickChecksAndPreview()
    expect(screen.getByTestId('trade-preview-panel')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('trade-confirm-btn'))

    await waitFor(() =>
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
        '已記在這台。這個組合不會存到主機，換裝置看不到。'
      )
    )

    expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(ownerHoldingsBefore)
    expect(window.localStorage.getItem('pf-me-log-v2')).toBe(ownerLogBefore)

    const demoHoldingsAfter = JSON.parse(window.localStorage.getItem('pf-demoinsider-holdings-v2'))
    expect(demoHoldingsAfter).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: '2330', qty: 1000 })])
    )
    expect(JSON.parse(window.localStorage.getItem('pf-demoinsider-log-v2'))).toHaveLength(1)

    const auditCalls = fetchSpy.mock.calls.filter(([url]) =>
      String(url).includes('/api/trade-audit')
    )
    expect(auditCalls).toHaveLength(1)
    expect(JSON.parse(auditCalls[0][1].body).portfolioId).toBe('demoinsider')
    expect(findSaveHoldingsCalls(fetchSpy)).toHaveLength(0)

    vi.useFakeTimers()
    act(() => {
      switchRef.current?.('me')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })

    expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(ownerHoldingsBefore)
    expect(window.localStorage.getItem('pf-me-log-v2')).toBe(ownerLogBefore)
    expect(findSaveHoldingsCalls(fetchSpy)).toHaveLength(0)
  })

  it('C-fix-16 round 2 A: buying in owner portfolio saves immediately after cloud sync turns on post-mount', async () => {
    expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(
      JSON.stringify(NORMALIZED_OWNER_HOLDINGS)
    )
    let resolveSave
    const savePromise = new Promise((resolve) => {
      resolveSave = resolve
    })
    const fetchSpy = vi.fn(async (url, init = {}) => {
      if (String(url).includes('/api/brain')) {
        const body = JSON.parse(init?.body || '{}')
        if (body.action === 'save-holdings') return savePromise
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ saved: true }),
      }
    })
    global.fetch = fetchSpy
    const cloudSyncRef = { current: null }

    render(<Harness initialPortfolioId="me" cloudSyncRef={cloudSyncRef} />)
    expect(cloudSyncRef.current.enabled).toBe(false)

    // Real App flips cloud sync on after initial mount without remounting persistence.
    cloudSyncRef.current.enabled = true

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '9901' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '測試甲' } })
    fireEvent.change(screen.getByTestId('manual-trade-date-input'), {
      target: { value: TODAY_ISO },
    })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '1000' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '50' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    expect(screen.getByTestId('trade-parse-results')).toBeInTheDocument()
    tickChecksAndPreview()
    expect(screen.getByTestId('trade-preview-panel')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('trade-confirm-btn'))

    await waitFor(() => expect(findSaveHoldingsCalls(fetchSpy)).toHaveLength(1))
    await waitFor(() =>
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
        '已記在這台，正在送到主機…'
      )
    )

    await act(async () => {
      resolveSave({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, version: 'me-v2' }),
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    await waitFor(() =>
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent('日誌與部位都同步好了。')
    )
    const ownerHoldingsAfter = JSON.parse(window.localStorage.getItem('pf-me-holdings-v2'))
    expect(ownerHoldingsAfter).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: '9901', qty: 1000 })])
    )
  })

  it('C-fix-16 round 3: full App through useAppRuntimeWorkflows isolates second-portfolio trade and resets target draft on switch', async () => {
    const ownerHoldingsBefore = window.localStorage.getItem('pf-me-holdings-v2')
    const ownerLogBefore = window.localStorage.getItem('pf-me-log-v2')
    expect(ownerHoldingsBefore).toBe(JSON.stringify(NORMALIZED_OWNER_HOLDINGS))
    expect(ownerLogBefore).toBe(JSON.stringify(OWNER_TRADE_LOG))

    const jsonOk = (body) => ({
      ok: true,
      status: 200,
      json: async () => body,
    })
    const fetchSpy = vi.fn(async (url, init = {}) => {
      const target = String(url)
      if (target.includes('/api/trade-audit')) return jsonOk({ saved: true })
      if (target.includes('/api/twse')) return jsonOk({ serverToday: TODAY_ISO, msgArray: [] })
      if (target.includes('/api/close-price')) return jsonOk({ status: 'unavailable' })
      if (target.includes('/api/research')) return jsonOk({ reports: [] })
      if (target.includes('/api/brain')) {
        if (target.includes('action=history')) return jsonOk({ history: [] })
        const body = init?.body ? JSON.parse(init.body) : {}
        if (body.action === 'load-holdings') {
          return jsonOk({ holdings: NORMALIZED_OWNER_HOLDINGS, version: 'me-v1' })
        }
        if (body.action === 'load-events') return jsonOk({ events: [] })
        return jsonOk({ ok: true, brain: null })
      }
      return jsonOk({ ok: true })
    })
    vi.stubGlobal('fetch', fetchSpy)

    let capturedRuntime = null
    function FullAppTradePage() {
      const runtime = useAppRuntime()
      capturedRuntime = runtime
      if (!runtime.ready) return null
      return (
        <MemoryRouter>
          <TradePanel {...runtime.panelsData.trade} {...runtime.panelsActions.trade} />
        </MemoryRouter>
      )
    }

    render(<FullAppTradePage />)
    await waitFor(() => expect(capturedRuntime?.ready).toBe(true))
    await screen.findByTestId('trade-panel')

    await act(async () => {
      await capturedRuntime.headerProps.switchPortfolio('demoinsider')
    })
    await waitFor(() => expect(capturedRuntime.headerProps.activePortfolioId).toBe('demoinsider'))

    // 把修法整組換回舊版時，這條會在 owner 持股那句變紅；單獨拿掉 useAppRuntimeWorkflows 這一行不會。
    act(() => {
      capturedRuntime.panelsActions.trade.setTpCode('2330')
    })
    expect(capturedRuntime.panelsData.trade.tpCode).toBe('2330')

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '2330' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '台積電' } })
    fireEvent.change(screen.getByTestId('manual-trade-date-input'), {
      target: { value: TODAY_ISO },
    })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '1000' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '960' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    expect(screen.getByTestId('trade-parse-results')).toBeInTheDocument()
    tickChecksAndPreview()
    expect(screen.getByTestId('trade-preview-panel')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('trade-confirm-btn'))

    await waitFor(() =>
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
        '已記在這台。這個組合不會存到主機，換裝置看不到。'
      )
    )

    await act(async () => {
      await capturedRuntime.headerProps.switchPortfolio('me')
    })
    await waitFor(() => expect(capturedRuntime.headerProps.activePortfolioId).toBe('me'))

    vi.useFakeTimers()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })

    expect(capturedRuntime.headerProps.activePortfolioId).toBe('me')
    expect(capturedRuntime.panelsData.trade.tpCode).toBe('')
    expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(ownerHoldingsBefore)
    expect(window.localStorage.getItem('pf-me-log-v2')).toBe(ownerLogBefore)

    const demoHoldingsAfter = JSON.parse(window.localStorage.getItem('pf-demoinsider-holdings-v2'))
    expect(demoHoldingsAfter).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: '2330', qty: 1000 })])
    )
    expect(JSON.parse(window.localStorage.getItem('pf-demoinsider-log-v2'))).toHaveLength(1)

    const auditCalls = fetchSpy.mock.calls.filter(([url]) =>
      String(url).includes('/api/trade-audit')
    )
    expect(auditCalls).toHaveLength(1)
    expect(JSON.parse(auditCalls[0][1].body).portfolioId).toBe('demoinsider')
    expect(findSaveHoldingsCalls(fetchSpy)).toHaveLength(0)
  })
})
