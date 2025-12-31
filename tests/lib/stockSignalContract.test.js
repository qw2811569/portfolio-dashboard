// @ts-check
import { describe, expect, it } from 'vitest'
import {
  STOCK_SIGNAL_CONVICTION_HIGH_LIMIT,
  STOCK_SIGNAL_FALLBACK_BATCH_FAILED,
  STOCK_SIGNAL_FALLBACK_CONTRACT_DISABLED,
  STOCK_SIGNAL_FALLBACK_MISSING_BLOCK,
  STOCK_SIGNAL_FALLBACK_NOT_RUN,
  STOCK_SIGNAL_FALLBACK_REASONS,
  STOCK_SIGNAL_FALLBACK_TIMEOUT,
  STOCK_SIGNAL_PENDING_VERDICT,
  detectForbiddenProse,
  normalizeStockSignalConvictionTier,
  normalizeStockSignalRow,
  readStockSignalConvictionGateState,
  resolveStockSignalFallbackCopy,
  sanitizeVerdictHedge,
} from '../../src/lib/stockSignalContract.js'

describe('resolveStockSignalFallbackCopy', () => {
  it('returns timeout copy when analysisStatus is failed', () => {
    expect(resolveStockSignalFallbackCopy({ analysisStatus: 'failed', hasInsight: false })).toEqual(
      {
        verdict: STOCK_SIGNAL_FALLBACK_TIMEOUT,
        reason: STOCK_SIGNAL_FALLBACK_REASONS.TIMEOUT,
      }
    )
  })

  it('returns timeout copy when aiError present and no insight', () => {
    expect(
      resolveStockSignalFallbackCopy({
        aiError: { message: 'AI 分析逾時，請稍後再試。', code: '20' },
        hasInsight: false,
      })
    ).toEqual({
      verdict: STOCK_SIGNAL_FALLBACK_TIMEOUT,
      reason: STOCK_SIGNAL_FALLBACK_REASONS.TIMEOUT,
    })
  })

  it('returns contract-disabled copy when contract is explicitly disabled', () => {
    expect(
      resolveStockSignalFallbackCopy({
        stockSignalMeta: { contractEnabled: false, source: 'disabled-by-flag' },
      })
    ).toEqual({
      verdict: STOCK_SIGNAL_FALLBACK_CONTRACT_DISABLED,
      reason: STOCK_SIGNAL_FALLBACK_REASONS.CONTRACT_DISABLED,
    })
  })

  it('returns missing-block copy when analysisStatus is partial', () => {
    expect(
      resolveStockSignalFallbackCopy({
        analysisStatus: 'partial',
        hasInsight: true,
        stockSignalMeta: { contractEnabled: true, source: 'missing-stock-signals-block' },
      })
    ).toEqual({
      verdict: STOCK_SIGNAL_FALLBACK_MISSING_BLOCK,
      reason: STOCK_SIGNAL_FALLBACK_REASONS.MISSING_BLOCK,
    })
  })

  it('returns missing-block copy when meta source flags missing block (no status)', () => {
    expect(
      resolveStockSignalFallbackCopy({
        hasInsight: true,
        stockSignalMeta: { contractEnabled: true, source: 'missing-stock-signals-block' },
      })
    ).toEqual({
      verdict: STOCK_SIGNAL_FALLBACK_MISSING_BLOCK,
      reason: STOCK_SIGNAL_FALLBACK_REASONS.MISSING_BLOCK,
    })
  })

  it('returns not-run copy when status is pending', () => {
    expect(resolveStockSignalFallbackCopy({ analysisStatus: 'pending' })).toEqual({
      verdict: STOCK_SIGNAL_FALLBACK_NOT_RUN,
      reason: STOCK_SIGNAL_FALLBACK_REASONS.NOT_RUN,
    })
  })

  it('returns not-run copy for empty report (no insight, no error, no status)', () => {
    expect(resolveStockSignalFallbackCopy({})).toEqual({
      verdict: STOCK_SIGNAL_FALLBACK_NOT_RUN,
      reason: STOCK_SIGNAL_FALLBACK_REASONS.NOT_RUN,
    })
  })

  it('falls back to legacy pending verdict when insight exists but no other signal', () => {
    expect(resolveStockSignalFallbackCopy({ hasInsight: true })).toEqual({
      verdict: STOCK_SIGNAL_PENDING_VERDICT,
      reason: STOCK_SIGNAL_FALLBACK_REASONS.LEGACY,
    })
  })

  it('keeps legacy reason when meta lacks contractEnabled (undefined ≠ explicit false)', () => {
    expect(
      resolveStockSignalFallbackCopy({
        hasInsight: true,
        stockSignalMeta: { source: 'ai-stock-signals' },
      }).reason
    ).toBe(STOCK_SIGNAL_FALLBACK_REASONS.LEGACY)
  })

  it('treats empty aiError.message the same as no error (degrades to not-run)', () => {
    expect(
      resolveStockSignalFallbackCopy({ aiError: { message: '' }, hasInsight: false }).reason
    ).toBe(STOCK_SIGNAL_FALLBACK_REASONS.NOT_RUN)
  })

  it('prioritises failed status over partial when both implied', () => {
    expect(
      resolveStockSignalFallbackCopy({
        analysisStatus: 'failed',
        aiError: { message: 'timed out' },
        stockSignalMeta: { contractEnabled: true, source: 'missing-stock-signals-block' },
        hasInsight: false,
      }).reason
    ).toBe(STOCK_SIGNAL_FALLBACK_REASONS.TIMEOUT)
  })

  // SWEEP-29 (#50): the motivating fix — a hard batch/parse failure (which inferAnalysisStatus also
  // reports as status 'failed' when zero valid rows) must show「AI 分析失敗 · 點重試」, not timeout.
  it.each(['ai-batch-failed', 'stock-signals-parse-failed'])(
    "returns batch-failed copy (not timeout) when status is 'failed' and meta source is %s",
    (source) => {
      const result = resolveStockSignalFallbackCopy({
        analysisStatus: 'failed',
        stockSignalMeta: { contractEnabled: true, source },
        hasInsight: false,
      })
      expect(result.reason).toBe(STOCK_SIGNAL_FALLBACK_REASONS.BATCH_FAILED)
      expect(result.reason).not.toBe(STOCK_SIGNAL_FALLBACK_REASONS.TIMEOUT)
      expect(result.verdict).toBe(STOCK_SIGNAL_FALLBACK_BATCH_FAILED)
    }
  )

  // SWEEP-29 (#50 · Codex R1): lock the FULL {status × source × contractEnabled} precedence so the
  // reorder can't silently drift. Order = disabled → batch/parse-failed → generic-failed → partial →
  // pending. Cells marked (unreachable) are pinned deliberately — no producer emits them today.
  const R = STOCK_SIGNAL_FALLBACK_REASONS
  it.each([
    ['failed + no source → timeout', { analysisStatus: 'failed' }, R.TIMEOUT],
    [
      'failed + missing-block source → timeout (failed beats missing)',
      { analysisStatus: 'failed', stockSignalMeta: { source: 'missing-stock-signals-block' } },
      R.TIMEOUT,
    ],
    [
      'failed + ai-batch-failed → batch-failed (the fix)',
      { analysisStatus: 'failed', stockSignalMeta: { source: 'ai-batch-failed' } },
      R.BATCH_FAILED,
    ],
    [
      'partial + ai-batch-failed → batch-failed (reachable: split batch, all rows failed)',
      { analysisStatus: 'partial', stockSignalMeta: { source: 'ai-batch-failed' } },
      R.BATCH_FAILED,
    ],
    [
      'partial + missing-block → missing-block',
      { analysisStatus: 'partial', stockSignalMeta: { source: 'missing-stock-signals-block' } },
      R.MISSING_BLOCK,
    ],
    [
      'pending + ai-batch-failed → batch-failed (unreachable, pinned)',
      { analysisStatus: 'pending', stockSignalMeta: { source: 'ai-batch-failed' } },
      R.BATCH_FAILED,
    ],
    [
      'contractEnabled:false + ai-batch-failed → contract-disabled (disabled wins; unreachable, pinned)',
      { stockSignalMeta: { contractEnabled: false, source: 'ai-batch-failed' } },
      R.CONTRACT_DISABLED,
    ],
    ['pending + no source → not-run', { analysisStatus: 'pending' }, R.NOT_RUN],
  ])('precedence matrix: %s', (_label, input, expectedReason) => {
    expect(resolveStockSignalFallbackCopy({ hasInsight: false, ...input }).reason).toBe(expectedReason)
  })
})

// Sprint 4 §1 R1 (Codex review) — structured conviction tier on
// STOCK_SIGNALS rows.
describe('normalizeStockSignalConvictionTier', () => {
  it('passes through canonical values', () => {
    expect(normalizeStockSignalConvictionTier('high')).toBe('high')
    expect(normalizeStockSignalConvictionTier('medium')).toBe('medium')
    expect(normalizeStockSignalConvictionTier('low')).toBe('low')
  })

  it('maps Chinese synonyms to canonical tiers', () => {
    expect(normalizeStockSignalConvictionTier('高信心')).toBe('high')
    expect(normalizeStockSignalConvictionTier('中信心')).toBe('medium')
    expect(normalizeStockSignalConvictionTier('低信心')).toBe('low')
  })

  it('maps 🔴/🟡/🟢 emoji markers to canonical tiers', () => {
    expect(normalizeStockSignalConvictionTier('🔴 高信心')).toBe('high')
    expect(normalizeStockSignalConvictionTier('🟡 中信')).toBe('medium')
    expect(normalizeStockSignalConvictionTier('🟢 低信')).toBe('low')
  })

  it('returns empty string when value is unrecognized or missing', () => {
    expect(normalizeStockSignalConvictionTier('')).toBe('')
    expect(normalizeStockSignalConvictionTier(null)).toBe('')
    expect(normalizeStockSignalConvictionTier('whatever')).toBe('')
  })
})

describe('normalizeStockSignalRow conviction surface', () => {
  it('accepts convictionTier and surfaces the canonical value', () => {
    const row = normalizeStockSignalRow({
      code: '2330',
      signal: '順風 · 加碼有理',
      verdict: '月營收連3月正成長',
      convictionTier: 'high',
    })
    expect(row?.convictionTier).toBe('high')
  })

  it('falls back to conviction/confidenceTier aliases', () => {
    expect(
      normalizeStockSignalRow({
        code: '2330',
        signal: '順風 · 加碼有理',
        verdict: 'x',
        conviction: '🟡',
      })?.convictionTier
    ).toBe('medium')
    expect(
      normalizeStockSignalRow({
        code: '2330',
        signal: '順風 · 加碼有理',
        verdict: 'x',
        confidenceTier: 'low',
      })?.convictionTier
    ).toBe('low')
  })

  it('defaults to empty string when no conviction field is provided', () => {
    const row = normalizeStockSignalRow({
      code: '2330',
      signal: '順風 · 加碼有理',
      verdict: 'x',
    })
    expect(row?.convictionTier).toBe('')
  })
})

describe('forbidden prose detection', () => {
  it('flags AI 不確定 in stock verdict', () => {
    const row = normalizeStockSignalRow({
      code: '2330',
      name: '台積電',
      signal: '順風 · 加碼有理',
      verdict: 'AI 不確定後續走勢，建議觀望',
      coverageStatus: 'ok',
      convictionTier: 'medium',
    })
    expect(row?.qualityWarning).toContain('AI 不確定')
  })

  it('sanitizes the 8227 exact AI不確定 regression while preserving raw verdict', () => {
    const verdict = '外資5日小幅買超90,211，但僅4月營收且PER81偏高，AI不確定，按計畫檢查。'
    const row = normalizeStockSignalRow(
      {
        code: '8227',
        name: '巨有科技',
        signal: '穩 · 按計畫檢查',
        verdict,
        coverageStatus: 'ok',
        convictionTier: 'medium',
      },
      { instrumentType: '股票' }
    )

    expect(row?.verdict).toBe('外資5日小幅買超90,211，但僅4月營收且PER81偏高，按計畫檢查。')
    expect(row?.verdict).not.toContain('AI不確定')
    expect(row?.rawVerdict).toBe(verdict)
    expect(row?.qualityWarning).toContain('AI不確定')
  })

  it('sanitizes spaced AI 不確定 variant from stock verdicts', () => {
    const verdict = '外資買超但估值偏高，AI 不確定，按計畫檢查。'
    const row = normalizeStockSignalRow(
      {
        code: '8227',
        name: '巨有科技',
        verdict,
      },
      { instrumentType: '股票' }
    )

    expect(row?.verdict).not.toMatch(/AI ?不確定/)
    expect(row?.rawVerdict).toBe(verdict)
    expect(row?.qualityWarning).toContain('AI 不確定')
  })

  it.each([
    ['AI不確定', 'plain literal'],
    ['AI\u00a0不\u00a0確定', 'NBSP both sides'],
    ['AI\u3000不確定', 'full-width space between AI and 不'],
    ['AI不\u3000確定', 'full-width space between 不 and 確定'],
    ['AI 不 確定', 'regular spaces between all chars'],
  ])('sanitizes Unicode whitespace variants: %s (%s)', (input) => {
    const sanitized = sanitizeVerdictHedge(`${input}，按計畫檢查。`, {
      instrumentType: '股票',
    })

    expect(sanitized.verdict).not.toMatch(/AI[\s\u00a0\u3000]*不[\s\u00a0\u3000]*確定(?!性)/u)
    expect(sanitized.sanitized).toBe(true)
  })

  it.each([
    ['AI\u200b不確定', 'ZWSP (U+200B)'],
    ['AI\u200c不確定', 'ZWNJ (U+200C)'],
    ['AI\u200d不確定', 'ZWJ (U+200D)'],
    ['AI\ufeff不確定', 'BOM (U+FEFF)'],
    ['AI\u2060不確定', 'Word Joiner (U+2060)'],
    ['AI\u180e不確定', 'Mongolian VS (U+180E)'],
    ['AI\u1160不確定', 'Hangul Filler (U+1160)'],
    ['AI\u00ad不確定', 'Soft Hyphen (U+00AD)'],
    ['AI\u034f不確定', 'Combining Grapheme Joiner (U+034F)'],
    ['AI不\u061c確定', 'Arabic Letter Mark (U+061C)'],
    ['AI不\ufe0f確定', 'Variation Selector-16 (U+FE0F)'],
  ])('sanitizes invisible/format char variant: %s (%s)', (input) => {
    const sanitized = sanitizeVerdictHedge(`${input}，按計畫檢查。`, {
      instrumentType: '股票',
    })

    expect(sanitized.verdict).not.toMatch(/AI.*不.*確定/u)
    expect(sanitized.hits).toContain('AI不確定')
    expect(sanitized.sanitized).toBe(true)
  })

  it.each([
    ['AI\ufeff不確定', 'BOM (U+FEFF)'],
    ['AI\u2060不確定', 'Word Joiner (U+2060)'],
    ['AI\ufff9不確定', 'Interlinear Annotation Anchor (U+FFF9)'],
    ['AI\ufffa不確定', 'Interlinear Annotation Separator (U+FFFA)'],
    ['AI\ufffb不確定', 'Interlinear Annotation Terminator (U+FFFB)'],
    ['AI\u0600不確定', 'Arabic Number Sign (U+0600)'],
    ['AI\u0601不確定', 'Arabic Sign Sanah (U+0601)'],
    ['AI\u{13430}不確定', 'Egyptian Hieroglyph Vertical Joiner (U+13430)'],
  ])('sanitizes Cf format-category variant: %s (%s)', (input) => {
    const sanitized = sanitizeVerdictHedge(`${input}，按計畫檢查。`, {
      instrumentType: '股票',
    })

    expect(sanitized.verdict).not.toMatch(/AI.*不.*確定/u)
    expect(sanitized.hits).toContain('AI不確定')
    expect(sanitized.sanitized).toBe(true)
  })

  it.each([
    ['AI不確定性', 'baseline preserve'],
    ['AI\u200b不確定性', 'ZWSP preserve'],
    ['AI\u2060不確定性', 'Word Joiner preserve'],
  ])('preserves AI不確定性 even with invisible chars: %s (%s)', (input) => {
    const sanitized = sanitizeVerdictHedge(`量化模型呈現 ${input} 升高，按計畫檢查。`, {
      instrumentType: '股票',
    })

    expect(sanitized.verdict).toContain('AI不確定性')
    expect(sanitized.sanitized).toBe(false)
  })

  it('detects forbidden AI不確定 prose through zero-width format chars', () => {
    expect(detectForbiddenProse('AI不\u200b確定，按計畫檢查。', '股票')).toContain('AI不確定')
    expect(detectForbiddenProse('量化模型呈現 AI\u200b不確定性升高。', '股票')).toEqual([])
  })

  it('detectForbiddenProse normalizes Word Joiner', () => {
    expect(detectForbiddenProse('AI\u2060不確定，按計畫檢查。', '股票')).toContain('AI不確定')
  })

  it('detectForbiddenProse normalizes U+FFF9 Cf non-DICP', () => {
    expect(detectForbiddenProse('AI\ufff9不確定的市況', '股票')).toContain('AI不確定')
  })

  it.each([
    ['難以判斷', '股票'],
    ['難以判斷市場走勢', '股票'],
  ])('detects 難以判斷 forbidden hedge: %s', (input, type) => {
    expect(detectForbiddenProse(input, type)).toContain('難以判斷')
  })

  it('preserves 難以判斷 in warrant', () => {
    expect(detectForbiddenProse('難以判斷', '權證')).toEqual([])
  })

  it('documents AI不<combining mark>確定 as out-of-scope', () => {
    const sanitized = sanitizeVerdictHedge('AI不\u0301確定，按計畫檢查。', {
      instrumentType: '股票',
    })

    expect(sanitized.verdict).toContain('AI不\u0301確定')
    expect(sanitized.hits).toEqual([])
    expect(sanitized.sanitized).toBe(false)
  })

  it('preserves legitimate Vietnamese and Thai marks in verdicts', () => {
    const multilingual = '越南公司 Vie\u0302\u0323t Nam Holdings 與 หุ้นไทย ROE 8.7%'
    const sanitized = sanitizeVerdictHedge(multilingual, { instrumentType: '股票' })

    expect(sanitized.verdict).toContain('Việt Nam')
    expect(sanitized.verdict).toContain('หุ้นไทย')
    expect(sanitized.sanitized).toBe(false)
  })

  it('handles AI 不確定 near end of long verdict before capping', () => {
    const verdict =
      '今日法人買超3000，外資自營皆轉多，技術面 KD 金叉 + MACD 翻紅，融資減幅 -2% 結構轉強，量價結構轉強，籌碼續航改善，資金面續航強，AI 不確定。'
    const row = normalizeStockSignalRow(
      {
        code: '2330',
        name: '台積電',
        signal: '穩 · 按計畫檢查',
        verdict,
        coverageStatus: 'ok',
        convictionTier: 'medium',
      },
      { instrumentType: '股票' }
    )

    expect(row?.verdict).not.toMatch(/AI[\s\u00a0\u3000]*不[\s\u00a0\u3000]*確.*$/u)
    expect(row?.qualityWarning).toBeTruthy()
    expect(row?.rawVerdict).toContain('AI 不確定')
  })

  it('trims awkward suffix after stripping AI不確定的解讀', () => {
    const sanitized = sanitizeVerdictHedge('AI不確定的解讀，按計畫檢查。', {
      instrumentType: '股票',
    })

    expect(sanitized.verdict).not.toMatch(/^的/)
    expect(sanitized.verdict).not.toMatch(/AI[\s\u00a0\u3000]*不[\s\u00a0\u3000]*確定(?!性)/u)
  })

  it('falls back when stripped dangling suffix is too short to be useful', () => {
    const sanitized = sanitizeVerdictHedge('AI不確定的，', { instrumentType: '股票' })

    expect(sanitized.verdict).toBe('暫無高信心結論，按計畫檢查。')
  })

  it('falls back when stripping AI不確定 leaves no usable verdict', () => {
    const verdict = 'AI不確定'
    const row = normalizeStockSignalRow(
      {
        code: '8227',
        name: '巨有科技',
        verdict,
      },
      { instrumentType: '股票' }
    )

    expect(row?.verdict).toBe('暫無高信心結論，按計畫檢查。')
    expect(row?.rawVerdict).toBe(verdict)
    expect(row?.qualityWarning).toContain('AI不確定')
  })

  it('flags 3013 verdict with AI不確定 followed by colon', () => {
    const row = normalizeStockSignalRow(
      {
        code: '3013',
        name: '晟銘電',
        verdict: 'AI不確定：今日-5.79%、累計轉負，自營5日連賣，外資小買難抵賣壓，按計畫控管風險。',
        coverageStatus: 'ok',
      },
      { instrumentType: '股票' }
    )
    expect(row?.qualityWarning).toContain('AI不確定')
  })

  it('flags 8227 verdict with AI 不確定 at end of sentence', () => {
    const row = normalizeStockSignalRow(
      {
        code: '8227',
        name: '巨有科技',
        verdict: '外資自營小幅買超，估值偏高但動能尚在，依持倉計畫檢查；AI 不確定。',
        coverageStatus: 'ok',
      },
      { instrumentType: '股票' }
    )
    expect(row?.qualityWarning).toMatch(/AI ?不確定/)
  })

  it('flags 真實 6862 line 10 with 「不確定」 quoted form', () => {
    const row = normalizeStockSignalRow({
      code: '6862',
      name: '三集瑞-KY',
      verdict: '大盤 -1.33% 下單檔接近漲停，但我「不確定」催化來源，無法確認是真突破還是一日行情。',
      coverageStatus: 'ok',
      convictionTier: 'medium',
    })
    expect(row?.qualityWarning).toBeDefined()
    expect(row?.qualityWarning).toMatch(/不確定/)
    expect(row?.qualityWarning).toContain('無法確認')
  })

  it('flags 真實 8227 line 39 with 缺營收動能資料 (raw, not cleaned)', () => {
    const row = normalizeStockSignalRow({
      code: '8227',
      name: '巨有科技',
      verdict: '累計+48.7%且外資自營小幅買超，但PER 81.2偏高，缺營收動能資料，按計畫檢查。',
      coverageStatus: 'ok',
      convictionTier: 'medium',
    })
    expect(row?.qualityWarning).toBeDefined()
    expect(row?.qualityWarning).toMatch(/缺.*資料/)
    expect(row?.qualityWarning?.match(/缺營收動能資料/g)).toHaveLength(1)
  })

  it('flags 8227 verdict containing 缺營收數據 (new stem 數據 not 資料)', () => {
    const row = normalizeStockSignalRow(
      {
        code: '8227',
        name: '巨有科技',
        verdict: '外資自營小幅買超、累計+48.7%，但PER 81.2偏高且缺營收數據，按計畫檢查。',
        coverageStatus: 'ok',
      },
      { instrumentType: '股票' }
    )
    expect(row?.qualityWarning).toBeDefined()
    expect(row?.qualityWarning).toMatch(/缺營收數據/)
  })

  it('flags 未提供 + 訊息/資訊 stem combinations', () => {
    expect(detectForbiddenProse('未提供月營收資訊', '股票')).toContain('未提供月營收資訊')
    expect(detectForbiddenProse('營收訊息不足', '股票')).toContain('營收訊息不足')
    expect(detectForbiddenProse('未提供ROE資訊', '股票')).toContain('未提供ROE資訊')
    expect(detectForbiddenProse('缺ROE數據', '股票')).toContain('缺ROE數據')
    expect(detectForbiddenProse('缺季度ROE數據', '股票')).toContain('缺季度ROE數據')
    expect(detectForbiddenProse('無 EPS 可用', '股票')).toContain('無 EPS 可用')
    expect(detectForbiddenProse('缺季財報', '股票')).toContain('缺季財報')
    expect(detectForbiddenProse('沒有季財務資訊', '股票')).toContain('沒有季財務資訊')
  })

  it('flags suffix and compact missing-data stem combinations', () => {
    expect(detectForbiddenProse('營收數字未提供', '股票')).toContain('營收數字未提供')
    expect(detectForbiddenProse('月營收資訊不足', '股票')).toContain('月營收資訊不足')
    expect(detectForbiddenProse('營收不足', '股票')).toContain('營收不足')
    expect(detectForbiddenProse('ROE資料不足', '股票')).toContain('ROE資料不足')
    expect(detectForbiddenProse('季度ROE不足', '股票')).toContain('季度ROE不足')
    expect(detectForbiddenProse('缺 ROE 數據', '股票')).toContain('缺 ROE 數據')
    expect(detectForbiddenProse('ROE 資料不足', '股票')).toContain('ROE 資料不足')
  })

  it('flags 營收動能不足 (domain + 不足 without data noun)', () => {
    expect(
      detectForbiddenProse('外資自營小幅買超，但營收動能不足，按計畫檢查。', '股票')
    ).toContain('營收動能不足')
  })

  it('flags ROE 數據缺 (noun-first, verb-last)', () => {
    expect(detectForbiddenProse('PER 偏高且 ROE 數據缺，留意風險。', '股票')).toEqual(
      expect.arrayContaining([expect.stringMatching(/ROE.*缺|數據缺/)])
    )
  })

  it('flags quarterly ROE 不足 (ASCII domain)', () => {
    expect(detectForbiddenProse('quarterly ROE 不足，難評估獲利能力。', '股票')).toEqual(
      expect.arrayContaining([expect.stringMatching(/ROE.*不足/i)])
    )
  })

  it('flags prompt-forbidden 沒有 missing-data variants', () => {
    expect(detectForbiddenProse('沒有營收數據', '股票')).toContain('沒有營收數據')
    expect(detectForbiddenProse('沒有月營收資訊', '股票')).toContain('沒有月營收資訊')
    expect(detectForbiddenProse('沒有ROE資料', '股票')).toContain('沒有ROE資料')
    expect(detectForbiddenProse('ROE資料沒有提供', '股票')).toContain('ROE資料沒有提供')
    expect(detectForbiddenProse('營收數據沒有提供', '股票')).toContain('營收數據沒有提供')
    expect(detectForbiddenProse('月營收沒有提供', '股票')).toContain('月營收沒有提供')
  })

  it('does NOT over-match neutral 數據 phrases', () => {
    expect(detectForbiddenProse('查 FinMind 資料庫', '股票')).toEqual([])
    expect(detectForbiddenProse('其它數據點', '股票')).toEqual([])
    expect(detectForbiddenProse('跳空缺口回補營收數據轉強，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('缺口收斂營收數據轉強，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('沒有惡化ROE資料仍新鮮，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('季EPS=2.5 ROE=8.7%', '股票')).toEqual([])
    expect(detectForbiddenProse('ROE=8.7%', '股票')).toEqual([])
    expect(detectForbiddenProse('季財務 unpublished · 期待 5/15 公布', '股票')).toEqual([])
    expect(detectForbiddenProse('季財務 2026Q1 季EPS=2.5 ROE=8.7%', '股票')).toEqual([])
    expect(
      detectForbiddenProse('ROE 不可計算（2026Q1 財報已公布 · 資產負債表未公布）', '股票')
    ).toEqual([])
    expect(detectForbiddenProse('ROE 不可計算（2026Q1 淨利欄缺）', '股票')).toEqual([])
    expect(detectForbiddenProse('ROE 不可計算（2026Q1 資產負債表股東權益欄缺）', '股票')).toEqual(
      []
    )
    expect(detectForbiddenProse('ROE 不可計算（2026Q1 股東權益為負）', '股票')).toEqual([])
    expect(
      detectForbiddenProse('ROE 不可計算（2025Q4 淨利 vs 2026Q1 股東權益 季別不對齊）', '股票')
    ).toEqual([])
    expect(detectForbiddenProse('總資產=86.6T 股東權益=59.3T 負債比=31.5%', '股票')).toEqual([])
    expect(detectForbiddenProse('營業CF=698B 投資CF=-356B 融資CF=-119B', '股票')).toEqual([])
    expect(
      detectForbiddenProse('現金流量表 2026Q1 期末現金=1.5T · 缺營業CF/投資CF/融資CF', '股票')
    ).toEqual([])
    expect(
      detectForbiddenProse(
        '資產負債表 2026Q1 股東權益比=68.5% · 缺總資產/總負債/股東權益/負債比',
        '股票'
      )
    ).toEqual([])
    expect(
      detectForbiddenProse(
        '月營收 2026-05 publish window 6/1-10 · 以 2026-04 (revenue=272523000, YoY=25.3%) 為最新',
        '股票'
      )
    ).toEqual([])
  })

  it('keeps PR beta partial-data taxonomy allowed without hedge wording', () => {
    const allowedVerdicts = [
      'ROE 不可計算（2025Q4 淨利 vs 2026Q1 股東權益 季別不對齊）；先看 EPS 與現金流。',
      '季財務 unpublished · 期待 5/15 公布，先按既有計畫檢查。',
      '資產負債表 2026Q1 股東權益比=68.5% · 缺總資產/總負債/股東權益/負債比。',
      '現金流量表 2026Q1 期末現金=1.5T · 缺營業CF/投資CF/融資CF。',
    ]

    for (const verdict of allowedVerdicts) {
      const row = normalizeStockSignalRow(
        {
          code: '8227',
          name: '巨有科技',
          verdict,
        },
        { instrumentType: '股票' }
      )
      expect(row?.verdict).toBe(verdict)
      expect(row?.rawVerdict).toBeUndefined()
      expect(row?.qualityWarning).toBeUndefined()
    }
  })

  it('does NOT treat ordinary insufficiency before later data nouns as missing-data prose', () => {
    expect(detectForbiddenProse('短線動能不足但法人數據轉強，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('資金不足但籌碼資料仍支持，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('無從得知籌碼資料，但法人數據轉強。', '股票')).toEqual([])
    expect(detectForbiddenProse('營收不足以扭轉法人賣超，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('營收不足但法人買超，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('月營收不足但趨勢向上，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('季度ROE不足但年增率佳，按計畫檢查。', '股票')).toEqual([])
  })

  it('does NOT over-match neutral 訊號/訂單 domain prose', () => {
    expect(detectForbiddenProse('籌碼訊號轉強，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('籌碼訊號不足但法人數據轉強，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('ROE不足但法人買超，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('ROE資料且沒有惡化，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('營收數據且缺口收斂，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('營收資料且不足以扭轉法人賣超，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('訂單能見度回升，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('訂單不足拖累營收，按計畫檢查。', '股票')).toEqual([])
    expect(detectForbiddenProse('訂單數據轉強，按計畫檢查。', '股票')).toEqual([])
  })

  it('does NOT flag 不足以撐起反彈 (不足以 是 different word)', () => {
    expect(detectForbiddenProse('今日成交量不足以撐起反彈', '股票')).toEqual([])
  })

  it('does NOT flag 成交量不足 / 資金不足 (not in domain list)', () => {
    expect(detectForbiddenProse('今日成交量不足', '股票')).toEqual([])
    expect(detectForbiddenProse('資金不足追價', '股票')).toEqual([])
  })

  it('still flags noun-qualified 訊號/訂單 missing-data prose', () => {
    expect(detectForbiddenProse('訊號資料不足，按計畫檢查。', '股票')).toContain('訊號資料不足')
    expect(detectForbiddenProse('訂單數據不足，按計畫檢查。', '股票')).toContain('訂單數據不足')
  })

  it('dedupes overlapping forbidden phrases to the most specific hit', () => {
    expect(detectForbiddenProse('缺基本面資料', '股票')).toEqual(['缺基本面資料'])
    expect(detectForbiddenProse('缺題材資料', '股票')).toEqual(['缺題材資料'])
  })

  it('keeps adjacent missing-data phrases as separate specific hits', () => {
    expect(detectForbiddenProse('缺營收數據且缺ROE數據', '股票')).toEqual([
      '缺營收數據',
      '缺ROE數據',
    ])
    expect(detectForbiddenProse('營收數據不足且ROE資料不足', '股票')).toEqual([
      '營收數據不足',
      'ROE資料不足',
    ])
  })

  it.each([
    ['缺X資料', '今日量能轉強，但缺營收資料，按計畫檢查。', '缺營收資料'],
    ['缺X動能資料', '法人續買但缺營收動能資料，按計畫檢查。', '缺營收動能資料'],
    ['缺基本面', '今日急拉但缺基本面支撐，先等量價延續。', '缺基本面'],
    ['無基本面支撐', '若這是無基本面支撐的一日行情，明天容易開高走低。', '無基本面支撐'],
    ['基本面缺陷', '今日急拉但基本面缺陷仍在，先觀望。', '基本面缺陷'],
  ])('flags %s in stock verdict', (_label, verdict, expectedHit) => {
    const row = normalizeStockSignalRow({
      code: '8227',
      name: '巨有科技',
      signal: '穩 · 按計畫檢查',
      verdict,
      coverageStatus: 'ok',
      convictionTier: 'medium',
    })
    expect(row?.qualityWarning).toContain(expectedHit)
  })

  it('does NOT flag 權證', () => {
    const row = normalizeStockSignalRow(
      {
        code: '053848',
        name: '亞翔凱基5B購',
        signal: '熱 · 不建議追價',
        verdict: '權證累計+192.8%已大幅獲利，時間價值衰減快，AI不確定，宜留意停利出場。',
      },
      { instrumentType: '權證' }
    )
    expect(row?.qualityWarning).toBeUndefined()
  })

  it('preserves 053848 warrant exception even with new stem patterns', () => {
    const row = normalizeStockSignalRow(
      {
        code: '053848',
        name: '亞翔凱基5B購',
        verdict: '權證累計+192.8%已大幅獲利，時間價值衰減快，AI不確定，宜留意停利出場。',
        coverageStatus: 'ok',
      },
      { instrumentType: '權證' }
    )
    expect(row?.qualityWarning ?? null).toBeNull()
  })

  it('does NOT flag AI不確定性 as the forbidden self-reference phrase', () => {
    const row = normalizeStockSignalRow({
      code: '2330',
      name: '台積電',
      signal: '穩 · 按計畫檢查',
      verdict: 'AI不確定性模型顯示波動升高，但量價仍沿 thesis 檢查。',
      coverageStatus: 'ok',
      convictionTier: 'medium',
    })
    expect(row?.qualityWarning).toBeUndefined()
  })

  it('does NOT flag legitimate verdicts', () => {
    const row = normalizeStockSignalRow({
      code: '6862',
      name: '三集瑞-KY',
      signal: '熱 · 不建議追價',
      verdict: '今日大漲 +9.95%，外資自營同買但屬短線急拉，追高風險高，宜等回檔。',
    })
    expect(row?.qualityWarning).toBeUndefined()
  })
})

// Sprint 5 Phase 0 A3 R1 (Codex review fix 3) — executable tri-state
// contract. UI consumers MUST go through this helper instead of reading
// `convictionGateStatus` with a boolean check (which would treat absent
// as passed).
describe('readStockSignalConvictionGateState · tri-state contract', () => {
  it('returns absent when meta is null/undefined or convictionGateStatus is missing/empty', () => {
    expect(readStockSignalConvictionGateState(null)).toEqual({ state: 'absent' })
    expect(readStockSignalConvictionGateState(undefined)).toEqual({ state: 'absent' })
    expect(readStockSignalConvictionGateState({})).toEqual({ state: 'absent' })
    expect(readStockSignalConvictionGateState({ convictionGateStatus: null })).toEqual({
      state: 'absent',
    })
    expect(readStockSignalConvictionGateState({ convictionGateStatus: '' })).toEqual({
      state: 'absent',
    })
  })

  it('returns measured-ok when status is "ok"', () => {
    expect(readStockSignalConvictionGateState({ convictionGateStatus: 'ok' })).toEqual({
      state: 'measured-ok',
    })
  })

  it('returns measured-failed with counts when status is "too-many-high-conviction"', () => {
    expect(
      readStockSignalConvictionGateState({
        convictionGateStatus: 'too-many-high-conviction',
        convictionHighCount: 5,
        convictionGateLimit: 3,
      })
    ).toEqual({
      state: 'measured-failed',
      convictionHighCount: 5,
      convictionGateLimit: 3,
    })
  })

  it('falls back to STOCK_SIGNAL_CONVICTION_HIGH_LIMIT when meta.convictionGateLimit is missing on failed state', () => {
    const result = readStockSignalConvictionGateState({
      convictionGateStatus: 'too-many-high-conviction',
      convictionHighCount: 4,
    })
    expect(result.state).toBe('measured-failed')
    expect(result.convictionGateLimit).toBe(STOCK_SIGNAL_CONVICTION_HIGH_LIMIT)
  })

  it('returns unknown for non-empty unrecognized status', () => {
    expect(readStockSignalConvictionGateState({ convictionGateStatus: 'something-new' })).toEqual({
      state: 'unknown',
    })
  })

  // Anti-pattern guard — make the unsafe UI pattern fail review. This
  // test fails if anyone tries to express "passed" as
  // `meta?.convictionGateStatus !== 'too-many-high-conviction'` because
  // absent meta would silently render as passed.
  it('rejects the unsafe boolean pattern: absent must NOT be classified as measured-ok', () => {
    const absentMeta = { convictionGateStatus: null }
    const okMeta = { convictionGateStatus: 'ok' }
    expect(readStockSignalConvictionGateState(absentMeta).state).toBe('absent')
    expect(readStockSignalConvictionGateState(okMeta).state).toBe('measured-ok')
    // Anti-pattern equivalent — absent and ok would both be true here:
    expect(absentMeta.convictionGateStatus !== 'too-many-high-conviction').toBe(true)
    expect(okMeta.convictionGateStatus !== 'too-many-high-conviction').toBe(true)
    // The helper correctly distinguishes them:
    expect(readStockSignalConvictionGateState(absentMeta).state).not.toBe(
      readStockSignalConvictionGateState(okMeta).state
    )
  })
})
