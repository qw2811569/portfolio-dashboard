import { describe, expect, it } from 'vitest'
import { isoToRocYear, rocYmdToIso } from '../../src/lib/rocDate.js'

describe('rocYmdToIso', () => {
  it('adds 1911 and zero-pads month and day to two digits', () => {
    expect(rocYmdToIso(115, 1, 5)).toBe('2026-01-05')
    expect(rocYmdToIso(115, '01', '05')).toBe('2026-01-05')
    expect(rocYmdToIso(99, 12, 31)).toBe('2010-12-31')
    expect(rocYmdToIso(26, 12, 22)).toBe('1937-12-22')
    expect(rocYmdToIso(1, 1, 1)).toBe('1912-01-01')
    expect(rocYmdToIso(113, 2, 29)).toBe('2024-02-29')
  })

  it('does not validate calendar existence or year range', () => {
    expect(rocYmdToIso(115, 2, 30)).toBe('2026-02-30')
    expect(rocYmdToIso(0, 1, 5)).toBe('1911-01-05')
    expect(rocYmdToIso(2026, 1, 5)).toBe('3937-01-05')
  })
})

describe('isoToRocYear', () => {
  it('subtracts 1911 from a Gregorian year without range validation', () => {
    expect(isoToRocYear(2026)).toBe(115)
    expect(isoToRocYear(2027)).toBe(116)
    expect(isoToRocYear(1912)).toBe(1)
    expect(isoToRocYear(1911)).toBe(0)
  })
})
