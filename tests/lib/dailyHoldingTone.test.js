// @ts-check
import { describe, expect, it } from 'vitest'
import {
  ANOMALY_PCT_THRESHOLD,
  POS_PCT_THRESHOLD,
  deriveDailyHoldingTone,
  isAlertTone,
} from '../../src/lib/dailyHoldingTone.js'

describe('dailyHoldingTone', () => {
  it('exports threshold constants aligned with the existing anomaly definition', () => {
    // src/lib/dailyAnalysisRuntime.js:292 uses `Math.abs(changePct) > 3` —
    // ANOMALY_PCT_THRESHOLD must stay synchronised so a holding cannot show
    // up in AnomaliesSection while disappearing from the 今日異常 chip.
    expect(ANOMALY_PCT_THRESHOLD).toBe(3)
    expect(POS_PCT_THRESHOLD).toBe(2)
    expect(POS_PCT_THRESHOLD).toBeLessThan(ANOMALY_PCT_THRESHOLD)
  })

  it('returns `warn` for changePct strictly greater than ANOMALY_PCT_THRESHOLD', () => {
    expect(deriveDailyHoldingTone({ changePct: 3.01 })).toBe('warn')
    expect(deriveDailyHoldingTone({ changePct: 7 })).toBe('warn')
  })

  it('returns `neg` for changePct strictly less than -ANOMALY_PCT_THRESHOLD', () => {
    expect(deriveDailyHoldingTone({ changePct: -3.01 })).toBe('neg')
    expect(deriveDailyHoldingTone({ changePct: -8 })).toBe('neg')
  })

  it('returns `pos` for changePct between POS_PCT_THRESHOLD (inclusive) and ANOMALY_PCT_THRESHOLD (inclusive)', () => {
    expect(deriveDailyHoldingTone({ changePct: 2 })).toBe('pos')
    expect(deriveDailyHoldingTone({ changePct: 2.5 })).toBe('pos')
    expect(deriveDailyHoldingTone({ changePct: 3 })).toBe('pos')
  })

  it('returns `flat` for jitter (|pct| < POS_PCT_THRESHOLD)', () => {
    expect(deriveDailyHoldingTone({ changePct: 0 })).toBe('flat')
    expect(deriveDailyHoldingTone({ changePct: 1.99 })).toBe('flat')
    expect(deriveDailyHoldingTone({ changePct: -2.99 })).toBe('flat')
  })

  it('returns `flat` for missing, null, undefined, NaN or non-numeric changePct', () => {
    expect(deriveDailyHoldingTone({})).toBe('flat')
    expect(deriveDailyHoldingTone({ changePct: null })).toBe('flat')
    expect(deriveDailyHoldingTone({ changePct: undefined })).toBe('flat')
    expect(deriveDailyHoldingTone({ changePct: Number.NaN })).toBe('flat')
    expect(deriveDailyHoldingTone({ changePct: /** @type {any} */ ('3.5') })).toBe('flat')
  })

  it('treats both `warn` and `neg` as alert tones (mockup panes.jsx:547 contract)', () => {
    expect(isAlertTone('warn')).toBe(true)
    expect(isAlertTone('neg')).toBe(true)
    expect(isAlertTone('pos')).toBe(false)
    expect(isAlertTone('flat')).toBe(false)
  })

  it('thresholds are not double-counted at the boundary — exactly +3% is `pos`, +3.0001% is `warn`', () => {
    expect(deriveDailyHoldingTone({ changePct: 3 })).toBe('pos')
    expect(deriveDailyHoldingTone({ changePct: 3.0001 })).toBe('warn')
  })

  it('thresholds are not double-counted at the boundary — exactly -3% is `flat`, -3.0001% is `neg`', () => {
    expect(deriveDailyHoldingTone({ changePct: -3 })).toBe('flat')
    expect(deriveDailyHoldingTone({ changePct: -3.0001 })).toBe('neg')
  })
})
