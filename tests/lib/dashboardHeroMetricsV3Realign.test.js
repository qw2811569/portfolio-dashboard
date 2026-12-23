// @vitest-environment jsdom
// @ts-check
/** Authority: docs/design-handoff/2026-06-09設計交接檔/project/v2/DASHBOARD-PAGE-DESIGN-LOCK.md §6; v3 UI-UX-SPEC §3.1. */
import { createElement as h } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DashboardHeroMetrics } from '../../src/components/overview/DashboardHeroMetrics.jsx'
import { todayStorageDate } from '../../src/lib/datetime.js'
afterEach(cleanup)
function mount() {
  return render(
    h(DashboardHeroMetrics, {
      holdings: [],
      holdingsReadConfirmed: true,
      tradeLog: [],
      todayTotalPnl: 0,
      todayPnlHasUsableNumber: true,
      todayPnlDay: todayStorageDate(),
      weeklyHitRateDetails: null,
      attentionCount: 0,
    })
  )
}
describe('v3 UI-UX-SPEC §3.1 with owner D3 vocabulary', () => {
  it.each([
    ['今日損益', 'dashboard-today-pnl-metric'],
    ['持倉總值', 'dashboard-total-assets-value'],
    ['近期命中', 'dashboard-weekly-hit-rate-value'],
    ['待處理', 'dashboard-attention-count-value'],
  ])('%s has its dedicated value and helper', (label, id) => {
    mount()
    const value = screen.getByTestId(id)
    expect(value.parentElement.querySelector('.caps')).toHaveTextContent(label)
    expect(screen.getByTestId(`${id}-helper`)).not.toBeEmptyDOMElement()
    expect(screen.queryByText('本週命中')).toBeNull()
    expect(screen.queryByText('總部位')).toBeNull()
    expect(screen.queryByText('最大部位')).toBeNull()
  })
  it('keeps four cells in order and the auto-fit desktop layout', () => {
    const { container } = mount()
    expect([...container.querySelectorAll('.caps')].map((node) => node.textContent)).toEqual([
      '今日損益',
      '持倉總值',
      '近期命中',
      '待處理',
    ])
    expect(container.firstElementChild).toHaveStyle({
      gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
    })
    expect(screen.queryByTestId('dashboard-total-pnl-value')).toBeNull()
    expect(screen.queryByTestId('dashboard-holdings-count-value')).toBeNull()
  })
})
