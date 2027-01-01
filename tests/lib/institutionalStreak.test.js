import { describe, expect, it } from 'vitest'
import { computeInstitutionalStreak } from '../../src/lib/institutionalStreak.js'

describe('lib/institutionalStreak', () => {
  it('counts consecutive net-buy days from newest backwards', () => {
    const result = computeInstitutionalStreak([
      { date: '2026-05-15', foreign: 10, trust: 5, dealer: -1 },
      { date: '2026-05-14', foreign: 8, trust: 2, dealer: -3 },
      { date: '2026-05-13', foreign: 1, trust: -1, dealer: -2 },
    ])

    expect(result).toMatchObject({
      foreignStreakDays: 3,
      trustStreakDays: 2,
      dealerStreakDays: -3,
      lastBuyDate: '2026-05-15',
    })
  })

  it('breaks streak at sign flip', () => {
    const result = computeInstitutionalStreak([
      { date: '2026-05-15', foreign: 10, trust: 2, dealer: 1 },
      { date: '2026-05-14', foreign: -8, trust: 1, dealer: 1 },
      { date: '2026-05-13', foreign: 3, trust: 1, dealer: 1 },
    ])

    expect(result.foreignStreakDays).toBe(1)
  })

  it('breaks streak at missing date (conservative)', () => {
    const result = computeInstitutionalStreak([
      { date: '2026-05-15', foreign: 10, trust: 2, dealer: 1 },
      { date: '2026-05-13', foreign: 8, trust: 1, dealer: 1 },
    ])

    expect(result.foreignStreakDays).toBe(1)
  })

  it('keeps a Friday to Monday streak continuous across a weekend', () => {
    const result = computeInstitutionalStreak([
      { date: '2026-05-18', foreign: 10, trust: 2, dealer: -1 },
      { date: '2026-05-15', foreign: 8, trust: 1, dealer: -3 },
      { date: '2026-05-14', foreign: 6, trust: -1, dealer: -5 },
    ])

    expect(result).toMatchObject({
      foreignStreakDays: 3,
      trustStreakDays: 2,
      dealerStreakDays: -3,
    })
  })

  it('keeps a streak continuous across the 2026 Lunar New Year market closure', () => {
    const result = computeInstitutionalStreak([
      { date: '2026-02-23', foreign: 10, trust: -2, dealer: 1 },
      { date: '2026-02-11', foreign: 8, trust: -1, dealer: 2 },
      { date: '2026-02-10', foreign: 6, trust: -3, dealer: -1 },
    ])

    expect(result.foreignStreakDays).toBe(3)
    expect(result.trustStreakDays).toBe(-3)
    expect(result.dealerStreakDays).toBe(2)
  })

  it('returns 0 streak when newest is neutral', () => {
    const result = computeInstitutionalStreak([
      { date: '2026-05-15', foreign: 0, trust: 0, dealer: 0 },
      { date: '2026-05-14', foreign: 8, trust: 1, dealer: 1 },
    ])

    expect(result).toMatchObject({
      foreignStreakDays: 0,
      trustStreakDays: 0,
      dealerStreakDays: 0,
    })
  })

  // Audit Phase 2A R2 (Codex P1 #4) + PD-103 M3 — booleans collapse to null
  // (missing/unreadable), so the streak is null (unknown) rather than a fake buy streak or 0.
  it('rejects boolean true rows as fake institutional flow (returns null, not 0 or buy streak)', () => {
    const result = computeInstitutionalStreak([
      { date: '2026-05-15', foreign: true, trust: true, dealer: true },
      { date: '2026-05-14', foreign: true, trust: true, dealer: true },
    ])

    expect(result).toMatchObject({
      foreignStreakDays: null,
      trustStreakDays: null,
      dealerStreakDays: null,
      lastBuyDate: null,
    })
  })

  it('rejects boolean false rows (returns null, not 0)', () => {
    const result = computeInstitutionalStreak([
      { date: '2026-05-15', foreign: false, trust: false, dealer: false },
      { date: '2026-05-14', foreign: false, trust: false, dealer: false },
    ])
    expect(result.foreignStreakDays).toBeNull()
    expect(result.trustStreakDays).toBeNull()
    expect(result.dealerStreakDays).toBeNull()
  })

  it('still handles real 0 (no transaction day) as neutral (0), not as missing (null)', () => {
    const result = computeInstitutionalStreak([
      { date: '2026-05-15', foreign: 0, trust: 0, dealer: 0 },
      { date: '2026-05-14', foreign: 100, trust: 50, dealer: 25 },
    ])
    expect(result.foreignStreakDays).toBe(0)
    expect(result.trustStreakDays).toBe(0)
    expect(result.dealerStreakDays).toBe(0)
  })

  it('M3: returns null when latest actor value is missing/null/empty/dash, parses "1,080", and stops mid-streak at null', () => {
    for (const [label, latestRow] of [
      ['missing key', { date: '2026-05-15', trust: '1,080', dealer: 0 }],
      ['null', { date: '2026-05-15', foreign: null, trust: '1,080', dealer: 0 }],
      ['empty string', { date: '2026-05-15', foreign: '', trust: '1,080', dealer: 0 }],
      ['em-dash', { date: '2026-05-15', foreign: '—', trust: '1,080', dealer: 0 }],
    ]) {
      const result = computeInstitutionalStreak([
        latestRow,
        { date: '2026-05-14', foreign: 100, trust: 500, dealer: 10 },
      ])
      expect(result.foreignStreakDays, label).toBeNull()
      expect(result.trustStreakDays, label).toBe(2)
      expect(result.dealerStreakDays, label).toBe(0)
    }

    // Encountering null while counting backwards stops at the gap and keeps the leading count.
    const stoppedAtNull = computeInstitutionalStreak([
      { date: '2026-05-15', foreign: 100, trust: -50, dealer: 10 },
      { date: '2026-05-14', foreign: 80, trust: null, dealer: 20 },
      { date: '2026-05-13', foreign: null, trust: -30, dealer: 30 },
      { date: '2026-05-12', foreign: 50, trust: -20, dealer: 40 },
    ])
    expect(stoppedAtNull.foreignStreakDays).toBe(2)
    expect(stoppedAtNull.trustStreakDays).toBe(-1)
    expect(stoppedAtNull.dealerStreakDays).toBe(4)
  })
})
