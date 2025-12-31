// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import HoldingSparkline, {
  getHoldingSparklineTrend,
  normalizeHoldingSparklineHistory,
} from '../../src/components/holdings/HoldingSparkline.jsx'

function buildHistory(values) {
  return values.map((close, index) => ({
    date: `2026-04-${String(index + 1).padStart(2, '0')}`,
    close,
  }))
}

describe('HoldingSparkline', () => {
  it('renders dash when there are fewer than five points', () => {
    render(<HoldingSparkline history={buildHistory([10, 11, 12, 13])} />)

    expect(screen.getByText('—')).toBeInTheDocument()
    expect(screen.queryByTestId('sparkline-line')).toBeNull()
  })

  it('renders dash when five history rows have null closes instead of drawing a fake zero line', () => {
    const history = buildHistory([null, null, null, null, null])

    render(<HoldingSparkline history={history} />)

    expect(normalizeHoldingSparklineHistory(history)).toEqual([])
    expect(screen.getByText('—')).toBeInTheDocument()
    expect(document.querySelector('svg.holding-sparkline')).toBeNull()
  })

  it('renders a chart when there are at least five real points', () => {
    const { container } = render(
      <HoldingSparkline history={buildHistory([10, 11, 12, 13, 14, 15])} />
    )

    const chart = container.querySelector('svg.holding-sparkline')
    expect(chart).toBeInTheDocument()
    expect(chart).toHaveAttribute('width', '80')
    expect(chart).toHaveAttribute('height', '28')
    expect(chart).toHaveAttribute('data-source', 'history')
    expect(chart?.querySelector('path')).toBeInTheDocument()
  })

  it('uses up color for an all-up trend', () => {
    expect(getHoldingSparklineTrend(buildHistory([10, 11, 12, 13, 14]))).toBe('var(--positive)')
  })

  it('uses down color for an all-down trend', () => {
    expect(getHoldingSparklineTrend(buildHistory([14, 13, 12, 11, 10]))).toBe('var(--negative)')
  })

  it('treats a flat trend as up color', () => {
    expect(getHoldingSparklineTrend(buildHistory([10, 10, 10, 10, 10]))).toBe('var(--positive)')
  })

  it('renders no SVG or path when history is empty, even if cost and current price exist', () => {
    const { container } = render(
      <HoldingSparkline history={[]} code="2330" cost={900} price={950} />
    )
    expect(container.querySelector('svg.holding-sparkline')).toBeNull()
    expect(container.querySelector('path')).toBeNull()
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('normalizes alternate close field names and trims to 30 points', () => {
    const history = Array.from({ length: 35 }, (_, index) => ({
      trading_date: `2026-03-${String(index + 1).padStart(2, '0')}`,
      close_price: index + 1,
    }))

    const normalized = normalizeHoldingSparklineHistory(history)

    expect(normalized).toHaveLength(30)
    expect(normalized[0]).toEqual({ date: '2026-03-06', close: 6 })
    expect(normalized[29]).toEqual({ date: '2026-03-35', close: 35 })
  })
})
