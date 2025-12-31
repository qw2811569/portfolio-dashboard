import { describe, expect, it } from 'vitest'
import { formatSignedPct } from '../../src/lib/dailyReportHelpers.js'

// 2026-06-02 W1-D-sign (cross-LLM deep scan):
// formatSignedPct in dailyReportHelpers.js is the canonical export.
// Pre-fix it used `Number(value)` without explicit null/non-primitive
// guard, so `Number(null) === 0` / `Number([85]) === 85` / `Number(true) === 1`
// fabricated phantom percentages instead of returning the fallback.
// Also locks the zero-sign semantic (`>= 0` → '+0.00%').
describe('lib/dailyReportHelpers · formatSignedPct (W1-D-sign canonical)', () => {
  it('returns +0.00% for zero (canonical zero-sign semantic)', () => {
    expect(formatSignedPct(0)).toBe('+0.00%')
    expect(formatSignedPct(-0)).toBe('+0.00%')
    expect(formatSignedPct('0')).toBe('+0.00%')
  })

  it('honors the digits parameter', () => {
    expect(formatSignedPct(1.234, 1)).toBe('+1.2%')
    expect(formatSignedPct(-0.5, 0)).toBe('-1%')
  })

  it('returns the fallback for nullish input', () => {
    expect(formatSignedPct(null)).toBe('—')
    expect(formatSignedPct(undefined)).toBe('—')
    expect(formatSignedPct('', 2, 'n/a')).toBe('n/a')
  })

  it('returns the fallback for booleans (Number(true)===1 trap)', () => {
    expect(formatSignedPct(true)).toBe('—')
    expect(formatSignedPct(false)).toBe('—')
  })

  it('returns the fallback for arrays (Number([85])===85 trap)', () => {
    expect(formatSignedPct([])).toBe('—')
    expect(formatSignedPct([85])).toBe('—')
    expect(formatSignedPct([1, 2])).toBe('—')
  })

  it('returns the fallback for non-numeric strings', () => {
    expect(formatSignedPct('abc')).toBe('—')
    expect(formatSignedPct('N/A')).toBe('—')
    expect(formatSignedPct('5.4％')).toBe('—') // full-width %
  })

  it('formats positive and negative pct correctly', () => {
    expect(formatSignedPct(1.5)).toBe('+1.50%')
    expect(formatSignedPct(-2.345)).toBe('-2.35%')
    expect(formatSignedPct('3.14')).toBe('+3.14%')
  })

  // 2026-06-02 W1-D-sign R2 (Codex hostile review §327 A1, C3):
  // Hostile coercion traps. Pre-R2 these slipped past Number.isFinite
  // and either fabricated huge fake percentages (Date, object with
  // valueOf) or crashed render (Symbol, throwing valueOf).
  it('returns the fallback for whitespace strings', () => {
    expect(formatSignedPct('   ')).toBe('—')
    expect(formatSignedPct('\t\n')).toBe('—')
  })

  it('returns the fallback for Date instances', () => {
    expect(formatSignedPct(new Date('2026-01-01'))).toBe('—')
    expect(formatSignedPct(new Date())).toBe('—')
  })

  it('returns the fallback for objects (even with valueOf)', () => {
    expect(formatSignedPct({ valueOf: () => 5 })).toBe('—')
    expect(formatSignedPct({})).toBe('—')
    expect(formatSignedPct(Object.create(null))).toBe('—')
  })

  it('returns the fallback for Symbol without throwing', () => {
    expect(formatSignedPct(Symbol('x'))).toBe('—')
    expect(formatSignedPct(Symbol())).toBe('—')
  })

  it('returns the fallback for throwing valueOf without surfacing the error', () => {
    const bomb = {
      valueOf() {
        throw new Error('coercion bomb')
      },
    }
    expect(() => formatSignedPct(bomb)).not.toThrow()
    expect(formatSignedPct(bomb)).toBe('—')
  })

  it('returns the fallback for functions', () => {
    expect(formatSignedPct(() => 5)).toBe('—')
  })

  it('SCAN-R4 part 2: a fractionally-negative value that rounds to zero renders +0.00%, not -0.00%', () => {
    // The sign came from `>= 0 ? '+' : ''` with the negative carried by toFixed itself, so -0.001 → "-0.00%".
    // Rounding first makes it the non-negative form. This is the canonical formatter the holdings-glance copy
    // mirrors, so both must agree on signed zero.
    expect(formatSignedPct(-0.001)).toBe('+0.00%')
    expect(formatSignedPct('-0.001')).toBe('+0.00%') // string branch too
    expect(formatSignedPct(-0.04, 1)).toBe('+0.0%') // honours digits
    // Genuinely-negative values that do not round to zero keep their sign.
    expect(formatSignedPct(-1.234)).toBe('-1.23%')
  })
})
