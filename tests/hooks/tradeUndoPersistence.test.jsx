// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLOUD_SAVE_DEBOUNCE,
  OWNER_PORTFOLIO_ID,
  PORTFOLIO_VIEW_MODE,
} from '../../src/constants.js'
import { usePortfolioListsSync } from '../../src/hooks/usePortfolioListsSync.js'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import {
  __resetHoldingsCloudSyncRuntimeForTests,
  createCleanHoldingsSyncMeta,
  writeHoldingsSyncMeta,
} from '../../src/lib/holdingsSync.js'
import { EMPTY_PORTFOLIO_LISTS } from '../../src/lib/portfolioListsMerge.js'
import { __resetPortfolioListsSyncForTests } from '../../src/lib/portfolioListsSync.js'
import { __resetPortfolioRealtimeSyncForTests } from '../../src/lib/portfolioRealtimeSync.js'
import { persistTradeApply } from '../../src/lib/tradeApply.js'
import { __resetTradeAuditCacheForTests } from '../../src/lib/tradeAuditCache.js'
import { persistTradeUndo } from '../../src/lib/tradeUndo.js'

function installMemoryStorage() {
  const store = new Map()
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    key: (i) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage })
  return store
}

function makeBaseProps(overrides = {}) {
  return {
    activePortfolioId: OWNER_PORTFOLIO_ID,
    canPersistPortfolioData: true,
    canUseCloud: true,
    cloudSync: true,
    tab: 'log',
    holdings: [],
    watchlist: [],
    targets: {},
    fundamentals: {},
    tradeLog: [],
    researchHistory: null,
    analysisHistory: null,
    dailyReport: null,
    holdingDossiers: null,
    newsEvents: null,
    reversalConditions: null,
    strategyBrain: null,
    brainValidation: null,
    portfolioNotes: null,
    marketPriceCache: { prices: {} },
    marketPriceSync: null,
    setHoldingDossiers: vi.fn(),
    setAnalysisHistory: vi.fn(),
    setAnalysisHistoryStatus: vi.fn(),
    setDailyReport: vi.fn(),
    setResearchHistory: vi.fn(),
    setResearchHistoryStatus: vi.fn(),
    setHoldings: vi.fn(),
    setHoldingsSyncConflict: vi.fn(),
    setSaved: vi.fn(),
    cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    cloudSaveTimersRef: { current: {} },
    normalizeHoldings: (rows) => rows,
    savePortfolioData: vi.fn(),
    buildHoldingDossiers: () => [],
    applyMarketQuotesToHoldings: (rows) => rows,
    normalizeHoldingDossiers: (rows) => rows || [],
    normalizeAnalysisHistoryEntries: (rows) => rows,
    normalizeDailyReportEntry: (row) => row,
    readSyncAt: () => 0,
    writeSyncAt: vi.fn(),
    ...overrides,
  }
}

describe('tradeUndo with real usePortfolioPersistence + usePortfolioListsSync', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    installMemoryStorage()
    __resetTradeAuditCacheForTests()
    __resetHoldingsCloudSyncRuntimeForTests()
    __resetPortfolioListsSyncForTests()
    __resetPortfolioRealtimeSyncForTests()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    __resetHoldingsCloudSyncRuntimeForTests()
    __resetPortfolioListsSyncForTests()
    __resetPortfolioRealtimeSyncForTests()
  })

  it('preserves a pending stop-loss edit when undoing inside the 20s debounce window and sends only the restored-with-stop-loss holdings', async () => {
    const initial = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, alert: '850' },
    ]
    let hostVersion = 1
    let hostHoldings = initial
    const savedBodies = []
    const audits = []

    const fetchMock = vi.fn(async (url, init) => {
      const target = String(url)
      if (target.includes('/api/trade-audit')) {
        if (init?.method === 'POST') {
          const body = JSON.parse(init.body)
          audits.unshift({ ...body, ts: body.ts || body.appliedAt || '2026-12-20T01:30:00.000Z' })
          return { ok: true, status: 200, json: async () => ({ saved: true }) }
        }
        return { ok: true, status: 200, json: async () => ({ entries: audits }) }
      }
      if (target.includes('/api/brain')) {
        const body = JSON.parse(init.body)
        if (body.action === 'load-holdings') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ holdings: hostHoldings, version: `v${hostVersion}` }),
          }
        }
        if (body.action === 'save-holdings') {
          hostVersion += 1
          hostHoldings = body.data
          savedBodies.push(body.data)
          return {
            ok: true,
            status: 200,
            json: async () => ({ saved: true, version: `v${hostVersion}`, holdings: hostHoldings }),
          }
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })
    vi.stubGlobal('fetch', fetchMock)

    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v1', initial))
    const baseProps = makeBaseProps({ holdings: initial })
    const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: baseProps })

    // 1. Apply real trade batch (1,000@900 -> 2,000@950) and let React flush the immediate apply save
    let currentHoldings = initial
    let currentLog = []
    await act(async () => {
      await persistTradeApply({
        portfolioId: 'me',
        holdings: currentHoldings,
        tradeLog: currentLog,
        setHoldings: (h) => (currentHoldings = h),
        setTradeLog: (l) => (currentLog = l),
        trades: [
          {
            code: '2330',
            name: '台積電',
            action: '買進',
            qty: 1000,
            price: 1000,
            date: '2026/12/20',
          },
        ],
        tradeDate: '2026/12/20',
        now: new Date('2026-12-20T01:30:00.000Z'),
        disclaimerAckedAt: '2026-12-20T00:00:00.000Z',
      })
      rerender(
        makeBaseProps({
          holdings: currentHoldings,
          tradeLog: currentLog,
          cloudSaveTimersRef: baseProps.cloudSaveTimersRef,
          cloudSyncStateRef: baseProps.cloudSyncStateRef,
        })
      )
      await vi.advanceTimersByTimeAsync(100)
    })
    const savesBeforeUndo = savedBodies.length

    // 2. Edit stop-loss (alert: 850 -> 880) — schedules 20s CLOUD_SAVE_DEBOUNCE (no immediate save yet)
    const withStopLoss = currentHoldings.map((r) => ({ ...r, alert: '880' }))
    rerender(
      makeBaseProps({
        holdings: withStopLoss,
        tradeLog: currentLog,
        cloudSaveTimersRef: baseProps.cloudSaveTimersRef,
        cloudSyncStateRef: baseProps.cloudSyncStateRef,
      })
    )
    expect(savedBodies.length).toBe(savesBeforeUndo)

    // 3. Undo before the 20s timer fires (React commits rerender right away, then 20s elapses)
    await act(async () => {
      await persistTradeUndo({
        portfolioId: 'me',
        holdings: withStopLoss,
        tradeLog: currentLog,
        auditEntries: audits,
        setHoldings: (h) => (currentHoldings = h),
        setTradeLog: (l) => (currentLog = l),
        now: new Date('2026-12-20T01:31:00.000Z'),
        fetchImpl: fetchMock,
      })
      rerender(
        makeBaseProps({
          holdings: currentHoldings,
          tradeLog: currentLog,
          cloudSaveTimersRef: baseProps.cloudSaveTimersRef,
          cloudSyncStateRef: baseProps.cloudSyncStateRef,
        })
      )
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CLOUD_SAVE_DEBOUNCE + 500)
    })

    const postUndoSaves = savedBodies.slice(savesBeforeUndo)
    expect(postUndoSaves.length).toBeGreaterThan(0)
    for (const body of postUndoSaves) {
      expect(body).toHaveLength(1)
      expect(body[0]).toMatchObject({ code: '2330', qty: 1000, cost: 900, alert: '880' })
    }
    expect(hostHoldings[0]).toMatchObject({ code: '2330', qty: 1000, cost: 900, alert: '880' })
  })

  it('syncs undone holdings and tradeLog to the host once back online after an offline undo', async () => {
    const initial = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }]
    let online = false
    let hostHoldings = initial
    let hostVersion = 1
    let hostLists = { ...EMPTY_PORTFOLIO_LISTS }
    let onlineHoldingsSaves = 0
    const audits = []

    const fetchMock = vi.fn(async (url, init) => {
      const target = String(url)
      if (target.includes('/api/trade-audit')) {
        if (init?.method === 'POST') {
          const body = JSON.parse(init.body)
          audits.unshift({ ...body, ts: body.ts || body.appliedAt || '2026-12-20T01:30:00.000Z' })
          return { ok: true, status: 200, json: async () => ({ saved: true }) }
        }
        return { ok: true, status: 200, json: async () => ({ entries: audits }) }
      }
      if (!online) throw new Error('offline')
      if (target.includes('/api/brain')) {
        const body = JSON.parse(init.body)
        if (body.action === 'load-holdings') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ holdings: hostHoldings, version: `v${hostVersion}` }),
          }
        }
        if (body.action === 'save-holdings') {
          hostVersion += 1
          hostHoldings = body.data
          onlineHoldingsSaves += 1
          return {
            ok: true,
            status: 200,
            json: async () => ({ saved: true, version: `v${hostVersion}`, holdings: hostHoldings }),
          }
        }
      }
      if (target.includes('/api/portfolio-lists')) {
        const body = JSON.parse(init.body)
        hostLists = body.lists
        return { ok: true, status: 200, json: async () => ({ ok: true, lists: hostLists }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })
    vi.stubGlobal('fetch', fetchMock)

    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v1', initial))
    const persistenceProps = makeBaseProps({
      holdings: initial,
      cloudSync: false,
      cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
    })
    const { rerender } = renderHook((p) => usePortfolioPersistence(p), {
      initialProps: persistenceProps,
    })
    renderHook(() =>
      usePortfolioListsSync({
        ready: true,
        viewMode: PORTFOLIO_VIEW_MODE,
        activePortfolioId: OWNER_PORTFOLIO_ID,
        fetchImpl: fetchMock,
      })
    )

    let currentHoldings = initial
    let currentLog = []
    await act(async () => {
      await persistTradeApply({
        portfolioId: 'me',
        holdings: currentHoldings,
        tradeLog: currentLog,
        setHoldings: (h) => (currentHoldings = h),
        setTradeLog: (l) => (currentLog = l),
        trades: [
          {
            code: '2330',
            name: '台積電',
            action: '買進',
            qty: 1000,
            price: 1000,
            date: '2026/12/20',
          },
        ],
        tradeDate: '2026/12/20',
        now: new Date('2026-12-20T01:30:00.000Z'),
        disclaimerAckedAt: '2026-12-20T00:00:00.000Z',
      })
      // Host already has the applied batch (2,000@950) before device goes offline
      hostHoldings = currentHoldings
      hostVersion = 2
      writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v2', currentHoldings))
      rerender(
        makeBaseProps({
          holdings: currentHoldings,
          tradeLog: currentLog,
          cloudSync: false,
          cloudSaveTimersRef: persistenceProps.cloudSaveTimersRef,
          cloudSyncStateRef: persistenceProps.cloudSyncStateRef,
        })
      )
      await persistTradeUndo({
        portfolioId: 'me',
        holdings: currentHoldings,
        tradeLog: currentLog,
        auditEntries: audits,
        setHoldings: (h) => (currentHoldings = h),
        setTradeLog: (l) => (currentLog = l),
        now: new Date('2026-12-20T01:35:00.000Z'),
        fetchImpl: fetchMock,
      })
      rerender(
        makeBaseProps({
          holdings: currentHoldings,
          tradeLog: currentLog,
          cloudSync: false,
          cloudSaveTimersRef: persistenceProps.cloudSaveTimersRef,
          cloudSyncStateRef: persistenceProps.cloudSyncStateRef,
        })
      )
      await vi.advanceTimersByTimeAsync(1000)
    })

    // Come back online: reconnect cloudSync for holdings + fire browser `online` event for lists sync
    online = true
    persistenceProps.cloudSyncStateRef.current.enabled = true
    await act(async () => {
      rerender(
        makeBaseProps({
          holdings: currentHoldings,
          tradeLog: currentLog,
          cloudSync: true,
          cloudSaveTimersRef: persistenceProps.cloudSaveTimersRef,
          cloudSyncStateRef: persistenceProps.cloudSyncStateRef,
        })
      )
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(CLOUD_SAVE_DEBOUNCE + 1500)
    })

    expect(onlineHoldingsSaves).toBeGreaterThan(0)
    expect(hostHoldings).toHaveLength(1)
    expect(hostHoldings[0]).toMatchObject({ code: '2330', qty: 1000, cost: 900 })
    expect(hostLists.tradeLog).toHaveLength(1)
    expect(hostLists.tradeLog[0].undoneAt).toBe('2026-12-20T01:35:00.000Z')
  })
})
