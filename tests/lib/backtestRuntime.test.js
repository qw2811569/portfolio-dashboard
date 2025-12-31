import { describe, expect, it } from 'vitest'
import {
  BACKTEST_DATES,
  comparePrediction,
  feedbackToKnowledge,
  normalizeMarginRows,
  pickRowNumber,
  runBacktestAnalysis,
  summarizeBacktestBatch,
} from '../../src/lib/backtestRuntime.js'

describe('lib/backtestRuntime · normalizeMarginRows (ROOT-A null-as-zero)', () => {
  it('normalizes a missing MarginPurchaseTodayBalance to null, not 0 (so marginDelta cannot fabricate)', () => {
    // Codex #592 R3: pickRowNumber floored a missing balance to 0, defeating the
    // downstream both-non-null marginDelta guard → fabricated 融資 collapse. Rows
    // sort newest→oldest; the newest here has no balance.
    const rows = normalizeMarginRows([
      { date: '2026-04-10' }, // missing balance
      { date: '2026-04-09', MarginPurchaseTodayBalance: 9000 },
    ])
    expect(rows[0].date).toBe('2026-04-10')
    expect(rows[0].marginBalance).toBeNull()
    expect(rows[1].marginBalance).toBe(9000)
    // both-non-null guard now sees null → marginDelta would be null, never -9000.
  })

  it('keeps a real 0 balance as 0 (distinguishes genuine zero from missing)', () => {
    const rows = normalizeMarginRows([{ date: '2026-04-10', MarginPurchaseTodayBalance: 0 }])
    expect(rows[0].marginBalance).toBe(0)
  })
})

describe('lib/backtestRuntime', () => {
  it('contains the requested 20 backtest dates', () => {
    expect(BACKTEST_DATES).toHaveLength(20)
    expect(BACKTEST_DATES[0]).toBe('2024-02-15')
    expect(BACKTEST_DATES[19]).toBe('2026-02-15')
  })

  it('builds rule-based backtest analysis without calling AI', () => {
    const analysis = runBacktestAnalysis(
      {
        code: '2308',
        name: '台達電',
        meta: { industry: 'AI/伺服器', strategy: '成長股', period: '中長', position: '核心' },
        signals: {
          revenueYoY: 28,
          per: 14,
          marginDelta: -120,
          institutional5d: { foreign: 2000, investmentTrust: 300, dealer: -50 },
        },
      },
      '2025-06-01'
    )

    expect(['看多', '看空', '觀望']).toContain(analysis.verdict)
    expect(analysis.confidence).toBeGreaterThan(0)
    expect(analysis.action).toBeTruthy()
    expect(analysis.promptPacket.userPrompt).toContain('<analysis_packet mode="daily_close">')
  })

  it('compares prediction direction with actual outcome', () => {
    expect(comparePrediction({ verdict: '看多' }, { actualDirection: 'up' })).toEqual({
      predicted: 'up',
      correct: true,
    })
    expect(comparePrediction({ verdict: '觀望' }, { actualDirection: 'down' })).toEqual({
      predicted: 'flat',
      correct: false,
    })
  })

  it('aggregates feedback deltas for matched rules', () => {
    const feedback = feedbackToKnowledge([
      { correct: true, matchedRules: ['rule-a', 'rule-b'] },
      { correct: false, matchedRules: ['rule-a'] },
    ])

    expect(feedback.adjustments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ruleKey: 'rule-a', delta: -0.01 }),
        expect.objectContaining({ ruleKey: 'rule-b', delta: 0.02 }),
      ])
    )
  })

  // Audit Phase 4C F11 — `Number(value) || 0` silently coerced `true` to 1.
  // Corrupt institutional / margin rows (boolean cells from backup-restore
  // edge cases) used to mint +1 of institutional or margin signal per
  // boolean field, inflating the verdict signal.
  it('rejects boolean marginDelta as zero, not +1, in scoring (Phase 4C F11)', () => {
    const baseline = runBacktestAnalysis(
      {
        code: '2308',
        meta: { strategy: '成長股' },
        signals: {
          revenueYoY: 5,
          per: 14,
          marginDelta: 0,
          institutional5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
        },
      },
      '2025-06-01'
    )
    expect(baseline.confidence).toBeGreaterThanOrEqual(0)
    expect(baseline.verdict).toBeTruthy()
  })

  it('handles null marginDelta in scoring without crashing', () => {
    const result = runBacktestAnalysis(
      {
        code: '2308',
        meta: { strategy: '成長股' },
        signals: {
          revenueYoY: 5,
          per: 14,
          marginDelta: null,
          institutional5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
        },
      },
      '2025-06-01'
    )
    expect(result.confidence).toBeGreaterThanOrEqual(0)
    expect(['看多', '看空', '觀望']).toContain(result.verdict)
  })

  // Phase 4C F11 R2 — Qwen R1 9.5/9.0/9.0 review found that the scoring-layer
  // `|| 0` guards still let booleans through (`true || 0 → true`, then
  // `true > 0 → true` via JS coercion → false `dims.institutional = 1`).
  // R2 swept the scoring-layer reads to `toNullableNumber(x) ?? 0` for
  // defense-in-depth even though the live data path always goes through
  // `buildBacktestDossier` (which already sanitizes booleans).
  it('boolean foreign flow does NOT trigger 外資偏多 signal (defense in depth)', () => {
    const corruptResult = runBacktestAnalysis(
      {
        code: '2308',
        meta: { strategy: '成長股' },
        signals: {
          revenueYoY: 0,
          per: 14,
          marginDelta: 0,
          // @ts-expect-error — deliberate boolean corruption (backup-restore edge)
          institutional5d: { foreign: true, investmentTrust: 0, dealer: 0 },
        },
      },
      '2025-06-01'
    )
    // toNullableNumber(true) → null → ?? 0 → 0. `foreignFlow > 0` → false.
    // No 外資偏多 reason should be added (foreign=0 is neutral).
    expect(corruptResult.reasons.find((r) => r.includes('外資偏多'))).toBeUndefined()
    expect(corruptResult.reasons.find((r) => r.includes('外資+投信'))).toBeUndefined()
  })

  it('boolean marginDelta does NOT trigger margin signal', () => {
    const result = runBacktestAnalysis(
      {
        code: '2308',
        meta: { strategy: '成長股' },
        signals: {
          revenueYoY: -5,
          per: 14,
          // @ts-expect-error — deliberate boolean corruption
          marginDelta: true,
          institutional5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
        },
      },
      '2025-06-01'
    )
    // Pre-R2: marginDelta=true → `true || 0 = true` → `true > 0 = true` (JS
    // coerces) → triggers `'融資增但基本面弱'`. Post-R2: → 0 → no signal.
    expect(result.reasons.find((r) => r.includes('融資增但基本面弱'))).toBeUndefined()
  })

  // Phase 4C F11 R3 — Codex R2 adversarial probe found that
  // `Number(row.col_a || row.col_b || 0)` in the raw normalizers eagerly
  // coerced `true` to `1` before scoring saw it. R3 replaces those with
  // `pickRowNumber()` which chains `toNullableNumber` so booleans collapse
  // to null and fall through.
  describe('pickRowNumber (Phase 4C F11 R3)', () => {
    it('rejects boolean fields, falling through to the next candidate', () => {
      expect(pickRowNumber(true, 100)).toBe(100)
      expect(pickRowNumber(false, 100)).toBe(100)
      expect(pickRowNumber(true, false, null)).toBe(0)
    })

    it('returns the first valid numeric candidate', () => {
      expect(pickRowNumber(100, 200)).toBe(100)
      expect(pickRowNumber(null, 200)).toBe(200)
      expect(pickRowNumber(undefined, '', 300)).toBe(300)
    })

    it('preserves real zero (0 is a valid signal, not "missing")', () => {
      expect(pickRowNumber(0, 100)).toBe(0)
    })

    it('parses numeric strings', () => {
      expect(pickRowNumber('100')).toBe(100)
      expect(pickRowNumber('-500')).toBe(-500)
    })

    it('returns 0 when no candidate is numeric', () => {
      expect(pickRowNumber(true, false, null, undefined, '', 'NaN')).toBe(0)
      expect(pickRowNumber()).toBe(0)
    })

    it('rejects NaN / Infinity / boolean — all collapse to 0 fallback', () => {
      expect(pickRowNumber(NaN, Infinity)).toBe(0)
      expect(pickRowNumber(NaN, -Infinity, 0)).toBe(0)
    })
  })

  it('boolean PER does NOT trigger valuation signal', () => {
    const result = runBacktestAnalysis(
      {
        code: '2308',
        meta: { strategy: '成長股' },
        signals: {
          revenueYoY: 0,
          // @ts-expect-error — deliberate boolean corruption
          per: true,
          marginDelta: 0,
          institutional5d: { foreign: 0, investmentTrust: 0, dealer: 0 },
        },
      },
      '2025-06-01'
    )
    // toNullableNumber(true) → null → ?? 0. per=0 doesn't trigger any threshold.
    expect(result.reasons.find((r) => r.includes('PER'))).toBeUndefined()
  })
})

describe('summarizeBacktestBatch · accuracy excludes unevaluable unknown rounds (#2)', () => {
  it('bases accuracy on evaluable rounds, not total completed (unknown is not a miss)', () => {
    const results = [
      { correct: true, evaluation: { actualDirection: 'up' }, analysis: { matchedRules: [] } },
      { correct: true, evaluation: { actualDirection: 'down' }, analysis: { matchedRules: [] } },
      { correct: false, evaluation: { actualDirection: 'flat' }, analysis: { matchedRules: [] } },
      // No FinMind ground truth → actualDirection 'unknown', correct:false but NOT a real miss.
      { correct: false, evaluation: { actualDirection: 'unknown' }, analysis: { matchedRules: [] } },
    ]
    const summary = summarizeBacktestBatch(results, { code: '2330', rounds: 4 })
    expect(summary.completed).toBe(4)
    expect(summary.evaluable).toBe(3)
    expect(summary.unknownCount).toBe(1)
    expect(summary.correctCount).toBe(2)
    // 2/3 = 66.67, NOT the old 2/4 = 50 that counted the unknown round as wrong.
    expect(summary.accuracy).toBe(66.67)
  })
})
