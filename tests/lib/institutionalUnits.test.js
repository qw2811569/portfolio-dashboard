import { describe, expect, it } from 'vitest'
import {
  institutionalRowNetShares,
  sharesToLots,
  sumInstitutionalLots,
} from '../../src/lib/institutionalUnits.js'

describe('institutionalUnits', () => {
  it('converts raw institutional shares to integer lots', () => {
    expect(sharesToLots(6_824_000)).toBe(6824)
    expect(sharesToLots(-1_234_500)).toBe(-1234)
    expect(sharesToLots(null)).toBeNull()
  })

  it('sums FinMind/T86 actor rows in shares before converting to lots', () => {
    const rows = [
      { foreign: 6_824_000, investmentTrust: 120_000, dealer: -44_000 },
      { foreign: -300_000, trust: 80_000, dealer: 20_000 },
    ]

    expect(institutionalRowNetShares(rows[0])).toBe(6_900_000)
    expect(sumInstitutionalLots(rows, 'foreign')).toBe(6524)
    expect(sumInstitutionalLots(rows, 'investment')).toBe(200)
    expect(sumInstitutionalLots(rows, 'dealer')).toBe(-24)
    expect(sumInstitutionalLots(rows, 'total')).toBe(6700)
  })

  it('rejects booleans/nulls without fabricating +1 or +0 shares', () => {
    const rows = [
      { foreign: true, investment: null, dealer: undefined },
      { foreign: false, investment: true, dealer: null },
    ]

    expect(institutionalRowNetShares(rows[0])).toBeNull()
    expect(sumInstitutionalLots(rows, 'foreign')).toBeNull()
  })

  it('contract: helper expects WIDE rows; a long-format {name,buy,sell} row returns null (→ honest NA downstream, never a crash)', () => {
    // Codex 股張 adversarial R1 #1: the live institutional rows are wide (pivoted from
    // /api/finmind, read as row.foreign / row.investment). Raw long-format rows
    // ({name:'Foreign_Dealer_Self', buy, sell}) are NOT this helper's contract — they
    // resolve to null, and the callers (fixed in #2) render that as NA, not a fake number.
    const longRows = [
      { date: '2026-06-18', name: 'Foreign_Dealer_Self', buy: 3200, sell: 1200 },
      { date: '2026-06-18', name: '外資自營商', buy: 5000, sell: 1000 },
    ]
    expect(institutionalRowNetShares(longRows[0])).toBeNull()
    expect(sumInstitutionalLots(longRows, 'foreign')).toBeNull()
    expect(sumInstitutionalLots(longRows, 'total')).toBeNull()
  })
})
