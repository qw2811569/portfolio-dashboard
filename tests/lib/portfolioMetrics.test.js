import { describe, expect, it, vi, afterEach } from 'vitest'
import {
  calculateAnnualizedReturn,
  calculateAnnualizedReturnFromHoldings,
  calculateMaxDrawdown,
} from '../../src/lib/portfolioMetrics.js'

describe('lib/portfolioMetrics.js annualized return', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('calculates positive annualized return for long holding periods', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-16T00:00:00Z'))

    const result = calculateAnnualizedReturn({
      cost: 100000,
      value: 118300,
      firstPurchaseDate: '2025-04-16',
      now: new Date(),
    })

    expect(result.status).toBe('ok')
    expect(result.holdingDays).toBeCloseTo(365, 3)
    expect(result.annualizedReturn).toBeCloseTo(0.183, 3)
  })

  it('returns insufficient period when holding days are under 30', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-16T00:00:00Z'))

    const result = calculateAnnualizedReturn({
      cost: 100000,
      value: 103000,
      firstPurchaseDate: '2026-04-01',
      now: new Date(),
    })

    expect(result.status).toBe('insufficient_period')
    expect(result.annualizedReturn).toBeNull()
    expect(result.holdingDays).toBeCloseTo(15, 3)
  })

  it('calculates negative annualized return for losing positions', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-16T00:00:00Z'))

    const result = calculateAnnualizedReturn({
      cost: 100000,
      value: 70000,
      firstPurchaseDate: '2025-04-16',
      now: new Date(),
    })

    expect(result.status).toBe('ok')
    expect(result.annualizedReturn).toBeCloseTo(-0.3, 3)
  })

  it('computes a known multi-contribution cash-flow fixture with XIRR', () => {
    const result = calculateAnnualizedReturnFromHoldings(
      [{ code: '2330', qty: 20, cost: 100, price: 115.5, value: 2310 }],
      {
        now: new Date('2024-01-01T00:00:00Z'),
        tradeLog: [
          {
            date: '2022-01-01',
            action: '買進',
            code: '2330',
            qty: 10,
            price: 100,
            fee: 0,
            tax: 0,
          },
          {
            date: '2023-01-01',
            action: '買進',
            code: '2330',
            qty: 10,
            price: 100,
            fee: 0,
            tax: 0,
          },
        ],
      }
    )

    expect(result.status).toBe('ok')
    expect(result.method).toBe('xirr')
    expect(result.basis).toBe('money-weighted')
    expect(result.cashFlowsComplete).toBe(true)
    // At r=10%: 1000×1.1² + 1000×1.1 = 2310. The rejected oldest-lot
    // blended CAGR would be sqrt(2310/2000)-1 ≈ 7.47%, so it cannot pass.
    expect(result.annualizedReturn).toBeCloseTo(0.1, 8)
  })

  it('returns N/A when settlement costs are missing instead of assuming zero', () => {
    const result = calculateAnnualizedReturnFromHoldings(
      [{ code: '2330', qty: 10, cost: 100, price: 110, value: 1100 }],
      {
        now: new Date('2026-01-01T00:00:00Z'),
        tradeLog: [{ date: '2025-01-01', action: '買進', code: '2330', qty: 10, price: 100 }],
      }
    )

    expect(result.status).toBe('incomplete_cash_flows')
    expect(result.reason).toBe('trade_cash_flow_incomplete')
    expect(result.annualizedReturn).toBeNull()
  })

  it('returns N/A when the trade ledger cannot replay to current quantities', () => {
    const result = calculateAnnualizedReturnFromHoldings(
      [{ code: '2330', qty: 10, cost: 100, price: 110, value: 1100 }],
      {
        now: new Date('2026-01-01T00:00:00Z'),
        tradeLog: [
          {
            date: '2025-01-01',
            action: '買進',
            code: '2330',
            qty: 5,
            price: 100,
            fee: 0,
            tax: 0,
          },
        ],
      }
    )

    expect(result.status).toBe('incomplete_cash_flows')
    expect(result.reason).toBe('trade_log_incomplete')
    expect(result.annualizedReturn).toBeNull()
    expect(result.cashFlowsComplete).toBe(false)
  })

  it('rejects calendar-invalid trade dates instead of rolling them into another month', () => {
    const result = calculateAnnualizedReturnFromHoldings(
      [{ code: '2330', qty: 10, cost: 100, price: 110, value: 1100 }],
      {
        now: new Date('2026-01-01T00:00:00Z'),
        tradeLog: [
          {
            date: '2025-02-31',
            action: '買進',
            code: '2330',
            qty: 10,
            price: 100,
            fee: 0,
            tax: 0,
          },
        ],
      }
    )
    expect(result.status).toBe('incomplete_cash_flows')
    expect(result.reason).toBe('trade_log_invalid')
    expect(result.annualizedReturn).toBeNull()
  })

  it('returns invalid cost when cost basis is zero', () => {
    const result = calculateAnnualizedReturn({
      cost: 0,
      value: 100000,
      firstPurchaseDate: '2025-04-16',
      now: new Date('2026-04-16T00:00:00Z'),
    })

    expect(result.status).toBe('invalid_cost')
    expect(result.annualizedReturn).toBeNull()
  })

  it('supports zero value as a full loss after sufficient holding time', () => {
    const result = calculateAnnualizedReturn({
      cost: 100000,
      value: 0,
      firstPurchaseDate: '2025-04-16',
      now: new Date('2026-04-16T00:00:00Z'),
    })

    expect(result.status).toBe('ok')
    expect(result.annualizedReturn).toBe(-1)
  })

  it('treats one-day holdings as insufficient period', () => {
    const result = calculateAnnualizedReturn({
      cost: 100000,
      value: 101000,
      firstPurchaseDate: '2026-04-15',
      now: new Date('2026-04-16T00:00:00Z'),
    })

    expect(result.status).toBe('insufficient_period')
    expect(result.holdingDays).toBeCloseTo(1, 3)
  })
})

describe('lib/portfolioMetrics.js max drawdown', () => {
  it('calculates max drawdown from a historical value series', () => {
    const result = calculateMaxDrawdown([
      { date: '2026-01-01', value: 100 },
      { date: '2026-01-15', value: 120 },
      { date: '2026-02-01', value: 90 },
      { date: '2026-02-15', value: 110 },
    ])

    expect(result.status).toBe('ok')
    expect(result.reason).toBeNull()
    expect(result.maxDrawdown).toBeCloseTo(0.25, 5)
    expect(result.peakValue).toBe(120)
    expect(result.troughValue).toBe(90)
    expect(result).toMatchObject({
      pointCount: 4,
      validPointCount: 4,
      skippedCount: 0,
    })
  })

  it('returns peak and trough from the same decline that produced max drawdown', () => {
    const result = calculateMaxDrawdown([100, 50, 200, 120])

    expect(result.status).toBe('ok')
    expect(result.maxDrawdown).toBeCloseTo(0.5, 5)
    expect(result.peakValue).toBe(100)
    expect(result.troughValue).toBe(50)
  })

  it('excludes a canonical missing-price point instead of fabricating a 100% drawdown', () => {
    const result = calculateMaxDrawdown([
      { date: '2026-01-01', value: 100 },
      {
        date: '2026-01-02',
        value: 0,
        price: 0,
        qty: 1,
        integrityIssue: 'missing-price',
      },
      { date: '2026-01-03', value: 80 },
    ])

    expect(result.status).toBe('degraded')
    expect(result.reason).toBe('valuation_incomplete')
    expect(result.maxDrawdown).toBeCloseTo(0.2, 5)
    expect(result.maxDrawdown).not.toBe(1)
    expect(result.peakValue).toBe(100)
    expect(result.troughValue).toBe(80)
    expect(result).toMatchObject({
      pointCount: 3,
      validPointCount: 2,
      skippedCount: 1,
    })
  })

  it('excludes a structural missing-price point after its canonical marker is lost', () => {
    const result = calculateMaxDrawdown([
      { date: '2026-01-01', value: 100 },
      {
        date: '2026-01-02',
        value: 0,
        price: null,
        qty: 1,
      },
      { date: '2026-01-03', value: 80 },
    ])

    expect(result.status).toBe('degraded')
    expect(result.reason).toBe('valuation_incomplete')
    expect(result.maxDrawdown).toBeCloseTo(0.2, 5)
    expect(result.maxDrawdown).not.toBe(1)
    expect(result.peakValue).toBe(100)
    expect(result.troughValue).toBe(80)
    expect(result).toMatchObject({
      pointCount: 3,
      validPointCount: 2,
      skippedCount: 1,
    })
  })

  it('keeps an explicit numeric zero as a genuine full loss', () => {
    const result = calculateMaxDrawdown([100, 0])

    expect(result.status).toBe('ok')
    expect(result.maxDrawdown).toBe(1)
    expect(result.peakValue).toBe(100)
    expect(result.troughValue).toBe(0)
    expect(result).toMatchObject({
      pointCount: 2,
      validPointCount: 2,
      skippedCount: 0,
    })
  })

  it('skips a null equity value instead of coercing it into a genuine zero', () => {
    const result = calculateMaxDrawdown([{ value: 100 }, { value: null }, { value: 80 }])

    expect(result.status).toBe('degraded')
    expect(result.reason).toBe('valuation_incomplete')
    expect(result.maxDrawdown).toBeCloseTo(0.2, 5)
    expect(result.maxDrawdown).not.toBe(1)
    expect(result).toMatchObject({
      pointCount: 3,
      validPointCount: 2,
      skippedCount: 1,
    })
  })

  it('reports skipped invalid points when no usable history remains', () => {
    const result = calculateMaxDrawdown([Number.NaN, { value: -1 }])

    expect(result).toEqual({
      status: 'needs_history',
      reason: 'valuation_incomplete',
      maxDrawdown: null,
      peakValue: null,
      troughValue: null,
      pointCount: 2,
      validPointCount: 0,
      skippedCount: 2,
    })
  })

  it('returns needs history when no snapshots are available', () => {
    const result = calculateMaxDrawdown()

    expect(result.status).toBe('needs_history')
    expect(result.reason).toBeNull()
    expect(result.maxDrawdown).toBeNull()
    expect(result).toMatchObject({
      pointCount: 0,
      validPointCount: 0,
      skippedCount: 0,
    })
  })
})

describe('lib/portfolioMetrics.js · missing-price boundary (ROOT A4)', () => {
  const now = new Date('2025-06-01')

  it('all-missing portfolio: annualized return is null, NOT a fabricated -100%', () => {
    const missing = {
      code: '9999',
      qty: 1000,
      cost: 25,
      price: 0,
      value: null,
      integrityIssue: 'missing-price',
      firstPurchaseDate: '2024-01-01',
    }
    const result = calculateAnnualizedReturnFromHoldings([missing], {
      now,
      tradeLog: [{ date: '2024-01-01', action: '買進', code: '9999', qty: 1000, price: 25 }],
    })
    expect(result.annualizedReturn).toBeNull()
    expect(result.annualizedReturn).not.toBe(-1)
    expect(result.status).not.toBe('ok')
  })

  it('mixed portfolio: one unpriced holding makes XIRR unavailable (no partial-book return)', () => {
    const priced = {
      code: '2330',
      qty: 10,
      cost: 100,
      price: 120,
      value: 1200,
      firstPurchaseDate: '2024-01-01',
    }
    const missing = {
      code: '9999',
      qty: 1000,
      cost: 25,
      price: 0,
      value: null,
      integrityIssue: 'missing-price',
      firstPurchaseDate: '2024-01-01',
    }
    const mixed = calculateAnnualizedReturnFromHoldings([priced, missing], {
      now,
      tradeLog: [
        { date: '2024-01-01', action: '買進', code: '2330', qty: 10, price: 100 },
        { date: '2024-01-01', action: '買進', code: '9999', qty: 1000, price: 25 },
      ],
    })
    expect(mixed.status).toBe('incomplete_cash_flows')
    expect(mixed.reason).toBe('valuation_incomplete')
    expect(mixed.annualizedReturn).toBeNull()
  })

  it('B7b #56: absent or malformed cash flows never fall back to oldest-lot CAGR/simple return', () => {
    const empty = calculateAnnualizedReturnFromHoldings([])
    expect(empty.status).toBe('incomplete_cash_flows')
    expect(empty.reason).toBe('trade_log_missing')
    expect(empty.totalCount).toBe(0)
    expect(empty.simpleReturn).toBe(null)

    const malformed = calculateAnnualizedReturnFromHoldings(
      [{ code: '2330', qty: 10, cost: 100, price: 110, value: 1100 }],
      {
        now,
        tradeLog: [
          {
            date: '2024-01-01',
            action: '買進',
            code: '2330',
            qty: 10,
            price: null,
            fee: 0,
            tax: 0,
          },
        ],
      }
    )
    expect(malformed.status).toBe('incomplete_cash_flows')
    expect(malformed.reason).toBe('trade_log_invalid')
    expect(malformed.annualizedReturn).toBeNull()
  })
})
