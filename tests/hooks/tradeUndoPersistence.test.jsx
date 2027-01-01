// @vitest-environment jsdom
import { act, render, renderHook, fireEvent, screen, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLOUD_SAVE_DEBOUNCE,
  OWNER_PORTFOLIO_ID,
  PORTFOLIO_ALIAS_TO_SUFFIX,
} from '../../src/constants.js'
import { LogPanel } from '../../src/components/log/LogPanel.jsx'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import {
  __resetHoldingsCloudSyncRuntimeForTests,
  createCleanHoldingsSyncMeta,
  writeHoldingsSyncMeta,
} from '../../src/lib/holdingsSync.js'
import { __resetPortfolioListsSyncForTests } from '../../src/lib/portfolioListsSync.js'
import { __resetPortfolioRealtimeSyncForTests } from '../../src/lib/portfolioRealtimeSync.js'
import { pfKey } from '../../src/lib/portfolioUtils.js'
import { clearLastSessionTradeBatch, persistTradeApply } from '../../src/lib/tradeApply.js'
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
    clearLastSessionTradeBatch()
    __resetTradeAuditCacheForTests()
    __resetHoldingsCloudSyncRuntimeForTests()
    __resetPortfolioListsSyncForTests()
    __resetPortfolioRealtimeSyncForTests()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    clearLastSessionTradeBatch()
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
            json: async () => ({
              ok: true,
              saved: true,
              version: `v${hostVersion}`,
              holdings: hostHoldings,
            }),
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
        cloudHoldingsVersion: `v${hostVersion}`,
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

  it('blocks undo on confirm when offline (re-fetch fails) and leaves localStorage, holdings, and tradeLog untouched (M01)', async () => {
    vi.useRealTimers()
    const initial = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }]
    let online = true
    const audits = []

    const fetchMock = vi.fn(async (url, init) => {
      const target = String(url)
      if (!online) throw new Error('offline')
      if (target.includes('/api/trade-audit')) {
        if (init?.method === 'POST') {
          const body = JSON.parse(init.body)
          audits.unshift({ ...body, ts: body.ts || body.appliedAt || '2026-12-20T01:30:00.000Z' })
          return { ok: true, status: 200, json: async () => ({ saved: true }) }
        }
        return { ok: true, status: 200, json: async () => ({ entries: audits }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })
    vi.stubGlobal('fetch', fetchMock)

    let currentHoldings = initial
    let currentLog = []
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

    const hKey = pfKey('me', PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
    const lKey = pfKey('me', PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog)
    const holdingsSnapshot = localStorage.getItem(hKey)
    const logSnapshot = localStorage.getItem(lKey)
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    render(
      <LogPanel
        portfolioId="me"
        holdings={currentHoldings}
        holdingsConfirmed={true}
        tradeLog={currentLog}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
      />
    )

    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')

    online = false
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    expect(await screen.findByTestId('trade-log-undo-reason')).toHaveTextContent(
      '讀不到這批的紀錄，先不能復原，等一下再試'
    )
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
    expect(localStorage.getItem(hKey)).toBe(holdingsSnapshot)
    expect(localStorage.getItem(lKey)).toBe(logSnapshot)
  })

  it('G6: LogPanel blocks undo and shows reason without opening confirm dialog when audit before.holdings qty is unreadable', async () => {
    vi.useRealTimers()
    const initial = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }]
    const audits = []

    const fetchMock = vi.fn(async (url, init) => {
      const target = String(url)
      if (target.includes('/api/trade-audit')) {
        if (init?.method === 'POST') {
          const body = JSON.parse(init.body)
          // Simulate a corrupted audit snapshot whose before.holdings qty cannot be read
          const corruptedBefore = {
            ...body.before,
            holdings: body.before.holdings.map((row) =>
              row.code === '2330' ? { ...row, qty: '—' } : row
            ),
          }
          audits.unshift({
            ...body,
            before: corruptedBefore,
            ts: body.ts || body.appliedAt || '2026-12-20T01:30:00.000Z',
          })
          return { ok: true, status: 200, json: async () => ({ saved: true }) }
        }
        return { ok: true, status: 200, json: async () => ({ entries: audits }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })
    vi.stubGlobal('fetch', fetchMock)

    let currentHoldings = initial
    let currentLog = []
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

    const hKey = pfKey('me', PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
    const lKey = pfKey('me', PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog)
    const holdingsSnapshot = localStorage.getItem(hKey)
    const logSnapshot = localStorage.getItem(lKey)
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    render(
      <LogPanel
        portfolioId="me"
        holdings={currentHoldings}
        holdingsConfirmed={true}
        tradeLog={currentLog}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
      />
    )

    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    expect(await screen.findByTestId('trade-log-undo-reason')).toHaveTextContent(
      '2330 舊紀錄裡的股數讀不到，不能復原'
    )
    expect(screen.queryByTestId('trade-log-undo-confirm')).toBeNull()
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
    expect(localStorage.getItem(hKey)).toBe(holdingsSnapshot)
    expect(localStorage.getItem(lKey)).toBe(logSnapshot)
  })
})
