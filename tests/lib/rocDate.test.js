import { describe, expect, it } from 'vitest'
import { isoToRocYear, rocYmdToIso } from '../../src/lib/rocDate.js'

describe('rocYmdToIso', () => {
  it('converts valid ROC dates (numbers and digit strings) to YYYY-MM-DD', () => {
    expect(rocYmdToIso(115, 1, 5)).toBe('2026-01-05')
    expect(rocYmdToIso('115', '01', '05')).toBe('2026-01-05')
    expect(rocYmdToIso(99, 12, 31)).toBe('2010-12-31')
    expect(rocYmdToIso(26, 12, 22)).toBe('1937-12-22')
    expect(rocYmdToIso(1, 1, 1)).toBe('1912-01-01')
    expect(rocYmdToIso(999, 12, 31)).toBe('2910-12-31')
  })

  it('handles leap years accurately', () => {
    expect(rocYmdToIso(113, 2, 29)).toBe('2024-02-29')
    expect(rocYmdToIso(89, 2, 29)).toBe('2000-02-29')
    expect(rocYmdToIso(115, 2, 29)).toBeNull()
    expect(rocYmdToIso(189, 2, 29)).toBeNull() // 2100 is not a leap year
  })

  it('rejects non-existent calendar dates', () => {
    expect(rocYmdToIso(115, 2, 30)).toBeNull()
    expect(rocYmdToIso(115, 4, 31)).toBeNull()
    expect(rocYmdToIso(115, 0, 10)).toBeNull()
    expect(rocYmdToIso(115, 13, 1)).toBeNull()
    expect(rocYmdToIso(115, 1, 0)).toBeNull()
    expect(rocYmdToIso(115, 1, 32)).toBeNull()
  })

  it('rejects out-of-range or non-integer ROC years and invalid types', () => {
    expect(rocYmdToIso(0, 1, 1)).toBeNull()
    expect(rocYmdToIso(-1, 1, 1)).toBeNull()
    expect(rocYmdToIso(1000, 1, 1)).toBeNull()
    expect(rocYmdToIso(115.5, 1, 1)).toBeNull()
    expect(rocYmdToIso(Number.NaN, 1, 1)).toBeNull()
    expect(rocYmdToIso(Number.POSITIVE_INFINITY, 1, 1)).toBeNull()
    expect(rocYmdToIso('', 1, 1)).toBeNull()
    expect(rocYmdToIso(' 115 ', 1, 1)).toBeNull()
    expect(rocYmdToIso('115.0', 1, 1)).toBeNull()
    expect(rocYmdToIso(null, 1, 1)).toBeNull()
    expect(rocYmdToIso(undefined, 1, 1)).toBeNull()
    expect(rocYmdToIso(true, 1, 1)).toBeNull()
  })
})

describe('isoToRocYear', () => {
  it('converts valid Gregorian years and ISO dates to ROC years', () => {
    expect(isoToRocYear(2026)).toBe(115)
    expect(isoToRocYear('2026')).toBe(115)
    expect(isoToRocYear('2026-01-05')).toBe(115)
    expect(isoToRocYear(1912)).toBe(1)
    expect(isoToRocYear('1912-01-01')).toBe(1)
    expect(isoToRocYear(2910)).toBe(999)
    expect(isoToRocYear('2024-02-29')).toBe(113)
  })

  it('rejects invalid calendar dates, pre-1912 years, and non-integer inputs', () => {
    expect(isoToRocYear(1911)).toBeNull()
    expect(isoToRocYear('1911-12-31')).toBeNull()
    expect(isoToRocYear(2911)).toBeNull()
    expect(isoToRocYear('2026-02-30')).toBeNull()
    expect(isoToRocYear('2026-02-29')).toBeNull()
    expect(isoToRocYear(2026.5)).toBeNull()
    expect(isoToRocYear('')).toBeNull()
    expect(isoToRocYear('20260105')).toBeNull()
    expect(isoToRocYear(null)).toBeNull()
    expect(isoToRocYear(undefined)).toBeNull()
  })
})
