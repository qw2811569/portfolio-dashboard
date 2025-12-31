// @ts-check
import { describe, expect, it } from 'vitest'
import {
  formatCompactNumber,
  formatFinancialMagnitude,
} from '../../src/lib/financialMagnitude.js'

describe('financialMagnitude', () => {
  it('formats raw TWD financial statement values with canonical magnitude suffixes', () => {
    expect(formatFinancialMagnitude(8_660_000_000_000)).toBe('8.66T')
    expect(formatFinancialMagnitude(5_930_000_000)).toBe('5.9B')
    expect(formatFinancialMagnitude(3_000_000)).toBe('3.0M')
  })

  it('keeps values under 1M on the compact-number path', () => {
    expect(formatFinancialMagnitude(999_999)).toBe('999,999')
  })

  it('preserves the null boundary contract', () => {
    expect(formatFinancialMagnitude(null)).toBe('')
    expect(formatCompactNumber(null, '元')).toBe('')
  })

  it('trims trailing zeros on T-scale fixed magnitudes only', () => {
    expect(formatFinancialMagnitude(10_000_000_000_000)).toBe('10T')
    expect(formatFinancialMagnitude(1_000_000_000_000)).toBe('1T')
  })
})
