import { describe, it, expect } from 'vitest'
import { computeB2TotalReturn, computeAB2ShadowDelta } from '../../scripts/lib/podcast-b2-return.mjs'

const OHLC = [
  { date: '2024-06-28', open: 100, close: 100 },
  { date: '2024-07-01', open: 90, close: 90 }, // ex-dividend day
  { date: '2024-07-05', open: 90, close: 95 },
]
const EVENTS = [{ date: '2024-07-01', factor: 0.9 }]
const completeArgs = () => ({
  joinDate: '2024-06-27',
  asOfDate: '2024-07-05',
  factorEvents: EVENTS,
  eventsCoverage: 'complete',
  ohlcRows: OHLC,
  ohlcComplete: true,
})
// A's window aligned to B2's proven endpoints (start 06-28, effective 07-05).
const alignedWindow = { start_date: '2024-06-28', effective_date: '2024-07-05' }
const methodA = (total_return_pct) => ({
  total_return_pct,
  basis: 'total-return',
  ...alignedWindow,
})

describe('computeB2TotalReturn', () => {
  it('complete inputs → the EXACT factor-chain number (kills a reversed/dropped-factor mutant)', () => {
    const r = computeB2TotalReturn(completeArgs())
    expect(r.b2_coverage).toBe('complete')
    expect(r.basis).toBe('total-return')
    // start_open=100, effective_close=95, factor 0.9 → 95/(100×0.9)−1 = 5.56%.
    expect(r.b2_total_return_pct).toBe(5.56)
    expect(r.factor_product).toBe(0.9)
    expect(r.event_count).toBe(1) // the 2024-07-01 dividend, after start 2024-06-28
    expect(r.start_date).toBe('2024-06-28')
    expect(r.effective_date).toBe('2024-07-05')
    expect(r.reason_codes).toEqual([])
  })
  it('incomplete events → withheld (null), fail closed', () => {
    const r = computeB2TotalReturn({ ...completeArgs(), eventsCoverage: 'incomplete' })
    expect(r.b2_coverage).toBe('incomplete')
    expect(r.b2_total_return_pct).toBeNull()
    expect(r.reason_codes).toContain('b2:events-incomplete')
  })
  it('incomplete OHLC boundary → withheld (null), fail closed', () => {
    const r = computeB2TotalReturn({ ...completeArgs(), ohlcComplete: false })
    expect(r.b2_coverage).toBe('incomplete')
    expect(r.b2_total_return_pct).toBeNull()
    expect(r.reason_codes).toContain('b2:ohlc-incomplete')
  })
  it('empty OHLC rows → incomplete (no endpoints)', () => {
    const r = computeB2TotalReturn({ ...completeArgs(), ohlcRows: [], ohlcComplete: true })
    expect(r.b2_coverage).toBe('incomplete')
    expect(r.b2_total_return_pct).toBeNull()
  })
  it('start endpoint AFTER effective (same-month join/as-of) → withheld, endpoint-window-invalid (Codex P1-2)', () => {
    // join == asof == 2025-01-31; the only row after 01-31 is 02-03 → start 02-03 >
    // effective 01-31. Even with complete inputs, that is not a valid return window.
    const r = computeB2TotalReturn({
      joinDate: '2025-01-31',
      asOfDate: '2025-01-31',
      factorEvents: [],
      eventsCoverage: 'complete',
      ohlcRows: [
        { date: '2025-01-31', open: 100, close: 100 },
        { date: '2025-02-03', open: 200, close: 200 },
      ],
      ohlcComplete: true,
    })
    expect(r.b2_coverage).toBe('incomplete')
    expect(r.b2_total_return_pct).toBeNull()
    expect(r.reason_codes).toContain('b2:endpoint-window-invalid')
  })
})

describe('computeAB2ShadowDelta — info-only, window-bound, NEVER verified-dual', () => {
  it('same window + both present → b2-delta-logged with the exact delta', () => {
    const b2 = computeB2TotalReturn(completeArgs())
    const shadow = computeAB2ShadowDelta(methodA(b2.b2_total_return_pct), b2)
    expect(shadow.status).toBe('ok')
    expect(shadow.label).toBe('b2-delta-logged')
    expect(shadow.label).not.toBe('verified-dual') // guardrail: PR-3b-2 must NOT emit it
    expect(shadow.a_b2_delta_pp).toBe(0) // A === B2 here → 0 pp
  })
  it('records a real delta when A and B2 differ (same window)', () => {
    const b2 = computeB2TotalReturn(completeArgs())
    const shadow = computeAB2ShadowDelta(methodA((b2.b2_total_return_pct ?? 0) + 1.5), b2)
    expect(shadow.label).toBe('b2-delta-logged')
    expect(shadow.a_b2_delta_pp).toBeCloseTo(1.5, 6)
  })
  it('DIFFERENT A/B2 window → no label, endpoint-misaligned (delta would be drift, not divergence) — Codex P1-1', () => {
    const b2 = computeB2TotalReturn(completeArgs())
    const misaligned = { start_date: '2024-06-27', effective_date: '2024-07-04' } // ≠ B2's 06-28 / 07-05
    const shadow = computeAB2ShadowDelta({
      ...methodA(b2.b2_total_return_pct),
      ...misaligned,
    }, b2)
    expect(shadow.label).toBeNull()
    expect(shadow.a_b2_delta_pp).toBeNull()
    expect(shadow.reason_codes).toContain('b2:endpoint-misaligned')
  })
  it('no A window supplied → no label (cannot prove same window)', () => {
    const b2 = computeB2TotalReturn(completeArgs())
    const shadow = computeAB2ShadowDelta({
      ...methodA(b2.b2_total_return_pct),
      start_date: null,
      effective_date: null,
    }, b2)
    expect(shadow.label).toBeNull()
    expect(shadow.reason_codes).toContain('b2:endpoint-misaligned')
  })
  it('A missing → no label, no delta', () => {
    const b2 = computeB2TotalReturn(completeArgs())
    const shadow = computeAB2ShadowDelta(methodA(null), b2)
    expect(shadow.label).toBeNull()
    expect(shadow.a_b2_delta_pp).toBeNull()
  })
  it('B2 incomplete → no label, no delta (never upgrades on a withheld B2)', () => {
    const b2 = computeB2TotalReturn({ ...completeArgs(), ohlcComplete: false })
    const shadow = computeAB2ShadowDelta(methodA(1.23), b2)
    expect(shadow.label).toBeNull()
    expect(shadow.a_b2_delta_pp).toBeNull()
    expect(shadow.b2_coverage).toBe('incomplete')
  })
  it('never emits verified-dual for any input combination', () => {
    for (const a of [null, 0, 1.5, -2.3, NaN]) {
      for (const oc of [true, false]) {
        const b2 = computeB2TotalReturn({ ...completeArgs(), ohlcComplete: oc })
        expect(computeAB2ShadowDelta(methodA(a), b2).label).not.toBe('verified-dual')
      }
    }
  })
  it('DIFFERENT basis → incomparable + null delta (kills a numeric-subtraction mutant)', () => {
    const b2 = { ...computeB2TotalReturn(completeArgs()), basis: 'raw' }
    const shadow = computeAB2ShadowDelta(methodA(7.06), b2)
    expect(shadow.status).toBe('incomparable')
    expect(shadow.warning).toBe('crosscheck-basis-mismatch')
    expect(shadow.a_b2_delta_pp).toBeNull()
    expect(shadow.reason_codes).toEqual(['b2:basis-mismatch'])
  })
})
