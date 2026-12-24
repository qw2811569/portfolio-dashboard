import { describe, it, expect } from 'vitest'
import { classifyStock, mergeClassification } from '../../src/lib/stockClassifier.js'

describe('SWEEP-45 · classifier does not fabricate leadership/moat from ambiguous prose', () => {
  it('A2: "最大客戶" (biggest CUSTOMER) is not stamped as market leadership', () => {
    const r = classifyStock('9001', { stockMeta: { description: '台電為最大客戶，核心供應商' } })
    expect(r.leaderDimensions.marketShare.strong).toBe(false)
  })
  it('A2: a negated leader claim ("並非市場龍頭") is not strong', () => {
    const r = classifyStock('9002', {
      stockMeta: { description: '本公司並非市場龍頭，市佔落後同業' },
    })
    expect(r.leaderDimensions.marketShare.strong).toBe(false)
  })
  it('A2: a clean leadership claim ("市佔第一，全球領先") is still strong', () => {
    const r = classifyStock('9003', { stockMeta: { description: '市佔第一，全球領先的龍頭廠商' } })
    expect(r.leaderDimensions.marketShare.strong).toBe(true)
  })
  it('A2: broader negations (無龍頭地位 / 未達龍頭 / 算不上龍頭) are also caught (Qwen R1)', () => {
    for (const desc of ['本公司無龍頭地位', '未達龍頭水準', '在市場算不上龍頭']) {
      expect(
        classifyStock('9005', { stockMeta: { description: desc } }).leaderDimensions.marketShare
          .strong
      ).toBe(false)
    }
  })
  it('A2: a POSITIVE "無可取代的領先地位" (irreplaceable) is NOT mis-negated → still strong', () => {
    const r = classifyStock('9006', {
      stockMeta: { description: '擁有無可取代的領先地位，市佔第一' },
    })
    expect(r.leaderDimensions.marketShare.strong).toBe(true)
  })
  it('A2: "算不上" in unrelated VALUATION prose does not suppress a real leader hint (Codex R2)', () => {
    // "算不上便宜" = valuation, NOT a leadership negation. The bare `算不上` over-matched; it is now
    // keyword-anchored (算不上.{0,3}(龍頭|領先|第一|市佔)).
    const r = classifyStock('9007', {
      stockMeta: { description: '市佔第一的龍頭廠商，但估值算不上便宜' },
    })
    expect(r.leaderDimensions.marketShare.strong).toBe(true)
  })
  it('A3: customer brand names + supply-chain prose no longer fabricate a ≥2-type moat', () => {
    const r = classifyStock('9004', {
      stockMeta: { description: '核心供應商，主要客戶包括 NVIDIA 與 Apple 等大廠' },
    })
    expect(r.leaderDimensions.moat.strong).toBe(false)
  })
})

function buildStrongLeaderInput(overrides = {}) {
  return {
    stockMeta: {
      marketShare: 45,
      moatTypes: ['規模', '品牌'],
      ...(overrides.stockMeta || {}),
    },
    finmind: {
      financials: [{ Revenue: 1000000, OperatingIncome: 250000, IncomeAfterTaxes: 200000 }],
      balanceSheet: [{ Equity: 1000000 }],
      revenue: [
        { revenue: 1200000, revenueYoY: 20, industryRevenueYoY: 8 },
        { revenue: 1100000, revenueYoY: 18, industryRevenueYoY: 7 },
        { revenue: 1000000, revenueYoY: 16, industryRevenueYoY: 6 },
      ],
      ...(overrides.finmind || {}),
    },
  }
}

describe('stockClassifier', () => {
  describe('classifyStock', () => {
    it('uses STOCK_META when available (highest confidence)', () => {
      const result = classifyStock('2330', {
        stockMeta: {
          industry: 'AI/伺服器',
          strategy: '成長股',
          period: '中長',
          position: '核心',
          leader: '龍頭',
        },
      })

      expect(result.industry).toEqual({
        value: 'AI/伺服器',
        confidence: 'high',
        source: 'stock-meta',
      })
      expect(result.strategy).toEqual({ value: '成長股', confidence: 'high', source: 'stock-meta' })
      expect(result.period).toEqual({ value: '中長', confidence: 'high', source: 'stock-meta' })
      expect(result.position).toEqual({ value: '核心', confidence: 'high', source: 'stock-meta' })
      expect(result.leader).toEqual({ value: '龍頭', confidence: 'high', source: 'stock-meta' })
    })

    it('classifies industry from companyProfiles when no stockMeta', () => {
      // 1503 (士電) is in companyProfiles with industry: '重電設備'
      const result = classifyStock('1503', {})
      expect(result.industry.value).toBe('重電設備')
      expect(result.industry.source).toBe('company-profile')
    })

    it('classifies industry from themeClassification when no profile', () => {
      // 2382 (廣達) is in themeClassification with theme AI_伺服器
      // but NOT in companyProfiles (only 12 stocks there)
      const result = classifyStock('2382', {})
      // Should find via theme classification or theme reverse lookup
      expect(result.industry.value).toBeTruthy()
      expect(result.industry.confidence).not.toBe('low')
    })

    it('classifies warrant from holding type', () => {
      const result = classifyStock('053848', {
        holding: { type: '權證' },
      })
      expect(result.strategy).toEqual({ value: '權證', confidence: 'high', source: 'holding-type' })
      expect(result.period.value).toBe('短')
      expect(result.leader.value).toBe('N/A')
    })

    it('classifies ETF from holding type', () => {
      const result = classifyStock('00637L', {
        holding: { type: 'ETF' },
      })
      expect(result.strategy.value).toBe('ETF/指數')
      expect(result.period.value).toBe('中長')
    })

    it('infers cyclical strategy from cyclical industry', () => {
      const result = classifyStock('9999', {
        stockMeta: { industry: '營建' },
      })
      expect(result.strategy.value).toBe('景氣循環')
      expect(result.strategy.source).toBe('industry-rule')
    })

    it('infers growth strategy from growth theme', () => {
      // 2308 (台達電) is in themeClassification with AI_伺服器 theme
      const result = classifyStock('2308', {})
      expect(result.strategy.value).toBe('成長股')
    })

    it('derives period from strategy', () => {
      const result = classifyStock('9999', {
        stockMeta: { strategy: '事件驅動' },
      })
      expect(result.period.value).toBe('短中')
      expect(result.period.source).toBe('strategy-derived')
    })

    it('classifies position dynamically from portfolio rank', () => {
      const result = classifyStock('2330', {
        holdingRank: 1, // top stock
        totalHoldings: 20,
      })
      expect(result.position.value).toBe('核心')
      expect(result.position.source).toBe('portfolio-weight')
    })

    it('classifies position as 衛星 for mid-ranked stocks', () => {
      const result = classifyStock('1234', {
        holdingRank: 6,
        totalHoldings: 20,
      })
      expect(result.position.value).toBe('衛星')
    })

    it('classifies position as 戰術 for bottom-ranked stocks', () => {
      const result = classifyStock('5678', {
        holdingRank: 15,
        totalHoldings: 20,
      })
      expect(result.position.value).toBe('戰術')
    })

    it('returns unresolved for completely unknown stock', () => {
      const result = classifyStock('ZZZZ', {})
      expect(result.industry.confidence).toBe('low')
      expect(result.industry.source).toBe('unresolved')
    })

    it('infers growth from FinMind revenue YoY > 15%', () => {
      const result = classifyStock('9999', {
        finmind: {
          revenue: [{ revenueYoY: 25 }],
        },
      })
      expect(result.strategy.value).toBe('成長股')
      expect(result.strategy.source).toBe('finmind-revenue-yoy')
    })

    it('classifies leader as 龍頭 via four-dimension scoring', () => {
      const result = classifyStock('2308', {
        finmind: {
          financials: [{ Revenue: 50000000, GrossProfit: 20000000 }],
          // 台達電 monthly revenue ≈ 330 億 (NT$) — clears the corrected 100 億 (1e10) scale threshold.
          revenue: [{ revenue: 33000000000 }],
        },
      })
      // 2308 (台達電) has profile with market-share keywords + multi-theme + high revenue
      expect(['龍頭', '二線']).toContain(result.leader.value)
      expect(result.leader.source).toMatch(/leader-score/)
    })

    // SWEEP-27 (#49): the revenue-scale leader thresholds are NT$ (元). Before the fix they were
    // 1000x too low (1e7 / 1e6), so a small cap cleared "> 100 億" and was mislabelled a 龍頭.
    describe('revenue-scale leader threshold is in 元 (SWEEP-27 #49)', () => {
      const revDim = (revenue) =>
        classifyStock('9990', { finmind: { revenue: [{ revenue }] } }).leaderDimensions.revenue

      it('does NOT mark a small cap (~2.7 億/月) as a revenue-scale leader', () => {
        // 8227 巨有科技 real fixture value. 2.7e8 > old 1e7 (was strong=bug) but < new 1e10 (correct).
        const revenue = revDim(272523000)
        expect(revenue.strong).toBe(false)
        expect(revenue.source).not.toBe('revenue-scale')
      })

      it('does NOT mark a mid-cap just above the OLD threshold (~5 億/月) as a scale leader', () => {
        // 5e8 is 50x the old 1e7 threshold yet nowhere near 100 億 — the exact class the bug over-tagged.
        const revenue = revDim(500000000)
        expect(revenue.strong).toBe(false)
      })

      it('marks a mega cap (~1500 億/月) as a revenue-scale leader', () => {
        const revenue = revDim(150000000000) // 1.5e11 > 100 億 (1e10)
        expect(revenue.strong).toBe(true)
        expect(revenue.source).toBe('revenue-scale')
      })

      it('honours the exact 100 億 boundary (> 1e10, not >=)', () => {
        expect(revDim(10000000000).strong).toBe(false) // exactly 100 億 → not strictly greater
        expect(revDim(10000000001).strong).toBe(true) // one 元 over → scale leader
      })

      // Lock REVENUE_GROWTH_SCALE_NTD (10 億 = 1e9) independently of the 100 億 scale threshold (Codex R1).
      // 3 positive-YoY rows WITHOUT an industry avg skip the yoy-vs-industry path → the growth-scale
      // fallback (latest > 10 億) is the only path that can fire.
      const revDimGrowth = (latest) =>
        classifyStock('9990', {
          finmind: {
            revenue: [
              { revenue: latest, revenueYoY: 30 },
              { revenue: Math.round(latest * 0.95), revenueYoY: 25 },
              { revenue: Math.round(latest * 0.9), revenueYoY: 20 },
            ],
          },
        }).leaderDimensions.revenue

      it('does NOT growth-scale-fallback a positive-YoY stock below 10 億/月', () => {
        // 5 億 > old 1e6 (was strong=bug) but < new 1e9 — must not clear the growth fallback.
        const revenue = revDimGrowth(500000000)
        expect(revenue.strong).toBe(false)
      })

      it('marks a positive-YoY stock above 10 億/月 (below 100 億) via growth-scale fallback', () => {
        const revenue = revDimGrowth(5000000000) // 50 億: > 10 億 (1e9), < 100 億 (1e10)
        expect(revenue.strong).toBe(true)
        expect(revenue.source).toBe('revenue-growth-scale-fallback')
      })

      it('honours the exact 10 億 growth-fallback boundary (> 1e9, not >=)', () => {
        expect(revDimGrowth(1000000000).strong).toBe(false) // exactly 10 億 → not strictly greater
        expect(revDimGrowth(1000000001).strong).toBe(true) // one 元 over → growth-scale leader
      })
    })

    it('runs 4D scoring even when stockMeta.leader is set', () => {
      const result = classifyStock(
        '9999',
        buildStrongLeaderInput({
          stockMeta: { leader: '龍頭' },
        })
      )

      expect(result.leader).toEqual({ value: '龍頭', confidence: 'high', source: 'stock-meta' })
      expect(result.leaderDimensions.strongCount).toBe(4)
      expect(result.leaderDimensions.marketShare.strong).toBe(true)
      expect(result.leaderDimensions.profit.strong).toBe(true)
      expect(result.leaderDimensions.revenue.strong).toBe(true)
      expect(result.leaderDimensions.moat.strong).toBe(true)
    })

    it('preserves seed leader label as classification', () => {
      const result = classifyStock(
        '9999',
        buildStrongLeaderInput({
          stockMeta: { leader: '小龍頭' },
        })
      )

      expect(result.leader.value).toBe('小龍頭')
      expect(result.leader.source).toBe('stock-meta')
      expect(result.leaderDimensions.strongCount).toBe(4)
    })

    it('marks leaderSource as seed vs derived', () => {
      const seedResult = classifyStock(
        '9999',
        buildStrongLeaderInput({
          stockMeta: { leader: '龍頭' },
        })
      )
      const derivedResult = classifyStock('9998', buildStrongLeaderInput())

      expect(seedResult.leaderSource).toBe('seed')
      expect(derivedResult.leaderSource).toBe('derived')
      expect(derivedResult.leader.value).toBe('龍頭')
    })

    it('returns full 4D sidecar with marketShare/profit/revenue/moat', () => {
      const result = classifyStock('9998', buildStrongLeaderInput())

      expect(result.leaderDimensions).toMatchObject({
        marketShare: expect.objectContaining({ strong: true }),
        profit: expect.objectContaining({ strong: true }),
        revenue: expect.objectContaining({ strong: true }),
        moat: expect.objectContaining({ strong: true }),
        strength: 'full',
      })
    })

    it('classifies leader as N/A for non-company types', () => {
      const result = classifyStock('053848', { holding: { type: '權證' } })
      expect(result.leader.value).toBe('N/A')
    })

    it('uses name-keyword heuristic for unknown stock industry', () => {
      const result = classifyStock('9999', {
        holding: { name: '台灣半導體製造' },
      })
      expect(result.industry.value).toBe('半導體')
      expect(result.industry.source).toBe('name-keyword')
    })

    it('detects warrant from 6-digit code via name-keyword heuristic', () => {
      const result = classifyStock('123456', {
        holding: { name: '元大台積電購03' },
      })
      expect(result.strategy.value).toBe('權證')
      expect(result.strategy.source).toBe('name-keyword')
    })

    it('detects ETF from name keyword', () => {
      const result = classifyStock('9999', {
        holding: { name: '元大台灣50反1' },
      })
      expect(result.strategy.value).toBe('ETF/指數')
      expect(result.strategy.source).toBe('name-keyword')
    })

    it('keeps 6-digit warrants with ETF/index keywords as 權證 while keeping 006208 and 00631L as ETF', () => {
      expect(
        classifyStock('030001', { holding: { name: '測試50正2某某購01' } }).strategy.value
      ).toBe('權證')
      expect(
        classifyStock('070002', { holding: { name: '測試指數某某購02' } }).strategy.value
      ).toBe('權證')
      expect(classifyStock('006208', { holding: { name: '富邦台50' } }).strategy.value).toBe(
        'ETF/指數'
      )
      expect(classifyStock('00631L', { holding: { name: '元大台灣50正2' } }).strategy.value).toBe(
        'ETF/指數'
      )
    })
  })

  describe('mergeClassification', () => {
    it('fills missing fields from classification', () => {
      const existing = { industry: 'AI/伺服器' }
      const classification = {
        industry: { value: '半導體', confidence: 'medium', source: 'auto' },
        strategy: { value: '成長股', confidence: 'medium', source: 'auto' },
        period: { value: '中長', confidence: 'medium', source: 'auto' },
        position: { value: '核心', confidence: 'medium', source: 'auto' },
        leader: { value: '龍頭', confidence: 'medium', source: 'auto' },
      }
      const merged = mergeClassification(existing, classification)

      // Existing industry preserved
      expect(merged.industry).toBe('AI/伺服器')
      // Missing fields filled
      expect(merged.strategy).toBe('成長股')
      expect(merged.period).toBe('中長')
      expect(merged.strategySource).toBe('auto')
    })

    it('does not fill with 待分類', () => {
      const classification = {
        strategy: { value: '待分類', confidence: 'low', source: 'unresolved' },
      }
      const merged = mergeClassification({}, classification)
      expect(merged.strategy).toBeUndefined()
    })
  })
})
