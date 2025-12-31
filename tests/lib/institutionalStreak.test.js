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

  // Audit Phase 2A R2 (Codex P1 #4) — `Number(true) === 1` previously
  // turned boolean rows into fake consecutive-buy streaks. The migration
  // to `toNullableNumber` makes booleans collapse to null → signOf
  // returns 0 → streak terminates.
  it('rejects boolean true rows as fake institutional flow', () => {
    const result = computeInstitutionalStreak([
      { date: '2026-05-15', foreign: true, trust: true, dealer: true },
      { date: '2026-05-14', foreign: true, trust: true, dealer: true },
    ])

    expect(result).toMatchObject({
      foreignStreakDays: 0,
      trustStreakDays: 0,
      dealerStreakDays: 0,
      lastBuyDate: null,
    })
  })

  it('rejects boolean false rows', () => {
    const result = computeInstitutionalStreak([
      { date: '2026-05-15', foreign: false, trust: false, dealer: false },
      { date: '2026-05-14', foreign: false, trust: false, dealer: false },
    ])
    expect(result.foreignStreakDays).toBe(0)
  })

  it('still handles real 0 (no transaction day) as neutral, not as missing', () => {
    const result = computeInstitutionalStreak([
      { date: '2026-05-15', foreign: 0, trust: 0, dealer: 0 },
      { date: '2026-05-14', foreign: 100, trust: 50, dealer: 25 },
    ])
    expect(result.foreignStreakDays).toBe(0)
  })
})
