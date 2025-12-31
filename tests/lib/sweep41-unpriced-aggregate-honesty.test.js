// @ts-check
// SWEEP-41 regression locks: an all-unpriced portfolio (holdings exist but none are priced)
// must render/export/feed-to-AI an honest "無法計算 / —", never a fabricated 0 / +0.00% flat
// portfolio. Empty portfolios and REAL flat days must still report a genuine 0.
import { describe, expect, it } from 'vitest'
import { isUnpricedAggregate } from '../../src/lib/holdingDisplayMetrics.js'
import { buildWeeklyReportTemplate } from '../../src/lib/promptTemplateCatalog.js'
import {
  buildDailyAnalysisRequest,
  buildFallbackBrainUpdateRequest,
} from '../../src/lib/dailyAnalysisRuntime.js'
import { computeHoldingsAggregate } from '../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'

describe('isUnpricedAggregate (canonical missing-price boundary)', () => {
  it('true only when there are missing holdings AND no priced value survives', () => {
    expect(isUnpricedAggregate({ missingPriceCount: 3, pricedValue: 0 })).toBe(true)
    expect(isUnpricedAggregate({ missingPriceCount: 2, totalValue: 0 })).toBe(true) // panel shape
  })
  it('false for empty, real-flat, and partial-missing (genuine zeros / priced subset)', () => {
    expect(isUnpricedAggregate({ missingPriceCount: 0, pricedValue: 0 })).toBe(false) // empty
    expect(isUnpricedAggregate({ missingPriceCount: 0, pricedValue: 1000 })).toBe(false) // real-flat
    expect(isUnpricedAggregate({ missingPriceCount: 1, pricedValue: 5000 })).toBe(false) // partial
    expect(isUnpricedAggregate(null)).toBe(false)
  })
})

describe('buildWeeklyReportTemplate · all-unpriced (週報素材 header + narrative → export/AI)', () => {
  const base = {
    portfolioName: '測試組合',
    today: '2026-07-09',
    watchlist: [],
    analysisHistory: [],
    newsEvents: [],
  }

  it('an all-unpriced portfolio never fabricates 損益 +0（+0.00%）or 大致持平', () => {
    const md = buildWeeklyReportTemplate({
      ...base,
      holdings: [
        { code: '1111', qty: 1000, cost: 50, price: 0 },
        { code: '2222', qty: 500, cost: 30, price: 0 },
      ],
      totalCost: 0,
      totalVal: 0,
      totalPnl: 0,
      retPct: null,
    })
    expect(md).toContain('全部 2 檔持股皆無收盤價，持股市值／未實現損益／未實現報酬率無法計算')
    expect(md).toContain('本次匯出採用的估值資料中，2 檔持股皆無可用價格')
    expect(md).not.toContain('+0.00%')
    expect(md).not.toContain('本週組合大致持平')
  })

  it('a priced portfolio still renders the normal totals + narrative', () => {
    const md = buildWeeklyReportTemplate({
      ...base,
      holdings: [{ code: '2330', qty: 100, cost: 900, price: 950 }],
      totalCost: 90000,
      totalVal: 95000,
      totalPnl: 5000,
      retPct: 5.56,
    })
    expect(md).toContain('持股市值：95,000')
    expect(md).not.toContain('皆無收盤價，持股市值／未實現損益／未實現報酬率無法計算')
    expect(md).not.toContain('皆無可用價格')
  })
})

describe('buildDailyAnalysisRequest · today_performance (fed to nightly AI)', () => {
  const base = { today: '2026/07/09' }

  it('all holdings unpriced today → 無法計算, not a fabricated +0 元', () => {
    const { userPrompt } = buildDailyAnalysisRequest({
      ...base,
      totalTodayPnl: 0,
      missingTodayPnlCount: 3,
      pricedTodayPnlCount: 0,
    })
    expect(userPrompt).toContain('今日全部 3 檔持股皆無今日報價變動，持倉損益無法計算')
    expect(userPrompt).not.toContain('今日持倉損益: +0 元')
  })

  it('a REAL flat day (all priced, today pnl 0) still reports +0 元, not 無法計算', () => {
    const { userPrompt } = buildDailyAnalysisRequest({
      ...base,
      totalTodayPnl: 0,
      missingTodayPnlCount: 0,
      pricedTodayPnlCount: 3,
    })
    expect(userPrompt).toContain('今日持倉損益: +0 元')
    expect(userPrompt).not.toContain('無法計算')
  })

  it('partial-missing keeps the disclosed total (only all-missing suppresses it)', () => {
    const { userPrompt } = buildDailyAnalysisRequest({
      ...base,
      totalTodayPnl: 1234,
      missingTodayPnlCount: 2,
      pricedTodayPnlCount: 3,
    })
    expect(userPrompt).toContain('2 檔今日無報價，未計入')
    expect(userPrompt).not.toContain('無法計算')
  })

  it('backward-compatible: no pricedTodayPnlCount → legacy behaviour (never mis-fires)', () => {
    const { userPrompt } = buildDailyAnalysisRequest({
      ...base,
      totalTodayPnl: 0,
      missingTodayPnlCount: 3,
    })
    expect(userPrompt).not.toContain('無法計算')
  })
})

describe('buildFallbackBrainUpdateRequest · today P&L (fallback-brain AI prompt · R2 Qwen F2)', () => {
  it('all holdings unpriced today → 無法計算, not a fabricated +0 元', () => {
    const { userPrompt } = buildFallbackBrainUpdateRequest({
      totalTodayPnl: 0,
      missingTodayPnlCount: 3,
      pricedTodayPnlCount: 0,
    })
    expect(userPrompt).toContain('全部 3 檔持股皆無今日報價變動，無法計算')
    expect(userPrompt).not.toContain('今日損益：+0 元')
  })
  it('a real flat day still reports +0 元 (backward-compat omitted count never mis-fires)', () => {
    expect(
      buildFallbackBrainUpdateRequest({
        totalTodayPnl: 0,
        missingTodayPnlCount: 0,
        pricedTodayPnlCount: 3,
      }).userPrompt
    ).toContain('今日損益：+0 元')
    expect(
      buildFallbackBrainUpdateRequest({ totalTodayPnl: 0, missingTodayPnlCount: 3 }).userPrompt
    ).not.toContain('無法計算')
  })
})

describe('computeHoldingsAggregate · structural missing-price (R2 Qwen F4 — isMissingPriceLike wider net)', () => {
  it('counts a structural missing holding (qty>0, price 0, NO integrityIssue tag)', () => {
    const agg = computeHoldingsAggregate([
      { code: '1111', qty: 1000, cost: 50, price: 0 }, // structural: no integrityIssue field
      { code: '2222', qty: 500, cost: 30, price: 0 },
    ])
    expect(agg.missingPriceCount).toBe(2)
    expect(agg.pricedValue).toBe(0)
    expect(isUnpricedAggregate(agg)).toBe(true)
  })
})
