// @vitest-environment jsdom
import { createElement as h } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { DailyReportPanel } from '../../../src/components/reports/DailyReportPanel.jsx'
import { DailyHitRateHistorySection } from '../../../src/components/reports/DailyHitRateHistory.jsx'
import DailyHitRateChart from '../../../src/components/reports/DailyHitRateChart.jsx'
import { FixedClosingReportView } from '../../../src/components/reports/FixedClosingReportView.jsx'
import { buildFixedClosingReport } from '../../../src/lib/fixedClosingReport.js'
import {
  isPrintableDailyReport,
  normalizeDailyPrintPayload,
} from '../../../src/lib/dailyPrintPayload.js'
import {
  AI_NOT_CONFIGURED_CODE,
  AI_NOT_CONFIGURED_MESSAGE,
} from '../../../src/lib/safeErrorMessage.js'
import { requestAnalyzeWithFallback } from '../../../src/lib/analyzeRequest.js'
import { renderDailyPrint } from '../../../public/daily-print-render.js'

const HOLDINGS = [
  { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
  { code: '2317', name: '鴻海', qty: 2000, cost: 180, type: '股票' },
]

afterEach(() => cleanup())

function makeFixedReport(overrides = {}) {
  return buildFixedClosingReport({
    dataDate: '2026-12-23',
    holdings: HOLDINGS,
    closePrices: {
      2330: { close: 1020, previousClose: 1000, change: 20, asOf: '2026-12-23' },
      2317: { close: 190, previousClose: 185, change: 5, asOf: '2026-12-23' },
    },
    chips: {
      2330: { verdict: '外資買超', reason: '連 3 買' },
    },
    chipsDate: '2026-12-23',
    previousChips: {
      2330: { verdict: '中性', reason: '觀望' },
    },
    previousChipsDate: '2026-12-22',
    valuations: {},
    newsItems: [],
    events: [],
    eventsStatus: 'empty',
    generatedAt: '2026-12-23T22:35:00+08:00',
    ...overrides,
  })
}

describe('fixed-format closing analysis UI (DAILY-PAGE-DESIGN-LOCK 契約 13)', () => {
  it('routes fixed-format closing reports to FixedClosingReportView and renders FixedMarketNoteBlocks', () => {
    const report = makeFixedReport()
    const maybeAutoConfirmDailyReport = vi.fn()

    render(
      h(DailyReportPanel, {
        dailyReport: report,
        analysisHistory: [report],
        holdings: HOLDINGS,
        analyzing: false,
        analyzeStep: '',
        maybeAutoConfirmDailyReport,
        runDailyAnalysis: vi.fn(),
        setTab: vi.fn(),
      })
    )

    const panel = screen.getByTestId('daily-panel')
    expect(panel.getAttribute('data-daily-state')).toBe('fixed')
    expect(screen.getByTestId('fixed-closing-report-view')).toBeTruthy()
    expect(screen.getByTestId('fixed-closing-blocks')).toBeTruthy()
    expect(panel.textContent).toContain('固定格式（無 AI，無預測）')
    expect(panel.textContent.match(/無 AI/g)).toHaveLength(1)
    expect(panel.textContent).not.toContain('（固定格式（')
    expect(maybeAutoConfirmDailyReport).not.toHaveBeenCalled()
  })

  it('stays in fixed view while waiting on manual AI analysis instead of flashing AI view', () => {
    const report = makeFixedReport()

    render(
      h(DailyReportPanel, {
        dailyReport: report,
        analysisHistory: [report],
        holdings: HOLDINGS,
        analyzing: true,
        analyzeStep: '準備中',
        runDailyAnalysis: vi.fn(),
        setTab: vi.fn(),
      })
    )

    const panel = screen.getByTestId('daily-panel')
    expect(panel.getAttribute('data-daily-state')).toBe('fixed')
    expect(screen.getByTestId('fixed-closing-report-view')).toBeTruthy()
    expect(panel.textContent).not.toContain('準確性閘門未通過')
  })

  it('shows clear missing-key feedback when manual AI button returns AI_NOT_CONFIGURED without clearing the report', async () => {
    const report = makeFixedReport()
    const runDailyAnalysis = vi.fn(async () => ({
      ok: false,
      reason: AI_NOT_CONFIGURED_CODE,
    }))

    render(
      h(DailyReportPanel, {
        dailyReport: report,
        analysisHistory: [report],
        holdings: HOLDINGS,
        analyzing: false,
        analyzeStep: '',
        runDailyAnalysis,
        setTab: vi.fn(),
      })
    )

    fireEvent.click(screen.getByTestId('daily-manual-ai-button'))
    await waitFor(() => {
      expect(screen.getByTestId('daily-manual-ai-notice').textContent).toContain(
        AI_NOT_CONFIGURED_MESSAGE
      )
    })
    expect(screen.getByTestId('fixed-closing-blocks')).toBeTruthy()
  })

  it('stops fallback retry immediately on 503 AI_NOT_CONFIGURED', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 503,
      headers: { get: () => 'application/json' },
      clone: () => ({
        text: async () =>
          JSON.stringify({ code: AI_NOT_CONFIGURED_CODE, error: AI_NOT_CONFIGURED_MESSAGE }),
      }),
      json: async () => ({ code: AI_NOT_CONFIGURED_CODE, error: AI_NOT_CONFIGURED_MESSAGE }),
    }))
    const onFallback = vi.fn()

    await expect(
      requestAnalyzeWithFallback({
        requestBody: { userPrompt: 'test' },
        fetchImpl,
        consumeStream: vi.fn(),
        onFallback,
        localRuntime: false,
      })
    ).rejects.toMatchObject({
      code: AI_NOT_CONFIGURED_CODE,
      message: AI_NOT_CONFIGURED_MESSAGE,
    })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(onFallback).not.toHaveBeenCalled()
  })

  it('renders fixed-no-prediction rows in DailyHitRateHistorySection as 這份沒有預測', () => {
    render(
      h(DailyHitRateHistorySection, {
        id: 'hist-1',
        expanded: true,
        headingRef: null,
        history: {
          status: 'confirmed',
          rawCount: 1,
          projection: {
            rows: [
              {
                date: '2026-12-23',
                label: '2026-12-23(Wed)',
                status: '已確認 · 固定格式（無預測）',
                rate: null,
                source: 'fixed-no-prediction',
                hitCount: null,
                scoredCount: null,
              },
            ],
            mean: null,
            scoredCount: 0,
            limitations: [],
            resolvedTradingDay: '2026-12-23',
            isFallback: false,
            fallbackLag: 0,
          },
        },
      })
    )

    const row = screen.getByTestId('daily-hit-history-row')
    expect(row.textContent).toContain('這份沒有預測')
    expect(row.textContent).not.toContain('0%')
  })

  it('prints fixed-format closing reports honestly without saying 由 AI 補上 or 資料累積中', () => {
    const prelim = makeFixedReport({
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      chips: null,
      chipsDate: null,
    })
    const confirmed = makeFixedReport({
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
    })
    // Unified rule: today's closing report requires t1-confirmed for PDF export; past archives remain exportable.
    expect(isPrintableDailyReport(prelim)).toBe(false)
    expect(isPrintableDailyReport(prelim, { isPastArchiveExport: true })).toBe(true)
    expect(isPrintableDailyReport(confirmed)).toBe(true)

    const payload = normalizeDailyPrintPayload({
      dailyReport: prelim,
      holdings: HOLDINGS,
      portfolioName: '測試組合',
    })
    expect(payload.reportFormat).toBe('fixed')

    document.body.innerHTML = [
      '<div data-print-bind="p8-editor-reflection"></div>',
      '<div data-print-bind="p8-accountability-summary"></div>',
      '<div data-print-list="p8-checks-list"></div>',
    ].join('')
    renderDailyPrint(payload)

    const reflection = document.querySelector(
      '[data-print-bind="p8-editor-reflection"]'
    ).textContent
    const acc = document.querySelector('[data-print-bind="p8-accountability-summary"]').textContent
    expect(reflection).toContain('沒有用 AI')
    expect(reflection).not.toContain('由 AI 補上')
    expect(acc).toContain('沒有預測與命中率')
    expect(acc).not.toContain('資料累積中')
  })

  it('handles null rows in DailyHitRateChart and numeric dates in FixedClosingReportView', () => {
    const { container: nullContainer } = render(h(DailyHitRateChart, { rows: null }))
    expect(nullContainer.textContent).toBe('')

    const { container: mixedContainer } = render(
      h(DailyHitRateChart, { rows: [null, { label: '12/23', rate: 80 }] })
    )
    expect(mixedContainer.textContent).toContain('最近 1 筆')
    expect(mixedContainer.textContent).toContain('80%')

    const numericDateReport = {
      ...makeFixedReport(),
      fixedMarketNote: { ...makeFixedReport().fixedMarketNote, dataDate: 20261224 },
      finmindConfirmation: {
        ...makeFixedReport().finmindConfirmation,
        expectedMarketDate: 20261224,
      },
    }
    render(h(FixedClosingReportView, { report: numericDateReport }))
    expect(screen.getByTestId('fixed-closing-blocks')).toHaveAttribute(
      'data-note-date',
      '20261224'
    )
  })

  it('keeps fixed-format view on partial/ready pills and switches to waiting on waiting pill', () => {
    const variants = [
      makeFixedReport({
        analysisStage: 't0-preliminary',
        analysisStatus: 'partial',
        chips: null,
        chipsDate: null,
      }),
      makeFixedReport({
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
      }),
    ]

    for (const report of variants) {
      cleanup()
      render(
        h(DailyReportPanel, {
          dailyReport: report,
          analysisHistory: [report],
          holdings: HOLDINGS,
          analyzing: false,
          analyzeStep: '',
          runDailyAnalysis: vi.fn(),
          setTab: vi.fn(),
        })
      )

      fireEvent.click(screen.getByTestId('daily-ritual-state-pill-partial'))
      let panel = screen.getByTestId('daily-panel')
      expect(screen.getByTestId('fixed-closing-report-view')).toBeTruthy()
      expect(panel.textContent).toContain('固定格式（無 AI，無預測）')
      expect(panel.textContent).not.toContain('開始 AI 分析')

      fireEvent.click(screen.getByTestId('daily-ritual-state-pill-ready'))
      panel = screen.getByTestId('daily-panel')
      expect(screen.getByTestId('fixed-closing-report-view')).toBeTruthy()
      expect(panel.textContent).toContain('固定格式（無 AI，無預測）')
      expect(panel.textContent).not.toContain('開始 AI 分析')

      fireEvent.click(screen.getByTestId('daily-ritual-state-pill-waiting'))
      panel = screen.getByTestId('daily-panel')
      expect(panel.getAttribute('data-daily-state')).toBe('waiting')
      expect(screen.queryByTestId('fixed-closing-report-view')).toBeNull()
    }
  })

  it('shows PDF export button only for confirmed today or past-date fixed reports', () => {
    const todayPrelim = makeFixedReport({
      dataDate: '2026-12-23',
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      chips: null,
      chipsDate: null,
    })
    const todayConfirmed = makeFixedReport({
      dataDate: '2026-12-23',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
    })
    const pastPrelim = makeFixedReport({
      dataDate: '2026-12-20',
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      chips: null,
      chipsDate: null,
    })

    cleanup()
    render(
      h(DailyReportPanel, {
        dailyReport: todayPrelim,
        analysisHistory: [todayPrelim],
        holdings: HOLDINGS,
        todayTradingDay: '2026-12-23',
        analyzing: false,
        analyzeStep: '',
        runDailyAnalysis: vi.fn(),
        setTab: vi.fn(),
      })
    )
    expect(screen.queryByTestId('daily-pdf-export-button')).toBeNull()

    cleanup()
    render(
      h(DailyReportPanel, {
        dailyReport: todayConfirmed,
        analysisHistory: [todayConfirmed],
        holdings: HOLDINGS,
        todayTradingDay: '2026-12-23',
        analyzing: false,
        analyzeStep: '',
        runDailyAnalysis: vi.fn(),
        setTab: vi.fn(),
      })
    )
    expect(screen.getByTestId('daily-pdf-export-button')).toBeTruthy()

    cleanup()
    render(
      h(DailyReportPanel, {
        dailyReport: pastPrelim,
        analysisHistory: [pastPrelim],
        holdings: HOLDINGS,
        todayTradingDay: '2026-12-23',
        analyzing: false,
        analyzeStep: '',
        runDailyAnalysis: vi.fn(),
        setTab: vi.fn(),
      })
    )
    expect(screen.getByTestId('daily-pdf-export-button')).toBeTruthy()
  })

  it('shows — instead of dividing report totalTodayPnl by totalVal when portfolioFloatPct is absent', () => {
    const reportWithoutPct = makeFixedReport({
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
    })
    reportWithoutPct.totalTodayPnl = 5000
    delete reportWithoutPct.totalTodayPnlPct
    delete reportWithoutPct.todayTotalPnlPct

    render(
      h(DailyReportPanel, {
        dailyReport: reportWithoutPct,
        analysisHistory: [reportWithoutPct],
        holdings: HOLDINGS,
        totalVal: 100000,
        portfolioFloat: undefined,
        portfolioFloatPct: undefined,
        analyzing: false,
        analyzeStep: '',
        runDailyAnalysis: vi.fn(),
        setTab: vi.fn(),
      })
    )

    fireEvent.click(screen.getByTestId('daily-ritual-state-pill-waiting'))
    const pctEl = screen.getByTestId('daily-waiting-portfolio-float-pct')
    expect(pctEl.textContent).toBe('—')
    expect(pctEl.textContent).not.toContain('5.00%')
  })
})
