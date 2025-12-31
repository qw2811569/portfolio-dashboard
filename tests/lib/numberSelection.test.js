// @ts-check
import { describe, it, expect } from 'vitest'
import {
  firstFiniteNumber,
  firstPositiveNumber,
  sanitizeTargetForRoundedBar,
} from '../../src/lib/numberSelection.js'

// Phase 6.4 R8 (Codex R7 F3 fix): unit tests for the shared number-selection
// helpers, with specific coverage for the hardened `sanitizeTargetForRoundedBar`
// `unknown` input boundary (Symbol, array, throwing valueOf, plain object).

// Phase 6.4 R9 (Codex R8 F3 verification): firstPositiveNumber and the
// resolver chain inherit the canonical scalar boundary's non-scalar rejection. Codex
// empirically demonstrated pre-R9: `firstPositive([1]) → 1`,
// `Date → 1767225600000` through raw Number coercion — both bugs are closed by hardening
// the coercion boundary, not the final sanitizer.
describe('numberSelection R9 — boundary hardening protects downstream', () => {
  it('firstPositiveNumber rejects array inputs even with `>0` values', () => {
    expect(firstPositiveNumber([[1], [5]])).toBeNull()
    expect(firstPositiveNumber([[1], 3])).toBe(3) // skip array, take real number
  })
  it('firstPositiveNumber rejects Date inputs (no epoch-ms target)', () => {
    expect(firstPositiveNumber([new Date('2026-01-01')])).toBeNull()
    expect(firstPositiveNumber([new Date('2026-01-01'), 100])).toBe(100)
  })
  it('firstPositiveNumber rejects Symbol without crashing', () => {
    expect(() => firstPositiveNumber([Symbol('x'), 100])).not.toThrow()
    expect(firstPositiveNumber([Symbol('x'), 100])).toBe(100)
  })
})

describe('numberSelection.firstFiniteNumber', () => {
  it('returns the first finite (including 0)', () => {
    expect(firstFiniteNumber([null, undefined, 0, 5])).toBe(0)
    expect(firstFiniteNumber([null, 5, 10])).toBe(5)
  })
  it('returns null when all are non-finite', () => {
    expect(firstFiniteNumber([null, undefined, NaN, ''])).toBeNull()
    expect(firstFiniteNumber([])).toBeNull()
  })
})

describe('numberSelection.firstPositiveNumber', () => {
  it('skips zero/negative sentinels and returns the first strictly positive', () => {
    expect(firstPositiveNumber([0, 4.2, null])).toBe(4.2)
    expect(firstPositiveNumber([-5, 0, 10])).toBe(10)
    expect(firstPositiveNumber([null, null, 3])).toBe(3)
  })
  it('returns null when no positive value exists', () => {
    expect(firstPositiveNumber([0, -1, null])).toBeNull()
    expect(firstPositiveNumber([])).toBeNull()
  })
})

describe('numberSelection.sanitizeTargetForRoundedBar', () => {
  it('passes values >= 1 through unchanged', () => {
    expect(sanitizeTargetForRoundedBar(1)).toBe(1)
    expect(sanitizeTargetForRoundedBar(1.5)).toBe(1.5)
    expect(sanitizeTargetForRoundedBar(1000)).toBe(1000)
    expect(sanitizeTargetForRoundedBar('100')).toBe(100)
  })
  it('rejects sub-1 values (including the 0.5-0.99 range that pre-R7 admitted)', () => {
    expect(sanitizeTargetForRoundedBar(0.4)).toBeNull()
    expect(sanitizeTargetForRoundedBar(0.5)).toBeNull()
    expect(sanitizeTargetForRoundedBar(0.999)).toBeNull()
    expect(sanitizeTargetForRoundedBar(0)).toBeNull()
    expect(sanitizeTargetForRoundedBar(-5)).toBeNull()
  })
  it('handles null/undefined/NaN/Infinity gracefully', () => {
    expect(sanitizeTargetForRoundedBar(null)).toBeNull()
    expect(sanitizeTargetForRoundedBar(undefined)).toBeNull()
    expect(sanitizeTargetForRoundedBar(NaN)).toBeNull()
    expect(sanitizeTargetForRoundedBar(Infinity)).toBeNull()
  })
  it('rejects booleans (via toNullableNumber)', () => {
    expect(sanitizeTargetForRoundedBar(true)).toBeNull()
    expect(sanitizeTargetForRoundedBar(false)).toBeNull()
  })
  // Codex R7 F3 hardening: declared `unknown` input boundary must be total.
  it('rejects Symbol without throwing TypeError', () => {
    expect(() => sanitizeTargetForRoundedBar(Symbol('x'))).not.toThrow()
    expect(sanitizeTargetForRoundedBar(Symbol('x'))).toBeNull()
  })
  it('rejects arrays so [1] is not fabricated into 1', () => {
    expect(sanitizeTargetForRoundedBar([1])).toBeNull()
    expect(sanitizeTargetForRoundedBar([5])).toBeNull()
    expect(sanitizeTargetForRoundedBar([])).toBeNull()
  })
  it('rejects plain objects so { valueOf() } cannot fabricate a number', () => {
    expect(sanitizeTargetForRoundedBar({ valueOf: () => 2 })).toBeNull()
    expect(sanitizeTargetForRoundedBar({})).toBeNull()
  })
  it('does not throw when valueOf throws', () => {
    const evil = {
      valueOf() {
        throw new Error('boom')
      },
    }
    expect(() => sanitizeTargetForRoundedBar(evil)).not.toThrow()
    expect(sanitizeTargetForRoundedBar(evil)).toBeNull()
  })
})
