// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DailyReportPanel } from '../../src/components/reports/DailyReportPanel.jsx'
import { AGGREGATE_ONLY_REPORT_REDACTED_COPY } from '../../src/lib/aggregateOnlyView.js'
import {
  collectAllExposedSurfaceStrings,
  findLeakedTokens,
} from '../lib/aggregateOnlySweepFixture.js'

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

describe('DailyReportPanel: aggregate-only portfolios never print AI prose', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  const T = { code: '9915', name: '巳午報文股' }
  const said = `${T.name}（${T.code}）`
  const text = {
    signalSummary: `看 ${said}`,
    heroCopy: `主線 ${said}`,
    conclusionHeadline: `${said} 領漲`,
    conclusionAccent: T.name,
    conclusionPullquote: said,
    pullquote: said,
    insight: `量增 ${said}`,
    aiInsight: `AI 說 ${said} 強`,
    summary: said,
    fundamentalSummary: said,
    fundamentalInsight: said,
    aiHeadline: said,
    verdict: said,
    aggregateStats: { summary: said, netEffectText: said, headline: said },
    needsReview: [{ id: 'n1', title: `${said} 待復盤`, stocks: [T.code] }],
    eventCorrelations: [
      { title: said, date: '2026/12/24', relatedStocks: [{ code: T.code, name: T.name }] },
    ],
    anomalies: [{ code: T.code, name: T.name, reason: said }],
    eventAssessments: [{ title: said, code: T.code }],
    tomorrowActionCard: { title: said, body: said },
    headline: said,
    crossPortfolioEvents: [
      {
        key: 'x1',
        title: said,
        date: '2026-04-21',
        codes: [T.code],
        stocks: [T.code],
        portfolios: [
          { id: 'a', name: '示範甲', codes: [T.code], matchedCodes: [T.code] },
          { id: 'b', name: '示範乙', codes: [T.code], matchedCodes: [T.code] },
        ],
      },
    ],
    finmindConfirmation: {
      expectedMarketDate: '2026-04-19',
      status: 'confirmed',
      pendingCodes: [T.code, T.code],
      shareholdingPendingCodes: [T.code, T.code, T.code],
    },
  }
  const note = {
    headline: `今早 ${said}`,
    summary: said,
    lead: said,
    focusPoints: [said],
    sections: {},
  }

  function show(viewMode, stage) {
    const { container } = render(
      <DailyReportPanel
        {...baseProps}
        viewMode={viewMode}
        dailyReport={{ ...buildDailyReport(), ...text, analysisStage: stage }}
        morningNote={note}
        analysisHistory={buildSameDayHistory().map((row) => ({ ...row, ...text }))}
      />
    )
    const toggle = screen.queryByTestId('daily-diff-toggle')
    if (toggle) fireEvent.click(toggle)
    return {
      container,
      leaked: findLeakedTokens(collectAllExposedSurfaceStrings(container), [T.code, T.name]),
    }
  }

  it.each(['t1-confirmed', 't0-preliminary'])(
    '%s: totals stay, the notice shows once, no stock is named',
    (stage) => {
      const { container, leaked } = show('insider-compressed', stage)
      expect(leaked).toEqual([])
      expect(container.textContent.split(AGGREGATE_ONLY_REPORT_REDACTED_COPY)).toHaveLength(2)
      expect(screen.getAllByTestId('aggregate-daily-summary').length).toBeGreaterThan(0)
      if (stage === 't1-confirmed') {
        expect(container.textContent).toContain('外資持股尚未確認：3 檔')
      }
    }
  )

  it.each(['t1-confirmed', 't0-preliminary'])(
    '%s: a retail portfolio still reads it all',
    (stage) => {
      expect(show('retail', stage).leaked).toEqual([T.code, T.name])
    }
  )
})
