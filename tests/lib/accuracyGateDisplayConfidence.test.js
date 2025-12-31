// @ts-check
import { describe, expect, it } from 'vitest'
import {
  ACCURACY_GATE_DISPLAY_CONFIDENCE,
  deriveAccuracyGateDisplayConfidence,
} from '../../src/lib/accuracyGateDisplayConfidence.js'

describe('accuracyGateDisplayConfidence', () => {
  it('exposes three named tiers all within the documented 70-92 range', () => {
    const tiers = Object.values(ACCURACY_GATE_DISPLAY_CONFIDENCE)
    expect(tiers).toHaveLength(3)
    tiers.forEach((value) => {
      expect(value).toBeGreaterThanOrEqual(70)
      expect(value).toBeLessThanOrEqual(92)
    })
  })

  it('returns CLEAN when today P&L is usable and fresh', () => {
    const result = deriveAccuracyGateDisplayConfidence({
      todayPnlUsable: true,
      todayPnlStale: false,
    })
    expect(result).toBe(ACCURACY_GATE_DISPLAY_CONFIDENCE.CLEAN)
  })

  it('returns STALE when today P&L is usable but stale', () => {
    const result = deriveAccuracyGateDisplayConfidence({
      todayPnlUsable: true,
      todayPnlStale: true,
    })
    expect(result).toBe(ACCURACY_GATE_DISPLAY_CONFIDENCE.STALE)
  })

  it('returns FALLBACK when today P&L is missing', () => {
    const result = deriveAccuracyGateDisplayConfidence({
      todayPnlUsable: false,
      todayPnlStale: false,
    })
    expect(result).toBe(ACCURACY_GATE_DISPLAY_CONFIDENCE.FALLBACK)
  })

  it('returns FALLBACK when both flags are missing (defensive default)', () => {
    const result = deriveAccuracyGateDisplayConfidence({})
    expect(result).toBe(ACCURACY_GATE_DISPLAY_CONFIDENCE.FALLBACK)
  })
})
