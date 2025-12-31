// @ts-check
import { describe, expect, it } from 'vitest'

import {
  computeHistoricalDividendYieldPercentile,
  computeHistoricalPbrBand,
  computeHistoricalPerBand,
  computeHistoricalYieldBand,
  resolveValuationBandPosition,
} from '../../src/lib/valuationEngine.js'

function buildPerHistory(values) {
  return values.map((per, index) => ({
    date: `${2021 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}-01`,
    per,
  }))
}

describe('lib/valuationEngine', () => {
  it('computes percentile bands from 60 monthly PER samples', () => {
    const result = computeHistoricalPerBand('9990', {
      perHistory: buildPerHistory(Array.from({ length: 60 }, (_, index) => index + 10)),
      epsTTM: 2,
    })

    expect(result).toMatchObject({
      method: 'historical-per-band',
      lowerBound: 43.6,
      midPoint: 79,
      upperBound: 114.4,
      perLow: 21.8,
      perMid: 39.5,
      perHigh: 57.2,
      sampleSize: 60,
      confidence: 'high',
    })
  })

  it('returns eps-negative when EPS_TTM is negative', () => {
    const result = computeHistoricalPerBand('2489', {
      perHistory: buildPerHistory(Array.from({ length: 60 }, (_, index) => index + 5)),
      epsTTM: -1.2,
    })

    expect(result).toMatchObject({
      method: 'eps-negative',
      lowerBound: null,
      midPoint: null,
      upperBound: null,
      sampleSize: 60,
    })
  })

  it('returns insufficient-data when PER sample count is below 24', () => {
    const result = computeHistoricalPerBand('4562', {
      perHistory: buildPerHistory(Array.from({ length: 23 }, (_, index) => index + 10)),
      epsTTM: 1.5,
    })

    expect(result).toMatchObject({
      method: 'insufficient-data',
      sampleSize: 23,
      confidence: 'low',
    })
  })

  it('dedupes daily PER rows by month before applying monthly sample labels and thresholds', () => {
    const dailyPerRows = Array.from({ length: 24 }, (_, index) => ({
      date: `2026-07-${String(index + 1).padStart(2, '0')}`,
      per: index + 10,
    }))

    const result = computeHistoricalPerBand('2330', {
      perHistory: dailyPerRows,
      epsTTM: 5,
    })

    expect(result).toMatchObject({
      method: 'insufficient-data',
      sampleSize: 1,
      confidence: 'low',
    })
    expect(result.note).toContain('1 個月')
    expect(result.note).not.toContain('月度 P/E 24')
  })

  it('returns an empty band when EPS_TTM is 0', () => {
    const result = computeHistoricalPerBand('8074', {
      perHistory: buildPerHistory([600, ...Array.from({ length: 24 }, (_, index) => index + 10)]),
      epsTTM: 0,
    })

    expect(result).toMatchObject({
      method: 'insufficient-data',
      lowerBound: null,
      midPoint: null,
      upperBound: null,
      perLow: null,
      perMid: null,
      perHigh: null,
      sampleSize: 24,
      confidence: 'low',
    })
    expect(result.note).toContain('EPS_TTM 為 0')
    expect(resolveValuationBandPosition(50, result)).toBeNull()
  })

  it('classifies current price against the computed band', () => {
    const valuation = computeHistoricalPerBand('9990', {
      perHistory: buildPerHistory(Array.from({ length: 60 }, (_, index) => index + 10)),
      epsTTM: 2,
    })

    expect(resolveValuationBandPosition(30, valuation)).toBe('below')
    expect(resolveValuationBandPosition(80, valuation)).toBe('within')
    expect(resolveValuationBandPosition(150, valuation)).toBe('above')
  })

  it('returns null position when valuation has no usable band', () => {
    const valuation = computeHistoricalPerBand('9990', {
      perHistory: [],
      epsTTM: null,
    })

    expect(resolveValuationBandPosition(50, valuation)).toBeNull()
  })
})

describe('computeHistoricalDividendYieldPercentile', () => {
  function buildYieldHistory(values) {
    return values.map((dividendYield, idx) => ({
      date: `2026-${String((idx % 12) + 1).padStart(2, '0')}-01`,
      dividendYield,
    }))
  }

  it('reports insufficient-data when sample size below 60', () => {
    const result = computeHistoricalDividendYieldPercentile('2330', {
      yieldHistory: buildYieldHistory([1.5, 1.6, 1.7]),
      currentYield: 1.7,
    })
    expect(result.method).toBe('insufficient-data')
    expect(result.percentile).toBeNull()
    expect(result.sampleSize).toBe(3)
  })

  it('computes self-percentile when 60+ samples available', () => {
    // 100 samples ranging 1.0% to 5.0% in 0.04 steps
    const samples = Array.from({ length: 100 }, (_, idx) => 1 + idx * 0.04)
    const result = computeHistoricalDividendYieldPercentile('2330', {
      yieldHistory: buildYieldHistory(samples),
      currentYield: 4.6, // near top
    })
    expect(result.method).toBe('historical-percentile')
    expect(result.sampleSize).toBe(100)
    expect(result.percentile).toBeGreaterThan(85)
    expect(result.p50).toBeCloseTo(2.96, 1)
  })

  it('returns null when currentYield missing', () => {
    const samples = Array.from({ length: 100 }, () => 2.5)
    const result = computeHistoricalDividendYieldPercentile('2330', {
      yieldHistory: buildYieldHistory(samples),
      currentYield: null,
    })
    expect(result.method).toBe('insufficient-data')
  })
})

describe('computeHistoricalPbrBand', () => {
  function buildPbrHistory(values) {
    return values.map((pbr, idx) => ({
      date: `2026-${String((idx % 12) + 1).padStart(2, '0')}-01`,
      pbr,
    }))
  }

  it('returns insufficient-data for thin samples', () => {
    const result = computeHistoricalPbrBand('2882', {
      pbrHistory: buildPbrHistory([1.0, 1.1, 1.2]),
      currentPbr: 1.2,
    })
    expect(result.method).toBe('insufficient-data')
  })

  it('computes percentile + lowerBound/midPoint/upperBound when sample sufficient', () => {
    const samples = Array.from({ length: 100 }, (_, idx) => 0.8 + idx * 0.01) // 0.8 to 1.79
    const result = computeHistoricalPbrBand('2882', {
      pbrHistory: buildPbrHistory(samples),
      currentPbr: 1.0,
      bookValuePerShare: 50,
    })
    expect(result.method).toBe('historical-percentile')
    expect(result.percentile).toBeGreaterThan(0)
    expect(result.percentile).toBeLessThan(50)
    // p20 of [0.8, 0.81, ..., 1.79] ≈ 0.998 → lowerBound = 50 * 0.998 ≈ 49.9
    expect(result.lowerBound).toBeGreaterThan(45)
    expect(result.lowerBound).toBeLessThan(55)
  })

  it('returns null bounds when bookValuePerShare missing', () => {
    const samples = Array.from({ length: 100 }, (_, idx) => 0.8 + idx * 0.01)
    const result = computeHistoricalPbrBand('2882', {
      pbrHistory: buildPbrHistory(samples),
      currentPbr: 1.0,
      bookValuePerShare: null,
    })
    expect(result.lowerBound).toBeNull()
    expect(result.midPoint).toBeNull()
    expect(result.upperBound).toBeNull()
    expect(result.percentile).toBeGreaterThan(0)
  })
})

// Phase 6.7 R3 batch 2 commit 1 (Charter P4): yield-derived price band tests.
describe('computeHistoricalYieldBand', () => {
  function buildYieldHistory(values) {
    return values.map((dividendYield, idx) => ({
      date: `2026-${String((idx % 12) + 1).padStart(2, '0')}-01`,
      dividendYield,
    }))
  }

  it('returns insufficient-data for thin samples', () => {
    const result = computeHistoricalYieldBand('2882', {
      yieldHistory: buildYieldHistory([4.0, 4.2, 3.8]),
      currentYield: 4.1,
      currentPrice: 50,
    })
    expect(result.method).toBe('insufficient-data')
    expect(result.lowerBound).toBeNull()
    expect(result.midPoint).toBeNull()
    expect(result.upperBound).toBeNull()
  })

  it('computes monotonic price bounds when sufficient samples (high yield → low price)', () => {
    // 100 samples spanning yield 3.0%-7.95% (income stock typical range).
    const samples = Array.from({ length: 100 }, (_, idx) => 3.0 + idx * 0.05)
    const result = computeHistoricalYieldBand('2882', {
      yieldHistory: buildYieldHistory(samples),
      currentYield: 5.0, // current yield 5%
      currentPrice: 50, // current price $50
    })
    expect(result.method).toBe('historical-percentile')
    // Implied DPS = 50 * 5/100 = 2.5
    // p20 of [3.0..7.95] ≈ 3.98, p50 ≈ 5.475, p80 ≈ 6.96
    // lowerBound = 2.5 / (p80 / 100) = 2.5 / 0.0696 ≈ 35.9
    // midPoint   = 2.5 / (p50 / 100) ≈ 45.7
    // upperBound = 2.5 / (p20 / 100) ≈ 62.8
    expect(result.lowerBound).toBeGreaterThan(0)
    expect(result.midPoint).toBeGreaterThan(0)
    expect(result.upperBound).toBeGreaterThan(0)
    // Critical: bounds are monotonic (yield is INVERSE to price).
    expect(result.lowerBound).toBeLessThan(result.midPoint)
    expect(result.midPoint).toBeLessThan(result.upperBound)
  })

  it('returns null bounds when currentPrice is missing', () => {
    const samples = Array.from({ length: 100 }, (_, idx) => 3.0 + idx * 0.05)
    const result = computeHistoricalYieldBand('2882', {
      yieldHistory: buildYieldHistory(samples),
      currentYield: 5.0,
      currentPrice: null,
    })
    expect(result.percentile).toBeGreaterThan(0)
    expect(result.lowerBound).toBeNull()
    expect(result.midPoint).toBeNull()
    expect(result.upperBound).toBeNull()
  })

  it('returns null bounds when currentYield is 0 (no-dividend stock)', () => {
    const samples = Array.from({ length: 100 }, (_, idx) => 3.0 + idx * 0.05)
    const result = computeHistoricalYieldBand('2882', {
      yieldHistory: buildYieldHistory(samples),
      currentYield: 0,
      currentPrice: 50,
    })
    // currentYield = 0 → method is still 'insufficient-data' because the
    // function uses `current == null` check (Number(0) is not null but
    // the guard `current > 0` in canDerivePrice prevents derivation).
    // Either way, no fabricated bounds.
    expect(result.lowerBound).toBeNull()
    expect(result.midPoint).toBeNull()
    expect(result.upperBound).toBeNull()
  })

  it('returns null bounds when currentYield is negative (impossible/error data)', () => {
    const samples = Array.from({ length: 100 }, (_, idx) => 3.0 + idx * 0.05)
    const result = computeHistoricalYieldBand('2882', {
      yieldHistory: buildYieldHistory(samples),
      currentYield: -1,
      currentPrice: 50,
    })
    expect(result.lowerBound).toBeNull()
    expect(result.midPoint).toBeNull()
    expect(result.upperBound).toBeNull()
  })

  it('preserves percentile metadata even when bounds are null (caller can still show "below p20" etc)', () => {
    const samples = Array.from({ length: 100 }, (_, idx) => 3.0 + idx * 0.05)
    const result = computeHistoricalYieldBand('2882', {
      yieldHistory: buildYieldHistory(samples),
      currentYield: 5.0,
      currentPrice: null,
    })
    expect(result.percentile).toBeGreaterThan(0)
    expect(result.p20).toBeGreaterThan(0)
    expect(result.p50).toBeGreaterThan(0)
    expect(result.p80).toBeGreaterThan(0)
    expect(result.sampleSize).toBe(100)
  })
})
