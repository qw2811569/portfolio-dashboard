// @vitest-environment jsdom

import { render, screen, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { HoldingsFilterChipBar } from '../../src/components/holdings/HoldingsFilterChipBar.jsx'
import { C } from '../../src/theme.js'

/**
 * v2 HOLDINGS-PAGE-SPEC §7.99 Animation 5 + ref impl
 * docs/design-handoff/2026-06-09設計交接檔/project/v2/styles.css:166-176 define
 * the canonical filter pill: idle iron text on transparent / hairline,
 * active ink fill + bone-soft text, transition 200ms ease.
 *
 * §3.2 spec text claims active = cta orange — this is internal spec drift vs
 * ref impl; the §7.99 + ref impl values win. See
 * docs/audits/2026-06-09-pr-410-tab-style-spec-drift.md for the
 * reconciliation rationale.
 */

function buildFilterBar({ active = 'all' } = {}) {
  return {
    totalCount: 20,
    v3QuickChips: [
      { key: 'all', label: '全部 20', count: 20, active: active === 'all', onClick() {} },
      { key: 'stock', label: '個股 16', count: 16, active: active === 'stock', onClick() {} },
    ],
    industryChips: [],
    primaryChips: [],
    filterGroups: [],
    sortBy: 'pnlAbs',
    sortDir: 'desc',
    onSortChange() {},
  }
}

afterEach(() => cleanup())

describe('HoldingsFilterChipBar v2 §7.99 Animation 5 tab style', () => {
  it('renders an active quick chip with ink background and bone-soft text per v2 ref impl', () => {
    render(<HoldingsFilterChipBar filterBar={buildFilterBar({ active: 'all' })} />)
    const activeChip = screen.getByTestId('holdings-filter-primary-all')
    expect(activeChip).toHaveAttribute('aria-pressed', 'true')
    expect(activeChip).toHaveStyle({
      background: C.ink,
      color: 'var(--bone-soft, #fafaf7)',
    })
  })

  it('renders an inactive quick chip with iron text on transparent background', () => {
    render(<HoldingsFilterChipBar filterBar={buildFilterBar({ active: 'all' })} />)
    const inactiveChip = screen.getByTestId('holdings-filter-primary-stock')
    expect(inactiveChip).toHaveAttribute('aria-pressed', 'false')
    expect(inactiveChip).toHaveStyle({
      background: 'transparent',
      color: C.iron,
    })
  })

  it('applies the 200ms ease transition mandated by §7.99 Animation 5', () => {
    render(<HoldingsFilterChipBar filterBar={buildFilterBar({ active: 'all' })} />)
    const chip = screen.getByTestId('holdings-filter-primary-all')
    expect(chip).toHaveStyle({ transition: 'all 200ms ease' })
  })
})
