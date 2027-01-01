// @ts-check
import { describe, expect, it } from 'vitest'
import { buildDailyPartialMarketSnapshot } from '../../src/lib/dailyPartialSurfaceData.js'

describe('lib/dailyPartialSurfaceData (PD-93 A1)', () => {
  it('marks all-missing report fallback float as — with coverage note', () => {
    const report = {
      totalTodayPnl: 0,
      totalTodayPnlPct: 0,
      changes: Array.from({ length: 20 }, (_, i) => ({
        code: String(2300 + i),
        name: `股${i}`,
        todayPnl: null,
      })),
    }
    const snapshot = buildDailyPartialMarketSnapshot(report)
    expect(snapshot.portfolioFloat).toBe('—')
    expect(snapshot.portfolioFloatPct).toBe('—')
    expect(snapshot.portfolioFloatCoverageNote).toBe('20 檔今日無報價，未計入')
  })

  it('keeps stored total and attaches missing count note on partial-missing report fallback', () => {
    const report = {
      totalTodayPnl: 1700,
      totalTodayPnlPct: 0.42,
      changes: Array.from({ length: 20 }, (_, i) => ({
        code: String(2300 + i),
        name: `股${i}`,
        todayPnl: i < 5 ? null : 110,
      })),
    }
    const snapshot = buildDailyPartialMarketSnapshot(report)
    expect(snapshot.portfolioFloat).toBe(1700)
    expect(snapshot.portfolioFloatPct).toBe(0.42)
    expect(snapshot.portfolioFloatCoverageNote).toBe('5 檔今日無報價，未計入')
  })

  it('keeps complete report fallback clean with empty coverage note', () => {
    const snapshot = buildDailyPartialMarketSnapshot({
      totalTodayPnl: 1700,
      totalTodayPnlPct: 0.42,
      pricedTodayPnlCount: 20,
      missingTodayPnlCount: 0,
    })
    expect(snapshot.portfolioFloat).toBe(1700)
    expect(snapshot.portfolioFloatPct).toBe(0.42)
    expect(snapshot.portfolioFloatCoverageNote).toBe('')
  })

  it('keeps live portfolioFloat path untouched without report coverage note', () => {
    const snapshot = buildDailyPartialMarketSnapshot(
      {
        totalTodayPnl: 0,
        changes: [{ code: '2330', name: '台積電', todayPnl: null }],
      },
      { portfolioFloat: 2500, portfolioFloatPct: 0.8, portfolioFloatIsIntraday: true }
    )
    expect(snapshot.portfolioFloat).toBe(2500)
    expect(snapshot.portfolioFloatPct).toBe(0.8)
    expect(snapshot.portfolioFloatCoverageNote).toBe('')
    expect(snapshot.portfolioFloatIsIntraday).toBe(true)
  })
})
