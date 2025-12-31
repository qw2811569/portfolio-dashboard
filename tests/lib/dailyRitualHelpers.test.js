// Phase 4A R2 — direct unit tests for the shared daily ritual helper
// module. Codex R1 Coverage finding (5.5/10): foundation modules were
// only tested indirectly through component renders.

import { describe, expect, it } from 'vitest'
import {
  buildRitualStatusStamp,
  formatRitualDateShort,
  normalizeRitualText,
  parseConfidencePct,
  parseNullablePercent,
  toNullableNumber,
} from '../../src/lib/dailyRitualHelpers.js'

describe('dailyRitualHelpers · normalizeRitualText', () => {
  it('trims whitespace and treats null/undefined as empty', () => {
    expect(normalizeRitualText('  hello  ')).toBe('hello')
    expect(normalizeRitualText(null)).toBe('')
    expect(normalizeRitualText(undefined)).toBe('')
    expect(normalizeRitualText('')).toBe('')
    expect(normalizeRitualText(123)).toBe('123')
  })

  it('collapses falsy primitives (0 / false) to empty', () => {
    expect(normalizeRitualText(0)).toBe('')
    expect(normalizeRitualText(false)).toBe('')
  })

  // Phase 4A R4 (Codex R3 coverage #4) — pre-R4 `normalizeRitualText({})`
  // returned `'[object Object]'`, leaking implementation text into UI.
  // `normalizeRitualText([2330])` returned `'2330'`, masking an array
  // contract violation. R4 explicitly rejects all object inputs.
  it('rejects objects and arrays (no [object Object] leak)', () => {
    expect(normalizeRitualText({})).toBe('')
    expect(normalizeRitualText({ value: 'x' })).toBe('')
    expect(normalizeRitualText([])).toBe('')
    expect(normalizeRitualText([2330])).toBe('')
    expect(normalizeRitualText(['a', 'b'])).toBe('')
  })
})

describe('dailyRitualHelpers · parseConfidencePct (and parseNullablePercent)', () => {
  it('parses % suffix strings', () => {
    expect(parseConfidencePct('85%')).toBe(85)
    expect(parseConfidencePct('+5.4%')).toBe(5.4)
    expect(parseConfidencePct('-3.1%')).toBe(-3.1)
    expect(parseConfidencePct('  85% ')).toBe(85)
  })

  it('passes raw numerics through unchanged', () => {
    expect(parseConfidencePct(85)).toBe(85)
    expect(parseConfidencePct(0.85)).toBe(0.85)
    expect(parseConfidencePct(0)).toBe(0)
    expect(parseConfidencePct(-1.5)).toBe(-1.5)
  })

  it('rejects nullish, empty, dash, and N/A', () => {
    expect(parseConfidencePct(null)).toBeNull()
    expect(parseConfidencePct(undefined)).toBeNull()
    expect(parseConfidencePct('')).toBeNull()
    expect(parseConfidencePct('   ')).toBeNull()
    expect(parseConfidencePct('N/A')).toBeNull()
    expect(parseConfidencePct('-')).toBeNull()
  })

  it('rejects boolean (closes Phase 4A pre-existing trap)', () => {
    expect(parseConfidencePct(true)).toBeNull()
    expect(parseConfidencePct(false)).toBeNull()
  })

  it('rejects arrays (Qwen R1 F-1: pre-R2 returned 0 via Number([]))', () => {
    expect(parseConfidencePct([])).toBeNull()
    expect(parseNullablePercent([])).toBeNull()
    expect(parseNullablePercent([85])).toBeNull()
  })

  it('rejects garbage and double-% strings', () => {
    expect(parseConfidencePct('85%%')).toBeNull()
    expect(parseConfidencePct('hello')).toBeNull()
    expect(parseConfidencePct('Infinity')).toBeNull()
    expect(parseConfidencePct('NaN')).toBeNull()
  })

  it('rejects plain objects', () => {
    expect(parseConfidencePct({})).toBeNull()
    expect(parseConfidencePct({ value: 85 })).toBeNull()
  })
})

describe('dailyRitualHelpers · formatRitualDateShort', () => {
  it('formats YYYY/MM/DD to M/D', () => {
    expect(formatRitualDateShort('2026/04/28')).toBe('4/28')
    expect(formatRitualDateShort('2026/4/8')).toBe('4/8')
    expect(formatRitualDateShort('2026-12-31')).toBe('12/31')
    expect(formatRitualDateShort('2026/01/01')).toBe('1/1')
  })

  it('strips ISO time suffix (Qwen R1 F-3 fix)', () => {
    expect(formatRitualDateShort('2026-04-28T16:00:00Z')).toBe('4/28')
    expect(formatRitualDateShort('2026/04/28T12:00:00')).toBe('4/28')
  })

  it('returns empty string for null/undefined/empty', () => {
    expect(formatRitualDateShort(null)).toBe('')
    expect(formatRitualDateShort(undefined)).toBe('')
    expect(formatRitualDateShort('')).toBe('')
    expect(formatRitualDateShort('   ')).toBe('')
  })
})

describe('dailyRitualHelpers · buildRitualStatusStamp', () => {
  it('builds state-prefixed pill text', () => {
    expect(buildRitualStatusStamp('waiting', '4/28 13:42')).toBe('WAITING · 4/28 13:42')
    expect(buildRitualStatusStamp('partial', '4/28 13:42')).toBe('PARTIAL · 4/28 13:42')
    expect(buildRitualStatusStamp('ready', '4/28 13:42')).toBe('READY · 4/28 13:42')
  })

  it('uses dash for empty stamp', () => {
    expect(buildRitualStatusStamp('waiting', '')).toBe('WAITING · —')
    expect(buildRitualStatusStamp('partial', null)).toBe('PARTIAL · —')
  })

  it('uppercases unknown states as fallback', () => {
    // @ts-expect-error — exercise fallback path
    expect(buildRitualStatusStamp('unknown', '1/1')).toBe('UNKNOWN · 1/1')
  })
})

describe('dailyRitualHelpers · re-exported toNullableNumber', () => {
  it('rejects booleans + preserves real zero', () => {
    expect(toNullableNumber(true)).toBeNull()
    expect(toNullableNumber(0)).toBe(0)
    expect(toNullableNumber('0')).toBe(0)
  })
})
