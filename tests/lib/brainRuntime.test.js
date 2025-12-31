import { describe, expect, it } from 'vitest'
import {
  applyAuditToBrainRule,
  brainRuleSummary,
  epsStateBand,
  findHistoricalAnalogs,
  formatBrainRulesForValidationPrompt,
  grossMarginBand,
  normalizeBrainAuditConfidence,
  normalizeBrainRule,
  pnlBand,
  normalizeBrainValidationCase,
  revenueYoYBand,
  targetGapBand,
} from '../../src/lib/brainRuntime.js'

describe('SWEEP-45 · brain-rule confidence abstains when unscored (no fabricated 信心度)', () => {
  it('normalizeBrainAuditConfidence returns null for missing input, not a concrete 0', () => {
    expect(normalizeBrainAuditConfidence(null)).toBeNull()
    expect(normalizeBrainAuditConfidence(undefined)).toBeNull()
    expect(normalizeBrainAuditConfidence('')).toBeNull()
  })
  it('a real 0 confidence is preserved (distinct from unknown)', () => {
    expect(normalizeBrainAuditConfidence(0)).toBe(0)
  })
  it('a real score still normalizes', () => {
    expect(normalizeBrainAuditConfidence(0.8)).toBe(80)
    expect(normalizeBrainAuditConfidence(7)).toBe(70)
  })

  it('normalizeBrainRule keeps confidence null (does not mint Number(null)===0 into 信心1/10)', () => {
    const rule = normalizeBrainRule({ id: 'r1', text: '規則一', confidence: null })
    expect(rule.confidence).toBeNull()
  })

  it('A4 downstream: an unscored rule + null-confidence audit shows NO fabricated 信心, no 70-floor', () => {
    // The daily/weekly brain prompt used to show "信心1/10｜驗證分70" for a rule that was never
    // scored (Number(null)===0 → clamp 1; validationScore floored to 70). Confidence must stay null
    // (信心 omitted); the score must NOT be the fabricated 70 floor (it now derives from the real
    // fresh-validation staleness signal instead).
    const merged = applyAuditToBrainRule(
      { id: 'r2', text: '無評分的舊規則' }, // no confidence, no validationScore
      { id: 'r2', bucket: 'validated', confidence: null }
    )
    expect(merged.confidence).toBeNull()
    expect(merged.validationScore).not.toBe(70) // the fabricated floor is gone
    const summary = brainRuleSummary(merged, { includeMeta: true })
    expect(summary).not.toContain('信心') // no fabricated confidence for an unscored rule
  })

  it('A4: a REAL audit confidence still floors the validated score (signal preserved)', () => {
    const merged = applyAuditToBrainRule(
      { id: 'r3', text: '有評分的規則' },
      { id: 'r3', bucket: 'validated', confidence: 80 }
    )
    expect(merged.validationScore).toBeGreaterThanOrEqual(70)
  })
})

describe('lib/brainRuntime historical analogs', () => {
  it('returns top related historical analogs by sector/event/outcome cues', () => {
    const analogs = findHistoricalAnalogs(
      { code: '2330', name: '台積電', sector: '半導體' },
      {
        eventType: 'conference',
        title: '台積電法說會',
        thesis: '半導體 AI 趨勢延續',
        outcomePattern: 'positive',
      }
    )

    expect(analogs.length).toBeGreaterThan(0)
    expect(analogs[0]).toEqual(
      expect.objectContaining({
        code: expect.any(String),
        name: expect.any(String),
        thesis: expect.any(String),
      })
    )
  })
})

// Sprint 4 §5 — brain context confidence-weighted dropout.
describe('lib/brainRuntime formatBrainRulesForValidationPrompt minConfidence dropout', () => {
  const rules = [
    { id: 'r1', text: '高信心規則', confidence: 0.9 },
    { id: 'r2', text: '中等信心 (0-10 scale)', confidence: 7 },
    { id: 'r3', text: '低信心 (0-1)', confidence: 0.3 },
    { id: 'r4', text: '低信心 (0-100)', confidence: 25 },
    { id: 'r5', text: '未提供 confidence' },
    { id: 'r6', text: '邊界 1 (0-10 scale)', confidence: 1 },
    { id: 'r7', text: 'NaN confidence', confidence: NaN },
    { id: 'r8', text: '字串 confidence', confidence: '0.6' },
  ]

  it('keeps every rule when minConfidence is null', () => {
    const text = formatBrainRulesForValidationPrompt(rules, { limit: 10 })
    expect(text).toContain('r1')
    expect(text).toContain('r2')
    expect(text).toContain('r3')
    expect(text).toContain('r4')
    expect(text).toContain('r5')
  })

  it('drops rules whose normalized confidence < threshold AND drops unknown/NaN-confidence rules', () => {
    // Sprint 4 §5 R1 (Qwen + Codex review): when minConfidence is set,
    // (a) legacy rules with no confidence value are dropped, (b) NaN/
    // malformed confidence rules are dropped, (c) `confidence: 1`
    // belongs to the 1-10 scale (means LOW), not the 0-1 scale.
    const text = formatBrainRulesForValidationPrompt(rules, { limit: 10, minConfidence: 0.5 })
    expect(text).toContain('r1') // 0.9 high
    expect(text).toContain('r2') // 7/10 = 0.7
    expect(text).not.toContain('r3') // 0.3 < 0.5
    expect(text).not.toContain('r4') // 25/100 = 0.25 < 0.5
    expect(text).not.toContain('r5') // unknown
    expect(text).not.toContain('r6') // 1/10 = 0.1 (boundary fix)
    expect(text).not.toContain('r7') // NaN
    expect(text).toContain('r8') // "0.6" string parses to 0.6
  })

  it('keeps unknown-confidence rules when no threshold is set', () => {
    const text = formatBrainRulesForValidationPrompt(rules, { limit: 10 })
    expect(text).toContain('r5')
  })

  it('does not render 信心NaN/10 when confidence is malformed', () => {
    const text = formatBrainRulesForValidationPrompt([
      { id: 'bad', text: 'malformed', confidence: NaN },
    ])
    expect(text).not.toContain('信心NaN')
  })

  it('returns the empty marker when every rule is dropped', () => {
    const text = formatBrainRulesForValidationPrompt([{ id: 'low', confidence: 0.1 }], {
      limit: 10,
      minConfidence: 0.5,
    })
    expect(text).toBe('無')
  })
})

describe('lib/brainRuntime reviewOutcome direction canonicalization', () => {
  it('normalizes flat review outcomes to neutral instead of dropping them', () => {
    const normalized = normalizeBrainValidationCase({
      caseId: 'case-flat',
      code: '2330',
      name: '台積電',
      ruleKey: 'rule-flat',
      ruleText: '中性事件持平視為命中',
      fingerprint: {},
      reviewOutcome: {
        code: '2330',
        predicted: 'flat',
        actual: 'neutral',
        outcomeLabel: 'supported',
      },
    })

    expect(normalized.reviewOutcome).toEqual(
      expect.objectContaining({
        predicted: 'neutral',
        actual: 'neutral',
        outcomeLabel: 'supported',
      })
    )
  })
})

// Phase 4C F9 — band classifiers previously used raw `Number(value)` which
// converted `null`/missing → 0 (finite!) and bucketed it as `'0-15'` /
// `'flat'` / `'-5~5'` instead of `'unknown'`. R1 switches to
// `toNullableNumber` which rejects null/empty/N-A/booleans.
describe('lib/brainRuntime · band classifiers reject null/missing (Phase 4C F9)', () => {
  it('revenueYoYBand returns "unknown" for null/undefined/empty/NaN/boolean', () => {
    expect(revenueYoYBand(null)).toBe('unknown')
    expect(revenueYoYBand(undefined)).toBe('unknown')
    expect(revenueYoYBand('')).toBe('unknown')
    expect(revenueYoYBand('N/A')).toBe('unknown')
    expect(revenueYoYBand(true)).toBe('unknown')
    expect(revenueYoYBand(false)).toBe('unknown')
    // Real values still bucket correctly
    expect(revenueYoYBand(-5)).toBe('<0')
    expect(revenueYoYBand(5)).toBe('0-15')
    expect(revenueYoYBand(20)).toBe('15-30')
    expect(revenueYoYBand(40)).toBe('30+')
  })

  it('epsStateBand returns "unknown" for null/missing', () => {
    expect(epsStateBand(null)).toBe('unknown')
    expect(epsStateBand(true)).toBe('unknown')
    expect(epsStateBand(-1)).toBe('down')
    expect(epsStateBand(2)).toBe('flat')
    expect(epsStateBand(10)).toBe('up')
  })

  it('grossMarginBand returns "unknown" for null/missing/boolean', () => {
    expect(grossMarginBand(null)).toBe('unknown')
    expect(grossMarginBand('')).toBe('unknown')
    expect(grossMarginBand(true)).toBe('unknown') // Qwen R1 9.2 gap
    expect(grossMarginBand(false)).toBe('unknown')
    expect(grossMarginBand('N/A')).toBe('unknown')
    expect(grossMarginBand(20)).toBe('down')
    expect(grossMarginBand(30)).toBe('flat')
    expect(grossMarginBand(50)).toBe('up')
  })

  it('pnlBand returns "unknown" for null/missing (vs pre-R1 "-5~5" trap)', () => {
    expect(pnlBand(null)).toBe('unknown')
    expect(pnlBand(undefined)).toBe('unknown')
    expect(pnlBand(false)).toBe('unknown')
    expect(pnlBand(-20)).toBe('<-15')
    expect(pnlBand(-10)).toBe('-15~-5')
    expect(pnlBand(0)).toBe('-5~5')
    expect(pnlBand(10)).toBe('5~15')
    expect(pnlBand(20)).toBe('15+')
  })

  it('targetGapBand returns "unknown" when target or price is null/missing', () => {
    expect(targetGapBand(null, 100)).toBe('unknown')
    expect(targetGapBand(120, null)).toBe('unknown')
    expect(targetGapBand(null, null)).toBe('unknown')
    expect(targetGapBand(120, 0)).toBe('unknown') // current <= 0 guard
    expect(targetGapBand(true, 100)).toBe('unknown') // boolean guard
    expect(targetGapBand(140, 100)).toBe('>20')
    expect(targetGapBand(115, 100)).toBe('10~20')
    expect(targetGapBand(105, 100)).toBe('0~10')
    expect(targetGapBand(90, 100)).toBe('<0')
  })

  it('preserves real zero as a valid band (not unknown)', () => {
    // 0 is a real finite value — must bucket as 0-15 / flat / -5~5 / etc.
    expect(revenueYoYBand(0)).toBe('0-15')
    expect(epsStateBand(0)).toBe('flat')
    expect(pnlBand(0)).toBe('-5~5')
  })
})
