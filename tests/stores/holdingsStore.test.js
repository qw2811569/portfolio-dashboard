// @ts-check
import { beforeEach, describe, expect, it } from 'vitest'
import { useHoldingsStore } from '../../src/stores/holdingsStore.js'

describe('stores/holdingsStore getHoldingsMissingPrices', () => {
  beforeEach(() => {
    useHoldingsStore.getState().reset()
  })

  // B6b-3 (Qwen finding #1): the store selector must share the canonical isMissingPriceLike
  // definition with useHoldings so the two public surfaces can never diverge. The old
  // `integrityIssue === 'missing-price'` gate reported 0 for a structurally missing holding.
  it('flags structurally missing holdings even without integrityIssue metadata', () => {
    useHoldingsStore.getState().setHoldings([
      { code: '2330', qty: 10, cost: 10, price: 20 },
      { code: '1101', qty: 10, cost: 10, price: null },
      { code: '2002', qty: 10, cost: 10, price: null, integrityIssue: 'missing-price' },
    ])

    const missing = useHoldingsStore.getState().getHoldingsMissingPrices()
    expect(missing.map((holding) => holding.code)).toEqual(['1101', '2002'])
  })

  it('keeps a fully priced book empty (no false positives)', () => {
    useHoldingsStore.getState().setHoldings([
      { code: '2330', qty: 10, cost: 10, price: 20 },
      { code: '0050', qty: 10, cost: 10, price: 10 },
    ])

    expect(useHoldingsStore.getState().getHoldingsMissingPrices()).toEqual([])
  })
})
