import { describe, it, expect } from 'vitest'
import {
  STOP_LOSS_LEVELS,
  resolveStopLossState,
  isStopLossTriggered,
  collectStopLossTriggered,
} from '../../src/lib/stopLossState.js'

// A holding whose price genuinely reflects the requested drawdown/gain pct off cost=50.
const at = (pct, extra = {}) => ({
  code: '1234',
  name: '測試',
  qty: 100,
  price: Math.round(50 * (1 + pct / 100) * 100) / 100,
  cost: 50,
  pct,
  ...extra,
})

describe('resolveStopLossState — the shared stop-loss ladder (dogfood F2)', () => {
  it('C1: a missing-price holding is never a stop-loss, even with a cut signal', () => {
    const missing = {
      code: '6488',
      name: '缺價股',
      qty: 100,
      integrityIssue: 'missing-price',
      pct: -100,
      signal: 'cut',
    }
    expect(resolveStopLossState(missing)).toEqual({ level: 'none', pct: null, reasons: [] })
    // qty>0 with no valid price is also missing-price
    const noPrice = { code: '9999', name: '無價', qty: 100, pct: -100, signal: 'danger' }
    expect(resolveStopLossState(noPrice).level).toBe('none')
  })

  it('a cut/danger signal is triggered regardless of drawdown %', () => {
    expect(resolveStopLossState(at(0, { signal: 'cut' })).level).toBe('triggered')
    expect(resolveStopLossState(at(3, { signal: 'danger' })).level).toBe('triggered')
    // case-insensitive + alternate signal fields
    expect(resolveStopLossState(at(-1, { signal: 'CUT' })).level).toBe('triggered')
    expect(resolveStopLossState(at(-1, { signalType: 'danger' })).level).toBe('triggered')
  })

  it('maps drawdown % onto the ladder at its authority boundaries', () => {
    expect(resolveStopLossState(at(-12)).level).toBe('triggered') // 停損 boundary
    expect(resolveStopLossState(at(-13)).level).toBe('triggered')
    expect(resolveStopLossState(at(-11)).level).toBe('near')
    expect(resolveStopLossState(at(-10)).level).toBe('near') // action-rail boundary
    expect(resolveStopLossState(at(-9)).level).toBe('watch')
    expect(resolveStopLossState(at(-6)).level).toBe('watch') // 驗證 boundary
    expect(resolveStopLossState(at(-5)).level).toBe('none')
    expect(resolveStopLossState(at(8)).level).toBe('none')
  })

  it('takes the most severe of signal vs drawdown', () => {
    // a -8% (watch) holding that the analysis also flagged cut → triggered wins
    const state = resolveStopLossState(at(-8, { signal: 'cut' }))
    expect(state.level).toBe('triggered')
    expect(state.reasons).toContain('signal')
    expect(state.reasons).toContain('drawdown<=-6')
  })

  it('a genuinely flat 0% holding (cost == price) with no signal is none — no phantom stop-loss', () => {
    // A real breakeven position: cost 50, price 50 → pct exactly 0. It must never light a band.
    const flat = { code: '1', name: 'x', qty: 100, price: 50, cost: 50 }
    expect(resolveStopLossState(flat)).toEqual({ level: 'none', pct: 0, reasons: [] })
  })

  it('SWEEP-44: a zero/missing cost-basis holding (undefined return) is none — pct null, not a fabricated 0', () => {
    // No cost → the return % is undefined (gain ÷ 0), NOT a 0% breakeven. It must stay none and
    // carry pct null so nothing downstream reads a fabricated "no drawdown" 0 off it.
    const noCost = { code: '1', name: 'x', qty: 100, price: 50 }
    expect(resolveStopLossState(noCost)).toEqual({ level: 'none', pct: null, reasons: [] })
  })

  it('exposes STOP_LOSS_LEVELS as a frozen enum', () => {
    expect(STOP_LOSS_LEVELS).toEqual({
      none: 'none',
      watch: 'watch',
      near: 'near',
      triggered: 'triggered',
    })
    expect(Object.isFrozen(STOP_LOSS_LEVELS)).toBe(true)
  })
})

describe('F2 regression: header and card agree on the SAME holding', () => {
  it('a -15% holding with no cut signal is triggered → header lights up like the 停損 card', () => {
    // Before G2 the header (signal-only) said 還沒觸發 while the card (pct<=-12) showed 停損.
    const deepLoss = at(-15)
    expect(isStopLossTriggered(deepLoss)).toBe(true)
  })

  it('a cut-signalled -3% holding is triggered → card 停損 like the header', () => {
    // The inverse contradiction: header fired but the card (pct-only) did not.
    expect(isStopLossTriggered(at(-3, { signal: 'cut' }))).toBe(true)
  })
})

describe('collectStopLossTriggered — backs the header count', () => {
  it('filters to triggered holdings, preserves order, skips missing-price', () => {
    const holdings = [
      at(-15, { name: 'A' }), // triggered (pct)
      at(-8, { name: 'B' }), // watch
      at(-2, { name: 'C', signal: 'cut' }), // triggered (signal)
      { name: 'D', qty: 100, integrityIssue: 'missing-price', pct: -100 }, // missing → skip
    ]
    const triggered = collectStopLossTriggered(holdings)
    expect(triggered.map((h) => h.name)).toEqual(['A', 'C'])
  })

  it('returns [] for a non-array or empty input', () => {
    expect(collectStopLossTriggered(null)).toEqual([])
    expect(collectStopLossTriggered([])).toEqual([])
  })
})
