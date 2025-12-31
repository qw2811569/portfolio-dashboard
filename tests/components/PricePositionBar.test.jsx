// @vitest-environment jsdom
// @ts-check
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import {
  PricePositionBar,
  computePricePositionSummary,
  priceToPercent,
} from '../../src/components/holdings/PricePositionBar.jsx'

describe('computePricePositionSummary', () => {
  it('returns empty text when cost or currentPrice missing', () => {
    expect(
      computePricePositionSummary({ cost: null, currentPrice: 100, targetPrice: 150 }).text
    ).toBe('')
    expect(
      computePricePositionSummary({ cost: 100, currentPrice: null, targetPrice: 150 }).text
    ).toBe('')
  })

  it('computes gain + distance-to-target (up)', () => {
    const summary = computePricePositionSummary({
      cost: 1287.5,
      currentPrice: 1440,
      targetPrice: 1627,
    })
    expect(summary.isUp).toBe(true)
    expect(summary.text).toMatch(/^\+11\.8% 超過成本 · 距目標 13\.0%$/)
  })

  it('computes loss + distance-to-target (down)', () => {
    const summary = computePricePositionSummary({
      cost: 100,
      currentPrice: 78.4,
      targetPrice: 120,
    })
    expect(summary.isUp).toBe(false)
    expect(summary.text).toMatch(/^−21\.6% 低於成本 · 距目標 53\.1%$/)
  })

  // B-006 (full-sweep 2026-05-25): `已破目標` reads as breakdown (negative)
  // in TW financial vernacular when the position is actually +X% above
  // target. Copy flipped to `已達目標` (positive semantic) and locked here.
  it('returns "已達目標" when current >= target (B-006)', () => {
    const summary = computePricePositionSummary({ cost: 100, currentPrice: 130, targetPrice: 125 })
    expect(summary.text).toBe('+30.0% 超過成本 · 已達目標')
    expect(summary.text).not.toMatch(/已破目標/)
    expect(summary.gapPct).toBe(0)
  })

  it('handles missing target gracefully', () => {
    const summary = computePricePositionSummary({ cost: 100, currentPrice: 110, targetPrice: null })
    expect(summary.text).toMatch(/^\+10\.0% 超過成本$/)
    expect(summary.gapPct).toBeNull()
  })

  it('SCAN-R4: a price fractionally BELOW cost that rounds to 0.0% reads "0.0% 貼近成本", not "−0.0% 低於成本"', () => {
    // cost 100, current 99.98 → gainPct ≈ -0.02 → rounds to 0.0%. Deciding sign+label from the raw value
    // produced the self-contradictory "−0.0% 低於成本"; rounding first makes it a neutral 貼近成本.
    const summary = computePricePositionSummary({
      cost: 100,
      currentPrice: 99.98,
      targetPrice: null,
    })
    expect(summary.text).toBe('+0.0% 貼近成本')
    expect(summary.text).not.toMatch(/低於成本|−0\.0|-0\.0/)
    expect(summary.isUp).toBeNull() // flat → neither up nor down (drives neutral accent)
  })

  it('SCAN-R4: a price fractionally ABOVE cost that rounds to 0.0% also reads "貼近成本" (isUp null), not 超過成本', () => {
    // Codex R1 blocker 2: the tri-state is symmetric — a +0.04% that rounds to 0.0% is 貼近成本, not the
    // old 超過成本/isUp=true. A holding essentially at cost is neutral regardless of the sub-precision sign.
    const summary = computePricePositionSummary({
      cost: 100,
      currentPrice: 100.04,
      targetPrice: null,
    })
    expect(summary.text).toBe('+0.0% 貼近成本')
    expect(summary.text).not.toMatch(/超過成本/)
    expect(summary.isUp).toBeNull()
  })
})

describe('priceToPercent', () => {
  it('maps value linearly within domain', () => {
    expect(priceToPercent(500, 0, 1000)).toBe(50)
    expect(priceToPercent(750, 500, 1000)).toBe(50)
    expect(priceToPercent(1000, 0, 1000)).toBe(100)
    expect(priceToPercent(0, 0, 1000)).toBe(0)
  })

  it('clamps to [0, 100]', () => {
    expect(priceToPercent(1500, 0, 1000)).toBe(100)
    expect(priceToPercent(-100, 0, 1000)).toBe(0)
  })

  it('returns null for degenerate domain', () => {
    expect(priceToPercent(500, 1000, 1000)).toBeNull()
    expect(priceToPercent(500, 1000, 500)).toBeNull()
  })

  it('returns null for non-finite input', () => {
    expect(priceToPercent(NaN, 0, 1000)).toBeNull()
    expect(priceToPercent(500, NaN, 1000)).toBeNull()
    expect(priceToPercent(500, 0, NaN)).toBeNull()
  })
})

describe('PricePositionBar', () => {
  it('renders 4-anchor bar with up state', () => {
    render(<PricePositionBar low52w={966} cost={1287.5} currentPrice={1440} targetPrice={1627} />)
    const bar = screen.getByTestId('price-position-bar')
    expect(bar).toHaveAttribute('data-state', 'up')
    expect(bar.querySelector('[data-marker="low52w"]')).toBeTruthy()
    expect(bar.querySelector('[data-marker="cost"]')).toBeTruthy()
    expect(bar.querySelector('[data-marker="current"]')).toBeTruthy()
    expect(bar.querySelector('[data-marker="target"]')).toBeTruthy()
  })

  it('B7c Z-28: labels a close-only degraded range as 52週收盤區間', () => {
    render(
      <PricePositionBar
        low52w={700}
        cost={900}
        currentPrice={990}
        targetPrice={1200}
        rangeLabel="52週收盤區間"
      />
    )

    expect(screen.getByText('52週收盤區間')).toBeInTheDocument()
    expect(screen.getByText('收盤低')).toBeInTheDocument()
    expect(screen.queryByText('52W 低')).toBeNull()
  })

  it('renders down state when current < cost', () => {
    render(<PricePositionBar low52w={500} cost={1000} currentPrice={784} targetPrice={1200} />)
    const bar = screen.getByTestId('price-position-bar')
    expect(bar).toHaveAttribute('data-state', 'down')
  })

  it('SCAN-R4: renders a neutral "flat" state (not up) when price rounds to 0.0% of cost', () => {
    // Codex R1 blocker 1: with valid prices a rounds-to-zero holding is 貼近成本 — its accent/data-state
    // must be neutral, not the up-green it used to inherit from the `=== false ? down : up` fallthrough.
    render(<PricePositionBar low52w={90} cost={1000} currentPrice={999.8} targetPrice={1200} />)
    const bar = screen.getByTestId('price-position-bar')
    expect(bar).toHaveAttribute('data-state', 'flat')
    expect(bar).not.toHaveAttribute('data-state', 'up')
    expect(bar).not.toHaveAttribute('data-state', 'down')
  })

  it('shows incomplete state ONLY when cost or currentPrice is missing (audit 2026-05-18 graceful degrade)', () => {
    // cost missing → incomplete
    const { rerender } = render(
      <PricePositionBar low52w={500} cost={null} currentPrice={1100} targetPrice={1200} />
    )
    expect(screen.getByTestId('price-position-bar')).toHaveAttribute('data-state', 'incomplete')

    // currentPrice missing → incomplete
    rerender(<PricePositionBar low52w={500} cost={1000} currentPrice={null} targetPrice={1200} />)
    expect(screen.getByTestId('price-position-bar')).toHaveAttribute('data-state', 'incomplete')

    // both missing → incomplete
    rerender(<PricePositionBar low52w={null} cost={null} currentPrice={null} targetPrice={null} />)
    expect(screen.getByTestId('price-position-bar')).toHaveAttribute('data-state', 'incomplete')
  })

  it.each([
    ['cost=0', { cost: 0, currentPrice: 130 }],
    ['currentPrice=0', { cost: 100, currentPrice: 0 }],
    ['boolean cost', { cost: true, currentPrice: 130 }],
    ['boolean currentPrice', { cost: 100, currentPrice: false }],
    ['whitespace cost', { cost: '   ', currentPrice: 130 }],
    ['dash currentPrice', { cost: 100, currentPrice: '-' }],
    ['N/A cost', { cost: 'N/A', currentPrice: 130 }],
  ])('renders incomplete for invalid positive-price coordinate input: %s', (_label, props) => {
    render(<PricePositionBar low52w={50} targetPrice={150} {...props} />)
    const bar = screen.getByTestId('price-position-bar')
    expect(bar).toHaveAttribute('data-state', 'incomplete')
    expect(bar.querySelector('[data-marker="cost"]')).toBeFalsy()
    expect(bar.querySelector('[data-marker="current"]')).toBeFalsy()
    expect(screen.queryByTestId('price-position-summary')).toBeNull()
  })

  it('renders valid positive numeric strings as price coordinates', () => {
    render(<PricePositionBar low52w="50" cost="100" currentPrice="130" targetPrice="150" />)
    const bar = screen.getByTestId('price-position-bar')
    expect(bar).toHaveAttribute('data-state', 'up')
    expect(bar.querySelector('[data-marker="cost"]')).toBeTruthy()
    expect(bar.querySelector('[data-marker="current"]')).toBeTruthy()
    expect(bar.querySelector('[data-marker="target"]')).toBeTruthy()
    expect(screen.getByTestId('price-position-summary').textContent).toContain('+30.0%')
  })

  it('staggers clustered anchor labels into separate rows · audit 2026-05-18 Codex R1 P3', () => {
    // Warrant-like values: low=$1, cost=$3 cluster at < 5% of domain ($84).
    // Without stagger, "52W 低" + "成本" labels overlap visually. After
    // fix, the second clustered label moves to row 1 so the inline `top`
    // values must differ.
    render(<PricePositionBar low52w={1} cost={3} currentPrice={53} targetPrice={80} />)
    const bar = screen.getByTestId('price-position-bar')
    const allSpans = Array.from(bar.querySelectorAll('span'))
    const lowLabel = allSpans.find((s) => (s.textContent || '').includes('52W 低'))
    const costLabel = allSpans.find((s) => (s.textContent || '').trim() === '成本')
    expect(lowLabel).toBeTruthy()
    expect(costLabel).toBeTruthy()
    // Both top values must be set AND differ (one in row 0, one in row 1).
    const lowTop = lowLabel?.style.top || ''
    const costTop = costLabel?.style.top || ''
    expect(lowTop).not.toBe('')
    expect(costTop).not.toBe('')
    expect(lowTop).not.toBe(costTop)
  })

  it('treats targetPrice=0 as no-target (audit 2026-05-18 fix · dossier-zero-target collision)', () => {
    // Production dossier returns targetPrice=0 for stocks without analyst
    // targets. Before fix: target rendered at left:0% colliding with 52W低
    // label. After fix: no target marker, no target label.
    render(<PricePositionBar low52w={50} cost={100} currentPrice={130} targetPrice={0} />)
    const bar = screen.getByTestId('price-position-bar')
    expect(['up', 'down']).toContain(bar.getAttribute('data-state'))
    expect(bar.querySelector('[data-marker="target"]')).toBeFalsy()
    // 52W低 marker still present at left edge
    expect(bar.querySelector('[data-marker="low52w"]')).toBeTruthy()
    // Summary should NOT mention 距目標 because target absent
    expect(bar.textContent || '').not.toMatch(/距目標|已破目標/)
    // Phase 5a R2 negative-control: target=0 must NOT produce a marker
    // sitting at left:0% (the original bug — `target * 0` math leak).
    // The bar still has markers (cost/current/low52w) but NO marker should
    // have left:0% style attributed to a "target" semantic.
    const allMarkers = bar.querySelectorAll('[data-marker]')
    allMarkers.forEach((m) => {
      if (m.getAttribute('data-marker') === 'target') {
        throw new Error('target marker must not render when targetPrice=0')
      }
    })
  })

  it('treats low52w=0 as no-52w-history (audit 2026-05-18 fix)', () => {
    // Edge: dossier returns 0 for stocks lacking 52w price history. Treat as
    // null so no 52w tick / label renders. Bar still works on cost+current.
    render(<PricePositionBar low52w={0} cost={100} currentPrice={130} targetPrice={150} />)
    const bar = screen.getByTestId('price-position-bar')
    expect(['up', 'down']).toContain(bar.getAttribute('data-state'))
    expect(bar.querySelector('[data-marker="low52w"]')).toBeFalsy()
    expect(bar.querySelector('[data-marker="cost"]')).toBeTruthy()
    expect(bar.querySelector('[data-marker="current"]')).toBeTruthy()
    expect(bar.querySelector('[data-marker="target"]')).toBeTruthy()
  })

  it('renders gracefully without low52w (cost+current+target only) — audit 2026-05-18 fix', () => {
    render(<PricePositionBar low52w={null} cost={1000} currentPrice={1100} targetPrice={1300} />)
    const bar = screen.getByTestId('price-position-bar')
    // Was 'incomplete' before audit fix. Now should render up/down.
    expect(['up', 'down']).toContain(bar.getAttribute('data-state'))
    // No 52w tick painted, but cost+current+target markers all present.
    expect(bar.querySelector('[data-marker="low52w"]')).toBeFalsy()
    expect(bar.querySelector('[data-marker="cost"]')).toBeTruthy()
    expect(bar.querySelector('[data-marker="current"]')).toBeTruthy()
    expect(bar.querySelector('[data-marker="target"]')).toBeTruthy()
  })

  it('renders with just cost+current when low52w AND target both absent', () => {
    render(<PricePositionBar low52w={null} cost={1000} currentPrice={1100} targetPrice={null} />)
    const bar = screen.getByTestId('price-position-bar')
    expect(['up', 'down']).toContain(bar.getAttribute('data-state'))
    expect(bar.querySelector('[data-marker="low52w"]')).toBeFalsy()
    expect(bar.querySelector('[data-marker="cost"]')).toBeTruthy()
    expect(bar.querySelector('[data-marker="current"]')).toBeTruthy()
    expect(bar.querySelector('[data-marker="target"]')).toBeFalsy()
  })

  it.each([
    ['zero target', 0],
    ['null target', null],
  ])(
    'does not render fake target or 52w geometry for %s with missing 52w',
    (_label, targetPrice) => {
      render(
        <PricePositionBar low52w={null} cost={100} currentPrice={130} targetPrice={targetPrice} />
      )
      const bar = screen.getByTestId('price-position-bar')
      expect(['up', 'down']).toContain(bar.getAttribute('data-state'))
      expect(bar.querySelector('[data-marker="low52w"]')).toBeFalsy()
      expect(bar.querySelector('[data-marker="target"]')).toBeFalsy()
      expect(bar.querySelector('[data-marker="cost"]')).toBeTruthy()
      expect(bar.querySelector('[data-marker="current"]')).toBeTruthy()
      expect(bar.textContent || '').not.toMatch(/距目標|已破目標/)
    }
  )

  it('renders summary line text', () => {
    render(<PricePositionBar low52w={966} cost={1287.5} currentPrice={1440} targetPrice={1627} />)
    const summary = screen.getByTestId('price-position-summary')
    expect(summary.textContent).toMatch(/^\+11\.8% 超過成本 · 距目標 13\.0%$/)
  })

  it('renders current-price label with accent color', () => {
    render(<PricePositionBar low52w={966} cost={1287.5} currentPrice={1440} targetPrice={1627} />)
    const currentLabel = screen.getByTestId('price-position-current-label')
    expect(currentLabel.textContent).toMatch(/\$1,440/)
  })

  it('handles missing target gracefully (no target tick rendered)', () => {
    render(<PricePositionBar low52w={500} cost={800} currentPrice={900} targetPrice={null} />)
    const bar = screen.getByTestId('price-position-bar')
    expect(bar).toHaveAttribute('data-state', 'up')
    expect(bar.querySelector('[data-marker="target"]')).toBeFalsy()
  })

  it('uses NumberFormat for prices', () => {
    render(<PricePositionBar low52w={9966} cost={12000} currentPrice={14400} targetPrice={16270} />)
    const bar = screen.getByTestId('price-position-bar')
    expect(bar.textContent).toContain('$9,966')
    expect(bar.textContent).toContain('$14,400')
    expect(bar.textContent).toContain('$16,270')
  })
})
