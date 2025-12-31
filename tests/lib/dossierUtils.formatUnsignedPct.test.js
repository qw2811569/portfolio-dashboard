import { describe, it, expect } from 'vitest'
import { formatUnsignedPct } from '../../src/lib/dossierUtils.js'

// SWEEP-2 (#10): dividendYield reaches this formatter already on the 0-100 percent scale
// (twseValuationAdapter「殖利率(%)」, e.g. 2.15 === 2.15%). The old `<=1 ? *100` auto-detect
// fabricated a real sub-1% yield into a ~100x value in the AI prompt / dossier.
describe('formatUnsignedPct — no phantom 100x on sub-1% percents (dossier/AI honesty)', () => {
  it('formats a real sub-1% yield as itself, never ~100x', () => {
    expect(formatUnsignedPct(0.85, 2)).toBe('0.85%')
    expect(formatUnsignedPct(0.85, 2)).not.toBe('85.00%')
    expect(formatUnsignedPct(0.5, 2)).toBe('0.50%')
  })

  it('formats exactly 1% as 1%, not 100%', () => {
    expect(formatUnsignedPct(1, 2)).toBe('1.00%')
    expect(formatUnsignedPct(1, 2)).not.toBe('100.00%')
  })

  it('leaves normal (>=1%) yields unchanged', () => {
    expect(formatUnsignedPct(2.15, 2)).toBe('2.15%')
    expect(formatUnsignedPct(5, 1)).toBe('5.0%')
  })

  it('returns the fallback for non-finite input', () => {
    expect(formatUnsignedPct(undefined, 2, '')).toBe('')
    expect(formatUnsignedPct(NaN, 2, '—')).toBe('—')
  })
})
