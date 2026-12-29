// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DailyReportEvidenceSections } from '../../src/components/reports/DailyReportEvidenceSections.jsx'

import { DailyReportStateRouter } from '../../src/components/reports/DailyReportStateRouter.jsx'
import { composeDailyHitRateHistory } from '../../src/lib/dailyReportComposer.js'

const PARTIAL_ROW_KINDS = ['ai', 'fallback']
const READY_ROW_KINDS = ['ai']

function buildReport(overrides = {}) {
  return {
    id: 'daily-evidence-test',
    date: '2026/05/29',
    time: '18:40',
    totalTodayPnl: 1200,
    aiInsight: '今日先按計畫檢查。',
    analysisStatus: 'succeeded',
    analysisStage: 't1-confirmed',
    analysisStageLabel: '資料確認版',
    finmindDataCount: 3,
    fundamentalSummary: '月營收 YoY +18%。',
    stockSignalMeta: {
      contractEnabled: true,
      targetCount: 2,
      validCount: 1,
      source: 'ai-stock-signals',
    },
    stockBreakdownRows: [
      {
        code: '2330',
        name: '台積電',
        rowKind: 'ai',
        signal: '順風 · 加碼有理',
        todayPct: 1.2,
        weight: 0.28,
        isAnomaly: true,
      },
      {
        code: '2454',
        name: '聯發科',
        rowKind: 'fallback',
        fallbackReason: 'timeout',
        thesis: '等待完整 AI 個股評論補齊。',
        todayPct: -0.6,
        weight: 0.12,
        isAnomaly: true,
      },
    ],
    changes: [{ code: '2330', name: '台積電', price: 950, changePct: 1.2, todayPnl: 1200 }],
    anomalies: [{ id: 'anomaly-1', title: '集中度升高', severity: 'medium' }],
    eventCorrelations: [{ id: 'corr-1', title: '法說會', impact: 'positive', relatedStocks: [] }],
    eventAssessments: [
      {
        eventId: 'event-1',
        title: '法說會評估',
        note: '需要追蹤毛利率。',
        todayImpact: 'neutral',
        confidence: 0.72,
      },
    ],
    needsReview: [{ id: 'review-1', title: '確認法說會紀錄', reason: '等待新聞回填' }],
    brainAudit: { validatedRules: [{ id: 'rule-1', text: '半導體主線仍成立' }] },
    ...overrides,
  }
}

function buildProps(overrides = {}) {
  return {
    variant: 'partial',
    report: buildReport(),
    holdings: [],
    viewMode: 'retail',
    focusedStockCode: null,
    acceptedRowKinds: PARTIAL_ROW_KINDS,
    canShowDataSections: true,
    canShowActions: true,
    isInsiderCompressed: false,
    dailyExpanded: false,
    onToggleDailyExpanded: vi.fn(),
    newsEvents: [],
    onNavigate: vi.fn(),
    onNavigateExpand: vi.fn(),
    archiveItems: [],
    canShowArchive: false,
    selectedArchiveDate: '2026/05/29',
    onSelectArchiveDate: vi.fn(),
    showDiagnosticArchive: false,
    onShowDiagnosticArchiveChange: vi.fn(),
    diagnosticArchiveCount: 0,
    canShowHitRate: false,
    hitRows: [],
    crossPortfolioEvents: [],
    showPdfExport: true,
    pdfExportStatus: 'idle',
    pdfExportReason: null,
    benchmarkPending: false,
    printGateBenchmarkStatus: 'idle',
    isQuickPdf: false,
    onExportPdf: vi.fn(),
    legacyActionSlot: null,
    ...overrides,
  }
}

describe('components/DailyReportEvidenceSections', () => {
  afterEach(() => {
    cleanup()
  })

  it('partial-gate renders partial row kinds and forces PDF export off', () => {
    render(
      <DailyReportEvidenceSections
        {...buildProps({
          variant: 'partial-gate',
          acceptedRowKinds: PARTIAL_ROW_KINDS,
          showPdfExport: true,
        })}
      />
    )

    expect(screen.getByTestId('daily-data-sections')).toBeInTheDocument()
    expect(screen.getByTestId('stock-breakdown-section')).toHaveTextContent('聯發科')
    expect(screen.getByTestId('stock-breakdown-fallback-chip')).toHaveTextContent(
      'FinMind 本期未涵蓋'
    )
    expect(screen.queryByTestId('daily-pdf-export-button')).not.toBeInTheDocument()
  })

  it('partial renders partial row kinds, enabled PDF, and expanded details', () => {
    const onExportPdf = vi.fn()
    render(
      <DailyReportEvidenceSections
        {...buildProps({
          variant: 'partial',
          acceptedRowKinds: PARTIAL_ROW_KINDS,
          dailyExpanded: true,
          onExportPdf,
        })}
      />
    )

    expect(screen.getByTestId('stock-breakdown-section')).toHaveTextContent('聯發科')
    expect(screen.getByTestId('daily-pdf-export-button')).not.toBeDisabled()
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    expect(onExportPdf).toHaveBeenCalledTimes(1)
    expect(screen.getByText('AI 事件評估 · 1件')).toBeInTheDocument()
    expect(screen.getByText('半導體主線仍成立')).toBeInTheDocument()
  })

  it('legacy renders ready row kinds, hit rate, and legacy action slot', async () => {
    const mounted = render(
      <DailyReportEvidenceSections
        {...buildProps({
          variant: 'legacy',
          acceptedRowKinds: READY_ROW_KINDS,
          canShowArchive: true,
          archiveItems: [{ id: 'archive-1', date: '2026/05/28' }],
          canShowHitRate: true,
          hitRows: [{ label: '05/28', rate: 80 }],
          legacyActionSlot: <div data-testid="legacy-action-slot">legacy actions</div>,
        })}
      />
    )

    expect(screen.getByTestId('stock-breakdown-section')).toHaveTextContent('台積電')
    expect(screen.getByTestId('stock-breakdown-section')).not.toHaveTextContent('聯發科')
    expect(screen.queryByTestId('daily-hit-rate-chart')).not.toBeInTheDocument()
    expect(screen.getByTestId('legacy-action-slot')).toHaveTextContent('legacy actions')
    // LOCK 9.5: this assertion moves from the old leaf to the expanded same-page section.
    mounted.unmount()
    const source = buildReport({
      finmindConfirmation: { status: 'confirmed', confirmedDatasets: 1 },
    })
    const projection = await composeDailyHitRateHistory({
      history: [source],
      serverToday: '2026-05-29',
    })
    render(
      <DailyReportStateRouter
        variant="legacy"
        reports={{ stateSurfaceReport: source }}
        ritual={{ hitHistory: { status: 'confirmed', rawCount: 1, projection } }}
      />
    )
    const section = screen.getByTestId('daily-hit-history-section')
    expect(section.hidden).toBe(true)
    fireEvent.click(screen.getByTestId('daily-hit-history-toggle'))
    expect(section.hidden).toBe(false)
    expect(within(section).getByTestId('daily-hit-rate-chart')).toBeInTheDocument()
  })

  it('suppresses partial evidence completely in insider-compressed mode', () => {
    const { container } = render(
      <DailyReportEvidenceSections {...buildProps({ isInsiderCompressed: true })} />
    )

    expect(container.firstChild).toBeNull()
    expect(screen.queryByTestId('daily-data-sections')).not.toBeInTheDocument()
  })

  it('legacy insider-compressed mode hides only stock breakdown', () => {
    render(
      <DailyReportEvidenceSections
        {...buildProps({
          variant: 'legacy',
          acceptedRowKinds: READY_ROW_KINDS,
          isInsiderCompressed: true,
        })}
      />
    )

    expect(screen.getByTestId('daily-data-sections')).toBeInTheDocument()
    expect(screen.getByTestId('daily-fundamentals-evidence')).toBeInTheDocument()
    expect(screen.queryByTestId('stock-breakdown-section')).not.toBeInTheDocument()
  })

  it('forwards archive diagnostic toggle props and mounts the timeline', () => {
    const onShowDiagnosticArchiveChange = vi.fn()
    render(
      <DailyReportEvidenceSections
        {...buildProps({
          canShowArchive: true,
          archiveItems: [{ id: 'archive-1', date: '2026/05/28' }],
          diagnosticArchiveCount: 1,
          onShowDiagnosticArchiveChange,
        })}
      />
    )

    expect(screen.getByTestId('daily-archive-timeline')).toBeInTheDocument()
    const toggle = screen.getByTestId('daily-archive-diagnostic-toggle')
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(toggle).toHaveTextContent('failed 1')

    fireEvent.click(toggle)

    expect(onShowDiagnosticArchiveChange).toHaveBeenCalledWith(true)
  })

  it('preserves existing evidence and cross-portfolio test ids', () => {
    render(
      <DailyReportEvidenceSections
        {...buildProps({
          crossPortfolioEvents: [
            {
              eventId: 'event-shared',
              eventLabel: '共同事件',
              portfolios: [
                { id: 'main', name: '主要組合', sharedStockCodes: ['2330'] },
                { id: 'family', name: '家庭組合', sharedStockCodes: ['2330'] },
              ],
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('daily-data-sections')).toBeInTheDocument()
    expect(screen.getByTestId('daily-fundamentals-evidence')).toBeInTheDocument()
    expect(screen.getByTestId('daily-cross-portfolio-events')).toHaveTextContent('共同事件')
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty string', ''],
    ['em-dash', '—'],
    ['decimal string 0.0001', '0.0001'],
    ['fullwidth decimal ０．０００１', '０．０００１'],
    ['decimal 3.5', 3.5],
  ])(
    'PD-85 #12: renders 筆數不明 (not 0 筆資料 / 報告內沒有資料 / 基本面缺) when finmindDataCount is %s',
    (_label, badCount) => {
      const report = buildReport({
        fundamentalSummary: '',
        fundamentalInsight: '',
        finmind: null,
      })
      if (badCount === undefined) delete report.finmindDataCount
      else report.finmindDataCount = badCount
      render(<DailyReportEvidenceSections {...buildProps({ report })} />)

      const evidence = screen.getByTestId('daily-fundamentals-evidence')
      expect(evidence).toHaveTextContent('筆數不明')
      expect(evidence).toHaveTextContent('不知道有沒有收錄')
      expect(evidence).not.toHaveTextContent('0 筆資料')
      expect(evidence).not.toHaveTextContent('報告內沒有資料')
      expect(evidence).not.toHaveTextContent('基本面缺')
      expect(evidence).not.toHaveTextContent('基本面資料已收錄。')
    }
  )

  it('PD-85 #12: parses formatted finmindDataCount="1,234" and preserves genuine 0 and normal 3', () => {
    const { rerender } = render(
      <DailyReportEvidenceSections
        {...buildProps({
          report: buildReport({
            finmindDataCount: '1,234',
            fundamentalSummary: '',
            fundamentalInsight: '',
            finmind: null,
          }),
        })}
      />
    )
    expect(screen.getByTestId('daily-fundamentals-evidence')).toHaveTextContent('1,234 筆資料')
    expect(screen.getByTestId('daily-fundamentals-evidence')).toHaveTextContent(
      '基本面資料已收錄。'
    )

    rerender(
      <DailyReportEvidenceSections
        {...buildProps({
          report: buildReport({
            finmindDataCount: 0,
            fundamentalSummary: '',
            fundamentalInsight: '',
            finmind: null,
          }),
        })}
      />
    )
    expect(screen.getByTestId('daily-fundamentals-evidence')).toHaveTextContent('報告內沒有資料')
    expect(screen.getByTestId('daily-fundamentals-evidence')).toHaveTextContent('基本面缺')

    rerender(
      <DailyReportEvidenceSections
        {...buildProps({
          report: buildReport({ finmindDataCount: 3 }),
        })}
      />
    )
    expect(screen.getByTestId('daily-fundamentals-evidence')).toHaveTextContent('3 筆資料')
  })
})
