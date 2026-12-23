import { describe, expect, it } from 'vitest'
import { maskStaleQuoteChanges } from '../../src/hooks/useDailyAnalysisWorkflow.js'
import { buildDailyChanges } from '../../src/lib/dailyAnalysisRuntime.js'
import { summarizeTodayPnlCoverage } from '../../src/lib/dailyPnlAggregate.js'
import {
  getHoldingReturnPct,
  getHoldingUnrealizedPnl,
  resolveHoldingPrice,
} from '../../src/lib/holdings.js'

describe('useDailyAnalysisWorkflow B-3 minor 2 · stale quote daily change masking', () => {
  it('masks change and changePct for quotes older than the package day while keeping price and asOf', () => {
    const priceMap = {
      2330: { price: 100, change: 5, changePct: 5.26, asOf: '2026-12-23' },
      2317: { price: 150, change: 10, changePct: 7.14, asOf: '2026-12-18' },
    }
    const masked = maskStaleQuoteChanges(priceMap, '2026-12-23')
    expect(masked['2330']).toEqual(priceMap['2330'])
    expect(masked['2317']).toMatchObject({
      price: 150,
      asOf: '2026-12-18',
      change: null,
      changePct: null,
    })

    const changes = buildDailyChanges({
      holdings: [
        { code: '2330', name: '甲', qty: 100, cost: 80, price: 100 },
        { code: '2317', name: '乙', qty: 100, cost: 80, price: 150 },
      ],
      priceMap: masked,
      resolveHoldingPrice,
      getHoldingUnrealizedPnl,
      getHoldingReturnPct,
    })
    const summary = summarizeTodayPnlCoverage(changes)
    expect(summary.totalTodayPnl).toBe(500)
    expect(summary.pricedTodayPnlCount).toBe(1)
    expect(summary.missingTodayPnlCount).toBe(1)
  })

  it('masks a pre-close backfilled newer-day quote while keeping the package day change', () => {
    const priceMap = {
      2330: { price: 960, change: 4, changePct: 0.42, asOf: '2026-12-22' },
      2308: { price: 410, change: 5, changePct: 1.23, asOf: '2026-12-23' },
    }
    const masked = maskStaleQuoteChanges(priceMap, '2026-12-22')
    expect(masked['2330']).toEqual(priceMap['2330'])
    expect(masked['2308']).toMatchObject({
      price: 410,
      asOf: '2026-12-23',
      change: null,
      changePct: null,
    })
  })

  it('leaves a legacy undated priceMap unchanged', () => {
    const priceMap = {
      2330: { price: 100, change: 5, changePct: 5.26 },
      2317: { price: 150, change: 10, changePct: 7.14 },
    }
    expect(maskStaleQuoteChanges(priceMap, '2026-12-23')).toEqual(priceMap)
  })
})
