import { describe, expect, it } from 'vitest'
import { buildDailyChanges } from '../../src/lib/dailyAnalysisRuntime.js'
import { summarizeDailyChanges } from '../../src/lib/dailyReportHelpers.js'

function buildMissingAndFlatChangeRows() {
  const holdings = [
    { code: '2313', name: '華通', type: '股票', cost: 50, qty: 1000, price: 50 },
    { code: '00637L', name: '滬深300正2', type: 'ETF', cost: 20, qty: 1000, price: 20 },
  ]

  return buildDailyChanges({
    holdings,
    priceMap: {
      '00637L': { price: 20, yesterday: 20, change: 0, changePct: 0 },
    },
    resolveHoldingPrice: (holding) => holding.price,
    getHoldingUnrealizedPnl: (holding) => (holding.price - holding.cost) * holding.qty,
    getHoldingReturnPct: (holding) => Math.round((holding.price / holding.cost - 1) * 10000) / 100,
  })
}

describe('lib/dailyReportHelpers · summarizeDailyChanges', () => {
  it('does not count missing quote changePct as flat while preserving true zero', () => {
    const changes = buildMissingAndFlatChangeRows()

    expect(changes.find((change) => change.code === '2313')?.changePct).toBeNull()
    expect(changes.find((change) => change.code === '00637L')?.changePct).toBe(0)

    expect(summarizeDailyChanges(changes)).toMatchObject({
      totalStocks: 2,
      positiveCount: 0,
      negativeCount: 0,
      flatCount: 1,
      totalTodayPnl: 0,
      pricedTodayPnlCount: 1,
      // ROOT-A: 2313 has a price but no resolvable daily delta (todayPnl null) → counted as missing,
      // NOT folded into the total as a fake 0; 00637L is a genuine flat 0 → summed.
      missingTodayPnlCount: 1,
    })
  })

  it('sums only resolved todayPnl and counts the missing ones, keeping a real flat 0 (ROOT-A)', () => {
    const summary = summarizeDailyChanges([
      { code: 'A', todayPnl: 1200, changePct: 1.2 },
      { code: 'B', todayPnl: null, changePct: null }, // no quote today → missing, not 0
      { code: 'C', todayPnl: 0, changePct: 0 }, // genuine flat day → real 0, summed, not missing
      { code: 'D', todayPnl: -300, changePct: -0.5 },
    ])
    expect(summary.totalTodayPnl).toBe(900) // 1200 + 0 + (-300); B's null excluded
    expect(summary.missingTodayPnlCount).toBe(1) // only B
    expect(summary.pricedTodayPnlCount).toBe(3)
    expect(summary.totalStocks).toBe(4)
  })

  it('returns null, not +0, when every holding is missing a today P&L', () => {
    const summary = summarizeDailyChanges([
      { code: 'A', todayPnl: null, changePct: null },
      { code: 'B', todayPnl: undefined, changePct: '--' },
    ])

    expect(summary).toMatchObject({
      totalStocks: 2,
      totalTodayPnl: null,
      pricedTodayPnlCount: 0,
      missingTodayPnlCount: 2,
    })
  })

  it('reports missingTodayPnlCount 0 when every holding has a resolved delta', () => {
    const summary = summarizeDailyChanges([
      { code: 'A', todayPnl: 500, changePct: 0.5 },
      { code: 'B', todayPnl: 0, changePct: 0 },
    ])
    expect(summary.missingTodayPnlCount).toBe(0)
    expect(summary.pricedTodayPnlCount).toBe(2)
    expect(summary.totalTodayPnl).toBe(500)
  })
})
