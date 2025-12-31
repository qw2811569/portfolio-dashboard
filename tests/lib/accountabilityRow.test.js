// Phase 4A R2 — direct unit tests for shared accountability row
// normalizers. Codex R1 Coverage (5.5/10) + P1 regression on PARTIAL
// `title` fallback + WAITING-style precedence overwriting `result`.

import { describe, expect, it } from 'vitest'
import {
  normalizePartialAccountabilityRow,
  normalizeWaitingAccountabilityRow,
  resolveAccountabilityHit,
  summarizeAccountability,
} from '../../src/lib/accountabilityRow.js'

describe('accountabilityRow · resolveAccountabilityHit', () => {
  it('returns true for boolean true on correct/hit/isHit', () => {
    expect(resolveAccountabilityHit({ correct: true })).toBe(true)
    expect(resolveAccountabilityHit({ hit: true })).toBe(true)
    expect(resolveAccountabilityHit({ isHit: true })).toBe(true)
  })

  it('returns false for boolean false on correct/hit/isHit', () => {
    expect(resolveAccountabilityHit({ correct: false })).toBe(false)
    expect(resolveAccountabilityHit({ hit: false })).toBe(false)
    expect(resolveAccountabilityHit({ isHit: false })).toBe(false)
  })

  it('reads check_or_x / check / mark glyphs (Phase 4A unifies all 3 fields)', () => {
    expect(resolveAccountabilityHit({ check_or_x: '✓' })).toBe(true)
    expect(resolveAccountabilityHit({ check: '✓' })).toBe(true)
    expect(resolveAccountabilityHit({ mark: '✓' })).toBe(true)
    expect(resolveAccountabilityHit({ mark: '✗' })).toBe(false)
  })

  it('priority: boolean true beats conflicting glyph', () => {
    expect(resolveAccountabilityHit({ hit: true, check: '✗' })).toBe(true)
  })

  // Phase 4A R4 (Codex R3 conflict-policy fix) — `correct` is the
  // canonical AI-emitted signal. Pre-R4 alias-true overrode
  // canonical-false (real bug: `{ correct: false, hit: true }` scored
  // as a hit).
  it('canonical priority: `correct` outranks alias fields', () => {
    expect(resolveAccountabilityHit({ correct: false, hit: true })).toBe(false)
    expect(resolveAccountabilityHit({ correct: false, isHit: true })).toBe(false)
    expect(resolveAccountabilityHit({ correct: false, mark: '✓' })).toBe(false)
    expect(resolveAccountabilityHit({ correct: true, hit: false })).toBe(true)
    expect(resolveAccountabilityHit({ correct: true, mark: '✗' })).toBe(true)
  })

  it('falls through to aliases when `correct` is null/undefined', () => {
    expect(resolveAccountabilityHit({ correct: null, hit: true })).toBe(true)
    expect(resolveAccountabilityHit({ correct: undefined, mark: '✓' })).toBe(true)
    expect(resolveAccountabilityHit({ hit: true })).toBe(true)
  })

  it('returns null for unknown / empty / non-object', () => {
    expect(resolveAccountabilityHit({})).toBeNull()
    expect(resolveAccountabilityHit({ mark: '○' })).toBeNull()
    expect(resolveAccountabilityHit(null)).toBeNull()
    expect(resolveAccountabilityHit('hello')).toBeNull()
    expect(resolveAccountabilityHit({ correct: 'true' })).toBeNull() // string is NOT boolean
  })
})

describe('accountabilityRow · normalizeWaitingAccountabilityRow', () => {
  it('builds full row from canonical fields', () => {
    const row = normalizeWaitingAccountabilityRow({
      date: '2026/04/28',
      code: '2330',
      name: '台積電',
      judgment: '順風 · 主升段未走完',
      today_outcome: '收 1,045',
      today_pct: 3.2,
      correct: true,
    })
    expect(row).toEqual({
      date: '4/28',
      code: '2330',
      name: '台積電',
      judgment: '順風 · 主升段未走完',
      outcome: '收 1,045',
      pct: '+3.20%',
      hit: true,
    })
  })

  it('falls back to dashes + state-aware empty outcome', () => {
    expect(normalizeWaitingAccountabilityRow({})).toEqual({
      date: '—',
      code: '—',
      name: '—',
      judgment: '尚無判斷文字',
      outcome: '沒有結果文字',
      pct: '—',
      hit: null,
    })
  })

  it('parses pct strings (Codex R1 P1 fix)', () => {
    expect(normalizeWaitingAccountabilityRow({ today_pct: '5.4%' }).pct).toBe('+5.40%')
    expect(normalizeWaitingAccountabilityRow({ today_pct: '+1.2%' }).pct).toBe('+1.20%')
    expect(normalizeWaitingAccountabilityRow({ today_pct: '-0.45%' }).pct).toBe('-0.45%')
  })

  it('rejects malformed pct values to "—" (Codex R2 P1 array-bypass fix)', () => {
    // Pre-R3 formatPct fell back to toNullableNumber after
    // parseNullablePercent rejected — Number([]) === 0 and Number([85]) === 85
    // silently fabricated displayed percentages.
    expect(normalizeWaitingAccountabilityRow({ today_pct: [] }).pct).toBe('—')
    expect(normalizeWaitingAccountabilityRow({ today_pct: [85] }).pct).toBe('—')
    expect(normalizeWaitingAccountabilityRow({ today_pct: true }).pct).toBe('—')
    expect(normalizeWaitingAccountabilityRow({ today_pct: '5.4％' }).pct).toBe('—') // full-width
    expect(normalizeWaitingAccountabilityRow({ today_pct: 'N/A' }).pct).toBe('—')
  })

  it('WAITING precedence: today_outcome > outcome > result', () => {
    const row = normalizeWaitingAccountabilityRow({
      today_outcome: '今日噴 5%',
      result: '週結算',
    })
    expect(row.outcome).toBe('今日噴 5%')
  })

  it('reads stockCode/ticker/symbol aliases for code', () => {
    expect(normalizeWaitingAccountabilityRow({ stockCode: '2330' }).code).toBe('2330')
    expect(normalizeWaitingAccountabilityRow({ ticker: '2330' }).code).toBe('2330')
    expect(normalizeWaitingAccountabilityRow({ symbol: '2330' }).code).toBe('2330')
  })
})

describe('accountabilityRow · normalizePartialAccountabilityRow', () => {
  it('builds row with PARTIAL field precedence (result > today_outcome)', () => {
    const row = normalizePartialAccountabilityRow({
      date: '2026/04/28',
      judgment: '熱風險 · 不建議追價',
      result: '週結算結果',
      today_outcome: '今日盤中暫態',
      correct: false,
    })
    // Codex R1 P1 regression: pre-R2 PARTIAL.result was overwritten by today_outcome
    expect(row.result).toBe('週結算結果')
    expect(row).toEqual({
      date: '4/28',
      judgment: '熱風險 · 不建議追價',
      result: '週結算結果',
      hit: false,
    })
  })

  it('judgment falls back to summary || title (Codex R1 P1 fix)', () => {
    // Pre-R2: title was consumed by `name` field, leaving judgment empty.
    expect(
      normalizePartialAccountabilityRow({ title: '熱風險 · 不建議追價', result: '仍噴 5.4%' })
        .judgment
    ).toBe('熱風險 · 不建議追價')
    expect(
      normalizePartialAccountabilityRow({ summary: '逆風 · 留意停損', result: '跌破季線' }).judgment
    ).toBe('逆風 · 留意停損')
  })

  it('falls back to state-aware empty copy', () => {
    expect(normalizePartialAccountabilityRow({})).toEqual({
      date: '—',
      judgment: '尚無判斷文字',
      result: '沒有結果文字',
      hit: null,
    })
  })

  it('uses mark field for hit (was PARTIAL-only pre-R2, now unified)', () => {
    expect(normalizePartialAccountabilityRow({ mark: '✓' }).hit).toBe(true)
    expect(normalizePartialAccountabilityRow({ mark: '✗' }).hit).toBe(false)
  })
})

describe('accountabilityRow · summarizeAccountability', () => {
  it('counts hits/misses, excludes unscored from total', () => {
    expect(
      summarizeAccountability([
        { correct: true },
        { correct: false },
        { correct: true },
        { mark: '✓' }, // counted thanks to unified resolver
        {}, // unscored → excluded
        null, // garbage → excluded
      ])
    ).toEqual({ hits: 3, misses: 1, total: 4 })
  })

  it('returns zeros for empty / non-array', () => {
    expect(summarizeAccountability([])).toEqual({ hits: 0, misses: 0, total: 0 })
    expect(summarizeAccountability(null)).toEqual({ hits: 0, misses: 0, total: 0 })
  })
})
