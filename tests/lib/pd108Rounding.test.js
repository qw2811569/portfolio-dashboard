// @vitest-environment jsdom
import { cleanup, render as mount } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HoldingsGlanceViews } from '../../src/components/holdings/HoldingsGlanceViews.jsx'
import { HoldingsPanel } from '../../src/components/holdings/HoldingsPanel.jsx'
import Header from '../../src/components/Header.jsx'
import { HoldingRow } from '../../src/components/holdings/HoldingsTable.jsx'
import { HoldingsAggregateOnlyPanel } from '../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'
import { computePricePositionSummary } from '../../src/components/holdings/PricePositionBar.jsx'
import { buildTodayActions } from '../../src/lib/holdingsActionRail.js'
import { normalizeHoldingMetrics } from '../../src/lib/holdings.js'
import { tagDayQuotes } from '../../src/lib/dayValuation.js'
import { summarizeHoldingsGlance } from '../../src/lib/holdingsGlanceMetrics.js'
import { previewTradeApply } from '../../src/lib/tradeApply.js'
import { buildTradeLogEntries } from '../../src/lib/tradeParseUtils.js'
import { roundReturnPctForDisplay } from '../../src/lib/holdingMath.js'
import { roundDecimal, roundForSignedDisplay } from '../../src/lib/numericUtils.js'

const date = '2026-12-23'
const now = new Date('2026-12-23T15:00:00+08:00')

function sellAllButOne(qty, fee) {
  const common = { code: '2330', name: '台積電', price: 10, tax: 0, date }
  const buy = previewTradeApply({
    holdings: [],
    trades: [{ ...common, action: '買進', qty, fee, time: '09:05' }],
  })
  expect(buy.blockReasons).toEqual([])
  const sale = previewTradeApply({
    holdings: buy.after,
    trades: [{ ...common, action: '賣出', qty: qty - 1, fee: 1, time: '10:05' }],
  })
  expect(sale.blockReasons).toEqual([])
  expect(sale.after[0].qty).toBe(1)
  return sale
}

describe('Partial sales and signed displays', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    vi.stubGlobal('fetch', async () => ({ ok: false }))
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it.each([
    [200, '+0', '-$0.01'],
    [8, '+0', '-$0.13'],
  ])(
    'preserves row and aggregate precision after buying %i shares and selling all but one',
    (qty, row, total) => {
      const sale = sellAllButOne(qty, 1)
      const holdings = tagDayQuotes(sale.after, {
        marketDate: date,
        prices: { 2330: { price: 10, yesterday: 10, change: 0, asOf: date } },
      })
      const glanceSummary = summarizeHoldingsGlance(holdings, null, 'cumulative')
      mount(createElement(HoldingsPanel, { holdings, glanceSummary }))
      mount(createElement(HoldingsGlanceViews, { holdings, viewMode: 'agate' }))
      const doc = document
      expect(doc.querySelector('.holdings-glance-agate-pnl')?.textContent).toBe(row)
      expect(
        doc.querySelector('.holdings-glance-agate-footer > div:last-child .num')?.textContent
      ).toBe(total)
      expect(doc.querySelector('[data-testid="holdings-glance-net-value"]')?.textContent).toBe(
        total
      )
    }
  )

  it.each([
    [200, 1, -1],
    [40, 1, -0.98],
    [1000, 15, -14.99],
  ])(
    'preserves realized P&L in the trade log for a purchase of %i shares',
    (qty, fee, expected) => {
      const sale = sellAllButOne(qty, fee)
      const [entry] = buildTradeLogEntries({
        parsed: { trades: sale.trades },
        tradeDate: date,
        now,
      })
      expect(entry.realized).toBe(expected)
      expect(sale.realizedPnl).toBe(expected)
    }
  )

  it.each([
    [11.5, 10, '-13.0%', '-13.04%', '-$1'],
    [20, 20.15, '+0.8%', '+0.75%', '+$0.15'],
    [10.368, 16.2, '+56.3%', '+56.25%', '+$6'],
    [12.8, 10, '-21.9%', '-21.87%', '-$3'],
  ])('formats unrealized results from cost %s at each outlet', (cost, price, one, two, money) => {
    const holdings = tagDayQuotes(
      [
        normalizeHoldingMetrics({
          code: '2330',
          name: '台積電',
          type: '股票',
          qty: 1,
          cost,
          price,
        }),
      ],
      { marketDate: date, prices: { 2330: { price, yesterday: price, change: 0, asOf: date } } }
    )
    const holding = holdings[0]
    const summary = summarizeHoldingsGlance(holdings, null, 'cumulative')
    const render = (component, props) => mount(createElement(component, props)).container
    const table = render(HoldingRow, { holding })
    expect(table.textContent.replaceAll('−', '-')).toContain(two)
    if (cost === 11.5) expect(table.textContent.replaceAll('−', '-')).toContain(money)
    const agate = render(HoldingsGlanceViews, { holdings, viewMode: 'agate' })
    expect(agate.querySelector('.holdings-glance-agate-pct')?.textContent).toBe(one)
    expect(
      agate.querySelector('.holdings-glance-agate-footer > div:last-child .num')?.textContent
    ).toBe(money)
    if (cost === 11.5)
      expect(agate.querySelector('.holdings-glance-agate-pnl')?.textContent).toBe('-1')
    const aggregate = render(HoldingsAggregateOnlyPanel, { holdings })
    expect(aggregate.textContent.replaceAll('−', '-')).toContain(one)
    if (cost === 11.5) expect(aggregate.textContent.replaceAll('−', '-')).toContain(money)
    const header = render(Header, {
      ready: true,
      activePortfolioId: 'test',
      viewMode: 'portfolio',
      OVERVIEW_VIEW_MODE: 'overview',
      PORTFOLIO_VIEW_MODE: 'portfolio',
      TABS: [],
      portfolioSummaries: [],
      portfolioHeadlineEnvelope: {
        scope: 'portfolio',
        portfolioId: 'test',
        state: 'available',
        asOf: date,
        priceComplete: true,
        moneyCoverage: { complete: true },
        percentCoverage: { complete: true },
        money: summary.netPnl,
        percent: ((price - cost) / cost) * 100,
      },
    })
    expect(header.querySelector('[data-testid="header-portfolio-pnl-percent"]')?.textContent).toBe(
      two
    )
    expect(header.querySelector('[data-testid="header-portfolio-pnl-money"]')?.textContent).toBe(
      money
    )
    expect(
      computePricePositionSummary({ cost, currentPrice: price, targetPrice: null }).text.replaceAll(
        '−',
        '-'
      )
    ).toContain(one)
    const actions = buildTodayActions({ holdings, now })
    const cues = [...actions.dontItems, ...actions.riskItems]
      .map((item) => item.body)
      .filter((body) => /^(回撤|報酬) /.test(body))
    if (cost === 20) expect(cues).toHaveLength(0)
    else expect(cues.join(' ')).toContain(one.replace('+', ''))
  })

  it('keeps legacy rounding outside unrealized returns', () => {
    const inputs = [-1.05, -3.25, -0.5, -1234.5, -2.345, 1.15]
    expect(inputs.map((v) => roundDecimal(v, 0))).toEqual([-1, -3, 0, -1234, -2, 1])
    expect(inputs.map((v) => roundForSignedDisplay(v, 0))).toEqual([-1, -3, -1, -1235, -2, 1])
    expect(inputs.map((v) => roundDecimal(v, 1))).toEqual([-1, -3.2, -0.5, -1234.5, -2.3, 1.2])
    expect(inputs.map((v) => roundForSignedDisplay(v, 1))).toEqual([
      -1.1, -3.3, -0.5, -1234.5, -2.3, 1.1,
    ])
    for (const fn of [roundDecimal, roundForSignedDisplay]) {
      expect(inputs.map((v) => fn(v, 2))).toEqual([-1.05, -3.25, -0.5, -1234.5, -2.35, 1.15])
    }
    expect(roundReturnPctForDisplay(1e307, 2)).toBeNull()
  })
})
