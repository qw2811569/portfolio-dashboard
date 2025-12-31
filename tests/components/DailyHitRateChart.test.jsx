// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import DailyHitRateChart from '../../src/components/reports/DailyHitRateChart.jsx'

afterEach(cleanup)

// ROOT-A (null-as-zero) F11 regression: a missing hit-rate is "no data", not 0%.
// Before the fix, `Number(row.rate) || 0` folded null rows into the average as 0%,
// silently dragging "30 天命中率" down (e.g. 60% real → shown 35%), and rendered
// phantom zero-height bars indistinguishable from a genuine 0% day.
describe('DailyHitRateChart — null rate is missing-data, not 0%', () => {
  it('excludes null-rate rows from the average AND discloses sample size', () => {
    render(
      <DailyHitRateChart
        rows={[
          { label: '6/18', rate: 60 },
          { label: '6/19', rate: null },
          { label: '6/20', rate: 60 },
        ]}
      />
    )
    // average over the two known rows = 60%, NOT (60+0+60)/3 = 40%, and the
    // partial-coverage disclosure prevents "60%" implying full 3-day coverage.
    expect(screen.getByText(/60%（2\/3 筆可評分）/)).toBeTruthy()
  })

  it('omits the disclosure when every row has data', () => {
    render(
      <DailyHitRateChart
        rows={[
          { label: '6/19', rate: 80 },
          { label: '6/20', rate: 90 },
        ]}
      />
    )
    expect(screen.getByText(/平均 85%/)).toBeTruthy()
    expect(screen.queryByText(/筆可評分/)).toBeNull()
  })

  it('shows — when every row is missing data (no fabricated 0%)', () => {
    render(
      <DailyHitRateChart
        rows={[
          { label: '6/19', rate: null },
          { label: '6/20', rate: undefined },
        ]}
      />
    )
    expect(screen.getByText(/平均 —/)).toBeTruthy()
  })
})
