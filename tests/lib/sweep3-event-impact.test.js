import { describe, it, expect } from 'vitest'
import { normalizeEventStockOutcome } from '../../src/lib/eventUtils.js'
import { IMPACT_META } from '../../src/lib/eventsPanelHelpers.js'

// SWEEP-3 (#12): a per-stock outcome that omits its own price must NOT inherit the event-wide
// average direction — it must use ONLY this code's stored price, else yield null (未明).
describe('normalizeEventStockOutcome — no cross-stock direction contamination (#12)', () => {
  const event = {
    pred: 'up',
    priceAtEvent: { 2330: 100, 2317: 100 },
    // 2330 +30% (up), 2317 -10% (down) → event-wide average is +10% (up)
    priceAtExit: { 2330: 130, 2317: 90 },
  }

  it("uses THIS code's own event price, not the event-wide average", () => {
    const out = normalizeEventStockOutcome({ code: '2317', predicted: 'up' }, event)
    // 2317's own move is -10% → 'down'. The old code averaged all stocks → 'up' (false).
    expect(out.actual).toBe('down')
    expect(out.actual).not.toBe('up')
  })

  it('yields actual=null when the code has no price anywhere (never the event-wide direction)', () => {
    const eventNo2317 = { pred: 'up', priceAtEvent: { 2330: 100 }, priceAtExit: { 2330: 130 } }
    const out = normalizeEventStockOutcome({ code: '2317', predicted: 'up' }, eventNo2317)
    expect(out.actual).toBeNull()
  })

  it("still honors this code's own outcome price when present", () => {
    const out = normalizeEventStockOutcome(
      { code: '2317', predicted: 'up', priceAtEvent: 100, priceAtExit: 120 },
      event
    )
    expect(out.actual).toBe('up') // 2317's own item price 100→120
  })
})

// SWEEP-3 (#13): IMPACT_META magnitude keys must carry MAGNITUDE labels, never DIRECTION.
describe('IMPACT_META — magnitude keys never assert direction (#13)', () => {
  it('magnitude tiers use magnitude labels, not 利多/中性', () => {
    expect(IMPACT_META.high.label).toBe('高影響')
    expect(IMPACT_META.medium.label).toBe('中影響')
    expect(IMPACT_META.low.label).toBe('低影響')
    expect(IMPACT_META.high.label).not.toBe('利多')
    expect(IMPACT_META.medium.label).not.toBe('中性')
  })

  it('direction keys keep their direction labels (unchanged)', () => {
    expect(IMPACT_META.positive.label).toBe('利多')
    expect(IMPACT_META.negative.label).toBe('利空')
    expect(IMPACT_META.neutral.label).toBe('中性')
  })
})
