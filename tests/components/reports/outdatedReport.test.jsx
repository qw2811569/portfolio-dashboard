// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DailyConnectedPanel } from '../../../src/components/reports/DailyConnectedPanel.jsx'
import { DailyReportPanel } from '../../../src/components/reports/DailyReportPanel.jsx'
import { PortfolioPanelsProvider } from '../../../src/contexts/PortfolioPanelsContext.jsx'
import { GOOD_DAILY_REPORT_2026_05_12 } from '../../fixtures/dailyReports.js'

const report = (overrides = {}) => ({
  ...GOOD_DAILY_REPORT_2026_05_12,
  id: 'r-1126',
  date: '2026/11/26',
  displayDate: '2026/11/26',
  marketDate: '2026-11-26',
  ...overrides,
})
const lastDay = {
  id: 'r-1222',
  date: '2026/12/22',
  displayDate: '2026/12/22',
  marketDate: '2026-12-22',
}
const preliminary = report({
  analysisStage: 't0-preliminary',
  previewEvents: [{ id: 'p1', title: '測試', body: '測試預覽事件' }],
})
const renderPanel = (props) =>
  render(
    <DailyReportPanel
      analysisHistory={[]}
      analyzing={false}
      setDailyExpanded={vi.fn()}
      runDailyAnalysis={vi.fn()}
      setTab={vi.fn()}
      setExpandedNews={vi.fn()}
      operatingContext={{ portfolio: { id: 'me' }, portfolioLabel: '測試組合' }}
      holdings={[{ code: '2330', name: '台積電' }]}
      holdingsPriceIndexState={{ status: 'unavailable', data: null }}
      lastClosedTradingDay="2026-12-22"
      {...props}
    />
  )

describe('reports page · the newest report is older than the last trading day', () => {
  afterEach(() => {
    cleanup()
    window.history.replaceState(null, '', '/')
  })

  it('says so before anything else', () => {
    renderPanel({ dailyReport: preliminary })
    const notice = screen.getByTestId('daily-outdated-report')
    expect(notice).toHaveTextContent('最新一份是 11/26')
    expect(notice).toHaveTextContent(
      '最近一個交易日 12/22 沒有可顯示的收盤分析，下面是 11/26 的報告。'
    )
    expect(screen.getByTestId('daily-panel').firstElementChild).toBe(notice)
  })

  it('does not point at a report the waiting page does not show', () => {
    window.history.replaceState(null, '', '/?dailyDemoState=waiting')
    renderPanel({ dailyReport: preliminary })
    expect(screen.getByTestId('daily-outdated-report')).toHaveTextContent(
      /12\/22 沒有可顯示的收盤分析。$/
    )
  })

  it('does not ask whether today is worth 8 minutes', () => {
    renderPanel({ dailyReport: preliminary, lastClosedTradingDay: '2026-11-26' })
    expect(screen.getByTestId('daily-ritual-hero')).toHaveTextContent('先看看今天值不值得花')
    cleanup()
    renderPanel({ dailyReport: preliminary })
    const hero = screen.getByTestId('daily-ritual-hero')
    expect(hero).not.toHaveTextContent('今天')
    expect(hero).toHaveTextContent('這份是 11/26 的報告。')
  })

  it('names the day of a confirmed report instead of calling it today’s', () => {
    renderPanel({ dailyReport: report() })
    expect(screen.getByTestId('daily-outdated-report')).toHaveTextContent('最新一份是 11/26')
    const text = screen.getByTestId('daily-panel').textContent
    expect(text).toContain('帶一份 11/26 的報告走。')
    expect(text).toContain('輸出 11/26 PDF')
    expect(text).not.toMatch(/今日報告|今日 PDF|今日儀式|今天真正需要看/)
  })

  it('names the day of an older report the user picked', () => {
    window.history.replaceState(null, '', '/?date=2026-11-26')
    renderPanel({
      dailyReport: report(lastDay),
      analysisHistory: [report(lastDay), report()],
    })
    expect(screen.queryByTestId('daily-outdated-report')).toBeNull()
    expect(screen.getByTestId('daily-panel')).toHaveTextContent('帶一份 11/26 的報告走。')
  })

  it('gets the last closed trading day from the page wrapper', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-23T10:00:00+08:00'))
    render(
      <PortfolioPanelsProvider data={{ dashboard: {} }} actions={{}}>
        <DailyConnectedPanel dailyReport={report()} setDailyExpanded={vi.fn()} />
      </PortfolioPanelsProvider>
    )
    expect(screen.getByTestId('daily-outdated-report')).toHaveTextContent('最近一個交易日 12/22')
    vi.useRealTimers()
  })

  it('stays quiet for the report of the last trading day, and when that day is unknown', () => {
    const { rerender } = renderPanel({ dailyReport: report(lastDay) })
    expect(screen.queryByTestId('daily-outdated-report')).toBeNull()
    expect(screen.getByTestId('daily-panel')).toHaveTextContent('帶一份今日報告走。')
    rerender(<div />)
    renderPanel({ dailyReport: report(), lastClosedTradingDay: null })
    expect(screen.queryByTestId('daily-outdated-report')).toBeNull()
  })

  it('tells the user tonight’s closing analysis arrives at 22:35 before 22:55, then falls back after 22:55', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const dec24 = report({
      id: 'r-1224',
      date: '2026/12/24',
      displayDate: '2026/12/24',
      marketDate: '2026-12-24',
    })

    vi.setSystemTime(new Date('2026-12-28T14:00:00+08:00'))
    renderPanel({ dailyReport: dec24, lastClosedTradingDay: '2026-12-28' })
    expect(screen.getByTestId('daily-outdated-report')).toHaveTextContent(
      '12/28 的收盤分析晚上 22:35 出，下面是 12/24 的。'
    )

    cleanup()
    window.history.replaceState(null, '', '/?dailyDemoState=waiting')
    renderPanel({ dailyReport: dec24, lastClosedTradingDay: '2026-12-28' })
    expect(screen.getByTestId('daily-outdated-report')).toHaveTextContent(
      '12/28 的收盤分析晚上 22:35 出。'
    )

    cleanup()
    window.history.replaceState(null, '', '/')
    vi.setSystemTime(new Date('2026-12-28T22:55:00+08:00'))
    renderPanel({ dailyReport: dec24, lastClosedTradingDay: '2026-12-28' })
    expect(screen.getByTestId('daily-outdated-report')).toHaveTextContent(
      '最近一個交易日 12/28 沒有可顯示的收盤分析，下面是 12/24 的報告。'
    )
    vi.useRealTimers()
  })
})
