// @ts-check
import { describe, expect, it } from 'vitest'
import {
  booleanSortKey,
  toNullableNumber,
  isUsableNumeric,
  parseNonNegativeCount,
  parseNullablePercent,
  roundForSignedDisplay,
} from '../../src/lib/numericUtils.js'

/**
 * Audit Phase 1 R4 (Qwen R3 Scenario A) — the helper is duplicated at
 * `api/finmind.js` for the Node boundary. This test locks the contract
 * so both copies (client + server) can be diffed against the canonical
 * expectations. If a contract change is made here, mirror it there.
 */
describe('lib/numericUtils', () => {
  describe('booleanSortKey', () => {
    it('writes stable comparator keys without pretending to parse nullable numerics', () => {
      expect(booleanSortKey(false)).toBe(0)
      expect(booleanSortKey(null)).toBe(0)
      expect(booleanSortKey(true)).toBe(1)
      expect(booleanSortKey('truthy')).toBe(1)
    })
  })

  describe('toNullableNumber', () => {
    it('returns null for null/undefined', () => {
      expect(toNullableNumber(null)).toBeNull()
      expect(toNullableNumber(undefined)).toBeNull()
    })

    it('preserves real 0 (distinct from null)', () => {
      expect(toNullableNumber(0)).toBe(0)
      expect(toNullableNumber('0')).toBe(0)
      // `Number(-0) === -0`, which Vitest distinguishes from `0` via Object.is.
      // The helper preserves the sign; treat the magnitude assertion separately.
      expect(Object.is(toNullableNumber(-0), -0)).toBe(true)
    })

    it('returns null for empty string / dash / N/A / whitespace', () => {
      expect(toNullableNumber('')).toBeNull()
      expect(toNullableNumber('   ')).toBeNull()
      expect(toNullableNumber('-')).toBeNull()
      expect(toNullableNumber('N/A')).toBeNull()
    })

    it('parses numeric strings with surrounding whitespace', () => {
      expect(toNullableNumber('  42  ')).toBe(42)
      expect(toNullableNumber('3.14')).toBe(3.14)
    })

    it('returns null for non-numeric strings, NaN, Infinity', () => {
      expect(toNullableNumber('abc')).toBeNull()
      expect(toNullableNumber('NaN')).toBeNull()
      expect(toNullableNumber('Infinity')).toBeNull()
      expect(toNullableNumber(NaN)).toBeNull()
      expect(toNullableNumber(Infinity)).toBeNull()
      expect(toNullableNumber(-Infinity)).toBeNull()
    })

    // Codex R3 P1 — boolean `false` previously coerced to 0 and
    // fabricated zero-valued metrics; helper now rejects booleans.
    it('rejects booleans (R4: Codex R3 P1)', () => {
      expect(toNullableNumber(true)).toBeNull()
      expect(toNullableNumber(false)).toBeNull()
    })

    it('returns null for plain objects', () => {
      expect(toNullableNumber({})).toBeNull()
      expect(toNullableNumber({ a: 1 })).toBeNull()
    })
  })

  describe('isUsableNumeric', () => {
    it('returns true for finite numeric inputs (including 0)', () => {
      expect(isUsableNumeric(0)).toBe(true)
      expect(isUsableNumeric(-5)).toBe(true)
      expect(isUsableNumeric(3.14)).toBe(true)
      expect(isUsableNumeric('0')).toBe(true)
    })

    it('returns false for null/undefined/booleans/empty', () => {
      expect(isUsableNumeric(null)).toBe(false)
      expect(isUsableNumeric(undefined)).toBe(false)
      expect(isUsableNumeric(true)).toBe(false)
      expect(isUsableNumeric(false)).toBe(false)
      expect(isUsableNumeric('')).toBe(false)
      expect(isUsableNumeric('-')).toBe(false)
    })
  })

  // Audit Phase 4A R3 (Codex R2 P1) — direct coverage for the canonical
  // percent parser. Previously only exercised via `dailyRitualHelpers`.
  describe('parseNullablePercent', () => {
    it('parses % suffix strings (with whitespace)', () => {
      expect(parseNullablePercent('85%')).toBe(85)
      expect(parseNullablePercent('+5.4%')).toBe(5.4)
      expect(parseNullablePercent('-3.1%')).toBe(-3.1)
      expect(parseNullablePercent('  85% ')).toBe(85)
      expect(parseNullablePercent('5.4 %')).toBe(5.4)
    })

    it('passes raw numerics through (via toNullableNumber)', () => {
      expect(parseNullablePercent(85)).toBe(85)
      expect(parseNullablePercent(0.85)).toBe(0.85)
      expect(parseNullablePercent(0)).toBe(0)
    })

    it('rejects arrays (Qwen R1 F-1 + Codex R2 P1 — array trap closure)', () => {
      expect(parseNullablePercent([])).toBeNull()
      expect(parseNullablePercent([85])).toBeNull()
      expect(parseNullablePercent([1, 2, 3])).toBeNull()
    })

    it('rejects booleans', () => {
      expect(parseNullablePercent(true)).toBeNull()
      expect(parseNullablePercent(false)).toBeNull()
    })

    it('rejects nullish / empty / dash / N/A', () => {
      expect(parseNullablePercent(null)).toBeNull()
      expect(parseNullablePercent(undefined)).toBeNull()
      expect(parseNullablePercent('')).toBeNull()
      expect(parseNullablePercent('   ')).toBeNull()
      expect(parseNullablePercent('-')).toBeNull()
      expect(parseNullablePercent('N/A')).toBeNull()
    })

    it('rejects garbage and doubled-percent', () => {
      expect(parseNullablePercent('85%%')).toBeNull()
      expect(parseNullablePercent('hello')).toBeNull()
      expect(parseNullablePercent('Infinity')).toBeNull()
      expect(parseNullablePercent('NaN')).toBeNull()
    })

    it('rejects full-width % (zh-TW locale guard — Qwen R2 P1 boundary)', () => {
      // Intentional rejection: API contract uses ASCII `%`. If upstream
      // ever ships full-width `％`, that is an upstream sanitization bug
      // — rejecting it here surfaces the contract violation as `—`
      // rather than silently misparsing.
      expect(parseNullablePercent('5.4％')).toBeNull()
    })

    it('rejects plain objects', () => {
      expect(parseNullablePercent({})).toBeNull()
      expect(parseNullablePercent({ value: 85 })).toBeNull()
    })
  })
})

describe('roundForSignedDisplay — signed-zero safe display rounding (SCAN-R4)', () => {
  it('collapses a fractionally-negative value that rounds to zero into a clean +0', () => {
    // The whole point: -0.02 at 1dp rounds to "-0.0"; without this it drives a misleading "-0.0%".
    expect(Object.is(roundForSignedDisplay(-0.02, 1), 0)).toBe(true)
    expect(roundForSignedDisplay(-0.02, 1)).toBeGreaterThanOrEqual(0)
    // -0 must be a POSITIVE zero so `>= 0` picks the '+' branch downstream.
    expect(Object.is(roundForSignedDisplay(-0.02, 1), -0)).toBe(false)
  })

  it('leaves a genuinely non-zero value untouched at the given precision', () => {
    expect(roundForSignedDisplay(-1.34, 1)).toBe(-1.3)
    expect(roundForSignedDisplay(2.64, 1)).toBe(2.6)
    expect(roundForSignedDisplay(0.04, 1)).toBe(0)
  })

  it('honors the digits argument and defaults to 1', () => {
    expect(roundForSignedDisplay(-0.004, 2)).toBe(0)
    expect(roundForSignedDisplay(-0.006, 2)).toBe(-0.01)
    expect(roundForSignedDisplay(1.25)).toBe(1.3) // default 1dp
  })

  it('returns null for non-numeric input (caller decides the placeholder)', () => {
    expect(roundForSignedDisplay(null, 1)).toBeNull()
    expect(roundForSignedDisplay(undefined, 1)).toBeNull()
    expect(roundForSignedDisplay('N/A', 1)).toBeNull()
    expect(roundForSignedDisplay(NaN, 1)).toBeNull()
    expect(roundForSignedDisplay([5], 1)).toBeNull()
  })
})

describe('PD-85 · parseNonNegativeCount', () => {
  it('parses zero, formatted integers, and fullwidth digits', () => {
    expect(parseNonNegativeCount(0)).toBe(0)
    expect(parseNonNegativeCount('0')).toBe(0)
    expect(parseNonNegativeCount('1,234')).toBe(1234)
    expect(parseNonNegativeCount('１２３４')).toBe(1234)
    expect(parseNonNegativeCount(12)).toBe(12)
  })

  it('returns null for negative, nullish, empty, dash, percent, and booleans', () => {
    expect(parseNonNegativeCount(-1)).toBeNull()
    expect(parseNonNegativeCount(null)).toBeNull()
    expect(parseNonNegativeCount(undefined)).toBeNull()
    expect(parseNonNegativeCount('')).toBeNull()
    expect(parseNonNegativeCount('   ')).toBeNull()
    expect(parseNonNegativeCount('—')).toBeNull()
    expect(parseNonNegativeCount('12%')).toBeNull()
    expect(parseNonNegativeCount(true)).toBeNull()
    expect(parseNonNegativeCount(false)).toBeNull()
    expect(parseNonNegativeCount('0.0001')).toBeNull()
    expect(parseNonNegativeCount('０．０００１')).toBeNull()
    expect(parseNonNegativeCount(3.5)).toBeNull()
    expect(parseNonNegativeCount('3.5')).toBeNull()
    expect(parseNonNegativeCount(9007199254740992)).toBeNull()
  })
})
