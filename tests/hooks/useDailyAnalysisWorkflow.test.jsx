import { useDailyReportState } from '../../src/hooks/useDailyReportState.js'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import { savePortfolioData, loadPortfolioData } from '../../src/lib/portfolioUtils.js'
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mergeDailyQuoteIntoHolding,
  useDailyAnalysisWorkflow,
} from '../../src/hooks/useDailyAnalysisWorkflow.js'
import { ANALYZE_EMPTY_TEXT_MESSAGE } from '../../src/lib/analyzeRequest.js'
import { FINMIND_PROMPT_DATASET_KEYS } from '../../src/lib/finmindPromptRuntime.js'
import { getDailyPromptNewsKey } from '../../src/lib/dailyPromptEventSelector.js'
import { inferAnalysisStatus } from '../../src/lib/analysisStatus.js'
import { DAILY_REPORT_USABLE_TIER, getReportUsableTier } from '../../src/lib/dailyReportContract.js'
import { normalizeDailyReportEntry } from '../../src/lib/reportUtils.js'
import {
  AI_NOT_CONFIGURED_CODE,
  AI_NOT_CONFIGURED_MESSAGE,
} from '../../src/lib/safeErrorMessage.js'
import {
  isSemanticFailure,
  requestStockSignalsBatchWithRetry,
  requestStockSignalsBatchWithSplitFallback,
} from '../../src/lib/stockSignalBatchRunner.js'

function createMinimalDailyWorkflowOptions(overrides = {}) {
  return {
    analyzing: false,
    setAnalyzing: vi.fn(),
    setAnalyzeStep: vi.fn(),
    holdings: [
      {
        code: '2330',
        name: '台積電',
        cost: 900,
        qty: 1,
        price: 905,
        pnl: 5,
        pct: 0.56,
        value: 905,
      },
    ],
    losers: [],
    newsEvents: [],
    defaultNewsEvents: [],
    analysisHistory: [],
    strategyBrain: { rules: [], candidateRules: [], lessons: [], commonMistakes: [], stats: {} },
    portfolioNotes: {},
    reversalConditions: {},
    reportRefreshMeta: {},
    todayRefreshKey: '2026-04-02',
    dossierByCode: new Map([
      [
        '2330',
        {
          code: '2330',
          name: '台積電',
          position: {
            qty: 1,
            cost: 900,
            price: 905,
            pnl: 5,
            pct: 0.56,
            value: 905,
            type: 'stock',
          },
          finmind: null,
        },
      ],
    ]),
    fetchStockDossierData: vi.fn(async () => ({})),
    getMarketQuotesForCodes: async () => ({
      2330: {
        price: 905,
        yesterday: 900,
        change: 5,
        changePct: 0.56,
        asOf: '2026-04-02',
        fetchedAt: '2026-04-02T13:40:00+08:00',
      },
    }),
    resolveHoldingPrice: (holding) => holding.price,
    getHoldingUnrealizedPnl: (holding) => holding.pnl,
    getHoldingReturnPct: (holding) => holding.pct,
    buildDailyHoldingDossierContext: () => 'empty-response-test',
    formatPortfolioNotesContext: () => '筆記',
    formatBrainChecklistsForPrompt: () => '無',
    formatBrainRulesForValidationPrompt: () => '無',
    normalizeStrategyBrain: (value) =>
      value || { rules: [], candidateRules: [], lessons: [], commonMistakes: [], stats: {} },
    createEmptyBrainAudit: () => ({ validatedRules: [], staleRules: [], invalidatedRules: [] }),
    ensureBrainAuditCoverage: (brainAudit) => brainAudit,
    enforceTaiwanHardGatesOnBrainAudit: (brainAudit) => brainAudit,
    mergeBrainWithAuditLifecycle: (rawBrain) => rawBrain,
    appendBrainValidationCases: (prev) => prev,
    normalizeHoldings: (rows) => rows,
    isClosedEvent: () => false,
    toSlashDate: () => '2026/04/02',
    setDailyReport: vi.fn(),
    setAnalysisHistory: vi.fn(),
    setStrategyBrain: vi.fn(),
    setBrainValidation: vi.fn(),
    setHoldings: vi.fn(),
    setLastUpdate: vi.fn(),
    setSaved: vi.fn(),
    refreshAnalystReportsRef: { current: vi.fn(async () => false) },
    ...overrides,
  }
}

function stubDailyAnalysisFetch(text = '## 今日總結\n資料確認測試。') {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({
      json: async () => ({}),
    })
    .mockResolvedValueOnce({
      json: async () => ({
        content: [{ text: '[]' }],
      }),
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        content: [{ text }],
      }),
    })

  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function installLocalStorage(seed = {}) {
  const storage = new Map(Object.entries(seed))
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key) => (storage.has(key) ? storage.get(key) : null)),
    setItem: vi.fn((key, value) => storage.set(key, value)),
    removeItem: vi.fn((key) => storage.delete(key)),
    key: vi.fn((index) => Array.from(storage.keys())[index] || null),
    get length() {
      return storage.size
    },
  })
  return storage
}

function createTodayPreliminaryReport(overrides = {}) {
  return {
    id: 101,
    date: '2026/04/11',
    time: '14:02',
    totalTodayPnl: 18,
    changes: [{ code: '2330', name: '台積電', price: 950, totalPnl: 50, totalPct: 5 }],
    analysisStage: 't0-preliminary',
    analysisStageLabel: '收盤快版',
    analysisVersion: 1,
    finmindConfirmation: {
      expectedMarketDate: '2026-04-11',
      status: 'preliminary',
      pendingCodes: ['2330'],
      coverage: [
        {
          code: '2330',
          datasets: {
            institutional: { status: 'confirmed', latestDate: '2026-04-11' },
            valuation: { status: 'confirmed', latestDate: '2026-04-11' },
            margin: {
              status: 'waiting_for_publish',
              latestDate: null,
              publishCutoffTpe: '2026-04-11T21:00:00+08:00',
            },
            shareholding: { status: 'confirmed', latestDate: '2026-04-11' },
          },
        },
      ],
    },
    ...overrides,
  }
}

async function flushAsyncEffects(rounds = 30) {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve()
  }
}

function createDeferred() {
  let resolve = () => {}
  let reject = () => {}
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function buildAnalysisResponse({
  text = '完成分析。',
  withBrainUpdate = true,
  withStockSignals = true,
}) {
  const jsonSections = []
  if (withBrainUpdate) {
    jsonSections.push(`## 🧬 BRAIN_UPDATE
\`\`\`json
{"validatedRules":[],"staleRules":[],"invalidatedRules":[],"rules":[],"candidateRules":[],"checklists":{"preEntry":[],"preAdd":[],"preExit":[]},"lessons":[],"commonMistakes":[],"stats":{"hitRate":"0/0","totalAnalyses":0},"lastUpdate":"2026/05/29"}
\`\`\``)
  }
  if (withStockSignals) {
    jsonSections.push(`## 📈 STOCK_SIGNALS
\`\`\`json
{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2330","name":"台積電","signal":"穩 · 按計畫檢查","verdict":"按計畫。"}]}
\`\`\``)
  }

  return `## 今日總結\n${text}\n\n${jsonSections.join('\n\n')}`.trim()
}

function buildFallbackBrainResponse(overrides = {}) {
  return JSON.stringify({
    validatedRules: [],
    staleRules: [],
    invalidatedRules: [],
    rules: [],
    candidateRules: [],
    checklists: { preEntry: [], preAdd: [], preExit: [] },
    lessons: [],
    commonMistakes: [],
    stats: { hitRate: '0/0', totalAnalyses: 0 },
    lastUpdate: '2026/05/29',
    ...overrides,
  })
}

function stubFailedAnalyzeFetch() {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({
      json: async () => ({}),
    })
    .mockResolvedValueOnce({
      json: async () => ({
        content: [{ text: '[]' }],
      }),
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        content: [],
      }),
    })

  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('hooks/useDailyAnalysisWorkflow.js', () => {
  it('#1356 genuine generated report gets local provenance, persists and reloads', async () => {
    installLocalStorage()
    vi.stubGlobal('crypto', {})
    vi.stubGlobal('location', { hostname: 'localhost' })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => ({
        ok: true,
        status: 200,
        json: async () =>
          String(input).includes('/api/analyze')
            ? { content: [{ text: buildAnalysisResponse({ text: 'generated witness report' }) }] }
            : {},
      }))
    )
    const identity = { current: 'me' }
    const { result } = renderHook(() => {
      const report = useDailyReportState(identity)
      const workflow = useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          getMarketQuotesForCodes: async () => ({
            2330: { price: 905, yesterday: 900, change: 5, changePct: 0.56 },
          }),
          activePortfolioId: 'me',
          activePortfolioIdRef: identity,
          setDailyReport: report.setLocalDailyReport,
        })
      )
      usePortfolioPersistence({
        ...report,
        activePortfolioId: 'me',
        canPersistPortfolioData: true,
        canUseCloud: false,
        tab: 'holdings',
        holdings: null,
        holdingDossiers: [],
        marketPriceCache: { prices: {} },
        cloudSyncStateRef: { current: { enabled: false } },
        cloudSaveTimersRef: { current: {} },
        savePortfolioData,
        readSyncAt: () => 0,
        writeSyncAt: vi.fn(),
        setHoldingDossiers: vi.fn(),
        buildHoldingDossiers: () => [],
        normalizeHoldingDossiers: (v) => v,
        applyMarketQuotesToHoldings: (v) => v,
      })
      return { workflow, report }
    })
    await act(async () => {
      await result.current.workflow.runDailyAnalysis({ triggerSource: 'manual' })
    })
    expect(result.current.report.dailyReportWrite.source).toBe('local')
    expect(result.current.report.dailyReportWrite.portfolioId).toBe('me')
    const reloaded = await loadPortfolioData('me', 'daily-report-v1', null)
    expect(reloaded.id).toBe(result.current.report.dailyReport.id)
    expect(reloaded.aiInsight).toContain('generated witness report')
    expect(await loadPortfolioData('b', 'daily-report-v1', null)).toBeNull()
  })

  it('writes null cost-derived metrics before downstream holding normalization', () => {
    const updated = mergeDailyQuoteIntoHolding(
      { code: '2330', qty: 2, cost: null, price: 90, pnl: 0, pct: 0 },
      { price: 100 },
      () => 90
    )

    expect(updated).toMatchObject({
      code: '2330',
      price: 100,
      value: 200,
      pnl: null,
      pct: null,
    })
  })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-04-02T14:00:00+08:00'))
  })

  afterEach(() => {
    vi.useRealTimers()
    if (typeof vi.unstubAllEnvs === 'function') vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('bounds a hanging market-index fetch and completes in a recoverable state by the fixed deadline', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('location', { hostname: 'localhost' })

    let indexSignal = null
    let analyzeCallCount = 0
    const fetchMock = vi.fn((input, init = {}) => {
      const url = String(input)
      if (url.includes('/api/twse')) {
        indexSignal = init.signal || null
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener?.(
            'abort',
            () =>
              reject(
                init.signal.reason ||
                  new DOMException('Market index deadline reached', 'AbortError')
              ),
            { once: true }
          )
        })
      }
      if (url.includes('/api/analyze')) {
        analyzeCallCount += 1
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            content: [
              {
                text:
                  analyzeCallCount === 1
                    ? buildAnalysisResponse({
                        text: '大盤指數逾時，仍以持股資料完成可恢復分析。',
                      })
                    : buildFallbackBrainResponse(),
              },
            ],
          }),
        })
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`))
    })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          setDailyReport,
          getMarketQuotesForCodes: async () => ({
            2330: { price: 905, yesterday: 900, change: 5, changePct: 0.56 },
          }),
        })
      )
    )

    let settled = false
    let runError = null
    act(() => {
      void result.current.runDailyAnalysis({ triggerSource: 'manual' }).then(
        () => {
          settled = true
        },
        (error) => {
          runError = error
          settled = true
        }
      )
    })

    await act(async () => {
      await flushAsyncEffects()
    })
    expect(settled).toBe(false)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
      await flushAsyncEffects(80)
    })

    expect(runError).toBeNull()
    expect(settled).toBe(true)
    expect(indexSignal).toBeInstanceOf(AbortSignal)
    expect(indexSignal.aborted).toBe(true)
    const finalReport = setDailyReport.mock.calls
      .map(([value]) => value)
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport).toMatchObject({
      analysisStatus: 'succeeded',
      aiError: null,
      retryable: false,
      analysisTrace: {
        steps: {
          indexFetch: expect.objectContaining({
            status: 'timeout-recoverable',
            timeoutMs: 8_000,
          }),
        },
      },
    })
  })

  it('retries AI batch up to 3 times on 5xx', async () => {
    const requestAnalyze = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('server down'), { status: 503 }))
      .mockRejectedValueOnce(Object.assign(new Error('server down'), { status: 503 }))
      .mockRejectedValueOnce(Object.assign(new Error('server down'), { status: 503 }))
      .mockResolvedValueOnce({
        rawText: '{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2330","signal":"穩 · 按計畫檢查"}]}',
      })
    const sleepFn = vi.fn(async () => {})

    const result = await requestStockSignalsBatchWithRetry({
      batchTargets: [{ code: '2330', name: '台積電' }],
      requestAnalyze,
      sleepFn,
      logger: { warn: vi.fn() },
    })

    expect(requestAnalyze).toHaveBeenCalledTimes(4)
    expect(sleepFn).toHaveBeenNthCalledWith(1, 200)
    expect(sleepFn).toHaveBeenNthCalledWith(2, 1000)
    expect(sleepFn).toHaveBeenNthCalledWith(3, 5000)
    expect(result.result.rows[0]).toMatchObject({
      code: '2330',
      signal: '穩 · 按計畫檢查',
    })
  })

  it('does not retry on 4xx auth error', async () => {
    const requestAnalyze = vi.fn().mockRejectedValue(
      Object.assign(new Error('Missing or invalid auth claim'), {
        status: 401,
        code: 'missing_auth_claim',
      })
    )
    const sleepFn = vi.fn(async () => {})

    const result = await requestStockSignalsBatchWithRetry({
      batchTargets: [{ code: '2330', name: '台積電' }],
      requestAnalyze,
      sleepFn,
      logger: { warn: vi.fn() },
    })

    expect(requestAnalyze).toHaveBeenCalledTimes(1)
    expect(sleepFn).not.toHaveBeenCalled()
    expect(result.result.rows[0]).toMatchObject({
      code: '2330',
      signalStatus: 'ai-batch-failed',
      aiStatus: 'ai-batch-failed',
    })
    expect(result.reason).toBe('http-401')
  })

  it('falls back to per-batch sub-split when first batch fails', async () => {
    const targets = Array.from({ length: 8 }, (_, index) => ({
      code: String(2300 + index),
      name: `測試股${index + 1}`,
    }))
    const subBatchResponse = (codes) => ({
      rawText: JSON.stringify({
        schemaVersion: 1,
        STOCK_SIGNALS: codes.map((code) => ({ code, signal: '穩 · 按計畫檢查' })),
      }),
    })
    const requestAnalyze = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('server down'), { status: 503 }))
      .mockRejectedValueOnce(Object.assign(new Error('server down'), { status: 503 }))
      .mockRejectedValueOnce(Object.assign(new Error('server down'), { status: 503 }))
      .mockRejectedValueOnce(Object.assign(new Error('server down'), { status: 503 }))
      .mockResolvedValueOnce(subBatchResponse(targets.slice(0, 4).map((target) => target.code)))
      .mockResolvedValueOnce(subBatchResponse(targets.slice(4).map((target) => target.code)))

    const result = await requestStockSignalsBatchWithSplitFallback({
      batchTargets: targets,
      batchIndex: 0,
      requestAnalyze,
      sleepFn: vi.fn(async () => {}),
      logger: { warn: vi.fn() },
    })

    expect(requestAnalyze).toHaveBeenCalledTimes(6)
    expect(result.result.rows).toHaveLength(8)
    expect(result.result.meta.validCount).toBe(8)
    expect(result.traces.some((trace) => trace.splitFromBatchIndex === 0)).toBe(true)
    expect(
      result.traces
        .filter((trace) => trace.splitFromBatchIndex === 0 && trace.attempt === 1)
        .map((trace) => trace.targetCodes)
    ).toEqual([
      ['2300', '2301', '2302', '2303'],
      ['2304', '2305', '2306', '2307'],
    ])
  })

  it('marks supplemental STOCK_SIGNALS batch partial failures as partial-success', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })
    const holdings = Array.from({ length: 21 }, (_, index) => {
      const code = String(2300 + index)
      return {
        code,
        name: `測試股${index + 1}`,
        cost: 100,
        qty: 10,
        price: 100 + index,
        pnl: index,
        pct: index / 10,
        value: (100 + index) * 10,
      }
    })
    const dossierByCode = new Map(
      holdings.map((holding) => [
        holding.code,
        { code: holding.code, name: holding.name, position: holding, finmind: {} },
      ])
    )
    const firstBatchCodes = holdings.slice(0, 20).map((holding) => holding.code)
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [{ text: '## 今日總結\n主報告未含 STOCK_SIGNALS。' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: JSON.stringify({
                schemaVersion: 1,
                STOCK_SIGNALS: firstBatchCodes.map((code) => ({
                  code,
                  signal: '穩 · 按計畫檢查',
                  verdict: '先按計畫檢查。',
                })),
              }),
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        clone() {
          return { text: async () => JSON.stringify({ detail: 'Missing auth' }) }
        },
        json: async () => ({ code: 'missing_auth_claim', detail: 'Missing auth' }),
      })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          holdings,
          dossierByCode,
          fetchStockDossierData: vi.fn(async () => ({})),
          setDailyReport,
          getMarketQuotesForCodes: async () =>
            Object.fromEntries(
              holdings.map((holding) => [
                holding.code,
                {
                  price: holding.price,
                  yesterday: holding.price - 1,
                  change: 1,
                  changePct: 1,
                },
              ])
            ),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'auto-confirm' })
    })

    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport.stockSignalMeta).toMatchObject({
      status: 'partial-success',
      validCount: 20,
      missingCount: 1,
      failedCodes: ['2320'],
    })
    expect(finalReport.analysisStatus).toBe('partial')
  })

  it('runs stock-signal repair batches after main AI timeout and saves a partial report', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })
    const holdings = Array.from({ length: 20 }, (_, index) => {
      const code = String(2300 + index)
      return {
        code,
        name: `測試股${index + 1}`,
        cost: 100,
        qty: 10,
        price: 100 + index,
        pnl: index,
        pct: index / 10,
        value: (100 + index) * 10,
      }
    })
    const dossierByCode = new Map(
      holdings.map((holding) => [
        holding.code,
        { code: holding.code, name: holding.name, position: holding, finmind: {} },
      ])
    )
    const batchText = JSON.stringify({
      schemaVersion: 1,
      STOCK_SIGNALS: holdings.map((holding) => ({
        code: holding.code,
        name: holding.name,
        signal: '穩 · 按計畫檢查',
        coverageStatus: 'ok',
        verdict: '主分析逾時後仍補齊個股訊號。',
        evidenceBullets: [],
        tags: [],
        missingData: [],
      })),
    })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 504,
        clone() {
          return { text: async () => JSON.stringify({ detail: 'Analyze request timed out' }) }
        },
        json: async () => ({ detail: 'Analyze request timed out' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [{ text: batchText }],
        }),
      })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const setAnalysisHistory = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          holdings,
          dossierByCode,
          setDailyReport,
          setAnalysisHistory,
          getMarketQuotesForCodes: async () =>
            Object.fromEntries(
              holdings.map((holding) => [
                holding.code,
                {
                  price: holding.price,
                  yesterday: holding.price - 1,
                  change: 1,
                  changePct: 1,
                },
              ])
            ),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport).toMatchObject({
      analysisStatus: 'partial',
      aiInsight: null,
      stockSignalMeta: {
        source: 'ai-stock-signals-batched',
        targetCount: 20,
        validCount: 20,
        missingCount: 0,
      },
    })
    expect(finalReport.aiError.message).toContain('AI 分析逾時')
    expect(finalReport.stockSignalBatchTraces).toHaveLength(1)
    expect(finalReport.analysisTrace.main).toMatchObject({
      mode: 'primary',
      endpointClass: 'sync',
      errorClass: 'timeout',
      rawSafeLength: 0,
    })
    expect(finalReport.analysisTrace.batches[0]).toMatchObject({
      mode: 'repair-batch',
      endpointClass: 'sync',
      batchIndex: 0,
      attempt: 1,
      targetCodes: holdings.map((holding) => holding.code),
      errorClass: null,
      rawSafeLength: batchText.length,
    })
    expect(finalReport.analysisTrace.steps.aiSignalsRepair).toMatchObject({
      triggered: true,
      missingTargets: 20,
      batches: [expect.objectContaining({ size: 20, succeeded: true })],
    })
    expect(setAnalysisHistory.mock.calls.at(-1)?.[0]([])[0]._diagnosticOnly).toBeUndefined()
  })

  it('keeps the report failed after main AI timeout when repair batches produce zero valid signals', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })
    const holdings = Array.from({ length: 20 }, (_, index) => {
      const code = String(2400 + index)
      return {
        code,
        name: `失敗股${index + 1}`,
        cost: 100,
        qty: 10,
        price: 100 + index,
        pnl: -index,
        pct: -index / 10,
        value: (100 + index) * 10,
      }
    })
    const dossierByCode = new Map(
      holdings.map((holding) => [
        holding.code,
        { code: holding.code, name: holding.name, position: holding, finmind: {} },
      ])
    )
    const malformedBatchText = '{"STOCK_SIGNALS": '
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 504,
        clone() {
          return { text: async () => JSON.stringify({ detail: 'Analyze request timed out' }) }
        },
        json: async () => ({ detail: 'Analyze request timed out' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [{ text: malformedBatchText }],
        }),
      })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    let analysisHistoryState = []
    const setAnalysisHistory = vi.fn((updater) => {
      analysisHistoryState = typeof updater === 'function' ? updater(analysisHistoryState) : updater
      return analysisHistoryState
    })
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          holdings,
          dossierByCode,
          setDailyReport,
          setAnalysisHistory,
          getMarketQuotesForCodes: async () =>
            Object.fromEntries(
              holdings.map((holding) => [
                holding.code,
                {
                  price: holding.price,
                  yesterday: holding.price + 1,
                  change: -1,
                  changePct: -1,
                },
              ])
            ),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport).toMatchObject({
      analysisStatus: 'failed',
      aiInsight: null,
      stockSignalMeta: {
        source: 'ai-batch-failed',
        status: 'ai-batch-failed',
        targetCount: 20,
        validCount: 0,
        missingCount: 20,
      },
    })
    expect(finalReport.aiError.message).toContain('AI 分析逾時')
    expect(finalReport.stockSignalBatchTraces.length).toBeGreaterThan(0)
    expect(finalReport.stockSignalBatchTraces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          attempt: 1,
          errorClass: 'parse',
          targetCodes: holdings.map((holding) => holding.code),
          rawSafeLength: malformedBatchText.length,
        }),
      ])
    )
    expect(finalReport.analysisTrace.main).toMatchObject({
      mode: 'primary',
      endpointClass: 'sync',
      errorClass: 'timeout',
      rawSafeLength: 0,
    })
    expect(finalReport.analysisTrace.batches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          mode: 'repair-batch',
          endpointClass: 'sync',
          attempt: 1,
          targetCodes: holdings.map((holding) => holding.code),
          errorClass: 'parse',
          rawSafeLength: malformedBatchText.length,
        }),
      ])
    )
    expect(finalReport.analysisTrace.steps.aiSignalsRepair).toMatchObject({
      triggered: true,
      missingTargets: 20,
      batches: [expect.objectContaining({ size: 20, succeeded: false })],
    })
    expect(analysisHistoryState[0]).toMatchObject({
      analysisStatus: finalReport.analysisStatus,
      aiInsight: finalReport.aiInsight,
      stockSignalMeta: {
        source: finalReport.stockSignalMeta.source,
        status: finalReport.stockSignalMeta.status,
        targetCount: finalReport.stockSignalMeta.targetCount,
        validCount: finalReport.stockSignalMeta.validCount,
      },
    })
    expect(analysisHistoryState[0].analysisTrace.main).toMatchObject({
      errorClass: 'timeout',
    })
    expect(analysisHistoryState[0].analysisTrace.batches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          mode: 'repair-batch',
          errorClass: 'parse',
          rawSafeLength: malformedBatchText.length,
        }),
      ])
    )
  })

  it('uses proactive STOCK_SIGNALS as the primary source when feature flag is proactive', async () => {
    vi.stubEnv('VITE_DAILY_STOCK_SIGNALS_SOURCE', 'proactive')
    vi.stubGlobal('location', { hostname: 'localhost' })
    const mainDeferred = createDeferred()
    const proactiveDeferred = createDeferred()
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (String(url).includes('/api/twse')) return { json: async () => ({}) }
      const body = JSON.parse(String(options?.body || '{}'))
      if (body.systemPrompt?.includes('proactive STOCK_SIGNALS primary path')) {
        return proactiveDeferred.promise.then((text) => ({
          ok: true,
          json: async () => ({ content: [{ text }] }),
        }))
      }
      if (body.userPrompt?.includes('今日分析：')) {
        return {
          ok: true,
          json: async () => ({ content: [{ text: buildFallbackBrainResponse() }] }),
        }
      }
      return mainDeferred.promise.then((text) => ({
        ok: true,
        json: async () => ({ content: [{ text }] }),
      }))
    })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          setDailyReport,
          dossierByCode: new Map([
            [
              '2330',
              {
                code: '2330',
                name: '台積電',
                position: { qty: 1, cost: 900, price: 950, value: 950, type: 'stock' },
                finmind: {
                  revenue: [{ revenueMonth: '2026/05', revenueYoY: 12, revenueMoM: 3 }],
                  institutional: [{ foreign: 100, investment: 20, dealer: 0 }],
                },
              },
            ],
          ]),
          getMarketQuotesForCodes: async () => ({
            2330: { price: 950, yesterday: 940, change: 10, changePct: 1.06 },
          }),
        })
      )
    )

    let runPromise
    await act(async () => {
      runPromise = result.current.runDailyAnalysis({ triggerSource: 'manual' })
      await flushAsyncEffects()
    })

    const analyzePayloadsBeforeResolve = fetchMock.mock.calls
      .filter(([url]) => String(url).includes('/api/analyze'))
      .map(([, callOptions]) => JSON.parse(String(callOptions?.body || '{}')))
    expect(
      analyzePayloadsBeforeResolve.some((payload) =>
        payload.systemPrompt?.includes('proactive STOCK_SIGNALS primary path')
      )
    ).toBe(true)

    mainDeferred.resolve('## 今日總結\n主報告不含個股結構化區塊。')
    proactiveDeferred.resolve(
      JSON.stringify({
        schemaVersion: 1,
        STOCK_SIGNALS: [
          {
            code: '2330',
            name: '台積電',
            signal: '順風 · 加碼有理',
            convictionTier: 'medium',
            coverageStatus: 'ok',
            verdict: '今日強於大盤且營收仍正向，回測支撐再加碼。',
            evidenceBullets: ['今日 +1.06%', '營收 YoY +12.0%'],
            tags: ['半導體'],
            missingData: [],
          },
        ],
      })
    )

    await act(async () => {
      await runPromise
      await flushAsyncEffects()
    })

    const analyzePayloads = fetchMock.mock.calls
      .filter(([url]) => String(url).includes('/api/analyze'))
      .map(([, callOptions]) => JSON.parse(String(callOptions?.body || '{}')))
    const mainPayload = analyzePayloads.find((payload) =>
      payload.userPrompt?.includes('<analysis_packet mode="daily_close">')
    )
    const proactivePayload = analyzePayloads.find((payload) =>
      payload.systemPrompt?.includes('proactive STOCK_SIGNALS primary path')
    )
    expect(JSON.stringify(mainPayload)).not.toContain('STOCK_SIGNALS')
    expect(proactivePayload.userPrompt).toContain('營收2026-05 YoY +12.0%')
    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport.stockSignalMeta).toMatchObject({
      source: 'ai-stock-signals-proactive',
      validCount: 1,
      missingCount: 0,
    })
    expect(finalReport.stockBreakdownRows[0]).toMatchObject({
      rowKind: 'ai',
      signal: '順風 · 加碼有理',
    })
    expect(finalReport.analysisTrace.steps.aiSignalsProactive).toMatchObject({
      parallelDegree: 2,
      aggregateValidCount: 1,
      batches: [expect.objectContaining({ size: 1, status: 'success' })],
    })
  })

  it('FG1: switching portfolio mid-run does not write the run report into the switched-to portfolio', async () => {
    // A daily-analysis run is a 30s+ chain. Switching portfolio mid-run neither aborts the run nor
    // bumps runId, so before the portfolio-binding guard the completion writers landed portfolio
    // "me"'s freshly-computed report into "demoinsider"'s now-active shared state (and
    // usePortfolioPersistence saved it there). The guard must make those writers no-op after a switch.
    vi.stubGlobal('location', { hostname: 'localhost' })
    const mainDeferred = createDeferred()
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (String(url).includes('/api/twse')) return { json: async () => ({}) }
      const body = JSON.parse(String(options?.body || '{}'))
      if (body.userPrompt?.includes('今日分析：')) {
        return {
          ok: true,
          json: async () => ({ content: [{ text: buildFallbackBrainResponse() }] }),
        }
      }
      return mainDeferred.promise.then((text) => ({
        ok: true,
        json: async () => ({ content: [{ text }] }),
      }))
    })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const setAnalysisHistory = vi.fn()
    const setAnalyzing = vi.fn()
    const setAnalyzeStep = vi.fn()
    const { result, rerender } = renderHook(
      ({ activePortfolioId }) =>
        useDailyAnalysisWorkflow(
          createMinimalDailyWorkflowOptions({
            activePortfolioId,
            setDailyReport,
            setAnalysisHistory,
            setAnalyzing,
            setAnalyzeStep,
          })
        ),
      { initialProps: { activePortfolioId: 'me' } }
    )

    let runPromise
    await act(async () => {
      runPromise = result.current.runDailyAnalysis({ triggerSource: 'manual' })
      await flushAsyncEffects()
    })

    // The user switches to another portfolio while the run's main AI call is still pending.
    await act(async () => {
      rerender({ activePortfolioId: 'demoinsider' })
      await flushAsyncEffects()
    })
    const reportWritesBeforeCompletion = setDailyReport.mock.calls.length
    const historyWritesBeforeCompletion = setAnalysisHistory.mock.calls.length

    // Now the run completes — its completion writers fire. With the guard they must no-op.
    // A switched run resolves normally (ensureCurrentRun's AbortError is swallowed by the run's own
    // catch, per Codex R1) — so we await without a catch-all, letting any UNEXPECTED reject fail the test.
    mainDeferred.resolve('## 今日總結\n主報告完成。')
    await act(async () => {
      await runPromise
      await flushAsyncEffects()
    })

    // fail-on-old: without the guard, the post-switch completion writes an object report/history into
    // the switched-to portfolio's state.
    const objectReportWritesAfterSwitch = setDailyReport.mock.calls
      .slice(reportWritesBeforeCompletion)
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
    expect(objectReportWritesAfterSwitch).toEqual([])
    expect(setAnalysisHistory.mock.calls.length).toBe(historyWritesBeforeCompletion)

    // Codex #753 R1: run LIFECYCLE cleanup must still fire after a switch — otherwise the switched-to
    // portfolio stays stuck with analyzing=true and `if (analyzing) return` blocks its own analysis.
    // (Data writes are portfolio-gated; the analyzing flag + progress step are only run-identity-gated.)
    expect(setAnalyzing).toHaveBeenCalledWith(false)
    expect(setAnalyzeStep).toHaveBeenCalledWith('')
  })

  it('FG1: a synchronous switch-intent (shared ref) blocks cross-write BEFORE React commits', async () => {
    // Codex #753 R3 (enqueue-before-commit window): the real switch (loadPortfolio) calls the wrapped
    // setActivePortfolioId, which synchronously updates the shared activePortfolioIdRef at switch INTENT —
    // before React commits the enqueued setActivePortfolioId/setDailyReport(B). If an in-flight run's
    // completion microtask fires in that gap, the guard must already see the new portfolio (via the
    // shared ref) and no-op. A commit-time (layout-effect) ref would still be stale in this window.
    vi.stubGlobal('location', { hostname: 'localhost' })
    const mainDeferred = createDeferred()
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (String(url).includes('/api/twse')) return { json: async () => ({}) }
      const body = JSON.parse(String(options?.body || '{}'))
      if (body.userPrompt?.includes('今日分析：')) {
        return {
          ok: true,
          json: async () => ({ content: [{ text: buildFallbackBrainResponse() }] }),
        }
      }
      return mainDeferred.promise.then((text) => ({
        ok: true,
        json: async () => ({ content: [{ text }] }),
      }))
    })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const setAnalysisHistory = vi.fn()
    // The shared ref the app wires; setActivePortfolioId updates it synchronously at switch-intent.
    const activePortfolioIdRef = { current: 'me' }
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          activePortfolioId: 'me',
          activePortfolioIdRef,
          setDailyReport,
          setAnalysisHistory,
        })
      )
    )

    let runPromise
    await act(async () => {
      runPromise = result.current.runDailyAnalysis({ triggerSource: 'manual' })
      await flushAsyncEffects()
    })
    const reportWritesBefore = setDailyReport.mock.calls.length

    // Switch INTENT: synchronously flip the shared ref (as the wrapped setActivePortfolioId does at T1),
    // with NO rerender/commit — the exact enqueue-before-commit window. Then the run completes.
    activePortfolioIdRef.current = 'demoinsider'
    mainDeferred.resolve('## 今日總結\n主報告完成。')
    await act(async () => {
      await runPromise
      await flushAsyncEffects()
    })

    // fail-on-old (shared-ref path): if the guard read a commit-time local ref instead of this shared
    // ref, the flip would be invisible until a rerender and the run would cross-write.
    const objectWritesAfter = setDailyReport.mock.calls
      .slice(reportWritesBefore)
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
    expect(objectWritesAfter).toEqual([])
  })

  it('does not let aborted proactive background batches mutate state after unmount', async () => {
    vi.stubEnv('VITE_DAILY_STOCK_SIGNALS_SOURCE', 'proactive')
    vi.stubEnv('VITE_DAILY_STOCK_SIGNALS_SOURCE', 'proactive')
    vi.stubGlobal('location', { hostname: 'localhost' })
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (String(url).includes('/api/twse')) return { json: async () => ({}) }
      const body = JSON.parse(String(options?.body || '{}'))
      if (body.systemPrompt?.includes('proactive STOCK_SIGNALS primary path')) {
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(options.signal.reason || new DOMException('cancelled', 'AbortError')),
            { once: true }
          )
        })
      }
      return {
        ok: true,
        json: async () => ({ content: [{ text: '## 今日總結\n主報告完成。' }] }),
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const setAnalysisHistory = vi.fn()
    const { result, unmount } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          setDailyReport,
          setAnalysisHistory,
          getMarketQuotesForCodes: async () => ({
            2330: { price: 950, yesterday: 940, change: 10, changePct: 1.06 },
          }),
        })
      )
    )

    let runPromise
    await act(async () => {
      runPromise = result.current.runDailyAnalysis({ triggerSource: 'manual' })
      await flushAsyncEffects()
    })
    const reportCallsBeforeUnmount = setDailyReport.mock.calls.length
    const historyCallsBeforeUnmount = setAnalysisHistory.mock.calls.length

    await act(async () => {
      unmount()
      await flushAsyncEffects()
    })
    await act(async () => {
      await runPromise
      await flushAsyncEffects()
    })

    expect(setDailyReport).toHaveBeenCalledTimes(reportCallsBeforeUnmount)
    expect(setAnalysisHistory).toHaveBeenCalledTimes(historyCallsBeforeUnmount)
  })

  it('hydrates FinMind data before prompt assembly and applies fallback brain updates', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          content: [{ text: '[]' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: `## 今日總結
今天先看事件消化節奏。

## 🎯 明日觀察與操作建議
明日立即執行
1. 2330 站回 5 日線再補回 1/3；如果我錯了：量縮跌破今日低點。
觀察清單
- 法說前不追價。

## 🧬 BRAIN_UPDATE
\`\`\`json
{"candidateRules":[{"text":"事件後量縮先減碼","when":"事件後量縮","action":"減碼1/3","confidence":7,"evidenceRefs":[{"type":"analysis","label":"今日收盤"}],"status":"candidate"}],"lessons":[{"date":"2026/04/02","text":"事件後別追價"}]}
\`\`\``,
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: `## 📈 STOCK_SIGNALS
\`\`\`json
{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2330","name":"台積電","signal":"穩 · 按計畫檢查","coverageStatus":"ok","verdict":"今天先按既有計畫檢查。","evidenceBullets":[],"tags":[],"missingData":[]}]}
\`\`\``,
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: buildFallbackBrainResponse({
                candidateRules: [
                  {
                    text: '事件後量縮先減碼',
                    when: '事件後量縮',
                    action: '減碼1/3',
                    confidence: 7,
                    evidenceRefs: [{ type: 'analysis', label: '今日收盤' }],
                    status: 'candidate',
                  },
                ],
                lessons: [{ date: '2026/04/02', text: '事件後別追價' }],
              }),
            },
          ],
        }),
      })

    vi.stubGlobal('fetch', fetchMock)

    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ foreign: 120, investment: 10 }],
      valuation: [{ per: 18.2, pbr: 3.1 }],
      margin: [{ marginBalance: 1200 }, { marginBalance: 1180 }],
      revenue: [{ revenueMonth: '2026/03', revenueYoY: 12, revenueMoM: 3 }],
      balanceSheet: [{ totalAssets: 120000, totalLiabilities: 52000 }],
      cashFlow: [{ operatingCF: 18000, investingCF: -3200, financingCF: -1400 }],
      shareholding: [{ foreignShareRatio: 61.5 }, { foreignShareRatio: 61.1 }],
    }))

    const buildDailyHoldingDossierContext = vi.fn((dossier) =>
      dossier?.finmind?.revenue?.length ? 'finmind=ready' : 'finmind=missing'
    )
    const setDailyReport = vi.fn()
    const setStrategyBrain = vi.fn()
    const mergeBrainWithAuditLifecycle = vi.fn((rawBrain) => ({
      rules: rawBrain.rules || [],
      candidateRules: rawBrain.candidateRules || [],
      lessons: rawBrain.lessons || [],
      commonMistakes: [],
      stats: {},
    }))

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow({
        analyzing: false,
        setAnalyzing: vi.fn(),
        setAnalyzeStep: vi.fn(),
        holdings: [
          {
            code: '2330',
            name: '台積電',
            cost: 900,
            qty: 1,
            price: 905,
            pnl: 5,
            pct: 0.56,
            value: 905,
          },
        ],
        losers: [],
        newsEvents: [
          {
            id: 'news-feed-tsmc',
            recordType: 'news',
            eventType: 'informational',
            date: '2026-05-10T07:30:00.000Z',
            title: '台積電先進封裝接單升溫',
            source: '經濟日報',
            stocks: ['台積電 2330'],
          },
        ],
        defaultNewsEvents: [],
        analysisHistory: [],
        strategyBrain: {
          rules: [],
          candidateRules: [],
          lessons: [],
          commonMistakes: [],
          stats: {},
        },
        portfolioNotes: {},
        reversalConditions: {},
        reportRefreshMeta: {},
        todayRefreshKey: '2026-04-02',
        dossierByCode: new Map([
          [
            '2330',
            {
              code: '2330',
              name: '台積電',
              position: {
                qty: 1,
                cost: 900,
                price: 905,
                pnl: 5,
                pct: 0.56,
                value: 905,
                type: 'stock',
              },
              finmind: null,
            },
          ],
        ]),
        fetchStockDossierData,
        getMarketQuotesForCodes: async () => ({
          2330: { price: 950, yesterday: 940, change: 10, changePct: 1.06 },
        }),
        resolveHoldingPrice: (holding) => holding.price,
        getHoldingUnrealizedPnl: (holding) => holding.pnl,
        getHoldingReturnPct: (holding) => holding.pct,
        buildDailyHoldingDossierContext,
        formatPortfolioNotesContext: () => '筆記',
        formatBrainChecklistsForPrompt: () => '無',
        formatBrainRulesForValidationPrompt: () => '無',
        normalizeStrategyBrain: (value) =>
          value || { rules: [], candidateRules: [], lessons: [], commonMistakes: [], stats: {} },
        createEmptyBrainAudit: () => ({ validatedRules: [], staleRules: [], invalidatedRules: [] }),
        ensureBrainAuditCoverage: (brainAudit) => brainAudit,
        enforceTaiwanHardGatesOnBrainAudit: (brainAudit) => brainAudit,
        mergeBrainWithAuditLifecycle,
        appendBrainValidationCases: (prev) => prev,
        normalizeHoldings: (rows) => rows,
        isClosedEvent: () => false,
        toSlashDate: () => '2026/04/02',
        setDailyReport,
        setAnalysisHistory: vi.fn(),
        setStrategyBrain,
        setBrainValidation: vi.fn(),
        setHoldings: vi.fn(),
        setLastUpdate: vi.fn(),
        setSaved: vi.fn(),
        refreshAnalystReportsRef: { current: vi.fn(async () => false) },
      })
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'auto-confirm' })
    })
    await act(async () => {
      await flushAsyncEffects()
    })

    expect(fetchStockDossierData).toHaveBeenCalledWith(
      '2330',
      expect.objectContaining({
        datasetKeys: FINMIND_PROMPT_DATASET_KEYS,
        forceFresh: {
          institutional: false,
          valuation: false,
          margin: false,
          revenue: false,
          financials: false,
          balanceSheet: false,
          cashFlow: false,
          shareholding: false,
        },
      })
    )
    expect(buildDailyHoldingDossierContext).toHaveBeenCalledWith(
      expect.objectContaining({
        code: '2330',
        finmind: expect.objectContaining({
          revenue: [expect.objectContaining({ revenueMonth: '2026/03' })],
          balanceSheet: [expect.objectContaining({ totalAssets: 120000 })],
        }),
      }),
      expect.any(Object),
      expect.any(Object)
    )
    expect(mergeBrainWithAuditLifecycle).toHaveBeenCalledWith(
      expect.objectContaining({
        candidateRules: [expect.objectContaining({ text: '事件後量縮先減碼' })],
      }),
      expect.anything(),
      expect.anything()
    )
    expect(setStrategyBrain).toHaveBeenCalledWith(
      expect.objectContaining({
        candidateRules: [expect.objectContaining({ text: '事件後量縮先減碼' })],
      })
    )
    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport).toMatchObject({
      ritualMode: expect.objectContaining({
        label: '收盤後儀式模式',
        triggerSource: 'auto-confirm',
      }),
      tomorrowActionCard: {
        title: '明日動作卡',
        summary: '',
        immediateActions: ['2330 站回 5 日線再補回 1/3；如果我錯了：量縮跌破今日低點。'],
        watchlist: ['法說前不追價。'],
        notes: [],
        sourceSection: `明日立即執行
1. 2330 站回 5 日線再補回 1/3；如果我錯了：量縮跌破今日低點。
觀察清單
- 法說前不追價。`,
      },
    })
    const analyzePayloads = fetchMock.mock.calls
      .filter(([url]) => String(url).includes('/api/analyze'))
      .map(([, options]) => JSON.parse(String(options?.body || '{}')))
    expect(JSON.stringify(analyzePayloads)).toContain('台積電先進封裝接單升溫')
    expect(JSON.stringify(analyzePayloads)).toContain('來源:經濟日報')
    expect(analyzePayloads).toHaveLength(4)
    expect(fetchMock).toHaveBeenCalledTimes(5)
  })

  it('populates analysisTrace with timing fields and prompt sizes', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_764_300_000_000)
    let nowMs = 100
    const performanceNowSpy = vi.spyOn(performance, 'now').mockImplementation(() => {
      nowMs += 25
      return nowMs
    })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          content: [{ text: '[]' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: `## 今日總結
完成分析。

## 📈 STOCK_SIGNALS
\`\`\`json
{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2330","name":"台積電","signal":"穩 · 按計畫檢查","verdict":"按計畫。"}]}
\`\`\`

## 🧬 BRAIN_UPDATE
\`\`\`json
{"lessons":[{"date":"2026/05/29","text":"保留計時基準"}]}
\`\`\``,
            },
          ],
        }),
      })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          setDailyReport,
          fetchStockDossierData: vi.fn(async () => ({
            institutional: [{ date: '2026-05-29', foreign: 100 }],
            valuation: [{ date: '2026-05-29', per: 20 }],
            margin: [{ date: '2026-05-29', marginBalance: 1000 }],
            revenue: [{ revenueMonth: '2026/05', revenueYoY: 10 }],
            shareholding: [{ date: '2026-05-29', foreignShareRatio: 60 }],
          })),
          getMarketQuotesForCodes: async () => ({
            2330: { price: 950, yesterday: 940, change: 10, changePct: 1.06 },
          }),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'auto-confirm' })
    })

    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport.analysisTrace).toMatchObject({
      startedAt: 1_764_300_000_000,
      steps: {
        quoteSync: expect.objectContaining({ ms: expect.any(Number) }),
        indexFetch: expect.objectContaining({ ms: expect.any(Number) }),
        finmindHydration: expect.objectContaining({
          requestedCodes: 1,
          missingCodes: expect.any(Number),
          timedOut: false,
          datasets: {
            requested: ['2330'],
            missing: expect.any(Array),
            coverage: expect.objectContaining({
              institutional: expect.objectContaining({ hit: 1, miss: 0 }),
              valuation: expect.objectContaining({ hit: 1, miss: 0 }),
              margin: expect.objectContaining({ hit: 1, miss: 0 }),
              revenue: expect.objectContaining({ hit: 1, miss: 0 }),
              balanceSheet: expect.objectContaining({ hit: 0, miss: 1 }),
              cashFlow: expect.objectContaining({ hit: 0, miss: 1 }),
              shareholding: expect.objectContaining({ hit: 1, miss: 0 }),
            }),
          },
        }),
        aiBlind: expect.objectContaining({ mode: 'non-stream', maxTokens: 900 }),
        aiMain: expect.objectContaining({
          mode: 'non-stream',
          maxTokens: expect.any(Number),
          firstDeltaMs: 0,
          streamError: false,
        }),
        stockSignalsParse: expect.objectContaining({ ms: expect.any(Number) }),
        aiSignalsRepair: expect.objectContaining({ triggered: false, missingTargets: 0 }),
        persistence: expect.objectContaining({ observationCount: 1 }),
      },
    })
    expect(finalReport.analysisTrace.finishedAt).toBeGreaterThanOrEqual(
      finalReport.analysisTrace.startedAt
    )
    expect(finalReport.analysisTrace.totalMs).toBeGreaterThan(0)
    expect(finalReport.analysisTrace.promptSizes.mainChars).toBeGreaterThan(0)
    expect(finalReport.analysisTrace.promptSizes.blindChars).toBeGreaterThan(0)
    expect(JSON.stringify(finalReport.analysisTrace)).not.toContain('完成分析')

    performanceNowSpy.mockRestore()
    dateNowSpy.mockRestore()
  })

  it('skips blind prediction for manual rerun and marks analysisTrace.aiBlind as skipped', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: buildAnalysisResponse({ text: '完成分析。', withBrainUpdate: true }),
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [{ text: buildFallbackBrainResponse() }],
        }),
      })
    vi.stubGlobal('fetch', fetchMock)

    const setAnalyzing = vi.fn()
    const setDailyReport = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          setAnalyzing,
          setDailyReport,
          fetchStockDossierData: vi.fn(async () => ({
            institutional: [{ date: '2026-05-29', foreign: 100 }],
            valuation: [{ date: '2026-05-29', per: 20 }],
            margin: [{ date: '2026-05-29', marginBalance: 1000 }],
            revenue: [{ revenueMonth: '2026/05', revenueYoY: 10 }],
            shareholding: [{ date: '2026-05-29', foreignShareRatio: 60 }],
          })),
          getMarketQuotesForCodes: async () => ({
            2330: { price: 950, yesterday: 940, change: 10, changePct: 1.06 },
          }),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    const analyzePayloads = fetchMock.mock.calls
      .filter(([url]) => String(url).includes('/api/analyze'))
      .map(([, options]) => JSON.parse(String(options?.body || '{}')))

    expect(finalReport.analysisTrace.steps.aiBlind).toMatchObject({
      skipped: true,
      reason: 'manual-rerun',
    })
    expect(finalReport.analysisTrace.steps.aiBlind).not.toHaveProperty('ms')
    expect(finalReport.analysisTrace.promptSizes.blindChars).toBe(0)
    expect(analyzePayloads).toHaveLength(2)
    expect(JSON.stringify(analyzePayloads[0])).not.toContain(
      '<analysis_packet mode="blind_prediction">'
    )
    expect(JSON.stringify(analyzePayloads[0])).not.toContain('BRAIN_UPDATE')
    expect(setAnalyzing).toHaveBeenNthCalledWith(1, true)
    expect(setAnalyzing).toHaveBeenNthCalledWith(2, false)
  })

  it('runs blind prediction for auto-confirm rerun', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ content: [{ text: '[]' }] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: buildAnalysisResponse({ text: '完成分析。', withBrainUpdate: true }),
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [{ text: buildFallbackBrainResponse() }],
        }),
      })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          setDailyReport,
          fetchStockDossierData: vi.fn(async () => ({
            institutional: [{ date: '2026-05-29', foreign: 100 }],
            valuation: [{ date: '2026-05-29', per: 20 }],
            margin: [{ date: '2026-05-29', marginBalance: 1000 }],
            revenue: [{ revenueMonth: '2026/05', revenueYoY: 10 }],
            shareholding: [{ date: '2026-05-29', foreignShareRatio: 60 }],
          })),
          getMarketQuotesForCodes: async () => ({
            2330: { price: 950, yesterday: 940, change: 10, changePct: 1.06 },
          }),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'auto-confirm' })
    })

    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    const analyzePayloads = fetchMock.mock.calls
      .filter(([url]) => String(url).includes('/api/analyze'))
      .map(([, options]) => JSON.parse(String(options?.body || '{}')))

    expect(analyzePayloads).toHaveLength(3)
    expect(analyzePayloads[0]).toMatchObject({
      userPrompt: expect.stringContaining('<analysis_packet mode="blind_prediction">'),
    })
    expect(JSON.stringify(analyzePayloads[1])).not.toContain('BRAIN_UPDATE')
    expect(finalReport.analysisTrace.steps.aiBlind).toMatchObject({
      maxTokens: 900,
    })
    expect(finalReport.analysisTrace.steps.aiBlind).toHaveProperty('ms')
    expect(finalReport.analysisTrace.steps.aiBlind).not.toHaveProperty('reason')
    expect(finalReport.analysisTrace.promptSizes.blindChars).toBeGreaterThan(0)
  })

  it('runs fallback brain asynchronously even if legacy main content includes BRAIN_UPDATE', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })

    const fallbackDeferred = createDeferred()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: buildAnalysisResponse({
                text: '完成分析。',
                withBrainUpdate: true,
              }),
            },
          ],
        }),
      })
      .mockImplementationOnce(() => fallbackDeferred.promise)
    vi.stubGlobal('fetch', fetchMock)

    const setAnalyzing = vi.fn()
    const setDailyReport = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          setAnalyzing,
          setDailyReport,
          fetchStockDossierData: vi.fn(async () => ({
            institutional: [{ date: '2026-05-29', foreign: 100 }],
            valuation: [{ date: '2026-05-29', per: 20 }],
            margin: [{ date: '2026-05-29', marginBalance: 1000 }],
            revenue: [{ revenueMonth: '2026/05', revenueYoY: 10 }],
            shareholding: [{ date: '2026-05-29', foreignShareRatio: 60 }],
          })),
          getMarketQuotesForCodes: async () => ({
            2330: { price: 950, yesterday: 940, change: 10, changePct: 1.06 },
          }),
        })
      )
    )

    const runPromise = result.current.runDailyAnalysis({ triggerSource: 'manual' })

    const runFinished = await Promise.race([
      runPromise.then(() => 'finished'),
      new Promise((resolve) => setTimeout(() => resolve('timeout'), 250)),
    ])

    expect(runFinished).toBe('finished')
    expect(setAnalyzing).toHaveBeenNthCalledWith(1, true)
    expect(setAnalyzing).toHaveBeenNthCalledWith(2, false)

    const interimReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(interimReport.analysisTrace.steps.aiFallbackBrain).toMatchObject({
      status: 'running',
    })

    fallbackDeferred.resolve({
      ok: true,
      json: async () => ({
        content: [{ text: buildFallbackBrainResponse() }],
      }),
    })

    await act(async () => {
      await flushAsyncEffects()
    })

    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport.analysisTrace.steps.aiFallbackBrain).toMatchObject({
      status: 'success',
    })
  })

  it('persists fallback brain audit and trace to history and cloud after success', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })

    let analyzeCallCount = 0
    const fallbackAudit = {
      validatedRules: [{ text: 'fallback persisted' }],
      staleRules: [],
      invalidatedRules: [],
    }
    const fetchMock = vi.fn(async (url, options) => {
      const urlText = String(url)
      if (urlText.includes('/api/analyze')) {
        analyzeCallCount += 1
        if (analyzeCallCount === 1) {
          return {
            ok: true,
            json: async () => ({
              content: [
                {
                  text: buildAnalysisResponse({
                    text: '完成分析。',
                    withBrainUpdate: true,
                    withStockSignals: true,
                  }),
                },
              ],
            }),
          }
        }
        return {
          ok: true,
          json: async () => ({
            content: [
              {
                text: buildFallbackBrainResponse({
                  validatedRules: [{ text: 'fallback persisted' }],
                }),
              },
            ],
          }),
        }
      }
      if (urlText.includes('/api/brain')) {
        return { ok: true, json: async () => ({ ok: true }) }
      }
      return { ok: true, json: async () => ({}) }
    })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const setAnalysisHistory = vi.fn()
    const setStrategyBrain = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          canUseCloud: true,
          setDailyReport,
          setAnalysisHistory,
          setStrategyBrain,
          ensureBrainAuditCoverage: vi.fn(() => fallbackAudit),
          enforceTaiwanHardGatesOnBrainAudit: vi.fn((brainAudit) => brainAudit),
          mergeBrainWithAuditLifecycle: vi.fn((rawBrain) => rawBrain),
          fetchStockDossierData: vi.fn(async () => ({
            institutional: [{ date: '2026-05-29', foreign: 100 }],
            valuation: [{ date: '2026-05-29', per: 20 }],
            margin: [{ date: '2026-05-29', marginBalance: 1000 }],
            revenue: [{ revenueMonth: '2026/05', revenueYoY: 10 }],
            shareholding: [{ date: '2026-05-29', foreignShareRatio: 60 }],
          })),
          getMarketQuotesForCodes: async () => ({
            2330: { price: 950, yesterday: 940, change: 10, changePct: 1.06 },
          }),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })
    await act(async () => {
      await flushAsyncEffects()
    })

    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport).toMatchObject({
      brainAudit: fallbackAudit,
      analysisTrace: {
        steps: {
          aiFallbackBrain: expect.objectContaining({ status: 'success' }),
        },
      },
    })

    const historyUpdater = setAnalysisHistory.mock.calls.at(-1)[0]
    expect(historyUpdater([])[0]).toMatchObject({
      brainAudit: fallbackAudit,
      analysisTrace: {
        steps: {
          aiFallbackBrain: expect.objectContaining({ status: 'success' }),
        },
      },
    })

    const cloudSavePayloads = fetchMock.mock.calls
      .filter(([url]) => String(url).includes('/api/brain'))
      .map(([, options]) => JSON.parse(String(options?.body || '{}')))
    const successCloudPayload = cloudSavePayloads.find(
      (payload) => payload?.data?.analysisTrace?.steps?.aiFallbackBrain?.status === 'success'
    )
    expect(successCloudPayload).toMatchObject({
      action: 'save-analysis',
      data: {
        analysisTrace: {
          steps: {
            aiFallbackBrain: expect.objectContaining({ status: 'success' }),
          },
        },
        brainAudit: {
          validatedRules: [expect.objectContaining({ text: 'fallback persisted' })],
        },
      },
    })
  })

  it('does not fail main report when fallback brain fails', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          content: [{ text: '[]' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: buildAnalysisResponse({
                text: '完成分析。',
                withBrainUpdate: false,
                withStockSignals: true,
              }),
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [{ text: 'not-json' }],
        }),
      })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          setDailyReport,
          fetchStockDossierData: vi.fn(async () => ({
            institutional: [{ date: '2026-05-29', foreign: 100 }],
            valuation: [{ date: '2026-05-29', per: 20 }],
            margin: [{ date: '2026-05-29', marginBalance: 1000 }],
            revenue: [{ revenueMonth: '2026/05', revenueYoY: 10 }],
            shareholding: [{ date: '2026-05-29', foreignShareRatio: 60 }],
          })),
          getMarketQuotesForCodes: async () => ({
            2330: { price: 950, yesterday: 940, change: 10, changePct: 1.06 },
          }),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'auto-confirm' })
    })
    await act(async () => {
      await flushAsyncEffects()
    })

    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)

    expect(finalReport.analysisStatus).not.toBe('failed')
    expect(finalReport.analysisTrace.steps.aiFallbackBrain).toMatchObject({
      status: 'failed',
    })
  })

  it('scopes daily FinMind hydration to missing prompt keys for partial cache coverage', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          content: [{ text: '[]' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [{ text: '## 今日總結\n收盤收斂版。' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: `## 🧬 BRAIN_UPDATE
\`\`\`json
{"validatedRules":[],"staleRules":[],"invalidatedRules":[],"rules":[],"candidateRules":[],"checklists":{"preEntry":[],"preAdd":[],"preExit":[]},"lessons":[],"commonMistakes":[],"stats":{"hitRate":"0/0","totalAnalyses":0},"lastUpdate":"2026/04/02","evolution":"測試"}
\`\`\`

## 📈 STOCK_SIGNALS
\`\`\`json
{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2330","name":"台積電","signal":"穩 · 按計畫檢查","coverageStatus":"ok","verdict":"今天先按既有計畫檢查。","evidenceBullets":[],"tags":[],"missingData":[]}]}
\`\`\``,
            },
          ],
        }),
      })
    vi.stubGlobal('fetch', fetchMock)

    const fetchStockDossierData = vi.fn(async () => ({
      revenue: [{ date: '2026-05-11', revenueMonth: '2026/05', revenue: 1200000 }],
      financials: [
        {
          date: '2026-03-31',
          quarter: '2026Q1',
          EPS: 2.5,
          Revenue: 1000,
          GrossProfit: 500,
          NetIncome: 516_117_836_127,
        },
      ],
      balanceSheet: [
        {
          date: '2026-03-31',
          TotalAssets: 8_660_949_685_000,
          Liabilities: 2_728_560_764_000,
          Equity: 5_932_388_921_000,
        },
      ],
      cashFlow: [
        {
          date: '2026-03-31',
          NetCashInflowFromOperatingActivities: 698_976_265_000,
          CashProvidedByInvestingActivities: -356_853_756_000,
          CashFlowsProvidedFromFinancingActivities: -119_910_612_000,
        },
      ],
      shareholding: [{ date: '2026-05-11', foreignShareRatio: 61.5 }],
    }))
    const setDailyReport = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          setDailyReport,
          dossierByCode: new Map([
            [
              '2330',
              {
                code: '2330',
                name: '台積電',
                position: {
                  qty: 1,
                  cost: 900,
                  price: 905,
                  pnl: 5,
                  pct: 0.56,
                  value: 905,
                  type: 'stock',
                },
                finmind: {
                  institutional: [{ date: '2026-05-11', foreign: 111 }],
                  valuation: [{ date: '2026-05-11', pe: 18 }],
                  margin: [{ date: '2026-05-11', marginBalance: 1200 }],
                },
              },
            ],
          ]),
          fetchStockDossierData,
          getMarketQuotesForCodes: async () => ({
            2330: { price: 950, yesterday: 940, change: 10, changePct: 1.06 },
          }),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'auto-confirm' })
    })

    expect(fetchStockDossierData).toHaveBeenCalledWith(
      '2330',
      expect.objectContaining({
        datasetKeys: ['revenue', 'financials', 'balanceSheet', 'cashFlow', 'shareholding'],
        forceFresh: {
          institutional: false,
          valuation: false,
          margin: false,
          revenue: false,
          financials: false,
          balanceSheet: false,
          cashFlow: false,
          shareholding: false,
        },
      })
    )
    expect(fetchStockDossierData.mock.calls.at(-1)[1].datasetKeys).toContain('financials')

    const analyzePayloads = fetchMock.mock.calls
      .filter(([url]) => String(url).includes('/api/analyze'))
      .map(([, request]) => JSON.parse(String(request?.body || '{}')))
    const mainPayload = analyzePayloads.find((payload) =>
      payload.userPrompt?.includes('<analysis_packet mode="daily_close">')
    )
    expect(mainPayload.userPrompt).toContain('季財務 2026Q1 季EPS=2.5 單季ROE=8.7%')
    expect(mainPayload.userPrompt).toContain('資產負債表 2026Q1 總資產=8.66T')
    expect(mainPayload.userPrompt).toContain('現金流量表 2026Q1 營業CF=699.0B')
  })

  it('C11/C2 excludes hard news rows through the shared selector before taking the first 10 auto events', async () => {
    const fetchMock = stubDailyAnalysisFetch()
    const cleanEvents = Array.from({ length: 10 }, (_, index) => ({
      id: `clean-${index + 1}`,
      recordType: 'news',
      eventType: 'informational',
      date: '2026-05-10T07:30:00.000Z',
      title: `乾淨新聞 ${index + 1}`,
      source: '經濟日報',
      stocks: ['台積電 2330'],
      qualityPolicyMode: 'enforce',
      qualityTier: 'clean',
    }))
    const options = createMinimalDailyWorkflowOptions({
      newsEvents: [
        {
          id: 'hard-forum',
          recordType: 'news',
          eventType: 'informational',
          date: '2026-05-10T07:30:00.000Z',
          title: '台積電 今日股價與討論-股市爆料同學會',
          source: 'CMoney',
          link: 'https://www.cmoney.tw/forum/article/1',
          stocks: ['台積電 2330'],
          qualityPolicyMode: 'enforce',
          qualityTier: 'hard',
        },
        ...cleanEvents,
      ],
      setDailyReport: vi.fn(),
    })

    const { result } = renderHook(() => useDailyAnalysisWorkflow(options))

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'auto-confirm' })
    })

    const analyzePayloads = fetchMock.mock.calls
      .filter(([url]) => String(url).includes('/api/analyze'))
      .map(([, request]) => JSON.parse(String(request?.body || '{}')))
    const payloadText = JSON.stringify(analyzePayloads)
    expect(payloadText).not.toContain('股市爆料同學會')
    expect(payloadText).toContain('乾淨新聞 10')

    // The saved report lists what went into the prompt, so the news page can check it.
    const report = options.setDailyReport.mock.calls.map(([value]) => value).findLast(Boolean)
    expect(report.promptNewsKeys).toEqual(cleanEvents.map(getDailyPromptNewsKey))
  })

  it('derives the latest FinMind market date on non-trading days when no sync cache exists', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          content: [{ text: '[]' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: `## 今日總結
週末沿用最後一個交易日收盤資料確認。

## 🧬 BRAIN_UPDATE
\`\`\`json
{"lessons":[{"date":"2026/05/02","text":"非交易日用最新收盤日做確認"}]}
\`\`\``,
            },
          ],
        }),
      })

    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-30', foreign: 120, investment: 10 }],
      valuation: [{ date: '2026-04-30', per: 18.2, pbr: 3.1 }],
      margin: [{ date: '2026-04-30', marginBalance: 1200 }],
      shareholding: [{ date: '2026-04-30', foreignShareRatio: 61.5 }],
    }))

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          todayRefreshKey: '2026-04-30',
          toSlashDate: () => '2026/04/30',
          fetchStockDossierData,
          getMarketQuotesForCodes: async () => ({
            2330: {
              price: 950,
              yesterday: 940,
              change: 10,
              changePct: 1.06,
              asOf: '2026-04-30',
              fetchedAt: '2026-04-30T13:40:00+08:00',
            },
          }),
          setDailyReport,
        })
      )
    )

    vi.setSystemTime(new Date('2026-04-30T14:00:00+08:00'))
    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'auto-confirm' })
    })

    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      finmindConfirmation: expect.objectContaining({
        expectedMarketDate: '2026-04-30',
        status: 'confirmed',
        pendingCodes: [],
      }),
    })
    expect(fetchStockDossierData).toHaveBeenCalledWith(
      '2330',
      expect.objectContaining({
        datasetKeys: FINMIND_PROMPT_DATASET_KEYS,
        forceFresh: {
          institutional: false,
          valuation: false,
          margin: false,
          revenue: false,
          financials: false,
          balanceSheet: false,
          cashFlow: false,
          shareholding: false,
        },
      })
    )
  })

  it('starts AI analysis with a preliminary report when FinMind hydration exceeds budget', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          content: [{ text: '[]' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [{ text: '## 今日總結\n先產出收盤快版，資料補齊後再確認。' }],
        }),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          content: [{ text: '{}' }],
        }),
      })
      .mockResolvedValue({
        ok: true,
        json: async () => ({
          content: [{ text: '{"schemaVersion":1,"STOCK_SIGNALS":[]}' }],
        }),
      })

    vi.stubGlobal('fetch', fetchMock)

    const holdings = Array.from({ length: 8 }, (_, index) => {
      const code = String(2300 + index)
      return {
        code,
        name: `測試股${index + 1}`,
        cost: 100 + index,
        qty: 10,
        price: 105 + index,
        pnl: 50 + index,
        pct: 5 + index,
        value: 1050 + index * 10,
      }
    })
    const dossierByCode = new Map(
      holdings.map((holding) => [
        holding.code,
        {
          code: holding.code,
          name: holding.name,
          position: holding,
          finmind: null,
        },
      ])
    )
    const fetchStockDossierData = vi.fn(
      (_code, options = {}) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => {
              reject(options?.signal?.reason || new DOMException('Hydration timeout', 'AbortError'))
            },
            { once: true }
          )
        })
    )
    const setDailyReport = vi.fn()
    const setAnalyzeStep = vi.fn()

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow({
        ...createMinimalDailyWorkflowOptions({
          holdings,
          dossierByCode,
          fetchStockDossierData,
          finmindHydrationTimeoutMs: 1,
          setDailyReport,
          setAnalyzeStep,
          buildDailyHoldingDossierContext: (dossier) => `holding ${dossier.code}`,
          getMarketQuotesForCodes: async () =>
            Object.fromEntries(
              holdings.map((holding) => [
                holding.code,
                {
                  price: holding.price,
                  yesterday: holding.price - 1,
                  change: 1,
                  changePct: 1,
                },
              ])
            ),
        }),
      })
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'auto-confirm' })
    })

    const analyzeCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/api/analyze')
    )
    expect(fetchStockDossierData).toHaveBeenCalled()
    expect(fetchStockDossierData.mock.calls[0]?.[1]).toMatchObject({
      datasetKeys: FINMIND_PROMPT_DATASET_KEYS,
      forceFresh: {
        institutional: false,
        valuation: false,
        margin: false,
        revenue: false,
        financials: false,
        balanceSheet: false,
        cashFlow: false,
        shareholding: false,
      },
      signal: expect.any(AbortSignal),
    })
    expect(analyzeCalls.length).toBeGreaterThan(0)
    expect(setAnalyzeStep).toHaveBeenCalledWith('整理 FinMind 資料中...')
    expect(warnSpy).toHaveBeenCalledWith(
      '收盤分析 FinMind prompt hydration 超過時間預算，先產出收盤快版。',
      expect.objectContaining({ timeoutMs: 1 })
    )

    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport.analysisStage).toBe('t0-preliminary')
    expect(finalReport.aiInsight).toContain('收盤快版')
    expect(finalReport.analysisTrace).toEqual(
      expect.objectContaining({
        steps: expect.objectContaining({
          finmindHydration: expect.objectContaining({
            timedOut: true,
            datasets: expect.objectContaining({
              missing: expect.arrayContaining(holdings.map((holding) => holding.code)),
            }),
          }),
        }),
      })
    )
    expect(finalReport.finmindConfirmation).toEqual(
      expect.objectContaining({
        status: 'preliminary',
        pendingCodes: expect.arrayContaining([holdings[0].code]),
      })
    )
  })

  it('continues to AI analysis when quote change percent is unavailable', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          content: [{ text: '[]' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: `## 今日總結
報價漲跌資料缺漏時仍完成 AI 分析。

## 🧬 BRAIN_UPDATE
\`\`\`json
{"validatedRules":[],"staleRules":[],"invalidatedRules":[],"rules":[],"candidateRules":[],"checklists":{"preEntry":[],"preAdd":[],"preExit":[]},"lessons":[],"commonMistakes":[],"stats":{"hitRate":"0/0","totalAnalyses":0},"lastUpdate":"2026/04/02","evolution":"測試"}
\`\`\``,
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: `## 📈 STOCK_SIGNALS
\`\`\`json
{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"9999","name":"缺報價測試","signal":"穩 · 按計畫檢查","coverageStatus":"ok","verdict":"今天先按既有計畫檢查。","evidenceBullets":[],"tags":[],"missingData":[]}]}
\`\`\``,
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [{ text: buildFallbackBrainResponse() }],
        }),
      })

    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow({
        analyzing: false,
        setAnalyzing: vi.fn(),
        setAnalyzeStep: vi.fn(),
        holdings: [
          {
            code: '9999',
            name: '缺報價測試',
            cost: 100,
            qty: 10,
            price: 100,
            pnl: 0,
            pct: 0,
            value: 1000,
          },
        ],
        losers: [
          {
            code: '9999',
            name: '缺報價測試',
            cost: 100,
            qty: 10,
            price: 100,
            pnl: 0,
            pct: null,
            value: 1000,
          },
        ],
        newsEvents: [],
        defaultNewsEvents: [],
        analysisHistory: [],
        strategyBrain: {
          rules: [],
          candidateRules: [],
          lessons: [],
          commonMistakes: [],
          stats: {},
        },
        portfolioNotes: {},
        reversalConditions: {},
        reportRefreshMeta: {},
        todayRefreshKey: '2026-04-02',
        dossierByCode: new Map([
          [
            '9999',
            {
              code: '9999',
              name: '缺報價測試',
              position: {
                qty: 10,
                cost: 100,
                price: 100,
                pnl: 0,
                pct: null,
                value: 1000,
                type: 'stock',
              },
              finmind: null,
            },
          ],
        ]),
        fetchStockDossierData: vi.fn(async () => ({})),
        getMarketQuotesForCodes: async () => ({
          9999: {
            price: 100,
            yesterday: null,
            change: null,
            changePct: null,
            asOf: '2026-04-02',
            fetchedAt: '2026-04-02T13:40:00+08:00',
          },
        }),
        resolveHoldingPrice: (holding) => holding.price,
        getHoldingUnrealizedPnl: (holding) => holding.pnl,
        getHoldingReturnPct: (holding) => holding.pct,
        buildDailyHoldingDossierContext: () => 'quote-change-missing',
        formatPortfolioNotesContext: () => '筆記',
        formatBrainChecklistsForPrompt: () => '無',
        formatBrainRulesForValidationPrompt: () => '無',
        normalizeStrategyBrain: (value) =>
          value || { rules: [], candidateRules: [], lessons: [], commonMistakes: [], stats: {} },
        createEmptyBrainAudit: () => ({ validatedRules: [], staleRules: [], invalidatedRules: [] }),
        ensureBrainAuditCoverage: (brainAudit) => brainAudit,
        enforceTaiwanHardGatesOnBrainAudit: (brainAudit) => brainAudit,
        mergeBrainWithAuditLifecycle: (rawBrain) => rawBrain,
        appendBrainValidationCases: (prev) => prev,
        normalizeHoldings: (rows) => rows,
        isClosedEvent: () => false,
        toSlashDate: () => '2026/04/02',
        setDailyReport,
        setAnalysisHistory: vi.fn(),
        setStrategyBrain: vi.fn(),
        setBrainValidation: vi.fn(),
        setHoldings: vi.fn(),
        setLastUpdate: vi.fn(),
        setSaved: vi.fn(),
        refreshAnalystReportsRef: { current: vi.fn(async () => false) },
      })
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'auto-confirm' })
    })

    const finalReport = setDailyReport.mock.calls.at(-1)[0]
    expect(finalReport).toMatchObject({
      aiError: null,
      aiInsight: expect.stringContaining('報價漲跌資料缺漏時仍完成 AI 分析'),
      totalTodayPnl: null,
      pricedTodayPnlCount: 0,
      missingTodayPnlCount: 1,
    })
    expect(fetchMock).toHaveBeenCalledTimes(5)
  })

  it('normalizes analyze auth failures and clears stale aiError when retry starts', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          content: [{ text: '[]' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        clone() {
          return {
            text: async () => JSON.stringify({ detail: 'Missing or invalid auth claim' }),
          }
        },
        json: async () => ({
          code: 'missing_auth_claim',
          detail: 'Missing or invalid auth claim',
        }),
      })

    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow({
        analyzing: false,
        setAnalyzing: vi.fn(),
        setAnalyzeStep: vi.fn(),
        holdings: [
          {
            code: '2330',
            name: '台積電',
            cost: 900,
            qty: 1,
            price: 905,
            pnl: 5,
            pct: 0.56,
            value: 905,
          },
        ],
        losers: [],
        newsEvents: [],
        defaultNewsEvents: [],
        analysisHistory: [],
        strategyBrain: {
          rules: [],
          candidateRules: [],
          lessons: [],
          commonMistakes: [],
          stats: {},
        },
        portfolioNotes: {},
        reversalConditions: {},
        reportRefreshMeta: {},
        todayRefreshKey: '2026-04-02',
        dossierByCode: new Map([
          [
            '2330',
            {
              code: '2330',
              name: '台積電',
              position: {
                qty: 1,
                cost: 900,
                price: 905,
                pnl: 5,
                pct: 0.56,
                value: 905,
                type: 'stock',
              },
              finmind: null,
            },
          ],
        ]),
        fetchStockDossierData: vi.fn(async () => ({})),
        getMarketQuotesForCodes: async () => ({
          2330: {
            price: 905,
            yesterday: 900,
            change: 5,
            changePct: 0.56,
            asOf: '2026-04-02',
            fetchedAt: '2026-04-02T13:40:00+08:00',
          },
        }),
        resolveHoldingPrice: (holding) => holding.price,
        getHoldingUnrealizedPnl: (holding) => holding.pnl,
        getHoldingReturnPct: (holding) => holding.pct,
        buildDailyHoldingDossierContext: () => 'auth-failure-test',
        formatPortfolioNotesContext: () => '筆記',
        formatBrainChecklistsForPrompt: () => '無',
        formatBrainRulesForValidationPrompt: () => '無',
        normalizeStrategyBrain: (value) =>
          value || { rules: [], candidateRules: [], lessons: [], commonMistakes: [], stats: {} },
        createEmptyBrainAudit: () => ({ validatedRules: [], staleRules: [], invalidatedRules: [] }),
        ensureBrainAuditCoverage: (brainAudit) => brainAudit,
        enforceTaiwanHardGatesOnBrainAudit: (brainAudit) => brainAudit,
        mergeBrainWithAuditLifecycle: (rawBrain) => rawBrain,
        appendBrainValidationCases: (prev) => prev,
        normalizeHoldings: (rows) => rows,
        isClosedEvent: () => false,
        toSlashDate: () => '2026/04/02',
        setDailyReport,
        setAnalysisHistory: vi.fn(),
        setStrategyBrain: vi.fn(),
        setBrainValidation: vi.fn(),
        setHoldings: vi.fn(),
        setLastUpdate: vi.fn(),
        setSaved: vi.fn(),
        refreshAnalystReportsRef: { current: vi.fn(async () => false) },
      })
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'auto-confirm' })
    })

    const clearUpdater = setDailyReport.mock.calls[0][0]
    expect(clearUpdater({ id: 'prev', aiInsight: '舊摘要', aiError: 'old error' })).toEqual({
      id: 'prev',
      aiInsight: '舊摘要',
      aiError: null,
    })

    const finalReport = setDailyReport.mock.calls.at(-1)[0]
    expect(finalReport.aiError).toEqual({
      message: '需要重新登入後才能開始 AI 分析。',
      status: 401,
      code: 'missing_auth_claim',
    })
    expect(finalReport.aiError.message).not.toMatch(/Missing|invalid|claim|Error:/i)
  })

  it('stores empty analyze responses as normalized public aiError objects', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' })

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          content: [{ text: '[]' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [],
        }),
      })

    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const setAnalysisHistory = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({ setDailyReport, setAnalysisHistory })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'auto-confirm' })
    })

    const finalReport = setDailyReport.mock.calls.at(-1)[0]
    expect(finalReport.aiError).toMatchObject({
      message: ANALYZE_EMPTY_TEXT_MESSAGE,
      status: null,
      code: null,
      publicMessage: ANALYZE_EMPTY_TEXT_MESSAGE,
    })
    expect(finalReport._diagnosticOnly).toBe(true)
    const historyUpdater = setAnalysisHistory.mock.calls.at(-1)[0]
    expect(historyUpdater([])[0]._diagnosticOnly).toBe(true)
    expect(finalReport.aiError.message).not.toBe('AI 分析暫時沒有完成，請稍後再試。')
    expect(typeof finalReport.aiError).toBe('object')
  })

  it('keeps retryCount=0 for a first failed manual attempt', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-02T10:00:00.000Z'))
    vi.stubGlobal('location', { hostname: 'localhost' })
    stubFailedAnalyzeFetch()

    const setDailyReport = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(createMinimalDailyWorkflowOptions({ setDailyReport }))
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls.at(-1)[0]
    expect(finalReport).toMatchObject({
      analysisStatus: 'failed',
      retryCount: 0,
      retryable: true,
    })
    expect(finalReport.lastRetryAt).toBe(Date.parse('2026-04-02T10:00:00.000Z'))
  })

  it('increments retryCount when a manual run retries an existing same-day failure', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-02T10:05:00.000Z'))
    vi.stubGlobal('location', { hostname: 'localhost' })
    stubFailedAnalyzeFetch()

    const setDailyReport = vi.fn()
    const existingFailedReport = {
      id: 'failed-2026-04-02',
      date: '2026/04/02',
      analysisStatus: 'failed',
      retryCount: 0,
      retryable: true,
      lastRetryAt: Date.parse('2026-04-02T09:30:00.000Z'),
    }
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          analysisHistory: [existingFailedReport],
          setDailyReport,
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls.at(-1)[0]
    expect(finalReport).toMatchObject({
      analysisStatus: 'failed',
      retryCount: 1,
      retryable: true,
    })
    expect(finalReport.lastRetryAt).toBe(Date.parse('2026-04-02T10:05:00.000Z'))
  })

  it('continues incrementing retryCount for auto-retry failures', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-02T10:10:00.000Z'))
    vi.stubGlobal('location', { hostname: 'localhost' })
    stubFailedAnalyzeFetch()

    const setDailyReport = vi.fn()
    const existingFailedReport = {
      id: 'failed-2026-04-02',
      date: '2026/04/02',
      analysisStatus: 'failed',
      retryCount: 1,
      retryable: true,
      lastRetryAt: Date.parse('2026-04-02T10:05:00.000Z'),
    }
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          analysisHistory: [existingFailedReport],
          setDailyReport,
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'auto-retry' })
    })

    const finalReport = setDailyReport.mock.calls.at(-1)[0]
    expect(finalReport).toMatchObject({
      analysisStatus: 'failed',
      retryCount: 2,
      retryable: true,
    })
    expect(finalReport.lastRetryAt).toBe(Date.parse('2026-04-02T10:10:00.000Z'))
  })

  it('takes malformed persisted validCount through all gates and writes exactly three failed retries', async () => {
    vi.useFakeTimers()
    const startedAt = Date.parse('2026-04-02T10:00:00.000Z')
    vi.setSystemTime(startedAt)
    vi.stubGlobal('location', { hostname: 'localhost' })

    const malformedMeta = {
      contractEnabled: true,
      targetCount: 1,
      validCount: true,
      source: 'ai-stock-signals',
    }
    const persistedReport = {
      id: 'malformed-ai-meta',
      date: '2026/04/02',
      analysisStage: 't1-confirmed',
      aiInsight: 'AI 摘要存在，但個股 meta 型別錯誤。',
      stockSignalMeta: malformedMeta,
      retryCount: 0,
      lastRetryAt: startedAt,
    }

    expect(
      inferAnalysisStatus({ aiInsight: persistedReport.aiInsight, stockSignalMeta: malformedMeta })
    ).toBe('failed')
    expect(getReportUsableTier({ ...persistedReport, analysisStatus: 'succeeded' })).toBe(
      DAILY_REPORT_USABLE_TIER.SUMMARY
    )
    expect(isSemanticFailure({ meta: malformedMeta })).toBe(true)
    expect(normalizeDailyReportEntry(persistedReport)).toMatchObject({
      analysisStatus: 'failed',
      retryCount: 0,
      retryable: true,
      stockSignalMeta: { targetCount: 1, validCount: null },
    })

    let analyzePhase = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input)
        if (url.includes('/api/twse')) {
          analyzePhase = 0
          return { json: async () => ({}) }
        }
        if (url.includes('/api/analyze')) {
          analyzePhase += 1
          if (analyzePhase === 1) {
            return { ok: true, json: async () => ({ content: [{ text: '[]' }] }) }
          }
          return { ok: true, json: async () => ({ content: [] }) }
        }
        throw new Error(`unexpected fetch: ${url}`)
      })
    )

    const baseOptions = createMinimalDailyWorkflowOptions({
      activePortfolioId: 'secondary',
      toSlashDate: () => '2026/04/02',
    })
    const { result } = renderHook(() => {
      const [dailyReport, setDailyReport] = useState(persistedReport)
      const [analysisHistory, setAnalysisHistory] = useState([persistedReport])
      const [analyzing, setAnalyzing] = useState(false)
      const workflow = useDailyAnalysisWorkflow({
        ...baseOptions,
        dailyReport,
        analysisHistory,
        analyzing,
        setAnalyzing,
        setDailyReport,
        setAnalysisHistory,
      })
      return { ...workflow, dailyReport, analysisHistory }
    })

    const persistedStates = []
    for (const delay of [5 * 60 * 1000, 20 * 60 * 1000, 60 * 60 * 1000]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delay)
        await flushAsyncEffects(80)
      })
      persistedStates.push({
        analysisStatus: result.current.dailyReport.analysisStatus,
        validCount: result.current.dailyReport.stockSignalMeta.validCount,
        retryCount: result.current.dailyReport.retryCount,
        retryable: result.current.dailyReport.retryable,
        diagnosticOnly: result.current.dailyReport._diagnosticOnly,
      })
    }

    expect(persistedStates).toEqual([
      {
        analysisStatus: 'failed',
        validCount: 0,
        retryCount: 1,
        retryable: true,
        diagnosticOnly: true,
      },
      {
        analysisStatus: 'failed',
        validCount: 0,
        retryCount: 2,
        retryable: true,
        diagnosticOnly: true,
      },
      {
        analysisStatus: 'failed',
        validCount: 0,
        retryCount: 3,
        retryable: false,
        diagnosticOnly: true,
      },
    ])
    expect(result.current.analysisHistory[0]).toMatchObject({
      analysisStatus: 'failed',
      retryCount: 3,
      retryable: false,
      _diagnosticOnly: true,
      stockSignalMeta: { targetCount: 1, validCount: 0 },
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000)
      await flushAsyncEffects(20)
    })
    expect(result.current.dailyReport.retryCount).toBe(3)
    expect(result.current.dailyReport.retryable).toBe(false)
  })

  it('keeps a simple stock report preliminary before the margin publish window', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-10T09:00:00.000Z'))
    vi.stubGlobal('location', { hostname: 'localhost' })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: buildAnalysisResponse({
                text: '資料確認測試。',
                withBrainUpdate: true,
              }),
            },
          ],
        }),
      })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-10', foreign: 120, investment: 10 }],
      valuation: [{ date: '2026-04-10', per: 18.2, pbr: 3.1 }],
      margin: [],
      shareholding: [{ date: '2026-04-10', foreignShareRatio: 61.5 }],
    }))

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          todayRefreshKey: '2026-04-10',
          toSlashDate: () => '2026/04/10',
          fetchStockDossierData,
          setDailyReport,
          getMarketQuotesForCodes: async () => ({
            2330: {
              price: 950,
              yesterday: 940,
              change: 10,
              changePct: 1.06,
              asOf: '2026-04-10',
              fetchedAt: '2026-04-10T13:40:00+08:00',
            },
          }),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls.at(-1)[0]
    expect(finalReport).toMatchObject({
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      finmindConfirmation: {
        status: 'preliminary',
        confirmedDatasets: 3,
        totalDatasets: 3,
        applicableDatasets: 4,
        waitingDatasets: 1,
        pendingCodes: ['2330'],
      },
    })
    expect(finalReport._diagnosticOnly).toBeUndefined()
    expect(finalReport.finmindConfirmation.coverage[0].datasets.margin).toMatchObject({
      status: 'waiting_for_publish',
      publishCutoffTpe: '2026-04-10T21:00:00+08:00',
    })
  })

  it('confirms an ETF-only report immediately when only institutional data applies', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-10T09:00:00.000Z'))
    vi.stubGlobal('location', { hostname: 'localhost' })
    stubDailyAnalysisFetch()

    const setDailyReport = vi.fn()
    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-10', foreign: 120, investment: 10 }],
      valuation: [],
      margin: [],
      shareholding: [],
    }))

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          holdings: [
            {
              code: '00637L',
              name: '元大滬深300正2',
              cost: 19,
              qty: 10,
              price: 20,
              pnl: 10,
              pct: 5.26,
              value: 200,
              type: 'ETF',
            },
          ],
          todayRefreshKey: '2026-04-10',
          toSlashDate: () => '2026/04/10',
          dossierByCode: new Map([
            [
              '00637L',
              {
                code: '00637L',
                name: '元大滬深300正2',
                position: {
                  qty: 10,
                  cost: 19,
                  price: 20,
                  pnl: 10,
                  pct: 5.26,
                  value: 200,
                  type: 'ETF',
                },
                finmind: null,
              },
            ],
          ]),
          fetchStockDossierData,
          setDailyReport,
          getMarketQuotesForCodes: async () => ({
            '00637L': {
              price: 20,
              yesterday: 19.8,
              change: 0.2,
              changePct: 1.01,
              asOf: '2026-04-10',
              fetchedAt: '2026-04-10T13:40:00+08:00',
            },
          }),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls.at(-1)[0]
    expect(finalReport).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      finmindConfirmation: {
        status: 'confirmed',
        confirmedDatasets: 1,
        totalDatasets: 1,
        applicableDatasets: 1,
        notApplicableDatasets: 3,
        pendingCodes: [],
      },
    })
    expect(finalReport.finmindConfirmation.coverage[0].datasets.margin).toMatchObject({
      status: 'not_applicable',
      reason: 'instrument_type_not_applicable',
    })
  })

  it('confirms a simple stock report after all daily datasets are current at 22:00', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-10T14:00:00.000Z'))
    vi.stubGlobal('location', { hostname: 'localhost' })
    stubDailyAnalysisFetch()

    const setDailyReport = vi.fn()
    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-10', foreign: 120, investment: 10 }],
      valuation: [{ date: '2026-04-10', per: 18.2, pbr: 3.1 }],
      margin: [{ date: '2026-04-10', marginBalance: 1200 }],
      shareholding: [{ date: '2026-04-10', foreignShareRatio: 61.5 }],
    }))

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          todayRefreshKey: '2026-04-10',
          toSlashDate: () => '2026/04/10',
          fetchStockDossierData,
          setDailyReport,
          getMarketQuotesForCodes: async () => ({
            2330: {
              price: 950,
              yesterday: 940,
              change: 10,
              changePct: 1.06,
              asOf: '2026-04-10',
              fetchedAt: '2026-04-10T13:40:00+08:00',
            },
          }),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls.at(-1)[0]
    expect(finalReport).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      finmindConfirmation: {
        status: 'confirmed',
        confirmedDatasets: 4,
        totalDatasets: 4,
        applicableDatasets: 4,
        waitingDatasets: 0,
        pendingCodes: [],
      },
    })
  })

  it('confirms a simple stock report when shareholding is missing but required datasets are current', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-10T14:00:00.000Z'))
    vi.stubGlobal('location', { hostname: 'localhost' })
    stubDailyAnalysisFetch()

    const setDailyReport = vi.fn()
    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-10', foreign: 120, investment: 10 }],
      valuation: [{ date: '2026-04-10', per: 18.2, pbr: 3.1 }],
      margin: [{ date: '2026-04-10', marginBalance: 1200 }],
      shareholding: [],
    }))

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          todayRefreshKey: '2026-04-10',
          toSlashDate: () => '2026/04/10',
          fetchStockDossierData,
          setDailyReport,
          getMarketQuotesForCodes: async () => ({
            2330: {
              price: 950,
              yesterday: 940,
              change: 10,
              changePct: 1.06,
              asOf: '2026-04-10',
              fetchedAt: '2026-04-10T13:40:00+08:00',
            },
          }),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls.at(-1)[0]
    expect(finalReport).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      finmindConfirmation: {
        status: 'confirmed',
        coreConfirmed: true,
        fullConfirmed: false,
        confirmedDatasets: 3,
        applicableDatasets: 4,
        requiredConfirmedDatasets: 3,
        requiredApplicableDatasets: 3,
        pendingCodes: ['2330'],
        shareholdingPendingCodes: ['2330'],
      },
    })
  })

  it('upgrades a same-day preliminary report into a confirmed rerun with cache-stale-only FinMind hydration', async () => {
    vi.setSystemTime(new Date('2026-04-10T14:00:00+08:00'))
    vi.stubGlobal('location', { hostname: 'localhost' })

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          content: [{ text: '[]' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: `## 今日總結
已用日終資料確認。`,
            },
          ],
        }),
      })

    vi.stubGlobal('fetch', fetchMock)

    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-10', foreign: 120, investment: 10 }],
      valuation: [{ date: '2026-04-10', per: 18.2, pbr: 3.1 }],
      margin: [
        { date: '2026-04-10', marginBalance: 1200 },
        { date: '2026-04-09', marginBalance: 1180 },
      ],
      revenue: [{ revenueMonth: '2026/03', revenueYoY: 12, revenueMoM: 3 }],
      balanceSheet: [{ date: '2025-12-31', totalAssets: 120000, totalLiabilities: 52000 }],
      cashFlow: [
        { date: '2025-12-31', operatingCF: 18000, investingCF: -3200, financingCF: -1400 },
      ],
      shareholding: [
        { date: '2026-04-10', foreignShareRatio: 61.5 },
        { date: '2026-04-09', foreignShareRatio: 61.1 },
      ],
    }))

    const existingTodayReport = {
      id: 101,
      date: '2026/04/10',
      time: '14:02',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      analysisVersion: 1,
      finmindConfirmation: {
        expectedMarketDate: '2026-04-10',
        status: 'preliminary',
        pendingCodes: ['2330'],
      },
    }

    const setDailyReport = vi.fn()
    const setAnalysisHistory = vi.fn()

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow({
        analyzing: false,
        setAnalyzing: vi.fn(),
        setAnalyzeStep: vi.fn(),
        holdings: [
          {
            code: '2330',
            name: '台積電',
            cost: 900,
            qty: 1,
            price: 905,
            pnl: 5,
            pct: 0.56,
            value: 905,
          },
        ],
        losers: [],
        newsEvents: [],
        defaultNewsEvents: [],
        analysisHistory: [existingTodayReport],
        strategyBrain: {
          rules: [],
          candidateRules: [],
          lessons: [],
          commonMistakes: [],
          stats: {},
        },
        portfolioNotes: {},
        reversalConditions: {},
        reportRefreshMeta: {},
        todayRefreshKey: '2026-04-10',
        dossierByCode: new Map([
          [
            '2330',
            {
              code: '2330',
              name: '台積電',
              position: {
                qty: 1,
                cost: 900,
                price: 905,
                pnl: 5,
                pct: 0.56,
                value: 905,
                type: 'stock',
              },
              finmind: null,
            },
          ],
        ]),
        fetchStockDossierData,
        getMarketQuotesForCodes: async () => ({
          2330: {
            price: 950,
            yesterday: 940,
            change: 10,
            changePct: 1.06,
            asOf: '2026-04-10',
            fetchedAt: '2026-04-10T13:40:00+08:00',
          },
        }),
        resolveHoldingPrice: (holding) => holding.price,
        getHoldingUnrealizedPnl: (holding) => holding.pnl,
        getHoldingReturnPct: (holding) => holding.pct,
        buildDailyHoldingDossierContext: () => 'finmind=ready',
        formatPortfolioNotesContext: () => '筆記',
        formatBrainChecklistsForPrompt: () => '無',
        formatBrainRulesForValidationPrompt: () => '無',
        normalizeStrategyBrain: (value) =>
          value || { rules: [], candidateRules: [], lessons: [], commonMistakes: [], stats: {} },
        createEmptyBrainAudit: () => ({ validatedRules: [], staleRules: [], invalidatedRules: [] }),
        ensureBrainAuditCoverage: (brainAudit) => brainAudit,
        enforceTaiwanHardGatesOnBrainAudit: (brainAudit) => brainAudit,
        mergeBrainWithAuditLifecycle: (rawBrain) => rawBrain,
        appendBrainValidationCases: (prev) => prev,
        normalizeHoldings: (rows) => rows,
        isClosedEvent: () => false,
        toSlashDate: () => '2026/04/10',
        setDailyReport,
        setAnalysisHistory,
        setStrategyBrain: vi.fn(),
        setBrainValidation: vi.fn(),
        setHoldings: vi.fn(),
        setLastUpdate: vi.fn(),
        setSaved: vi.fn(),
        refreshAnalystReportsRef: { current: vi.fn(async () => false) },
      })
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    expect(fetchStockDossierData).toHaveBeenCalledWith(
      '2330',
      expect.objectContaining({
        datasetKeys: FINMIND_PROMPT_DATASET_KEYS,
        forceFresh: {
          institutional: 'cache-stale-only',
          valuation: 'cache-stale-only',
          margin: 'cache-stale-only',
          revenue: false,
          financials: false,
          balanceSheet: false,
          cashFlow: false,
          shareholding: 'cache-stale-only',
        },
      })
    )
    expect(fetchStockDossierData.mock.calls.at(-1)[1].datasetKeys).toContain('financials')

    const finalReport = setDailyReport.mock.calls.at(-1)[0]
    expect(finalReport).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      analysisVersion: 2,
      rerunReason: 'finmind-confirmed',
      ritualMode: expect.objectContaining({
        triggerSource: 'manual',
        status: 'confirmed-rerun',
      }),
      finmindConfirmation: expect.objectContaining({
        expectedMarketDate: '2026-04-10',
        status: 'confirmed',
        pendingCodes: [],
      }),
    })

    const historyUpdater = setAnalysisHistory.mock.calls[0][0]
    const nextHistory = historyUpdater([existingTodayReport])
    expect(nextHistory[0]).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisVersion: 2,
    })
    expect(nextHistory[1]).toMatchObject({
      id: 101,
      analysisStage: 't0-preliminary',
    })
  })

  it('schedules a non-owner preliminary report retry at 21:30 TPE', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-11T09:00:00.000Z'))

    const existingTodayReport = createTodayPreliminaryReport()
    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-11', foreign: 120 }],
      valuation: [{ date: '2026-04-11', per: 18.2 }],
      margin: [],
      shareholding: [{ date: '2026-04-11', foreignShareRatio: 61.5 }],
    }))

    renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          activePortfolioId: 'family',
          dailyReport: existingTodayReport,
          analysisHistory: [existingTodayReport],
          todayRefreshKey: '2026-04-11',
          toSlashDate: () => '2026/04/11',
          fetchStockDossierData,
        })
      )
    )

    const delayMs =
      Date.parse('2026-04-11T21:30:00+08:00') - Date.parse('2026-04-11T17:00:00+08:00')
    expect(vi.getTimerCount()).toBe(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(delayMs - 1)
    })
    expect(fetchStockDossierData).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(fetchStockDossierData).toHaveBeenCalledWith(
      '2330',
      expect.objectContaining({ forceFresh: true })
    )
  })

  it('immediately retries a non-owner preliminary report after the 21:30 TPE cutoff', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-11T14:00:00.000Z'))

    const existingTodayReport = createTodayPreliminaryReport()
    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-11', foreign: 120 }],
      valuation: [{ date: '2026-04-11', per: 18.2 }],
      margin: [],
      shareholding: [{ date: '2026-04-11', foreignShareRatio: 61.5 }],
    }))

    renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          activePortfolioId: 'family',
          dailyReport: existingTodayReport,
          analysisHistory: [existingTodayReport],
          todayRefreshKey: '2026-04-11',
          toSlashDate: () => '2026/04/11',
          fetchStockDossierData,
        })
      )
    )

    await act(async () => {
      await flushAsyncEffects()
    })

    expect(vi.getTimerCount()).toBe(0)
    expect(fetchStockDossierData).toHaveBeenCalledWith(
      '2330',
      expect.objectContaining({ forceFresh: true })
    )
  })

  it('cancels a scheduled non-owner retry on unmount', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-11T09:00:00.000Z'))

    const existingTodayReport = createTodayPreliminaryReport()
    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-11', foreign: 120 }],
      valuation: [{ date: '2026-04-11', per: 18.2 }],
      margin: [],
      shareholding: [{ date: '2026-04-11', foreignShareRatio: 61.5 }],
    }))

    const { unmount } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          activePortfolioId: 'family',
          dailyReport: existingTodayReport,
          analysisHistory: [existingTodayReport],
          todayRefreshKey: '2026-04-11',
          toSlashDate: () => '2026/04/11',
          fetchStockDossierData,
        })
      )
    )

    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60 * 60 * 1000)
    })
    expect(fetchStockDossierData).not.toHaveBeenCalled()
  })

  it('upgrades a non-owner preliminary report to t1-confirmed when the scheduled retry succeeds', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-10T14:00:00.000Z'))
    vi.stubGlobal('location', { hostname: 'localhost' })
    stubDailyAnalysisFetch('## 今日總結\n已自動補跑資料確認版。')

    const existingTodayReport = createTodayPreliminaryReport({
      date: '2026/04/10',
      finmindConfirmation: {
        expectedMarketDate: '2026-04-10',
        status: 'preliminary',
        pendingCodes: ['2330'],
      },
    })
    const setDailyReport = vi.fn()
    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-10', foreign: 120, investment: 10 }],
      valuation: [{ date: '2026-04-10', per: 18.2, pbr: 3.1 }],
      margin: [{ date: '2026-04-10', marginBalance: 1200 }],
      shareholding: [{ date: '2026-04-10', foreignShareRatio: 61.5 }],
      revenue: [{ revenueMonth: '2026/03', revenueYoY: 12, revenueMoM: 3 }],
      balanceSheet: [{ date: '2025-12-31', totalAssets: 120000 }],
      cashFlow: [{ date: '2025-12-31', operatingCF: 18000 }],
    }))

    renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          activePortfolioId: 'family',
          dailyReport: existingTodayReport,
          analysisHistory: [existingTodayReport],
          todayRefreshKey: '2026-04-10',
          toSlashDate: () => '2026/04/10',
          fetchStockDossierData,
          setDailyReport,
          getMarketQuotesForCodes: async () => ({
            2330: {
              price: 950,
              yesterday: 940,
              change: 10,
              changePct: 1.06,
              asOf: '2026-04-10',
              fetchedAt: '2026-04-10T13:40:00+08:00',
            },
          }),
          buildDailyHoldingDossierContext: () => 'finmind=ready',
        })
      )
    )

    await act(async () => {
      await flushAsyncEffects(60)
    })

    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisVersion: 2,
      rerunReason: 'finmind-auto-confirmed',
      ritualMode: expect.objectContaining({
        triggerSource: 'auto-confirm',
        status: 'confirmed-rerun',
      }),
    })
  })

  it('auto-confirm path reuses a dossier cache newer than 6h', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-11T14:00:00.000Z'))
    installLocalStorage({
      'fm-cache-route-shareholding-2330-2026-04-01-2026-04-11': JSON.stringify({
        data: [{ row: 1 }],
        ts: Date.now() - 4 * 60 * 60 * 1000,
      }),
    })

    const existingTodayReport = createTodayPreliminaryReport()
    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-10', foreign: 120 }],
      valuation: [{ date: '2026-04-10', per: 18.2 }],
      margin: [{ date: '2026-04-10', marginBalance: 1200 }],
      shareholding: [{ date: '2026-04-10', foreignShareRatio: 61.5 }],
    }))

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          dailyReport: existingTodayReport,
          analysisHistory: [existingTodayReport],
          todayRefreshKey: '2026-04-11',
          toSlashDate: () => '2026/04/11',
          fetchStockDossierData,
        })
      )
    )

    let autoResult
    await act(async () => {
      autoResult = await result.current.maybeAutoConfirmDailyReport(existingTodayReport)
    })

    expect(autoResult).toMatchObject({
      status: 'waiting',
      reason: 'datasets-not-ready',
    })
    expect(fetchStockDossierData).toHaveBeenCalledWith(
      '2330',
      expect.objectContaining({ forceFresh: false })
    )
  })

  it('auto-confirm path forces fresh when no dossier cache exists', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-11T14:00:00.000Z'))
    installLocalStorage()

    const existingTodayReport = createTodayPreliminaryReport()
    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-10', foreign: 120 }],
      valuation: [{ date: '2026-04-10', per: 18.2 }],
      margin: [{ date: '2026-04-10', marginBalance: 1200 }],
      shareholding: [{ date: '2026-04-10', foreignShareRatio: 61.5 }],
    }))

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          dailyReport: existingTodayReport,
          analysisHistory: [existingTodayReport],
          todayRefreshKey: '2026-04-11',
          toSlashDate: () => '2026/04/11',
          fetchStockDossierData,
        })
      )
    )

    let autoResult
    await act(async () => {
      autoResult = await result.current.maybeAutoConfirmDailyReport(existingTodayReport)
    })

    expect(autoResult).toMatchObject({
      status: 'waiting',
      reason: 'datasets-not-ready',
    })
    expect(fetchStockDossierData).toHaveBeenCalledWith(
      '2330',
      expect.objectContaining({ forceFresh: true })
    )
  })

  it('auto-confirm path keeps waiting when required margin data is missing', async () => {
    installLocalStorage()

    const existingTodayReport = createTodayPreliminaryReport()
    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-11', foreign: 120 }],
      valuation: [{ date: '2026-04-11', per: 18.2 }],
      margin: [],
      shareholding: [{ date: '2026-04-11', foreignShareRatio: 61.5 }],
    }))

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          dailyReport: existingTodayReport,
          analysisHistory: [existingTodayReport],
          todayRefreshKey: '2026-04-11',
          toSlashDate: () => '2026/04/11',
          fetchStockDossierData,
        })
      )
    )

    let autoResult
    await act(async () => {
      autoResult = await result.current.maybeAutoConfirmDailyReport(existingTodayReport)
    })

    expect(autoResult).toMatchObject({
      status: 'waiting',
      reason: 'datasets-not-ready',
      confirmation: expect.objectContaining({
        status: 'preliminary',
        coreConfirmed: false,
        requiredConfirmedDatasets: 2,
        requiredApplicableDatasets: 3,
        pendingCodes: ['2330'],
      }),
    })
  })

  it('auto-confirm path surfaces probe failures instead of dropping rejected results', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-11T14:00:00.000Z'))
    installLocalStorage()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const existingTodayReport = createTodayPreliminaryReport()
    const fetchStockDossierData = vi.fn(async () => {
      throw new Error('quota upper limit reached')
    })

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          dailyReport: existingTodayReport,
          analysisHistory: [existingTodayReport],
          todayRefreshKey: '2026-04-11',
          toSlashDate: () => '2026/04/11',
          fetchStockDossierData,
        })
      )
    )

    let autoResult
    await act(async () => {
      autoResult = await result.current.maybeAutoConfirmDailyReport(existingTodayReport)
    })

    expect(autoResult).toMatchObject({
      status: 'waiting',
      reason: 'probe-failed',
      failedCodes: ['2330'],
    })
    expect(warnSpy).toHaveBeenCalledWith(
      'FinMind auto-confirm probe failed; keeping preliminary report pending.',
      expect.objectContaining({
        failedProbes: [expect.objectContaining({ code: '2330' })],
      })
    )
  })

  it('auto-confirms a same-day preliminary report after a successful probe and marks the rerun source', async () => {
    vi.setSystemTime(new Date('2026-04-10T14:00:00+08:00'))
    vi.stubGlobal('location', { hostname: 'localhost' })

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          content: [{ text: '[]' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              text: `## 今日總結
已自動補跑資料確認版。`,
            },
          ],
        }),
      })

    vi.stubGlobal('fetch', fetchMock)

    const fetchStockDossierData = vi.fn().mockResolvedValue({
      institutional: [{ date: '2026-04-10', foreign: 120, investment: 10 }],
      valuation: [{ date: '2026-04-10', per: 18.2, pbr: 3.1 }],
      margin: [{ date: '2026-04-10', marginBalance: 1200 }],
      shareholding: [],
      revenue: [{ revenueMonth: '2026/03', revenueYoY: 12, revenueMoM: 3 }],
      balanceSheet: [{ date: '2025-12-31', totalAssets: 120000 }],
      cashFlow: [{ date: '2025-12-31', operatingCF: 18000 }],
    })

    const existingTodayReport = {
      id: 101,
      date: '2026/04/10',
      time: '14:02',
      totalTodayPnl: 18,
      changes: [{ code: '2330', name: '台積電', price: 950, totalPnl: 50, totalPct: 5 }],
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      analysisVersion: 1,
      finmindConfirmation: {
        expectedMarketDate: '2026-04-10',
        status: 'preliminary',
        pendingCodes: ['2330'],
      },
    }

    const setDailyReport = vi.fn()

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow({
        analyzing: false,
        setAnalyzing: vi.fn(),
        setAnalyzeStep: vi.fn(),
        holdings: [
          {
            code: '2330',
            name: '台積電',
            cost: 900,
            qty: 1,
            price: 905,
            pnl: 5,
            pct: 0.56,
            value: 905,
          },
        ],
        losers: [],
        newsEvents: [],
        defaultNewsEvents: [],
        analysisHistory: [existingTodayReport],
        strategyBrain: {
          rules: [],
          candidateRules: [],
          lessons: [],
          commonMistakes: [],
          stats: {},
        },
        portfolioNotes: {},
        reversalConditions: {},
        reportRefreshMeta: {},
        todayRefreshKey: '2026-04-10',
        dossierByCode: new Map([
          [
            '2330',
            {
              code: '2330',
              name: '台積電',
              position: {
                qty: 1,
                cost: 900,
                price: 905,
                pnl: 5,
                pct: 0.56,
                value: 905,
                type: 'stock',
              },
              finmind: null,
            },
          ],
        ]),
        fetchStockDossierData,
        getMarketQuotesForCodes: async () => ({
          2330: {
            price: 950,
            yesterday: 940,
            change: 10,
            changePct: 1.06,
            asOf: '2026-04-10',
            fetchedAt: '2026-04-10T13:40:00+08:00',
          },
        }),
        resolveHoldingPrice: (holding) => holding.price,
        getHoldingUnrealizedPnl: (holding) => holding.pnl,
        getHoldingReturnPct: (holding) => holding.pct,
        buildDailyHoldingDossierContext: () => 'finmind=ready',
        formatPortfolioNotesContext: () => '筆記',
        formatBrainChecklistsForPrompt: () => '無',
        formatBrainRulesForValidationPrompt: () => '無',
        normalizeStrategyBrain: (value) =>
          value || { rules: [], candidateRules: [], lessons: [], commonMistakes: [], stats: {} },
        createEmptyBrainAudit: () => ({ validatedRules: [], staleRules: [], invalidatedRules: [] }),
        ensureBrainAuditCoverage: (brainAudit) => brainAudit,
        enforceTaiwanHardGatesOnBrainAudit: (brainAudit) => brainAudit,
        mergeBrainWithAuditLifecycle: (rawBrain) => rawBrain,
        appendBrainValidationCases: (prev) => prev,
        normalizeHoldings: (rows) => rows,
        isClosedEvent: () => false,
        toSlashDate: () => '2026/04/10',
        setDailyReport,
        setAnalysisHistory: vi.fn(),
        setStrategyBrain: vi.fn(),
        setBrainValidation: vi.fn(),
        setHoldings: vi.fn(),
        setLastUpdate: vi.fn(),
        setSaved: vi.fn(),
        refreshAnalystReportsRef: { current: vi.fn(async () => false) },
      })
    )

    let autoResult
    await act(async () => {
      autoResult = await result.current.maybeAutoConfirmDailyReport(existingTodayReport)
    })

    expect(autoResult).toMatchObject({
      status: 'triggered',
      reason: 'confirmed-and-reran',
      confirmation: expect.objectContaining({
        status: 'confirmed',
        coreConfirmed: true,
        fullConfirmed: false,
        pendingCodes: ['2330'],
        shareholdingPendingCodes: ['2330'],
      }),
    })
    expect(fetchStockDossierData).toHaveBeenCalledWith(
      '2330',
      expect.objectContaining({ forceFresh: true })
    )
    const finalReport = setDailyReport.mock.calls.at(-1)[0]
    expect(finalReport).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisVersion: 2,
      rerunReason: 'finmind-auto-confirmed',
      ritualMode: expect.objectContaining({
        triggerSource: 'auto-confirm',
        status: 'confirmed-rerun',
      }),
    })
  })

  it('respects the auto-confirm cooldown when pending datasets are still not ready', async () => {
    const fetchStockDossierData = vi.fn(async () => ({
      institutional: [{ date: '2026-04-10', foreign: 120 }],
      valuation: [{ date: '2026-04-10', per: 18.2 }],
      margin: [{ date: '2026-04-10', marginBalance: 1200 }],
      shareholding: [{ date: '2026-04-10', foreignShareRatio: 61.5 }],
    }))

    const existingTodayReport = {
      id: 101,
      date: '2026/04/11',
      time: '14:02',
      changes: [{ code: '2330', name: '台積電' }],
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      analysisVersion: 1,
      finmindConfirmation: {
        expectedMarketDate: '2026-04-11',
        status: 'preliminary',
        pendingCodes: ['2330'],
      },
    }

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow({
        analyzing: false,
        setAnalyzing: vi.fn(),
        setAnalyzeStep: vi.fn(),
        holdings: [{ code: '2330', name: '台積電' }],
        losers: [],
        newsEvents: [],
        defaultNewsEvents: [],
        analysisHistory: [existingTodayReport],
        strategyBrain: {
          rules: [],
          candidateRules: [],
          lessons: [],
          commonMistakes: [],
          stats: {},
        },
        portfolioNotes: {},
        reversalConditions: {},
        reportRefreshMeta: {},
        todayRefreshKey: '2026-04-11',
        dossierByCode: new Map([['2330', { code: '2330', name: '台積電', finmind: null }]]),
        fetchStockDossierData,
        getMarketQuotesForCodes: async () => ({}),
        resolveHoldingPrice: () => 0,
        getHoldingUnrealizedPnl: () => 0,
        getHoldingReturnPct: () => 0,
        buildDailyHoldingDossierContext: () => '',
        formatPortfolioNotesContext: () => '',
        formatBrainChecklistsForPrompt: () => '',
        formatBrainRulesForValidationPrompt: () => '',
        normalizeStrategyBrain: (value) =>
          value || { rules: [], candidateRules: [], lessons: [], commonMistakes: [], stats: {} },
        createEmptyBrainAudit: () => ({ validatedRules: [], staleRules: [], invalidatedRules: [] }),
        ensureBrainAuditCoverage: (brainAudit) => brainAudit,
        enforceTaiwanHardGatesOnBrainAudit: (brainAudit) => brainAudit,
        mergeBrainWithAuditLifecycle: (_rawBrain, currentBrain) => currentBrain || {},
        appendBrainValidationCases: (prev) => prev,
        normalizeHoldings: (rows) => rows,
        isClosedEvent: () => false,
        toSlashDate: () => '2026/04/11',
        setDailyReport: vi.fn(),
        setAnalysisHistory: vi.fn(),
        setStrategyBrain: vi.fn(),
        setBrainValidation: vi.fn(),
        setHoldings: vi.fn(),
        setLastUpdate: vi.fn(),
        setSaved: vi.fn(),
        refreshAnalystReportsRef: { current: vi.fn(async () => false) },
      })
    )

    let firstResult
    let secondResult
    await act(async () => {
      firstResult = await result.current.maybeAutoConfirmDailyReport(existingTodayReport)
      secondResult = await result.current.maybeAutoConfirmDailyReport(existingTodayReport)
    })

    expect(firstResult).toMatchObject({
      status: 'waiting',
      reason: 'datasets-not-ready',
    })
    expect(secondResult).toMatchObject({
      status: 'cooldown',
      reason: 'probe-cooldown',
    })
    expect(fetchStockDossierData).toHaveBeenCalledTimes(1)
  })

  it('returns AI_NOT_CONFIGURED without writing report or history when AI key is missing', async () => {
    const payload = { code: AI_NOT_CONFIGURED_CODE, error: AI_NOT_CONFIGURED_MESSAGE }
    const fetchMock = vi.fn(async (input) => {
      if (String(input).includes('/api/analyze')) {
        return {
          ok: false,
          status: 503,
          headers: { get: () => 'application/json' },
          clone: () => ({ text: async () => JSON.stringify(payload) }),
          json: async () => payload,
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })
    vi.stubGlobal('fetch', fetchMock)

    const setDailyReport = vi.fn()
    const setAnalysisHistory = vi.fn()
    const setAnalyzing = vi.fn()
    const setAnalyzeStep = vi.fn()
    const setSaved = vi.fn()

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        createMinimalDailyWorkflowOptions({
          getMarketQuotesForCodes: async () => ({
            2330: {
              price: 905,
              yesterday: 900,
              change: 5,
              changePct: 0.56,
              asOf: '2026-04-02',
              fetchedAt: '2026-04-02T13:40:00+08:00',
            },
          }),
          canUseCloud: true,
          setDailyReport,
          setAnalysisHistory,
          setAnalyzing,
          setAnalyzeStep,
          setSaved,
        })
      )
    )

    let outcome
    await act(async () => {
      outcome = await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    expect(outcome).toMatchObject({ ok: false, reason: AI_NOT_CONFIGURED_CODE })
    expect(setDailyReport).not.toHaveBeenCalled()
    expect(setAnalysisHistory).not.toHaveBeenCalled()
    expect(setAnalyzing).toHaveBeenCalledWith(false)
    expect(setAnalyzeStep).toHaveBeenCalledWith('')
    expect(setSaved).toHaveBeenCalledWith(AI_NOT_CONFIGURED_MESSAGE)
    const saveCalls = fetchMock.mock.calls.filter(
      ([, init]) => typeof init?.body === 'string' && init.body.includes('save-analysis')
    )
    expect(saveCalls).toHaveLength(0)
  })
})
