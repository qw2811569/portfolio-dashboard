// #1387 K4 witnesses: a daily-analysis run that started before an import (or while it was
// paused) never lands its report, history, brain or cloud saves after that import — on the
// data writers, the main save-analysis and the detached fallback save-analysis.
// Real owner, snapshot runtime, persistence, backup hook, pause controller and the daily
// workflow; only the network is held. Barriers: the run's own promise, or the fallback
// brain response's json() having resolved (`:2275`→`:2333` has no await).
import { act, cleanup, renderHook } from '@testing-library/react'
import { webcrypto } from 'node:crypto'
import { useCallback } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDailyAnalysisWorkflow } from '../../src/hooks/useDailyAnalysisWorkflow.js'
import {
  HARNESS_PORTFOLIOS,
  mountRaceHarness,
  useBackupImportRaceHarness,
} from '../support/backupImportHarness.js'
import {
  backupFile,
  createFetchRecorder,
  deferred,
  jsonResponse,
  setCrypto,
} from '../support/backupImportRaceTools.js'
import { createReportStorage } from '../support/dailyReportStorage.mjs'

const GLOBALS = {
  'pf-portfolios-v1': HARNESS_PORTFOLIOS,
  'pf-active-portfolio-v1': 'me',
  'pf-view-mode-v1': 'portfolio',
  'pf-schema-version': 3,
}
const IMPORTED = {
  'pf-me-brain-v1': { rules: [], lessons: [{ date: '2026/10/02', text: 'IMPORTED-BRAIN' }] },
  'pf-me-daily-report-v1': { id: 'imp-d1', date: '2026/10/02', aiInsight: 'IMPORTED-DAILY' },
  // Older than the report, so the screen's runtime daily selection keeps the imported report.
  'pf-me-analysis-history-v1': [{ id: 'imp-h1', date: '2026/09/30', aiInsight: 'IMPORTED-HIST' }],
}
const RUN_BRAIN = { rules: [], lessons: [{ date: '2026/10/16', text: 'RUN-BRAIN' }] }
const HOLDINGS = [
  { code: '2330', name: '台積電', cost: 900, qty: 1, price: 905, pnl: 5, pct: 0.56, value: 905 },
]

let net
let analyzeCalls
let gates
let fallbackJson
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-16T14:00:00+08:00'))
  fallbackJson = deferred()
  // Stock-signal repair batches (and their retry backoff) are not a sink under test here.
  vi.stubEnv('VITE_ENABLE_STOCK_SIGNALS_CONTRACT', '0')
  vi.stubGlobal('localStorage', createReportStorage())
  setCrypto(webcrypto)
  for (const [key, value] of Object.entries(GLOBALS))
    localStorage.setItem(key, JSON.stringify(value))
  analyzeCalls = []
  gates = {}
  // The App's three analyze requests, told apart by their fixed budgets.
  net = createFetchRecorder((request) => {
    if (request.url.includes('/api/analyze')) {
      const kind = ANALYZE_KINDS[request.body?.maxTokens] || 'other'
      analyzeCalls.push(kind)
      const reply = analyzeReply(kind)
      return gates[kind] ? gates[kind].promise.then(() => reply) : reply
    }
    return jsonResponse({ ok: true })
  })
  vi.stubGlobal('fetch', net.fetchImpl)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  setCrypto(webcrypto)
})

const ANALYZE_KINDS = { 900: 'blind', 2200: 'main', 2600: 'fallback' }
function analyzeReply(kind) {
  if (kind === 'main') return jsonResponse({ content: [{ text: '## 今日總結\nRUN-REPORT' }] })
  if (kind === 'fallback')
    return {
      ok: true,
      status: 200,
      json: async () => {
        queueMicrotask(() => fallbackJson.resolve())
        return { content: [{ text: JSON.stringify(RUN_BRAIN) }] }
      },
    }
  return jsonResponse({ content: [{ text: '[]' }] })
}
const hold = (kind) => {
  gates[kind] = deferred()
  return gates[kind]
}
const saves = (from = 0) =>
  net.requests.slice(from).filter((request) => request.action === 'save-analysis')

/** Race harness plus the daily workflow wired the way useAppRuntimeArgs wires it. */
function useDailyHarness(options) {
  const harness = useBackupImportRaceHarness(options)
  const { watch } = options
  const { setLocalDailyReport, setAnalysisHistory, setStrategyBrain } = harness
  const setDailyReport = useCallback(
    (value) => {
      if (watch.on) watch.daily += 1
      return setLocalDailyReport(value)
    },
    [setLocalDailyReport, watch]
  )
  const setHistory = useCallback(
    (value) => {
      if (watch.on) watch.history += 1
      return setAnalysisHistory(value)
    },
    [setAnalysisHistory, watch]
  )
  const setBrain = useCallback(
    (value) => {
      if (watch.on) watch.brain += 1
      return setStrategyBrain(value)
    },
    [setStrategyBrain, watch]
  )
  const daily = useDailyAnalysisWorkflow({
    holdings: HOLDINGS,
    dossierByCode: options.dossierByCode,
    fetchStockDossierData: options.fetchStockDossierData,
    getMarketQuotesForCodes: options.getMarketQuotesForCodes,
    strategyBrain: harness.strategyBrain,
    dailyReport: harness.dailyReport,
    analysisHistory: harness.analysisHistory,
    activePortfolioId: harness.activePortfolioId,
    canUseCloud: true,
    setDailyReport,
    setAnalysisHistory: setHistory,
    setStrategyBrain: setBrain,
    setAnalyzing: options.setAnalyzing,
    setAnalyzeStep: options.ignore,
    refreshAnalystReportsRef: options.refreshAnalystReportsRef,
    toSlashDate: options.toSlashDate,
    mergeBrainWithAuditLifecycle: options.mergeBrain,
    importPause: harness.pause.controller,
  })
  return { ...harness, daily }
}

function harnessOptions(extra = {}) {
  return {
    watch: { on: false, daily: 0, history: 0, brain: 0 },
    dossierByCode: new Map(),
    fetchStockDossierData: async () => ({}),
    getMarketQuotesForCodes: async () => ({
      2330: {
        price: 905,
        yesterday: 900,
        change: 5,
        changePct: 0.56,
        asOf: '2026-10-16',
        fetchedAt: '2026-10-16T13:40:00+08:00',
      },
    }),
    setAnalyzing: vi.fn(),
    ignore: () => {},
    refreshAnalystReportsRef: { current: async () => false },
    toSlashDate: () => '2026/10/16',
    mergeBrain: (rawBrain) => rawBrain,
    ...extra,
  }
}
async function mount(options) {
  return mountRaceHarness(renderHook, act, useDailyHarness, options)
}
// Returned inside an object: awaiting a returned promise would wait for the held run.
function startRun(result) {
  return { run: result.current.daily.runDailyAnalysis({ triggerSource: 'auto-retry' }) }
}
async function importSuccess(result) {
  await act(async () => {
    await result.current.backup.importLocalBackup({
      target: { files: [backupFile({ ...GLOBALS, ...IMPORTED })], value: 'x' },
    })
  })
}
function expectImportedState(result) {
  expect(result.current.strategyBrain.lessons.map((row) => row.text)).toEqual(['IMPORTED-BRAIN'])
  expect(result.current.dailyReport.id).toBe('imp-d1')
  expect(result.current.analysisHistory.map((row) => row.id)).toEqual(['imp-h1'])
  expect(JSON.parse(localStorage.getItem('pf-me-brain-v1')).lessons[0].text).toBe('IMPORTED-BRAIN')
  expect(JSON.parse(localStorage.getItem('pf-me-daily-report-v1')).id).toBe('imp-d1')
}

describe('#1387 K4: a run whose main AI answer arrives after a successful import', () => {
  async function mainAnswerAfterImport() {
    const main = hold('main')
    const options = harnessOptions()
    const { result } = await mount(options)
    const { run } = startRun(result)
    await vi.waitFor(() => expect(analyzeCalls).toContain('main'))
    options.watch.on = true
    await importSuccess(result)
    const pauseMark = net.requests.length
    main.resolve()
    await act(async () => {
      await run
    })
    return { result, options, pauseMark }
  }

  it('#1387 W-D1: no report, history or brain lands after the import; lifecycle still ends', async () => {
    const { result, options } = await mainAnswerAfterImport()
    expect([options.watch.daily, options.watch.history, options.watch.brain]).toEqual([0, 0, 0])
    expect(options.setAnalyzing).toHaveBeenLastCalledWith(false)
    expectImportedState(result)
  })

  it('#1387 W-D4: the main save-analysis is not sent after the import (caught abort path)', async () => {
    const { pauseMark } = await mainAnswerAfterImport()
    expect(saves(pauseMark)).toEqual([])
  })

  it('#1387 W-D1/W-D4 control: without an import the run lands and saves', async () => {
    const main = hold('main')
    const options = harnessOptions()
    const { result } = await mount(options)
    const { run } = startRun(result)
    await vi.waitFor(() => expect(analyzeCalls).toContain('main'))
    options.watch.on = true
    main.resolve()
    await act(async () => {
      await run
    })
    await act(async () => {
      await fallbackJson.promise
    })
    await act(async () => {})
    expect(options.watch.daily).toBeGreaterThan(0)
    expect(options.watch.history).toBeGreaterThan(0)
    expect(result.current.strategyBrain.lessons.map((row) => row.text)).toEqual(['RUN-BRAIN'])
    expect(saves().length).toBeGreaterThan(0)
  })
})

describe('#1387 K4 W-D2′: a run started while the import paused, finishing after it resumed', () => {
  it('#1387 W-D2′: a capture made while paused never becomes current', async () => {
    const quotes = deferred()
    const ctl = { result: null, run: null }
    const options = harnessOptions({
      getMarketQuotesForCodes: async () => {
        await quotes.promise
        return {
          2330: {
            price: 905,
            yesterday: 900,
            change: 5,
            changePct: 0.56,
            asOf: '2026-10-16',
            fetchedAt: '2026-10-16T13:40:00+08:00',
          },
        }
      },
      // The owner reader runs while the import is paused: start the run in that window.
      wrapReader: (read) => async (pid) => {
        if (ctl.result && !ctl.run) {
          ctl.paused = ctl.result.current.pause.controller.isPaused()
          ctl.run = ctl.result.current.daily.runDailyAnalysis({ triggerSource: 'auto-retry' })
        }
        return read(pid)
      },
    })
    const { result } = await mount(options)
    ctl.result = result
    options.watch.on = true
    await importSuccess(result)
    expect(ctl.paused).toBe(true)
    expect(result.current.pause.paused).toBe(false)
    quotes.resolve()
    await act(async () => {
      await ctl.run
    })
    await act(async () => {})
    expect([options.watch.daily, options.watch.history, options.watch.brain]).toEqual([0, 0, 0])
    expect(saves()).toEqual([])
    expect(options.setAnalyzing).toHaveBeenLastCalledWith(false)
    expectImportedState(result)
  })
})

describe('#1387 K4 W-D3: the detached fallback brain answered after the import', () => {
  async function fallbackInFlight() {
    const fallback = hold('fallback')
    const options = harnessOptions()
    const { result } = await mount(options)
    const { run } = startRun(result)
    await act(async () => {
      await run
    })
    await vi.waitFor(() => expect(analyzeCalls).toContain('fallback'))
    const reportId = saves()[0].body.data.id
    return { result, fallback, reportId }
  }

  it('#1387 W-D3: no fallback save-analysis and no fallback brain after the import', async () => {
    const { result, fallback } = await fallbackInFlight()
    await importSuccess(result)
    const pauseMark = net.requests.length
    fallback.resolve()
    await act(async () => {
      await fallbackJson.promise
    })
    await act(async () => {})
    expect(saves(pauseMark)).toEqual([])
    expectImportedState(result)
  })

  it('#1387 W-D3 control: without an import the fallback saves the same report id', async () => {
    const { result, fallback, reportId } = await fallbackInFlight()
    const mark = net.requests.length
    fallback.resolve()
    await act(async () => {
      await fallbackJson.promise
    })
    await act(async () => {})
    expect(saves(mark).map((request) => request.body.data.id)).toEqual([reportId])
    expect(result.current.strategyBrain.lessons.map((row) => row.text)).toEqual(['RUN-BRAIN'])
  })
})
