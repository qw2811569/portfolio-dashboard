import { describe, expect, it } from 'vitest'
import {
  buildKnowledgeDataAvailability,
  hasQuarterlyRevenueFromMonthly,
} from '../../src/lib/knowledgeAvailability.js'
import { buildKnowledgeContext, getRelevantKnowledge } from '../../src/lib/knowledgeBase.js'

describe('knowledgeAvailability.hasQuarterlyRevenueFromMonthly', () => {
  it('accepts three valid numeric-string months in the same year and quarter', () => {
    expect(
      hasQuarterlyRevenueFromMonthly([
        { revenueYear: '2026', revenueMonth: '1' },
        { revenueYear: '2026', revenueMonth: '2' },
        { revenueYear: '2026', revenueMonth: '3' },
      ])
    ).toBe(true)
  })

  it('does not fabricate a year-zero quarter from missing or hostile years', () => {
    expect(
      hasQuarterlyRevenueFromMonthly([
        { revenueYear: '', revenueMonth: 1 },
        { revenueYear: false, revenueMonth: 2 },
        { revenueYear: [], revenueMonth: 3 },
      ])
    ).toBe(false)
  })

  it('keeps malformed revenue quarters out of the written knowledge prompt', () => {
    const availability = buildKnowledgeDataAvailability({
      finmind: {
        revenue: [
          { revenueYear: '', revenueMonth: 1 },
          { revenueYear: false, revenueMonth: 2 },
          { revenueYear: [], revenueMonth: 3 },
        ],
      },
    })
    const skipped = []
    const stockMeta = { strategy: '成長股', period: '中長' }
    const prompt = buildKnowledgeContext(stockMeta, {
      dataAvailability: availability,
      onRuleSkipped: (entry) => skipped.push(entry),
    })
    const fundamentalItems = getRelevantKnowledge(stockMeta, {
      maxItems: 200,
      minConfidence: 0,
      queryProfile: { fundamentals: 1 },
    })
    const skippedIds = new Set(skipped.map((entry) => entry.ruleId))
    const skippedQuarterlyItem = fundamentalItems.find(
      (item) =>
        skippedIds.has(item.id) &&
        item.requiresData?.some(
          (requirement) => requirement.periodType === 'quarterly-sum-from-monthly'
        )
    )

    expect(availability.revenue.periodTypes['quarterly-sum-from-monthly']).toBe(false)
    expect(skippedQuarterlyItem).toBeDefined()
    expect(prompt).not.toContain(skippedQuarterlyItem.title)
  })
})
