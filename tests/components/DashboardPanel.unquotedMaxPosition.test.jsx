// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DashboardPanel } from '../../src/components/overview/DashboardPanel.jsx'

function makeReadings(holdings, portfolioId = 'me') {
  return {
    activePortfolioId: portfolioId,
    fields: {
      holdings: {
        portfolioId,
        selected: {
          portfolioId,
          status: 'confirmed',
          requestId: 1,
          dataVersion: 1,
          value: holdings,
        },
        latestAttempt: {
          status: 'confirmed',
          selectedRequestId: 1,
          selectedDataVersion: 1,
        },
      },
    },
  }
}

afterEach(() => {
  cleanup()
})

describe('DashboardPanel B-3 minor 1 · max position copy when another holding is unquoted', () => {
  it('qualifies the largest holding sentence when a larger holding has no day quote', () => {
    const holdings = [
      {
        code: '2330',
        name: '甲',
        qty: 100,
        cost: 80,
        price: 100,
        value: 10000,
        pct: 25,
        dayQuote: { day: '2026-12-23', current: true, price: 100, change: 5 },
      },
      {
        code: '2317',
        name: '乙',
        qty: 100,
        cost: 80,
        price: 150,
        value: 15000,
        pct: 87.5,
        dayQuote: { day: '2026-12-23', current: false, price: null, change: null },
      },
    ]
    render(
      <DashboardPanel
        portfolioId="me"
        portfolioReadings={makeReadings(holdings)}
        holdings={holdings}
        totalVal={10000}
        totalCost={8000}
        todayTotalPnl={500}
        todayPnlHasPriceData
        resolvedTradingDay="2026-12-23"
      />
    )
    expect(document.body.textContent || '').toContain('有報價的持股裡，甲 部位最大')
    expect(document.body.textContent || '').not.toContain('甲 是目前最大部位')
  })

  it('keeps the original sentence when every holding has a day quote', () => {
    const holdings = [
      {
        code: '2330',
        name: '甲',
        qty: 100,
        cost: 80,
        price: 100,
        value: 10000,
        pct: 25,
        dayQuote: { day: '2026-12-23', current: true, price: 100, change: 5 },
      },
      {
        code: '2317',
        name: '乙',
        qty: 100,
        cost: 80,
        price: 150,
        value: 15000,
        pct: 87.5,
        dayQuote: { day: '2026-12-23', current: true, price: 150, change: 10 },
      },
    ]
    render(
      <DashboardPanel
        portfolioId="me"
        portfolioReadings={makeReadings(holdings)}
        holdings={holdings}
        totalVal={25000}
        totalCost={16000}
        todayTotalPnl={1500}
        todayPnlHasPriceData
        resolvedTradingDay="2026-12-23"
      />
    )
    expect(document.body.textContent || '').toContain('乙 是目前最大部位')
    expect(document.body.textContent || '').not.toContain('有報價的持股裡')
  })
})
