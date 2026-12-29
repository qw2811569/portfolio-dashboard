import { describe, expect, it } from 'vitest'
import { admitHoldingsPriceIndex } from '../../src/lib/holdingsPriceIndexAdmission.js'

function readyState() {
  return {
    status: 'ready',
    data: {
      status: 'ready',
      basis: 'price-return',
      index: { observationDate: '2026-09-28', previousDate: '2026-09-25' },
      coverage: { pricedCount: 2, eligibleCount: 2 },
      drawdown: { status: 'ready' },
      vsBenchmark: {
        status: 'ready',
        latestDate: '2026-09-28',
        previousDate: '2026-09-25',
      },
    },
  }
}

const admitted = { admitted: true, reason: null }

describe('admitHoldingsPriceIndex', () => {
  it('admits each reading when the shared and local gates pass', () => {
    expect(admitHoldingsPriceIndex(readyState())).toEqual({
      drawdown: admitted,
      vsBenchmark: admitted,
    })
  })

  it.each([
    ['hook_not_ready', (state) => (state.status = 'unavailable')],
    ['payload_unavailable', (state) => (state.data.status = 'unavailable')],
    ['basis_mismatch', (state) => (state.data.basis = 'total-return')],
    ['coverage_incomplete', (state) => (state.data.coverage.pricedCount = 1)],
    ['coverage_incomplete', (state) => (state.data.coverage.pricedCount = 0)],
    ['coverage_incomplete', (state) => {
      state.data.coverage.pricedCount = 0
      state.data.coverage.eligibleCount = 0
    }],
    ['coverage_incomplete', (state) => (state.data.coverage = null)],
  ])('rejects both readings when %s', (reason, change) => {
    const state = readyState()
    change(state)
    expect(admitHoldingsPriceIndex(state)).toEqual({
      drawdown: { admitted: false, reason },
      vsBenchmark: { admitted: false, reason },
    })
  })

  it('keeps drawdown admitted when the benchmark layer or its dates fail', () => {
    const state = readyState()
    state.data.vsBenchmark.status = 'unavailable'
    expect(admitHoldingsPriceIndex(state)).toEqual({
      drawdown: admitted,
      vsBenchmark: { admitted: false, reason: 'layer_unavailable' },
    })

    state.data.vsBenchmark.status = 'ready'
    state.data.vsBenchmark.previousDate = '2026-09-24'
    expect(admitHoldingsPriceIndex(state)).toEqual({
      drawdown: admitted,
      vsBenchmark: { admitted: false, reason: 'period_misaligned' },
    })
  })

  it('keeps benchmark admitted when drawdown is unavailable', () => {
    const state = readyState()
    state.data.drawdown.status = 'unavailable'
    expect(admitHoldingsPriceIndex(state)).toEqual({
      drawdown: { admitted: false, reason: 'layer_unavailable' },
      vsBenchmark: admitted,
    })
  })

  it('does not accept matching missing dates', () => {
    const state = readyState()
    state.data.index = null
    state.data.vsBenchmark.latestDate = undefined
    state.data.vsBenchmark.previousDate = undefined
    expect(admitHoldingsPriceIndex(state).vsBenchmark).toEqual({
      admitted: false,
      reason: 'period_misaligned',
    })
  })

  it('m4: blocks vsBenchmark when alignedDayCount is an integer below 21 even if status is ready; keeps drawdown admitted', () => {
    for (const alignedDayCount of [0, 20]) {
      const state = readyState()
      state.data.index.alignedDayCount = alignedDayCount
      expect(admitHoldingsPriceIndex(state)).toEqual({
        drawdown: admitted,
        vsBenchmark: { admitted: false, reason: 'insufficient_history' },
      })
    }

    const readyAt21 = readyState()
    readyAt21.data.index.alignedDayCount = 21
    expect(admitHoldingsPriceIndex(readyAt21).vsBenchmark).toEqual(admitted)

    for (const missing of [undefined, null]) {
      const state = readyState()
      if (missing === null) state.data.index.alignedDayCount = null
      expect(admitHoldingsPriceIndex(state).vsBenchmark).toEqual(admitted)
    }
  })
})
