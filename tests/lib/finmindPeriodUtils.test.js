// @ts-check
import { describe, expect, it } from 'vitest'

import { mapFinMindToFundamentals } from '../../src/lib/dataAdapters/finmindFundamentalsMapper.js'
import { normalizeFinancialStatementRows } from '../../src/lib/finmindPeriodUtils.js'

function monthlyRevenueRows(startMonth, endMonth) {
  return Array.from({ length: endMonth - startMonth + 1 }, (_, index) => ({
    revenueYear: 2025,
    revenueMonth: startMonth + index,
    revenue: 100_000,
  }))
}

function findQuarter(rows, quarter) {
  return rows.find((row) => row.quarter === quarter)
}

describe('normalizeFinancialStatementRows cumulative decumulation', () => {
  it('keeps explicit missing Revenue/EPS nullable instead of fabricating financial zeroes', () => {
    const rows = normalizeFinancialStatementRows(
      [{ date: '2025-03-31', Revenue: null, EPS: null }],
      []
    )

    expect(findQuarter(rows, '2025Q1')).toMatchObject({
      Revenue: null,
      EPS: null,
      monthlyRevenueQuarterSum: null,
      statementPeriodMode: 'reported-unverified',
    })
    expect(findQuarter(rows, '2025Q1')).not.toHaveProperty('reportedRevenue')
    expect(findQuarter(rows, '2025Q1')).not.toHaveProperty('reportedEPS')

    const mapped = mapFinMindToFundamentals(
      {
        financials: rows,
        revenue: [{ revenueYear: 2025, revenueMonth: 1, revenue: 100, revenueYoY: 5 }],
      },
      { code: '2330', now: new Date('2026-01-01T00:00:00.000Z') }
    )
    expect(mapped?.entry).toMatchObject({ revenueMonth: '2025-01', revenueYoY: 5, eps: null })
  })

  it('excludes a missing monthly revenue value from quarter sums while preserving real zeroes', () => {
    const rows = normalizeFinancialStatementRows(
      [{ date: '2025-03-31', Revenue: 0, EPS: 0 }],
      [{ revenueYear: 2025, revenueMonth: 1, revenue: null }]
    )

    expect(findQuarter(rows, '2025Q1')).toMatchObject({
      Revenue: 0,
      EPS: 0,
      reportedRevenue: 0,
      reportedEPS: 0,
      monthlyRevenueQuarterSum: null,
      statementPeriodMode: 'reported-unverified',
    })

    const mapped = mapFinMindToFundamentals(
      {
        financials: rows,
        revenue: [{ revenueYear: 2025, revenueMonth: 1, revenue: 0, revenueYoY: 0 }],
      },
      { code: '2330', now: new Date('2026-01-01T00:00:00.000Z') }
    )
    expect(mapped?.entry).toMatchObject({ revenueMonth: '2025-01', revenueYoY: 0, eps: 0 })
  })

  it('preserves numeric-string statement revenue when no monthly replacement is available', () => {
    const rows = normalizeFinancialStatementRows(
      [{ date: '2025-03-31', Revenue: '300000', EPS: '1.5' }],
      []
    )

    expect(findQuarter(rows, '2025Q1')).toMatchObject({
      Revenue: 300_000,
      EPS: 1.5,
      reportedRevenue: 300_000,
      reportedEPS: 1.5,
      monthlyRevenueQuarterSum: null,
    })
  })

  it('derives Q3 only when the complete Q1-Q2 standalone chain is available', () => {
    const rows = normalizeFinancialStatementRows(
      [
        { date: '2025-03-31', Revenue: 300_000, EPS: 2 },
        { date: '2025-06-30', Revenue: 300_000, EPS: 5 },
        { date: '2025-09-30', Revenue: 900_000, EPS: 9 },
      ],
      monthlyRevenueRows(1, 9)
    )

    expect(findQuarter(rows, '2025Q3')).toMatchObject({
      statementPeriodMode: 'ytd-cumulative-derived',
      reportedEPS: 9,
      EPS: 2,
      statementWarnings: [],
    })
  })

  it('returns null with provenance when Q3 cumulative EPS is missing Q2 standalone', () => {
    const rows = normalizeFinancialStatementRows(
      [
        { date: '2025-03-31', Revenue: 300_000, EPS: 2 },
        { date: '2025-09-30', Revenue: 900_000, EPS: 9 },
      ],
      monthlyRevenueRows(1, 9)
    )

    expect(findQuarter(rows, '2025Q3')).toMatchObject({
      statementPeriodMode: 'ytd-cumulative-derived',
      reportedEPS: 9,
      EPS: null,
      statementWarnings: ['missing-prior-standalone'],
    })
  })

  it('returns null with provenance when Q3 cumulative EPS has no prior standalone quarters', () => {
    const rows = normalizeFinancialStatementRows(
      [{ date: '2025-09-30', Revenue: 900_000, EPS: 9 }],
      monthlyRevenueRows(1, 9)
    )

    expect(findQuarter(rows, '2025Q3')).toMatchObject({
      statementPeriodMode: 'ytd-cumulative-derived',
      reportedEPS: 9,
      EPS: null,
      statementWarnings: ['missing-prior-standalone'],
    })
  })

  it('returns null with provenance when Q4 H2 cumulative EPS is missing Q3 standalone', () => {
    const rows = normalizeFinancialStatementRows(
      [{ date: '2025-12-31', Revenue: 600_000, EPS: 9 }],
      monthlyRevenueRows(7, 12)
    )

    expect(findQuarter(rows, '2025Q4')).toMatchObject({
      statementPeriodMode: 'h2-cumulative-derived',
      reportedEPS: 9,
      EPS: null,
      statementWarnings: ['missing-prior-standalone'],
    })
  })

  it('does not collapse an unverified Q3 null to zero when deriving Q4 H2 EPS', () => {
    const rows = normalizeFinancialStatementRows(
      [
        { date: '2025-09-30', Revenue: 900_000, EPS: 9 },
        { date: '2025-12-31', Revenue: 600_000, EPS: 10 },
      ],
      monthlyRevenueRows(1, 12)
    )

    expect(findQuarter(rows, '2025Q3')).toMatchObject({
      EPS: null,
      statementWarnings: ['missing-prior-standalone'],
    })
    expect(findQuarter(rows, '2025Q4')).toMatchObject({
      statementPeriodMode: 'h2-cumulative-derived',
      reportedEPS: 10,
      EPS: null,
      statementWarnings: ['missing-prior-standalone'],
    })
  })

  // QA F1 (Qwen §3 G1): a full Q1-Q4 cumulative chain decumulates every quarter, pinning the
  // complete-chain path with more than one sample so a silent reversion to partial-sum is caught.
  it('decumulates a complete Q1-Q4 cumulative EPS chain quarter by quarter', () => {
    const rows = normalizeFinancialStatementRows(
      [
        { date: '2025-03-31', Revenue: 300_000, EPS: 2 }, // Q1 standalone 2
        { date: '2025-06-30', Revenue: 600_000, EPS: 5 }, // 6M cumulative → Q2 = 5-2 = 3
        { date: '2025-09-30', Revenue: 900_000, EPS: 9 }, // 9M cumulative → Q3 = 9-(2+3) = 4
        { date: '2025-12-31', Revenue: 1_200_000, EPS: 12 }, // 12M cumulative → Q4 = 12-(2+3+4) = 3
      ],
      monthlyRevenueRows(1, 12)
    )

    expect(
      ['2025Q1', '2025Q2', '2025Q3', '2025Q4'].map((quarter) => findQuarter(rows, quarter)?.EPS)
    ).toEqual([2, 3, 4, 3])
    expect(findQuarter(rows, '2025Q4')).toMatchObject({
      statementPeriodMode: 'ytd-cumulative-derived',
      reportedEPS: 12,
      EPS: 3,
      statementWarnings: [],
    })
  })

  // QA F2 (Qwen §3 G2): a legitimate breakeven prior quarter (EPS 0) must count as present data,
  // NOT as a missing link — the chain stays complete and later quarters decumulate normally.
  it('treats a breakeven (EPS 0) prior quarter as present, keeping the chain complete', () => {
    const rows = normalizeFinancialStatementRows(
      [
        { date: '2025-03-31', Revenue: 300_000, EPS: 0 }, // Q1 breakeven, real 0
        { date: '2025-06-30', Revenue: 600_000, EPS: 5 }, // 6M → Q2 = 5-0 = 5
        { date: '2025-09-30', Revenue: 900_000, EPS: 12 }, // 9M → Q3 = 12-(0+5) = 7
      ],
      monthlyRevenueRows(1, 9)
    )

    expect(findQuarter(rows, '2025Q1')).toMatchObject({ EPS: 0, statementWarnings: [] })
    expect(findQuarter(rows, '2025Q3')).toMatchObject({
      EPS: 7,
      statementWarnings: [],
    })
  })

  // QA F3 (Qwen §3 G3): when a cumulative-mode row's EPS already looks standalone (raw ≈ prior sum),
  // the eps-appears-standalone heuristic must return the raw value + warning, NOT decumulate to ~0.
  it('keeps eps-appears-standalone rows raw instead of decumulating to zero', () => {
    const rows = normalizeFinancialStatementRows(
      [
        { date: '2025-03-31', Revenue: 300_000, EPS: 2 }, // Q1 standalone 2
        { date: '2025-06-30', Revenue: 600_000, EPS: 3 }, // 6M → Q2 = 1, prior sum through Q2 = 3
        { date: '2025-09-30', Revenue: 900_000, EPS: 3 }, // 9M raw 3 ≈ prior sum 3 → appears standalone
      ],
      monthlyRevenueRows(1, 9)
    )

    expect(findQuarter(rows, '2025Q3')).toMatchObject({
      statementPeriodMode: 'ytd-cumulative-derived',
      reportedEPS: 3,
      EPS: 3,
      statementWarnings: ['eps-appears-standalone'],
    })
  })
})
