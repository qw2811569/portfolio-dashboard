// @ts-check
import { describe, expect, it } from 'vitest'
import { valueHoldingsFromCloseSnapshot } from '../../src/lib/closeSnapshotValuation.js'

describe('valueHoldingsFromCloseSnapshot', () => {
  it('clears baked values, excludes missing closes and warrants, then normalizes and aggregates', () => {
    const result = valueHoldingsFromCloseSnapshot(
      [
        { code: '2330', qty: 2, cost: 100, price: 999, value: 999999, pnl: 999, pct: 999 },
        { code: '1503', qty: 1, cost: 200, price: 999, value: 999999, pnl: 999, pct: 999 },
        { code: '2454', qty: 3, cost: null, price: 999, value: 999999, pnl: 999, pct: 999 },
        {
          code: '053848',
          type: '權證',
          qty: 100,
          cost: 1,
          price: 9,
          value: 900,
          pnl: 800,
          pct: 800,
        },
        { code: '', qty: 1, cost: 1, price: 1 },
      ],
      { prices: { 2330: { close: 110 }, 2454: { close: 50 } } }
    )
    expect(result.coverage).toEqual({ eligible: 4, priced: 2 })
    expect(result.excluded).toEqual([
      { code: '1503', name: undefined, reason: 'no-close' },
      { code: '053848', name: undefined, reason: 'not-covered' },
      { code: '', name: undefined, reason: 'no-close' },
    ])
    expect(result.rows).toHaveLength(4) // normalizeHoldings drops the invalid empty code
    expect(result.rows.map((r) => r.price)).toEqual([110, 0, 50, 0])
    expect(result.rows[1]).toMatchObject({ value: null, pnl: null, pct: null })
    expect(result.rows[2]).toMatchObject({
      value: 150,
      pnl: null,
      pct: null,
      integrityIssue: 'missing-cost',
    })
    expect(result.rows[3]).toMatchObject({ value: null, pnl: null, pct: null })
    expect(result.aggregate.pricedValue).toBe(370)
    expect(result.aggregate.missingPriceCount).toBe(2)
    expect(result.aggregate.missingCostCount).toBe(1)
  })

  it('null snapshot classifies an entirely uncovered list without resurrecting stored values', () => {
    const result = valueHoldingsFromCloseSnapshot(
      [{ code: '053848', type: '權證', qty: 100, cost: 1, price: 9, value: 900 }],
      null
    )
    expect(result.coverage).toEqual({ eligible: 0, priced: 0 })
    expect(result.excluded).toEqual([{ code: '053848', name: undefined, reason: 'not-covered' }])
    expect(result.rows[0]).toMatchObject({ price: 0, value: null, pnl: null, pct: null })
    expect(result.aggregate.pricedValue).toBe(0)
  })

  it('each row carries its own classification, even when two rows share a code', () => {
    const result = valueHoldingsFromCloseSnapshot(
      [
        { code: '2330', name: '股票列', qty: 7, cost: 80 },
        { code: '2330', name: '權證列', type: '權證', qty: 7, cost: 80 },
        { code: '1503', name: '缺價列', qty: 1, cost: 200 },
      ],
      { prices: { 2330: { close: 120 } } }
    )
    expect(result.rows.map((r) => [r.name, r.closeCoverage, r.price])).toEqual([
      ['股票列', 'priced', 120],
      ['權證列', 'not-covered', 0],
      ['缺價列', 'no-close', 0],
    ])
    expect(result.coverage).toEqual({ eligible: 2, priced: 1 })
  })
})
