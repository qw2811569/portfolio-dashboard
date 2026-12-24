import { describe, expect, it } from 'vitest'
import { getPriceStatus, normalizeMarketPriceCache } from '../../src/lib/market.js'
import { normalizeResearchRequestInput } from '../../src/lib/researchRequestRuntime.js'

// Each case names one place that used to call Number(): there '1,080' became NaN and a blank
// became 0. Putting Number() back at that place has to turn its own case red.

describe('stored quotes', () => {
  const read = (quote) =>
    normalizeMarketPriceCache({ marketDate: '2026-12-24', prices: { 9901: quote } })?.prices[9901]

  it('price: reads 1,080', () => {
    expect(read({ price: '1,080' })?.price).toBe(1080)
  })

  it('yesterday: reads 1,080 and leaves a blank empty', () => {
    expect(read({ price: 10, yesterday: '1,080' }).yesterday).toBe(1080)
    expect(read({ price: 10, yesterday: ' ' }).yesterday).toBeNull()
  })

  it.each([
    ['change', { changePct: 1 }],
    ['changePct', { change: 1 }],
  ])('%s: a blank is missing, a real 0 stays 0', (field, rest) => {
    expect(read({ price: 10, ...rest, [field]: ' ' })[field]).toBeNull()
    expect(read({ price: 10, ...rest, [field]: 0 })[field]).toBe(0)
    expect(read({ price: 10, ...rest, [field]: '1,080' })[field]).toBe(1080)
  })

  it('up or down: reads a change of 1,080', () => {
    expect(getPriceStatus('9901', { 9901: { change: '1,080' } })).toBe('up')
    expect(getPriceStatus('9901', { 9901: { change: '-1,080' } })).toBe('down')
    expect(getPriceStatus('9901', { 9901: { change: ' ' } })).toBe('flat')
  })
})

describe('stock sent to research', () => {
  const read = (stock) =>
    normalizeResearchRequestInput({
      target: { code: '9901', name: '測試甲', price: 10, qty: 2, cost: 8, ...stock },
    }).stocks[0]

  it.each(['price', 'qty', 'value', 'pnl', 'pct'])('%s: reads 1,080', (field) => {
    expect(read({ [field]: '1,080' })[field]).toBe(1080)
  })
})
