import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDailyAnalysisWorkflow } from '../../src/hooks/useDailyAnalysisWorkflow.js'
import {
  getHoldingReturnPct,
  getHoldingUnrealizedPnl,
  resolveHoldingPrice,
} from '../../src/lib/holdings.js'

const FOUR_HOLDINGS = [
  {
    code: '2330',
    name: '甲股',
    qty: 100,
    cost: 900,
    price: 1000,
    value: 100000,
    pnl: 10000,
    pct: 11.11,
  },
  {
    code: '2317',
    name: '乙股',
    qty: 1000,
    cost: 180,
    price: 205,
    value: 205000,
    pnl: 25000,
    pct: 13.89,
  },
  {
    code: '2454',
    name: '丙股',
    qty: 100,
    cost: 950,
    price: 1050,
    value: 105000,
    pnl: 10000,
    pct: 10.53,
  },
  {
    code: '2308',
    name: '丁股',
    qty: 100,
    cost: 300,
    price: 320,
    value: 32000,
    pnl: 2000,
    pct: 6.67,
  },
]

// Closed moves sum to: 100*20 + 1000*20 + 100*100 + 100*15 = 2000 + 20000 + 10000 + 1500 = 33500
const FOUR_CLOSED_QUOTES = {
  2330: {
    price: 1000,
    yesterday: 980,
    change: 20,
    changePct: 2.04,
    asOf: '2026-12-29',
    fetchedAt: '2026-12-29T13:40:00+08:00',
  },
  2317: {
    price: 205,
    yesterday: 185,
    change: 20,
    changePct: 10.81,
    asOf: '2026-12-29',
    fetchedAt: '2026-12-29T13:40:00+08:00',
  },
  2454: {
    price: 1050,
    yesterday: 950,
    change: 100,
    changePct: 10.53,
    asOf: '2026-12-29',
    fetchedAt: '2026-12-29T13:40:00+08:00',
  },
  2308: {
    price: 320,
    yesterday: 305,
    change: 15,
    changePct: 4.92,
    asOf: '2026-12-29',
    fetchedAt: '2026-12-29T13:40:00+08:00',
  },
}

const INTRADAY_WEIRD_PRICE = 1013.7

function makeDossiers(holdings) {
  return new Map(
    holdings.map((h) => [
      h.code,
      {
        code: h.code,
        name: h.name,
        position: {
          qty: h.qty,
          cost: h.cost,
          price: h.price,
          value: h.value,
          pnl: h.pnl,
          pct: h.pct,
          type: h.type || 'stock',
        },
        finmind: null,
      },
    ])
  )
}

function makeWorkflowOptions(overrides = {}) {
  const holdings = overrides.holdings || FOUR_HOLDINGS
  return {
    activePortfolioId: 'me',
    analyzing: false,
    setAnalyzing: vi.fn(),
    setAnalyzeStep: vi.fn(),
    holdings,
    losers: [],
    newsEvents: [],
    defaultNewsEvents: [],
    analysisHistory: [],
    dailyReport: null,
    strategyBrain: { rules: [], candidateRules: [], lessons: [], commonMistakes: [], stats: {} },
    portfolioNotes: {},
    reversalConditions: {},
    reportRefreshMeta: {},
    todayRefreshKey: '2026-12-29',
    dossierByCode: makeDossiers(holdings),
    fetchStockDossierData: vi.fn(async () => ({})),
    getMarketQuotesForCodes: vi.fn(async () => FOUR_CLOSED_QUOTES),
    resolveHoldingPrice,
    getHoldingUnrealizedPnl,
    getHoldingReturnPct,
    buildDailyHoldingDossierContext: (dossier, change) =>
      `${dossier.code} ${dossier.name} price=${change?.price ?? 'NA'}`,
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
    toSlashDate: () => '2026/12/29',
    setDailyReport: vi.fn(),
    setAnalysisHistory: vi.fn(),
    setStrategyBrain: vi.fn(),
    setBrainValidation: vi.fn(),
    setHoldings: vi.fn(),
    setLastUpdate: vi.fn(),
    setSaved: vi.fn(),
    refreshAnalystReportsRef: { current: vi.fn(async () => false) },
    canUseCloud: true,
    ...overrides,
  }
}

function stubAnalyzeFetch() {
  const analyzeBodies = []
  const fetchMock = vi.fn(async (url, init = {}) => {
    const u = String(url)
    if (u.includes('/api/analyze')) {
      const body = JSON.parse(String(init?.body || '{}'))
      analyzeBodies.push(body)
      if (body.maxTokens === 900) {
        return { ok: true, json: async () => ({ content: [{ text: '[]' }] }) }
      }
      if (body.maxTokens === 2600) {
        return { ok: true, json: async () => ({ content: [{ text: '{}' }] }) }
      }
      return { ok: true, json: async () => ({ content: [{ text: '## 今日總結\nOK' }] }) }
    }
    return { ok: true, json: async () => ({}) }
  })
  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, analyzeBodies }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useDailyAnalysisWorkflow · close-only trading-day gate', () => {
  it('refuses at 08:50 on a trading day with prior-day close quotes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T08:50:00+08:00'))
    const { analyzeBodies } = stubAnalyzeFetch()
    const setSaved = vi.fn()
    const setAnalyzing = vi.fn()
    const getMarketQuotesForCodes = vi.fn(async () => ({
      2330: {
        price: 980,
        yesterday: 970,
        change: 10,
        changePct: 1.03,
        asOf: '2026-12-28',
        fetchedAt: '2026-12-28T13:40:00+08:00',
      },
    }))

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        makeWorkflowOptions({ setSaved, setAnalyzing, getMarketQuotesForCodes })
      )
    )

    let outcome
    await act(async () => {
      outcome = await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    expect(outcome).toMatchObject({ ok: false, reason: 'session-not-closed' })
    expect(analyzeBodies).toHaveLength(0)
    expect(getMarketQuotesForCodes).not.toHaveBeenCalled()
    expect(setAnalyzing).not.toHaveBeenCalled()
    expect(setSaved).toHaveBeenCalledWith('今天還沒收盤，13:35 以後再按分析')
  })

  it('refuses at 13:33 on a trading day with only 10:00 intraday price', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T13:33:00+08:00'))
    const { analyzeBodies } = stubAnalyzeFetch()
    const setSaved = vi.fn()

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        makeWorkflowOptions({
          setSaved,
          getMarketQuotesForCodes: async () => ({
            2330: {
              price: INTRADAY_WEIRD_PRICE,
              yesterday: 980,
              change: 33.7,
              changePct: 3.44,
              asOf: '2026-12-29',
              fetchedAt: '2026-12-29T10:00:00+08:00',
            },
          }),
        })
      )
    )

    let outcome
    await act(async () => {
      outcome = await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    expect(outcome).toMatchObject({ ok: false, reason: 'session-not-closed' })
    expect(analyzeBodies).toHaveLength(0)
    expect(setSaved).toHaveBeenCalledWith('今天還沒收盤，13:35 以後再按分析')
  })

  it.each([
    ['holiday 2026-12-25', '2026-12-25T15:00:00+08:00'],
    ['Saturday 2026-12-26', '2026-12-26T15:00:00+08:00'],
  ])('refuses on %s with market-closed notice', async (_label, iso) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(iso))
    const { analyzeBodies } = stubAnalyzeFetch()
    const setSaved = vi.fn()

    const { result } = renderHook(() => useDailyAnalysisWorkflow(makeWorkflowOptions({ setSaved })))

    let outcome
    await act(async () => {
      outcome = await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    expect(outcome).toMatchObject({ ok: false, reason: 'session-not-closed' })
    expect(analyzeBodies).toHaveLength(0)
    expect(setSaved).toHaveBeenCalledWith('今天沒有開市，沒有新的收盤可以分析')
  })

  it('refuses at 13:36 when only 10:00 intraday quotes exist and leaves stored report untouched', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T13:36:00+08:00'))
    const { fetchMock, analyzeBodies } = stubAnalyzeFetch()
    const existingReport = {
      id: 'existing-report-1',
      date: '2026/12/28',
      aiInsight: '舊報告內容',
      aiError: { message: '舊錯誤訊息', status: 500, code: 'err' },
    }
    const setDailyReport = vi.fn()
    const setAnalyzing = vi.fn()
    const setAnalyzeStep = vi.fn()
    const setSaved = vi.fn()

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        makeWorkflowOptions({
          dailyReport: existingReport,
          setDailyReport,
          setAnalyzing,
          setAnalyzeStep,
          setSaved,
          getMarketQuotesForCodes: async () => ({
            2330: {
              price: INTRADAY_WEIRD_PRICE,
              yesterday: 980,
              change: 33.7,
              changePct: 3.44,
              asOf: '2026-12-29',
              fetchedAt: '2026-12-29T10:00:00+08:00',
            },
          }),
        })
      )
    )

    let outcome
    await act(async () => {
      outcome = await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    expect(outcome).toMatchObject({ ok: false, reason: 'no-session-close' })
    expect(analyzeBodies).toHaveLength(0)
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/brain'))).toHaveLength(0)
    expect(setDailyReport).not.toHaveBeenCalled()
    expect(existingReport.aiError).toEqual({ message: '舊錯誤訊息', status: 500, code: 'err' })
    expect(setAnalyzing).toHaveBeenLastCalledWith(false)
    expect(setAnalyzeStep).toHaveBeenLastCalledWith('')
    expect(setSaved).toHaveBeenCalledWith('今天的收盤價還沒抓到，先按更新再分析')
  })

  it('computes 33,500 at 14:00 when all four stocks have today close quotes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T14:00:00+08:00'))
    stubAnalyzeFetch()
    const setDailyReport = vi.fn()

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(makeWorkflowOptions({ setDailyReport }))
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls
      .map(([value]) => value)
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport.totalTodayPnl).toBe(33500)
    expect(finalReport.missingTodayPnlCount).toBe(0)
  })

  it('excludes a holding with only intraday price from pnl and every outbound prompt payload', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T14:00:00+08:00'))
    const { analyzeBodies } = stubAnalyzeFetch()
    const setDailyReport = vi.fn()
    const holdings = FOUR_HOLDINGS.map((h) =>
      h.code === '2317'
        ? { ...h, price: INTRADAY_WEIRD_PRICE, value: INTRADAY_WEIRD_PRICE * 1000 }
        : h
    )

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        makeWorkflowOptions({
          holdings,
          losers: [{ code: '2317', name: '乙股', pct: -10 }],
          setDailyReport,
          getMarketQuotesForCodes: async () => ({
            ...FOUR_CLOSED_QUOTES,
            2317: {
              price: INTRADAY_WEIRD_PRICE,
              yesterday: 185,
              change: 828.7,
              changePct: 447.95,
              asOf: '2026-12-29',
              fetchedAt: '2026-12-29T10:00:00+08:00',
            },
          }),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls
      .map(([value]) => value)
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    // 2330 (2000) + 2454 (10000) + 2308 (1500) = 13500
    expect(finalReport.totalTodayPnl).toBe(13500)
    expect(finalReport.pricedTodayPnlCount).toBe(3)
    expect(finalReport.missingTodayPnlCount).toBe(1)
    expect(analyzeBodies.length).toBeGreaterThan(0)
    for (const body of analyzeBodies) {
      expect(JSON.stringify(body)).not.toContain(String(INTRADAY_WEIRD_PRICE))
    }
  })

  it('uses closeDay instead of stale dailyConfirmationMarketDate when a warrant lags on prior day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T14:00:00+08:00'))
    stubAnalyzeFetch()
    const setDailyReport = vi.fn()
    const holdings = [
      FOUR_HOLDINGS[0],
      FOUR_HOLDINGS[1],
      FOUR_HOLDINGS[2],
      { code: '08001P', name: '權證甲', type: '權證', qty: 1000, cost: 1, price: 2 },
    ]

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        makeWorkflowOptions({
          holdings,
          dailyConfirmationMarketDate: '2026-12-28',
          setDailyReport,
          getMarketQuotesForCodes: async () => ({
            2330: FOUR_CLOSED_QUOTES[2330],
            2317: FOUR_CLOSED_QUOTES[2317],
            2454: FOUR_CLOSED_QUOTES[2454],
            '08001P': {
              price: 2,
              yesterday: 1,
              change: 1,
              changePct: 100,
              asOf: '2026-12-28',
              fetchedAt: '2026-12-28T13:40:00+08:00',
            },
          }),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls
      .map(([value]) => value)
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport.totalTodayPnl).toBe(32000)
    expect(finalReport.pricedTodayPnlCount).toBe(3)
    expect(finalReport.missingTodayPnlCount).toBe(1)
  })

  it('does not count cash as missing today quote', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T14:00:00+08:00'))
    const { analyzeBodies } = stubAnalyzeFetch()
    const setDailyReport = vi.fn()
    const holdings = [
      ...FOUR_HOLDINGS,
      { code: 'CASH', name: '現金', type: '現金', qty: 1, cost: 50000, price: 50000, value: 50000 },
    ]

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(makeWorkflowOptions({ holdings, setDailyReport }))
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls
      .map(([value]) => value)
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport.totalTodayPnl).toBe(33500)
    expect(finalReport.missingTodayPnlCount).toBe(0)
    expect(JSON.stringify(analyzeBodies)).not.toContain('今日無報價')
  })

  it('stops auto-retry for the same day after refusal and never shows a toast', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T14:00:00+08:00'))
    const { analyzeBodies } = stubAnalyzeFetch()
    const setSaved = vi.fn()
    const getMarketQuotesForCodes = vi.fn(async () => ({}))
    const failedReport = {
      id: 'failed-today',
      date: '2026/12/29',
      analysisStatus: 'failed',
      retryCount: 0,
      lastRetryAt: Date.parse('2026-12-29T13:40:00+08:00'),
      retryable: true,
    }

    const { result, rerender } = renderHook(
      ({ dailyReport }) =>
        useDailyAnalysisWorkflow(
          makeWorkflowOptions({
            activePortfolioId: 'demoinsider',
            dailyReport,
            getMarketQuotesForCodes,
            setSaved,
          })
        ),
      { initialProps: { dailyReport: null } }
    )

    let first
    let second
    await act(async () => {
      first = await result.current.maybeRetryFailedAnalysis(failedReport)
      second = await result.current.maybeRetryFailedAnalysis(failedReport)
    })

    expect(first).toEqual({ status: 'triggered', reason: 'failed-retry' })
    expect(second).toEqual({ status: 'skipped', reason: 'no-session-close' })
    expect(getMarketQuotesForCodes).toHaveBeenCalledTimes(1)
    expect(analyzeBodies).toHaveLength(0)
    expect(setSaved).not.toHaveBeenCalled()

    await act(async () => {
      rerender({ dailyReport: failedReport })
      await Promise.resolve()
    })
    expect(getMarketQuotesForCodes).toHaveBeenCalledTimes(1)
  })

  it('refuses at 14:30 when every holding quote is marked unconfirmed: true (no PnL computed, 0 AI calls)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T14:30:00+08:00'))
    const { analyzeBodies } = stubAnalyzeFetch()
    const setDailyReport = vi.fn()
    const setSaved = vi.fn()
    const holdings = [
      {
        code: '9901',
        name: '測試甲',
        qty: 1000,
        cost: 90,
        price: 104,
        value: 104000,
        pnl: 14000,
        pct: 15.56,
      },
      {
        code: '9902',
        name: '測試乙',
        qty: 100,
        cost: 40,
        price: 50,
        value: 5000,
        pnl: 1000,
        pct: 25,
      },
    ]

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        makeWorkflowOptions({
          holdings,
          setDailyReport,
          setSaved,
          getMarketQuotesForCodes: async () => ({
            9901: {
              price: 104,
              yesterday: 102,
              change: 2,
              changePct: 1.96,
              asOf: '2026-12-29',
              fetchedAt: '2026-12-29T13:45:00+08:00',
              unconfirmed: true,
            },
            9902: {
              price: 50,
              yesterday: 40,
              change: 10,
              changePct: 25,
              asOf: '2026-12-29',
              fetchedAt: '2026-12-29T13:45:00+08:00',
              unconfirmed: true,
            },
          }),
        })
      )
    )

    let outcome
    await act(async () => {
      outcome = await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    expect(outcome).toMatchObject({ ok: false, reason: 'no-session-close' })
    expect(analyzeBodies).toHaveLength(0)
    expect(
      setDailyReport.mock.calls.filter(([value]) => value && typeof value === 'object')
    ).toHaveLength(0)
    expect(setSaved).toHaveBeenCalledWith('今天的收盤價還沒抓到，先按更新再分析')
  })

  it('counts unconfirmed quotes as missing today PnL (missingTodayPnlCount > 0) when mixed with confirmed closes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T14:30:00+08:00'))
    stubAnalyzeFetch()
    const setDailyReport = vi.fn()
    const holdings = [
      {
        code: '9901',
        name: '測試甲',
        qty: 1000,
        cost: 90,
        price: 104,
        value: 104000,
        pnl: 14000,
        pct: 15.56,
      },
      {
        code: '9902',
        name: '測試乙',
        qty: 100,
        cost: 40,
        price: 50,
        value: 5000,
        pnl: 1000,
        pct: 25,
      },
    ]

    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(
        makeWorkflowOptions({
          holdings,
          setDailyReport,
          getMarketQuotesForCodes: async () => ({
            9901: {
              price: 104,
              yesterday: 102,
              change: 2,
              changePct: 1.96,
              asOf: '2026-12-29',
              fetchedAt: '2026-12-29T13:45:00+08:00',
            },
            9902: {
              price: 50,
              yesterday: 40,
              change: 10,
              changePct: 25,
              asOf: '2026-12-29',
              fetchedAt: '2026-12-29T13:45:00+08:00',
              unconfirmed: true,
            },
          }),
        })
      )
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
    })

    const finalReport = setDailyReport.mock.calls
      .map(([value]) => value)
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport.totalTodayPnl).toBe(2000)
    expect(finalReport.pricedTodayPnlCount).toBe(1)
    expect(finalReport.missingTodayPnlCount).toBe(1)
  })
})
