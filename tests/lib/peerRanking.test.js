import { describe, expect, it } from 'vitest'
import {
  PEER_RANKING_THRESHOLD_PCT,
  calculateRelativeStrength,
  getPeerBenchmarkSnapshot,
  getPeerRankingForHolding,
  resolveSectorBenchmarkDescriptor,
} from '../../src/lib/peerRanking.js'

describe('lib/peerRanking', () => {
  it('classifies leader when stock beats industry and market beyond threshold', () => {
    expect(
      calculateRelativeStrength({
        stockChangePct: 1.2,
        industryAvgPct: 0.8,
        marketIndexPct: 0.5,
      })
    ).toEqual(
      expect.objectContaining({
        vsIndustry: 0.4,
        vsMarket: 0.7,
        rank: 'leader',
        label: '領先 0.4% (vs 產業) · 領先 0.7% (vs 大盤)',
      })
    )
  })

  it('SWEEP-22 (#44): a sub-0.05 delta shows 持平, not a self-contradictory 領先/落後 0.0%', () => {
    // vsIndustry rounds to 0.04 (2dp) but displays 0.0% (1dp). The verb must follow the displayed value.
    const result = calculateRelativeStrength({
      stockChangePct: 1.04,
      industryAvgPct: 1.0, // vsIndustry = 0.04 → "0.0%"
      marketIndexPct: 1.03, // vsMarket = 0.01 → "0.0%"
    })
    expect(result.vsIndustry).toBe(0.04)
    expect(result.label).toContain('持平 0.0% (vs 產業)')
    expect(result.label).not.toContain('領先 0.0%')
    expect(result.label).not.toContain('落後 0.0%')
  })

  it('SWEEP-22 (#44): a real magnitude keeps the 領先/落後 verb', () => {
    const result = calculateRelativeStrength({
      stockChangePct: 1.5,
      industryAvgPct: 1.0, // vsIndustry = 0.5 → 領先 0.5%
      marketIndexPct: 2.0, // vsMarket = -0.5 → 落後 0.5%
    })
    expect(result.label).toContain('領先 0.5% (vs 產業)')
    expect(result.label).toContain('落後 0.5% (vs 大盤)')
  })

  it('classifies laggard when stock trails industry and market beyond threshold', () => {
    expect(
      calculateRelativeStrength({
        stockChangePct: -1.1,
        industryAvgPct: -0.4,
        marketIndexPct: 0.2,
      })
    ).toEqual(
      expect.objectContaining({
        vsIndustry: -0.7,
        vsMarket: -1.3,
        rank: 'laggard',
      })
    )
  })

  it('classifies neutral when relative moves are mixed', () => {
    expect(
      calculateRelativeStrength({
        stockChangePct: 0.6,
        industryAvgPct: 0.1,
        marketIndexPct: 0.5,
      })
    ).toEqual(
      expect.objectContaining({
        vsIndustry: 0.5,
        vsMarket: 0.1,
        rank: 'neutral',
      })
    )
  })

  it('handles missing industry benchmark and still compares against market', () => {
    expect(
      calculateRelativeStrength({
        stockChangePct: 1.0,
        industryAvgPct: null,
        marketIndexPct: 0.3,
      })
    ).toEqual(
      expect.objectContaining({
        vsIndustry: null,
        vsMarket: 0.7,
        rank: 'leader',
        label: '領先 0.7% (vs 大盤)',
      })
    )
  })

  it('handles missing benchmark data without fabricating a comparison', () => {
    expect(
      calculateRelativeStrength({
        stockChangePct: 1.0,
        industryAvgPct: null,
        marketIndexPct: null,
      })
    ).toEqual(
      expect.objectContaining({
        vsIndustry: null,
        vsMarket: null,
        rank: 'neutral',
        label: '今日 +1.0%，缺少可比較 benchmark',
      })
    )
  })

  it('SWEEP-38c: missing-benchmark signed pct label does not show negative zero', () => {
    const result = calculateRelativeStrength({
      stockChangePct: -0.04,
      industryAvgPct: null,
      marketIndexPct: null,
    })

    expect(result.label).toContain('今日 +0.0%')
    expect(result.label).not.toContain('-0.0%')
  })

  it('treats the threshold boundary as directional', () => {
    const result = calculateRelativeStrength({
      stockChangePct: 0.8,
      industryAvgPct: 0.8 - PEER_RANKING_THRESHOLD_PCT,
      marketIndexPct: 0.8 - PEER_RANKING_THRESHOLD_PCT,
    })

    expect(result.vsIndustry).toBe(PEER_RANKING_THRESHOLD_PCT)
    expect(result.vsMarket).toBe(PEER_RANKING_THRESHOLD_PCT)
    expect(result.rank).toBe('leader')
  })

  // P5 #4 (Codex R0 design D1) — sector descriptor is the per-component
  // hook input. Pre-PR semiconductor benchmark was hardcoded 0.8% stub.
  describe('P5 #4 sector descriptor', () => {
    it('returns 0052 descriptor for semiconductor holdings', () => {
      expect(resolveSectorBenchmarkDescriptor({ industry: '半導體' })).toEqual({
        code: '0052',
        label: '半導體',
      })
    })

    it('returns null for non-semiconductor holdings', () => {
      expect(resolveSectorBenchmarkDescriptor({ industry: '金融' })).toBeNull()
    })

    it('matches 半導體設備 (semiconductor equipment) via the keyword regex', () => {
      // The regex matches the `半導體` substring, so industry strings
      // like `半導體設備` (which seed STOCK_META uses) also resolve.
      expect(resolveSectorBenchmarkDescriptor({ industry: '半導體設備' })?.code).toBe('0052')
    })

    it('returns null for empty holding (no industry signal)', () => {
      expect(resolveSectorBenchmarkDescriptor({})).toBeNull()
    })
  })

  describe('P5 #4 getPeerRankingForHolding with real benchmark inputs', () => {
    it('uses caller-supplied market + industry pct (no stubs)', () => {
      const result = getPeerRankingForHolding(
        { code: '2330', name: '台積電', industry: '半導體', changePct: 1.2 },
        {
          market: { pct: 0.5, latestDate: '2026-05-25', code: '0050', label: '大盤' },
          industry: { pct: 0.8, latestDate: '2026-05-25', code: '0052', label: '半導體' },
        }
      )
      expect(result).toEqual(
        expect.objectContaining({
          vsIndustry: 0.4,
          vsMarket: 0.7,
          industryLabel: '半導體',
          industryBenchmarkCode: '0052',
          marketBenchmarkCode: '0050',
          marketLatestDate: '2026-05-25',
          industryLatestDate: '2026-05-25',
          benchmarkSource: 'finmind',
        })
      )
    })

    it('reports null comparisons + null source when no benchmarks supplied', () => {
      const result = getPeerRankingForHolding({
        code: '2330',
        name: '台積電',
        changePct: 1.2,
      })
      expect(result).toEqual(
        expect.objectContaining({
          vsIndustry: null,
          vsMarket: null,
          industryBenchmarkCode: null,
          marketLatestDate: null,
          industryLatestDate: null,
          benchmarkSource: null,
        })
      )
    })

    it('drops industry comparison when only market benchmark is ready', () => {
      const result = getPeerRankingForHolding(
        { code: '2330', name: '台積電', industry: '半導體', changePct: 1.2 },
        {
          market: { pct: 0.5, latestDate: '2026-05-25', code: '0050', label: '大盤' },
          // industry omitted (still loading or errored)
        }
      )
      expect(result.vsMarket).toBe(0.7)
      expect(result.vsIndustry).toBeNull()
      expect(result.industryBenchmarkCode).toBeNull()
      expect(result.benchmarkSource).toBe('finmind')
    })
  })

  describe('P5 #4 getPeerBenchmarkSnapshot', () => {
    it('returns market label default when caller passes only pct', () => {
      const snap = getPeerBenchmarkSnapshot(
        { changePct: 1.0 },
        { market: { pct: 0.4, latestDate: '2026-05-25' } }
      )
      expect(snap.marketLabel).toBe('大盤')
      expect(snap.marketBenchmarkCode).toBe('0050')
      expect(snap.marketIndexPct).toBe(0.4)
    })

    it('returns null industryBenchmark when caller passes nothing for industry', () => {
      const snap = getPeerBenchmarkSnapshot({ changePct: 1.0 }, { market: { pct: 0.4 } })
      expect(snap.industryBenchmark).toBeNull()
    })
  })
})
