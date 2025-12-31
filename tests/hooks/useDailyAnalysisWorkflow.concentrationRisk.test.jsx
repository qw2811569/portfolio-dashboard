// @ts-check
import { describe, expect, it } from 'vitest'
import { buildConcentrationRiskContext } from '../../src/lib/dailyAnalysisRuntime.js'

describe('lib/dailyAnalysisRuntime — buildConcentrationRiskContext', () => {
  it('returns empty string for empty holdings', () => {
    expect(buildConcentrationRiskContext({ holdings: [] })).toBe('')
    expect(buildConcentrationRiskContext({})).toBe('')
  })

  it('groups holdings by industry with weighted percentages', () => {
    const holdings = [
      { code: '2330', name: '台積電', industry: '半導體', qty: 10, price: 1000 },
      { code: '2454', name: '聯發科', industry: '半導體', qty: 5, price: 1000 },
      { code: '3037', name: '欣興電', industry: 'PCB', qty: 20, price: 100 },
      { code: '2317', name: '鴻海', industry: '組裝', qty: 10, price: 200 },
    ]

    const result = buildConcentrationRiskContext({ holdings })

    // 半導體: (10*1000 + 5*1000) = 15000000, PCB: 2000000, 組裝: 2000000, total: 19000000
    // 半導體 ~79%, PCB ~11%, 組裝 ~11%
    expect(result).toContain('半導體')
    expect(result).toContain('PCB')
    expect(result).toContain('組裝')
    expect(result).toContain('前 3 群佔')
    expect(result).toContain('集中度高')
  })

  it('falls back to "其他" for holdings without industry', () => {
    const holdings = [
      { code: '2330', name: '台積電', qty: 10, price: 1000 },
    ]

    const result = buildConcentrationRiskContext({ holdings })
    expect(result).toContain('其他')
  })

  it('concentration level is "中等" when top3 is 50-69%', () => {
    const holdings = [
      { code: 'A', name: 'StockA', industry: 'AAA', qty: 10, price: 100 }, // 1000000
      { code: 'B', name: 'StockB', industry: 'BBB', qty: 10, price: 100 }, // 1000000
      { code: 'C', name: 'StockC', industry: 'CCC', qty: 10, price: 100 }, // 1000000
      { code: 'D', name: 'StockD', industry: 'DDD', qty: 10, price: 100 }, // 1000000
      { code: 'E', name: 'StockE', industry: 'EEE', qty: 10, price: 100 }, // 1000000
    ]
    // Top3 = 3/5 = 60%
    const result = buildConcentrationRiskContext({ holdings })
    expect(result).toContain('集中度中等')
  })

  it('concentration level is "分散" when top3 < 50%', () => {
    const holdings = Array.from({ length: 10 }, (_, i) => ({
      code: `S${i}`,
      name: `Stock${i}`,
      industry: `IND${i}`,
      qty: 1,
      price: 100,
    }))
    // 10 equal groups, top3 = 30%
    const result = buildConcentrationRiskContext({ holdings })
    expect(result).toContain('集中度分散')
  })

  it('updates string when holdings change', () => {
    const holdings1 = [
      { code: '2330', name: '台積電', industry: '半導體', qty: 10, price: 1000 },
    ]
    const holdings2 = [
      ...holdings1,
      { code: '2454', name: '聯發科', industry: 'IC設計', qty: 10, price: 1000 },
    ]

    const result1 = buildConcentrationRiskContext({ holdings: holdings1 })
    const result2 = buildConcentrationRiskContext({ holdings: holdings2 })

    expect(result1).toContain('半導體')
    expect(result1).not.toContain('IC設計')
    expect(result2).toContain('半導體')
    expect(result2).toContain('IC設計')
  })

  it('uses resolveHoldingPrice fallback when price is missing', () => {
    const holdings = [
      { code: '2330', name: '台積電', industry: '半導體', qty: 10 },
    ]

    const result = buildConcentrationRiskContext({
      holdings,
      resolveHoldingPrice: () => 500,
    })
    expect(result).toContain('半導體')
  })

  // Sprint 4 R1 (Codex review) — finding #4: rounding artifacts +
  // tie-break determinism. Top-3 percent must equal Math.round(top3-sum
  // / total * 100), not the sum of rounded per-group percents, so equal
  // thirds report 100% not 99%/101%. Equal-weight industries also need
  // deterministic name-tiebreak ordering so the prompt doesn't change
  // when holdings are rehydrated in a different array order.
  it('top-3 percent never exceeds 100 even on equal thirds (sum-then-round)', () => {
    // 19 + 19 + 19 = 57m total, equal thirds. With "sum rounded percents"
    // the previous fixture reported 79+11+11 = 101% from raw 100%.
    // Strictest example: 3 equal industries.
    const holdings = [
      { code: 'A', name: 'A', industry: 'AAA', qty: 10, price: 100 },
      { code: 'B', name: 'B', industry: 'BBB', qty: 10, price: 100 },
      { code: 'C', name: 'C', industry: 'CCC', qty: 10, price: 100 },
    ]
    const result = buildConcentrationRiskContext({ holdings })
    expect(result).toMatch(/前 3 群佔 100%/)
    expect(result).not.toMatch(/前 3 群佔 (99|101)%/)
  })

  it('produces the same string regardless of input order on equal weights', () => {
    const a = { code: 'A', name: 'A', industry: 'AAA', qty: 10, price: 100 }
    const b = { code: 'B', name: 'B', industry: 'BBB', qty: 10, price: 100 }
    const c = { code: 'C', name: 'C', industry: 'CCC', qty: 10, price: 100 }
    const forward = buildConcentrationRiskContext({ holdings: [a, b, c] })
    const reverse = buildConcentrationRiskContext({ holdings: [c, b, a] })
    expect(forward).toBe(reverse)
  })
})
