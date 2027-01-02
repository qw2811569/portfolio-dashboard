// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HoldingsSummary } from '../../src/components/holdings/HoldingsSummary.jsx'
import TradeWizardStep3Preview from '../../src/components/trade/TradeWizardStep3Preview.jsx'
import { buildFixedClosingReport } from '../../src/lib/fixedClosingReport.js'
import { isPrintableDailyReport, normalizeDailyPrintPayload } from '../../src/lib/dailyPrintPayload.js'
import { aggregateHoldingMetrics } from '../../src/lib/holdingDisplayMetrics.js'
import { summarizeDayValuation } from '../../src/lib/dayValuation.js'
import { normalizeHoldings } from '../../src/lib/holdings.js'
import { previewTradeApply } from '../../src/lib/tradeApply.js'
import { buildWeeklyReportTemplate } from '../../src/lib/promptTemplateCatalog.js'

vi.mock('../../src/seedData.js', async (importOriginal) => ({
  ...(await importOriginal()),
  STOCK_META: { 2330: { industry: '半導體' }, 2454: { industry: '半導體' } },
}))

const date = '2026-12-23'
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-23T22:35:00+08:00'))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function closingReport(count) {
  const holdings = ['2330', '2454', '2603', '2618'].slice(0, count).map((code) => ({
    code,
    name: code,
    type: 'stock',
    qty: 11,
    cost: 20,
  }))
  return buildFixedClosingReport({
    holdings,
    dataDate: date,
    generatedAt: date + 'T22:35:00+08:00',
    closePrices: Object.fromEntries(
      holdings.map(({ code }, i) => [
        code,
        { close: i < 2 ? 20.4 : 19.6, previousClose: 20, asOf: date },
      ])
    ),
    chips: Object.fromEntries(holdings.map(({ code }) => [code, { verdict: '中性' }])),
    chipsDate: date,
    eventsStatus: 'empty',
  })
}

it.each([
  [4, false, '+0', '+9', '-9'],
  [2, false, '+9', '+9', null],
  [2, true, '+8', '+8', null],
])('prints industry subtotals for %i positions (legacy: %s)', (count, legacy, cover, gain, loss) => {
  const dailyReport = closingReport(count)
  expect(isPrintableDailyReport(dailyReport)).toBe(true)
  if (legacy) {
    // Legacy covers stored 4 + 4 instead of rounding the full 4.4 + 4.4.
    dailyReport.totalTodayPnl = 8
    const stats = dailyReport.fixedMarketNote.blocks.find((block) => block.id === 'stats')
    stats.items.find((item) => item.key === 'dayPnl').rawValue = 8
  }
  const payload = normalizeDailyPrintPayload({ dailyReport })
  const sheet = document.createElement('div')
  sheet.innerHTML = `
    <i data-print-bind="kpi-today-pnl"></i>
    <div data-print-list="theme-section"></div><div data-print-list="theme-section"></div>
    <div data-print-list="roll-call-rows"></div>`
  document.body.append(sheet)
  try {
    window.eval(readFileSync('public/daily-print-render.js', 'utf8'))
    window.renderDailyPrint(payload)
    expect(sheet.querySelector('i').textContent).toBe(cover)
    const groups = [...sheet.querySelectorAll('.industry-header')].map((el) => el.textContent)
    expect(groups).toContain('AI · 半導體2 檔 · 今日合計 ' + gain)
    const themes = [...sheet.querySelectorAll('[data-print-list="theme-section"]')]
      .map((el) => el.textContent)
      .join(' ')
    expect(themes).toContain('群淨貢獻' + gain)
    if (loss) {
      expect(groups).toContain('其他2 檔 · 今日合計 ' + loss)
      expect(themes).toContain('群淨貢獻' + loss)
    }
  } finally {
    sheet.remove()
  }
  const fallback = normalizeDailyPrintPayload({
    holdings: [],
    dailyReport: { changes: dailyReport.changes, totalTodayPnl: dailyReport.totalTodayPnl },
  })
  expect(fallback.rollCallGroupTotals.other).toBe(loss ? 0 : legacy ? 8 : 9)
})

const held = { code: '2330', name: '2330', qty: 90, cost: 10, price: 10.45 }
const missingCost = { ...held, cost: null }
const unpriced = { code: '2317', name: '2317', qty: 3, cost: 11, price: null }
const second = { ...unpriced, price: 12 }

it.each([
  ['missing cost', [missingCost], 940.5, null, '941', '—'],
  ['partial cost', [missingCost, second], 976.5, 33, '977', '33'],
  ['zero cost', [{ ...held, cost: 0 }], 940.5, 0, '941', '0'],
  ['missing price', [unpriced], null, null, '—', '—'],
  ['partial price', [held, unpriced], 940.5, 900, '941', '900'],
  ['empty', [], 0, 0, '0', '0'],
  ['zero shares', [{ ...held, qty: 0 }], 0, 0, '0', '0'],
])('keeps unknown totals distinct from zero for %s', (_, rows, value, cost, market, basis) => {
  const holdings = normalizeHoldings(rows)
  const aggregate = aggregateHoldingMetrics(holdings)
  const valuation = summarizeDayValuation(holdings)
  for (const totals of [aggregate, valuation]) {
    if (value == null) expect(totals.knownMarketValue).toBe(null)
    else expect(totals.knownMarketValue).toBeCloseTo(value, 8)
    expect(totals.knownCostBasis).toBe(cost)
    expect(totals.costBasis).toBe(cost ?? 0)
  }
  const summary = render(
    createElement(HoldingsSummary, {
      holdings,
      totalVal: valuation.totalValue,
      totalCost: valuation.knownCostBasis,
    })
  ).container
  expect(summary.textContent).toContain('總成本' + basis + '總市值' + market)
  const preview = { trades: [{}], changes: [], after: holdings }
  const wizard = render(createElement(TradeWizardStep3Preview, { preview })).container
  expect(wizard.textContent).toContain('新總部位' + (value == null ? '—' : '$' + market))
  const payload = normalizeDailyPrintPayload({ dailyReport: { changes: [] }, holdings })
  expect(payload.totalVal).toBe(aggregate.knownMarketValue)
  const prompt = buildWeeklyReportTemplate({
    holdings,
    totalVal: aggregate.pricedValue,
    totalCost: aggregate.costBasis,
    totalPnl: aggregate.pnl,
  })
  if (value == null) {
    expect(prompt).toContain('持股市值／未實現損益／未實現報酬率無法計算')
  } else {
    expect(prompt).toContain('持股市值：' + market)
    expect(prompt).toContain('總成本：' + (cost == null ? '資料不完整' : basis))
  }
})

it('shows an unknown total when the only priced holding is sold', () => {
  const preview = previewTradeApply({
    holdings: [{ ...held, qty: 11, price: 10.4 }, unpriced],
    trades: [{ code: '2330', action: '賣出', price: 10.4, qty: 11, fee: 1, tax: 0, date }],
  })
  expect(preview.blockReasons).toEqual([])
  const wizard = render(createElement(TradeWizardStep3Preview, { preview })).container
  expect(wizard.textContent).toContain('新總部位—')
  expect(wizard.textContent).not.toContain('新總部位$0')
})
