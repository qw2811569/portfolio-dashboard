import { describe, expect, it } from 'vitest'
import { selectDayCloses } from '../../src/lib/dayValuation.js'
import { buildDailyChanges } from '../../src/lib/dailyAnalysisRuntime.js'
import { summarizeTodayPnlCoverage } from '../../src/lib/dailyPnlAggregate.js'
import {
  getHoldingReturnPct,
  getHoldingUnrealizedPnl,
  resolveHoldingPrice,
} from '../../src/lib/holdings.js'

describe('dayValuation · selectDayCloses for daily analysis', () => {
  it('keeps only day-closed quotes and clears price/value/pnl/pct for older-session holdings', () => {
    const holdings = [
      {
        code: '2330',
        name: '甲',
        qty: 100,
        cost: 80,
        price: 100,
        value: 10000,
        pnl: 2000,
        pct: 25,
      },
      {
        code: '2317',
        name: '乙',
        qty: 100,
        cost: 80,
        price: 150,
        value: 15000,
        pnl: 7000,
        pct: 87.5,
      },
    ]
    const priceMap = {
      2330: {
        price: 100,
        change: 5,
        changePct: 5.26,
        asOf: '2026-12-23',
        fetchedAt: '2026-12-23T13:40:00+08:00',
      },
      2317: {
        price: 150,
        change: 10,
        changePct: 7.14,
        asOf: '2026-12-18',
        fetchedAt: '2026-12-18T13:40:00+08:00',
      },
    }
    const closes = selectDayCloses(holdings, priceMap, '2026-12-23')
    expect(closes.day).toBe('2026-12-23')
    expect(closes.closeCount).toBe(1)
    expect(closes.stockCount).toBe(2)
    expect(closes.priceMap).toEqual({ 2330: priceMap['2330'] })
    expect(closes.holdings[0]).toEqual(holdings[0])
    expect(closes.holdings[1]).toMatchObject({
      code: '2317',
      price: null,
      value: null,
      pnl: null,
      pct: null,
    })

    const changes = buildDailyChanges({
      holdings: closes.holdings,
      priceMap: closes.priceMap,
      resolveHoldingPrice,
      getHoldingUnrealizedPnl,
      getHoldingReturnPct,
    })
    const summary = summarizeTodayPnlCoverage(changes)
    expect(summary.totalTodayPnl).toBe(500)
    expect(summary.pricedTodayPnlCount).toBe(1)
    expect(summary.missingTodayPnlCount).toBe(1)
  })

  it('drops a newer-day quote and intraday quote outside the target close session', () => {
    const holdings = [
      { code: '2330', name: '甲', qty: 100, cost: 80, price: 960, value: 96000 },
      { code: '2308', name: '乙', qty: 100, cost: 300, price: 410, value: 41000 },
    ]
    const priceMap = {
      2330: {
        price: 960,
        change: 4,
        changePct: 0.42,
        asOf: '2026-12-22',
        fetchedAt: '2026-12-22T13:40:00+08:00',
      },
      2308: {
        price: 410,
        change: 5,
        changePct: 1.23,
        asOf: '2026-12-23',
        fetchedAt: '2026-12-23T10:00:00+08:00',
      },
    }
    const closes = selectDayCloses(holdings, priceMap, '2026-12-22')
    expect(closes.closeCount).toBe(1)
    expect(closes.priceMap).toEqual({ 2330: priceMap['2330'] })
    expect(closes.holdings[1]).toMatchObject({
      code: '2308',
      price: null,
      value: null,
      pnl: null,
      pct: null,
    })
  })

  it('treats a legacy undated and untimestamped priceMap as closed', () => {
    const holdings = [
      { code: '2330', name: '甲', qty: 100, cost: 80, price: 100 },
      { code: '2317', name: '乙', qty: 100, cost: 80, price: 150 },
    ]
    const priceMap = {
      2330: { price: 100, change: 5, changePct: 5.26 },
      2317: { price: 150, change: 10, changePct: 7.14 },
    }
    const closes = selectDayCloses(holdings, priceMap, '2026-12-23')
    expect(closes.closeCount).toBe(2)
    expect(closes.priceMap).toEqual(priceMap)
  })
})
