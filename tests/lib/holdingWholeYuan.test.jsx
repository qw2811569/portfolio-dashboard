// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Header from '../../src/components/Header.jsx'
import HoldingDetailPane from '../../src/components/holdings/HoldingDetailPane.jsx'
import { HoldingRow } from '../../src/components/holdings/HoldingsTable.jsx'
import { HoldingsGlanceViews } from '../../src/components/holdings/HoldingsGlanceViews.jsx'
import { HoldingsAggregateOnlyPanel } from '../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'
import { DashboardHeroMetrics } from '../../src/components/overview/DashboardHeroMetrics.jsx'
import {
  DuplicateHoldings,
  OverviewHeader,
  PortfolioSummaryList,
} from '../../src/components/overview/OverviewPanel.jsx'
import { DailyReportSummary } from '../../src/components/reports/DailyReportSummary.jsx'
import { AggregateDailySummary } from '../../src/components/reports/AggregateDailySummary.jsx'
import TradeWizardStep3Preview from '../../src/components/trade/TradeWizardStep3Preview.jsx'
import {
  normalizeHoldingMetrics,
  getHoldingReturnPct,
  getHoldingUnrealizedPnl,
  resolveHoldingPrice,
} from '../../src/lib/holdings.js'
import {
  buildQuoteDayReport,
  summarizeDayValuation,
  tagDayQuotes,
} from '../../src/lib/dayValuation.js'
import { resolveHoldingGlanceMetric } from '../../src/lib/holdingsGlanceMetrics.js'
import { previewTradeApply } from '../../src/lib/tradeApply.js'
import { buildStressTestSnapshot } from '../../src/lib/stressTestRuntime.js'
import {
  buildFixedMarketNote,
  renderFixedMarketNotePlainText,
} from '../../src/lib/fixedMarketNote.js'
import { normalizeDailyPrintPayload } from '../../src/lib/dailyPrintPayload.js'

const date = '2026-12-23'
const cases = [
  // qty, cost = yesterday, price, rows, total value, total P&L, row value, row P&L, headline
  [3, 11, 10.5, 1, 32, '-1', 32, '-1', '-$1'],
  [90, 10, 10.45, 1, 941, '+41', 941, '+41', '+$41'],
  [11, 10, 10.4, 2, 229, '+9', 114, '+4', '+$9'],
  [1, 10, 10.4, 1, 10, '+0', 10, '+0', '+$0.40'],
]

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-23T15:00:00+08:00'))
  vi.stubGlobal('fetch', async () => ({ ok: false }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const mount = (component, props) => render(createElement(component, props)).container
const text = (node, selector) =>
  (selector ? node.querySelector(selector) : node).textContent.replaceAll('−', '-')

it.each(cases)(
  'matches holding amounts for %i shares at cost %s and price %s',
  (qty, cost, price, count, value, pnl, rowValue, rowPnl, headline) => {
    const codes = ['2330', '2317'].slice(0, count)
    const rows = codes.map((code) =>
      normalizeHoldingMetrics({ code, name: code, type: '股票', price, qty, cost })
    )
    const prices = Object.fromEntries(
      codes.map((code) => [code, { price, yesterday: cost, change: price - cost, asOf: date }])
    )
    const holdings = tagDayQuotes(rows, { marketDate: date, prices })
    const holding = holdings[0]
    const { totalValue, totalPnl, today } = summarizeDayValuation(holdings)
    const report = {
      ...buildQuoteDayReport(holdings),
      date,
      totalTodayPnl: today.todayTotalPnl,
    }
    const portfolio = {
      id: 'test',
      name: 'Test',
      holdings,
      totalValue,
      totalPnl,
      holdingCount: count,
    }
    const header = mount(Header, {
      ready: true,
      activePortfolioId: 'test',
      viewMode: 'portfolio',
      OVERVIEW_VIEW_MODE: 'overview',
      PORTFOLIO_VIEW_MODE: 'portfolio',
      TABS: [],
      portfolioSummaries: [portfolio],
      portfolioHeadlineEnvelope: {
        scope: 'portfolio',
        portfolioId: 'test',
        state: 'available',
        asOf: date,
        priceComplete: true,
        moneyCoverage: { complete: true },
        money: totalPnl,
      },
    })
    expect(text(header, '[data-testid="header-portfolio-pnl-money"]')).toBe(headline)
    const overview = mount(OverviewHeader, { portfolioCount: 1, totalValue, totalPnl })
    expect(text(overview)).toContain('總市值' + value)
    expect(text(overview)).toContain('總損益' + pnl)
    expect(text(mount(PortfolioSummaryList, { portfolios: [portfolio] }), '.tn')).toBe(pnl)
    const duplicate = mount(DuplicateHoldings, {
      holdings: [{ code: '2330', totalValue, portfolios: [{ ...portfolio, qty, pnl: totalPnl }] }],
    })
    expect(text(duplicate)).toContain('合計市值 ' + value)
    expect(text(duplicate)).toContain('股 · ' + pnl)
    const rowMoney = rowPnl[0] + '$' + rowPnl.slice(1)
    const whole = pnl === '+0' ? '$0' : pnl[0] + '$' + pnl.slice(1)
    for (const metricMode of ['cumulative', 'today']) {
      const props = { holdings, metricMode, dailyReport: report }
      const table = mount(HoldingRow, {
        holding,
        metric: resolveHoldingGlanceMetric(holding, report, metricMode),
        expanded: true,
        portfolioTotalValue: totalValue,
      })
      expect(text(table, '.holdings-canonical-pnl-hero')).toBe(rowMoney)
      expect(text(table)).toContain('市值 $' + rowValue)
      const paper = mount(HoldingsGlanceViews, { ...props, viewMode: 'agate' })
      expect(text(paper, '.holdings-glance-agate-market')).toBe(String(rowValue))
      expect(text(paper, '.holdings-glance-agate-pnl')).toBe(
        qty === 1 && metricMode === 'today' ? '+0.40' : rowPnl
      )
      expect(text(paper, '.holdings-glance-agate-footer')).toContain('合計市值$' + value)
      expect(text(paper, '.holdings-glance-agate-footer > div:last-child .num')).toBe(headline)
      const aggregate = mount(HoldingsAggregateOnlyPanel, props)
      expect(text(aggregate, '[data-testid="aggregate-total-value"]')).toBe('$' + value)
      expect(text(aggregate, '[data-testid="aggregate-total-pnl"]')).toBe(whole)
    }
    mount(HoldingDetailPane, {
      open: true,
      detail: { ...holding, position: holding },
      portfolioTotalValue: totalValue,
    })
    expect(text(document, '[data-testid="holding-drawer-canonical-pnl"]')).toBe(rowMoney)
    expect(text(document, '.holding-drawer-canonical-position-grid')).toContain('$' + rowValue)
    const hero = mount(DashboardHeroMetrics, {
      holdings,
      tradeLog: [],
      holdingsReadConfirmed: true,
      todayPnlHasUsableNumber: true,
      todayTotalPnl: today.todayTotalPnl,
    })
    expect(text(hero, '[data-testid="dashboard-total-assets-value"]')).toContain(String(value))
    expect(text(hero, '[data-testid="dashboard-today-pnl-metric"]')).toContain(whole)
    const preview = previewTradeApply({
      holdings: [],
      trades: codes.map((code) => ({
        code,
        name: code,
        action: '買進',
        price,
        qty,
        date,
        time: '09:05',
        fee: 1,
        tax: 0,
      })),
    })
    expect(preview.blockReasons).toEqual([])
    const wizard = mount(TradeWizardStep3Preview, { preview })
    expect(text(wizard)).toContain('新總部位$' + value)
    const stress = buildStressTestSnapshot({
      holdings,
      priceMap: prices,
      resolveHoldingPrice,
      getHoldingReturnPct,
      getHoldingUnrealizedPnl,
    })
    expect(stress.totalValue).toBe(value)
    expect(text(mount(DailyReportSummary, { report }))).toContain(pnl)
    expect(text(mount(AggregateDailySummary, { totalTodayPnl: today.todayTotalPnl }))).toContain(
      '組合今日損益 ' + pnl
    )
    const payload = normalizeDailyPrintPayload({ holdings, dailyReport: report })
    const print = document.createElement('div')
    print.innerHTML =
      '<b data-print-bind="kpi-total-val"></b><b data-print-bind="kpi-today-pnl"></b>'
    document.body.append(print)
    try {
      const renderer = readFileSync('public/daily-print-render.js', 'utf8')
      window.eval(renderer)
      window.renderDailyPrint(payload)
      expect(text(print, '[data-print-bind="kpi-total-val"]')).toBe(String(value))
      expect(text(print, '[data-print-bind="kpi-today-pnl"]')).toBe(pnl)
    } finally {
      print.remove()
    }
    for (const kind of ['morning', 'closing']) {
      const note = buildFixedMarketNote({
        kind,
        holdings,
        dataDate: date,
        closeDate: date,
        closePrices: prices,
      })
      const stats = note.blocks.find((block) => block.id === 'stats').items
      const result = Object.fromEntries(stats.map((item) => [item.key, item.value]))
      expect(result.marketValue).toBe(String(value))
      expect(result.dayPnl).toBe(pnl === '+0' ? '0' : pnl)
      expect(result.unrealizedPnl).toBe(pnl === '+0' ? '0' : pnl)
      expect(renderFixedMarketNotePlainText(note)).toContain(result.marketValue)
    }
  }
)
