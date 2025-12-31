// @ts-check
// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DailyReportStateRouter } from '../../src/components/reports/DailyReportStateRouter.jsx'

afterEach(() => {
  cleanup()
})

function buildReport(overrides = {}) {
  return {
    id: 'daily-policy-report',
    date: '2026/06/02',
    time: '18:40',
    analysisStage: 'partial',
    aiInsight: '今日摘要。',
    stockBreakdownRows: [{ code: '2330', name: '台積電', rowKind: 'ai' }],
    changes: [{ code: '2330', name: '台積電', changePct: 1.2, todayPnl: 1680 }],
    eventAssessments: [{ correct: true }],
    tomorrowActionCard: {
      title: '明日動作卡',
      immediateActions: ['量增 30% 維持觀察'],
      watchlist: ['台積電'],
      notes: ['追蹤法說會'],
    },
    ...overrides,
  }
}

function buildRouterProps(overrides = {}) {
  const report = buildReport()
  const base = {
    variant: 'auto',
    state: {
      routedDailyState: 'partial',
      isDailyWaiting: false,
      isDailyPartial: true,
      isDailyReady: false,
      isAccuracyBlockedPartialSurface: false,
      isInsiderCompressed: false,
      isCanonicalCaptureMode: false,
      isPreliminaryReport: false,
      analyzing: false,
      analyzeStep: '',
      hasPendingReview: false,
      viewMode: 'retail',
      morningNote: { date: '2026/06/02' },
      dailyExpanded: false,
      autoConfirmState: null,
      demoStateOverride: null,
      selectedRitualDate: '2026/06/02',
      showDiagnosticArchive: false,
      diagnosticArchiveCount: 0,
      researchAuthWarning: '',
      staleStatus: 'fresh',
      focusedStockCode: null,
    },
    reports: {
      stateSurfaceReport: report,
      dataSectionReport: report,
      visibleRitualReport: report,
      dailyAnalysisErrorReport: report,
      panelDailyReport: report,
      inferredYesterdayReport: buildReport({ id: 'daily-policy-yesterday' }),
      analysisHistory: [],
    },
    ritual: {
      archive: [{ id: 'archive-1', date: '2026/06/01' }],
      hero: { text: 'hero' },
      copyText: 'copy',
      pillars: [{ key: 'risk', title: '風險', body: '維持原停損。' }],
      holdingActions: [{ code: '2330', name: '台積電', action: '續抱', reason: '主線延續' }],
      hitRows: [],
      canShowActions: true,
      canShowArchive: true,
      canShowDataSections: true,
      canShowHitRate: false,
      isStreaming: false,
      report,
    },
    holdings: {
      holdings: [],
      weeklyHitRate: 80,
      weeklyHitRateBreakdown: null,
      weeklyAccountability: [],
      marketSnapshot: {
        taiexValue: 21540,
        taiexPct: 0.82,
        foreignNetBuy: 96.4,
        foreignNetBuyChange: '連 3 賣轉買',
        portfolioFloat: 18420,
        portfolioFloatPct: 0.61,
        anomalyCount: 2,
        anomalySummary: '聯發科 / 3013',
      },
      previewEvents: [
        { ord: 1, tag: '法人', body: '外資轉買', weight: '高' },
        { ord: 2, tag: '指數', body: '加權站回月線', weight: '中' },
      ],
      portfolioFloat: 18420,
      portfolioFloatPct: 0.61,
      countdownToOpenMs: null,
    },
    cards: {
      complianceNote: '合規提示',
      sourceCompleteness: { tier: 'full' },
      datasetStatus: { byDataset: new Map() },
      dataSectionCrossPortfolioEvents: [],
      liveNeedsReview: [],
      dailyDemoStateToggle: null,
      newsEvents: [],
    },
    accuracy: {
      dailyAccuracyGate: null,
      dailyAccuracyGateKey: '',
      showDailyAccuracyGate: false,
      onRetryDailyAccuracyGate: vi.fn(),
      onDismissDailyAccuracyGate: vi.fn(),
    },
    pdf: {
      canExportDailyPdf: false,
      pdfExportStatus: 'idle',
      pdfExportReason: null,
      benchmarkPending: false,
      printGateBenchmarkStatus: 'ready',
      onExportPdf: vi.fn(),
    },
    actions: {
      onAddTradeClick: vi.fn(),
      onViewYesterday: vi.fn(),
      onViewHistory: vi.fn(),
      onSelectWaitingArchiveDate: vi.fn(),
      onReviewHoldings: vi.fn(),
      onDelayAnalysis: vi.fn(),
      onRunAnalysis: vi.fn(),
      onPreviewReport: vi.fn(),
      onNavigateNeedsReview: vi.fn(),
      onFeedback: vi.fn(),
      onResearch: vi.fn(),
      onToggleDailyExpanded: vi.fn(),
      onNavigate: vi.fn(),
      onNavigateExpand: vi.fn(),
      onSelectArchiveDate: vi.fn(),
      onShowDiagnosticArchiveChange: vi.fn(),
    },
    manualAnalysisEnabled: true,
    canRunAnalysis: true,
  }

  return {
    ...base,
    ...overrides,
    state: { ...base.state, ...(overrides.state || {}) },
    reports: { ...base.reports, ...(overrides.reports || {}) },
    ritual: { ...base.ritual, ...(overrides.ritual || {}) },
    holdings: { ...base.holdings, ...(overrides.holdings || {}) },
    cards: { ...base.cards, ...(overrides.cards || {}) },
    accuracy: { ...base.accuracy, ...(overrides.accuracy || {}) },
    pdf: { ...base.pdf, ...(overrides.pdf || {}) },
    actions: { ...base.actions, ...(overrides.actions || {}) },
  }
}

describe('components/DailyReportStateRouter route-shell mutation policy', () => {
  it('hides partial manual analysis CTAs with system-managed copy', () => {
    render(
      <DailyReportStateRouter
        {...buildRouterProps({
          manualAnalysisEnabled: false,
          canRunAnalysis: false,
        })}
      />
    )

    expect(screen.queryByTestId('daily-partial-start-cta')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-partial-action-start-cta')).not.toBeInTheDocument()
    expect(screen.getAllByText('目前不能從本頁手動啟動分析').length).toBeGreaterThan(0)
    expect(screen.queryByText(/自動確認中|尚未確認/)).not.toBeInTheDocument()
    expect(screen.queryByText('這份不是完整的資料確認版。')).not.toBeInTheDocument()

    cleanup()

    render(
      <DailyReportStateRouter
        {...buildRouterProps({
          manualAnalysisEnabled: false,
          canRunAnalysis: false,
          state: {
            routedDailyState: 'partial',
            isDailyPartial: true,
            isAccuracyBlockedPartialSurface: true,
          },
          accuracy: {
            dailyAccuracyGate: {
              reason: 'freshness-missing',
              resource: 'daily',
              context: { staleStatus: 'missing' },
            },
            dailyAccuracyGateKey: 'daily:freshness-missing:daily-policy-report',
            showDailyAccuracyGate: true,
          },
        })}
      />
    )

    expect(screen.queryByTestId('daily-partial-start-cta')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-partial-action-start-cta')).not.toBeInTheDocument()
    expect(screen.queryByTestId('accuracy-gate-retry')).not.toBeInTheDocument()
    expect(screen.getAllByText('目前不能從本頁手動啟動分析').length).toBeGreaterThan(0)
    expect(screen.queryByText('這份不是完整的資料確認版。')).not.toBeInTheDocument()
  })

  it('hides route-shell error retry and ready rerun while keeping ready navigation surfaces', () => {
    const errorReport = buildReport({
      id: 'daily-policy-error',
      aiError: { message: 'backend failed' },
    })

    render(
      <DailyReportStateRouter
        {...buildRouterProps({
          manualAnalysisEnabled: false,
          canRunAnalysis: false,
          state: {
            routedDailyState: 'partial',
            isDailyPartial: true,
          },
          reports: {
            dailyAnalysisErrorReport: errorReport,
          },
        })}
      />
    )

    expect(screen.getByTestId('daily-analysis-error')).toBeInTheDocument()
    expect(screen.queryByText('重新開始 AI 分析')).not.toBeInTheDocument()

    cleanup()

    render(
      <DailyReportStateRouter
        {...buildRouterProps({
          manualAnalysisEnabled: false,
          canRunAnalysis: false,
          state: {
            routedDailyState: 'ready',
            isDailyPartial: false,
            isDailyReady: true,
          },
          reports: {
            dailyAnalysisErrorReport: null,
          },
        })}
      />
    )

    expect(screen.queryByTestId('run-daily-analysis-btn')).not.toBeInTheDocument()
    expect(screen.getByText('週報匯出內容')).toBeInTheDocument()
    expect(screen.getByTestId('daily-pillars')).toBeInTheDocument()
    expect(screen.getByTestId('daily-holding-actions')).toBeInTheDocument()
    expect(screen.getByTestId('go-research-btn')).toBeInTheDocument()
  })

  it('keeps canonical manual analysis CTAs available', () => {
    render(<DailyReportStateRouter {...buildRouterProps()} />)

    expect(screen.getByTestId('daily-partial-start-cta')).toBeInTheDocument()
    expect(screen.getByTestId('daily-partial-action-start-cta')).toBeInTheDocument()

    cleanup()

    const errorReport = buildReport({
      id: 'daily-policy-error',
      aiError: { message: 'backend failed' },
    })
    render(
      <DailyReportStateRouter
        {...buildRouterProps({
          reports: {
            dailyAnalysisErrorReport: errorReport,
          },
        })}
      />
    )
    expect(screen.getByText('重新開始 AI 分析')).toBeInTheDocument()

    cleanup()

    render(
      <DailyReportStateRouter
        {...buildRouterProps({
          state: {
            routedDailyState: 'ready',
            isDailyPartial: false,
            isDailyReady: true,
          },
          reports: {
            dailyAnalysisErrorReport: null,
          },
        })}
      />
    )
    expect(screen.getByTestId('run-daily-analysis-btn')).toBeInTheDocument()
  })
})
