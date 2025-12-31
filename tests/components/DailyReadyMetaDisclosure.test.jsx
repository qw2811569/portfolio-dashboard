// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DailyReadyMetaDisclosure, {
  DailyReadyMetaStack,
} from '../../src/components/reports/DailyReadyMetaDisclosure.jsx'

import { DailyReportStateRouter } from '../../src/components/reports/DailyReportStateRouter.jsx'
import { composeDailyHitRateHistory } from '../../src/lib/dailyReportComposer.js'

afterEach(cleanup)

function buildReport(overrides = {}) {
  return {
    id: 'daily-ready-meta-current',
    date: '2026/05/29',
    time: '18:40',
    totalTodayPnl: 1680,
    aiInsight: '今日 READY meta AI 摘要。',
    analysisStatus: 'succeeded',
    analysisStage: 't1-confirmed',
    analysisStageLabel: '資料確認版',
    analysisVersion: 2,
    rerunReason: 'finmind-confirmed',
    finmindDataCount: 4,
    finmindConfirmation: { status: 'confirmed', pendingCodes: [] },
    changes: [{ code: '2330', name: '台積電', changePct: 1.2, todayPnl: 1680 }],
    anomalies: [],
    eventCorrelations: [],
    eventAssessments: [{ correct: true }],
    needsReview: [],
    ritualMode: { label: '收盤後儀式模式' },
    tomorrowActionCard: {
      title: '明日動作卡',
      immediateActions: ['量增 30% 維持觀察'],
      watchlist: ['台積電'],
      notes: ['追蹤法說會'],
    },
    ...overrides,
  }
}

function buildPreviousReport() {
  return buildReport({
    id: 'daily-ready-meta-previous',
    time: '14:05',
    totalTodayPnl: 900,
    aiInsight: '今日 t0 快版摘要。',
    analysisStage: 't0-preliminary',
    analysisStageLabel: '收盤快版',
    analysisVersion: 1,
    finmindDataCount: 1,
    finmindConfirmation: { status: 'preliminary', pendingCodes: ['2330'] },
  })
}

function buildProps(overrides = {}) {
  const report = overrides.report || buildReport()
  return {
    report,
    viewMode: 'retail',
    analysisHistory: [buildPreviousReport()],
    autoConfirmState: { status: 'waiting', confirmation: { pendingCodes: ['2330'] } },
    showAutoConfirm: true,
    actionState: {
      canShow: true,
      analyzing: false,
      analyzeStep: '',
      hasPendingReview: false,
    },
    ritualActions: {
      pillars: [{ key: 'risk', title: '風險', body: '維持原停損。' }],
      holdingActions: [{ code: '2330', name: '台積電', action: '續抱', reason: '主線延續' }],
    },
    onRunAnalysis: vi.fn(),
    onResearch: vi.fn(),
    researchAuthWarning: '',
    aiInsight: { report, show: true, onFeedback: vi.fn(), streaming: false },
    summary: { expanded: true, onToggle: vi.fn() },
    archive: {
      canShow: true,
      items: [{ id: 'archive-1', date: '2026/05/28' }],
      selectedDate: '2026/05/29',
      onSelect: vi.fn(),
      showDiagnosticEntries: false,
      onShowDiagnosticEntriesChange: vi.fn(),
      diagnosticCount: 1,
    },
    hitRate: { canShow: true, rows: [{ label: '05/29', rate: 80 }] },
    crossPortfolioEvents: [
      {
        eventId: 'shared-event',
        eventLabel: '共同事件',
        portfolios: [
          { id: 'main', name: '主要組合', sharedStockCodes: ['2330'] },
          { id: 'family', name: '家庭組合', sharedStockCodes: ['2330'] },
        ],
      },
    ],
    ...overrides,
  }
}

describe('components/DailyReadyMetaDisclosure', () => {
  it('renders the READY disclosure wrapper and full meta stack when conditions hold', async () => {
    const onRunAnalysis = vi.fn()
    const onResearch = vi.fn()
    const mounted = render(
      <DailyReadyMetaDisclosure
        {...buildProps({
          onRunAnalysis,
          onResearch,
        })}
      />
    )

    expect(screen.getByTestId('daily-ready-meta-disclosure')).toBeInTheDocument()
    expect(screen.getByText('資料確認階段')).toBeInTheDocument()
    expect(screen.getByText('明日立即執行')).toBeInTheDocument()
    expect(screen.getByText('自動資料確認')).toBeInTheDocument()
    expect(screen.getByTestId('daily-diff-card')).toBeInTheDocument()
    expect(screen.getByText('週報匯出內容')).toBeInTheDocument()
    expect(screen.getByTestId('daily-pillars')).toBeInTheDocument()
    expect(screen.getByTestId('daily-holding-actions')).toHaveTextContent('台積電')
    expect(screen.getByTestId('daily-ai-report-card')).toHaveTextContent('今日 READY meta AI 摘要')
    expect(screen.getByText('2026/05/29 收盤分析')).toBeInTheDocument()
    expect(screen.getByTestId('daily-archive-timeline')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-hit-rate-chart')).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-cross-portfolio-events')).toHaveTextContent('共同事件')
    expect(screen.getByRole('button', { name: '前往籌碼' })).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('run-daily-analysis-btn'))
    fireEvent.click(screen.getByTestId('go-research-btn'))
    expect(onRunAnalysis).toHaveBeenCalledTimes(1)
    expect(onResearch).toHaveBeenCalledTimes(1)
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
        variant="ready"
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

  it('omits optional action, insight, summary, archive, hit-rate, and cross-portfolio groups', () => {
    render(
      <DailyReadyMetaDisclosure
        {...buildProps({
          showAutoConfirm: false,
          actionState: {
            canShow: false,
            analyzing: false,
            analyzeStep: '',
            hasPendingReview: false,
          },
          ritualActions: null,
          aiInsight: null,
          summary: null,
          archive: null,
          hitRate: null,
          crossPortfolioEvents: [],
        })}
      />
    )

    expect(screen.getByText('資料確認階段')).toBeInTheDocument()
    expect(screen.queryByText('自動資料確認')).not.toBeInTheDocument()
    expect(screen.queryByText('週報匯出內容')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-pillars')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-holding-actions')).not.toBeInTheDocument()
    expect(screen.queryByTestId('run-daily-analysis-btn')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-ai-report-card')).not.toBeInTheDocument()
    expect(screen.queryByText('2026/05/29 收盤分析')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-archive-timeline')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-hit-rate-chart')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-cross-portfolio-events')).not.toBeInTheDocument()
  })

  it('uses the stack helper without the READY disclosure wrapper in insider-compressed mode', () => {
    render(
      <DailyReadyMetaStack
        {...buildProps({
          viewMode: 'insider-compressed',
          report: buildReport({
            tomorrowActionCard: {
              title: '明日動作卡',
              immediateActions: ['建議先減碼，等拉回再買進'],
              watchlist: [],
              notes: [],
            },
          }),
        })}
      />
    )

    expect(screen.queryByTestId('daily-ready-meta-disclosure')).not.toBeInTheDocument()
    expect(screen.getByTestId('accuracy-gate-block')).toHaveAttribute(
      'data-reason',
      'insider-compliance'
    )
    expect(screen.queryByText('明日立即執行')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-holding-actions')).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-pillars')).toBeInTheDocument()
  })
})
