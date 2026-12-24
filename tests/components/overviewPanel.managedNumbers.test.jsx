// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DuplicateHoldings } from '../../src/components/overview/OverviewPanel.jsx'

// Each case names one place that used to call Number(): there '1,080' became NaN and a blank
// became 0. Putting Number() back at that place has to turn its own case red.
afterEach(cleanup)

describe('holding owned by two portfolios', () => {
  it('qty: reads 1,080 shares and says so when a count cannot be read', () => {
    const { container } = render(
      <DuplicateHoldings
        holdings={[
          {
            code: '9901',
            name: '測試甲',
            totalValue: 100,
            portfolios: [
              { id: 'a', name: '示範甲', qty: '1,080', pnl: 1, hasMissingPrice: false },
              { id: 'b', name: '示範乙', qty: null, pnl: 1, hasMissingPrice: false },
            ],
          },
        ]}
      />
    )
    expect(container.textContent).toContain('1,080 股')
    expect(container.textContent).toContain('股數讀不到')
    expect(container.textContent).not.toContain('· 0 股')
  })
})
