// @ts-check
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { createElement as h } from 'react'
import { normalizeHoldingRow } from '../../src/lib/holdings.js'
import { summarizeHoldingsGlance } from '../../src/lib/holdingsGlanceMetrics.js'
import { HoldingsPanel } from '../../src/components/holdings/HoldingsPanel.jsx'
import { OverviewPanel } from '../../src/components/overview/OverviewPanel.jsx'

describe('PD-70 item #4 · formatted cost parsing & missing-cost disclosure', () => {
  it('parses comma-formatted and fullwidth cost strings into real P&L', () => {
    const comma = normalizeHoldingRow({
      code: '9901',
      name: '測試甲',
      qty: 100,
      cost: '1,900',
      price: 2000,
    })
    const fullwidth = normalizeHoldingRow({
      code: '9902',
      name: '測試乙',
      qty: 100,
      cost: '１９００',
      price: 2000,
    })

    expect(comma).toMatchObject({ cost: 1900, pnl: 10000, integrityIssue: null })
    expect(fullwidth).toMatchObject({ cost: 1900, pnl: 10000, integrityIssue: null })
  })

  it('keeps unreadable cost text verbatim while marking missing-cost and excluding from P&L', () => {
    const nullCost = normalizeHoldingRow({
      code: '9903',
      name: '測試丙',
      qty: 100,
      cost: null,
      price: 2000,
    })
    const emptyCost = normalizeHoldingRow({
      code: '9904',
      name: '測試丁',
      qty: 100,
      cost: '',
      price: 2000,
    })
    const dashCost = normalizeHoldingRow({
      code: '9905',
      name: '測試戊',
      qty: 100,
      cost: '—',
      price: 2000,
    })

    expect(nullCost).toMatchObject({ cost: null, pnl: null, integrityIssue: 'missing-cost' })
    expect(emptyCost).toMatchObject({ cost: '', pnl: null, integrityIssue: 'missing-cost' })
    expect(dashCost).toMatchObject({ cost: '—', pnl: null, integrityIssue: 'missing-cost' })
  })

  it('discloses missing-cost holdings on HoldingsPanel and OverviewPanel', () => {
    const holdings = [
      normalizeHoldingRow({ code: '9901', name: '測試甲', qty: 100, cost: '1,900', price: 2000 }),
      normalizeHoldingRow({ code: '9903', name: '測試丙', qty: 100, cost: null, price: 2000 }),
    ]
    const summary = summarizeHoldingsGlance(holdings, null, 'cumulative')
    expect(summary.missingCostCount).toBe(1)
    expect(summary.hasIncompletePnl).toBe(true)

    const { unmount } = render(
      h(HoldingsPanel, {
        activePortfolioId: 'me',
        holdings,
        metricMode: 'cumulative',
        glanceSummary: summary,
      })
    )
    expect(screen.getByTestId('holdings-glance-missing-cost')).toHaveTextContent(
      '不含 1 檔缺成本：測試丙'
    )
    unmount()

    render(
      h(OverviewPanel, {
        portfolioCount: 1,
        totalValue: 400000,
        totalPnl: 10000,
        portfolios: [
          {
            id: 'me',
            name: '測試組合',
            holdings,
            holdingCount: 2,
            totalValue: 400000,
            totalPnl: 10000,
            missingCostCount: 1,
          },
        ],
        activePortfolioId: 'me',
        duplicateHoldings: [],
        pendingItems: [],
        watchlistCount: 0,
        missingTargetCount: 0,
        onExit: () => {},
        onSwitch: () => {},
      })
    )
    expect(screen.getByTestId('overview-missing-cost-note')).toHaveTextContent(
      '總損益不含 1 檔缺成本'
    )
    expect(screen.getByTestId('overview-missing-cost-me')).toHaveTextContent('損益不含 1 檔缺成本')
  })
})
