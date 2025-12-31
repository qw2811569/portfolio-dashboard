// @ts-check
import { describe, expect, it, vi } from 'vitest'

import {
  computeAdjustedForwardReturn,
  fetchAdjustedForwardReturn,
} from '../../scripts/podcast-momentum-backtest.mjs'

describe('podcast momentum adjusted forward return', () => {
  it('an ex-dividend raw close step is 0% on the adjusted total-return basis', () => {
    const result = computeAdjustedForwardReturn(
      [
        { date: '2026-06-01', close: 100 },
        { date: '2026-06-30', close: 100 },
      ],
      '2026-06-01',
      '2026-06-30'
    )

    expect(result.status).toBe('ok')
    expect(result.inputBasis).toBe('adjusted')
    expect(result.basis).toBe('total-return')
    expect(result.forwardReturnPct).toBe(0)
  })

  it('queries adjustedPrice and computes both endpoints from that one response vintage', async () => {
    const query = vi.fn(async () => [
      { date: '2026-06-01', close: 100 },
      { date: '2026-06-30', close: 105 },
    ])

    const result = await fetchAdjustedForwardReturn(
      '0050',
      '2026-06-01',
      '2026-06-30',
      query
    )

    expect(query).toHaveBeenCalledWith(
      'adjustedPrice',
      expect.objectContaining({
        code: '0050',
        endDate: '2026-06-30',
      })
    )
    expect(result.forwardReturnPct).toBe(5)
    expect(result.basis).toBe('total-return')
  })
})
