import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const finmindAdapterMocks = vi.hoisted(() => ({
  fetchAdjustedPriceHistory: vi.fn(),
}))

const personaEngineMocks = vi.hoisted(() => ({
  scoreByPersona: vi.fn(),
}))

vi.mock('../../src/lib/dataAdapters/finmindAdapter.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    fetchAdjustedPriceHistory: finmindAdapterMocks.fetchAdjustedPriceHistory,
  }
})

vi.mock('../../src/lib/personaEngine.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    scoreByPersona: (...args) => {
      personaEngineMocks.scoreByPersona(...args)
      return actual.scoreByPersona(...args)
    },
  }
})

import { useDailyAnalysisWorkflow } from '../../src/hooks/useDailyAnalysisWorkflow.js'
import { PERSONA_MA_LOOKBACK_DAYS } from '../../src/lib/personaSignalWiring.js'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-06-22T14:00:00+08:00'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  finmindAdapterMocks.fetchAdjustedPriceHistory.mockReset()
  personaEngineMocks.scoreByPersona.mockReset()
})

function makePriceRows(closes, startDate = '2026-01-01') {
  const [year, month, day] = startDate.split('-').map((part) => Number(part))
  const start = new Date(Date.UTC(year, month - 1, day))

  return closes.map((close, index) => {
    const date = new Date(start.getTime())
    date.setUTCDate(start.getUTCDate() + index)
    return {
      date: date.toISOString().slice(0, 10),
      close,
    }
  })
}

async function flushAsyncEffects(rounds = 10) {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve()
  }
}

function buildBrainResponse() {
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
    lastUpdate: '2026/06/22',
  })
}

function createDossier({ code, name, price }) {
  return {
    code,
    name,
    stockMeta: { strategy: '成長股', period: '中期' },
    position: {
      qty: 1,
      cost: 100,
      price,
      value: price,
      pnl: price - 100,
      pct: Math.round((price / 100 - 1) * 10000) / 100,
      type: 'stock',
    },
    finmind: {
      revenue: [{ date: '2026-06-01', revenueYoY: 0, revenueMoM: 0 }],
      institutional: [{ date: '2026-06-19', foreign: 0, investment: 0, dealer: 0 }],
      valuation: [{ date: '2026-06-19', per: 20, pbr: 2 }],
      balanceSheet: [{ date: '2026-03-31', debtRatio: 30, roe: 8 }],
      margin: [
        { date: '2026-06-19', marginBalance: 100 },
        { date: '2026-06-18', marginBalance: 100 },
      ],
      shareholding: [{ date: '2026-06-19' }],
    },
  }
}

function createWorkflowOptions({ holdings, dossierByCode, setDailyReport }) {
  return {
    analyzing: false,
    setAnalyzing: vi.fn(),
    setAnalyzeStep: vi.fn(),
    holdings,
    losers: [],
    newsEvents: [],
    defaultNewsEvents: [],
    analysisHistory: [],
    strategyBrain: { rules: [], candidateRules: [], lessons: [], commonMistakes: [], stats: {} },
    portfolioNotes: {},
    reversalConditions: {},
    reportRefreshMeta: {},
    todayRefreshKey: '2026-06-22',
    dossierByCode,
    fetchStockDossierData: vi.fn(async () => ({})),
    getMarketQuotesForCodes: async () => ({
      3013: {
        price: 75,
        yesterday: 80,
        change: -5,
        changePct: -6.25,
        asOf: '2026-06-22',
        fetchedAt: '2026-06-22T13:40:00+08:00',
      },
      6770: {
        price: 50,
        yesterday: 49,
        change: 1,
        changePct: 2.04,
        asOf: '2026-06-22',
        fetchedAt: '2026-06-22T13:40:00+08:00',
      },
    }),
    resolveHoldingPrice: (holding) => holding.price,
    getHoldingUnrealizedPnl: (holding) => holding.pnl,
    getHoldingReturnPct: (holding) => holding.pct,
    buildDailyHoldingDossierContext: (dossier) => `${dossier.code} ${dossier.name}`,
    formatPortfolioNotesContext: () => '無',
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
    toSlashDate: () => '2026/06/22',
    setDailyReport,
    setAnalysisHistory: vi.fn(),
    setStrategyBrain: vi.fn(),
    setBrainValidation: vi.fn(),
    setHoldings: vi.fn(),
    setLastUpdate: vi.fn(),
    setSaved: vi.fn(),
    refreshAnalystReportsRef: { current: vi.fn(async () => false) },
  }
}

describe('useDailyAnalysisWorkflow persona MA integration', () => {
  it('keeps missing todayPnl null in persona signals and omits it from the AI prompt', async () => {
    vi.stubEnv('VITE_ENABLE_STOCK_SIGNALS_CONTRACT', '1')
    vi.stubEnv('VITE_DAILY_STOCK_SIGNALS_SOURCE', 'main')
    vi.stubGlobal('location', { hostname: 'localhost' })

    finmindAdapterMocks.fetchAdjustedPriceHistory.mockResolvedValue(
      makePriceRows([...Array(40).fill(110), ...Array(20).fill(80)])
    )

    const analyzeBodies = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options = {}) => {
        if (String(url).includes('/api/twse')) {
          return { json: async () => ({ msgArray: [] }) }
        }
        if (String(url).includes('/api/analyze')) {
          const body = JSON.parse(String(options?.body || '{}'))
          analyzeBodies.push(body)
          if (body.userPrompt?.includes('今日分析：')) {
            return { ok: true, json: async () => ({ content: [{ text: buildBrainResponse() }] }) }
          }
          return {
            ok: true,
            json: async () => ({ content: [{ text: '## 今日總結\n缺當日損益測試。' }] }),
          }
        }
        return { ok: true, json: async () => ({}) }
      })
    )

    const holding = {
      code: 3013,
      name: '欣興',
      cost: 100,
      qty: 1,
      price: 75,
      pnl: -25,
      pct: -25,
      value: 75,
    }
    const dossier = createDossier({ code: 3013, name: '欣興', price: 75 })
    const options = createWorkflowOptions({
      holdings: [holding],
      dossierByCode: new Map([[3013, dossier]]),
      setDailyReport: vi.fn(),
    })
    options.getMarketQuotesForCodes = async () => ({
      3013: {
        price: 75,
        yesterday: null,
        change: null,
        changePct: null,
        asOf: '2026-06-22',
        fetchedAt: '2026-06-22T13:40:00+08:00',
      },
    })

    const { result } = renderHook(() => useDailyAnalysisWorkflow(options))

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
      await flushAsyncEffects()
    })

    const personaSignals = personaEngineMocks.scoreByPersona.mock.calls.find(
      ([, signals]) => signals?.price === 75
    )?.[1]
    expect(personaSignals).toBeDefined()
    expect(personaSignals.todayPnl).toBeNull()

    const dailyClosePrompt = analyzeBodies.find((body) =>
      body.userPrompt?.includes('<analysis_packet mode="daily_close">')
    )?.userPrompt
    expect(dailyClosePrompt).toBeDefined()
    const stockTargets = dailyClosePrompt.match(
      /<stock_signal_targets>\n([\s\S]*?)\n<\/stock_signal_targets>/
    )?.[1]
    expect(stockTargets).toContain('3013 欣興')
    expect(stockTargets).not.toContain('todayPnl')
    expect(stockTargets).not.toContain('null')
  })

  it('keeps missing quote and position price null in persona signals', async () => {
    vi.stubEnv('VITE_ENABLE_STOCK_SIGNALS_CONTRACT', '1')
    vi.stubEnv('VITE_DAILY_STOCK_SIGNALS_SOURCE', 'main')
    vi.stubGlobal('location', { hostname: 'localhost' })

    finmindAdapterMocks.fetchAdjustedPriceHistory.mockResolvedValue(
      makePriceRows([...Array(40).fill(110), ...Array(20).fill(80)])
    )

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options = {}) => {
        if (String(url).includes('/api/twse')) {
          return { json: async () => ({ msgArray: [] }) }
        }
        if (String(url).includes('/api/analyze')) {
          const body = JSON.parse(String(options?.body || '{}'))
          if (body.userPrompt?.includes('今日分析：')) {
            return { ok: true, json: async () => ({ content: [{ text: buildBrainResponse() }] }) }
          }
          return {
            ok: true,
            json: async () => ({ content: [{ text: '## 今日總結\n無報價測試。' }] }),
          }
        }
        return { ok: true, json: async () => ({}) }
      })
    )

    const holding = {
      code: 3013,
      name: '欣興',
      cost: 100,
      qty: 1,
      pnl: -25,
      pct: -25,
      value: 75,
    }
    const peerHolding = {
      code: 6770,
      name: '力積電',
      cost: 100,
      qty: 1,
      price: 50,
      pnl: -50,
      pct: -50,
      value: 50,
    }
    const dossier = createDossier({ code: 3013, name: '欣興', price: 75 })
    delete dossier.position.price
    const options = createWorkflowOptions({
      holdings: [holding, peerHolding],
      dossierByCode: new Map([
        [3013, dossier],
        [6770, createDossier({ code: 6770, name: '力積電', price: 50 })],
      ]),
      setDailyReport: vi.fn(),
    })
    // 3013 has no quote/position price; 6770 carries today's close so runDailyAnalysis passes the session-close gate.
    options.getMarketQuotesForCodes = async () => ({
      6770: {
        price: 50,
        yesterday: 49,
        change: 1,
        changePct: 2.04,
        asOf: '2026-06-22',
        fetchedAt: '2026-06-22T13:40:00+08:00',
      },
    })

    const { result } = renderHook(() => useDailyAnalysisWorkflow(options))

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
      await flushAsyncEffects()
    })

    expect(personaEngineMocks.scoreByPersona).toHaveBeenCalledTimes(1)
    const personaSignals = personaEngineMocks.scoreByPersona.mock.calls[0]?.[1]
    expect(personaSignals).toBeDefined()
    expect(personaSignals.price).toBeNull()
  })

  it('prefetches high-tier persona MA history with the default adapter and reads it by String(code)', async () => {
    vi.stubEnv('VITE_ENABLE_STOCK_SIGNALS_CONTRACT', '0')
    vi.stubGlobal('location', { hostname: 'localhost' })

    finmindAdapterMocks.fetchAdjustedPriceHistory.mockResolvedValue(
      makePriceRows([...Array(40).fill(110), ...Array(20).fill(80)])
    )

    const fetchMock = vi.fn(async (url, options = {}) => {
      if (String(url).includes('/api/twse')) {
        return { json: async () => ({ msgArray: [] }) }
      }
      if (String(url).includes('/api/analyze')) {
        const body = JSON.parse(String(options?.body || '{}'))
        if (body.userPrompt?.includes('今日分析：')) {
          return { ok: true, json: async () => ({ content: [{ text: buildBrainResponse() }] }) }
        }
        return {
          ok: true,
          json: async () => ({ content: [{ text: '## 今日總結\n主報告。' }] }),
        }
      }
      return { ok: true, json: async () => ({}) }
    })
    vi.stubGlobal('fetch', fetchMock)

    const holdings = [
      {
        code: 3013,
        name: '欣興',
        cost: 100,
        qty: 1,
        price: 75,
        pnl: -25,
        pct: -25,
        value: 75,
      },
      {
        code: 6770,
        name: '力積電',
        cost: 100,
        qty: 1,
        price: 50,
        pnl: -50,
        pct: -50,
        value: 50,
      },
    ]
    const dossierByCode = new Map([
      [3013, createDossier({ code: 3013, name: '欣興', price: 75 })],
      [6770, createDossier({ code: 6770, name: '力積電', price: 50 })],
    ])
    const setDailyReport = vi.fn()
    const { result } = renderHook(() =>
      useDailyAnalysisWorkflow(createWorkflowOptions({ holdings, dossierByCode, setDailyReport }))
    )

    await act(async () => {
      await result.current.runDailyAnalysis({ triggerSource: 'manual' })
      await flushAsyncEffects()
    })

    expect(finmindAdapterMocks.fetchAdjustedPriceHistory).toHaveBeenCalledTimes(1)
    expect(finmindAdapterMocks.fetchAdjustedPriceHistory).toHaveBeenCalledWith(
      '3013',
      PERSONA_MA_LOOKBACK_DAYS
    )

    const finalReport = setDailyReport.mock.calls
      .map((call) => call[0])
      .filter((value) => value && typeof value === 'object')
      .at(-1)
    expect(finalReport.aiInsight).toContain('## 📊 量化快掃')
    expect(finalReport.aiInsight).toContain('**3013 欣興**')
    expect(finalReport.aiInsight).toContain('強空頭趨勢')
    expect(finalReport.aiInsight).not.toContain('**6770 力積電**')
  })

  it('PD-92: passes exact 5 trading-day sums when complete and null when an interior day is missing', async () => {
    vi.stubEnv('VITE_ENABLE_STOCK_SIGNALS_CONTRACT', '1')
    vi.stubEnv('VITE_DAILY_STOCK_SIGNALS_SOURCE', 'main')
    vi.stubGlobal('location', { hostname: 'localhost' })

    finmindAdapterMocks.fetchAdjustedPriceHistory.mockResolvedValue(
      makePriceRows([...Array(40).fill(110), ...Array(20).fill(80)])
    )

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options = {}) => {
        if (String(url).includes('/api/twse')) {
          return { json: async () => ({ msgArray: [] }) }
        }
        if (String(url).includes('/api/analyze')) {
          const body = JSON.parse(String(options?.body || '{}'))
          if (body.userPrompt?.includes('今日分析：')) {
            return { ok: true, json: async () => ({ content: [{ text: buildBrainResponse() }] }) }
          }
          return {
            ok: true,
            json: async () => ({ content: [{ text: '## 今日總結\nPD-92 測試。' }] }),
          }
        }
        return { ok: true, json: async () => ({}) }
      })
    )

    // 2026-06-19 is Dragon Boat Festival (market closed); use the 5 trading days ending 2026-06-18.
    const completeRows = [
      { date: '2026-06-18', foreign: 100_000, investment: 20_000, dealer: 0 },
      { date: '2026-06-17', foreign: 50_000, investment: 10_000, dealer: 0 },
      { date: '2026-06-16', foreign: -20_000, investment: 5_000, dealer: 0 },
      { date: '2026-06-15', foreign: 30_000, investment: 15_000, dealer: 0 },
      { date: '2026-06-12', foreign: 40_000, investment: 10_000, dealer: 0 },
    ]
    const missing0616Rows = [
      completeRows[0],
      completeRows[1],
      completeRows[3],
      completeRows[4],
      { date: '2026-06-11', foreign: 900_000, investment: 500_000, dealer: 0 },
    ]

    const holdingComplete = {
      code: 3013,
      name: '欣興',
      cost: 100,
      qty: 1,
      price: 75,
      pnl: -25,
      pct: -25,
      value: 75,
    }
    const dossierComplete = createDossier({ code: 3013, name: '欣興', price: 75 })
    dossierComplete.finmind.institutional = completeRows

    const runComplete = renderHook(() =>
      useDailyAnalysisWorkflow(
        createWorkflowOptions({
          holdings: [holdingComplete],
          dossierByCode: new Map([[3013, dossierComplete]]),
          setDailyReport: vi.fn(),
        })
      )
    )

    await act(async () => {
      await runComplete.result.current.runDailyAnalysis({ triggerSource: 'manual' })
      await flushAsyncEffects()
    })

    const completeSignals = personaEngineMocks.scoreByPersona.mock.calls.find(
      ([, signals]) => signals?.price === 75
    )?.[1]
    expect(completeSignals).toMatchObject({
      foreignBuy: 200_000,
      trustBuy: 60_000,
      foreignShort5d: 200_000,
    })

    personaEngineMocks.scoreByPersona.mockReset()
    const dossierIncomplete = createDossier({ code: 3013, name: '欣興', price: 75 })
    dossierIncomplete.finmind.institutional = missing0616Rows

    const runIncomplete = renderHook(() =>
      useDailyAnalysisWorkflow(
        createWorkflowOptions({
          holdings: [holdingComplete],
          dossierByCode: new Map([[3013, dossierIncomplete]]),
          setDailyReport: vi.fn(),
        })
      )
    )

    await act(async () => {
      await runIncomplete.result.current.runDailyAnalysis({ triggerSource: 'manual' })
      await flushAsyncEffects()
    })

    const incompleteSignals = personaEngineMocks.scoreByPersona.mock.calls.find(
      ([, signals]) => signals?.price === 75
    )?.[1]

    expect(incompleteSignals).toBeDefined()
    expect(incompleteSignals.foreignBuy).toBeNull()
    expect(incompleteSignals.trustBuy).toBeNull()
    expect(incompleteSignals.foreignShort5d).toBeNull()
  })
})
