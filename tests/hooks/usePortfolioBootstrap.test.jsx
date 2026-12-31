import { createReportStorage } from '../support/dailyReportStorage.mjs'
import { webcrypto } from 'node:crypto'
import { HARNESS_PORTFOLIOS, useBackupImportBootHarness } from '../support/backupImportHarness.js'
import {
  createGatedCrypto,
  deferred,
  jsonResponse,
  setCrypto,
} from '../support/backupImportRaceTools.js'
import { writeEncryptedPortfolioField } from '../../src/lib/localStorageCrypto.js'
import { readClientDiagnostics } from '../../src/lib/runtimeLogger.js'
import {
  applyTradeBackfillPatchesIfNeeded,
  getPortfolioFallback,
  savePortfolioData,
  loadPortfolioData,
} from '../../src/lib/portfolioUtils.js'
import { normalizeHoldings } from '../../src/lib/holdings.js'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OWNER_PORTFOLIO_ID, PORTFOLIO_VIEW_MODE } from '../../src/constants.js'
import { usePortfolioBootstrap } from '../../src/hooks/usePortfolioBootstrap.js'
import * as holdingsSync from '../../src/lib/holdingsSync.js'
import {
  createCleanHoldingsSyncMeta,
  readHoldingsSyncMeta,
  writeHoldingsSyncMeta,
} from '../../src/lib/holdingsSync.js'
import {
  BAD_DAILY_REPORT_2026_05_13,
  GOOD_DAILY_REPORT_2026_05_12,
} from '../fixtures/dailyReports.js'

function createBootstrapProps(overrides = {}) {
  const portfolioTransitionRef = {
    current: {
      isHydrating: false,
      fromPid: OWNER_PORTFOLIO_ID,
      toPid: OWNER_PORTFOLIO_ID,
    },
  }

  const bootRuntimeRef = {
    current: {
      activePortfolioId: OWNER_PORTFOLIO_ID,
      marketPriceQuotes: { 2330: { price: 950 } },
      applyPortfolioSnapshot: vi.fn(),
      setPortfolios: vi.fn(),
      setActivePortfolioId: vi.fn(),
      setViewMode: vi.fn(),
      portfolioTransitionRef,
      ...(overrides.getCurrentHoldings ? { getCurrentHoldings: overrides.getCurrentHoldings } : {}),
    },
  }

  return {
    bootRuntimeRef,
    portfolioTransitionRef,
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
      portfolios: [{ id: OWNER_PORTFOLIO_ID, name: '我' }],
      activePortfolioId: OWNER_PORTFOLIO_ID,
      viewMode: PORTFOLIO_VIEW_MODE,
    }),
    applyTradeBackfillPatchesIfNeeded: vi.fn().mockResolvedValue(0),
    loadPortfolioSnapshot: vi.fn().mockResolvedValue({
      holdings: [{ code: '2330', qty: 1 }],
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
    savePortfolioData: vi.fn(),
    normalizeStrategyBrain: vi.fn((value) => ({ ...value, normalized: true })),
    normalizeNewsEvents: vi.fn((value) => value.map((item) => ({ ...item, normalized: true }))),
    normalizeAnalysisHistoryEntries: vi.fn((value) => value),
    normalizeDailyReportEntry: vi.fn((value) => ({ ...value, normalized: true })),
    ...overrides,
  }
}

describe('hooks/usePortfolioBootstrap.js', () => {
  beforeEach(() => {
    global.fetch = vi.fn()
    localStorage.getItem.mockReset()
    localStorage.setItem.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('hydrates non-owner portfolio without cloud sync', async () => {
    const props = createBootstrapProps({
      ensurePortfolioRegistry: vi.fn().mockResolvedValue({
        portfolios: [{ id: 'p-1', name: '測試組合' }],
        activePortfolioId: 'p-1',
        viewMode: PORTFOLIO_VIEW_MODE,
      }),
      bootRuntimeRef: {
        current: {
          activePortfolioId: 'p-1',
          marketPriceQuotes: null,
          applyPortfolioSnapshot: vi.fn(),
          setPortfolios: vi.fn(),
          setActivePortfolioId: vi.fn(),
          setViewMode: vi.fn(),
          portfolioTransitionRef: {
            current: { isHydrating: false, fromPid: 'p-1', toPid: 'p-1' },
          },
        },
      },
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: [{ code: '1101', qty: 1 }],
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
    })

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setReady).toHaveBeenCalledWith(true)
      expect(props.setCloudSync).toHaveBeenCalledWith(false)
    })

    const phases = props.setBootstrapState.mock.calls.map(([value]) => value.phase)
    expect(phases).toEqual(
      expect.arrayContaining([
        'starting',
        'migrate-legacy',
        'ensure-registry',
        'load-snapshot',
        'ready',
      ])
    )
    expect(global.fetch).not.toHaveBeenCalled()
    expect(props.bootRuntimeRef.current.applyPortfolioSnapshot).toHaveBeenCalled()
    expect(props.restoreTabForPortfolio).toHaveBeenCalledWith('p-1')
    expect(props.cloudSyncStateRef.current).toEqual({ enabled: false, syncedAt: 0 })
    expect(props.bootRuntimeRef.current.portfolioTransitionRef.current).toEqual({
      isHydrating: false,
      fromPid: 'p-1',
      toPid: 'p-1',
    })
    expect(props.setReady.mock.invocationCallOrder[0]).toBeLessThan(
      props.applyTradeBackfillPatchesIfNeeded.mock.invocationCallOrder[0]
    )
  })

  it('merges owner cloud payloads during full sync boot', async () => {
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: [{ code: '2330', qty: 1 }],
        analysisHistory: [{ id: 1, date: '2026-03-26' }],
        researchHistory: [{ timestamp: 1, title: 'old' }],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      normalizeHoldings: vi.fn(() => [{ code: '2330', qty: 2, normalized: true }]),
      normalizeAnalysisHistoryEntries: vi.fn((rows) =>
        rows.map((row) => ({ ...row, normalized: true }))
      ),
    })

    global.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      if (url === '/api/brain?action=brain') {
        return { json: async () => ({ brain: { rules: [{ text: 'rule' }] } }) }
      }
      if (url === '/api/brain?action=history') {
        return {
          json: async () => ({
            history: [
              {
                id: 2,
                date: '2026-03-27',
                analysisStatus: 'succeeded',
                aiInsight: '雲端分析完成。',
                stockSignalMeta: { validCount: 1 },
                stockBreakdownRows: [{ signal: '穩 · 按計畫檢查' }],
              },
            ],
          }),
        }
      }
      if (url === '/api/research') {
        return { json: async () => ({ reports: [{ timestamp: 2, title: 'new' }] }) }
      }

      const payload = JSON.parse(init.body)
      if (payload.action === 'load-events') {
        return { json: async () => ({ events: [{ id: 'e1', title: '法說' }] }) }
      }
      if (payload.action === 'load-holdings') {
        return {
          json: async () => ({ holdings: [{ code: '2330', qty: 2 }], version: 'cloud-v2' }),
        }
      }
      throw new Error(`unexpected fetch: ${url}`)
    })

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(global.fetch).toHaveBeenCalledTimes(5)
    expect(props.restoreTabForPortfolio).toHaveBeenCalledWith(OWNER_PORTFOLIO_ID)
    expect(props.setStrategyBrain).toHaveBeenCalledWith({
      rules: [{ text: 'rule' }],
      normalized: true,
    })
    const newsUpdater = props.setNewsEvents.mock.calls[0][0]
    expect(typeof newsUpdater).toBe('function')
    expect(newsUpdater([])).toEqual([{ id: 'e1', title: '法說', normalized: true }])
    expect(props.setHoldings).toHaveBeenCalledWith([{ code: '2330', qty: 2, normalized: true }])
    expect(props.setAnalysisHistory).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: 2, date: '2026-03-27', normalized: true }),
      ])
    )
    expect(props.setDailyReport).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 2,
        date: '2026-03-27',
        normalized: true,
      })
    )
    expect(props.setResearchHistory).toHaveBeenCalledWith([
      { timestamp: 2, title: 'new' },
      { timestamp: 1, title: 'old' },
    ])
    expect(props.writeSyncAt).toHaveBeenCalledWith('pf-analysis-cloud-sync-at', expect.any(Number))
    expect(props.writeSyncAt).toHaveBeenCalledWith('pf-research-cloud-sync-at', expect.any(Number))
    expect(props.writeSyncAt).toHaveBeenCalledWith('pf-cloud-sync-at', expect.any(Number))
    expect(props.savePortfolioData).toHaveBeenCalledWith(OWNER_PORTFOLIO_ID, 'brain-v1', {
      rules: [{ text: 'rule' }],
      normalized: true,
    })
    expect(props.savePortfolioData).toHaveBeenCalledWith(OWNER_PORTFOLIO_ID, 'news-events-v1', [
      { id: 'e1', title: '法說', normalized: true },
    ])
    expect(props.savePortfolioData).toHaveBeenCalledWith(OWNER_PORTFOLIO_ID, 'holdings-v2', [
      { code: '2330', qty: 2, normalized: true },
    ])
  })

  it('does NOT overwrite a sticky local dailyReport during owner cloud sync', async () => {
    // Lockdown 2026-05-08 — adversarial debug for 「完全沒改變」 (round-log.md
    // R1-R5) confirmed root cause = sticky `pf-me-daily-report-v1` whose
    // `analysisStage` was normalized to `'legacy'` and thus excluded by
    // the pre-fix `isDailyReady` enum. The proper fix expanded the enum
    // (DailyReportPanel.jsx:305-312); we explicitly REJECTED the
    // alternative "fix C" of having bootstrap overwrite local with cloud
    // (`usePortfolioBootstrap.js:346` keeps the `!snapshot.dailyReport`
    // gate). This test pins that data-flow boundary so a future refactor
    // does not silently regress to fix C and break in-progress reports.
    const stickyLocalReport = {
      id: 99,
      date: '2026-05-01',
      analysisStage: 'legacy',
      aiInsight: '本地已有結論，不該被 cloud 覆蓋。',
    }
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: [{ code: '2330', qty: 1 }],
        analysisHistory: [{ id: 1, date: '2026-03-26' }],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: stickyLocalReport,
      }),
      normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
    })

    global.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      if (url === '/api/brain?action=brain') {
        return { json: async () => ({ brain: null }) }
      }
      if (url === '/api/brain?action=history') {
        // Cloud has a NEWER entry with a t1-confirmed stage.
        return {
          json: async () => ({
            history: [{ id: 200, date: '2026-05-08', analysisStage: 't1-confirmed' }],
          }),
        }
      }
      if (url === '/api/research') {
        return { json: async () => ({ reports: [] }) }
      }
      const payload = JSON.parse(init.body)
      if (payload.action === 'load-events') return { json: async () => ({ events: [] }) }
      if (payload.action === 'load-holdings') return { json: async () => ({ holdings: [] }) }
      throw new Error(`unexpected fetch: ${url}`)
    })

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    // Cloud history must still flow into analysisHistory.
    expect(props.setAnalysisHistory).toHaveBeenCalled()
    // BUT setDailyReport MUST NOT be called by the cloud-sync branch when
    // a local sticky report already exists. (It can still be called by the
    // initial snapshot hydration path in setBootstrapState; the assertion
    // here is that no call passes the cloud row id.)
    const dailyReportCalls = props.setDailyReport.mock.calls
    const sawCloudOverwrite = dailyReportCalls.some((args) => {
      const arg = args[0]
      return arg && typeof arg === 'object' && arg.id === 200
    })
    expect(sawCloudOverwrite).toBe(false)
  })

  it('repairs a failed local dailyReport from usable cloud history', async () => {
    vi.stubGlobal('localStorage', createReportStorage())
    const props = createBootstrapProps({
      savePortfolioData: vi.fn(savePortfolioData),
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: [{ code: '2330', qty: 1 }],
        analysisHistory: [BAD_DAILY_REPORT_2026_05_13],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: BAD_DAILY_REPORT_2026_05_13,
      }),
      normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
    })

    global.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      if (url === '/api/brain?action=brain') return { json: async () => ({ brain: null }) }
      if (url === '/api/brain?action=history') {
        return {
          json: async () => ({
            history: [BAD_DAILY_REPORT_2026_05_13, GOOD_DAILY_REPORT_2026_05_12],
          }),
        }
      }
      if (url === '/api/research') return { json: async () => ({ reports: [] }) }
      const payload = JSON.parse(init.body)
      if (payload.action === 'load-events') return { json: async () => ({ events: [] }) }
      if (payload.action === 'load-holdings') return { json: async () => ({ holdings: [] }) }
      throw new Error(`unexpected fetch: ${url}`)
    })

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.savePortfolioData).toHaveBeenCalledWith(
      OWNER_PORTFOLIO_ID,
      'daily-report-v1',
      expect.objectContaining({
        id: GOOD_DAILY_REPORT_2026_05_12.id,
        canonical: true,
        normalized: true,
      })
    )
    expect((await loadPortfolioData(OWNER_PORTFOLIO_ID, 'daily-report-v1', null)).id).toBe(
      GOOD_DAILY_REPORT_2026_05_12.id
    )
    expect(props.setDailyReport).toHaveBeenCalledWith(
      expect.objectContaining({
        id: GOOD_DAILY_REPORT_2026_05_12.id,
        canonical: true,
        normalized: true,
      })
    )
  })

  it('adopts a cloud-confirmed same-day report over a local t0 report', async () => {
    const localT0Report = {
      id: 101,
      date: '2026/05/11',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      aiInsight: '本地 t0 內容',
    }
    const cloudT1Report = {
      id: 102,
      date: '2026/05/11',
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      aiInsight: '本地 t0 內容',
    }
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: [{ code: '2330', qty: 1 }],
        analysisHistory: [localT0Report],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: localT0Report,
      }),
      normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
    })

    global.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      if (url === '/api/brain?action=brain') return { json: async () => ({ brain: null }) }
      if (url === '/api/brain?action=history') {
        return { json: async () => ({ history: [cloudT1Report] }) }
      }
      if (url === '/api/research') return { json: async () => ({ reports: [] }) }
      const payload = JSON.parse(init.body)
      if (payload.action === 'load-events') return { json: async () => ({ events: [] }) }
      if (payload.action === 'load-holdings') return { json: async () => ({ holdings: [] }) }
      throw new Error(`unexpected fetch: ${url}`)
    })

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.savePortfolioData).toHaveBeenCalledWith(
      OWNER_PORTFOLIO_ID,
      'daily-report-v1',
      expect.objectContaining({
        id: 102,
        analysisStage: 't1-confirmed',
        normalized: true,
      })
    )
    expect(props.setDailyReport).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 102,
        analysisStage: 't1-confirmed',
        normalized: true,
      })
    )
  })

  it('adopts a cloud-confirmed same-id report over a local t0 report', async () => {
    const localT0Report = {
      id: 501,
      date: '2026/12/23',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '固定格式收盤版',
      reportFormat: 'fixed',
      fixedMarketNote: { schemaVersion: 1, kind: 'closing', dataDate: '2026-12-23', blocks: [{}] },
      analysisStatus: 'partial',
      generatedAt: '2026-12-23T14:35:00.000Z',
    }
    const cloudT1Report = {
      ...localT0Report,
      analysisStage: 't1-confirmed',
      analysisStageLabel: '固定格式確認版',
      analysisStatus: 'succeeded',
      generatedAt: '2026-12-23T14:55:00.000Z',
    }
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: [{ code: '2330', qty: 1 }],
        analysisHistory: [localT0Report],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: localT0Report,
      }),
      normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
    })

    global.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      if (url === '/api/brain?action=brain') return { json: async () => ({ brain: null }) }
      if (url === '/api/brain?action=history') {
        return { json: async () => ({ history: [cloudT1Report] }) }
      }
      if (url === '/api/research') return { json: async () => ({ reports: [] }) }
      const payload = JSON.parse(init.body)
      if (payload.action === 'load-events') return { json: async () => ({ events: [] }) }
      if (payload.action === 'load-holdings') return { json: async () => ({ holdings: [] }) }
      throw new Error(`unexpected fetch: ${url}`)
    })

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.savePortfolioData).toHaveBeenCalledWith(
      OWNER_PORTFOLIO_ID,
      'daily-report-v1',
      expect.objectContaining({
        id: 501,
        analysisStage: 't1-confirmed',
        generatedAt: '2026-12-23T14:55:00.000Z',
      })
    )
    expect(props.setDailyReport).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 501,
        analysisStage: 't1-confirmed',
        generatedAt: '2026-12-23T14:55:00.000Z',
      })
    )
  })

  it('does not call setDailyReport again when cloud returns the exact same report version', async () => {
    const confirmedReport = {
      id: 501,
      date: '2026/12/23',
      analysisStage: 't1-confirmed',
      analysisStageLabel: '固定格式確認版',
      reportFormat: 'fixed',
      fixedMarketNote: { schemaVersion: 1, kind: 'closing', dataDate: '2026-12-23', blocks: [{}] },
      analysisStatus: 'succeeded',
      generatedAt: '2026-12-23T14:55:00.000Z',
    }
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: [{ code: '2330', qty: 1 }],
        analysisHistory: [confirmedReport],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: confirmedReport,
      }),
      normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
    })

    global.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      if (url === '/api/brain?action=brain') return { json: async () => ({ brain: null }) }
      if (url === '/api/brain?action=history') {
        return { json: async () => ({ history: [{ ...confirmedReport }] }) }
      }
      if (url === '/api/research') return { json: async () => ({ reports: [] }) }
      const payload = JSON.parse(init.body)
      if (payload.action === 'load-events') return { json: async () => ({ events: [] }) }
      if (payload.action === 'load-holdings') return { json: async () => ({ holdings: [] }) }
      throw new Error(`unexpected fetch: ${url}`)
    })

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setDailyReport).not.toHaveBeenCalled()
  })

  it('runs owner cooldown branch with holdings-only cloud check', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000)

    const props = createBootstrapProps({
      readSyncAt: vi.fn().mockReturnValue(1_000_000),
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: [{ code: '2330', qty: 1 }],
        analysisHistory: [{ id: 1, date: '2026-03-26' }],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      normalizeHoldings: vi.fn(() => [{ code: '2330', qty: 3, normalized: true }]),
    })

    global.fetch = vi.fn(async (input, init) => {
      expect(String(input)).toBe('/api/brain')
      expect(JSON.parse(init.body)).toEqual({ action: 'load-holdings' })
      return {
        json: async () => ({ holdings: [{ code: '2330', qty: 3 }], version: 'cloud-v3' }),
      }
    })

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(props.setHoldings).toHaveBeenCalledWith([{ code: '2330', qty: 3, normalized: true }])
    expect(props.savePortfolioData).toHaveBeenCalledWith(OWNER_PORTFOLIO_ID, 'holdings-v2', [
      { code: '2330', qty: 3, normalized: true },
    ])
    const holdingsSaveOrder = props.savePortfolioData.mock.invocationCallOrder.find(
      (_, index) => props.savePortfolioData.mock.calls[index][1] === 'holdings-v2'
    )
    // Crash safety: cloud holdings are persisted BEFORE the clean sync-meta write (the LAST setItem — a
    // pre-migration backup setItem may precede the holdings save, which is fine and intentional).
    const syncMetaSetOrder = localStorage.setItem.mock.invocationCallOrder.at(-1)
    expect(holdingsSaveOrder).toBeLessThan(syncMetaSetOrder)
    expect(props.setStrategyBrain).not.toHaveBeenCalled()
    expect(props.setNewsEvents).not.toHaveBeenCalled()
    expect(props.setAnalysisHistory).not.toHaveBeenCalled()
    expect(props.setResearchHistory).not.toHaveBeenCalled()
    expect(props.writeSyncAt).not.toHaveBeenCalled()
    expect(props.cloudSyncStateRef.current).toEqual({ enabled: true, syncedAt: 1_000_000 })
  })

  it('#5 preserves dirty local holdings when reload sees a different cloud version', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    const syncKey = `pf-${OWNER_PORTFOLIO_ID}-holdings-sync-v1`
    const syncMeta = JSON.stringify({
      schemaVersion: 1,
      baseVersion: 'cloud-v1',
      baseFingerprint: 'local-v1',
      dirty: true,
      conflict: null,
    })
    localStorage.getItem.mockImplementation((key) => (key === syncKey ? syncMeta : null))
    expect(readHoldingsSyncMeta(OWNER_PORTFOLIO_ID)).toMatchObject({
      baseVersion: 'cloud-v1',
      dirty: true,
    })

    const localHoldings = [{ code: '2330', qty: 2, cost: 900 }]
    const props = createBootstrapProps({
      readSyncAt: vi.fn().mockReturnValue(1_000_000),
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: localHoldings,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
    })

    global.fetch = vi.fn(async () => ({
      json: async () => ({
        holdings: [{ code: '2330', qty: 1, cost: 900 }],
        version: 'cloud-v2',
      }),
    }))

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.savePortfolioData).not.toHaveBeenCalledWith(
      OWNER_PORTFOLIO_ID,
      'holdings-v2',
      expect.any(Array)
    )
    expect(props.setHoldings).not.toHaveBeenCalled()
  })

  it('#5 full-sync branch also preserves dirty local holdings and surfaces conflict', async () => {
    const syncKey = `pf-${OWNER_PORTFOLIO_ID}-holdings-sync-v1`
    const holdingsKey = `pf-${OWNER_PORTFOLIO_ID}-holdings-v2`
    localStorage.getItem.mockImplementation((key) => {
      if (key === holdingsKey) return JSON.stringify([{ code: '2330', qty: 2, cost: 900 }])
      if (key === syncKey) {
        return JSON.stringify({
          schemaVersion: 1,
          baseVersion: 'cloud-v1',
          baseFingerprint: 'older-local-base',
          dirty: true,
          conflict: null,
        })
      }
      return null
    })
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: [{ code: '2330', qty: 2, cost: 900 }],
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
    })

    global.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      if (url === '/api/brain?action=brain') return { json: async () => ({ brain: null }) }
      if (url === '/api/brain?action=history') return { json: async () => ({ history: [] }) }
      if (url === '/api/research') return { json: async () => ({ reports: [] }) }
      const body = JSON.parse(init.body)
      if (body.action === 'load-events') return { json: async () => ({ events: [] }) }
      if (body.action === 'load-holdings') {
        return {
          json: async () => ({
            holdings: [{ code: '2330', qty: 1, cost: 900 }],
            version: 'cloud-v2',
          }),
        }
      }
      throw new Error(`unexpected fetch: ${url}`)
    })

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => expect(props.setCloudSync).toHaveBeenCalledWith(true))

    expect(props.savePortfolioData).not.toHaveBeenCalledWith(
      OWNER_PORTFOLIO_ID,
      'holdings-v2',
      expect.any(Array)
    )
    expect(props.setHoldings).not.toHaveBeenCalled()
    expect(props.setHoldingsSyncConflict).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'concurrent', cloudVersion: 'cloud-v2' })
    )
  })

  it('#5 never arbitrates or saves active portfolio Y holdings under bootstrap pid X', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    const portfolioXHoldings = [{ code: '2330', qty: 1, cost: 900 }]
    const portfolioYHoldings = [{ code: '2454', qty: 9, cost: 1200 }]
    const cloudXHoldings = [{ code: '2330', qty: 2, cost: 905 }]
    const holdingsKey = `pf-${OWNER_PORTFOLIO_ID}-holdings-v2`
    localStorage.getItem.mockImplementation((key) =>
      key === holdingsKey ? JSON.stringify(portfolioXHoldings) : null
    )

    let resolveCloud
    const cloudResponse = new Promise((resolve) => {
      resolveCloud = resolve
    })
    const readCloudBody = vi.fn().mockResolvedValue({
      holdings: cloudXHoldings,
      version: null,
    })
    global.fetch = vi.fn().mockImplementationOnce(() => cloudResponse)
    const saveVersionedHoldings = vi
      .spyOn(holdingsSync, 'saveVersionedHoldings')
      .mockResolvedValue({ status: 'saved' })

    const props = createBootstrapProps({
      readSyncAt: vi.fn().mockReturnValue(1_000_000),
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: portfolioXHoldings,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
    })
    let visibleHoldings = portfolioXHoldings
    props.bootRuntimeRef.current.getCurrentHoldings = () => visibleHoldings

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setReady).toHaveBeenCalledWith(true)
    })

    props.bootRuntimeRef.current.activePortfolioId = 'portfolio-y'
    visibleHoldings = portfolioYHoldings
    await act(async () => {
      resolveCloud({ ok: true, json: readCloudBody })
      await cloudResponse
    })
    await waitFor(() => {
      expect(readCloudBody).toHaveBeenCalledTimes(1)
    })

    expect.soft(saveVersionedHoldings).not.toHaveBeenCalled()
    expect
      .soft(
        localStorage.setItem.mock.calls.find(
          ([key, value]) =>
            String(key).startsWith(`holdings-pre-migration-${OWNER_PORTFOLIO_ID}-`) &&
            value === JSON.stringify(portfolioYHoldings)
        )
      )
      .toBeUndefined()
  })

  it('#5 sends an in-flight same-pid edit to arbitration and versioned save', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    const initialHoldings = [{ code: '2330', qty: 1, cost: 900 }]
    const editedHoldings = [{ code: '2330', qty: 7, cost: 905 }]
    const holdingsKey = `pf-${OWNER_PORTFOLIO_ID}-holdings-v2`
    const syncKey = `pf-${OWNER_PORTFOLIO_ID}-holdings-sync-v1`
    const syncMeta = createCleanHoldingsSyncMeta('cloud-v1', initialHoldings)
    localStorage.getItem.mockImplementation((key) => {
      if (key === holdingsKey) return JSON.stringify(initialHoldings)
      if (key === syncKey) return JSON.stringify(syncMeta)
      return null
    })

    let visibleHoldings = initialHoldings
    let resolveCloud
    const cloudResponse = new Promise((resolve) => {
      resolveCloud = resolve
    })
    global.fetch = vi.fn(() => cloudResponse)
    const arbitrateHoldingsBootstrap = vi.spyOn(holdingsSync, 'arbitrateHoldingsBootstrap')
    const saveVersionedHoldings = vi
      .spyOn(holdingsSync, 'saveVersionedHoldings')
      .mockResolvedValue({ status: 'saved' })

    const props = createBootstrapProps({
      readSyncAt: vi.fn().mockReturnValue(1_000_000),
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: initialHoldings,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      setHoldings: vi.fn((nextHoldings) => {
        visibleHoldings = nextHoldings
      }),
    })
    props.bootRuntimeRef.current.getCurrentHoldings = () => visibleHoldings

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setReady).toHaveBeenCalledWith(true)
    })

    visibleHoldings = editedHoldings
    resolveCloud({
      json: async () => ({ holdings: initialHoldings, version: 'cloud-v1' }),
    })

    await waitFor(() => {
      expect(saveVersionedHoldings).toHaveBeenCalledTimes(1)
    })

    expect(visibleHoldings).toEqual(editedHoldings)
    expect(props.setHoldings).not.toHaveBeenCalledWith(initialHoldings)
    expect(props.savePortfolioData).not.toHaveBeenCalledWith(
      OWNER_PORTFOLIO_ID,
      'holdings-v2',
      initialHoldings
    )
    expect(arbitrateHoldingsBootstrap).toHaveBeenCalledWith(
      expect.objectContaining({
        localHoldings: editedHoldings,
      })
    )
    expect(saveVersionedHoldings).toHaveBeenCalledWith(
      expect.objectContaining({
        portfolioId: OWNER_PORTFOLIO_ID,
        holdings: editedHoldings,
      })
    )
  })

  it('reloads snapshot after post-ready trade backfill before cloud holdings adoption', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000)

    const applyPortfolioSnapshot = vi.fn()
    const props = createBootstrapProps({
      bootRuntimeRef: {
        current: {
          activePortfolioId: OWNER_PORTFOLIO_ID,
          marketPriceQuotes: { 2330: { price: 950 } },
          applyPortfolioSnapshot,
          setPortfolios: vi.fn(),
          setActivePortfolioId: vi.fn(),
          setViewMode: vi.fn(),
          portfolioTransitionRef: {
            current: {
              isHydrating: false,
              fromPid: OWNER_PORTFOLIO_ID,
              toPid: OWNER_PORTFOLIO_ID,
            },
          },
        },
      },
      readSyncAt: vi.fn().mockReturnValue(1_000_000),
      applyTradeBackfillPatchesIfNeeded: vi.fn().mockResolvedValue(1),
      loadPortfolioSnapshot: vi
        .fn()
        .mockResolvedValueOnce({
          holdings: [{ code: '2330', qty: 1 }],
          tradeLog: [],
          analysisHistory: [],
          researchHistory: [],
          newsEvents: [],
          strategyBrain: null,
          dailyReport: null,
        })
        .mockResolvedValueOnce({
          holdings: [{ code: '2330', qty: 9 }],
          tradeLog: [{ id: 'patched-trade' }],
          analysisHistory: [],
          researchHistory: [],
          newsEvents: [],
          strategyBrain: null,
          dailyReport: null,
        }),
      setHoldingsSyncConflict: vi.fn(),
    })

    const holdingsKey = `pf-${OWNER_PORTFOLIO_ID}-holdings-v2`
    localStorage.getItem.mockImplementation((key) =>
      key === holdingsKey ? JSON.stringify([{ code: '2330', qty: 9 }]) : null
    )

    global.fetch = vi.fn(async (input, init) => {
      expect(String(input)).toBe('/api/brain')
      expect(JSON.parse(init.body)).toEqual({ action: 'load-holdings' })
      return { json: async () => ({ holdings: [{ code: '2330', qty: 9 }], version: 'cloud-v9' }) }
    })

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.loadPortfolioSnapshot).toHaveBeenCalledTimes(2)
    expect(applyPortfolioSnapshot).toHaveBeenCalledTimes(2)
    expect(props.setHoldingsSyncConflict).toHaveBeenCalledWith(null)
    expect(props.setHoldings).not.toHaveBeenCalled()
    expect(props.setReady.mock.invocationCallOrder[0]).toBeLessThan(
      props.applyTradeBackfillPatchesIfNeeded.mock.invocationCallOrder[0]
    )
  })

  it('cooldown branch adopts a legitimate empty cloud snapshot after a clean token advances', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    const localHoldings = [{ code: '2330', qty: 1, cost: 900 }]
    const syncKey = `pf-${OWNER_PORTFOLIO_ID}-holdings-sync-v1`
    const holdingsKey = `pf-${OWNER_PORTFOLIO_ID}-holdings-v2`
    const baseFingerprint = JSON.stringify([
      {
        code: '2330',
        name: null,
        qty: 1,
        cost: 900,
        type: null,
        alert: null,
        expire: null,
        targetPrice: null,
      },
    ])
    localStorage.getItem.mockImplementation((key) => {
      if (key === holdingsKey) return JSON.stringify(localHoldings)
      if (key === syncKey) {
        return JSON.stringify({
          schemaVersion: 1,
          baseVersion: 'cloud-v1',
          baseFingerprint,
          dirty: false,
          conflict: null,
        })
      }
      return null
    })

    const props = createBootstrapProps({
      readSyncAt: vi.fn().mockReturnValue(1_000_000),
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: localHoldings,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      normalizeHoldings: vi.fn((rows) => rows),
    })
    global.fetch = vi.fn(async () => ({
      json: async () => ({ holdings: [], version: 'cloud-v2' }),
    }))

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.savePortfolioData).toHaveBeenCalledWith(OWNER_PORTFOLIO_ID, 'holdings-v2', [])
    expect(props.setHoldings).toHaveBeenCalledWith([])
  })

  it('does not merge 503 hydrate bodies into local history, research, or events snapshots', async () => {
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: [{ code: '2330', qty: 1 }],
        analysisHistory: [{ id: 1, date: '2026-03-26' }],
        researchHistory: [{ timestamp: 1, title: 'local research' }],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
    })

    global.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      if (url === '/api/brain?action=brain') {
        return { ok: true, json: async () => ({ brain: null }) }
      }
      if (url === '/api/brain?action=history') {
        return {
          ok: false,
          status: 503,
          json: async () => ({ history: [{ id: 503, date: 'bad-history-from-error-body' }] }),
        }
      }
      if (url === '/api/research') {
        return {
          ok: false,
          status: 503,
          json: async () => ({ reports: [{ timestamp: 503, title: 'bad research body' }] }),
        }
      }

      const payload = JSON.parse(init.body)
      if (payload.action === 'load-events') {
        return {
          ok: false,
          status: 503,
          json: async () => ({ events: [{ id: 'bad-event-body', title: 'bad' }] }),
        }
      }
      if (payload.action === 'load-holdings') {
        return { ok: true, json: async () => ({ holdings: [] }) }
      }
      throw new Error(`unexpected fetch: ${url}`)
    })

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setNewsEvents).not.toHaveBeenCalled()
    expect(props.setAnalysisHistory).not.toHaveBeenCalled()
    expect(props.setResearchHistory).not.toHaveBeenCalled()
    expect(props.savePortfolioData).not.toHaveBeenCalledWith(
      OWNER_PORTFOLIO_ID,
      'news-events-v1',
      expect.anything()
    )
    expect(props.savePortfolioData).not.toHaveBeenCalledWith(
      OWNER_PORTFOLIO_ID,
      'analysis-history-v1',
      expect.anything()
    )
    expect(props.savePortfolioData).not.toHaveBeenCalledWith(
      OWNER_PORTFOLIO_ID,
      'research-history-v1',
      expect.anything()
    )
  })

  it('ignores malformed cloud payloads during full sync boot', async () => {
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: [{ code: '2330', qty: 1 }],
        analysisHistory: [{ id: 1, date: '2026-03-26' }],
        researchHistory: [{ timestamp: 1, title: 'old' }],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
    })

    global.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      if (url === '/api/brain?action=brain') {
        return { json: async () => ({ brain: null }) }
      }
      if (url === '/api/brain?action=history') {
        return { json: async () => ({ history: 'bad-history' }) }
      }
      if (url === '/api/research') {
        return { json: async () => ({ reports: { bad: true } }) }
      }

      const payload = JSON.parse(init.body)
      if (payload.action === 'load-events') {
        return { json: async () => ({ events: 'bad-events' }) }
      }
      if (payload.action === 'load-holdings') {
        return { json: async () => ({ holdings: { bad: true } }) }
      }
      throw new Error(`unexpected fetch: ${url}`)
    })

    renderHook(() => usePortfolioBootstrap(props))

    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setStrategyBrain).not.toHaveBeenCalled()
    expect(props.setNewsEvents).not.toHaveBeenCalled()
    expect(props.setHoldings).not.toHaveBeenCalled()
    expect(props.setAnalysisHistory).not.toHaveBeenCalled()
    expect(props.setDailyReport).not.toHaveBeenCalled()
    expect(props.setResearchHistory).not.toHaveBeenCalled()
    expect(props.savePortfolioData).not.toHaveBeenCalledWith(
      OWNER_PORTFOLIO_ID,
      'news-events-v1',
      expect.anything()
    )
    expect(props.savePortfolioData).not.toHaveBeenCalledWith(
      OWNER_PORTFOLIO_ID,
      'analysis-history-v1',
      expect.anything()
    )
    expect(props.savePortfolioData).not.toHaveBeenCalledWith(
      OWNER_PORTFOLIO_ID,
      'research-history-v1',
      expect.anything()
    )
    expect(props.writeSyncAt).toHaveBeenCalledWith('pf-cloud-sync-at', expect.any(Number))
  })
})

// PD-33: real bootstrap/owner/navigation/persistence; only network replies are held.
// Observe React's shared conflict state and pid-keyed metadata, not setter mocks.
describe('PD-33 bootstrap conflict ownership', () => {
  const localRows = [{ code: '2330', name: '台積電', qty: 2, cost: 500 }]
  const baseRows = [{ ...localRows[0], qty: 1 }]
  const cloudRows = [{ code: '2317', name: '鴻海', qty: 9, cost: 100 }]
  const bRows = [{ code: '2412', name: '中華電', qty: 3, cost: 120 }]
  const bConflict = {
    kind: 'concurrent',
    cloudVersion: 'B-cloud',
    cloudFingerprint: 'B-fingerprint',
    detectedAt: '2026-11-17T00:00:00.000Z',
  }
  const put = (key, value) => localStorage.setItem(key, JSON.stringify(value))
  const finished = () =>
    readClientDiagnostics().some((entry) => entry.context?.phase === 'run-finished')

  beforeEach(() => {
    vi.stubGlobal('localStorage', createReportStorage())
    sessionStorage.clear()
    setCrypto(webcrypto)
    window.__PORTFOLIO_BOOTSTRAP_RUN_COUNTER__ = 0
    put('pf-portfolios-v1', HARNESS_PORTFOLIOS)
    put('pf-active-portfolio-v1', 'me')
    put('pf-view-mode-v1', 'portfolio')
    put('pf-schema-version', 3)
    put('pf-me-holdings-v2', localRows)
    put('pf-b-1-holdings-v2', bRows)
    writeHoldingsSyncMeta('b-1', {
      ...createCleanHoldingsSyncMeta('B-base', bRows),
      dirty: true,
      conflict: bConflict,
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    setCrypto(webcrypto)
  })

  async function boot({ cached = false, cloud = cloudRows, holdLoad = true } = {}) {
    if (cached) localStorage.setItem('pf-cloud-sync-at', String(Date.now()))
    const load = deferred()
    const save = deferred()
    const requests = []
    let loads = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init = {}) => {
        const action = init.body ? JSON.parse(init.body).action : null
        requests.push(action || String(input))
        if (action === 'load-holdings') {
          loads += 1
          if (loads === 1 && holdLoad) return load.promise
          return jsonResponse({ holdings: cloud, version: loads === 1 ? 'A-base' : 'A-new' })
        }
        if (action === 'save-holdings') return save.promise
        if (action === 'load-events') return jsonResponse({ events: [] })
        if (String(input).includes('history')) return jsonResponse({ history: [] })
        if (String(input).includes('research')) return jsonResponse({ reports: [] })
        return jsonResponse({ brain: null, ok: true })
      })
    )
    const options = {}
    const hook = renderHook(() => useBackupImportBootHarness(options))
    await waitFor(() => expect(requests).toContain('load-holdings'))
    expect(hook.result.current.ready).toBe(true)
    expect(hook.result.current.owner.getSnapshot().activePortfolioId).toBe('me')
    return { ...hook, load, save, requests }
  }

  it.each([
    ['full', 'clear'],
    ['cached', 'clear'],
    ['full', 'write'],
    ['cached', 'write'],
  ])(
    '%s cloud read: upstream owner gate blocks stale %s before React rerenders',
    async (path, action) => {
      // Clean A would adopt cloud (clear); dirty A with a changed cloud version would conflict.
      writeHoldingsSyncMeta('me', {
        ...createCleanHoldingsSyncMeta('A-old', action === 'clear' ? localRows : baseRows),
        dirty: action === 'write',
      })
      const originalMeta = readHoldingsSyncMeta('me')
      const hook = await boot({ cached: path === 'cached' })
      await act(async () => {
        hook.result.current.setHoldingsSyncConflict(bConflict)
      })
      await act(async () => {
        const switching = hook.result.current.rt.loadPortfolio('b-1')
        expect(hook.result.current.owner.getSnapshot().activePortfolioId).toBe('b-1')
        expect(hook.result.current.bootRuntimeRef.current.activePortfolioId).toBe('me')
        hook.load.resolve(jsonResponse({ holdings: cloudRows, version: 'A-new' }))
        await switching
      })
      await waitFor(() => expect(finished()).toBe(true))
      expect(hook.result.current.activePortfolioId).toBe('b-1')
      expect(hook.result.current.holdingsSyncConflict).toEqual(bConflict)
      expect(readHoldingsSyncMeta('me')).toEqual(originalMeta)
      expect(readHoldingsSyncMeta('b-1').conflict).toEqual(bConflict)
      expect(hook.requests).not.toContain('save-holdings')
    }
  )

  it.each([
    ['full', 'saved', false],
    ['cached', 'conflict', false],
    ['full', 'saved', true],
    ['cached', 'conflict', true],
  ])(
    '%s auto-save %s preserves B conflict (navigation pending render: %s)',
    async (path, outcome, sameAct) => {
      writeHoldingsSyncMeta('me', {
        ...createCleanHoldingsSyncMeta('A-base', baseRows),
        dirty: true,
      })
      const hook = await boot({ cached: path === 'cached', cloud: baseRows, holdLoad: false })
      await waitFor(() => expect(hook.requests).toContain('save-holdings'))
      const release = () =>
        hook.save.resolve(
          outcome === 'saved'
            ? jsonResponse({ ok: true, version: 'A-saved' })
            : jsonResponse({ error: 'version-conflict' }, 409)
        )
      if (sameAct) {
        // Hold B's real encrypted read so its later persistence effect cannot hide a
        // stale A callback by restoring B's conflict after React renders the switch.
        await writeEncryptedPortfolioField({
          plainKey: 'pf-b-1-holdings-v2',
          userIdentity: 'b-1',
          value: bRows,
        })
        const crypto = createGatedCrypto()
        const bRead = crypto.hold('decrypt', 'pf-b-1-holdings-v2')
        setCrypto(crypto.crypto)
        await act(async () => {
          hook.result.current.setHoldingsSyncConflict(bConflict)
        })
        let switching
        await act(async () => {
          switching = hook.result.current.rt.loadPortfolio('b-1')
          expect(hook.result.current.owner.getSnapshot().activePortfolioId).toBe('b-1')
          expect(hook.result.current.bootRuntimeRef.current.activePortfolioId).toBe('me')
          release()
          await vi.waitFor(() => expect(finished()).toBe(true))
          expect(hook.result.current.bootRuntimeRef.current.activePortfolioId).toBe('me')
        })
        try {
          expect(hook.result.current.holdingsSyncConflict).toEqual(bConflict)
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
        })
      }
      await waitFor(() => expect(finished()).toBe(true))
      // Save still settles A's metadata; only its screen projection must be suppressed.
      expect(readHoldingsSyncMeta('me')).toMatchObject(
        outcome === 'saved'
          ? { baseVersion: 'A-saved', dirty: false, conflict: null }
          : { dirty: true, conflict: { kind: 'concurrent', cloudVersion: 'A-new' } }
      )
      expect(hook.result.current.activePortfolioId).toBe('b-1')
      expect(hook.result.current.holdingsSyncConflict).toEqual(bConflict)
      expect(readHoldingsSyncMeta('b-1').conflict).toEqual(bConflict)
    }
  )

  it.each(['stay', 'return'])(
    'auto-save still projects A metadata when current: %s',
    async (navigation) => {
      writeHoldingsSyncMeta('me', {
        ...createCleanHoldingsSyncMeta('A-base', baseRows),
        dirty: true,
      })
      const hook = await boot({ cloud: baseRows, holdLoad: false })
      await waitFor(() => expect(hook.requests).toContain('save-holdings'))
      if (navigation === 'return') {
        await act(async () => {
          await hook.result.current.rt.loadPortfolio('b-1')
        })
        await act(async () => {
          await hook.result.current.rt.loadPortfolio('me')
        })
      }
      await act(async () => {
        hook.save.resolve(jsonResponse({ error: 'version-conflict' }, 409))
      })
      await waitFor(() => expect(finished()).toBe(true))
      expect(hook.result.current.activePortfolioId).toBe('me')
      expect(hook.result.current.holdingsSyncConflict).toMatchObject({
        kind: 'concurrent',
        cloudVersion: 'A-new',
      })
      expect(readHoldingsSyncMeta('me').conflict).toEqual(hook.result.current.holdingsSyncConflict)
    }
  )

  it('keeps calendar events already on screen when cloud sync arrives after the calendar (empty cloud and 3 saved records)', async () => {
    const calendarEvent = {
      id: 'fomc-2027-01-27',
      date: '2027-01-27',
      eventDate: '2027-01-27',
      type: 'macro',
      source: 'auto-calendar',
      title: 'FOMC 利率決議',
      stocks: [],
      status: 'pending',
      pred: 'neutral',
    }
    const savedEvents = [
      { id: 'manual-1', date: '2026-12-28', source: 'manual', title: '自訂事件 1', stocks: [] },
      { id: 'manual-2', date: '2026-12-29', source: 'manual', title: '自訂事件 2', stocks: [] },
      { id: 'manual-3', date: '2026-12-30', source: 'manual', title: '自訂事件 3', stocks: [] },
    ]

    for (const cloudEvents of [[], savedEvents]) {
      let state = [calendarEvent]
      const props = createBootstrapProps({
        normalizeNewsEvents: vi.fn((rows) => rows),
        setNewsEvents: vi.fn((updater) => {
          state = typeof updater === 'function' ? updater(state) : updater
        }),
      })
      global.fetch = vi.fn(async (url, options = {}) => {
        const body = options?.body ? JSON.parse(options.body) : {}
        if (String(url).includes('/api/brain') && body.action === 'load-events') {
          return { ok: true, json: async () => ({ events: cloudEvents }) }
        }
        return { ok: true, json: async () => ({}) }
      })

      renderHook(() => usePortfolioBootstrap(props))
      await waitFor(() => {
        expect(props.setCloudSync).toHaveBeenCalledWith(true)
      })

      const expectedIds =
        cloudEvents.length === 0
          ? ['fomc-2027-01-27']
          : ['fomc-2027-01-27', 'manual-1', 'manual-2', 'manual-3']
      expect(state.map((e) => e.id).sort()).toEqual(expectedIds)
    }
  })

  it('passes preserveCalendarEvents: true on same-portfolio post-ready backfill reload', async () => {
    const applyPortfolioSnapshot = vi.fn()
    const props = createBootstrapProps({
      applyTradeBackfillPatchesIfNeeded: vi.fn().mockResolvedValue(2),
      bootRuntimeRef: {
        current: {
          activePortfolioId: OWNER_PORTFOLIO_ID,
          marketPriceQuotes: { 2330: { price: 950 } },
          applyPortfolioSnapshot,
          setPortfolios: vi.fn(),
          setActivePortfolioId: vi.fn(),
          setViewMode: vi.fn(),
          portfolioTransitionRef: {
            current: {
              isHydrating: false,
              fromPid: OWNER_PORTFOLIO_ID,
              toPid: OWNER_PORTFOLIO_ID,
            },
          },
        },
      },
    })
    global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }))

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(applyPortfolioSnapshot).toHaveBeenCalledTimes(2)
    })

    expect(applyPortfolioSnapshot.mock.calls[1][0]).toMatchObject({
      portfolioId: OWNER_PORTFOLIO_ID,
      preserveCalendarEvents: true,
    })
  })
})

describe('fresh browser holdings adoption (real arbitrateHoldingsBootstrap)', () => {
  const builtInRows = normalizeHoldings(getPortfolioFallback(OWNER_PORTFOLIO_ID, 'holdings-v2'), {})
  const userOneRow = [{ code: '2330', name: '台積電', qty: 1, cost: 900 }]
  const cloudTwoRows = [
    { code: '2317', name: '鴻海', qty: 2, cost: 150 },
    { code: '2454', name: '聯發科', qty: 1, cost: 1200 },
  ]
  const editedOneQtyRows = builtInRows.map((row, index) =>
    index === 0 ? { ...row, qty: typeof row.qty === 'number' ? row.qty + 1 : 1 } : row
  )
  const editedExtraRows = [...builtInRows, { code: '2308', name: '台達電', qty: 3, cost: 350 }]

  beforeEach(() => {
    vi.stubGlobal('localStorage', createReportStorage())
    window.__PORTFOLIO_BOOTSTRAP_RUN_COUNTER__ = 0
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function setupBrainFetch({ holdings, version, holdHoldingsPromise = null }) {
    const requests = []
    const saveBodies = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : {}
        const action = body.action || String(input)
        requests.push(action)
        if (action === 'load-holdings') {
          if (holdHoldingsPromise) await holdHoldingsPromise
          return jsonResponse({ holdings, version })
        }
        if (action === 'save-holdings') {
          saveBodies.push(body)
          return jsonResponse({ ok: true, version: 'saved-v1' })
        }
        if (action === 'load-events') return jsonResponse({ events: [] })
        if (String(input).includes('history')) return jsonResponse({ history: [] })
        if (String(input).includes('research')) return jsonResponse({ reports: [] })
        return jsonResponse({ brain: null, ok: true })
      })
    )
    return { requests, saveBodies }
  }

  it('adopts cloud holdings without conflict when browser had no stored holdings and backfill saved the built-in list', async () => {
    setupBrainFetch({ holdings: cloudTwoRows, version: 'v2' })
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: builtInRows,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      applyTradeBackfillPatchesIfNeeded: vi.fn(async () => {
        localStorage.setItem('pf-me-holdings-v2', JSON.stringify(builtInRows))
        return 0
      }),
      getCurrentHoldings: vi.fn(() => builtInRows),
    })

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setHoldings).toHaveBeenCalledWith(cloudTwoRows)
    expect(props.savePortfolioData).toHaveBeenCalledWith(
      OWNER_PORTFOLIO_ID,
      'holdings-v2',
      cloudTwoRows
    )
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(null)
  })

  it('adopts cloud holdings cleanly after a prior failed boot left dirty unreconciled built-in holdings', async () => {
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(builtInRows))
    writeHoldingsSyncMeta(OWNER_PORTFOLIO_ID, {
      schemaVersion: 1,
      baseVersion: null,
      baseFingerprint: null,
      dirty: true,
      conflict: null,
    })
    setupBrainFetch({ holdings: cloudTwoRows, version: 'v2' })
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: builtInRows,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      getCurrentHoldings: vi.fn(() => builtInRows),
    })

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setHoldings).toHaveBeenCalledWith(cloudTwoRows)
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(null)
  })

  it('adopts cloud holdings cleanly when stored built-in list carries a migration conflict meta', async () => {
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(builtInRows))
    const cloudFingerprint = holdingsSync.stableHashHoldingsForCloudSync(cloudTwoRows)
    writeHoldingsSyncMeta(OWNER_PORTFOLIO_ID, {
      schemaVersion: 1,
      baseVersion: 'v2',
      baseFingerprint: cloudFingerprint,
      dirty: true,
      conflict: {
        kind: 'migration',
        cloudVersion: 'v2',
        cloudFingerprint,
        detectedAt: '2026-12-23T12:00:00.000Z',
      },
    })
    setupBrainFetch({ holdings: cloudTwoRows, version: 'v2' })
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: builtInRows,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      getCurrentHoldings: vi.fn(() => builtInRows),
    })

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setHoldings).toHaveBeenCalledWith(cloudTwoRows)
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(null)
  })

  it('keeps local built-in holdings and saves when browser previously reconciled at v5, edited back to built-in, and cloud is still v5', async () => {
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(builtInRows))
    const cloudFingerprint = holdingsSync.stableHashHoldingsForCloudSync(cloudTwoRows)
    writeHoldingsSyncMeta(OWNER_PORTFOLIO_ID, {
      schemaVersion: 1,
      baseVersion: 'v5',
      baseFingerprint: cloudFingerprint,
      dirty: true,
      conflict: null,
    })
    const { requests, saveBodies } = setupBrainFetch({ holdings: cloudTwoRows, version: 'v5' })
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: builtInRows,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      getCurrentHoldings: vi.fn(() => builtInRows),
    })

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setHoldings).not.toHaveBeenCalledWith(cloudTwoRows)
    expect(requests).toContain('save-holdings')
    expect(saveBodies[0]?.expectedVersion).toBe('v5')
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(null)
  })

  it.each([null, 'v1'])(
    'preserves existing behavior when browser had no stored holdings and cloud is empty (version: %s)',
    async (version) => {
      const { requests } = setupBrainFetch({ holdings: [], version })
      const props = createBootstrapProps({
        loadPortfolioSnapshot: vi.fn().mockResolvedValue({
          holdings: builtInRows,
          analysisHistory: [],
          researchHistory: [],
          newsEvents: [],
          strategyBrain: null,
          dailyReport: null,
        }),
        applyTradeBackfillPatchesIfNeeded: vi.fn(async () => {
          localStorage.setItem('pf-me-holdings-v2', JSON.stringify(builtInRows))
          return 0
        }),
        getCurrentHoldings: vi.fn(() => builtInRows),
      })

      renderHook(() => usePortfolioBootstrap(props))
      await waitFor(() => {
        expect(props.setCloudSync).toHaveBeenCalledWith(true)
      })

      expect(props.setHoldings).not.toHaveBeenCalledWith([])
      if (version == null) {
        expect(requests).toContain('save-holdings')
        expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(null)
      } else {
        expect(requests).not.toContain('save-holdings')
        expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(
          expect.objectContaining({ kind: 'migration' })
        )
      }
    }
  )

  it('still raises a conflict when localStorage already had user holdings differing from cloud', async () => {
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(userOneRow))
    setupBrainFetch({ holdings: cloudTwoRows, version: 'v2' })
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: userOneRow,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      getCurrentHoldings: vi.fn(() => userOneRow),
    })

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setHoldings).not.toHaveBeenCalledWith(cloudTwoRows)
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'migration' })
    )
  })

  it('raises a conflict instead of overwriting when user changed a single holding qty on the built-in list', async () => {
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(editedOneQtyRows))
    setupBrainFetch({ holdings: cloudTwoRows, version: 'v2' })
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: editedOneQtyRows,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      getCurrentHoldings: vi.fn(() => editedOneQtyRows),
    })

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setHoldings).not.toHaveBeenCalledWith(cloudTwoRows)
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'migration' })
    )
  })

  it('does not overwrite a trade recorded while load-holdings is in flight on a fresh browser', async () => {
    const pendingHoldings = deferred()
    let currentRows = builtInRows
    setupBrainFetch({
      holdings: cloudTwoRows,
      version: 'v2',
      holdHoldingsPromise: pendingHoldings.promise,
    })
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: builtInRows,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      applyTradeBackfillPatchesIfNeeded: vi.fn(async () => {
        localStorage.setItem('pf-me-holdings-v2', JSON.stringify(builtInRows))
        return 0
      }),
      getCurrentHoldings: vi.fn(() => currentRows),
    })

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/brain',
        expect.objectContaining({ body: JSON.stringify({ action: 'load-holdings' }) })
      )
    })

    // User records a trade before load-holdings resolves.
    currentRows = editedExtraRows
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(editedExtraRows))
    pendingHoldings.resolve()

    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setHoldings).not.toHaveBeenCalledWith(cloudTwoRows)
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'migration' })
    )
  })

  it('keeps local built-in holdings and preserves a concurrent conflict banner on reopen', async () => {
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(builtInRows))
    const cloudFingerprint = holdingsSync.stableHashHoldingsForCloudSync(cloudTwoRows)
    writeHoldingsSyncMeta(OWNER_PORTFOLIO_ID, {
      schemaVersion: 1,
      baseVersion: 'v5',
      baseFingerprint: cloudFingerprint,
      dirty: true,
      conflict: {
        kind: 'concurrent',
        cloudVersion: 'v6',
        cloudFingerprint,
        detectedAt: '2026-12-24T00:30:00.000Z',
      },
    })
    setupBrainFetch({ holdings: cloudTwoRows, version: 'v6' })
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: builtInRows,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      getCurrentHoldings: vi.fn(() => builtInRows),
    })

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setHoldings).not.toHaveBeenCalledWith(cloudTwoRows)
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'concurrent' })
    )
  })

  it('adopts host 21 holdings with no banner and zero writes when an empty browser runs the real backfill', async () => {
    const hostRows = [
      ...builtInRows,
      { code: '9901', name: '測試甲', qty: 1000, cost: 100, price: 105 },
    ]
    const { requests } = setupBrainFetch({ holdings: hostRows, version: 'v2' })
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: builtInRows,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      applyTradeBackfillPatchesIfNeeded: () => applyTradeBackfillPatchesIfNeeded(),
      getCurrentHoldings: vi.fn(() => builtInRows),
    })

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setHoldings).toHaveBeenCalledWith(hostRows)
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(null)
    expect(requests).not.toContain('save-holdings')
  })

  it('shows built-in fallback without writing to an empty host when browser has no stored holdings and real backfill runs', async () => {
    const { requests } = setupBrainFetch({ holdings: [], version: null })
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: builtInRows,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      applyTradeBackfillPatchesIfNeeded: () => applyTradeBackfillPatchesIfNeeded(),
      getCurrentHoldings: vi.fn(() => builtInRows),
    })

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setHoldings).not.toHaveBeenCalledWith([])
    expect(requests).not.toContain('save-holdings')
    expect(localStorage.getItem('pf-me-holdings-v2')).toBeNull()
  })

  it('F3 Wave 2 #7: caches host holdings on boot conflict so subsequent edits recompute a complete diff', async () => {
    const syntheticLocal = [{ code: '9901', name: '測試甲', qty: 1000, cost: 100 }]
    const syntheticEdited = [
      ...syntheticLocal,
      { code: '9902', name: '測試乙', qty: 500, cost: 80 },
    ]
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(syntheticLocal))
    const cloudFingerprint = holdingsSync.stableHashHoldingsForCloudSync(cloudTwoRows)
    writeHoldingsSyncMeta(OWNER_PORTFOLIO_ID, {
      schemaVersion: 1,
      baseVersion: 'v5',
      baseFingerprint: cloudFingerprint,
      dirty: true,
      conflict: {
        kind: 'concurrent',
        cloudVersion: 'v6',
        cloudFingerprint,
        detectedAt: '2026-12-24T00:30:00.000Z',
      },
    })
    setupBrainFetch({ holdings: cloudTwoRows, version: 'v6' })
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: syntheticLocal,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      getCurrentHoldings: vi.fn(() => syntheticLocal),
    })

    try {
      renderHook(() => usePortfolioBootstrap(props))
      await waitFor(() => {
        expect(props.setCloudSync).toHaveBeenCalledWith(true)
      })
      const afterEdit = holdingsSync.markHoldingsSyncDirty(OWNER_PORTFOLIO_ID, syntheticEdited)
      expect(afterEdit.conflict?.diffIncomplete).not.toBe(true)
      expect(afterEdit.conflict?.diff?.localOnly?.map((row) => row.code)).toEqual(['9901', '9902'])
      expect(afterEdit.conflict?.diff?.cloudOnly?.map((row) => row.code)).toEqual(['2317', '2454'])
      expect(afterEdit.conflict?.cloudCount).toBe(cloudTwoRows.length)
    } finally {
      holdingsSync.clearConflictCloudHoldings(OWNER_PORTFOLIO_ID)
    }
  })

  it('PD-91: syncs portfolio-lists on boot when same holdings + changed version + unsaved trade batch, raising same-holdings-trades conflict', async () => {
    const localRows = [{ code: '2330', name: '台積電', qty: 1500, cost: 900, type: '股票' }]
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
    writeHoldingsSyncMeta(OWNER_PORTFOLIO_ID, {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: holdingsSync.stableHashHoldingsForCloudSync([
        { code: '2330', name: '台積電', qty: 2000, cost: 900, type: '股票' },
      ]),
      dirty: true,
      conflict: null,
      unsavedTradeBatches: [localTrade.loggedAt],
    })

    const listsCalls = []
    global.fetch = vi.fn(async (url, init) => {
      const target = String(url)
      if (target.includes('/api/portfolio-lists')) {
        listsCalls.push(target)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            lists: {
              schemaVersion: 1,
              watchlist: [],
              watchlistDeleted: {},
              tradeLog: [remoteTrade, localTrade],
              theses: [],
            },
          }),
        }
      }
      if (target.includes('/api/brain')) {
        const body = init?.body ? JSON.parse(init.body) : {}
        if (body.action === 'load-holdings') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              holdings: localRows,
              version: 'v2',
              tradeReceipts: [
                {
                  batches: [remoteTrade.loggedAt],
                  version: 'v2',
                  savedAt: '2026-12-30T02:05:01.000Z',
                },
              ],
            }),
          }
        }
        return { ok: true, status: 200, json: async () => ({ events: [], history: [] }) }
      }
      return { ok: true, status: 200, json: async () => ({ reports: [] }) }
    })

    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: localRows,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      getCurrentHoldings: vi.fn(() => localRows),
    })

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(listsCalls.length).toBeGreaterThanOrEqual(1)
    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'same-holdings-trades',
        localTrades: [expect.objectContaining({ code: '2330', qty: 500, action: '賣出' })],
        remoteTrades: [expect.objectContaining({ code: '2330', qty: 500, action: '賣出' })],
      })
    )
    expect(readHoldingsSyncMeta(OWNER_PORTFOLIO_ID)?.conflict?.kind).toBe('same-holdings-trades')
  })

  it('PD-91: stays quietly clean on boot when lists sync succeeds with no remote trades', async () => {
    const localRows = [{ code: '2330', name: '台積電', qty: 1500, cost: 900, type: '股票' }]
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
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(localRows))
    localStorage.setItem('pf-me-log-v2', JSON.stringify([localTrade]))
    writeHoldingsSyncMeta(OWNER_PORTFOLIO_ID, {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: holdingsSync.stableHashHoldingsForCloudSync([
        { code: '2330', name: '台積電', qty: 2000, cost: 900, type: '股票' },
      ]),
      dirty: true,
      conflict: null,
      unsavedTradeBatches: [localTrade.loggedAt],
    })

    global.fetch = vi.fn(async (url, init) => {
      const target = String(url)
      if (target.includes('/api/portfolio-lists')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            lists: {
              schemaVersion: 1,
              watchlist: [],
              watchlistDeleted: {},
              tradeLog: [localTrade],
              theses: [],
            },
          }),
        }
      }
      if (target.includes('/api/brain')) {
        const body = init?.body ? JSON.parse(init.body) : {}
        if (body.action === 'load-holdings') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              holdings: localRows,
              version: 'v2',
              tradeReceipts: [
                {
                  batches: [localTrade.loggedAt],
                  version: 'v2',
                  savedAt: '2026-12-30T02:00:01.000Z',
                },
              ],
            }),
          }
        }
        return { ok: true, status: 200, json: async () => ({ events: [], history: [] }) }
      }
      return { ok: true, status: 200, json: async () => ({ reports: [] }) }
    })

    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: localRows,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      getCurrentHoldings: vi.fn(() => localRows),
    })

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(null)
    expect(readHoldingsSyncMeta(OWNER_PORTFOLIO_ID)).toMatchObject({
      baseVersion: 'v2',
      dirty: false,
      conflict: null,
    })
  })

  it('PD-91: projects existing same-holdings-trades conflict on reload without clearing it', async () => {
    const localRows = [{ code: '2330', name: '台積電', qty: 1500, cost: 900, type: '股票' }]
    const fingerprint = holdingsSync.stableHashHoldingsForCloudSync(localRows)
    localStorage.setItem('pf-me-holdings-v2', JSON.stringify(localRows))
    writeHoldingsSyncMeta(OWNER_PORTFOLIO_ID, {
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
        remoteTrades: [
          { date: '2026/12/30', code: '2330', name: '台積電', action: '賣出', qty: 500 },
        ],
      },
      unsavedTradeBatches: ['2026-12-30T02:00:00.000Z'],
    })
    setupBrainFetch({ holdings: localRows, version: 'v2' })
    const props = createBootstrapProps({
      loadPortfolioSnapshot: vi.fn().mockResolvedValue({
        holdings: localRows,
        analysisHistory: [],
        researchHistory: [],
        newsEvents: [],
        strategyBrain: null,
        dailyReport: null,
      }),
      getCurrentHoldings: vi.fn(() => localRows),
    })

    renderHook(() => usePortfolioBootstrap(props))
    await waitFor(() => {
      expect(props.setCloudSync).toHaveBeenCalledWith(true)
    })

    expect(props.setHoldingsSyncConflict).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'same-holdings-trades' })
    )
    expect(readHoldingsSyncMeta(OWNER_PORTFOLIO_ID)?.conflict?.kind).toBe('same-holdings-trades')
  })
})
