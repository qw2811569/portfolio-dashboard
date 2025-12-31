// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DailyReportPanel } from '../../src/components/reports/DailyReportPanel.jsx'

const baseProps = {
  morningNote: null,
  analysisHistory: [],
  analyzing: false,
  analyzeStep: '',
  stressResult: null,
  stressTesting: false,
  dailyExpanded: false,
  setDailyExpanded: vi.fn(),
  runDailyAnalysis: vi.fn(),
  runStressTest: vi.fn(),
  closeStressResult: vi.fn(),
  newsEvents: [],
  setTab: vi.fn(),
  setExpandedNews: vi.fn(),
  maybeAutoConfirmDailyReport: vi.fn(),
  expandedStock: null,
  setExpandedStock: vi.fn(),
  strategyBrain: {},
  staleStatus: 'fresh',
  operatingContext: null,
}

describe('accessibility smoke pack', () => {
  it('keeps keyboard-reachable primary actions in the empty daily state', () => {
    render(<DailyReportPanel {...baseProps} dailyReport={null} />)

    expect(screen.getByRole('button', { name: '補登今日成交 →' })).toBeInTheDocument()
    // v2 handoff §3.2 + §5 line 239 removed the 「風險壓力測試」 button
    // as an anxiety source from the daily ritual. Asserting it stays
    // gone so any regression that reintroduces the escape hatch fails
    // here (Codex Retro R2 #6).
    expect(screen.queryByRole('button', { name: '風險壓力測試' })).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-waiting-state')).toHaveTextContent(
      '目前沒有可顯示的最新收盤分析。'
    )
  })

  it('keeps screen reader facing labels on the populated daily panel', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={{
          id: 'daily-a11y',
          date: '2026/04/18',
          time: '18:40',
          totalTodayPnl: 28,
          changes: [],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          aiInsight: '今晚先把結論收斂成明日動作。',
          analysisStage: 't1-confirmed',
          analysisStageLabel: '資料確認版',
          analysisStatus: 'succeeded',
          analysisVersion: 2,
          // Audit Phase 2A — FULL tier now requires genuine AI signal
          // rows; fixture needs whitelist signals to keep panel populated.
          stockSignalMeta: {
            contractEnabled: true,
            targetCount: 1,
            validCount: 1,
            source: 'ai-stock-signals',
          },
          stockBreakdownRows: [{ code: '2330', name: '台積電', signal: '順風 · 加碼有理' }],
          finmindConfirmation: {
            expectedMarketDate: '2026-04-18',
            status: 'confirmed',
            pendingCodes: [],
          },
          ritualMode: {
            label: '收盤後儀式模式',
            triggerSource: 'manual',
          },
          tomorrowActionCard: {
            title: '明日動作卡',
            immediateActions: ['2330 站回 5 日線再補回 1/3。'],
            watchlist: ['3443 等法說後再決定是否加碼。'],
          },
        }}
      />
    )

    expect(screen.getByRole('button', { name: '重新分析今日收盤' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '前往籌碼' })).toBeInTheDocument()
    expect(screen.getByText('收盤後儀式模式')).toBeInTheDocument()
    expect(screen.getByText('週報匯出內容')).toBeInTheDocument()
  })
})
