// @vitest-environment jsdom

import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DailyReportPanel } from '../../src/components/reports/DailyReportPanel.jsx'

const baseProps = {
  morningNote: null,
  analysisHistory: [],
  analyzing: false,
  analyzeStep: '',
  stressResult: null,
  stressTesting: false,
  dailyExpanded: true,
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
  operatingContext: { portfolio: { id: '9990' }, portfolioLabel: '組合 9990' },
  holdings: [
    { code: '2330', name: '台積電', todayPct: 2.5, signal: '順風 · 主線延續' },
    { code: '2454', name: '聯發科', todayPct: -1.1, signal: '逆風 · 留意停損' },
  ],
}

function buildDailyReport() {
  return {
    id: 'daily-viewmode',
    date: '2026/04/19',
    time: '18:40',
    totalTodayPnl: 128,
    analysisStatus: 'succeeded',
    stockSignalMeta: { contractEnabled: true, targetCount: 2, validCount: 2 },
    stockBreakdownRows: [
      {
        code: '2330',
        name: '台積電',
        todayPct: 2.5,
        signal: '順風 · 加碼有理',
        rowKind: 'signal',
      },
      {
        code: '2454',
        name: '聯發科',
        todayPct: -1.1,
        signal: '逆風 · 留意停損',
        rowKind: 'signal',
      },
    ],
    changes: [
      {
        code: '2330',
        name: '台積電',
        price: 880,
        changePct: 2.5,
        todayPnl: 180,
      },
      {
        code: '2454',
        name: '聯發科',
        price: 1220,
        changePct: -1.1,
        todayPnl: -52,
      },
    ],
    anomalies: [],
    eventCorrelations: [],
    eventAssessments: [],
    needsReview: [],
    aiInsight: '今日先收斂成組合層級結論。',
    analysisStage: 't1-confirmed',
    analysisStageLabel: '資料確認版',
    analysisVersion: 2,
    rerunReason: 'finmind-confirmed',
    finmindConfirmation: {
      expectedMarketDate: '2026-04-19',
      status: 'confirmed',
      pendingCodes: [],
    },
  }
}

function buildSameDayHistory() {
  return [
    buildDailyReport(),
    {
      id: 'daily-viewmode-t0',
      date: '2026/04/19',
      time: '14:03',
      totalTodayPnl: 96,
      changes: [],
      analysisStatus: 'partial',
      stockSignalMeta: { contractEnabled: true, targetCount: 2, validCount: 0 },
      stockBreakdownRows: [],
      anomalies: [],
      eventCorrelations: [],
      eventAssessments: [],
      needsReview: [],
      aiInsight: '先收斂成收盤快版結論。',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      analysisVersion: 1,
      finmindDataCount: 1,
      finmindConfirmation: {
        expectedMarketDate: '2026-04-19',
        status: 'preliminary',
        pendingCodes: ['2330'],
      },
    },
  ]
}

describe('components/DailyReportPanel viewMode', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('hides per-stock daily rows in insider-compressed mode', () => {
    const { container } = render(
      <DailyReportPanel
        {...baseProps}
        viewMode="insider-compressed"
        dailyReport={buildDailyReport()}
      />
    )

    const complianceNote = screen.getByTestId('viewmode-compliance-note')
    const dailyPanel = container.querySelector('[data-testid="daily-panel"]')

    expect(complianceNote).toBeInTheDocument()
    expect(complianceNote).toHaveAttribute('role', 'top-banner')
    expect(complianceNote).toHaveTextContent('這是合規壓縮版 · 僅保留組合層級觀察 · 不顯示個股細節')
    expect(dailyPanel?.firstElementChild).toBe(complianceNote)
    expect(screen.getByTestId('aggregate-daily-summary')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-ready-meta-disclosure')).not.toBeInTheDocument()
    expect(screen.queryByText('台積電')).not.toBeInTheDocument()
    expect(screen.queryByText('聯發科')).not.toBeInTheDocument()
  })

  it('shows aggregate-only same-day diff details in insider-compressed mode', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        viewMode="insider-compressed"
        analysisHistory={buildSameDayHistory()}
        dailyReport={buildDailyReport()}
      />
    )

    fireEvent.click(screen.getByTestId('daily-diff-toggle'))

    expect(screen.getByTestId('daily-diff-pane')).toHaveTextContent(
      't0/t1 只顯示組合層級差異，不展開個股細節'
    )
    expect(screen.queryByText('AI 總結')).not.toBeInTheDocument()
  })

  it('renders same-day diff markdown as semantic structure instead of raw syntax', () => {
    const currentReport = {
      ...buildDailyReport(),
      aiInsight:
        '## 今日總結\n**本次建議** 先看法說。\n\n| 代號 | 重點 |\n| --- | --- |\n| 2330 | 法說 |',
    }
    const previousReport = {
      ...buildSameDayHistory()[1],
      aiInsight: '## 今日總結\n先看收盤快版。',
    }

    render(
      <DailyReportPanel
        {...baseProps}
        viewMode="retail"
        analysisHistory={[currentReport, previousReport]}
        dailyReport={currentReport}
      />
    )

    fireEvent.click(screen.getByTestId('daily-diff-toggle'))

    const diffPane = screen.getByTestId('daily-diff-pane')

    expect(diffPane.querySelector('h2')).toHaveTextContent('今日總結')
    expect(diffPane.querySelector('strong')).toHaveTextContent('本次建議')
    expect(diffPane.querySelector('table')).toBeInTheDocument()
    expect(diffPane.textContent).not.toContain('## ')
    expect(diffPane.textContent).not.toContain('**')
  })

  it('renders per-stock daily rows in owner mode', () => {
    render(<DailyReportPanel {...baseProps} viewMode="owner" dailyReport={buildDailyReport()} />)

    fireEvent.click(screen.getByTestId('stock-breakdown-filter-chip-all'))

    expect(screen.getAllByText('台積電').length).toBeGreaterThan(0)
    expect(screen.getAllByText('聯發科').length).toBeGreaterThan(0)
    expect(screen.queryByTestId('viewmode-compliance-note')).not.toBeInTheDocument()
  })

  it('keeps retail mode free of compliance note banners', () => {
    render(<DailyReportPanel {...baseProps} viewMode="retail" dailyReport={buildDailyReport()} />)

    fireEvent.click(screen.getByTestId('stock-breakdown-filter-chip-all'))

    expect(screen.getAllByText('台積電').length).toBeGreaterThan(0)
    expect(screen.getAllByText('聯發科').length).toBeGreaterThan(0)
    expect(screen.queryByTestId('viewmode-compliance-note')).not.toBeInTheDocument()
  })

  it('keeps a complete t1 report visible when only shared holding freshness is aging', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        viewMode="retail"
        staleStatus="stale"
        staleStatusScope="holdings"
        dailyReport={buildDailyReport()}
      />
    )

    expect(screen.queryByTestId('accuracy-gate-block')).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-ready-state')).toBeInTheDocument()
    expect(screen.getAllByText('今日先收斂成組合層級結論。').length).toBeGreaterThan(0)
  })

  it.each([
    ['t0-preliminary full usable', { analysisStage: 't0-preliminary' }, false],
    ['t1-confirmed full usable', { analysisStage: 't1-confirmed' }, true],
    [
      't1-confirmed summary usable',
      {
        analysisStage: 't1-confirmed',
        analysisStatus: 'partial',
        stockSignalMeta: { contractEnabled: true, targetCount: 2, validCount: 0 },
        stockBreakdownRows: [],
      },
      false,
    ],
    ['legacy full usable', { analysisStage: 'legacy' }, false],
  ])('applies full-usable and t1-only ready policy for %s', (_label, overrides, shouldReady) => {
    render(
      <DailyReportPanel
        {...baseProps}
        viewMode="retail"
        dailyReport={{ ...buildDailyReport(), ...overrides }}
      />
    )

    if (shouldReady) {
      expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'ready')
      expect(screen.getByTestId('daily-ready-state')).toBeInTheDocument()
      return
    }

    expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'partial')
    expect(screen.queryByTestId('daily-ready-state')).not.toBeInTheDocument()
  })

  it('summary tier shows breakdown + fundamentals + archive and hides pillars + hit-rate', () => {
    const summaryReport = {
      ...buildDailyReport(),
      id: 'daily-summary-visible-data',
      analysisStatus: 'partial',
      stockSignalMeta: { contractEnabled: true, targetCount: 2, validCount: 0 },
      stockBreakdownRows: [
        {
          code: '2330',
          name: '台積電',
          todayPct: 3.2,
          weight: 0.28,
          signal: '順風 · 加碼有理',
          rowKind: 'fallback',
          isAnomaly: true,
        },
      ],
      fundamentalSummary: '月營收 YoY +18%，法人資料等待完整評論。',
      eventCorrelations: [{ id: 'event-1', title: '法說會', relatedStocks: [] }],
      aiInsight: '快版摘要已有，但個股完整證據尚未補齊。',
    }

    render(<DailyReportPanel {...baseProps} viewMode="retail" dailyReport={summaryReport} />)

    expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'partial')
    expect(screen.getByTestId('daily-partial-state')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-ready-state')).not.toBeInTheDocument()
    expect(screen.getByTestId('stock-breakdown-section')).toBeInTheDocument()
    expect(screen.getByTestId('daily-fundamentals-evidence')).toBeInTheDocument()
    expect(screen.getByTestId('daily-archive-date-input')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-pillars')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-hit-rate-chart')).not.toBeInTheDocument()
  })

  it('data-only tier shows source badge with AI缺 marker', () => {
    const dataOnlyReport = {
      ...buildDailyReport(),
      id: 'daily-data-only',
      aiInsight: null,
      analysisStatus: 'succeeded',
      stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
      stockBreakdownRows: [
        {
          code: '2330',
          name: '台積電',
          todayPct: 1.2,
          weight: 0.28,
          signal: '穩 · 按計畫檢查',
          rowKind: 'ai',
          isAnomaly: true,
        },
      ],
    }

    render(<DailyReportPanel {...baseProps} viewMode="retail" dailyReport={dataOnlyReport} />)

    expect(screen.getByTestId('source-completeness-badge')).toHaveAttribute(
      'title',
      expect.stringContaining('AI 評論 缺')
    )
  })

  it('source badge reflects archive selected report (not panel current)', () => {
    const currentReport = {
      ...buildDailyReport(),
      id: 'daily-current-source-complete',
      date: '2026/04/20',
      finmind: { revenue: [{ revenue: 1000 }] },
      eventCorrelations: [{ id: 'current-news', title: 'current event' }],
    }
    const archiveReport = {
      ...buildDailyReport(),
      id: 'daily-archive-source-missing',
      date: '2026/04/19',
      time: '18:12',
      finmind: {},
      eventCorrelations: [],
      eventAssessments: [],
      previewEvents: [],
    }

    render(
      <DailyReportPanel
        {...baseProps}
        viewMode="retail"
        dailyReport={currentReport}
        analysisHistory={[archiveReport]}
      />
    )

    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-04-19' },
    })

    const badge = screen.getByTestId('source-completeness-badge')
    expect(screen.getByTestId('daily-ready-state')).toHaveTextContent('READY · 18:12 · 截至 4/19')
    expect(badge).toHaveAttribute('title', expect.stringContaining('FinMind 缺'))
    expect(badge).toHaveAttribute('title', expect.stringContaining('新聞 缺'))
  })

  it('FinMind badge does NOT show complete when confirmedDatasets=0', () => {
    const report = {
      ...buildDailyReport(),
      id: 'daily-finmind-applicable-only',
      finmind: {},
      finmindConfirmation: {
        status: 'partial',
        confirmedDatasets: 0,
        applicableDatasets: 4,
      },
    }

    render(<DailyReportPanel {...baseProps} viewMode="retail" dailyReport={report} />)

    const badge = screen.getByTestId('source-completeness-badge')
    expect(badge).toHaveAttribute('title', expect.stringContaining('FinMind 缺'))
    expect(badge).not.toHaveAttribute('title', expect.stringContaining('FinMind ✓'))
  })

  it('FinMind badge surfaces quota degraded source state', () => {
    const report = {
      ...buildDailyReport(),
      id: 'daily-finmind-quota-degraded',
      sources: {
        finmind: {
          degradedMeta: { reason: 'quota-exceeded' },
        },
      },
      finmind: {},
      finmindConfirmation: {
        status: 'quota_degraded',
        degradedReason: 'quota-exceeded',
      },
    }

    render(<DailyReportPanel {...baseProps} viewMode="retail" dailyReport={report} />)

    const badge = screen.getByTestId('source-completeness-badge')
    const finmindDot = badge.querySelector('[data-source-key="finmind"]')
    expect(finmindDot).toHaveAttribute('data-source-state', 'degraded')
    expect(finmindDot).toHaveAttribute('title', 'FinMind 資料量暫滿 · 顯示備用資料')
  })

  it('news badge does NOT show complete when report has no news arrays', () => {
    const report = {
      ...buildDailyReport(),
      id: 'daily-no-report-news',
      eventCorrelations: [],
      eventAssessments: [],
      needsReview: [{ id: 'risk-review', reason: '不是新聞證據' }],
      previewEvents: [],
    }

    render(
      <DailyReportPanel
        {...baseProps}
        viewMode="retail"
        dailyReport={report}
        newsEvents={[{ id: 'global-news', title: 'global event' }]}
      />
    )

    const badge = screen.getByTestId('source-completeness-badge')
    expect(badge).toHaveAttribute('title', expect.stringContaining('新聞 缺'))
    expect(badge).not.toHaveAttribute('title', expect.stringContaining('新聞 ✓'))
  })

  it('keeps legacy sticky reports on the aggregate path in insider-compressed mode', () => {
    // Lockdown 2026-05-08 — fix for 「完全沒改變」 added 'legacy' to the
    // isDailyReady enum (DailyReportPanel.jsx:305-312). That gate also
    // requires `!isInsiderCompressed` (line 554), so insider-compressed
    // viewers MUST still land on the aggregate / compliance-banner path
    // even when their sticky `pf-me-daily-report-v1` is normalized to
    // `analysisStage:'legacy'`. Adversarial debug log:
    // `.tmp/v3-debug-no-visible-change/round-log.md` Codex R4 反駁 1.
    const legacyReport = { ...buildDailyReport(), analysisStage: 'legacy' }
    render(
      <DailyReportPanel {...baseProps} viewMode="insider-compressed" dailyReport={legacyReport} />
    )

    expect(screen.getByTestId('viewmode-compliance-note')).toBeInTheDocument()
    expect(screen.getByTestId('daily-partial-state')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-ready-meta-disclosure')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-ready-state')).not.toBeInTheDocument()
    expect(screen.queryByText('台積電')).not.toBeInTheDocument()
  })

  it('localizes the freshness gate when daily data is still missing', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        viewMode="retail"
        staleStatus="missing"
        dailyReport={buildDailyReport()}
      />
    )

    expect(screen.getByTestId('accuracy-gate-block')).toHaveAttribute('data-reason', 'stale-data')
    expect(screen.getByTestId('accuracy-gate-block')).toHaveTextContent('資料不足以支持完整分析')
    expect(screen.getByTestId('accuracy-gate-block')).not.toHaveTextContent('missing')
  })

  it('PD-93 fix-2: insider-compressed expanded HoldingsChanges matches DailyReportSummary for partial missing coverage without leaking codes', () => {
    const partialReport = {
      ...buildDailyReport(),
      date: '2026/05/12',
      finmindConfirmation: {
        expectedMarketDate: '2026-05-12',
        status: 'confirmed',
        pendingCodes: [],
      },
      totalTodayPnl: 1700,
      changes: Array.from({ length: 20 }, (_, i) =>
        i < 15
          ? {
              code: String(2300 + i),
              name: `股${i}`,
              price: 100,
              change: 1,
              changePct: 1,
              todayPnl: 110,
            }
          : {
              code: String(2300 + i),
              name: `股${i}`,
              price: 100,
              change: null,
              changePct: null,
              todayPnl: 0,
            }
      ),
      stockSignalMeta: {
        contractEnabled: true,
        source: 'ai-stock-signals',
        targetCount: 2,
        validCount: 2,
      },
      stockBreakdownRows: [
        {
          code: '2300',
          name: '股0',
          todayPct: 1,
          signal: '順風 · 加碼有理',
          rowKind: 'ai',
          aiStatus: 'ok',
        },
        {
          code: '2301',
          name: '股1',
          todayPct: 1,
          signal: '順風 · 加碼有理',
          rowKind: 'ai',
          aiStatus: 'ok',
        },
      ],
      aiInsight: '組合層級觀察。',
    }
    delete partialReport.pricedTodayPnlCount
    delete partialReport.missingTodayPnlCount

    function Wrapper() {
      const [expanded, setExpanded] = useState(false)
      return (
        <DailyReportPanel
          {...baseProps}
          viewMode="insider-compressed"
          dailyExpanded={expanded}
          setDailyExpanded={setExpanded}
          dailyReport={partialReport}
          holdings={partialReport.changes.map((c) => ({ code: c.code, name: c.name }))}
        />
      )
    }

    const { container } = render(<Wrapper />)
    expect(screen.queryByText('持倉今日變化')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('2026/05/12 收盤分析'))

    const text = container.textContent || ''
    expect(text).toContain('+1,700（5 檔今日無報價，未計入）')
    const expandedCard = screen
      .getByText('持倉今日變化')
      .closest('[data-testid="aggregate-daily-summary"]')
    expect(expandedCard).toBeTruthy()
    expect(expandedCard?.textContent).toContain('組合今日損益 +1,700（5 檔今日無報價，未計入）')
    expect(text).not.toContain('2300')
    expect(text).not.toContain('2319')
    expect(text).not.toContain('股0')
  })

  it('PD-93 fix-2: insider-compressed expanded HoldingsChanges shows dash (not +0) for all-missing legacy fake-zero report', () => {
    const allMissingReport = {
      ...buildDailyReport(),
      date: '2026/05/12',
      finmindConfirmation: {
        expectedMarketDate: '2026-05-12',
        status: 'confirmed',
        pendingCodes: [],
      },
      totalTodayPnl: 0,
      changes: Array.from({ length: 20 }, (_, i) => ({
        code: String(2300 + i),
        name: `股${i}`,
        price: 100,
        change: null,
        changePct: null,
        todayPnl: 0,
      })),
      stockSignalMeta: {
        contractEnabled: true,
        source: 'ai-stock-signals',
        targetCount: 2,
        validCount: 2,
      },
      stockBreakdownRows: [
        {
          code: '2300',
          name: '股0',
          todayPct: 0,
          signal: '順風 · 加碼有理',
          rowKind: 'ai',
          aiStatus: 'ok',
        },
        {
          code: '2301',
          name: '股1',
          todayPct: 0,
          signal: '逆風 · 留意停損',
          rowKind: 'ai',
          aiStatus: 'ok',
        },
      ],
      aiInsight: '組合層級觀察。',
    }
    delete allMissingReport.pricedTodayPnlCount
    delete allMissingReport.missingTodayPnlCount

    function Wrapper() {
      const [expanded, setExpanded] = useState(false)
      return (
        <DailyReportPanel
          {...baseProps}
          viewMode="insider-compressed"
          dailyExpanded={expanded}
          setDailyExpanded={setExpanded}
          dailyReport={allMissingReport}
          holdings={allMissingReport.changes.map((c) => ({ code: c.code, name: c.name }))}
        />
      )
    }

    const { container } = render(<Wrapper />)
    fireEvent.click(screen.getByText('2026/05/12 收盤分析'))

    const text = container.textContent || ''
    expect(text).toContain('無法計算（20 檔今日無報價，未計入）')
    const expandedCard = screen
      .getByText('持倉今日變化')
      .closest('[data-testid="aggregate-daily-summary"]')
    expect(expandedCard).toBeTruthy()
    expect(expandedCard?.textContent).toContain('組合今日損益 —（20 檔今日無報價，未計入）')
    expect(expandedCard?.textContent).not.toContain('組合今日損益 +0')
    expect(text).not.toContain('2300')
    expect(text).not.toContain('股0')
  })

  it('PD-93 fix-2: DailyReportPanel waiting state surfaces missing-quote note when live portfolioFloat is null and report misses 5 quotes', () => {
    const waitingReport = {
      ...buildDailyReport(),
      waiting: true,
      analysisStage: '',
      assessments: [],
      totalTodayPnl: 1700,
      pricedTodayPnlCount: 15,
      missingTodayPnlCount: 5,
    }
    const { container } = render(
      <DailyReportPanel
        {...baseProps}
        viewMode="retail"
        portfolioFloat={null}
        dailyReport={waitingReport}
      />
    )
    expect(screen.getByTestId('daily-waiting-state')).toBeInTheDocument()
    const text = container.textContent || ''
    expect(text).toContain('+1,700')
    expect(text).toContain('5 檔今日無報價，未計入')
  })
})
