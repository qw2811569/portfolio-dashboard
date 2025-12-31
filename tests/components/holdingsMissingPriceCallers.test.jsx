// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Top5Holdings, WinLossSummary } from '../../src/components/holdings/HoldingsTopWinLoss.jsx'
import { PortfolioHealthCheck } from '../../src/components/holdings/PortfolioHealthCheck.jsx'

const missingHolding = {
  code: '2308',
  name: '台達電',
  qty: 10,
  cost: 100,
  price: 0,
  value: null,
  pnl: null,
  pct: null,
  integrityIssue: 'missing-price',
  type: '股票',
}

const winnerHolding = {
  code: '3017',
  name: '奇鋐',
  qty: 10,
  cost: 100,
  price: 120,
  value: 1200,
  pnl: 200,
  pct: 20,
  type: '股票',
}

const loserHolding = {
  code: '2313',
  name: '華通',
  qty: 10,
  cost: 100,
  price: 95,
  value: 950,
  pnl: -50,
  pct: -5,
  type: '股票',
}

describe('holdings missing-price UI callers', () => {
  afterEach(() => {
    cleanup()
  })

  it('excludes missing-price holdings from top market value chips', () => {
    render(<Top5Holdings holdings={[missingHolding, winnerHolding]} totalVal={1200} />)

    expect(screen.getByText('奇鋐')).toBeInTheDocument()
    expect(screen.getByText('100.0%')).toBeInTheDocument()
    expect(screen.queryByText('台達電')).not.toBeInTheDocument()
  })

  it('excludes missing-price holdings from win/loss summaries instead of rendering -100%', () => {
    render(
      <WinLossSummary
        winners={[missingHolding, winnerHolding]}
        losers={[missingHolding, loserHolding]}
      />
    )

    expect(screen.getByText('獲利 1檔')).toBeInTheDocument()
    expect(screen.getByText('虧損 1檔')).toBeInTheDocument()
    expect(screen.getByText('+20.00%')).toBeInTheDocument()
    expect(screen.getByText('-5.00%')).toBeInTheDocument()
    expect(screen.queryByText('台達電')).not.toBeInTheDocument()
    expect(screen.queryByText('-100.00%')).not.toBeInTheDocument()
  })

  it('SCAN-R4 part 3: a loser whose pct rounds to zero shows +0.00%, not -0.00%', () => {
    // cost 100,000 / price 99,999 → pct ≈ -0.001% → rounds to 0.00%. formatSignedPct chose the sign from
    // the raw value → "-0.00%"; it now rounds first via the canonical primitive.
    const flatLoser = {
      code: '9999',
      name: '貼平成本',
      qty: 1,
      cost: 100000,
      price: 99999,
      value: 99999,
      pnl: -1,
      pct: -0.001,
      type: '股票',
    }
    render(<WinLossSummary winners={[winnerHolding]} losers={[flatLoser]} />)
    expect(screen.getByText('+0.00%')).toBeInTheDocument()
    expect(screen.queryByText('-0.00%')).not.toBeInTheDocument()
    expect(screen.queryByText('−0.00%')).not.toBeInTheDocument()
  })

  it('excludes missing-price holdings from health-check value distribution and discloses them', () => {
    render(<PortfolioHealthCheck holdings={[missingHolding, winnerHolding]} />)

    expect(screen.getByText('未計價 1 檔未納入占比')).toBeInTheDocument()
    expect(screen.getByText('AI/伺服器 2檔 100%')).toBeInTheDocument()
  })
})
