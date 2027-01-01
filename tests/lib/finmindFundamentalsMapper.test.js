import { describe, expect, it } from 'vitest'
import {
  mapFinMindToFundamentals,
  normalizeBalanceSheetRow,
  normalizeCashFlowRow,
} from '../../src/lib/dataAdapters/finmindFundamentalsMapper.js'
import { normalizeFundamentalsEntry } from '../../src/lib/dossierUtils.js'

const FIXED_NOW = new Date('2026-04-12T10:00:00.000Z')

function buildFullFixture() {
  return {
    revenue: [
      {
        date: '2026-03-01',
        announcedAt: '2026-04-01',
        revenueMonth: 3,
        revenueYear: 2026,
        revenue: 1000000,
        revenueYoY: 12.5,
        revenueMoM: -2.3,
      },
    ],
    financials: [
      {
        date: '2025-12-31',
        statementPeriodMode: 'standalone-monthly-verified',
        EPS: 8.25,
        Revenue: 850000,
        GrossProfit: 450000,
        NetIncome: 200000,
      },
    ],
    balanceSheet: [
      {
        date: '2025-12-31',
        Equity: 1500000,
      },
    ],
  }
}

function buildRevenueOnlyFixture() {
  return {
    revenue: [
      {
        date: '2026-03-01',
        announcedAt: '2026-04-01',
        revenueMonth: 3,
        revenueYear: 2026,
        revenue: 1000000,
        revenueYoY: 12.5,
        revenueMoM: -2.3,
      },
    ],
    financials: [],
    balanceSheet: [],
  }
}

function buildFinancialsOnlyFixture() {
  return {
    revenue: [],
    financials: [
      {
        date: '2025-12-31',
        EPS: 8.25,
        Revenue: 850000,
        GrossProfit: 450000,
      },
    ],
    balanceSheet: [],
  }
}

describe('lib/dataAdapters/finmindFundamentalsMapper', () => {
  it('does not fabricate a revenue period from array-valued year/month fields', () => {
    expect(
      mapFinMindToFundamentals(
        {
          revenue: [
            {
              revenueYear: [2026],
              revenueMonth: [5],
              revenueYoY: 1,
              revenueMoM: 0,
            },
          ],
        },
        { code: '2330', now: FIXED_NOW }
      )
    ).toBeNull()
  })

  describe('BS/CF canonical normalization', () => {
    it('normalizes raw FinMind balanceSheet PascalCase to camelCase', () => {
      const result = normalizeBalanceSheetRow({
        date: '2026-03-31',
        TotalAssets: 8660949685000,
        Liabilities: 2728560764000,
        Equity: 5932388921000,
        Liabilities_per: 31.5,
        Equity_per: 68.5,
      })

      expect(result.totalAssets).toBe(8660949685000)
      expect(result.totalLiabilities).toBe(2728560764000)
      expect(result.shareholderEquity).toBe(5932388921000)
      expect(result.debtRatio).toBe(31.5)
      expect(result.equityRatio).toBe(68.5)
      expect(result.quarter).toBe('2026Q1')
      expect(result.partial).toBe(false)
      expect(result.missingFields).toEqual([])
    })

    it('marks balance sheet rows partial when canonical display fields are missing', () => {
      const result = normalizeBalanceSheetRow({
        date: '2026-03-31',
        Equity: 5932388921000,
      })

      expect(result.shareholderEquity).toBe(5932388921000)
      expect(result.partial).toBe(true)
      expect(result.missingFields).toEqual([
        'totalAssets',
        'totalLiabilities',
        'debtRatio',
        'equityRatio',
      ])
    })

    it('normalizes Equity_per-only balance sheet row into canonical equityRatio', () => {
      const result = normalizeBalanceSheetRow({
        date: '2026-03-31',
        Equity_per: 68.5,
      })

      expect(result.equityRatio).toBe(68.5)
      expect(result.partial).toBe(true)
      expect(result.missingFields).toEqual([
        'totalAssets',
        'totalLiabilities',
        'shareholderEquity',
        'debtRatio',
      ])
    })

    it('normalizes raw FinMind cashFlow long-name keys', () => {
      const result = normalizeCashFlowRow({
        date: '2026-03-31',
        NetCashInflowFromOperatingActivities: 698976265000,
        CashProvidedByInvestingActivities: -356853756000,
        CashFlowsProvidedFromFinancingActivities: -119910612000,
        CashBalancesEndOfPeriod: 1_500_000_000_000,
      })

      expect(result.operatingCF).toBe(698976265000)
      expect(result.investingCF).toBe(-356853756000)
      expect(result.financingCF).toBe(-119910612000)
      expect(result.cashEndOfPeriod).toBe(1_500_000_000_000)
      expect(result.quarter).toBe('2026Q1')
      expect(result.partial).toBe(false)
      expect(result.missingFields).toEqual([])
    })

    it('marks cash flow rows partial when canonical display fields are missing', () => {
      const result = normalizeCashFlowRow({
        date: '2026-03-31',
        NetCashInflowFromOperatingActivities: 698976265000,
      })

      expect(result.operatingCF).toBe(698976265000)
      expect(result.partial).toBe(true)
      expect(result.missingFields).toEqual(['investingCF', 'financingCF', 'cashEndOfPeriod'])
    })
  })

  describe('mapFinMindToFundamentals — full coverage (fresh)', () => {
    it('maps full FinMind response to a fresh fundamentals entry', () => {
      const result = mapFinMindToFundamentals(buildFullFixture(), {
        code: '2330',
        now: FIXED_NOW,
      })

      expect(result).not.toBeNull()
      expect(result.completeness).toBe('fresh')

      const { entry } = result
      expect(entry.code).toBe('2330')
      expect(entry.revenueMonth).toBe('2026-03')
      expect(entry.revenueYoY).toBe(12.5)
      expect(entry.revenueMoM).toBe(-2.3)
      expect(entry.quarter).toBe('2025Q4')
      expect(entry.eps).toBe(8.25)
      // grossMargin = (450000 / 850000) * 100 ≈ 52.94, rounded to one decimal
      expect(entry.grossMargin).toBeCloseTo(52.9, 1)
      // roe = (200000 / 1500000) * 100 ≈ 13.33, rounded to one decimal
      expect(entry.roe).toBeCloseTo(13.3, 1)
      expect(entry.source).toBe('finmind')
      expect(entry.updatedAt).toBe(FIXED_NOW.toISOString())
      expect(entry.note).toContain('revenueAnnouncedAt=2026-04-01')
      expect(entry.note).toContain(
        'statementPeriod=2025Q4 standalone verified from monthly revenue'
      )
    })

    it('produces an entry that round-trips through normalizeFundamentalsEntry', () => {
      const result = mapFinMindToFundamentals(buildFullFixture(), {
        code: '2330',
        now: FIXED_NOW,
      })
      const normalized = normalizeFundamentalsEntry(result.entry)
      expect(normalized).not.toBeNull()
      expect(normalized.code).toBe('2330')
      expect(normalized.revenueMonth).toBe('2026-03')
      expect(normalized.revenueYoY).toBe(12.5)
      expect(normalized.eps).toBe(8.25)
      expect(normalized.source).toBe('finmind')
    })

    it('computes ROE from latest quarter equity denominator and exposes quarterly aliases', () => {
      const result = mapFinMindToFundamentals(
        {
          revenue: [],
          financials: [
            {
              date: '2026-03-31',
              quarter: '2026Q1',
              EPS: 2.5,
              Revenue: 1000,
              GrossProfit: 500,
              NetIncome: 87,
            },
          ],
          balanceSheet: [
            {
              date: '2026-03-31',
              TotalAssets: 2000,
              Liabilities: 1000,
              Equity: 1000,
            },
          ],
          cashFlow: [
            {
              date: '2026-03-31',
              NetCashInflowFromOperatingActivities: 300,
            },
          ],
        },
        { code: '8227', now: FIXED_NOW }
      )

      expect(result.latestQuarter).toBe('2026Q1')
      expect(result.quarterlyEps).toBe(2.5)
      expect(result.quarterlyRoe).toBe(8.7)
      expect(result.entry.roe).toBe(8.7)
      expect(result.balanceSheet[0].shareholderEquity).toBe(1000)
      expect(result.cashFlow[0].operatingCF).toBe(300)
    })

    it('suppresses ROE and records period_mismatch provenance when latest financial and balance quarters diverge', () => {
      const result = mapFinMindToFundamentals(
        {
          revenue: [],
          financials: [
            {
              date: '2025-12-31',
              quarter: '2025Q4',
              EPS: 1.2,
              Revenue: 1000,
              GrossProfit: 500,
              NetIncome: 100,
            },
          ],
          balanceSheet: [
            {
              date: '2026-03-31',
              Equity: 1000,
            },
          ],
        },
        { code: '8227', now: FIXED_NOW }
      )

      expect(result.latestQuarter).toBe('2025Q4')
      expect(result.balanceSheet[0].quarter).toBe('2026Q1')
      expect(result.quarterlyRoe).toBeNull()
      expect(result.entry.roe).toBeNull()
      expect(result.provenance.roe).toMatchObject({
        suppressedReason: 'period_mismatch',
        finQuarter: '2025Q4',
        bsQuarter: '2026Q1',
      })
      expect(result.entry.note).toContain('roeSuppressed=period_mismatch')
    })

    it('marks ROE as missing_balance_sheet when financials are present but balanceSheet is empty', () => {
      const result = mapFinMindToFundamentals(
        {
          revenue: [],
          financials: [
            {
              NetIncome: 100,
              EPS: 1.2,
              quarter: '2026Q1',
              date: '2026-03-31',
            },
          ],
          balanceSheet: [],
          cashFlow: [],
        },
        { code: '8227', now: new Date('2026-06-07T00:00:00.000Z') }
      )

      expect(result.quarterlyRoe).toBeNull()
      expect(result.provenance.roe).toMatchObject({
        suppressedReason: 'missing_balance_sheet',
        finQuarter: '2026Q1',
      })
      expect(result.entry.note).toContain('roeSuppressed=missing_balance_sheet')
    })

    it.each([
      ['missing_net_income', { NetIncome: null, EPS: 1.2 }, { Equity: 1000 }],
      ['missing_equity', { NetIncome: 100, EPS: 1.2 }, { Equity: null }],
      ['nonpositive_equity', { NetIncome: 100, EPS: 1.2 }, { Equity: -500 }],
    ])('same-quarter ROE failure records %s provenance', (reason, fin, bs) => {
      const result = mapFinMindToFundamentals(
        {
          revenue: [],
          financials: [{ ...fin, quarter: '2026Q1', date: '2026-03-31' }],
          balanceSheet: [{ ...bs, quarter: '2026Q1', date: '2026-03-31' }],
          cashFlow: [],
        },
        { code: '2330', now: new Date('2026-06-07T00:00:00.000Z') }
      )

      expect(result.quarterlyRoe).toBeNull()
      expect(result.provenance.roe.suppressedReason).toBe(reason)
      expect(result.provenance.roe.finQuarter).toBe('2026Q1')
      expect(result.entry.note).toContain(`roeSuppressed=${reason}`)
    })

    it('keeps NetIncome=0 with positive equity as ROE=0 instead of suppressing it', () => {
      const result = mapFinMindToFundamentals(
        {
          revenue: [],
          financials: [{ NetIncome: 0, EPS: 0, quarter: '2026Q1', date: '2026-03-31' }],
          balanceSheet: [{ Equity: 1000, quarter: '2026Q1', date: '2026-03-31' }],
          cashFlow: [],
        },
        { code: '2330', now: new Date('2026-06-07T00:00:00.000Z') }
      )

      expect(result.quarterlyRoe).toBe(0)
      expect(result.provenance.roe).toBeFalsy()
      expect(result.entry.note).not.toContain('roeSuppressed=')
    })
  })

  describe('mapFinMindToFundamentals — partial coverage', () => {
    it('maps revenue-only response to a partial entry with null financials (Audit Phase 1 nullable contract)', () => {
      const result = mapFinMindToFundamentals(buildRevenueOnlyFixture(), {
        code: '2330',
        now: FIXED_NOW,
      })

      expect(result).not.toBeNull()
      expect(result.completeness).toBe('partial')

      const { entry } = result
      expect(entry.revenueMonth).toBe('2026-03')
      expect(entry.revenueYoY).toBe(12.5)
      expect(entry.quarter).toBe('')
      // Audit Phase 1 R1 — null preserved for missing financial metrics
      // so downstream consumers can distinguish "no data" from real 0.
      expect(entry.eps).toBeNull()
      expect(entry.grossMargin).toBeNull()
      expect(entry.roe).toBeNull()
    })

    it('maps financials-only response to a partial entry with null revenue fields (Audit Phase 1 nullable contract)', () => {
      const result = mapFinMindToFundamentals(buildFinancialsOnlyFixture(), {
        code: '2330',
        now: FIXED_NOW,
      })

      expect(result).not.toBeNull()
      expect(result.completeness).toBe('partial')

      const { entry } = result
      expect(entry.revenueMonth).toBe('')
      // Audit Phase 1 R1 — null preserved for missing revenueYoY.
      expect(entry.revenueYoY).toBeNull()
      expect(entry.quarter).toBe('2025Q4')
      expect(entry.eps).toBe(8.25)
      expect(entry.grossMargin).toBeCloseTo(52.9, 1)
    })

    it('picks the latest revenue row by owned month instead of input ordering', () => {
      const result = mapFinMindToFundamentals(
        {
          revenue: [
            {
              date: '2026-02-01',
              announcedAt: '2026-03-01',
              revenueMonth: 2,
              revenueYear: 2026,
              revenue: 900000,
              revenueYoY: -5,
              revenueMoM: -10,
            },
            {
              date: '2026-03-01',
              announcedAt: '2026-04-01',
              revenueMonth: 3,
              revenueYear: 2026,
              revenue: 1000000,
              revenueYoY: 12.5,
              revenueMoM: -2.3,
            },
          ],
          financials: [],
          balanceSheet: [],
        },
        { code: '2330', now: FIXED_NOW }
      )

      expect(result).not.toBeNull()
      expect(result.entry.revenueMonth).toBe('2026-03')
      expect(result.entry.revenueYoY).toBe(12.5)
      expect(result.entry.note).toContain('revenueAnnouncedAt=2026-04-01')
    })
  })

  describe('mapFinMindToFundamentals — empty or null', () => {
    it('returns null when raw is null', () => {
      expect(mapFinMindToFundamentals(null, { code: '2330' })).toBeNull()
    })

    it('returns null when all datasets are empty arrays', () => {
      expect(
        mapFinMindToFundamentals(
          { revenue: [], financials: [], balanceSheet: [] },
          { code: '2330' }
        )
      ).toBeNull()
    })

    it('returns null when required datasets are missing from the raw object', () => {
      expect(mapFinMindToFundamentals({}, { code: '2330' })).toBeNull()
    })
  })

  describe('mapFinMindToFundamentals — field defaults', () => {
    it('handles missing revenueYoY and revenueMoM as null (Audit Phase 1 nullable contract)', () => {
      const result = mapFinMindToFundamentals(
        {
          revenue: [
            {
              date: '2026-03-01',
              announcedAt: '2026-04-01',
              revenueMonth: 3,
              revenueYear: 2026,
              revenue: 1000000,
            },
          ],
          financials: [],
          balanceSheet: [],
        },
        { code: '2330', now: FIXED_NOW }
      )
      expect(result).not.toBeNull()
      // Audit Phase 1 R1 — null preserved instead of masking as 0.
      expect(result.entry.revenueYoY).toBeNull()
      expect(result.entry.revenueMoM).toBeNull()
    })

    it('returns null grossMargin when Revenue is zero (cannot compute) — Audit Phase 1 distinguishes from real 0%', () => {
      const result = mapFinMindToFundamentals(
        {
          revenue: [],
          financials: [{ date: '2025-12-31', EPS: 5, Revenue: 0, GrossProfit: 100 }],
          balanceSheet: [],
        },
        { code: '2330', now: FIXED_NOW }
      )
      expect(result).not.toBeNull()
      // Audit Phase 1 R1 — null when computation impossible (Revenue <= 0).
      expect(result.entry.grossMargin).toBeNull()
      expect(result.entry.eps).toBe(5)
    })

    it('computes roe from IncomeAfterTaxes when NetIncome is absent', () => {
      const result = mapFinMindToFundamentals(
        {
          revenue: [],
          financials: [
            {
              date: '2025-12-31',
              quarter: '2025Q4',
              statementPeriodMode: 'standalone-monthly-verified',
              Revenue: 1000,
              GrossProfit: 400,
              IncomeAfterTaxes: 120,
              EPS: 2.5,
            },
          ],
          balanceSheet: [
            {
              date: '2025-12-31',
              EquityAttributableToOwnersOfParent: 800,
            },
          ],
        },
        { code: '2330', now: FIXED_NOW }
      )

      expect(result).not.toBeNull()
      expect(result.entry.quarter).toBe('2025Q4')
      expect(result.entry.roe).toBeCloseTo(15, 1)
      expect(result.entry.note).toContain('statementPeriodMode=standalone-monthly-verified')
    })

    it('PD-96 B5: treats legacy cached corrupted quarter row (partial-month overwrite) as missing Revenue/grossMargin', () => {
      // Synthetic legacy row without monthlyRevenueMonths: reported-unverified +
      // revenue-period-mismatch where Revenue was overwritten by an incomplete quarter sum.
      const legacyBrokenRow = {
        date: '2025-12-31',
        quarter: '2025Q4',
        statementPeriodMode: 'reported-unverified',
        monthlyRevenueQuarterSum: 100_000,
        reportedRevenue: 300_000,
        Revenue: 100_000,
        GrossProfit: 120_000,
        EPS: 3.5,
        statementWarnings: ['revenue-period-mismatch:300000:100000:4'],
      }
      const result = mapFinMindToFundamentals(
        { revenue: [], financials: [legacyBrokenRow], balanceSheet: [] },
        { code: '2330', now: new Date('2026-12-24T07:00:00.000Z') }
      )
      expect(result).not.toBeNull()
      expect(result.entry.grossMargin).toBeNull()

      // Separate row with <3 monthlyRevenueMonths and NO revenue-period-mismatch warning so
      // removing sanitizeFinancialStatementRow alone in finmindFundamentalsMapper turns this red (40%).
      const incompleteMonthsRow = {
        date: '2025-12-31',
        quarter: '2025Q4',
        statementPeriodMode: 'reported-unverified',
        monthlyRevenueQuarterSum: 100_000,
        monthlyRevenueMonths: [10, 11],
        Revenue: 100_000,
        GrossProfit: 40_000,
        EPS: 2.0,
        statementWarnings: [],
      }
      const incompleteResult = mapFinMindToFundamentals(
        { revenue: [], financials: [incompleteMonthsRow], balanceSheet: [] },
        { code: '2330', now: new Date('2026-12-24T07:00:00.000Z') }
      )
      expect(incompleteResult).not.toBeNull()
      expect(incompleteResult.entry.grossMargin).toBeNull()
    })
  })
})
