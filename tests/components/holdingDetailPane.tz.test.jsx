import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  formatDateLabel,
  formatDrawerMetaDateLabel,
} from '../../src/components/holdings/HoldingDetailPane.jsx'

// The date-only UTC-midnight drift is INVISIBLE under UTC and Asia/Taipei (CI's default + this dev
// machine) — `new Date('2026-04-27')` is UTC midnight, whose getDate()/getDay() only roll back a day
// in a NEGATIVE-offset zone. So these teeth need America/New_York. We flip the zone with vi.stubEnv
// (NOT a module-level process.env.TZ, which leaks into other test files pooled in the same worker —
// e.g. the TZ-sensitive tradeWizard suite) and restore it after every test so nothing leaks.
describe('HoldingDetailPane date-only labels · TZ-safe gate (America/New_York)', () => {
  beforeEach(() => {
    vi.stubEnv('TZ', 'America/New_York')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  // GATE PRECONDITION — proves the NY zone is actually active. If a future Node/vitest change stops
  // honouring vi.stubEnv('TZ'), this fails LOUDLY instead of letting the teeth below silently pass on
  // buggy code (the drift is a no-op outside negative-offset zones).
  it('runs in America/New_York (without it the teeth below are toothless)', () => {
    expect(new Date('2026-04-27').getDate()).toBe(26) // UTC midnight → NY = 4/26
    expect(new Date('2026-04-27').getDay()).toBe(0) // Sunday in NY
  })

  it('renders the Taipei market calendar day, not a UTC-midnight rollback', () => {
    // 2026/04/27 is a Monday (週一). The old `new Date('2026-04-27')` is UTC midnight, which in NY
    // reads back as Sunday 4/26 (週日). The fix routes through parseFlexibleDate (local-component
    // constructor), so the day + weekday stay correct in every zone. Revert the fix → this fails here.
    expect(formatDateLabel('2026/04/27')).toBe('04/27 一')
    expect(formatDateLabel('2026-04-27')).toBe('04/27 一')
    expect(formatDrawerMetaDateLabel('2026/04/27')).toBe('2026.04.27')
    expect(formatDrawerMetaDateLabel('2026-04-27')).toBe('2026.04.27')
  })

  it('preserves the raw fallback for unparseable input', () => {
    expect(formatDateLabel('not-a-date')).toBe('not-a-date')
    expect(formatDateLabel('')).toBe('')
  })
})
