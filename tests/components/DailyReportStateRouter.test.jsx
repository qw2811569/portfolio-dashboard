// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DailyReportStateRouter } from '../../src/components/reports/DailyReportStateRouter.jsx'

vi.mock('../../src/components/reports/DailyWaitingState.jsx', () => ({
  default: function MockDailyWaitingState(props) {
    return (
      <section data-testid="daily-waiting-state" data-report-id={props.dailyReport?.id || ''}>
        {props.stateToggle}
      </section>
    )
  },
}))

vi.mock('../../src/components/reports/DailyPartialState.jsx', () => ({
  default: function MockDailyPartialState(props) {
    return (
      <section
        data-testid="daily-partial-state"
        data-report-id={props.dailyReport?.id || ''}
        data-start-visible={String(Boolean(props.ctaPolicy?.showStartButton))}
      >
        {props.accuracyGateSlot ? (
          <div data-testid="daily-partial-accuracy-gate-slot">{props.accuracyGateSlot}</div>
        ) : null}
      </section>
    )
  },
}))

vi.mock('../../src/components/reports/DailyReadyState.jsx', () => ({
  default: function MockDailyReadyState(props) {
    return (
      <section
        data-testid="daily-ready-state"
        data-report-id={props.dailyReport?.id || ''}
        data-can-export={String(Boolean(props.canExportPdf))}
      />
    )
  },
}))

vi.mock('../../src/components/reports/DailyReportEvidenceSections.jsx', () => ({
  DailyReportEvidenceSections: function MockDailyReportEvidenceSections(props) {
    if (props.isInsiderCompressed && props.variant !== 'legacy') return null
    return (
      <section
        data-testid="daily-data-sections"
        data-variant={props.variant}
        data-accepted-row-kinds={props.acceptedRowKinds.join(',')}
        data-show-pdf-export={String(Boolean(props.showPdfExport))}
      >
        {props.isInsiderCompressed && props.variant === 'legacy' ? null : (
          <div data-testid="stock-breakdown-section" />
        )}
      </section>
    )
  },
}))

vi.mock('../../src/components/reports/DailyReadyMetaDisclosure.jsx', () => ({
  default: function MockDailyReadyMetaDisclosure(props) {
    return (
      <section data-testid="daily-ready-meta-disclosure" data-report-id={props.report?.id || ''} />
    )
  },
  DailyReadyMetaStack: function MockDailyReadyMetaStack(props) {
    return <section data-testid="daily-ready-meta-stack" data-report-id={props.report?.id || ''} />
  },
}))

vi.mock('../../src/components/reports/DailyV3RitualSurface.jsx', () => ({
  DailyV3RitualSurface: function MockDailyV3RitualSurface(props) {
    return <section data-testid="daily-v3-ritual-surface" data-state={props.state} />
  },
}))

vi.mock('../../src/components/reports/MorningNoteSection.jsx', () => ({
  MorningNoteSection: function MockMorningNoteSection() {
    return <section data-testid="morning-note-section" />
  },
}))

vi.mock('../../src/components/reports/DailyHero.jsx', () => ({
  default: function MockDailyHero() {
    return <section data-testid="daily-ritual-hero" />
  },
}))

vi.mock('../../src/components/reports/DailyAnalysisCtas.jsx', () => ({
  DailyAnalysisErrorSurface: function MockDailyAnalysisErrorSurface() {
    return <section data-testid="daily-analysis-error" />
  },
}))

vi.mock('../../src/components/reports/AnalyzingState.jsx', () => ({
  AnalyzingState: function MockAnalyzingState() {
    return <section data-testid="analyzing-state" />
  },
}))

vi.mock('../../src/components/reports/ReviewGateCard.jsx', () => ({
  ReviewGateCard: function MockReviewGateCard() {
    return <section data-testid="review-gate-card" />
  },
}))

vi.mock('../../src/components/reports/ComplianceNoteCard.jsx', () => ({
  ComplianceNoteCard: function MockComplianceNoteCard(props) {
    return (
      <section data-testid="viewmode-compliance-note" role={props.role || undefined}>
        {props.note}
      </section>
    )
  },
}))

vi.mock('../../src/components/reports/SourceCompletenessBadge.jsx', () => ({
  default: function MockSourceCompletenessBadge() {
    return <span data-testid="source-completeness-badge" />
  },
}))

vi.mock('../../src/components/reports/DatasetTimelineStrip.jsx', () => ({
  DatasetTimelineStrip: function MockDatasetTimelineStrip() {
    return <span data-testid="dataset-timeline-strip" />
  },
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function buildReport(overrides = {}) {
  return {
    id: 'daily-router-report',
    date: '2026/05/29',
    time: '18:40',
    analysisStage: 't1-confirmed',
    aiInsight: '今日摘要。',
    stockBreakdownRows: [{ code: '2330', name: '台積電', rowKind: 'ai' }],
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
      morningNote: { date: '2026/05/29' },
      dailyExpanded: false,
      autoConfirmState: null,
      demoStateOverride: null,
      selectedRitualDate: '2026/05/29',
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
      inferredYesterdayReport: buildReport({ id: 'daily-router-yesterday' }),
      analysisHistory: [],
    },
    ritual: {
      archive: [{ id: 'archive-1', date: '2026/05/28' }],
      hero: { text: 'hero' },
      copyText: 'copy',
      pillars: [],
      holdingActions: [],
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
      weeklyHitRate: null,
      weeklyHitRateBreakdown: null,
      weeklyAccountability: null,
      marketSnapshot: null,
      previewEvents: [],
      portfolioFloat: null,
      portfolioFloatPct: null,
      countdownToOpenMs: null,
    },
    cards: {
      complianceNote: '合規提示',
      sourceCompleteness: { tier: 'full' },
      datasetStatus: { byDataset: new Map([['quotes', { status: 'ready' }]]) },
      dataSectionCrossPortfolioEvents: [],
      liveNeedsReview: [],
      dailyDemoStateToggle: <div data-testid="daily-demo-state-toggle" />,
      newsEvents: [],
    },
    accuracy: {
      dailyAccuracyGate: {
        reason: 'stale-data',
        resource: 'daily',
        context: { staleStatus: 'missing' },
      },
      dailyAccuracyGateKey: 'daily:stale-data:daily-router-report',
      showDailyAccuracyGate: true,
      onRetryDailyAccuracyGate: vi.fn(),
      onDismissDailyAccuracyGate: vi.fn(),
    },
    pdf: {
      canExportDailyPdf: true,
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

describe('components/DailyReportStateRouter', () => {
  it('variant=waiting mounts DailyWaitingState and no DailyReadyState', () => {
    render(
      <DailyReportStateRouter
        {...buildRouterProps({
          state: {
            routedDailyState: 'waiting',
            isDailyWaiting: true,
            isDailyPartial: false,
          },
        })}
      />
    )

    expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'waiting')
    expect(screen.getByTestId('daily-waiting-state')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-ready-state')).not.toBeInTheDocument()
  })

  it('variant=auto resolves blocked partial state to the partial-gate branch', () => {
    const onDismissDailyAccuracyGate = vi.fn()
    render(
      <DailyReportStateRouter
        {...buildRouterProps({
          state: {
            routedDailyState: 'partial',
            isDailyPartial: true,
            isAccuracyBlockedPartialSurface: true,
          },
          accuracy: { onDismissDailyAccuracyGate },
        })}
      />
    )

    expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'partial')
    expect(screen.getByTestId('daily-partial-state')).toBeInTheDocument()
    expect(screen.getByTestId('daily-partial-state')).toHaveAttribute('data-start-visible', 'false')
    expect(screen.getByTestId('daily-partial-accuracy-gate-slot')).toContainElement(
      screen.getByTestId('accuracy-gate-block')
    )
    expect(screen.queryByTestId('daily-ready-state')).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-data-sections')).toHaveAttribute(
      'data-variant',
      'partial-gate'
    )
    expect(screen.getByTestId('daily-data-sections')).toHaveAttribute(
      'data-accepted-row-kinds',
      'ai,fallback'
    )
    expect(screen.getByTestId('daily-data-sections')).toHaveAttribute(
      'data-show-pdf-export',
      'false'
    )

    fireEvent.click(screen.getByTestId('accuracy-gate-dismiss'))
    expect(onDismissDailyAccuracyGate).toHaveBeenCalledWith('daily:stale-data:daily-router-report')
  })

  it('variant=partial mounts DailyPartialState without accuracyGateSlot', () => {
    render(<DailyReportStateRouter {...buildRouterProps()} />)

    expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'partial')
    expect(screen.getByTestId('daily-partial-state')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-partial-accuracy-gate-slot')).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-data-sections')).toHaveAttribute('data-variant', 'partial')
    expect(screen.queryByTestId('daily-ready-state')).not.toBeInTheDocument()
  })

  it('variant=ready mounts DailyReadyState and DailyReadyMetaDisclosure without EvidenceSections', () => {
    render(
      <DailyReportStateRouter
        {...buildRouterProps({
          state: {
            routedDailyState: 'ready',
            isDailyPartial: false,
            isDailyReady: true,
          },
        })}
      />
    )

    expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'ready')
    expect(screen.getByTestId('daily-ready-state')).toBeInTheDocument()
    expect(screen.getByTestId('daily-ready-meta-disclosure')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-data-sections')).not.toBeInTheDocument()
  })

  it('variant=auto resolves an analyzing partial state to the legacy branch', () => {
    render(
      <DailyReportStateRouter
        {...buildRouterProps({
          state: {
            routedDailyState: 'partial',
            isDailyPartial: true,
            analyzing: true,
          },
        })}
      />
    )

    expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'partial')
    expect(screen.getByTestId('daily-v3-ritual-surface')).toHaveAttribute('data-state', 'partial')
    expect(screen.getByTestId('morning-note-section')).toBeInTheDocument()
    expect(screen.getByTestId('daily-ritual-hero')).toBeInTheDocument()
    expect(screen.getByTestId('analyzing-state')).toBeInTheDocument()
    expect(screen.getByTestId('daily-ready-meta-stack')).toBeInTheDocument()
    expect(screen.getByTestId('daily-data-sections')).toHaveAttribute('data-variant', 'legacy')
    expect(screen.getByTestId('daily-data-sections')).toHaveAttribute(
      'data-accepted-row-kinds',
      'ai'
    )
    expect(screen.queryByTestId('daily-partial-state')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-ready-state')).not.toBeInTheDocument()
  })

  it('insider-compressed keeps partial evidence hidden and legacy evidence minus stock breakdown', () => {
    const partialProps = buildRouterProps({
      state: {
        routedDailyState: 'partial',
        isDailyPartial: true,
        isAccuracyBlockedPartialSurface: true,
        isInsiderCompressed: true,
        viewMode: 'insider-compressed',
      },
    })
    const { unmount } = render(<DailyReportStateRouter {...partialProps} />)

    expect(screen.getByTestId('daily-partial-state')).toBeInTheDocument()
    expect(screen.queryByTestId('accuracy-gate-block')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-data-sections')).not.toBeInTheDocument()

    unmount()

    render(
      <DailyReportStateRouter
        {...buildRouterProps({
          state: {
            routedDailyState: 'ready',
            isDailyPartial: false,
            isDailyReady: true,
            isInsiderCompressed: true,
            viewMode: 'insider-compressed',
          },
        })}
      />
    )

    expect(screen.queryByTestId('daily-ready-state')).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-v3-ritual-surface')).toHaveAttribute('data-state', 'ready')
    expect(screen.getByTestId('daily-data-sections')).toHaveAttribute('data-variant', 'legacy')
    expect(screen.queryByTestId('stock-breakdown-section')).not.toBeInTheDocument()
  })
})
