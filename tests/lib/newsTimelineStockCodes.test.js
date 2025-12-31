import { describe, expect, it } from 'vitest'
import { normalizeTimelineStockCodes } from '../../src/lib/newsTimelineHelpers.js'

// SWEEP-14 (#27, R2): normalizeTimelineStockCodes must recognize the same nested code shapes as the
// other two canonical extractors (todayPriorityRanking.extractCode /
// newsPanelHelpers.extractAllStockCodesForPriority), so an event that fires the news-impact priority
// signal also survives the News-page timeline filter (no "priority says news exists, page can't show
// it" split).
describe('lib/newsTimelineHelpers · normalizeTimelineStockCodes nested-code parity', () => {
  const cases = [
    ['top-level code', { code: '2330' }],
    ['top-level stockCode', { stockCode: '2330' }],
    ['nested code', { stockCodes: [{ code: '2330' }] }],
    ['nested stockCode', { stockCodes: [{ stockCode: '2330' }] }], // the R2 gap
    ['nested ticker', { stocks: [{ ticker: '2330' }] }],
    ['nested id', { relatedStocks: [{ id: '2330' }] }],
    ['bare string', { stockCodes: ['2330'] }],
  ]

  for (const [label, event] of cases) {
    it(`extracts 2330 from ${label}`, () => {
      expect(normalizeTimelineStockCodes(event)).toContain('2330')
    })
  }
})
