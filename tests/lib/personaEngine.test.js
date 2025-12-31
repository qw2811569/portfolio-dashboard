import { describe, it, expect } from 'vitest'
import {
  PERSONAS,
  selectPersona,
  scoreScalper,
  scoreSwing,
  scoreTrend,
  scoreValue,
  scoreByPersona,
  formatPersonaContext,
} from '../../src/lib/personaEngine.js'

describe('PERSONAS', () => {
  it('defines 4 personas with required fields', () => {
    const ids = Object.keys(PERSONAS)
    expect(ids).toEqual(['scalper', 'swing', 'trend', 'value'])

    for (const persona of Object.values(PERSONAS)) {
      expect(persona).toHaveProperty('id')
      expect(persona).toHaveProperty('label')
      expect(persona).toHaveProperty('horizon')
      expect(persona).toHaveProperty('horizonDays')
      expect(persona).toHaveProperty('knowledgeWeights')
      expect(persona).toHaveProperty('promptPrefix')
      expect(persona).toHaveProperty('scoringFactors')
    }
  })

  it('knowledge weights sum to ~1.0 for each persona', () => {
    for (const persona of Object.values(PERSONAS)) {
      const sum = Object.values(persona.knowledgeWeights).reduce((a, b) => a + b, 0)
      expect(sum).toBeCloseTo(1.0, 1)
    }
  })
})

describe('selectPersona', () => {
  it('returns scalper for warrants (6-digit code)', () => {
    expect(selectPersona({ code: '080585' })).toBe(PERSONAS.scalper)
  })

  it('returns scalper for warrant strategy', () => {
    expect(selectPersona({ strategy: '權證短打' })).toBe(PERSONAS.scalper)
  })

  it('returns scalper for warrant name containing 購/售', () => {
    expect(selectPersona({ name: '台達電購01' })).toBe(PERSONAS.scalper)
    expect(selectPersona({ name: '台達電售02' })).toBe(PERSONAS.scalper)
  })

  it('returns value for ETF codes', () => {
    expect(selectPersona({ code: '00637L' })).toBe(PERSONAS.value)
    expect(selectPersona({ strategy: 'ETF指數' })).toBe(PERSONAS.value)
  })

  it('returns swing for event-driven strategy', () => {
    expect(selectPersona({ strategy: '事件驅動' })).toBe(PERSONAS.swing)
  })

  it('maps period to correct persona', () => {
    expect(selectPersona({ period: '短期' })).toBe(PERSONAS.swing)
    expect(selectPersona({ period: '中期' })).toBe(PERSONAS.trend)
    expect(selectPersona({ period: '長期' })).toBe(PERSONAS.value)
    expect(selectPersona({ period: '中長期' })).toBe(PERSONAS.trend)
  })

  it('returns trend for growth/cyclical strategy', () => {
    expect(selectPersona({ strategy: '成長股' })).toBe(PERSONAS.trend)
    expect(selectPersona({ strategy: '景氣循環' })).toBe(PERSONAS.trend)
  })

  it('returns swing for turnaround/value strategy', () => {
    expect(selectPersona({ strategy: '轉機股' })).toBe(PERSONAS.swing)
  })

  it('defaults to trend when no match', () => {
    expect(selectPersona({})).toBe(PERSONAS.trend)
    expect(selectPersona()).toBe(PERSONAS.trend)
  })
})

describe('scoreScalper', () => {
  it('scores positive for volume spike + breakout', () => {
    const result = scoreScalper({ volumeRatio: 2.5, priceVs5dHigh: 1 })
    expect(result.score).toBeGreaterThan(0)
    expect(result.reasons).toContain('暴量 2.5x')
    expect(result.reasons).toContain('突破5日高')
  })

  it('penalizes warrants near expiry', () => {
    const result = scoreScalper({ daysToExpiry: 10 })
    expect(result.score).toBe(-3)
    expect(result.reasons).toContain('距到期<14天，時間衰減致命')
  })

  it('penalizes low delta', () => {
    const result = scoreScalper({ delta: 0.2 })
    expect(result.score).toBe(-2)
    expect(result.reasons).toContain('Delta太低，時間衰減致命')
  })

  it('returns correct verdict thresholds', () => {
    expect(
      scoreScalper({ volumeRatio: 3, priceVs5dHigh: 1, delta: 0.6, foreignShort5d: 1 }).verdict
    ).toBe('做多')
    expect(scoreScalper({ daysToExpiry: 5 }).verdict).toBe('做空')
    expect(scoreScalper({}).verdict).toBe('不碰')
  })
})

describe('scoreSwing', () => {
  it('scores institutional streak', () => {
    const result = scoreSwing({ institutionalStreakDays: 5 })
    expect(result.score).toBe(2)
    expect(result.reasons[0]).toContain('法人連買')
  })

  it('detects retail knife-catching', () => {
    const result = scoreSwing({ marginDelta: 100, priceChange: -3 })
    expect(result.score).toBe(-2)
    expect(result.reasons).toContain('融資增+股價跌=散戶接刀')
  })

  it('does NOT knife-catch when marginDelta is null/unknown (ROOT-A: missing ≠ 融資增)', () => {
    // The upstream marginDelta is now null (not 0) when FinMind didn't publish a
    // balance. `null > 0` is false, so an unknown margin must never mint the
    // "融資增+股價跌=散戶接刀" reason — identical to a genuine 0 here, but honest.
    const result = scoreSwing({ marginDelta: null, priceChange: -3 })
    expect(result.reasons).not.toContain('融資增+股價跌=散戶接刀')
  })
})

describe('scoreTrend', () => {
  it('scores strong revenue growth', () => {
    const result = scoreTrend({ revenueYoY: 25 })
    expect(result.score).toBeGreaterThanOrEqual(2)
  })

  it('scores institutional consensus buy', () => {
    const result = scoreTrend({ foreignBuy: 1000, trustBuy: 500 })
    expect(result.reasons).toContain('外資+投信同買')
  })

  it('penalizes high PER', () => {
    const result = scoreTrend({ per: 40 })
    expect(result.reasons).toContain('PER偏高')
  })

  it('uses the analyzed January as-of date for seasonal trend scoring', () => {
    const january = scoreTrend({ asOfDate: '2026-01-15' })
    const april = scoreTrend({ asOfDate: '2026-04-15' })

    expect(january.score).toBe(-1)
    expect(april.score).toBe(1)
  })

  it('accepts compact as-of dates for seasonal trend scoring', () => {
    const result = scoreTrend({ asOfDate: '20260115' })
    expect(result.score).toBe(-1)
  })

  it('does not fall back to the realtime month when asOfDate is missing or invalid', () => {
    expect(scoreTrend({}).score).toBe(0)
    expect(scoreTrend({ asOfDate: 'not-a-date' }).score).toBe(0)
  })
})

describe('scoreValue', () => {
  it('scores high ROE + low PBR combo', () => {
    const result = scoreValue({ roe: 18, pbr: 1.2 })
    expect(result.score).toBeGreaterThanOrEqual(4)
    expect(result.reasons).toContain('PBR低估+ROE佳')
  })

  it('penalizes high debt', () => {
    const result = scoreValue({ debtRatio: 70 })
    expect(result.reasons).toContain('負債比過高')
  })

  it('rewards dividend stability', () => {
    const result = scoreValue({ dividendYears: 10 })
    expect(result.reasons).toContain('連續配息')
  })

  // Audit Phase 1 R8 (Codex R7 P1) — missing PBR (null) must NOT be
  // coerced to 0 and trigger "PBR低估+ROE佳". Same for missing ROE, debt
  // ratio. R8 nullable-safe valuation rules require `value != null`
  // before applying.
  describe('Audit Phase 1 R8 — nullable valuation rules', () => {
    it('does NOT emit PBR低估+ROE佳 when PBR is null (data unpublished)', () => {
      const result = scoreValue({ roe: 20, pbr: null })
      expect(result.reasons).not.toContain('PBR低估+ROE佳')
    })

    it('does NOT emit PBR低估+ROE佳 when PBR is boolean false', () => {
      const result = scoreValue({ roe: 20, pbr: false })
      expect(result.reasons).not.toContain('PBR低估+ROE佳')
    })

    it('does NOT emit PBR低估+ROE佳 when ROE is null', () => {
      const result = scoreValue({ roe: null, pbr: 1.2 })
      expect(result.reasons).not.toContain('PBR低估+ROE佳')
    })

    it('does NOT emit ROE rules when ROE is null', () => {
      const result = scoreValue({ roe: null })
      expect(result.reasons.some((r) => r.startsWith('ROE'))).toBe(false)
    })

    it('does NOT emit 負債比過高 when debtRatio is null', () => {
      const result = scoreValue({ debtRatio: null })
      expect(result.reasons).not.toContain('負債比過高')
    })

    it('still emits valuation rules when all required values are real (not null)', () => {
      const result = scoreValue({ roe: 18, pbr: 1.2, debtRatio: 30 })
      expect(result.reasons).toContain('PBR低估+ROE佳')
      expect(result.reasons.some((r) => r.startsWith('ROE'))).toBe(true)
    })

    it('preserves real 0 — debtRatio: 0 is not "high debt"', () => {
      const result = scoreValue({ debtRatio: 0 })
      expect(result.reasons).not.toContain('負債比過高')
    })
  })
})

// Audit Phase 1 R8 — scoreTrend null-safety regressions
describe('scoreTrend nullable signals (Audit Phase 1 R8)', () => {
  it('does NOT emit 營收 verdict when revenueYoY is null', () => {
    const result = scoreTrend({ revenueYoY: null })
    expect(result.reasons.every((r) => !r.startsWith('營收'))).toBe(true)
  })

  it('does NOT emit 營收 verdict when revenueYoY is boolean false', () => {
    const result = scoreTrend({ revenueYoY: false })
    expect(result.reasons.every((r) => !r.startsWith('營收'))).toBe(true)
  })

  it('does NOT emit PER verdict when per is null', () => {
    const result = scoreTrend({ per: null })
    expect(result.reasons.every((r) => !r.includes('PER'))).toBe(true)
  })

  it('preserves real revenueYoY: 0 as 小幅衰退 (legitimate flat growth)', () => {
    // revenueYoY === 0 is not < 0, so no penalty. -1% to -10% is "小幅衰退".
    // 0% is between -10 and 5: no rule triggers; verify no fake 衰退 verdict.
    const result = scoreTrend({ revenueYoY: 0 })
    expect(result.reasons).not.toContain('營收大幅衰退')
    expect(result.reasons).not.toContain('營收小幅衰退')
  })

  it('does NOT emit MA trend verdicts unless ma20, ma60, and price are finite', () => {
    const missingPrice = scoreTrend({ ma20: 80, ma60: 100 })
    expect(missingPrice.reasons).not.toContain('強空頭趨勢')
    expect(missingPrice.reasons).not.toContain('空頭')

    const invalidMA = scoreTrend({ ma20: null, ma60: 100, price: 75 })
    expect(invalidMA.reasons).not.toContain('強空頭趨勢')
    expect(invalidMA.reasons).not.toContain('空頭')

    const invalidPrice = scoreTrend({ ma20: 80, ma60: 100, price: Number.NaN })
    expect(invalidPrice.reasons).not.toContain('強空頭趨勢')
    expect(invalidPrice.reasons).not.toContain('空頭')
  })

  it('still scores MA trend verdicts when ma20, ma60, and price are real numbers', () => {
    const result = scoreTrend({ ma20: 80, ma60: 100, price: 75 })
    expect(result.reasons).toContain('強空頭趨勢')
  })
})

describe('scoreByPersona', () => {
  it('dispatches to correct scoring function', () => {
    const scalperResult = scoreByPersona(PERSONAS.scalper, { volumeRatio: 2.5 })
    expect(scalperResult.reasons).toContain('暴量 2.5x')

    const valueResult = scoreByPersona(PERSONAS.value, { roe: 20 })
    expect(valueResult.reasons[0]).toContain('ROE')
  })

  it('falls back to trend for unknown persona', () => {
    const result = scoreByPersona({ id: 'unknown' }, { revenueYoY: 25 })
    expect(result.reasons).toContain('營收YoY強勁')
  })
})

describe('formatPersonaContext', () => {
  it('groups holdings by persona', () => {
    const holdings = [
      { code: '2308', meta: { strategy: '成長股', period: '中期' } },
      { code: '080585', meta: { strategy: '權證短打' } },
      { code: '00637L', meta: { strategy: 'ETF指數' } },
    ]
    const result = formatPersonaContext(holdings)
    expect(result).toContain('持股人格分組')
    expect(result).toContain('短線客')
    expect(result).toContain('價值者')
  })

  it('returns empty string for empty input', () => {
    expect(formatPersonaContext([])).toBe('')
    expect(formatPersonaContext(null)).toBe('')
  })
})
