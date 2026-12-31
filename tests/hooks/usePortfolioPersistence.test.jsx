import { useRef } from 'react'
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLOUD_SAVE_DEBOUNCE } from '../../src/constants.js'
import TradeWizardStep4Apply from '../../src/components/trade/TradeWizardStep4Apply.jsx'
import {
  createGatedCrypto,
  deferred,
  jsonResponse,
  setCrypto,
} from '../support/backupImportRaceTools.js'
import { useLocalBackupWorkflow } from '../../src/hooks/useLocalBackupWorkflow.js'
import {
  HARNESS_PORTFOLIOS,
  mountRaceHarness,
  useBackupImportHarness,
  useBackupImportRaceHarness,
} from '../support/backupImportHarness.js'
import { createReportStorage } from '../support/dailyReportStorage.mjs'
import { applyMarketQuotesToHoldings } from '../../src/lib/holdings.js'
import { createPersonalTargetOrigin } from '../../src/lib/targetProvenance.js'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import { usePortfolioListsSync } from '../../src/hooks/usePortfolioListsSync.js'
import { createPortfolioReadingsOwner } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import * as localCrypto from '../../src/lib/localStorageCrypto.js'
import {
  getEncryptedPortfolioFieldKey,
  readPortfolioFieldWithMigration,
  writeEncryptedPortfolioField,
} from '../../src/lib/localStorageCrypto.js'
import {
  __resetHoldingsCloudSyncRuntimeForTests,
  createCleanHoldingsSyncMeta,
  getHoldingsCloudSyncStatus,
  publishHoldingsCloudSyncStatus,
  readHoldingsSyncMeta,
  requestImmediateHoldingsCloudSave,
  retryHoldingsCloudSave,
  setConflictCloudHoldings,
  stableHashHoldingsForCloudSync,
  writeHoldingsSyncMeta,
} from '../../src/lib/holdingsSync.js'
import { __resetPortfolioRealtimeSyncForTests } from '../../src/lib/portfolioRealtimeSync.js'
import {
  collectPortfolioBackupStorage,
  markSeedFallbackHoldings,
  savePortfolioData,
} from '../../src/lib/portfolioUtils.js'
import {
  BAD_DAILY_REPORT_2026_05_13,
  GOOD_DAILY_REPORT_2026_05_12,
} from '../fixtures/dailyReports.js'

class FakeBroadcastChannel {
  static instances = []

  constructor(name) {
    this.name = name
    this.listeners = new Set()
    FakeBroadcastChannel.instances.push(this)
  }

  addEventListener(_type, listener) {
    this.listeners.add(listener)
  }

  removeEventListener(_type, listener) {
    this.listeners.delete(listener)
  }

  postMessage(payload) {
    for (const listener of this.listeners) {
      listener({ data: payload })
    }
  }

  close() {
    this.listeners.clear()
  }
}

function createStorageMock() {
  const store = new Map()
  return {
    getItem: vi.fn((key) => (store.has(key) ? store.get(key) : null)),
    setItem: vi.fn((key, value) => {
      store.set(key, String(value))
    }),
    removeItem: vi.fn((key) => {
      store.delete(key)
    }),
    clear: vi.fn(() => store.clear()),
    key: vi.fn((index) => Array.from(store.keys())[index] || null),
    get length() {
      return store.size
    },
  }
}

function seedHoldingsSyncMeta(holdings, version = 'cloud-v1', portfolioId = 'me') {
  writeHoldingsSyncMeta(portfolioId, createCleanHoldingsSyncMeta(version, holdings))
}

function mockVersionedCloudSave(version = 'cloud-v2') {
  global.fetch = vi.fn(async (input) => {
    if (String(input) === '/api/brain') {
      return { ok: true, json: async () => ({ ok: true, version }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
}

const expectAbortableFetch = (url) => {
  expect(global.fetch).toHaveBeenCalledWith(
    url,
    expect.objectContaining({
      signal: expect.any(AbortSignal),
    })
  )
}

function createPersistenceProps(overrides = {}) {
  return {
    activePortfolioId: 'me',
    canPersistPortfolioData: true,
    canUseCloud: false,
    tab: 'holdings',
    holdings: null,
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
    setHoldings: vi.fn(),
    setHoldingsSyncConflict: vi.fn(),
    setSaved: vi.fn(),
    cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
    cloudSaveTimersRef: { current: {} },
    normalizeHoldings: vi.fn((rows) => rows),
    savePortfolioData: vi.fn(),
    buildHoldingDossiers: vi.fn(() => []),
    applyMarketQuotesToHoldings: vi.fn((rows) => rows),
    normalizeHoldingDossiers: vi.fn((rows) => rows || []),
    normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
    normalizeDailyReportEntry: vi.fn((row) => row),
    readSyncAt: vi.fn().mockReturnValue(0),
    writeSyncAt: vi.fn(),
    ...overrides,
  }
}

describe('hooks/usePortfolioPersistence.js', () => {
  beforeEach(() => {
    FakeBroadcastChannel.instances = []
    __resetPortfolioRealtimeSyncForTests()
    Object.defineProperty(window, 'BroadcastChannel', {
      value: FakeBroadcastChannel,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      value: FakeBroadcastChannel,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'localStorage', {
      value: createStorageMock(),
      configurable: true,
      writable: true,
    })
    global.fetch = vi.fn()
  })

  afterEach(() => {
    __resetPortfolioRealtimeSyncForTests()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('#1477 keeps new local-only tracked stocks out of the real persistence consumer while saving holdings locally', async () => {
    vi.useFakeTimers()
    localStorage.setItem(
      'pf-portfolios-v1',
      JSON.stringify([{ id: 'p-custom', name: '示範乙', trackedStocksLocalOnly: true }])
    )
    const props = createPersistenceProps({
      activePortfolioId: 'p-custom',
      holdings: [{ code: '2330', name: '台積電', type: '股票', qty: 1 }],
    })
    renderHook(() => usePortfolioPersistence(props))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000)
    })
    expect(props.savePortfolioData).toHaveBeenCalledWith('p-custom', 'holdings-v2', props.holdings)
    expect(global.fetch.mock.calls.filter(([url]) => url === '/api/tracked-stocks')).toHaveLength(0)
    expect(localStorage.getItem('pf-p-custom-tracked-sync-v1')).toBeNull()
  })

  it('#1356 boot projection must not overwrite another tab newer report bytes', async () => {
    const plainKey = 'pf-me-daily-report-v1'
    const newer = { id: 'foreign-newer', date: '2026-10-09' }
    const props = createPersistenceProps({
      dailyReport: { id: 'loaded-old', date: '2026-10-08' },
      savePortfolioData,
    })
    localStorage.setItem(plainKey, JSON.stringify(newer))
    renderHook(() => usePortfolioPersistence(props))
    expect(JSON.parse(localStorage.getItem(plainKey))).toEqual(newer)
  })

  it('persists holdings locally and debounces cloud save when user edits a holding', async () => {
    vi.useFakeTimers()

    const initialHoldings = [{ code: '2330', name: '台積電', type: '股票', qty: 1 }]
    const editedHoldings = [{ code: '2330', name: '台積電', type: '股票', qty: 5 }]
    const props = createPersistenceProps({
      holdings: initialHoldings,
      normalizeHoldings: vi.fn(() => [
        { code: '2330', name: '台積電', type: '股票', qty: 1, normalized: true },
      ]),
      cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    })

    seedHoldingsSyncMeta(initialHoldings)
    localStorage.setItem.mockClear()
    mockVersionedCloudSave()

    const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })

    // holdings 已在 setHoldings 時 normalize，persistence effect 直接存原值
    expect(props.savePortfolioData).toHaveBeenCalledWith('me', 'holdings-v2', initialHoldings)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000)
    })

    // Item 4 (Codex R1 + Qwen R3): first hydration captures baseline · no
    // redundant `save-holdings` POST fires on a read-only visit.
    let brainCallsAfterMount = global.fetch.mock.calls.filter(([url]) => url === '/api/brain')
    expect(brainCallsAfterMount).toHaveLength(0)

    // tracked-stocks still syncs on mount because it tracks the universe, not
    // a per-edit sync.
    const trackedStocksCalls = global.fetch.mock.calls.filter(
      ([url]) => url === '/api/tracked-stocks'
    )
    expect(trackedStocksCalls).toHaveLength(1)
    expect(trackedStocksCalls[0][1]).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        portfolioId: 'me',
        pid: 'me',
        stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      }),
    })

    // Simulate a real user edit (qty change) by rerendering with mutated holdings
    rerender({ ...props, holdings: editedHoldings })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000)
    })

    const brainCallsAfterEdit = global.fetch.mock.calls.filter(([url]) => url === '/api/brain')
    expect(brainCallsAfterEdit).toHaveLength(1)
    expect(brainCallsAfterEdit[0][1]).toEqual({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'save-holdings',
        data: editedHoldings,
        expectedVersion: 'cloud-v1',
      }),
    })
    expect(props.writeSyncAt).toHaveBeenCalledWith('pf-cloud-sync-at', expect.any(Number))
    expect(props.cloudSyncStateRef.current.syncedAt).toBeTypeOf('number')
    expect(readHoldingsSyncMeta('me')).toMatchObject({
      baseVersion: 'cloud-v2',
      dirty: false,
      conflict: null,
    })
  })

  describe('holdings cloud save gating (Item 4 · Codex R1 + Qwen R3 reconciled)', () => {
    it('does not POST save-holdings when only market-derived fields change between renders', async () => {
      vi.useFakeTimers()

      const props = createPersistenceProps({
        holdings: [{ code: '2330', name: '台積電', type: '股票', qty: 1, cost: 500, price: 600 }],
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
      })
      global.fetch = vi.fn().mockResolvedValue({})

      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })

      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })

      // Same user-editable fields · only market price diverged (market quote update).
      rerender({
        ...props,
        holdings: [{ code: '2330', name: '台積電', type: '股票', qty: 1, cost: 500, price: 700 }],
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })

      const brainCalls = global.fetch.mock.calls.filter(([url]) => url === '/api/brain')
      expect(brainCalls).toHaveLength(0)
    })

    it('captures baseline once per portfolio · switching portfolio does not fire save-holdings', async () => {
      vi.useFakeTimers()

      const meHoldings = [{ code: '2330', name: '台積電', type: '股票', qty: 1, cost: 500 }]
      const otherHoldings = [{ code: '0050', name: '元大台灣50', type: 'ETF', qty: 10, cost: 130 }]

      const initial = createPersistenceProps({
        activePortfolioId: 'me',
        holdings: meHoldings,
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
      })
      seedHoldingsSyncMeta(meHoldings, 'me-v1', 'me')
      seedHoldingsSyncMeta(otherHoldings, 'family-v1', 'family')
      mockVersionedCloudSave('family-v2')

      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: initial })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })
      // baseline captured for 'me' · no save
      expect(global.fetch.mock.calls.filter(([url]) => url === '/api/brain')).toHaveLength(0)

      // Switch to another portfolio with different holdings
      rerender({ ...initial, activePortfolioId: 'family', holdings: otherHoldings })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })
      // baseline captured for 'family' · still no save
      expect(global.fetch.mock.calls.filter(([url]) => url === '/api/brain')).toHaveLength(0)

      // Now user edits family holdings — should fire save
      rerender({
        ...initial,
        activePortfolioId: 'family',
        holdings: [{ code: '0050', name: '元大台灣50', type: 'ETF', qty: 12, cost: 130 }],
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })
      const brainCalls = global.fetch.mock.calls.filter(([url]) => url === '/api/brain')
      expect(brainCalls).toHaveLength(1)
      expect(JSON.parse(brainCalls[0][1].body)).toMatchObject({
        action: 'save-holdings',
        data: expect.arrayContaining([expect.objectContaining({ code: '0050', qty: 12 })]),
      })
    })

    it('fires save-holdings exactly once when user edits an editable field (alert)', async () => {
      vi.useFakeTimers()

      const props = createPersistenceProps({
        holdings: [{ code: '2330', name: '台積電', type: '股票', qty: 1, alert: '' }],
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
      })
      seedHoldingsSyncMeta(props.holdings)
      mockVersionedCloudSave()

      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })

      rerender({
        ...props,
        holdings: [{ code: '2330', name: '台積電', type: '股票', qty: 1, alert: '突破 1000' }],
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })

      const brainCalls = global.fetch.mock.calls.filter(([url]) => url === '/api/brain')
      expect(brainCalls).toHaveLength(1)
    })

    it('treats identity re-render with same data as no-op (no save fires)', async () => {
      vi.useFakeTimers()

      const holdings = [{ code: '2330', name: '台積電', type: '股票', qty: 1, cost: 500 }]
      const props = createPersistenceProps({
        holdings,
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
      })
      global.fetch = vi.fn().mockResolvedValue({})

      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })
      // New reference, identical user-editable fields
      rerender({
        ...props,
        holdings: [{ ...holdings[0] }],
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })

      const brainCalls = global.fetch.mock.calls.filter(([url]) => url === '/api/brain')
      expect(brainCalls).toHaveLength(0)
    })

    it('fires save-holdings when user adds first holding to an empty portfolio (Qwen R5 fix)', async () => {
      vi.useFakeTimers()

      const props = createPersistenceProps({
        holdings: [],
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
      })
      seedHoldingsSyncMeta([])
      mockVersionedCloudSave()

      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })
      // Empty baseline captured · no save yet
      expect(global.fetch.mock.calls.filter(([url]) => url === '/api/brain')).toHaveLength(0)

      // User adds first stock
      rerender({
        ...props,
        holdings: [{ code: '2330', name: '台積電', type: '股票', qty: 1, cost: 500 }],
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })

      const brainCalls = global.fetch.mock.calls.filter(([url]) => url === '/api/brain')
      expect(brainCalls).toHaveLength(1)
      expect(JSON.parse(brainCalls[0][1].body)).toMatchObject({
        action: 'save-holdings',
        data: expect.arrayContaining([expect.objectContaining({ code: '2330' })]),
      })
    })

    it('treats wave-2 cloud hydration with same user fields as no-op (Qwen R5 explicit coverage)', async () => {
      vi.useFakeTimers()

      // Wave 1: localStorage-hydrated holdings (no market price yet)
      const wave1 = [{ code: '2330', name: '台積電', type: '股票', qty: 1, cost: 500 }]
      // Wave 2: cloud hydration brings the same user fields but adds market data
      const wave2 = [
        { code: '2330', name: '台積電', type: '股票', qty: 1, cost: 500, price: 950, value: 950 },
      ]

      const props = createPersistenceProps({
        holdings: wave1,
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
      })
      global.fetch = vi.fn().mockResolvedValue({})

      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })

      rerender({ ...props, holdings: wave2 })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })

      // Wave-2 brings only market-derived fields · user-editable hash unchanged
      // · no redundant cloud POST.
      expect(global.fetch.mock.calls.filter(([url]) => url === '/api/brain')).toHaveLength(0)
    })
  })

  it.each([
    ['queued', 'saved'],
    ['queued', 'clean'],
    ['in-flight', 'saved'],
    ['in-flight', 'clean'],
  ])(
    '#1527 F6 %s save finishing as %s preserves B conflict and sync receipt',
    async (timing, outcome) => {
      vi.useFakeTimers()
      const initialHoldings = [{ code: '2330', name: '台積電', qty: 1, cost: 900 }]
      const editedHoldings = [{ code: '2330', name: '台積電', qty: 2, cost: 900 }]
      const bHoldings = [{ code: '2454', name: '聯發科', qty: 3, cost: 900 }]
      const bConflict = {
        kind: 'concurrent',
        cloudVersion: 'B-V2',
        cloudFingerprint: 'B-CONFLICT',
        detectedAt: 'fixture',
      }
      seedHoldingsSyncMeta(initialHoldings)
      writeHoldingsSyncMeta('b-1', {
        ...createCleanHoldingsSyncMeta('B-V1', bHoldings),
        dirty: true,
        conflict: bConflict,
      })
      const response = deferred()
      global.fetch = vi.fn(async (input, init) => {
        if (String(input) !== '/api/brain') return jsonResponse({ ok: true })
        const body = JSON.parse(init.body)
        if (body.action === 'save-holdings') return response.promise
        if (body.action === 'load-holdings')
          return jsonResponse({ holdings: editedHoldings, version: 'cloud-v2' })
        throw new Error(`unexpected action: ${body.action}`)
      })
      const props = createPersistenceProps({
        holdings: initialHoldings,
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 111 } },
      })
      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      rerender({ ...props, holdings: editedHoldings })
      if (timing === 'in-flight') {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(CLOUD_SAVE_DEBOUNCE)
        })
        expect(global.fetch.mock.calls.filter(([url]) => url === '/api/brain')).toHaveLength(1)
      }
      rerender({ ...props, activePortfolioId: 'b-1', holdings: bHoldings })
      expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(bConflict)
      props.setHoldingsSyncConflict.mockClear()
      await act(async () => {
        response.resolve(
          outcome === 'saved'
            ? jsonResponse({ ok: true, version: 'cloud-v2' })
            : jsonResponse({ error: 'version-conflict' }, 409)
        )
        await vi.advanceTimersByTimeAsync(CLOUD_SAVE_DEBOUNCE)
      })
      const bodies = global.fetch.mock.calls
        .filter(([url]) => url === '/api/brain')
        .map(([, init]) => JSON.parse(init.body))
      expect(bodies[0]).toEqual({
        action: 'save-holdings',
        data: editedHoldings,
        expectedVersion: 'cloud-v1',
      })
      expect(bodies).toHaveLength(outcome === 'saved' ? 1 : 2)
      expect(readHoldingsSyncMeta('me')).toMatchObject({
        baseVersion: 'cloud-v2',
        dirty: false,
        conflict: null,
      })
      expect(readHoldingsSyncMeta('b-1')).toMatchObject({ conflict: bConflict })
      expect(props.setHoldingsSyncConflict).not.toHaveBeenCalled()
      expect(props.cloudSyncStateRef.current.syncedAt).toBe(111)
      expect(props.writeSyncAt).not.toHaveBeenCalled()
      expect(props.setSaved).not.toHaveBeenCalled()
    }
  )

  it('409 refetch with different cloud rows records a persistent conflict without retrying', async () => {
    vi.useFakeTimers()
    const initialHoldings = [{ code: '2330', name: '台積電', qty: 1, cost: 900 }]
    const editedHoldings = [{ code: '2330', name: '台積電', qty: 2, cost: 900 }]
    const props = createPersistenceProps({
      holdings: initialHoldings,
      cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    })
    seedHoldingsSyncMeta(initialHoldings)

    global.fetch = vi.fn(async (input, init) => {
      if (String(input) === '/api/tracked-stocks') {
        return { ok: true, json: async () => ({ ok: true }) }
      }
      const body = JSON.parse(init.body)
      if (body.action === 'save-holdings') {
        return { ok: false, status: 409, json: async () => ({ error: 'version-conflict' }) }
      }
      if (body.action === 'load-holdings') {
        return {
          ok: true,
          json: async () => ({
            holdings: [{ code: '2330', name: '台積電', qty: 3, cost: 900 }],
            version: 'cloud-v2',
          }),
        }
      }
      throw new Error(`unexpected action: ${body.action}`)
    })

    const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
    rerender({ ...props, holdings: editedHoldings })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000)
    })

    const brainBodies = global.fetch.mock.calls
      .filter(([url]) => url === '/api/brain')
      .map(([, init]) => JSON.parse(init.body))
    expect(brainBodies).toEqual([
      { action: 'save-holdings', data: editedHoldings, expectedVersion: 'cloud-v1' },
      { action: 'load-holdings' },
    ])
    expect(readHoldingsSyncMeta('me')).toMatchObject({
      baseVersion: 'cloud-v1',
      dirty: true,
      conflict: { kind: 'concurrent', cloudVersion: 'cloud-v2' },
    })
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'concurrent', cloudVersion: 'cloud-v2' })
    )
    expect(props.writeSyncAt).not.toHaveBeenCalled()
  })

  it('409 refetch with pending local content treats timeout-after-commit as clean', async () => {
    vi.useFakeTimers()
    const initialHoldings = [{ code: '2330', name: '台積電', qty: 1, cost: 900 }]
    const editedHoldings = [{ code: '2330', name: '台積電', qty: 2, cost: 900 }]
    const props = createPersistenceProps({
      holdings: initialHoldings,
      cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    })
    seedHoldingsSyncMeta(initialHoldings)

    global.fetch = vi.fn(async (input, init) => {
      if (String(input) === '/api/tracked-stocks') {
        return { ok: true, json: async () => ({ ok: true }) }
      }
      const body = JSON.parse(init.body)
      if (body.action === 'save-holdings') {
        return { ok: false, status: 409, json: async () => ({ error: 'version-conflict' }) }
      }
      if (body.action === 'load-holdings') {
        return {
          ok: true,
          json: async () => ({ holdings: editedHoldings, version: 'cloud-v2' }),
        }
      }
      throw new Error(`unexpected action: ${body.action}`)
    })

    const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
    rerender({ ...props, holdings: editedHoldings })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000)
    })

    expect(readHoldingsSyncMeta('me')).toMatchObject({
      baseVersion: 'cloud-v2',
      dirty: false,
      conflict: null,
    })
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(null)
    expect(props.writeSyncAt).toHaveBeenCalledWith('pf-cloud-sync-at', expect.any(Number))
  })

  it('explicit local overwrite refetches a fresh token before the confirmed CAS save', async () => {
    const localHoldings = [{ code: '2330', name: '台積電', qty: 2, cost: 900 }]
    writeHoldingsSyncMeta('me', {
      ...createCleanHoldingsSyncMeta('cloud-v1', [
        { code: '2330', name: '台積電', qty: 1, cost: 900 },
      ]),
      dirty: true,
      conflict: {
        kind: 'concurrent',
        cloudVersion: 'cloud-v2',
        cloudFingerprint: 'different-cloud',
        detectedAt: '2026-07-19T05:00:00.000Z',
      },
    })
    const props = createPersistenceProps({
      holdings: localHoldings,
      cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    })

    global.fetch = vi.fn(async (input, init) => {
      if (String(input) === '/api/tracked-stocks') {
        return { ok: true, json: async () => ({ ok: true }) }
      }
      const body = JSON.parse(init.body)
      if (body.action === 'load-holdings') {
        return {
          ok: true,
          json: async () => ({
            holdings: [{ code: '2330', name: '台積電', qty: 3, cost: 900 }],
            version: 'cloud-v3',
          }),
        }
      }
      if (body.action === 'save-holdings') {
        return { ok: true, json: async () => ({ ok: true, version: 'cloud-v4' }) }
      }
      throw new Error(`unexpected action: ${body.action}`)
    })

    const { result } = renderHook(() => usePortfolioPersistence(props))
    await act(async () => {
      await result.current.overwriteCloudWithLocal()
    })

    const brainBodies = global.fetch.mock.calls
      .filter(([url]) => url === '/api/brain')
      .map(([, init]) => JSON.parse(init.body))
    expect(brainBodies).toEqual([
      { action: 'load-holdings' },
      {
        action: 'save-holdings',
        data: localHoldings,
        expectedVersion: 'cloud-v3',
        confirmOverwrite: true,
      },
    ])
    expect(readHoldingsSyncMeta('me')).toMatchObject({
      baseVersion: 'cloud-v4',
      dirty: false,
      conflict: null,
    })
  })

  it('5xx save response keeps the old base token dirty', async () => {
    vi.useFakeTimers()
    const initialHoldings = [{ code: '2330', name: '台積電', qty: 1 }]
    const props = createPersistenceProps({
      holdings: initialHoldings,
      cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    })
    seedHoldingsSyncMeta(initialHoldings)
    global.fetch = vi.fn(async (input) =>
      String(input) === '/api/brain'
        ? { ok: false, status: 503, json: async () => ({ error: 'storage-unavailable' }) }
        : { ok: true, json: async () => ({ ok: true }) }
    )

    const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
    rerender({ ...props, holdings: [{ code: '2330', name: '台積電', qty: 2 }] })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000)
    })

    expect(readHoldingsSyncMeta('me')).toMatchObject({
      baseVersion: 'cloud-v1',
      dirty: true,
      conflict: null,
    })
    expect(props.writeSyncAt).not.toHaveBeenCalled()
  })

  it('sends save-holdings within 1s after a trade apply and supports retry after failure (C-fix-11 Item 2)', async () => {
    vi.useFakeTimers()
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const initialHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }]
      const props = createPersistenceProps({
        holdings: initialHoldings,
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
      })
      seedHoldingsSyncMeta(initialHoldings)
      let failSave = true
      global.fetch = vi.fn(async (input) => {
        if (String(input) === '/api/brain') {
          if (failSave) {
            return { ok: false, status: 503, json: async () => ({ error: 'offline' }) }
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, version: 'cloud-v2' }) }
        }
        return { ok: true, json: async () => ({ ok: true }) }
      })

      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      requestImmediateHoldingsCloudSave('me')
      rerender({ ...props, holdings: [{ code: '2330', name: '台積電', qty: 2000, cost: 950 }] })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })

      const brainCalls = global.fetch.mock.calls.filter(([url]) => String(url) === '/api/brain')
      expect(brainCalls).toHaveLength(1)
      expect(getHoldingsCloudSyncStatus('me')).toBe('failed')

      failSave = false
      await act(async () => {
        await retryHoldingsCloudSave('me')
        await vi.advanceTimersByTimeAsync(100)
      })
      const brainCallsAfterRetry = global.fetch.mock.calls.filter(
        ([url]) => String(url) === '/api/brain'
      )
      expect(brainCallsAfterRetry).toHaveLength(2)
      expect(getHoldingsCloudSyncStatus('me')).toBe('saved')
    } finally {
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('C-fix-12 item 2: trade apply when baseline is undefined sends within 1s and resolves to saved', async () => {
    vi.useFakeTimers()
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const props = createPersistenceProps({
        holdings: markSeedFallbackHoldings([
          { code: '2330', name: '台積電', qty: 1000, cost: 900 },
        ]),
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
      })
      global.fetch = vi.fn(async (input, init) => {
        if (String(input) === '/api/brain') {
          const body = JSON.parse(init.body)
          if (body.action === 'load-holdings') {
            return { ok: true, status: 200, json: async () => ({ holdings: [], version: null }) }
          }
          if (body.action === 'save-holdings') {
            return { ok: true, status: 200, json: async () => ({ ok: true, version: 'cloud-v1' }) }
          }
        }
        return { ok: true, json: async () => ({ ok: true }) }
      })

      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      requestImmediateHoldingsCloudSave('me')
      expect(getHoldingsCloudSyncStatus('me')).toBe('saving')
      rerender({ ...props, holdings: [{ code: '2330', name: '台積電', qty: 1500, cost: 920 }] })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })

      const saveCalls = global.fetch.mock.calls.filter(([url, init]) => {
        if (String(url) !== '/api/brain') return false
        return JSON.parse(init.body).action === 'save-holdings'
      })
      expect(saveCalls).toHaveLength(1)
      expect(getHoldingsCloudSyncStatus('me')).toBe('saved')
    } finally {
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('C-fix-12 item 2: trade apply with unchanged holdings does not send and resolves to saved', async () => {
    vi.useFakeTimers()
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const initialHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }]
      const props = createPersistenceProps({
        holdings: initialHoldings,
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
      })
      seedHoldingsSyncMeta(initialHoldings)
      global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }))

      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      requestImmediateHoldingsCloudSave('me')
      expect(getHoldingsCloudSyncStatus('me')).toBe('saving')
      rerender({ ...props, holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }] })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })

      expect(global.fetch.mock.calls.filter(([url]) => String(url) === '/api/brain')).toHaveLength(
        0
      )
      expect(getHoldingsCloudSyncStatus('me')).toBe('saved')

      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000)
      })
      expect(global.fetch.mock.calls.filter(([url]) => String(url) === '/api/brain')).toHaveLength(
        0
      )
    } finally {
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('C-fix-12 item 2: non-trade first read does not send save-holdings', async () => {
    vi.useFakeTimers()
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const props = createPersistenceProps({
        holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }],
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
      })
      global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }))

      renderHook(() => usePortfolioPersistence(props))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(25000)
      })

      expect(global.fetch.mock.calls.filter(([url]) => String(url) === '/api/brain')).toHaveLength(
        0
      )
    } finally {
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('C-fix-12 item 2: trade apply with existing conflict and unchanged hash resolves to blocked', async () => {
    vi.useFakeTimers()
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const initialHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }]
      const props = createPersistenceProps({
        holdings: initialHoldings,
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
      })
      writeHoldingsSyncMeta('me', {
        ...createCleanHoldingsSyncMeta('cloud-v1', initialHoldings),
        dirty: true,
        conflict: {
          kind: 'concurrent',
          cloudVersion: 'cloud-v2',
          cloudFingerprint: 'other-cloud',
          detectedAt: '2026-12-24T01:00:00.000Z',
        },
      })
      global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }))

      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      requestImmediateHoldingsCloudSave('me')
      expect(getHoldingsCloudSyncStatus('me')).toBe('saving')
      rerender({ ...props, holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }] })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })

      expect(global.fetch.mock.calls.filter(([url]) => String(url) === '/api/brain')).toHaveLength(
        0
      )
      expect(getHoldingsCloudSyncStatus('me')).toBe('blocked')
    } finally {
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('does not persist seed fallback holdings to local storage or cloud', async () => {
    vi.useFakeTimers()

    const props = createPersistenceProps({
      holdings: markSeedFallbackHoldings([{ code: '2308', name: '台達電', type: '股票', qty: 1 }]),
      cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    })

    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) })

    renderHook(() => usePortfolioPersistence(props))

    expect(props.savePortfolioData).not.toHaveBeenCalledWith('me', 'holdings-v2', expect.any(Array))

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000)
    })

    const brainCalls = global.fetch.mock.calls.filter(([url]) => url === '/api/brain')
    expect(brainCalls).toHaveLength(0)
  })

  it('pulls analysis history from cloud when TTL expires on daily tab', async () => {
    const props = createPersistenceProps({
      canPersistPortfolioData: false,
      canUseCloud: true,
      tab: 'daily',
      analysisHistory: [{ id: 1, date: '2026-03-26' }],
      setAnalysisHistory: vi.fn((updater) => {
        if (typeof updater === 'function') updater([{ id: 1, date: '2026-03-26' }])
      }),
      normalizeAnalysisHistoryEntries: vi.fn(() => [
        { id: 2, date: '2026-03-27', normalized: true },
      ]),
    })

    global.fetch = vi.fn(async (input) => {
      if (String(input) === '/api/brain?action=history') {
        return { ok: true, json: async () => ({ history: [{ id: 2, date: '2026-03-27' }] }) }
      }
      throw new Error(`unexpected fetch: ${String(input)}`)
    })

    renderHook(() => usePortfolioPersistence(props))

    await waitFor(() => {
      expectAbortableFetch('/api/brain?action=history')
    })

    expect(props.setAnalysisHistory).toHaveBeenCalled()
    expect(props.savePortfolioData).toHaveBeenCalledWith('me', 'analysis-history-v1', [
      { id: 2, date: '2026-03-27', normalized: true },
    ])
    expect(props.writeSyncAt).toHaveBeenCalledWith('pf-analysis-cloud-sync-at', expect.any(Number))
  })

  it('repairs a failed daily report from usable cloud analysis history', async () => {
    const props = createPersistenceProps({
      canPersistPortfolioData: false,
      canUseCloud: true,
      tab: 'daily',
      dailyReport: BAD_DAILY_REPORT_2026_05_13,
      analysisHistory: [BAD_DAILY_REPORT_2026_05_13],
      setAnalysisHistory: vi.fn((updater) => {
        if (typeof updater === 'function') updater([BAD_DAILY_REPORT_2026_05_13])
      }),
      normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
    })

    global.fetch = vi.fn(async (input) => {
      if (String(input) === '/api/brain?action=history') {
        return {
          ok: true,
          json: async () => ({
            history: [BAD_DAILY_REPORT_2026_05_13, GOOD_DAILY_REPORT_2026_05_12],
          }),
        }
      }
      throw new Error(`unexpected fetch: ${String(input)}`)
    })

    renderHook(() => usePortfolioPersistence(props))

    await waitFor(() => {
      expect(props.setDailyReport).toHaveBeenCalledWith(
        expect.objectContaining({
          id: GOOD_DAILY_REPORT_2026_05_12.id,
          canonical: true,
          usable: true,
        })
      )
    })
    expect(props.savePortfolioData).toHaveBeenCalledWith(
      'me',
      'daily-report-v1',
      expect.objectContaining({ id: GOOD_DAILY_REPORT_2026_05_12.id })
    )
  })

  it('upgrades a same-id t0 report from cloud history and skips re-writing an identical version', async () => {
    const localT0 = {
      id: 501,
      date: '2026/12/23',
      marketDate: '2026-12-23',
      reportFormat: 'fixed',
      fixedMarketNote: { schemaVersion: 1, kind: 'closing', dataDate: '2026-12-23', blocks: [{}] },
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      generatedAt: '2026-12-23T14:35:00.000Z',
    }
    const cloudT1 = {
      ...localT0,
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      generatedAt: '2026-12-23T14:55:00.000Z',
    }
    const props = createPersistenceProps({
      canPersistPortfolioData: false,
      canUseCloud: true,
      tab: 'daily',
      dailyReport: localT0,
      analysisHistory: [localT0],
      setAnalysisHistory: vi.fn((updater) => {
        if (typeof updater === 'function') updater([localT0])
      }),
      normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
    })

    global.fetch = vi.fn(async (input) => {
      if (String(input) === '/api/brain?action=history') {
        return {
          ok: true,
          json: async () => ({ history: [cloudT1] }),
        }
      }
      throw new Error(`unexpected fetch: ${String(input)}`)
    })

    renderHook(() => usePortfolioPersistence(props))

    await waitFor(() => {
      expect(props.setDailyReport).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 501,
          analysisStage: 't1-confirmed',
          generatedAt: '2026-12-23T14:55:00.000Z',
        })
      )
    })
    expect(props.savePortfolioData).toHaveBeenCalledWith(
      'me',
      'daily-report-v1',
      expect.objectContaining({
        id: 501,
        analysisStage: 't1-confirmed',
        generatedAt: '2026-12-23T14:55:00.000Z',
      })
    )

    // Re-receiving the exact same confirmed version must NOT call setDailyReport again.
    const sameProps = createPersistenceProps({
      canPersistPortfolioData: false,
      canUseCloud: true,
      tab: 'daily',
      dailyReport: cloudT1,
      analysisHistory: [cloudT1],
      setAnalysisHistory: vi.fn((updater) => {
        if (typeof updater === 'function') updater([cloudT1])
      }),
      normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
    })

    renderHook(() => usePortfolioPersistence(sameProps))

    await waitFor(() => {
      expect(sameProps.setAnalysisHistory).toHaveBeenCalled()
    })
    expect(sameProps.setDailyReport).not.toHaveBeenCalled()
  })

  it('pulls research history from cloud with dedupe and recency ordering', async () => {
    const props = createPersistenceProps({
      canPersistPortfolioData: false,
      canUseCloud: true,
      tab: 'research',
      researchHistory: [
        { timestamp: 3, title: 'keep-newest' },
        { timestamp: 1, title: 'old-existing' },
      ],
    })

    global.fetch = vi.fn(async (input) => {
      if (String(input) === '/api/research') {
        return {
          ok: true,
          json: async () => ({
            reports: [
              { timestamp: 2, title: 'cloud-middle' },
              { timestamp: 1, title: 'duplicate-ignored' },
            ],
          }),
        }
      }
      throw new Error(`unexpected fetch: ${String(input)}`)
    })

    renderHook(() => usePortfolioPersistence(props))

    await waitFor(() => {
      expectAbortableFetch('/api/research')
    })

    expect(props.setResearchHistory).toHaveBeenCalledWith([
      { timestamp: 3, title: 'keep-newest' },
      { timestamp: 2, title: 'cloud-middle' },
      { timestamp: 1, title: 'old-existing' },
    ])
    expect(props.savePortfolioData).toHaveBeenCalledWith('me', 'research-history-v1', [
      { timestamp: 3, title: 'keep-newest' },
      { timestamp: 2, title: 'cloud-middle' },
      { timestamp: 1, title: 'old-existing' },
    ])
    expect(props.writeSyncAt).toHaveBeenCalledWith('pf-research-cloud-sync-at', expect.any(Number))
  })

  it('keeps local persistence healthy when cloud save fails', async () => {
    vi.useFakeTimers()

    const props = createPersistenceProps({
      holdings: [{ code: '2330', name: '台積電', type: '股票', qty: 1 }],
      normalizeHoldings: vi.fn(() => [
        { code: '2330', name: '台積電', type: '股票', qty: 1, normalized: true },
      ]),
      cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    })

    seedHoldingsSyncMeta(props.holdings)
    global.fetch = vi.fn().mockRejectedValue(new Error('cloud down'))

    const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })

    expect(props.savePortfolioData).toHaveBeenCalledWith('me', 'holdings-v2', [
      { code: '2330', name: '台積電', type: '股票', qty: 1 },
    ])

    // Trigger a real holdings mutation so the cloud-save path actually runs
    // (post Item 4 gating, first mount no longer fires save-holdings).
    rerender({
      ...props,
      holdings: [{ code: '2330', name: '台積電', type: '股票', qty: 2 }],
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000)
    })

    expect(global.fetch.mock.calls.filter(([url]) => url === '/api/tracked-stocks')).toHaveLength(1)
    expect(global.fetch.mock.calls.filter(([url]) => url === '/api/brain')).toHaveLength(1)
    expect(props.writeSyncAt).not.toHaveBeenCalled()
    expect(props.cloudSyncStateRef.current.syncedAt).toBe(0)
    expect(readHoldingsSyncMeta('me')).toMatchObject({
      baseVersion: 'cloud-v1',
      dirty: true,
      conflict: null,
    })
  })

  it('skips re-saving watchlist when synced state already matches local storage', () => {
    const watchlist = [
      { code: '2454', name: '聯發科', price: 1250, target: 1500, status: '觀察中' },
    ]
    localStorage.setItem('pf-me-watchlist-v1', JSON.stringify(watchlist))

    const props = createPersistenceProps({
      watchlist,
    })

    renderHook(() => usePortfolioPersistence(props))

    expect(props.savePortfolioData).not.toHaveBeenCalledWith('me', 'watchlist-v1', watchlist)
  })

  it('#1463 does not persist a confirmed history read even when its value matches React state', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const plainKey = 'pf-me-analysis-history-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    localStorage.setItem(plainKey, JSON.stringify([{ id: 'loaded-history' }]))
    const owner = createPortfolioReadingsOwner()
    await owner.load('me', { foreground: true })
    const historyReading = owner.getPortfolio('me').fields.analysisHistory
    expect(historyReading.projectionKind).toBe('confirmed')
    const foreign = [{ id: 'foreign-after-read' }]
    await writeEncryptedPortfolioField({
      plainKey,
      userIdentity: 'me',
      value: foreign,
      removePlaintext: true,
    })
    const cipher = localStorage.getItem(encryptedKey)
    localStorage.setItem.mockClear()
    localStorage.removeItem.mockClear()
    renderHook(() =>
      usePortfolioPersistence(
        createPersistenceProps({
          readingsOwner: owner,
          analysisHistory: historyReading.selected.value,
          savePortfolioData,
        })
      )
    )
    expect(localStorage.getItem(encryptedKey)).toBe(cipher)
    expect(localStorage.setItem.mock.calls.filter(([key]) => key === plainKey)).toEqual([])
    expect(localStorage.removeItem).not.toHaveBeenCalledWith(encryptedKey)
  })

  it('#1463 only persists history matching the current committed owner edit', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const plainKey = 'pf-me-analysis-history-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    const newer = [{ id: 'stored-foreign' }]
    const edit = [{ id: 'committed-edit' }]
    await writeEncryptedPortfolioField({
      plainKey,
      userIdentity: 'me',
      value: newer,
      removePlaintext: true,
    })
    const cipher = localStorage.getItem(encryptedKey)
    const owner = createPortfolioReadingsOwner()
    owner.edit('me', 'analysisHistory', edit)
    const props = createPersistenceProps({
      readingsOwner: owner,
      analysisHistory: [{ id: 'older-react-state' }],
      savePortfolioData,
    })
    localStorage.setItem.mockClear()
    localStorage.removeItem.mockClear()
    const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
    expect(localStorage.getItem(encryptedKey)).toBe(cipher)
    expect(localStorage.setItem.mock.calls.filter(([key]) => key === plainKey)).toEqual([])
    expect(localStorage.removeItem).not.toHaveBeenCalledWith(encryptedKey)
    rerender({ ...props, analysisHistory: edit })
    expect(JSON.parse(localStorage.getItem(plainKey))).toEqual(edit)
    expect(localStorage.getItem(encryptedKey)).toBeNull()
  })

  it('only persists notes matching the current committed owner edit, never an older React projection', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const plainKey = 'pf-me-notes-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    const newer = { customNotes: 'stored foreign value' }
    const edit = { customNotes: 'current committed edit' }
    await writeEncryptedPortfolioField({
      plainKey,
      userIdentity: 'me',
      value: newer,
      removePlaintext: true,
    })
    const cipher = localStorage.getItem(encryptedKey)
    const owner = createPortfolioReadingsOwner()
    owner.edit('me', 'portfolioNotes', edit)
    const pending = []
    const migrate = localCrypto.migratePortfolioField
    vi.spyOn(localCrypto, 'migratePortfolioField').mockImplementation((options) => {
      const promise = migrate(options)
      pending.push(promise)
      return promise
    })
    const props = createPersistenceProps({
      readingsOwner: owner,
      portfolioNotes: { customNotes: 'older React state' },
      savePortfolioData,
    })
    const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
    await act(async () => {
      await Promise.all(pending)
    })
    expect(localStorage.getItem(encryptedKey)).toBe(cipher)
    expect(
      await localCrypto.readEncryptedPortfolioField({ plainKey, userIdentity: 'me' })
    ).toMatchObject({ status: 'decrypted', value: newer })
    rerender({ ...props, portfolioNotes: edit })
    await act(async () => {
      await Promise.all(pending)
    })
    expect(localStorage.getItem(plainKey)).toBeNull()
    expect(localStorage.getItem(encryptedKey)).not.toBe(cipher)
    expect(
      await localCrypto.readEncryptedPortfolioField({ plainKey, userIdentity: 'me' })
    ).toMatchObject({ status: 'decrypted', value: edit })
  })

  it('migrates persisted portfolio notes from plaintext to encrypted local storage', async () => {
    Object.defineProperty(globalThis, 'crypto', {
      value: webcrypto,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(window, 'crypto', {
      value: webcrypto,
      configurable: true,
      writable: true,
    })
    const storage = createStorageMock()
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(window, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    })
    const notesKey = 'pf-me-notes-v1'
    localStorage.setItem(notesKey, JSON.stringify({ riskProfile: '穩健', customNotes: '避開槓桿' }))

    const props = createPersistenceProps({
      portfolioNotes: { riskProfile: '穩健', customNotes: '避開槓桿' },
    })

    renderHook(() => usePortfolioPersistence(props))

    await waitFor(() => {
      expect(localStorage.getItem(notesKey) == null).toBe(true)
      expect(localStorage.getItem(getEncryptedPortfolioFieldKey(notesKey))).toContain('"AES-GCM"')
    })
  })

  it('cleans up pending cloud save timers on unmount', async () => {
    vi.useFakeTimers()

    const props = createPersistenceProps({
      holdings: [{ code: '2330', name: '台積電', type: '股票', qty: 1 }],
      normalizeHoldings: vi.fn(() => [
        { code: '2330', name: '台積電', type: '股票', qty: 1, normalized: true },
      ]),
      cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    })

    global.fetch = vi.fn().mockResolvedValue({})

    const { unmount } = renderHook(() => usePortfolioPersistence(props))
    unmount()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000)
    })

    expect(global.fetch).not.toHaveBeenCalled()
    expect(props.writeSyncAt).not.toHaveBeenCalled()
  })

  it('rebuilds holding dossiers only when derived payload changes', async () => {
    const nextDossiers = [{ code: '2330', score: 80 }]
    const stableProps = createPersistenceProps({
      holdings: [{ code: '2330', qty: 1 }],
      holdingDossiers: [{ code: '2330', score: 80 }],
      buildHoldingDossiers: vi.fn(() => nextDossiers),
      normalizeHoldingDossiers: vi.fn((rows) => rows || []),
    })

    renderHook(() => usePortfolioPersistence(stableProps))
    expect(stableProps.setHoldingDossiers).not.toHaveBeenCalled()

    const changedProps = createPersistenceProps({
      holdings: [{ code: '2330', qty: 1 }],
      holdingDossiers: [{ code: '2330', score: 60 }],
      buildHoldingDossiers: vi.fn(() => nextDossiers),
      normalizeHoldingDossiers: vi.fn((rows) => rows || []),
    })

    renderHook(() => usePortfolioPersistence(changedProps))
    expect(changedProps.setHoldingDossiers).toHaveBeenCalledWith(nextDossiers)
  })

  it('treats malformed analysis history payloads as an empty successful sync', async () => {
    const props = createPersistenceProps({
      canPersistPortfolioData: false,
      canUseCloud: true,
      tab: 'daily',
    })

    global.fetch = vi.fn(async (input) => {
      if (String(input) === '/api/brain?action=history') {
        return { ok: true, json: async () => ({ history: 'oops-not-an-array' }) }
      }
      throw new Error(`unexpected fetch: ${String(input)}`)
    })

    renderHook(() => usePortfolioPersistence(props))

    await waitFor(() => {
      expectAbortableFetch('/api/brain?action=history')
    })

    expect(props.setAnalysisHistory).toHaveBeenCalledTimes(1)
    expect(props.savePortfolioData).not.toHaveBeenCalledWith(
      'me',
      'analysis-history-v1',
      expect.anything()
    )
    expect(props.writeSyncAt).toHaveBeenCalledWith('pf-analysis-cloud-sync-at', expect.any(Number))
  })

  it('keeps existing local analysis history when cloud history payload is malformed', async () => {
    const existingHistory = [{ id: 'local-1', date: '2026/12/23' }]
    let currentHistory = existingHistory
    const props = createPersistenceProps({
      canPersistPortfolioData: false,
      canUseCloud: true,
      tab: 'daily',
      analysisHistory: existingHistory,
      setAnalysisHistory: vi.fn((updater) => {
        currentHistory = typeof updater === 'function' ? updater(currentHistory) : updater
      }),
    })

    global.fetch = vi.fn(async (input) => {
      if (String(input) === '/api/brain?action=history') {
        return { ok: true, json: async () => ({ history: 'oops-not-an-array' }) }
      }
      throw new Error(`unexpected fetch: ${String(input)}`)
    })

    renderHook(() => usePortfolioPersistence(props))

    await waitFor(() => {
      expectAbortableFetch('/api/brain?action=history')
    })

    expect(props.savePortfolioData).not.toHaveBeenCalledWith(
      'me',
      'analysis-history-v1',
      expect.anything()
    )
    expect(currentHistory).toEqual(existingHistory)
    expect(props.writeSyncAt).toHaveBeenCalledWith('pf-analysis-cloud-sync-at', expect.any(Number))
  })

  it('keeps existing research history when the payload shape is malformed', async () => {
    const props = createPersistenceProps({
      canPersistPortfolioData: false,
      canUseCloud: true,
      tab: 'research',
      researchHistory: [{ timestamp: 1, title: 'existing' }],
    })

    global.fetch = vi.fn(async (input) => {
      if (String(input) === '/api/research') {
        return { ok: true, json: async () => ({ reports: { bad: true } }) }
      }
      throw new Error(`unexpected fetch: ${String(input)}`)
    })

    renderHook(() => usePortfolioPersistence(props))

    await waitFor(() => {
      expectAbortableFetch('/api/research')
    })

    expect(props.setResearchHistory).toHaveBeenCalledWith([{ timestamp: 1, title: 'existing' }])
    expect(props.savePortfolioData).toHaveBeenCalledWith('me', 'research-history-v1', [
      { timestamp: 1, title: 'existing' },
    ])
    expect(props.writeSyncAt).toHaveBeenCalledWith('pf-research-cloud-sync-at', expect.any(Number))
  })

  it('applies realtime daily report and analysis history updates for the active portfolio', async () => {
    const props = createPersistenceProps({
      activePortfolioId: 'me',
      normalizeAnalysisHistoryEntries: vi.fn((rows) =>
        Array.isArray(rows) ? rows.map((row) => ({ ...row, normalized: true })) : []
      ),
      normalizeDailyReportEntry: vi.fn((row) => ({ ...row, normalizedDaily: true })),
    })

    renderHook(() => usePortfolioPersistence(props))

    await waitFor(() => {
      expect(FakeBroadcastChannel.instances).toHaveLength(1)
    })

    FakeBroadcastChannel.instances[0].postMessage({
      type: 'portfolio-field',
      portfolioId: 'me',
      suffix: 'daily-report-v1',
      value: { id: 'daily-1', date: '2026/04/26' },
    })
    FakeBroadcastChannel.instances[0].postMessage({
      type: 'portfolio-field',
      portfolioId: 'me',
      suffix: 'analysis-history-v1',
      value: [{ id: 'h-1', date: '2026/04/25' }],
    })

    await waitFor(() => {
      expect(props.setDailyReport).toHaveBeenCalledWith({
        id: 'daily-1',
        date: '2026/04/26',
        normalizedDaily: true,
      })
      expect(props.setAnalysisHistory).toHaveBeenCalledWith([
        { id: 'h-1', date: '2026/04/25', normalized: true },
      ])
    })
  })

  it('upgrades a same-id t0 report from cross-tab analysis-history sync and ignores an identical version', async () => {
    const localT0 = {
      id: 501,
      date: '2026/12/23',
      marketDate: '2026-12-23',
      reportFormat: 'fixed',
      fixedMarketNote: { schemaVersion: 1, kind: 'closing', dataDate: '2026-12-23', blocks: [{}] },
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      generatedAt: '2026-12-23T14:35:00.000Z',
    }
    const tabT1 = {
      ...localT0,
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      generatedAt: '2026-12-23T14:55:00.000Z',
    }

    const props = createPersistenceProps({
      activePortfolioId: 'me',
      dailyReport: localT0,
      analysisHistory: [localT0],
      normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
      normalizeDailyReportEntry: vi.fn((row) => row),
    })

    const first = renderHook(() => usePortfolioPersistence(props))
    await waitFor(() => {
      expect(FakeBroadcastChannel.instances).toHaveLength(1)
    })

    FakeBroadcastChannel.instances[0].postMessage({
      type: 'portfolio-field',
      portfolioId: 'me',
      suffix: 'analysis-history-v1',
      value: [tabT1],
    })

    await waitFor(() => {
      expect(props.setDailyReport).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 501,
          analysisStage: 't1-confirmed',
          generatedAt: '2026-12-23T14:55:00.000Z',
        })
      )
    })
    first.unmount()
    __resetPortfolioRealtimeSyncForTests()

    const sameProps = createPersistenceProps({
      activePortfolioId: 'me',
      dailyReport: tabT1,
      analysisHistory: [tabT1],
      normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
      normalizeDailyReportEntry: vi.fn((row) => row),
    })

    renderHook(() => usePortfolioPersistence(sameProps))
    await waitFor(() => {
      expect(FakeBroadcastChannel.instances.length).toBeGreaterThanOrEqual(2)
    })

    const activeChannel = FakeBroadcastChannel.instances.at(-1)
    activeChannel.postMessage({
      type: 'portfolio-field',
      portfolioId: 'me',
      suffix: 'analysis-history-v1',
      value: [{ ...tabT1 }],
    })

    await waitFor(() => {
      expect(sameProps.setAnalysisHistory).toHaveBeenCalled()
    })
    expect(sameProps.setDailyReport).not.toHaveBeenCalled()
  })

  it('imports new plaintext notes after removing a stale encrypted-first sidecar', async () => {
    Object.defineProperty(globalThis, 'crypto', {
      value: webcrypto,
      configurable: true,
      writable: true,
    })
    const notesKey = 'pf-me-notes-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(notesKey)
    const oldNotes = { riskProfile: '舊值', customNotes: '不要保留' }
    const newNotes = { riskProfile: '穩健', customNotes: '匯入後的新筆記' }
    await writeEncryptedPortfolioField({
      plainKey: notesKey,
      userIdentity: 'me',
      value: oldNotes,
    })
    expect(localStorage.getItem(encryptedKey)).toContain('"AES-GCM"')

    const requestConfirmation = vi.fn(async () => true)
    // #1387: import commits only through the owner reader under the import pause.
    const harnessOptions = {
      portfolios: [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
      requestConfirmation,
    }
    const { result } = renderHook(() => useBackupImportHarness(harnessOptions))
    const file = new File(
      [
        JSON.stringify({
          version: 1,
          app: 'portfolio-dashboard',
          storage: {
            'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
            'pf-active-portfolio-v1': 'me',
            'pf-view-mode-v1': 'portfolio',
            'pf-schema-version': 3,
            [notesKey]: newNotes,
          },
        }),
      ],
      'backup-new-plaintext-notes.json',
      { type: 'application/json' }
    )

    await act(async () => {
      await result.current.backup.importLocalBackup({
        target: { files: [file], value: 'picked' },
      })
    })

    expect(requestConfirmation).toHaveBeenCalledTimes(2)
    // #1387: the second review discloses the concrete sidecar it is about to replace.
    expect(requestConfirmation.mock.calls[1][0]).toMatchObject({
      confirmLabel: '覆蓋這些欄位並匯入',
      cancelLabel: '取消，保留本機',
      message: expect.stringContaining('・我：筆記'),
    })
    expect(requestConfirmation.mock.calls[1][0].message).not.toContain('在備份檔裡是空的')
    expect(localStorage.getItem(encryptedKey)).toBeNull()
    await expect(
      readPortfolioFieldWithMigration({
        plainKey: notesKey,
        userIdentity: 'me',
      })
    ).resolves.toMatchObject({
      status: 'plaintext',
      value: newNotes,
    })
  })

  it('round-trips encrypted-only notes through backup collection and import', async () => {
    Object.defineProperty(globalThis, 'crypto', {
      value: webcrypto,
      configurable: true,
      writable: true,
    })
    const notesKey = 'pf-me-notes-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(notesKey)
    const notes = { riskProfile: '積極', customNotes: '只存在加密 sidecar' }
    localStorage.setItem(
      'pf-portfolios-v1',
      JSON.stringify([{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }])
    )
    localStorage.setItem('pf-active-portfolio-v1', JSON.stringify('me'))
    localStorage.setItem('pf-view-mode-v1', JSON.stringify('portfolio'))
    localStorage.setItem('pf-schema-version', JSON.stringify(3))
    await writeEncryptedPortfolioField({
      plainKey: notesKey,
      userIdentity: 'me',
      value: notes,
      removePlaintext: true,
    })

    const exportedStorage = collectPortfolioBackupStorage()
    expect(exportedStorage).not.toHaveProperty(notesKey)
    expect(exportedStorage[encryptedKey]).toMatchObject({
      v: 1,
      alg: 'AES-GCM',
    })
    const file = new File(
      [
        JSON.stringify({
          version: 1,
          app: 'portfolio-dashboard',
          storage: exportedStorage,
        }),
      ],
      'backup-encrypted-notes.json',
      { type: 'application/json' }
    )
    localStorage.clear()

    const requestConfirmation = vi.fn(async () => true)
    const harnessOptions = {
      portfolios: [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
      requestConfirmation,
    }
    const { result } = renderHook(() => useBackupImportHarness(harnessOptions))

    await act(async () => {
      await result.current.backup.importLocalBackup({
        target: { files: [file], value: 'picked' },
      })
    })

    expect(requestConfirmation).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem(notesKey)).toBeNull()
    await expect(
      readPortfolioFieldWithMigration({
        plainKey: notesKey,
        userIdentity: 'me',
      })
    ).resolves.toMatchObject({
      status: 'decrypted',
      value: notes,
    })
  })

  it('rejects backup imports that do not carry schemaVersion', async () => {
    const requestConfirmation = vi.fn(async () => true)
    const flashSaved = vi.fn()
    const setPortfolios = vi.fn()
    const applyPortfolioSnapshot = vi.fn()

    const { result } = renderHook(() =>
      useLocalBackupWorkflow({
        portfolios: [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
        requestConfirmation,
        flashSaved,
        setPortfolios,
        applyPortfolioSnapshot,
      })
    )

    const file = new File(
      [
        JSON.stringify({
          version: 1,
          app: 'portfolio-dashboard',
          storage: {
            'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
          },
        }),
      ],
      'backup-missing-schema.json',
      { type: 'application/json' }
    )

    await act(async () => {
      await result.current.importLocalBackup({
        target: {
          files: [file],
          value: 'picked',
        },
      })
    })

    expect(requestConfirmation).toHaveBeenCalledTimes(1)
    expect(setPortfolios).not.toHaveBeenCalled()
    expect(applyPortfolioSnapshot).not.toHaveBeenCalled()
    expect(flashSaved).toHaveBeenCalledWith(
      expect.stringContaining('schemaVersion'),
      expect.any(Number)
    )
  })

  it('requires a second confirmation after backup schema validation before mutating state', async () => {
    const requestConfirmation = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const flashSaved = vi.fn()
    const setPortfolios = vi.fn()
    const applyPortfolioSnapshot = vi.fn()

    const { result } = renderHook(() =>
      useLocalBackupWorkflow({
        portfolios: [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
        requestConfirmation,
        flashSaved,
        setPortfolios,
        applyPortfolioSnapshot,
      })
    )

    const file = new File(
      [
        JSON.stringify({
          version: 1,
          app: 'portfolio-dashboard',
          storage: {
            'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
            'pf-active-portfolio-v1': 'me',
            'pf-view-mode-v1': 'portfolio',
            'pf-schema-version': 3,
            'pf-me-holdings-v2': [{ code: '2330', name: '台積電', qty: 1, cost: 950, price: 980 }],
          },
        }),
      ],
      'backup-valid.json',
      { type: 'application/json' }
    )

    await act(async () => {
      await result.current.importLocalBackup({
        target: {
          files: [file],
          value: 'picked',
        },
      })
    })

    expect(requestConfirmation).toHaveBeenCalledTimes(2)
    expect(requestConfirmation.mock.calls[1][0]).toMatchObject({
      title: '再次確認匯入內容',
      message: expect.stringContaining('schemaVersion'),
      confirmLabel: '確認匯入',
    })
    expect(setPortfolios).not.toHaveBeenCalled()
    expect(applyPortfolioSnapshot).not.toHaveBeenCalled()
    expect(flashSaved).not.toHaveBeenCalledWith(
      expect.stringContaining('已匯入'),
      expect.any(Number)
    )
  })

  it('rejects oversized backup files before schemaVersion validation runs', async () => {
    const requestConfirmation = vi.fn(async () => true)
    const flashSaved = vi.fn()
    const setPortfolios = vi.fn()
    const applyPortfolioSnapshot = vi.fn()

    const { result } = renderHook(() =>
      useLocalBackupWorkflow({
        portfolios: [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
        requestConfirmation,
        flashSaved,
        setPortfolios,
        applyPortfolioSnapshot,
      })
    )

    const oversizedBackup = new File(['x'.repeat(2 * 1024 * 1024 + 64)], 'oversized-backup.json', {
      type: 'application/json',
    })

    await act(async () => {
      await result.current.importLocalBackup({
        target: {
          files: [oversizedBackup],
          value: 'picked',
        },
      })
    })

    expect(requestConfirmation).not.toHaveBeenCalled()
    expect(setPortfolios).not.toHaveBeenCalled()
    expect(applyPortfolioSnapshot).not.toHaveBeenCalled()
    expect(flashSaved).toHaveBeenCalledWith(
      expect.stringContaining('備份檔過大'),
      expect.any(Number)
    )
  })

  it('rejects corrupt backup JSON without mutating runtime state', async () => {
    const requestConfirmation = vi.fn(async () => true)
    const flashSaved = vi.fn()
    const setPortfolios = vi.fn()
    const applyPortfolioSnapshot = vi.fn()

    const { result } = renderHook(() =>
      useLocalBackupWorkflow({
        portfolios: [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
        requestConfirmation,
        flashSaved,
        setPortfolios,
        applyPortfolioSnapshot,
      })
    )

    const corruptBackup = new File(['{"storage": invalid-json'], 'corrupt-backup.json', {
      type: 'application/json',
    })

    await act(async () => {
      await result.current.importLocalBackup({
        target: {
          files: [corruptBackup],
          value: 'picked',
        },
      })
    })

    expect(requestConfirmation).toHaveBeenCalledTimes(1)
    expect(setPortfolios).not.toHaveBeenCalled()
    expect(applyPortfolioSnapshot).not.toHaveBeenCalled()
    expect(flashSaved).toHaveBeenCalledWith(
      expect.stringContaining('JSON 格式不正確'),
      expect.any(Number)
    )
  })
  describe('#1387 backup-import pause consumers', () => {
    const pausedProps = (pause, overrides = {}) =>
      createPersistenceProps({
        // A render scheduled before the pause still sees canPersistPortfolioData === true.
        canPersistPortfolioData: true,
        isBackupImportPaused: () => pause.paused,
        holdings: [{ code: '2330', name: '台積電', type: '股票', qty: 3 }],
        newsEvents: [{ id: 'old-screen-news' }],
        analysisHistory: [{ id: 'old-screen-history' }],
        targets: { 2330: { reports: [] } },
        ...overrides,
      })

    it('#1387 pause (a): stale persistence write points write nothing while paused', async () => {
      const pause = { paused: true }
      const props = pausedProps(pause)
      renderHook(() => usePortfolioPersistence(props))
      await act(async () => {})
      expect(props.savePortfolioData).not.toHaveBeenCalled()

      const control = pausedProps({ paused: false })
      renderHook(() => usePortfolioPersistence(control))
      await act(async () => {})
      expect(control.savePortfolioData).toHaveBeenCalledWith('me', 'news-events-v1', [
        { id: 'old-screen-news' },
      ])
    })

    it('#1387 pause (b): an already-scheduled cloud save re-checks the pause when it fires', async () => {
      vi.useFakeTimers()
      mockVersionedCloudSave()
      for (const pausedBeforeFire of [true, false]) {
        global.fetch.mockClear()
        const pause = { paused: false }
        const props = pausedProps(pause, {
          cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
          holdings: null,
          targets: null,
        })
        const { unmount } = renderHook(() => usePortfolioPersistence(props))
        expect(props.savePortfolioData).toHaveBeenCalledWith('me', 'news-events-v1', [
          { id: 'old-screen-news' },
        ])
        pause.paused = pausedBeforeFire
        await act(async () => {
          await vi.advanceTimersByTimeAsync(20000)
        })
        const brainPosts = global.fetch.mock.calls.filter(([url]) => url === '/api/brain')
        expect(brainPosts, String(pausedBeforeFire)).toHaveLength(pausedBeforeFire ? 0 : 1)
        unmount()
      }
    })

    it('#1387 pause (a): notes and daily-report migration write nothing while paused', async () => {
      // Completion barrier: both migrations have finished encrypting before we look, so an
      // absent cipher means the gated write was refused, not that it has not happened yet.
      let encrypts = 0
      const subtle = new Proxy(webcrypto.subtle, {
        get(target, key) {
          if (key === 'encrypt')
            return async (...args) => {
              const result = await target.encrypt(...args)
              encrypts += 1
              return result
            }
          const value = target[key]
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      Object.defineProperty(globalThis, 'crypto', {
        value: { getRandomValues: (array) => webcrypto.getRandomValues(array), subtle },
        configurable: true,
        writable: true,
      })
      for (const paused of [true, false]) {
        encrypts = 0
        localStorage.clear()
        localStorage.setItem('pf-me-notes-v1', JSON.stringify({ customNotes: 'PLAIN-NOTES' }))
        localStorage.setItem(
          'pf-me-daily-report-v1',
          JSON.stringify({ id: 'd', date: '2026/10/09' })
        )
        const props = pausedProps(
          { paused },
          {
            holdings: null,
            newsEvents: null,
            analysisHistory: null,
            targets: null,
            portfolioNotes: { customNotes: 'PLAIN-NOTES' },
            savePortfolioData,
          }
        )
        const { unmount } = renderHook(() => usePortfolioPersistence(props))
        await waitFor(() => expect(encrypts).toBeGreaterThanOrEqual(2), { timeout: 10000 })
        await act(async () => {})
        for (const key of ['pf-me-notes-v1.encrypted', 'pf-me-daily-report-v1.encrypted'])
          expect(localStorage.getItem(key) === null, `${key} paused=${paused}`).toBe(paused)
        unmount()
      }
    })
  })
})

// PD-33 R1: manual actions share the bootstrap/timer screen-ownership invariant.
// Real owner + loadPortfolio + persistence + metadata; hold only network/crypto boundaries.
describe('PD-33 manual conflict ownership', () => {
  const localRows = [{ code: '2330', name: '台積電', qty: 2, cost: 900 }]
  const cloudRows = [{ code: '2330', name: '台積電', qty: 3, cost: 900 }]
  const bRows = [{ code: '2412', name: '中華電', qty: 3, cost: 120 }]
  const conflict = (pid) => ({
    kind: 'concurrent',
    cloudVersion: `${pid}-existing`,
    cloudFingerprint: `${pid}-fingerprint`,
    detectedAt: '2026-11-17T00:00:00.000Z',
  })
  const aConflict = conflict('A')
  const bConflict = conflict('B')
  const put = (key, value) => localStorage.setItem(key, JSON.stringify(value))

  beforeEach(() => {
    vi.stubGlobal('localStorage', createReportStorage())
    setCrypto(webcrypto)
    sessionStorage.clear()
    put('pf-portfolios-v1', HARNESS_PORTFOLIOS)
    put('pf-schema-version', 3)
    put('pf-me-holdings-v2', localRows)
    put('pf-b-1-holdings-v2', bRows)
    for (const [pid, rows, value] of [
      ['me', localRows, aConflict],
      ['b-1', bRows, bConflict],
    ])
      writeHoldingsSyncMeta(pid, {
        ...createCleanHoldingsSyncMeta(`${pid}-base`, rows),
        dirty: true,
        conflict: value,
      })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    setCrypto(webcrypto)
  })

  async function mount() {
    const save = deferred()
    const requests = []
    let loads = 0
    const flashSaved = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : {}
        requests.push(body)
        if (body.action === 'load-holdings')
          return jsonResponse({ holdings: cloudRows, version: ++loads === 1 ? 'A-fresh' : 'A-new' })
        if (body.action === 'save-holdings') return save.promise
        return jsonResponse({ ok: true, history: [], reports: [], brain: null })
      })
    )
    const hook = await mountRaceHarness(renderHook, act, useBackupImportRaceHarness, { flashSaved })
    expect(hook.result.current.holdingsSyncConflict).toEqual(aConflict)
    return { ...hook, save, requests, flashSaved }
  }

  async function holdBRead() {
    await writeEncryptedPortfolioField({
      plainKey: 'pf-b-1-holdings-v2',
      userIdentity: 'b-1',
      value: bRows,
    })
    const crypto = createGatedCrypto()
    const gate = crypto.hold('decrypt', 'pf-b-1-holdings-v2')
    setCrypto(crypto.crypto)
    return gate
  }

  it.each([
    ['overwriteCloudWithLocal', 'saved', false],
    ['overwriteCloudWithLocal', 'conflict', false],
    ['overwriteCloudWithLocal', 'saved', true],
    ['overwriteCloudWithLocal', 'conflict', true],
  ])(
    '%s %s preserves current conflict (pending render: %s)',
    async (actionName, outcome, pendingRender) => {
      const hook = await mount()
      let action
      await act(async () => {
        action = hook.result.current.persistence[actionName]()
        await vi.waitFor(() =>
          expect(hook.requests.some((body) => body.action === 'save-holdings')).toBe(true)
        )
      })
      const release = () =>
        hook.save.resolve(
          outcome === 'saved'
            ? jsonResponse({ ok: true, version: 'A-saved' })
            : jsonResponse({ error: 'version-conflict' }, 409)
        )
      if (pendingRender) {
        const bRead = await holdBRead()
        let switching
        await act(async () => {
          switching = hook.result.current.rt.loadPortfolio('b-1')
          expect(hook.result.current.owner.getSnapshot().activePortfolioId).toBe('b-1')
          expect(hook.result.current.activePortfolioId).toBe('me')
          release()
          await action
          expect(hook.result.current.activePortfolioId).toBe('me')
        })
        try {
          expect(hook.result.current.holdingsSyncConflict).toEqual(aConflict)
        } finally {
          await act(async () => {
            bRead.release()
            await switching
          })
        }
      } else {
        await act(async () => {
          await hook.result.current.rt.loadPortfolio('b-1')
        })
        expect(hook.result.current.holdingsSyncConflict).toEqual(bConflict)
        await act(async () => {
          release()
          await action
        })
      }
      expect(hook.result.current.activePortfolioId).toBe('b-1')
      expect(hook.result.current.holdingsSyncConflict).toEqual(bConflict)
      expect(readHoldingsSyncMeta('me')).toMatchObject(
        outcome === 'saved'
          ? { baseVersion: 'A-saved', dirty: false, conflict: null }
          : { dirty: true, conflict: { cloudVersion: 'A-new' } }
      )
      expect(readHoldingsSyncMeta('b-1').conflict).toEqual(bConflict)
      expect(hook.flashSaved).not.toHaveBeenCalled()
      expect(localStorage.getItem('pf-cloud-sync-at')).toBeNull()
    }
  )

  it.each(['stay', 'return'])(
    'manual success still clears A conflict when current: %s',
    async (navigation) => {
      const hook = await mount()
      let action
      await act(async () => {
        action = hook.result.current.persistence.overwriteCloudWithLocal()
        await vi.waitFor(() =>
          expect(hook.requests.some((body) => body.action === 'save-holdings')).toBe(true)
        )
      })
      if (navigation === 'return') {
        await act(async () => {
          await hook.result.current.rt.loadPortfolio('b-1')
        })
        await act(async () => {
          await hook.result.current.rt.loadPortfolio('me')
        })
      }
      await act(async () => {
        hook.save.resolve(jsonResponse({ ok: true, version: 'A-saved' }))
        await action
      })
      expect(hook.result.current.activePortfolioId).toBe('me')
      expect(hook.result.current.holdingsSyncConflict).toBeNull()
      expect(hook.flashSaved).toHaveBeenCalledWith('已用本機持倉更新雲端', expect.any(Number))
      expect(readHoldingsSyncMeta('me')).toMatchObject({
        baseVersion: 'A-saved',
        dirty: false,
        conflict: null,
      })
    }
  )

  it('C-fix-16 major: updates conflict diff list when local holdings change while banner is active', async () => {
    const cloudHoldings = [{ code: '2330', name: '台積電', qty: 2000, cost: 900 }]
    const firstLocal = [...cloudHoldings, { code: '9901', name: '測試甲', qty: 1000, cost: 50 }]
    const cloudFp = 'cloud-fp-v2'
    writeHoldingsSyncMeta('me', {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: 'base-v1',
      dirty: true,
      conflict: {
        kind: 'concurrent',
        cloudVersion: 'v2',
        cloudFingerprint: cloudFp,
        detectedAt: '2026-12-24T01:00:00.000Z',
        cloudCount: 1,
        localCount: 2,
        diff: {
          localOnly: [{ code: '9901', name: '測試甲', qty: 1000 }],
          localOnlyMore: 0,
          cloudOnly: [],
          cloudOnlyMore: 0,
          qtyChanged: [],
          qtyChangedMore: 0,
        },
      },
    })
    setConflictCloudHoldings('me', {
      cloudVersion: 'v2',
      cloudFingerprint: cloudFp,
      holdings: cloudHoldings,
    })

    const setHoldingsSyncConflict = vi.fn()
    const base = createPersistenceProps({
      holdings: firstLocal,
      setHoldingsSyncConflict,
      cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    })
    const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: base })

    const bought = [...firstLocal, { code: '1101', name: '測試乙', qty: 3000, cost: 30 }]
    rerender({ ...base, holdings: bought })
    const afterBuy = setHoldingsSyncConflict.mock.calls.at(-1)[0]
    expect(afterBuy.diff.localOnly.map((row) => row.code)).toEqual(['9901', '1101'])
    expect(afterBuy.localCount).toBe(3)

    const sold = [cloudHoldings[0], { code: '1101', name: '測試乙', qty: 3000, cost: 30 }]
    rerender({ ...base, holdings: sold })
    const afterSell = setHoldingsSyncConflict.mock.calls.at(-1)[0]
    expect(afterSell.diff.localOnly.map((row) => row.code)).toEqual(['1101'])
    expect(afterSell.localCount).toBe(2)
  })

  it('C-fix-16 minor 1a: updates Step 4 sync status to saved after overwriteCloudWithLocal', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const hook = await mount()
      let action
      await act(async () => {
        action = hook.result.current.persistence.overwriteCloudWithLocal()
        await vi.waitFor(() =>
          expect(hook.requests.some((body) => body.action === 'save-holdings')).toBe(true)
        )
      })
      await act(async () => {
        hook.save.resolve(jsonResponse({ ok: true, version: 'A-saved' }))
        await action
      })
      expect(getHoldingsCloudSyncStatus('me')).toBe('saved')
    } finally {
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('C-fix-16 minor 1b: updates Step 4 sync status to adopted after adoptCloudHoldings', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const hook = await mount()
      await act(async () => {
        const adopted = await hook.result.current.persistence.adoptCloudHoldings()
        expect(adopted.status).toBe('adopted')
      })
      expect(getHoldingsCloudSyncStatus('me')).toBe('adopted')
    } finally {
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('C-fix-16 round 2 A: owner trade saves immediately when cloud sync enables after initial mount', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const initialHoldings = [{ code: '2330', name: '台積電', qty: 1, cost: 900 }]
      const boughtHoldings = [
        ...initialHoldings,
        { code: '9901', name: '測試甲', qty: 1000, cost: 50 },
      ]
      seedHoldingsSyncMeta(initialHoldings)
      const save = deferred()
      const saveCalls = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, init = {}) => {
          if (String(input) === '/api/tracked-stocks') return jsonResponse({ ok: true })
          const body = JSON.parse(init.body)
          if (body.action === 'save-holdings') {
            saveCalls.push(body)
            return save.promise
          }
          return jsonResponse({ ok: true })
        })
      )

      const cloudSyncStateRef = { current: { enabled: false, syncedAt: 0 } }
      const props = createPersistenceProps({
        holdings: initialHoldings,
        cloudSyncStateRef,
      })
      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      render(
        <TradeWizardStep4Apply
          portfolioId="me"
          result={{ entries: [{ code: '9901' }], applied: true, auditSaved: true }}
          onReset={vi.fn()}
        />
      )

      // Match real App boot: cloud sync flips true after initial mount without remounting.
      cloudSyncStateRef.current.enabled = true

      await act(async () => {
        requestImmediateHoldingsCloudSave('me')
        rerender({ ...props, holdings: boughtHoldings })
      })
      await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
      expect(getHoldingsCloudSyncStatus('me')).toBe('saving')
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
        '已記在這台，正在送到主機…'
      )

      await act(async () => {
        save.resolve(jsonResponse({ ok: true, version: 'cloud-v2' }))
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(getHoldingsCloudSyncStatus('me')).toBe('saved')
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent('日誌與部位都同步好了。')
    } finally {
      cleanup()
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('C-fix-16 minor 2: keeps saving status when first of two concurrent saves resolves before second', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const initialHoldings = [{ code: '2330', name: '台積電', qty: 1, cost: 900 }]
      const trade1Holdings = [{ code: '2330', name: '台積電', qty: 2, cost: 900 }]
      const trade2Holdings = [{ code: '2330', name: '台積電', qty: 3, cost: 900 }]
      seedHoldingsSyncMeta(initialHoldings)
      const save1 = deferred()
      const save2 = deferred()
      const saveCalls = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, init = {}) => {
          if (String(input) === '/api/tracked-stocks') return jsonResponse({ ok: true })
          const body = JSON.parse(init.body)
          if (body.action === 'save-holdings') {
            saveCalls.push(body)
            return saveCalls.length === 1 ? save1.promise : save2.promise
          }
          return jsonResponse({ ok: true })
        })
      )

      const cloudSyncStateRef = { current: { enabled: false, syncedAt: 0 } }
      const props = createPersistenceProps({
        holdings: initialHoldings,
        cloudSyncStateRef,
      })
      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      cloudSyncStateRef.current.enabled = true

      await act(async () => {
        requestImmediateHoldingsCloudSave('me')
        rerender({ ...props, holdings: trade1Holdings })
      })
      await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
      expect(getHoldingsCloudSyncStatus('me')).toBe('saving')

      await act(async () => {
        requestImmediateHoldingsCloudSave('me')
        rerender({ ...props, holdings: trade2Holdings })
      })
      await vi.waitFor(() => expect(saveCalls).toHaveLength(2))
      expect(getHoldingsCloudSyncStatus('me')).toBe('saving')

      await act(async () => {
        save1.resolve(jsonResponse({ ok: true, version: 'cloud-v2' }))
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(getHoldingsCloudSyncStatus('me')).toBe('saving')

      await act(async () => {
        save2.resolve(jsonResponse({ ok: true, version: 'cloud-v3' }))
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(getHoldingsCloudSyncStatus('me')).toBe('saved')
    } finally {
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('C-fix-17 item 2: resends latest holdings immediately when another trade lands during overwriteCloudWithLocal', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const cloudHoldings = [{ code: '2330', name: '台積電', qty: 5000, cost: 900 }]
      const sentHoldings = [
        { code: '2330', name: '台積電', qty: 2000, cost: 900 },
        { code: '9901', name: '測試甲', qty: 1000, cost: 50 },
      ]
      const newerHoldings = [...sentHoldings, { code: '1101', name: '測試乙', qty: 3000, cost: 30 }]
      writeHoldingsSyncMeta('me', {
        schemaVersion: 1,
        baseVersion: 'v1',
        baseFingerprint: 'base-v1',
        dirty: true,
        conflict: {
          kind: 'concurrent',
          cloudVersion: 'v2',
          cloudFingerprint: 'cloud-fp-v2',
          detectedAt: '2026-12-24T01:00:00.000Z',
        },
      })
      const save1 = deferred()
      const save2 = deferred()
      const saveCalls = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, init = {}) => {
          if (String(input) === '/api/tracked-stocks') return jsonResponse({ ok: true })
          const body = JSON.parse(init.body)
          if (body.action === 'load-holdings') {
            return jsonResponse({ holdings: cloudHoldings, version: 'v2' })
          }
          if (body.action === 'save-holdings') {
            saveCalls.push(body)
            return saveCalls.length === 1 ? save1.promise : save2.promise
          }
          return jsonResponse({ ok: true })
        })
      )

      const cloudSyncStateRef = { current: { enabled: false, syncedAt: 0 } }
      const props = createPersistenceProps({
        holdings: sentHoldings,
        cloudSyncStateRef,
      })
      const { result, rerender } = renderHook((p) => usePortfolioPersistence(p), {
        initialProps: props,
      })
      render(
        <TradeWizardStep4Apply
          portfolioId="me"
          result={{ entries: [{ code: '1101' }], applied: true, auditSaved: true }}
          onReset={vi.fn()}
        />
      )
      cloudSyncStateRef.current.enabled = true

      let overwritePromise
      await act(async () => {
        overwritePromise = result.current.overwriteCloudWithLocal()
        await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
      })

      await act(async () => {
        requestImmediateHoldingsCloudSave('me')
        rerender({ ...props, holdings: newerHoldings })
      })

      await act(async () => {
        save1.resolve(jsonResponse({ ok: true, version: 'v3' }))
        await overwritePromise
      })

      await vi.waitFor(() => expect(saveCalls).toHaveLength(2))
      expect(saveCalls[1]).toMatchObject({
        action: 'save-holdings',
        expectedVersion: 'v3',
        data: expect.arrayContaining([expect.objectContaining({ code: '1101', qty: 3000 })]),
      })
      expect(getHoldingsCloudSyncStatus('me')).toBe('saving')
      expect(screen.getByTestId('trade-wizard-applied')).not.toHaveTextContent('都同步好了')
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
        '已記在這台，正在送到主機…'
      )

      await act(async () => {
        save2.resolve(jsonResponse({ ok: true, version: 'v4' }))
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(getHoldingsCloudSyncStatus('me')).toBe('saved')
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent('日誌與部位都同步好了。')
    } finally {
      cleanup()
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('C-fix-17 item 2: sends save-holdings once and marks saved when no trade happens during overwriteCloudWithLocal', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const cloudHoldings = [{ code: '2330', name: '台積電', qty: 5000, cost: 900 }]
      const sentHoldings = [
        { code: '2330', name: '台積電', qty: 2000, cost: 900 },
        { code: '9901', name: '測試甲', qty: 1000, cost: 50 },
      ]
      writeHoldingsSyncMeta('me', {
        schemaVersion: 1,
        baseVersion: 'v1',
        baseFingerprint: 'base-v1',
        dirty: true,
        conflict: {
          kind: 'concurrent',
          cloudVersion: 'v2',
          cloudFingerprint: 'cloud-fp-v2',
          detectedAt: '2026-12-24T01:00:00.000Z',
        },
      })
      const save1 = deferred()
      const saveCalls = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, init = {}) => {
          if (String(input) === '/api/tracked-stocks') return jsonResponse({ ok: true })
          const body = JSON.parse(init.body)
          if (body.action === 'load-holdings') {
            return jsonResponse({ holdings: cloudHoldings, version: 'v2' })
          }
          if (body.action === 'save-holdings') {
            saveCalls.push(body)
            return save1.promise
          }
          return jsonResponse({ ok: true })
        })
      )

      const cloudSyncStateRef = { current: { enabled: false, syncedAt: 0 } }
      const props = createPersistenceProps({
        holdings: sentHoldings,
        cloudSyncStateRef,
      })
      const { result } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      render(
        <TradeWizardStep4Apply
          portfolioId="me"
          result={{ entries: [{ code: '9901' }], applied: true, auditSaved: true }}
          onReset={vi.fn()}
        />
      )
      cloudSyncStateRef.current.enabled = true

      let overwritePromise
      await act(async () => {
        overwritePromise = result.current.overwriteCloudWithLocal()
        await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
      })

      await act(async () => {
        save1.resolve(jsonResponse({ ok: true, version: 'v3' }))
        await overwritePromise
      })

      expect(saveCalls).toHaveLength(1)
      expect(getHoldingsCloudSyncStatus('me')).toBe('saved')
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent('日誌與部位都同步好了。')
      expect(props.setSaved).toHaveBeenCalledWith('已用本機持倉更新雲端')
    } finally {
      cleanup()
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('F3 #3: marks early owner trade as pending before cloud connects and auto-resends once cloudSync flips true', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const initialHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }]
      const boughtHoldings = [
        ...initialHoldings,
        { code: '2317', name: '鴻海', qty: 1000, cost: 150 },
      ]
      seedHoldingsSyncMeta(initialHoldings)
      const saveCalls = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, init = {}) => {
          if (String(input) === '/api/tracked-stocks') return jsonResponse({ ok: true })
          const body = JSON.parse(init.body)
          if (body.action === 'save-holdings') {
            saveCalls.push(body)
            return jsonResponse({ ok: true, version: 'cloud-v2' })
          }
          return jsonResponse({ ok: true })
        })
      )

      const cloudSyncStateRef = { current: { enabled: false, syncedAt: 0 } }
      const baseProps = createPersistenceProps({
        holdings: initialHoldings,
        cloudSyncStateRef,
        cloudSync: false,
      })
      const { rerender } = renderHook((p) => usePortfolioPersistence(p), {
        initialProps: baseProps,
      })
      render(
        <TradeWizardStep4Apply
          portfolioId="me"
          result={{ entries: [{ code: '2317' }], applied: true, auditSaved: true }}
          onReset={vi.fn()}
        />
      )

      await act(async () => {
        requestImmediateHoldingsCloudSave('me')
        rerender({ ...baseProps, holdings: boughtHoldings, cloudSync: false })
      })
      expect(saveCalls).toHaveLength(0)
      expect(getHoldingsCloudSyncStatus('me')).toBe('pending')
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
        '已記在這台，還沒送到主機。連上或下次打開會再送；跳出提示就照提示選。'
      )

      cloudSyncStateRef.current.enabled = true
      await act(async () => {
        rerender({ ...baseProps, holdings: boughtHoldings, cloudSync: true })
      })
      await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
      await vi.waitFor(() => expect(getHoldingsCloudSyncStatus('me')).toBe('saved'))
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent('日誌與部位都同步好了。')
    } finally {
      cleanup()
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('F3 #5: auto-resends dirty owner holdings once when returning to me after a failed save without looping', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const initialHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }]
      const boughtHoldings = [
        ...initialHoldings,
        { code: '2454', name: '聯發科', qty: 100, cost: 1200 },
      ]
      seedHoldingsSyncMeta(initialHoldings)
      const saveCalls = []
      let shouldFail = true
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, init = {}) => {
          if (String(input) === '/api/tracked-stocks') return jsonResponse({ ok: true })
          const body = JSON.parse(init.body)
          if (body.action === 'save-holdings') {
            saveCalls.push(body)
            if (shouldFail) return jsonResponse({ error: 'down' }, 503)
            return jsonResponse({ ok: true, version: 'cloud-v2' })
          }
          return jsonResponse({ ok: true })
        })
      )

      const cloudSyncStateRef = { current: { enabled: true, syncedAt: 1 } }
      const baseProps = createPersistenceProps({
        activePortfolioId: 'me',
        holdings: initialHoldings,
        cloudSyncStateRef,
        cloudSync: true,
      })
      const { rerender } = renderHook((p) => usePortfolioPersistence(p), {
        initialProps: baseProps,
      })

      await act(async () => {
        requestImmediateHoldingsCloudSave('me')
        rerender({ ...baseProps, holdings: boughtHoldings })
      })
      await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
      await vi.waitFor(() => expect(getHoldingsCloudSyncStatus('me')).toBe('failed'))

      // Switch to demoinsider, then return to me while host still fails -> retries once, no loop.
      await act(async () => {
        rerender({ ...baseProps, activePortfolioId: 'demoinsider', holdings: [] })
      })
      await act(async () => {
        rerender({ ...baseProps, activePortfolioId: 'me', holdings: boughtHoldings })
      })
      await vi.waitFor(() => expect(saveCalls).toHaveLength(2))
      await vi.waitFor(() => expect(getHoldingsCloudSyncStatus('me')).toBe('failed'))
      // Staying on me does not trigger a loop.
      await act(async () => {
        rerender({ ...baseProps, activePortfolioId: 'me', holdings: [...boughtHoldings] })
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      expect(saveCalls).toHaveLength(2)

      // Host recovers; next return to me succeeds cleanly.
      shouldFail = false
      await act(async () => {
        rerender({ ...baseProps, activePortfolioId: 'demoinsider', holdings: [] })
      })
      await act(async () => {
        rerender({ ...baseProps, activePortfolioId: 'me', holdings: boughtHoldings })
      })
      await vi.waitFor(() => expect(saveCalls).toHaveLength(3))
      await vi.waitFor(() => expect(getHoldingsCloudSyncStatus('me')).toBe('saved'))
    } finally {
      cleanup()
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('F3 Wave 2 #7: publishes failed status and unsent Step 4 copy when adoptCloudHoldings or overwriteCloudWithLocal is deferred', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const localHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }]
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input) => {
          if (String(input) === '/api/tracked-stocks') return jsonResponse({ ok: true })
          return jsonResponse({ error: 'unavailable' }, 503)
        })
      )
      const props = createPersistenceProps({
        holdings: localHoldings,
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 1 } },
      })
      const { result } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      render(
        <TradeWizardStep4Apply
          portfolioId="me"
          result={{ entries: [{ code: '2330' }], applied: true, auditSaved: true }}
          onReset={vi.fn()}
        />
      )

      let adoptRes
      await act(async () => {
        adoptRes = await result.current.adoptCloudHoldings()
      })
      expect(adoptRes.status).toBe('deferred')
      expect(getHoldingsCloudSyncStatus('me')).toBe('failed')
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
        '只記在這台，還沒送到主機。'
      )

      __resetHoldingsCloudSyncRuntimeForTests()
      let overwriteRes
      await act(async () => {
        overwriteRes = await result.current.overwriteCloudWithLocal()
      })
      expect(overwriteRes.status).toBe('deferred')
      expect(getHoldingsCloudSyncStatus('me')).toBe('failed')
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
        '只記在這台，還沒送到主機。'
      )
    } finally {
      cleanup()
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('F3 final minor 1: clears stale conflict and resends newer stored holdings when overwrite resolves after switching portfolios', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const cloudHoldings = [{ code: '2330', name: '台積電', qty: 5000, cost: 900 }]
      const sentHoldings = [{ code: '2330', name: '台積電', qty: 2000, cost: 900 }]
      const newerHoldings = [{ code: '2330', name: '台積電', qty: 3000, cost: 900 }]
      writeHoldingsSyncMeta('me', {
        schemaVersion: 1,
        baseVersion: 'v1',
        baseFingerprint: 'base-v1',
        dirty: true,
        conflict: {
          kind: 'concurrent',
          cloudVersion: 'v2',
          cloudFingerprint: 'cloud-fp-v2',
          detectedAt: '2026-12-24T01:00:00.000Z',
        },
      })
      const save1 = deferred()
      const save2 = deferred()
      const saveCalls = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, init = {}) => {
          if (String(input) === '/api/tracked-stocks') return jsonResponse({ ok: true })
          const body = JSON.parse(init.body)
          if (body.action === 'load-holdings') {
            return jsonResponse({ holdings: cloudHoldings, version: 'v2' })
          }
          if (body.action === 'save-holdings') {
            saveCalls.push(body)
            return saveCalls.length === 1 ? save1.promise : save2.promise
          }
          return jsonResponse({ ok: true })
        })
      )

      const cloudSyncStateRef = { current: { enabled: true, syncedAt: 1 } }
      const baseProps = createPersistenceProps({
        activePortfolioId: 'me',
        holdings: sentHoldings,
        cloudSyncStateRef,
        cloudSync: true,
      })
      const { result, rerender } = renderHook((p) => usePortfolioPersistence(p), {
        initialProps: baseProps,
      })

      let overwritePromise
      await act(async () => {
        overwritePromise = result.current.overwriteCloudWithLocal()
        await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
      })

      // Trade lands locally (3,000 shares) and user switches to demoinsider before overwrite resolves.
      localStorage.setItem('pf-me-holdings-v2', JSON.stringify(newerHoldings))
      await act(async () => {
        rerender({ ...baseProps, activePortfolioId: 'demoinsider', holdings: [] })
      })

      await act(async () => {
        save1.resolve(jsonResponse({ ok: true, version: 'v3' }))
        await overwritePromise
      })

      await vi.waitFor(() => expect(saveCalls).toHaveLength(2))
      expect(saveCalls[1].data).toEqual(newerHoldings)
      expect(saveCalls[1].expectedVersion).toBe('v3')
      expect(getHoldingsCloudSyncStatus('me')).toBe('saving')

      await act(async () => {
        save2.resolve(jsonResponse({ ok: true, version: 'v4' }))
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      await vi.waitFor(() => expect(getHoldingsCloudSyncStatus('me')).toBe('saved'))
      expect(readHoldingsSyncMeta('me')?.conflict).toBeNull()
      expect(readHoldingsSyncMeta('me')?.baseVersion).toBe('v4')
    } finally {
      cleanup()
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('keeps the host target origin on the rows saved for a portfolio left during an overwrite', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const row = (qty, extra = {}) => [
        { code: '2330', name: '台積電', qty, cost: 900, targetPrice: 1200, ...extra },
      ]
      const targetOrigin = createPersonalTargetOrigin('2330', 1200)
      seedHoldingsSyncMeta(row(1000), 'v1')
      const firstSave = deferred()
      const saveCalls = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, init = {}) => {
          if (String(input) === '/api/tracked-stocks') return jsonResponse({ ok: true })
          const body = JSON.parse(init.body)
          if (body.action === 'load-holdings') {
            return jsonResponse({ holdings: row(5000, { targetOrigin }), version: 'v2' })
          }
          if (body.action === 'save-holdings') {
            saveCalls.push(body)
            if (saveCalls.length === 1) return firstSave.promise
            return jsonResponse({ ok: true, version: 'v4' })
          }
          return jsonResponse({ ok: true })
        })
      )
      const props = createPersistenceProps({
        holdings: row(2000),
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 1 } },
        cloudSync: true,
      })
      const { result, rerender } = renderHook((p) => usePortfolioPersistence(p), {
        initialProps: props,
      })
      let overwrite
      await act(async () => {
        overwrite = result.current.overwriteCloudWithLocal()
        await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
      })
      localStorage.setItem('pf-me-holdings-v2', JSON.stringify(row(3000)))
      await act(async () => {
        rerender({ ...props, activePortfolioId: 'demoinsider', holdings: [] })
      })
      props.setHoldings.mockClear()
      await act(async () => {
        firstSave.resolve(jsonResponse({ ok: true, version: 'v3' }))
        await overwrite
      })
      await vi.waitFor(() => expect(saveCalls).toHaveLength(2))
      expect(saveCalls[1].data).toEqual(row(3000, { targetOrigin }))
      expect(props.savePortfolioData).toHaveBeenCalledWith(
        'me',
        'holdings-v2',
        row(3000, { targetOrigin })
      )
      // The other portfolio is on screen now; its rows must not be replaced.
      expect(props.setHoldings).not.toHaveBeenCalled()
    } finally {
      cleanup()
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('F3 final minor 2: does not raise a false conflict banner when an earlier save returns 409 after a newer save landed', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const baseHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }]
      const save1Holdings = [...baseHoldings, { code: '9901', name: '測試甲', qty: 1000, cost: 50 }]
      const save2Holdings = [
        ...save1Holdings,
        { code: '9902', name: '測試乙', qty: 3000, cost: 60 },
      ]
      seedHoldingsSyncMeta(baseHoldings)
      const save1 = deferred()
      const save2 = deferred()
      const saveCalls = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, init = {}) => {
          if (String(input) === '/api/tracked-stocks') return jsonResponse({ ok: true })
          const body = JSON.parse(init.body)
          if (body.action === 'save-holdings') {
            saveCalls.push(body)
            return saveCalls.length === 1 ? save1.promise : save2.promise
          }
          if (body.action === 'load-holdings') {
            return jsonResponse({ holdings: save2Holdings, version: 'cloud-v2' })
          }
          return jsonResponse({ ok: true })
        })
      )

      const props = createPersistenceProps({
        holdings: baseHoldings,
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 1 } },
        cloudSync: true,
      })
      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })

      await act(async () => {
        requestImmediateHoldingsCloudSave('me')
        rerender({ ...props, holdings: save1Holdings })
      })
      await vi.waitFor(() => expect(saveCalls).toHaveLength(1))

      await act(async () => {
        requestImmediateHoldingsCloudSave('me')
        rerender({ ...props, holdings: save2Holdings })
      })
      await vi.waitFor(() => expect(saveCalls).toHaveLength(2))

      // Save 2 arrives first and advances host to cloud-v2.
      await act(async () => {
        save2.resolve(jsonResponse({ ok: true, version: 'cloud-v2' }))
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      await vi.waitFor(() => expect(getHoldingsCloudSyncStatus('me')).toBe('saved'))

      // Save 1 arrives late with 409; must be suppressed as superseded with zero conflict banner.
      await act(async () => {
        save1.resolve(jsonResponse({ error: 'version mismatch' }, 409))
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(getHoldingsCloudSyncStatus('me')).toBe('saved')
      expect(readHoldingsSyncMeta('me')?.conflict).toBeNull()
      expect(readHoldingsSyncMeta('me')?.baseVersion).toBe('cloud-v2')
      expect(props.setHoldingsSyncConflict).not.toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'concurrent' })
      )
    } finally {
      cleanup()
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('an older save confirmed late moves the base forward and keeps the newer rows unsent', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const rows = (qty) => [{ code: '2330', name: '台積電', qty, cost: 900 }]
      seedHoldingsSyncMeta(rows(1000))
      const replies = [deferred(), deferred()]
      let saveCount = 0
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, init = {}) => {
          if (String(input) === '/api/tracked-stocks') return jsonResponse({ ok: true })
          const body = JSON.parse(init.body)
          if (body.action === 'save-holdings') return replies[saveCount++].promise
          return jsonResponse({ ok: true })
        })
      )
      const props = createPersistenceProps({
        holdings: rows(1000),
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 1 } },
        cloudSync: true,
      })
      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      for (const qty of [2000, 3000]) {
        await act(async () => {
          requestImmediateHoldingsCloudSave('me')
          rerender({ ...props, holdings: rows(qty) })
        })
      }
      await vi.waitFor(() => expect(saveCount).toBe(2))
      await act(async () => {
        replies[0].resolve(jsonResponse({ ok: true, version: 'cloud-v2' }))
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      // The second reply never comes: this is what the next page load reads.
      expect(readHoldingsSyncMeta('me')).toMatchObject({ baseVersion: 'cloud-v2', dirty: true })
      expect(readHoldingsSyncMeta('me')?.conflict).toBeNull()
    } finally {
      cleanup()
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('never sends the built-in sample holdings when the cloud connects', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      const sample = markSeedFallbackHoldings([
        { code: '2330', name: '台積電', qty: 1000, cost: 900 },
      ])
      writeHoldingsSyncMeta('me', {
        ...createCleanHoldingsSyncMeta('cloud-v1', [{ code: '2317', qty: 1, cost: 1 }]),
        dirty: true,
      })
      let saveCount = 0
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input, init = {}) => {
          if (init.body && JSON.parse(init.body).action === 'save-holdings') saveCount += 1
          return jsonResponse({ ok: true, version: 'cloud-v2' })
        })
      )
      const cloudSyncStateRef = { current: { enabled: false, syncedAt: 0 } }
      const props = createPersistenceProps({
        holdings: sample,
        cloudSyncStateRef,
        cloudSync: false,
      })
      const { rerender } = renderHook((p) => usePortfolioPersistence(p), { initialProps: props })
      cloudSyncStateRef.current.enabled = true
      await act(async () => {
        rerender({ ...props, cloudSync: true })
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(saveCount).toBe(0)
    } finally {
      cleanup()
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })
})

describe('hooks/usePortfolioPersistence · post-22:35 closing report refresh', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('bypasses the 30-minute TTL after 22:35 when latest report is older than the last trading day, throttled to once per minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const oldReport = { id: 'r-1224', date: '2026/12/24', marketDate: '2026-12-24' }
    const todayReport = { id: 'r-1228', date: '2026/12/28', marketDate: '2026-12-28' }
    const fetchMock = vi.fn(async () => jsonResponse({ history: [] }))
    global.fetch = fetchMock

    // 22:40 after a 22:30 sync (10 min < 30 min TTL) -> must fetch while waiting for 12/28 report
    vi.setSystemTime(new Date('2026-12-28T22:40:00+08:00'))
    const readSyncAt = vi.fn(() => Date.parse('2026-12-28T22:30:00+08:00'))
    const first = renderHook(() =>
      usePortfolioPersistence(
        createPersistenceProps({
          canUseCloud: true,
          tab: 'daily',
          dailyReport: oldReport,
          analysisHistory: [oldReport],
          readSyncAt,
        })
      )
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/brain?action=history',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    first.unmount()

    // 22:40:30 after a 22:40:00 sync (30s <= 60s throttle) -> must NOT fetch
    fetchMock.mockClear()
    vi.setSystemTime(new Date('2026-12-28T22:40:30+08:00'))
    readSyncAt.mockReturnValue(Date.parse('2026-12-28T22:40:00+08:00'))
    const throttled = renderHook(() =>
      usePortfolioPersistence(
        createPersistenceProps({
          canUseCloud: true,
          tab: 'daily',
          dailyReport: oldReport,
          analysisHistory: [oldReport],
          readSyncAt,
        })
      )
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchMock).not.toHaveBeenCalled()
    throttled.unmount()

    // 22:41:05 after a 22:40:00 sync (65s > 60s throttle) -> fetches again
    fetchMock.mockClear()
    vi.setSystemTime(new Date('2026-12-28T22:41:05+08:00'))
    const retry = renderHook(() =>
      usePortfolioPersistence(
        createPersistenceProps({
          canUseCloud: true,
          tab: 'daily',
          dailyReport: oldReport,
          analysisHistory: [oldReport],
          readSyncAt,
        })
      )
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    retry.unmount()

    // Once today's 12/28 report is on hand, normal 30-minute TTL applies again
    fetchMock.mockClear()
    vi.setSystemTime(new Date('2026-12-28T22:45:00+08:00'))
    const fresh = renderHook(() =>
      usePortfolioPersistence(
        createPersistenceProps({
          canUseCloud: true,
          tab: 'daily',
          dailyReport: todayReport,
          analysisHistory: [todayReport],
          readSyncAt,
        })
      )
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchMock).not.toHaveBeenCalled()
    fresh.unmount()
  })

  it('retries immediately when an in-flight post-22:35 fetch is aborted by a rerender before settling', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-28T22:40:00+08:00'))
    const oldReport = { id: 'r-1224', date: '2026/12/24', marketDate: '2026-12-24' }
    const new1228Report = {
      id: 'r-1228',
      date: '2026/12/28',
      marketDate: '2026-12-28',
      reportFormat: 'fixed',
      fixedMarketNote: {
        schemaVersion: 1,
        kind: 'closing',
        dataDate: '2026-12-28',
        blocks: [{ id: 'stats', title: '今日表現' }],
      },
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
    }
    const firstPending = deferred()
    const fetchMock = vi
      .fn()
      .mockImplementationOnce((_url, init) => {
        init?.signal?.addEventListener?.('abort', () => {
          firstPending.reject(new DOMException('Aborted', 'AbortError'))
        })
        return firstPending.promise
      })
      .mockResolvedValueOnce(jsonResponse({ history: [new1228Report] }))
    global.fetch = fetchMock

    const readSyncAt = vi.fn(() => Date.parse('2026-12-28T22:30:00+08:00'))
    const setDailyReport = vi.fn()
    const { rerender, unmount } = renderHook(
      ({ dailyReport }) =>
        usePortfolioPersistence(
          createPersistenceProps({
            canUseCloud: true,
            tab: 'daily',
            dailyReport,
            analysisHistory: [oldReport],
            readSyncAt,
            setDailyReport,
          })
        ),
      { initialProps: { dailyReport: oldReport } }
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Same content, new reference before the first response settles -> aborts call 1 and must retry immediately
    rerender({ dailyReport: { ...oldReport } })

    await expect(firstPending.promise).rejects.toMatchObject({ name: 'AbortError' })

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(setDailyReport).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'r-1228',
          marketDate: '2026-12-28',
          analysisStage: 't1-confirmed',
        })
      )
    })
    unmount()
  })
})

describe('PD-91 same-holdings-trades acknowledge', () => {
  beforeEach(() => {
    __resetHoldingsCloudSyncRuntimeForTests()
    const storage = createStorageMock()
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(window, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    __resetHoldingsCloudSyncRuntimeForTests()
    localStorage.clear()
  })

  it('PD-91: acknowledgeHoldingsConflict clears same-holdings-trades cleanly when holdings match host, allowing next edit to save against v2', async () => {
    const start = [{ code: '2330', name: '台積電', type: '股票', qty: 1500, cost: 900 }]
    const edited = [{ code: '2330', name: '台積電', type: '股票', qty: 1000, cost: 900 }]
    const fingerprint = stableHashHoldingsForCloudSync(start)
    writeHoldingsSyncMeta('me', {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: fingerprint,
      dirty: true,
      conflict: {
        kind: 'same-holdings-trades',
        cloudVersion: 'v2',
        cloudFingerprint: fingerprint,
        detectedAt: '2026-12-30T02:10:00.000Z',
        localTrades: [
          { date: '2026/12/30', code: '2330', name: '台積電', action: '賣出', qty: 500 },
        ],
        localTradeBatches: ['2026-12-30T02:00:00.000Z'],
        remoteTrades: [
          { date: '2026/12/30', code: '2330', name: '台積電', action: '賣出', qty: 500 },
        ],
      },
      unsavedTradeBatches: ['2026-12-30T02:00:00.000Z'],
    })
    const saveBodies = []
    global.fetch = vi.fn(async (url, init) => {
      const body = init?.body ? JSON.parse(init.body) : {}
      if (String(url).includes('/api/brain') && body.action === 'save-holdings') {
        saveBodies.push(body)
        return jsonResponse({ ok: true, version: 'v3' })
      }
      return jsonResponse({ ok: true })
    })

    const props = createPersistenceProps({
      holdings: start,
      cloudSync: true,
      cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    })
    publishHoldingsCloudSyncStatus('me', 'blocked')
    const { result, rerender, unmount } = renderHook((p) => usePortfolioPersistence(p), {
      initialProps: props,
    })

    let ackResult
    await act(async () => {
      ackResult = await result.current.acknowledgeHoldingsConflict()
    })
    expect(ackResult).toMatchObject({ status: 'acknowledged', needsSave: false })
    expect(getHoldingsCloudSyncStatus('me')).toBe('saved')
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(null)
    expect(readHoldingsSyncMeta('me')).toMatchObject({
      baseVersion: 'v2',
      dirty: false,
      conflict: null,
    })
    expect(saveBodies).toHaveLength(0)

    vi.useFakeTimers()
    rerender({ ...props, holdings: edited })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CLOUD_SAVE_DEBOUNCE + 50)
    })
    expect(saveBodies).toHaveLength(1)
    expect(saveBodies[0]).toMatchObject({
      action: 'save-holdings',
      expectedVersion: 'v2',
      data: edited,
    })
    unmount()
  })

  it('PD-91: acknowledgeHoldingsConflict clears conflict and immediately saves when local holdings were edited before ack', async () => {
    const hostRows = [{ code: '2330', name: '台積電', type: '股票', qty: 1500, cost: 900 }]
    const edited = [{ code: '2330', name: '台積電', type: '股票', qty: 1000, cost: 900 }]
    const hostFingerprint = stableHashHoldingsForCloudSync(hostRows)
    writeHoldingsSyncMeta('me', {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: hostFingerprint,
      dirty: true,
      conflict: {
        kind: 'same-holdings-trades',
        cloudVersion: 'v2',
        cloudFingerprint: hostFingerprint,
        detectedAt: '2026-12-30T02:10:00.000Z',
        localTrades: [
          { date: '2026/12/30', code: '2330', name: '台積電', action: '賣出', qty: 500 },
        ],
        localTradeBatches: ['2026-12-30T02:00:00.000Z'],
        remoteTrades: [
          { date: '2026/12/30', code: '2330', name: '台積電', action: '賣出', qty: 500 },
        ],
      },
      unsavedTradeBatches: ['2026-12-30T02:00:00.000Z'],
    })
    const saveBodies = []
    global.fetch = vi.fn(async (url, init) => {
      const body = init?.body ? JSON.parse(init.body) : {}
      if (String(url).includes('/api/brain') && body.action === 'save-holdings') {
        saveBodies.push(body)
        return jsonResponse({ ok: true, version: 'v3' })
      }
      return jsonResponse({ ok: true })
    })

    const props = createPersistenceProps({
      holdings: edited,
      cloudSync: true,
      cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    })
    const { result, unmount } = renderHook((p) => usePortfolioPersistence(p), {
      initialProps: props,
    })

    let ackResult
    await act(async () => {
      ackResult = await result.current.acknowledgeHoldingsConflict()
    })
    expect(ackResult).toMatchObject({ status: 'acknowledged', needsSave: true })
    await waitFor(() => {
      expect(saveBodies).toHaveLength(1)
    })
    expect(saveBodies[0]).toMatchObject({
      action: 'save-holdings',
      expectedVersion: 'v2',
      data: edited,
    })
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(null)
    unmount()
  })

  it('Fix-3 R2-m1: backup without holdings preserves syncMeta; backup with holdings clears unsavedTradeBatches', async () => {
    const startHoldings = [{ code: '2330', name: '台積電', qty: 1500, cost: 900 }]
    const initialMeta = {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: stableHashHoldingsForCloudSync([
        { code: '2330', name: '台積電', qty: 2000, cost: 900 },
      ]),
      dirty: true,
      conflict: null,
      unsavedTradeBatches: ['2026-12-30T02:00:00.000Z'],
    }
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(startHoldings))
    writeHoldingsSyncMeta('me', initialMeta)

    const watchlistOnlyBackup = new File(
      [
        JSON.stringify({
          version: 1,
          app: 'portfolio-dashboard',
          storage: {
            'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
            'pf-active-portfolio-v1': 'me',
            'pf-view-mode-v1': 'portfolio',
            'pf-schema-version': 3,
            'pf-me-watchlist-v1': [{ code: '2454', name: '聯發科' }],
          },
        }),
      ],
      'backup-watchlist-only.json',
      { type: 'application/json' }
    )
    const requestConfirmation = vi.fn(async () => true)
    const { result, unmount } = renderHook(() =>
      useBackupImportHarness({
        portfolios: [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
        requestConfirmation,
      })
    )
    await act(async () => {
      await result.current.backup.importLocalBackup({
        target: { files: [watchlistOnlyBackup], value: 'picked' },
      })
    })
    expect(readHoldingsSyncMeta('me')).toMatchObject({
      baseVersion: 'v1',
      dirty: true,
      unsavedTradeBatches: ['2026-12-30T02:00:00.000Z'],
    })

    const withHoldingsBackup = new File(
      [
        JSON.stringify({
          version: 1,
          app: 'portfolio-dashboard',
          storage: {
            'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
            'pf-active-portfolio-v1': 'me',
            'pf-view-mode-v1': 'portfolio',
            'pf-schema-version': 3,
            'pf-me-holdings-v2': [{ code: '2330', name: '台積電', qty: 1500, cost: 900 }],
          },
        }),
      ],
      'backup-with-holdings.json',
      { type: 'application/json' }
    )
    await act(async () => {
      await result.current.backup.importLocalBackup({
        target: { files: [withHoldingsBackup], value: 'picked2' },
      })
    })
    expect(readHoldingsSyncMeta('me')?.unsavedTradeBatches).toBeUndefined()
    unmount()
  })

  it('Fix-3 M2: online lists sync does not call load-holdings itself and auto-resends unsaved trade once without looping', async () => {
    const localRows = [{ code: '2330', name: '台積電', type: '股票', qty: 1500, cost: 900 }]
    const localTrade = {
      id: 1,
      loggedAt: '2026-12-30T02:00:00.000Z',
      date: '2026/12/30',
      action: '賣出',
      code: '2330',
      name: '台積電',
      qty: 500,
      price: 980,
    }
    const remoteTrade = {
      id: 2,
      loggedAt: '2026-12-30T02:05:00.000Z',
      date: '2026/12/30',
      action: '賣出',
      code: '2330',
      name: '台積電',
      qty: 500,
      price: 990,
    }
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(localRows))
    localStorage.setItem('pf-me-log-v2', JSON.stringify([localTrade]))
    writeHoldingsSyncMeta('me', {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: stableHashHoldingsForCloudSync([
        { code: '2330', name: '台積電', type: '股票', qty: 2000, cost: 900 },
      ]),
      dirty: true,
      conflict: null,
      unsavedTradeBatches: [localTrade.loggedAt],
    })

    let saveCalls = 0
    let loadCalls = 0
    let failWith500 = true
    const listsFetch = vi.fn(async (url) => {
      if (String(url).includes('/api/portfolio-lists')) {
        return jsonResponse({
          ok: true,
          lists: {
            schemaVersion: 1,
            watchlist: [],
            watchlistDeleted: {},
            tradeLog: [remoteTrade, localTrade],
            theses: [],
          },
        })
      }
      throw new Error(`unexpected call inside lists sync: ${url}`)
    })
    global.fetch = vi.fn(async (url, init) => {
      const target = String(url)
      if (target.includes('/api/portfolio-lists')) {
        return listsFetch(url, init)
      }
      if (target.includes('/api/brain')) {
        const body = init?.body ? JSON.parse(init.body) : {}
        if (body.action === 'save-holdings') {
          saveCalls += 1
          if (failWith500) {
            return jsonResponse({ error: 'boom' }, 500)
          }
          return jsonResponse({ error: 'version mismatch', currentVersion: 'v2' }, 409)
        }
        if (body.action === 'load-holdings') {
          loadCalls += 1
          return jsonResponse({
            holdings: localRows,
            version: 'v2',
            tradeReceipts: [
              {
                batches: [remoteTrade.loggedAt],
                version: 'v2',
                savedAt: '2026-12-30T02:05:01.000Z',
              },
            ],
          })
        }
      }
      return jsonResponse({ ok: true })
    })

    const { syncMePortfolioListsOnce, __resetPortfolioListsSyncForTests } =
      await import('../../src/lib/portfolioListsSync.js')
    __resetPortfolioListsSyncForTests()

    const props = createPersistenceProps({
      holdings: localRows,
      cloudSync: true,
      cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    })
    const { unmount } = renderHook((p) => usePortfolioPersistence(p), {
      initialProps: props,
    })

    // First sync with failing 500 save-holdings: triggers exactly 1 resend, zero loops.
    await act(async () => {
      await syncMePortfolioListsOnce({ fetchImpl: listsFetch })
    })
    await waitFor(() => {
      expect(saveCalls).toBe(1)
    })
    expect(loadCalls).toBe(0)
    expect(readHoldingsSyncMeta('me')?.conflict).toBeNull()

    // Second sync when host returns 409: triggers 1 resend and surfaces conflict.
    failWith500 = false
    await act(async () => {
      await syncMePortfolioListsOnce({ fetchImpl: listsFetch })
    })
    await waitFor(() => {
      expect(readHoldingsSyncMeta('me')?.conflict?.kind).toBe('same-holdings-trades')
    })
    expect(saveCalls).toBe(2)
    expect(loadCalls).toBe(1)
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'same-holdings-trades' })
    )
    __resetPortfolioListsSyncForTests()
    unmount()
  })

  it('Fix-4 M3: lists sync finishing while save-holdings is in flight queues exactly one post-failure retry without looping', async () => {
    const startRows = [{ code: '2330', name: '台積電', type: '股票', qty: 2000, cost: 900 }]
    const localRows = [{ code: '2330', name: '台積電', type: '股票', qty: 1500, cost: 900 }]
    const localTrade = {
      id: 1,
      loggedAt: '2026-12-30T02:00:00.000Z',
      date: '2026/12/30',
      action: '賣出',
      code: '2330',
      name: '台積電',
      qty: 500,
      price: 980,
    }
    const remoteTrade = {
      id: 2,
      loggedAt: '2026-12-30T02:05:00.000Z',
      date: '2026/12/30',
      action: '賣出',
      code: '2330',
      name: '台積電',
      qty: 500,
      price: 990,
    }
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(localRows))
    localStorage.setItem('pf-me-log-v2', JSON.stringify([localTrade]))
    writeHoldingsSyncMeta('me', {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: stableHashHoldingsForCloudSync(startRows),
      dirty: true,
      conflict: null,
      unsavedTradeBatches: [localTrade.loggedAt],
    })

    const firstSave = deferred()
    const pendingFirstSave = deferred()
    let saveCalls = 0
    let alwaysFail = false
    const listsFetch = vi.fn(async (url) => {
      if (String(url).includes('/api/portfolio-lists')) {
        return jsonResponse({
          ok: true,
          lists: {
            schemaVersion: 1,
            watchlist: [],
            watchlistDeleted: {},
            tradeLog: [remoteTrade, localTrade],
            theses: [],
          },
        })
      }
      throw new Error(`unexpected call inside lists sync: ${url}`)
    })
    let activeFirstSave = firstSave
    global.fetch = vi.fn(async (url, init) => {
      const target = String(url)
      if (target.includes('/api/portfolio-lists')) return listsFetch(url, init)
      if (target.includes('/api/brain')) {
        const body = init?.body ? JSON.parse(init.body) : {}
        if (body.action === 'save-holdings') {
          saveCalls += 1
          if (saveCalls === 1) return activeFirstSave.promise
          if (alwaysFail) return jsonResponse({ error: 'boom' }, 500)
          return jsonResponse({ error: 'version mismatch', currentVersion: 'v2' }, 409)
        }
        if (body.action === 'load-holdings') {
          return jsonResponse({
            holdings: localRows,
            version: 'v2',
            tradeReceipts: [
              {
                batches: [remoteTrade.loggedAt],
                version: 'v2',
                savedAt: '2026-12-30T02:05:01.000Z',
              },
            ],
          })
        }
      }
      return jsonResponse({ ok: true })
    })

    const { syncMePortfolioListsOnce, __resetPortfolioListsSyncForTests } =
      await import('../../src/lib/portfolioListsSync.js')
    __resetPortfolioListsSyncForTests()

    const props = createPersistenceProps({
      holdings: startRows,
      cloudSync: true,
      cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    })
    const { rerender, unmount } = renderHook((p) => usePortfolioPersistence(p), {
      initialProps: props,
    })

    // Start slow in-flight save-holdings (status becomes 'saving').
    await act(async () => {
      requestImmediateHoldingsCloudSave('me')
      rerender({ ...props, holdings: localRows })
    })
    await waitFor(() => {
      expect(saveCalls).toBe(1)
      expect(getHoldingsCloudSyncStatus('me')).toBe('saving')
    })

    // While save #1 is still pending, network recovers and lists sync succeeds.
    await act(async () => {
      await syncMePortfolioListsOnce({ fetchImpl: listsFetch })
    })
    expect(saveCalls).toBe(1)

    // Save #1 finally fails -> hook must automatically retry ONCE and raise conflict.
    await act(async () => {
      firstSave.resolve(jsonResponse({ error: 'offline' }, 503))
    })
    await waitFor(() => {
      expect(readHoldingsSyncMeta('me')?.conflict?.kind).toBe('same-holdings-trades')
    })
    expect(saveCalls).toBe(2)

    // Sub-case: if the queued post-save retry also fails with 500, it must NOT loop.
    __resetPortfolioListsSyncForTests()
    unmount()
    __resetHoldingsCloudSyncRuntimeForTests()
    localStorage.clear()
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(localRows))
    localStorage.setItem('pf-me-log-v2', JSON.stringify([localTrade]))
    writeHoldingsSyncMeta('me', {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: stableHashHoldingsForCloudSync(startRows),
      dirty: true,
      conflict: null,
      unsavedTradeBatches: [localTrade.loggedAt],
    })
    activeFirstSave = pendingFirstSave
    saveCalls = 0
    alwaysFail = true
    const hook2 = renderHook((p) => usePortfolioPersistence(p), {
      initialProps: props,
    })
    await act(async () => {
      requestImmediateHoldingsCloudSave('me')
      hook2.rerender({ ...props, holdings: localRows })
    })
    await waitFor(() => {
      expect(saveCalls).toBe(1)
      expect(getHoldingsCloudSyncStatus('me')).toBe('saving')
    })
    await act(async () => {
      await syncMePortfolioListsOnce({ fetchImpl: listsFetch })
    })
    await act(async () => {
      pendingFirstSave.resolve(jsonResponse({ error: 'offline' }, 503))
      await new Promise((r) => setTimeout(r, 50))
    })
    // Wait until retry settles; total must be exactly 2 (never looping).
    await waitFor(() => {
      expect(saveCalls).toBe(2)
      expect(getHoldingsCloudSyncStatus('me')).toBe('failed')
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(saveCalls).toBe(2)
    __resetPortfolioListsSyncForTests()
    hook2.unmount()
  })

  it('Fix-5 M2: superseded in-flight save after backup import without holdings flips saving to failed so online sync retries', async () => {
    const startRows = [{ code: '2330', name: '台積電', type: '股票', qty: 2000, cost: 900 }]
    const localRows = [{ code: '2330', name: '台積電', type: '股票', qty: 1500, cost: 900 }]
    const localTrade = {
      id: 1,
      loggedAt: '2026-12-30T06:00:00.000Z',
      date: '2026/12/30',
      action: '賣出',
      code: '2330',
      name: '台積電',
      qty: 500,
      price: 980,
    }
    const remoteTrade = {
      id: 2,
      loggedAt: '2026-12-30T06:05:00.000Z',
      date: '2026/12/30',
      action: '賣出',
      code: '2330',
      name: '台積電',
      qty: 500,
      price: 990,
    }

    const { syncMePortfolioListsOnce, __resetPortfolioListsSyncForTests } =
      await import('../../src/lib/portfolioListsSync.js')

    for (const statusCode of [409, 503]) {
      __resetPortfolioListsSyncForTests()
      __resetHoldingsCloudSyncRuntimeForTests()
      localStorage.clear()
      localStorage.setItem('pf-me-holdings-v2', JSON.stringify(localRows))
      localStorage.setItem('pf-me-log-v2', JSON.stringify([localTrade]))
      writeHoldingsSyncMeta('me', {
        schemaVersion: 1,
        baseVersion: 'v1',
        baseFingerprint: stableHashHoldingsForCloudSync(startRows),
        dirty: true,
        conflict: null,
        unsavedTradeBatches: [localTrade.loggedAt],
      })

      let pauseState = { paused: false, importId: 0 }
      const pause = {
        isPaused: () => pauseState.paused,
        captureEpoch: () => (pauseState.paused ? null : pauseState.importId),
        isEpochCurrent: (epoch) =>
          epoch !== null && !pauseState.paused && pauseState.importId === epoch,
        pause: () => {
          const importId = pauseState.importId + 1
          pauseState = { paused: true, importId }
          return importId
        },
        resume: (importId) => {
          if (!pauseState.paused || pauseState.importId !== importId) return false
          pauseState = { paused: false, importId }
          return true
        },
      }
      const slowSave = deferred()
      let saveCalls = 0
      const listsFetch = vi.fn(async () =>
        jsonResponse({
          ok: true,
          lists: {
            schemaVersion: 1,
            watchlist: [],
            watchlistDeleted: {},
            tradeLog: [remoteTrade, localTrade],
            theses: [],
          },
        })
      )
      global.fetch = vi.fn(async (url, init) => {
        const target = String(url)
        if (target.includes('/api/portfolio-lists')) return listsFetch(url, init)
        if (target.includes('/api/brain')) {
          const body = init?.body ? JSON.parse(init.body) : {}
          if (body.action === 'save-holdings') {
            saveCalls += 1
            if (saveCalls === 1) return slowSave.promise
            return jsonResponse({ error: 'version mismatch', currentVersion: 'v2' }, 409)
          }
          if (body.action === 'load-holdings') {
            return jsonResponse({
              holdings: localRows,
              version: 'v2',
              tradeReceipts: [
                {
                  batches: [remoteTrade.loggedAt],
                  version: 'v2',
                  savedAt: '2026-12-30T06:05:01.000Z',
                },
              ],
            })
          }
        }
        return jsonResponse({ ok: true })
      })

      const props = createPersistenceProps({
        holdings: startRows,
        cloudSync: true,
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
        backupImportPause: pause,
        isBackupImportPaused: () => pause.isPaused(),
      })
      const { rerender, unmount } = renderHook((p) => usePortfolioPersistence(p), {
        initialProps: props,
      })

      await act(async () => {
        requestImmediateHoldingsCloudSave('me')
        rerender({ ...props, holdings: localRows })
      })
      await waitFor(() => {
        expect(saveCalls).toBe(1)
        expect(getHoldingsCloudSyncStatus('me')).toBe('saving')
      })

      // Simulate backup import WITHOUT holdings: epoch advances and resumes.
      const importId = pause.pause()
      pause.resume(importId)

      await act(async () => {
        slowSave.resolve(jsonResponse({ error: 'status' }, statusCode))
      })
      await waitFor(() => {
        expect(getHoldingsCloudSyncStatus('me')).toBe('failed')
      })

      await act(async () => {
        await syncMePortfolioListsOnce({ fetchImpl: listsFetch })
      })
      await waitFor(() => {
        expect(saveCalls).toBe(2)
        expect(readHoldingsSyncMeta('me')?.conflict?.kind).toBe('same-holdings-trades')
      })
      unmount()
    }
    __resetPortfolioListsSyncForTests()
  })

  it('Fix-8 M1: real useLocalBackupWorkflow watchlist-only import during in-flight save (409 and 503) recovers on online sync', async () => {
    const startRows = [
      { code: '2330', name: '台積電', type: '股票', qty: 1000, cost: 900, alert: '' },
    ]
    const localRows = [
      { code: '2330', name: '台積電', type: '股票', qty: 800, cost: 900, alert: '' },
    ]
    const localTrade = {
      id: 1,
      loggedAt: '2026-12-30T07:00:00.000Z',
      date: '2026/12/30',
      action: '賣出',
      code: '2330',
      name: '台積電',
      qty: 200,
      price: 980,
    }
    const remoteTrade = {
      id: 2,
      loggedAt: '2026-12-30T07:05:00.000Z',
      date: '2026/12/30',
      action: '賣出',
      code: '2330',
      name: '台積電',
      qty: 200,
      price: 990,
    }
    const { syncMePortfolioListsOnce, __resetPortfolioListsSyncForTests } =
      await import('../../src/lib/portfolioListsSync.js')

    for (const statusCode of [409, 503]) {
      __resetPortfolioListsSyncForTests()
      __resetHoldingsCloudSyncRuntimeForTests()
      localStorage.clear()
      localStorage.setItem('pf-me-holdings-v2', JSON.stringify(startRows))
      localStorage.setItem('pf-me-log-v2', JSON.stringify([localTrade]))
      writeHoldingsSyncMeta('me', {
        schemaVersion: 1,
        baseVersion: 'v1',
        baseFingerprint: stableHashHoldingsForCloudSync(startRows),
        dirty: false,
        conflict: null,
      })

      const slowSave = deferred()
      let saveCalls = 0
      const listsFetch = vi.fn(async () =>
        jsonResponse({
          ok: true,
          lists: {
            schemaVersion: 1,
            watchlist: [],
            watchlistDeleted: {},
            tradeLog: statusCode === 409 ? [remoteTrade, localTrade] : [localTrade],
            theses: [],
          },
        })
      )
      global.fetch = vi.fn(async (url, init) => {
        const target = String(url)
        if (target.includes('/api/portfolio-lists')) return listsFetch(url, init)
        if (target.includes('/api/brain')) {
          const body = init?.body ? JSON.parse(init.body) : {}
          if (body.action === 'save-holdings') {
            saveCalls += 1
            if (saveCalls === 1) return slowSave.promise
            if (statusCode === 409) {
              return jsonResponse({ error: 'version mismatch', currentVersion: 'v2' }, 409)
            }
            return jsonResponse({ ok: true, version: 'v2' }, 200)
          }
          if (body.action === 'load-holdings') {
            return jsonResponse({
              holdings: localRows,
              version: 'v2',
              tradeReceipts: [
                {
                  batches: [remoteTrade.loggedAt],
                  version: 'v2',
                  savedAt: '2026-12-30T07:05:01.000Z',
                },
              ],
            })
          }
        }
        return jsonResponse({ ok: true })
      })

      const harness = await mountRaceHarness(renderHook, act, useBackupImportRaceHarness, {
        portfolios: HARNESS_PORTFOLIOS,
        requestConfirmation: async () => true,
      })
      harness.result.current.cloudSyncStateRef.current.enabled = true

      await act(async () => {
        localStorage.setItem('pf-me-holdings-v2', JSON.stringify(localRows))
        writeHoldingsSyncMeta('me', {
          schemaVersion: 1,
          baseVersion: 'v1',
          baseFingerprint: stableHashHoldingsForCloudSync(startRows),
          dirty: true,
          conflict: null,
          unsavedTradeBatches: [localTrade.loggedAt],
        })
        requestImmediateHoldingsCloudSave('me')
        harness.result.current.setHoldings([...localRows])
      })
      await waitFor(() => {
        expect(saveCalls).toBe(1)
        expect(getHoldingsCloudSyncStatus('me')).toBe('saving')
      })

      const watchlistOnlyBackup = new File(
        [
          JSON.stringify({
            version: 1,
            app: 'portfolio-dashboard',
            storage: {
              'pf-portfolios-v1': HARNESS_PORTFOLIOS,
              'pf-active-portfolio-v1': 'me',
              'pf-view-mode-v1': 'portfolio',
              'pf-schema-version': 3,
              'pf-me-watchlist-v1': [{ code: '2454', name: '聯發科' }],
            },
          }),
        ],
        'backup-watchlist-only.json',
        { type: 'application/json' }
      )
      await act(async () => {
        await harness.result.current.backup.importLocalBackup({
          target: { files: [watchlistOnlyBackup], value: 'picked' },
        })
      })
      expect(readHoldingsSyncMeta('me')?.unsavedTradeBatches).toEqual([localTrade.loggedAt])

      await act(async () => {
        slowSave.resolve(jsonResponse({ error: 'status' }, statusCode))
      })
      await waitFor(() => {
        expect(getHoldingsCloudSyncStatus('me')).toBe('failed')
      })

      await act(async () => {
        await syncMePortfolioListsOnce({ fetchImpl: listsFetch })
      })
      if (statusCode === 409) {
        await waitFor(() => {
          expect(saveCalls).toBe(2)
          expect(harness.result.current.holdingsSyncConflict?.kind).toBe('same-holdings-trades')
        })
      } else {
        await waitFor(() => {
          expect(saveCalls).toBe(2)
          expect(getHoldingsCloudSyncStatus('me')).toBe('saved')
          expect(readHoldingsSyncMeta('me')?.dirty).toBe(false)
          expect(readHoldingsSyncMeta('me')?.unsavedTradeBatches).toBeUndefined()
        })
      }
      harness.unmount()
    }
    __resetPortfolioListsSyncForTests()
  })

  it('Fix-8 m2 & m3: price-only update via applyMarketQuotesToHoldings preserves batch without saving; returning to me sends once', async () => {
    const startRows = [
      { code: '2330', name: '台積電', type: '股票', qty: 2000, cost: 900, price: 980, alert: '' },
    ]
    const localRows = [
      { code: '2330', name: '台積電', type: '股票', qty: 1500, cost: 900, price: 980, alert: '' },
    ]
    const batch = '2026-12-30T08:00:00.000Z'
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(localRows))
    writeHoldingsSyncMeta('me', {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: stableHashHoldingsForCloudSync(startRows),
      dirty: true,
      conflict: null,
      unsavedTradeBatches: [batch],
    })

    let saveCalls = 0
    global.fetch = vi.fn(async (url, init) => {
      if (String(url).includes('/api/brain')) {
        const body = init?.body ? JSON.parse(init.body) : {}
        if (body.action === 'save-holdings') {
          saveCalls += 1
          return jsonResponse({ ok: true, version: 'v2' }, 200)
        }
      }
      return jsonResponse({ ok: true })
    })

    // Price-only update through real applyMarketQuotesToHoldings keeps batch and does not save.
    const cloudSyncStateRef = { current: { enabled: true, syncedAt: 0 } }
    const baseProps = createPersistenceProps({
      holdings: localRows,
      cloudSync: true,
      cloudSyncStateRef,
    })
    const { rerender, unmount } = renderHook((p) => usePortfolioPersistence(p), {
      initialProps: baseProps,
    })
    await act(async () => {
      rerender({
        ...baseProps,
        holdings: applyMarketQuotesToHoldings(localRows, { 2330: { price: 1050 } }),
      })
    })
    expect(saveCalls).toBe(0)
    expect(readHoldingsSyncMeta('me')?.unsavedTradeBatches).toEqual([batch])
    unmount()

    // Returning to me from local-only portfolio fires immediate resend ONCE (no duplicate 20s timer).
    vi.useFakeTimers()
    try {
      saveCalls = 0
      const timersRef = { current: {} }
      const p2 = createPersistenceProps({
        activePortfolioId: 'me',
        holdings: localRows,
        cloudSync: true,
        cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
        cloudSaveTimersRef: timersRef,
      })
      const hook2 = renderHook((p) => usePortfolioPersistence(p), { initialProps: p2 })
      await act(async () => {
        hook2.rerender({ ...p2, activePortfolioId: 'b-1', cloudSync: false })
      })
      await act(async () => {
        hook2.rerender({ ...p2, activePortfolioId: 'me', cloudSync: true })
      })
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(saveCalls).toBe(1)
      await act(async () => {
        vi.advanceTimersByTime(CLOUD_SAVE_DEBOUNCE + 500)
        await Promise.resolve()
      })
      expect(saveCalls).toBe(1)
      hook2.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  function useFullSyncRaceHarness(options = {}) {
    const race = useBackupImportRaceHarness(options)
    const activePidRef = useRef(race.activePortfolioId)
    activePidRef.current = race.activePortfolioId
    usePortfolioListsSync({
      ready: race.ready,
      viewMode: race.viewMode,
      activePortfolioId: race.activePortfolioId,
      activePortfolioIdRef: activePidRef,
      isBackupImportPaused: race.pause.controller.isPaused,
      readingsOwner: race.owner,
      setWatchlist: race.setWatchlist,
      setTradeLog: race.setTradeLog,
      fetchImpl: options.listsFetchImpl,
    })
    return race
  }

  it.each([
    ['ok-200', 'lists-before-settle'],
    ['ok-200', 'lists-after-settle'],
    ['conflict-409', 'lists-before-settle'],
    ['conflict-409', 'lists-after-settle'],
    ['error-503', 'lists-before-settle'],
    ['error-503', 'lists-after-settle'],
    ['import-reply-409', 'lists-before-settle'],
    ['import-reply-409', 'lists-after-settle'],
    ['import-reply-503', 'lists-before-settle'],
    ['import-reply-503', 'lists-after-settle'],
    ['import-timer-m1', 'lists-before-settle'],
    ['import-timer-m1', 'lists-after-settle'],
  ])('Fix-9 settle matrix: %s (%s) never stalls in saving', async (ending, ordering) => {
    const isTimerCase = ending === 'import-timer-m1'
    if (isTimerCase) vi.useFakeTimers({ shouldAdvanceTime: true })
    const { syncMePortfolioListsOnce, __resetPortfolioListsSyncForTests } =
      await import('../../src/lib/portfolioListsSync.js')
    try {
      __resetPortfolioListsSyncForTests()
      __resetHoldingsCloudSyncRuntimeForTests()
      localStorage.clear()

      const startRows = [
        { code: '2330', name: '台積電', type: '股票', qty: 1000, cost: 900, alert: '' },
      ]
      const localRows = [
        { code: '2330', name: '台積電', type: '股票', qty: 800, cost: 900, alert: '' },
      ]
      const localTrade = {
        id: 1,
        loggedAt: '2026-12-30T09:00:00.000Z',
        date: '2026/12/30',
        action: '賣出',
        code: '2330',
        name: '台積電',
        qty: 200,
        price: 980,
      }
      const remoteTrade = {
        id: 2,
        loggedAt: '2026-12-30T09:05:00.000Z',
        date: '2026/12/30',
        action: '賣出',
        code: '2330',
        name: '台積電',
        qty: 200,
        price: 990,
      }
      localStorage.setItem('pf-me-holdings-v2', JSON.stringify(startRows))
      localStorage.setItem('pf-me-log-v2', JSON.stringify([localTrade]))
      writeHoldingsSyncMeta('me', {
        schemaVersion: 1,
        baseVersion: 'v1',
        baseFingerprint: stableHashHoldingsForCloudSync(startRows),
        dirty: false,
        conflict: null,
      })

      const slowSave = deferred()
      let saveCalls = 0
      let holdLists = ordering === 'lists-after-settle'
      const listsFetch = vi.fn(async () => {
        if (holdLists) return jsonResponse({ error: 'offline' }, 503)
        return jsonResponse({
          ok: true,
          lists: {
            schemaVersion: 1,
            watchlist: [],
            watchlistDeleted: {},
            tradeLog: ending.includes('409') ? [remoteTrade, localTrade] : [localTrade],
            theses: [],
          },
        })
      })
      global.fetch = vi.fn(async (url, init) => {
        const target = String(url)
        if (target.includes('/api/portfolio-lists')) return listsFetch(url, init)
        if (target.includes('/api/brain')) {
          const body = init?.body ? JSON.parse(init.body) : {}
          if (body.action === 'save-holdings') {
            saveCalls += 1
            if (saveCalls === 1) return slowSave.promise
            if (ending === 'import-reply-409') {
              return jsonResponse({ error: 'version mismatch', currentVersion: 'v2' }, 409)
            }
            return jsonResponse({ ok: true, version: 'v2' }, 200)
          }
          if (body.action === 'load-holdings') {
            return jsonResponse({
              holdings: localRows,
              version: 'v2',
              tradeReceipts: [
                {
                  batches: [remoteTrade.loggedAt],
                  version: 'v2',
                  savedAt: '2026-12-30T09:05:01.000Z',
                },
              ],
            })
          }
        }
        return jsonResponse({ ok: true })
      })

      const harness = await mountRaceHarness(renderHook, act, useFullSyncRaceHarness, {
        portfolios: HARNESS_PORTFOLIOS,
        requestConfirmation: async () => true,
        listsFetchImpl: listsFetch,
      })
      harness.result.current.cloudSyncStateRef.current.enabled = true

      // Start save #1 in flight (status = 'saving').
      await act(async () => {
        localStorage.setItem('pf-me-holdings-v2', JSON.stringify(localRows))
        writeHoldingsSyncMeta('me', {
          schemaVersion: 1,
          baseVersion: 'v1',
          baseFingerprint: stableHashHoldingsForCloudSync(startRows),
          dirty: true,
          conflict: null,
          unsavedTradeBatches: [localTrade.loggedAt],
        })
        requestImmediateHoldingsCloudSave('me')
        harness.result.current.setHoldings([...localRows])
      })
      await waitFor(() => {
        expect(saveCalls).toBe(1)
        expect(getHoldingsCloudSyncStatus('me')).toBe('saving')
      })

      const runWatchlistImport = async () => {
        const watchlistOnlyBackup = new File(
          [
            JSON.stringify({
              version: 1,
              app: 'portfolio-dashboard',
              storage: {
                'pf-portfolios-v1': HARNESS_PORTFOLIOS,
                'pf-active-portfolio-v1': 'me',
                'pf-view-mode-v1': 'portfolio',
                'pf-schema-version': 3,
                'pf-me-watchlist-v1': [{ code: '2454', name: '聯發科' }],
              },
            }),
          ],
          'backup-watchlist-only.json',
          { type: 'application/json' }
        )
        await act(async () => {
          await harness.result.current.backup.importLocalBackup({
            target: { files: [watchlistOnlyBackup], value: 'picked' },
          })
        })
      }

      if (ending === 'import-timer-m1') {
        // Edit alert so debounced timer #2 takes the latest saveSeq while save #1 is in flight.
        await act(async () => {
          harness.result.current.setHoldings(localRows.map((r) => ({ ...r, alert: 'watch' })))
        })
        await act(async () => {
          slowSave.resolve(jsonResponse({ error: 'offline' }, 503))
        })
        await runWatchlistImport()
        if (ordering === 'lists-before-settle') {
          await act(async () => {
            await syncMePortfolioListsOnce({ fetchImpl: listsFetch })
          })
          expect(saveCalls).toBe(1)
          await act(async () => {
            vi.advanceTimersByTime(CLOUD_SAVE_DEBOUNCE + 500)
            await Promise.resolve()
          })
        } else {
          await act(async () => {
            vi.advanceTimersByTime(CLOUD_SAVE_DEBOUNCE + 500)
            await Promise.resolve()
          })
          expect(getHoldingsCloudSyncStatus('me')).toBe('failed')
          holdLists = false
          await act(async () => {
            await syncMePortfolioListsOnce({ fetchImpl: listsFetch })
          })
        }
        await waitFor(() => {
          expect(saveCalls).toBe(2)
          expect(getHoldingsCloudSyncStatus('me')).toBe('saved')
        })
      } else {
        if (ending.startsWith('import-reply-')) {
          await runWatchlistImport()
        }
        if (ordering === 'lists-before-settle') {
          await act(async () => {
            await syncMePortfolioListsOnce({ fetchImpl: listsFetch })
          })
        }
        const statusCode =
          ending === 'ok-200'
            ? 200
            : ending === 'conflict-409' || ending === 'import-reply-409'
              ? 409
              : 503
        const replyBody = statusCode === 200 ? { ok: true, version: 'v2' } : { error: 'status' }
        await act(async () => {
          slowSave.resolve(jsonResponse(replyBody, statusCode))
        })
        if (ordering === 'lists-after-settle') {
          if (statusCode === 503 || ending.startsWith('import-reply-')) {
            await waitFor(() => {
              expect(getHoldingsCloudSyncStatus('me')).toBe('failed')
            })
          }
          holdLists = false
          await act(async () => {
            await syncMePortfolioListsOnce({ fetchImpl: listsFetch })
          })
        }
        const expectedStatus = ending.includes('409') ? 'blocked' : 'saved'
        const expectedCalls = ending === 'ok-200' || ending === 'conflict-409' ? 1 : 2
        await waitFor(() => {
          expect(getHoldingsCloudSyncStatus('me')).toBe(expectedStatus)
          expect(saveCalls).toBe(expectedCalls)
        })
      }

      expect(getHoldingsCloudSyncStatus('me')).not.toBe('saving')
      harness.unmount()
    } finally {
      __resetPortfolioListsSyncForTests()
      if (isTimerCase) vi.useRealTimers()
    }
  })
})
