import { describe, expect, it } from 'vitest'

import {
  buildStockSignalConvictionGateFields,
  stripStockSignalConvictionGateMeta,
} from '../../src/lib/stockSignalGate.js'

describe('lib/stockSignalGate', () => {
  it('omits conviction gate fields when no rows have tiers', () => {
    expect(
      buildStockSignalConvictionGateFields([
        { code: '2330', signal: '順風 · 加碼有理' },
        { code: '2454', convictionTier: '' },
      ])
    ).toEqual({})
  })

  it('normalizes tiers before counting high conviction rows', () => {
    expect(
      buildStockSignalConvictionGateFields([
        { code: '2330', convictionTier: 'High ' },
        { code: '2454', convictionTier: '🔴 高信心' },
        { code: '2308', convictionTier: 'medium' },
        { code: '2317', convictionTier: 'high' },
        { code: '2382', convictionTier: 'HIGH' },
      ])
    ).toEqual({
      convictionHighCount: 4,
      convictionGateLimit: 3,
      convictionGateStatus: 'too-many-high-conviction',
    })
  })

  it('filters normalized tiers against the explicit contract set', () => {
    expect(
      buildStockSignalConvictionGateFields([
        { code: '2330', convictionTier: 'urgent' },
        { code: '2454', convictionTier: null },
      ])
    ).toEqual({})
  })

  it('counts a tiered row even when signal is empty because signal validity is separate', () => {
    expect(
      buildStockSignalConvictionGateFields([
        { code: '2330', signal: '', convictionTier: 'high' },
        { code: '2454', signal: undefined, convictionTier: 'medium' },
      ])
    ).toEqual({
      convictionHighCount: 1,
      convictionGateLimit: 3,
      convictionGateStatus: 'ok',
    })
  })

  it('strips only conviction gate meta fields', () => {
    expect(
      stripStockSignalConvictionGateMeta({
        parsedCount: 5,
        convictionHighCount: 4,
        convictionGateLimit: 3,
        convictionGateStatus: 'too-many-high-conviction',
      })
    ).toEqual({ parsedCount: 5 })
  })
})
