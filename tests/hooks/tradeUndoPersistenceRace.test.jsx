// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLOUD_SAVE_DEBOUNCE } from '../../src/constants.js'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import {
  __resetHoldingsCloudSyncRuntimeForTests,
  createCleanHoldingsSyncMeta,
  readHoldingsSyncMeta,
  writeHoldingsSyncMeta,
} from '../../src/lib/holdingsSync.js'
import { __resetPortfolioListsSyncForTests } from '../../src/lib/portfolioListsSync.js'
import { executeHostTradeBatchUndo } from '../../src/lib/tradeUndo.js'

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
    key: (index) => Array.from(map.keys())[index] ?? null,
    get length() {
      return map.size
    },
  }
}

describe('B01 end-to-end: stop-loss edit debounced save vs host trade undo', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    const storage = createMemoryStorage()
    vi.stubGlobal('localStorage', storage)
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      writable: true,
      value: storage,
    })
    __resetHoldingsCloudSyncRuntimeForTests()
    __resetPortfolioListsSyncForTests()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('cancels the pending 20s stop-loss save timer and never sends stale holdings after undo completes', async () => {
    const initialHoldings = [{ code: '2330', name: '台積電', qty: 2000, cost: 950, price: 1000 }]
    const editedHoldings = [
      { code: '2330', name: '台積電', qty: 2000, cost: 950, price: 1000, alert: '跌破 920' },
    ]
    const undoneHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1000, alert: '跌破 920' },
    ]

    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v1', initialHoldings))
    const fetchSpy = vi.fn(async (url, init) => {
      const body = init?.body ? JSON.parse(init.body) : {}
      if (String(url).includes('/api/trade-undo')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            status: 'completed',
            portfolioId: 'me',
            operationId: body.operationId,
            undoneLoggedAt: body.batchLoggedAt,
            holdingsVersion: 'v2',
            listsVersion: 'lv2',
            holdings: undoneHoldings,
            lists: {
              schemaVersion: 1,
              watchlist: [],
              watchlistDeleted: {},
              tradeLog: [],
              theses: [],
            },
          }),
        }
      }
      throw new Error(`Unexpected fetch to ${url}: ${JSON.stringify(body)}`)
    })
    vi.stubGlobal('fetch', fetchSpy)

    const cloudSyncStateRef = { current: { enabled: true, syncedAt: 0 } }
    const cloudSaveTimersRef = { current: {} }
    const setHoldings = vi.fn()

    const baseProps = {
      activePortfolioId: 'me',
      canPersistPortfolioData: true,
      canUseCloud: true,
      cloudSync: true,
      tab: 'log',
      holdings: initialHoldings,
      tradeLog: [],
      targets: {},
      fundamentals: {},
      watchlist: [],
      analystReports: {},
      reportRefreshMeta: {},
      holdingDossiers: [],
      newsEvents: [],
      analysisHistory: [],
      dailyReport: null,
      reversalConditions: {},
      strategyBrain: {},
      brainValidation: {},
      researchHistory: [],
      portfolioNotes: {},
      marketPriceCache: null,
      marketPriceSync: null,
      setHoldingDossiers: vi.fn(),
      setAnalysisHistory: vi.fn(),
      setAnalysisHistoryStatus: vi.fn(),
      setDailyReport: vi.fn(),
      setResearchHistory: vi.fn(),
      setResearchHistoryStatus: vi.fn(),
      setHoldings,
      cloudSyncStateRef,
      cloudSaveTimersRef,
      normalizeHoldings: (rows) => rows,
      savePortfolioData: vi.fn((pid, suffix, data) => {
        localStorage.setItem(`pf-${pid}-${suffix}`, JSON.stringify(data))
      }),
      buildHoldingDossiers: () => [],
      applyMarketQuotesToHoldings: (rows) => rows,
      normalizeHoldingDossiers: (rows) => rows,
      normalizeAnalysisHistoryEntries: (rows) => rows,
      readSyncAt: () => 0,
      writeSyncAt: vi.fn(),
    }

    const { rerender } = renderHook((props) => usePortfolioPersistence(props), {
      initialProps: baseProps,
    })

    // User edits stop-loss alert -> arms debounced save-holdings timer.
    rerender({ ...baseProps, holdings: editedHoldings })
    expect(cloudSaveTimersRef.current['save-holdings']).toBeDefined()

    // Before timer fires, user executes host undo.
    let undoResult
    await act(async () => {
      undoResult = await executeHostTradeBatchUndo({
        portfolioId: 'me',
        batchLoggedAt: '2026-12-20T01:30:00.000Z',
        operationId: 'op-b01-real-timer-01',
        expectedHoldingsVersion: 'v1',
        expectedListsVersion: 'lv1',
        fetchImpl: fetchSpy,
      })
    })
    expect(undoResult.outcome).toBe('completed')
    expect(setHoldings).toHaveBeenCalledWith(undoneHoldings)
    expect(readHoldingsSyncMeta('me')?.baseVersion).toBe('v2')

    // Advance clock well past the debounce window -> NO stale save-holdings POST fires.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CLOUD_SAVE_DEBOUNCE + 5_000)
    })

    const saveHoldingsCalls = fetchSpy.mock.calls.filter(([url, init]) => {
      if (!String(url).includes('/api/brain') || !init?.body) return false
      try {
        return JSON.parse(init.body)?.action === 'save-holdings'
      } catch {
        return false
      }
    })
    expect(saveHoldingsCalls).toHaveLength(0)
  })
})
