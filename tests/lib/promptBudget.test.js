import { describe, expect, it } from 'vitest'
import {
  buildBudgetedBrainContext,
  buildBudgetedCoverageContext,
  buildBudgetedHoldingSummary,
  formatRecentLessons,
} from '../../src/lib/promptBudget.js'

describe('lib/promptBudget', () => {
  it('keeps the largest holdings when the holding summary exceeds budget', () => {
    const entries = Array.from({ length: 7 }, (_, index) => ({
      key: `h-${index + 1}`,
      code: `${index + 1}`,
      name: `持股${index + 1}`,
      weight: 700 - index * 100,
      text: `持股${index + 1}：${'摘要'.repeat(80)}`,
    }))

    const budgeted = buildBudgetedHoldingSummary(entries, {
      maxChars: 900,
      maxEntries: 5,
    })

    expect(budgeted.truncated).toBe(true)
    expect(budgeted.text).toContain('僅保留最大部位5檔')
    expect(budgeted.text).toContain('持股1')
    expect(budgeted.text).toContain('持股5')
    expect(budgeted.omittedKeys).toContain('h-7')
  })

  it('falls back to user rules and recent lessons when brain context exceeds budget', () => {
    const budgeted = buildBudgetedBrainContext({
      fullText: '完整策略大腦'.repeat(400),
      userRulesText: '1. 僅保留用戶規則',
      recentLessonsText: formatRecentLessons([
        { date: '2026/04/01', text: '教訓一' },
        { date: '2026/03/31', text: '教訓二' },
        { date: '2026/03/30', text: '教訓三' },
        { date: '2026/03/29', text: '教訓四' },
      ]),
      maxChars: 200,
    })

    expect(budgeted.truncated).toBe(true)
    expect(budgeted.text).toContain('用戶確認規則')
    expect(budgeted.text).toContain('最近 3 條教訓')
    expect(budgeted.text).not.toContain('完整策略大腦完整策略大腦完整策略大腦')
  })

  it('keeps only core coverage entries when global supply-chain context exceeds budget', () => {
    const entries = Array.from({ length: 5 }, (_, index) => ({
      key: `coverage-${index + 1}`,
      code: `${index + 1}`,
      name: `持股${index + 1}`,
      weight: 500 - index * 100,
      text: `持股${index + 1} | ${'供應鏈摘要 '.repeat(20)}`,
    }))

    const budgeted = buildBudgetedCoverageContext(entries, {
      maxChars: 240,
      maxEntries: 2,
    })

    expect(budgeted.truncated).toBe(true)
    expect(budgeted.text).toContain('供應鏈/主題 context 過長')
    // #46: coverage-2's text is cut by the final truncatePromptText, so it did NOT reach the prompt and
    // must not be claimed in retainedKeys — it moves to omittedKeys. Only coverage-1 survived intact.
    expect(budgeted.retainedKeys).toEqual(['coverage-1'])
    expect(budgeted.omittedKeys).toContain('coverage-2')
    expect(budgeted.omittedKeys).toContain('coverage-5')
  })

  it('#46 · retainedKeys never overstates a truncated holding summary', () => {
    // Large entries (no trailing whitespace, so normalizePromptText leaves them byte-identical) so the
    // final truncatePromptText cuts a retained entry mid-text.
    const entries = Array.from({ length: 8 }, (_, index) => ({
      key: `h-${index + 1}`,
      code: `${index + 1}`,
      name: `持股${index + 1}`,
      weight: 800 - index * 50,
      text: `持股${index + 1}摘要 | ${'部位與策略細節'.repeat(30)}`,
    }))
    const budgeted = buildBudgetedHoldingSummary(entries, { maxChars: 500, maxEntries: 6 })

    expect(budgeted.truncated).toBe(true)
    // Every retained key's full text is actually in the prompt (no overstatement)…
    const byKey = new Map(entries.map((entry) => [entry.key, entry.text]))
    for (const key of budgeted.retainedKeys) {
      expect(budgeted.text).toContain(byKey.get(key))
    }
    // …and retained ∪ omitted partitions every input key exactly once.
    const all = [...budgeted.retainedKeys, ...budgeted.omittedKeys].sort()
    expect(all).toEqual(entries.map((entry) => entry.key).sort())
    expect(new Set(all).size).toBe(entries.length)
  })

  // SWEEP-31 R2 (Codex R1): survivorship is decided by POSITION, not `text.includes`, which would
  // false-positive on these shapes. Each asserts the second occurrence / substring is NOT claimed.
  it('#46 · duplicate entry text: only the copy that survived truncation is retained', () => {
    const repeated = `DUPLICATE-ENTRY | ${'x'.repeat(120)}`
    const entries = [
      { key: 'a', code: 'A', name: 'A', weight: 100, text: repeated },
      { key: 'b', code: 'B', name: 'B', weight: 90, text: repeated },
      { key: 'c', code: 'C', name: 'C', weight: 1, text: 'omitted' },
    ]
    const holding = buildBudgetedHoldingSummary(entries, { maxChars: 260, maxEntries: 2 })
    expect(holding.retainedKeys).toEqual(['a']) // b's copy is cut; not both
    expect(holding.omittedKeys.sort()).toEqual(['b', 'c'])
    const coverage = buildBudgetedCoverageContext(entries, { maxChars: 240, maxEntries: 2 })
    expect(coverage.retainedKeys).toEqual(['a'])
  })

  it('#46 · an entry whose text only appears inside a cut parent is NOT counted as retained', () => {
    const entries = [
      { key: 'parent', code: 'P', name: 'P', weight: 100, text: `LONG-PARENT ${'x'.repeat(120)} CHILD-TEXT ${'y'.repeat(80)}` },
      { key: 'child', code: 'C', name: 'C', weight: 90, text: 'CHILD-TEXT' },
      { key: 'omitted', code: 'O', name: 'O', weight: 1, text: 'z'.repeat(1000) },
    ]
    const budgeted = buildBudgetedHoldingSummary(entries, { maxChars: 280, maxEntries: 2 })
    expect(budgeted.retainedKeys).not.toContain('child') // its text only appears in parent's cut tail
    expect(budgeted.omittedKeys).toContain('child')
  })

  it('#46 · an entry whose text only appears inside the budget note is NOT counted as retained', () => {
    const budgeted = buildBudgetedHoldingSummary(
      [
        { key: 'note-shadow', code: 'N', name: 'N', weight: 100, text: '持股摘要過長' },
        { key: 'force', code: 'F', name: 'F', weight: 1, text: 'x'.repeat(500) },
      ],
      { maxChars: 30, maxEntries: 1 }
    )
    expect(budgeted.retainedKeys).toEqual([]) // '持股摘要過長' appears only inside the note text
    expect(budgeted.omittedKeys).toContain('note-shadow')
  })

  it('#46 · duplicate keys are partitioned by entry, never collapsed and lost', () => {
    const entries = [
      { key: 'dup', code: 'D1', name: 'D1', weight: 100, text: `first ${'a'.repeat(80)}` },
      { key: 'other', code: 'O', name: 'O', weight: 90, text: `other ${'b'.repeat(80)}` },
      { key: 'dup', code: 'D2', name: 'D2', weight: 1, text: `second ${'c'.repeat(300)}` },
    ]
    const budgeted = buildBudgetedHoldingSummary(entries, { maxChars: 260, maxEntries: 2 })
    const all = [...budgeted.retainedKeys, ...budgeted.omittedKeys].sort()
    expect(all).toEqual(['dup', 'dup', 'other']) // every input entry accounted for, both 'dup' present
  })

  // SWEEP-31 R3 (Codex R2): an invalid budget makes truncatePromptText emit '' — retainedKeys must NOT
  // overstate (claim entries) while the text is empty. This is the same retainedKeys/text mismatch the
  // PR eliminates, at the budget edge.
  it.each([Number.NaN, 0, -5, Infinity])(
    '#46 · invalid budget %s → empty text implies empty retainedKeys (no overstatement)',
    (maxChars) => {
      const entries = Array.from({ length: 3 }, (_, index) => ({
        key: `e-${index}`,
        code: `${index}`,
        name: `N${index}`,
        weight: 3 - index,
        text: '部位與策略'.repeat(40),
      }))
      for (const build of [buildBudgetedHoldingSummary, buildBudgetedCoverageContext]) {
        const budgeted = build(entries, { maxChars, maxEntries: 2 })
        // truncatePromptText treats every invalid budget (incl. Infinity) as invalid → '', so the
        // builders must emit empty text AND claim no retained keys (asserted directly, not vacuously).
        expect(budgeted.text).toBe('')
        expect(budgeted.retainedKeys).toEqual([])
        // partition still covers every input entry
        expect([...budgeted.retainedKeys, ...budgeted.omittedKeys].sort()).toEqual(
          entries.map((entry) => entry.key).sort()
        )
      }
    }
  )

  it('#46 · buildBudgetedCoverageContext holds the same invariant + partition as holdings', () => {
    const entries = Array.from({ length: 6 }, (_, index) => ({
      key: `cov-${index + 1}`,
      code: `${index + 1}`,
      name: `持股${index + 1}`,
      weight: 600 - index * 100,
      text: `持股${index + 1}供應鏈｜${'關聯主題細節'.repeat(20)}`,
    }))
    const budgeted = buildBudgetedCoverageContext(entries, { maxChars: 400, maxEntries: 4 })
    expect(budgeted.truncated).toBe(true)
    const byKey = new Map(entries.map((entry) => [entry.key, entry.text]))
    for (const key of budgeted.retainedKeys) expect(budgeted.text).toContain(byKey.get(key))
    const all = [...budgeted.retainedKeys, ...budgeted.omittedKeys].sort()
    expect(all).toEqual(entries.map((entry) => entry.key).sort())
  })

  it('#46 · all-cut: when even the first retained entry does not fit, retainedKeys is empty', () => {
    const entries = Array.from({ length: 4 }, (_, index) => ({
      key: `x-${index}`,
      code: `${index}`,
      name: `N${index}`,
      weight: 4 - index,
      text: '巨大部位摘要'.repeat(200),
    }))
    const budgeted = buildBudgetedHoldingSummary(entries, { maxChars: 40, maxEntries: 3 })
    expect(budgeted.truncated).toBe(true)
    expect(budgeted.retainedKeys).toEqual([]) // note alone eats the budget; no entry survived
    expect(budgeted.omittedKeys.sort()).toEqual(entries.map((entry) => entry.key).sort())
  })

  it('#46 · none-cut truncated path: retained entries all fit even though full text exceeded budget', () => {
    // Top-2 by weight are short (fit within budget); the rest are huge, so fullText > maxChars triggers
    // the truncated path — but neither retained entry is cut, so both stay in retainedKeys.
    const entries = [
      { key: 's-0', code: '0', name: 'N0', weight: 100, text: 'AAA' },
      { key: 's-1', code: '1', name: 'N1', weight: 99, text: 'BBB' },
      { key: 's-2', code: '2', name: 'N2', weight: 2, text: 'x'.repeat(400) },
      { key: 's-3', code: '3', name: 'N3', weight: 1, text: 'y'.repeat(400) },
    ]
    const budgeted = buildBudgetedHoldingSummary(entries, { maxChars: 120, maxEntries: 2 })
    expect(budgeted.truncated).toBe(true)
    expect(budgeted.retainedKeys).toEqual(['s-0', 's-1']) // both short survivors kept, neither cut
    const byKey = new Map(entries.map((entry) => [entry.key, entry.text]))
    for (const key of budgeted.retainedKeys) expect(budgeted.text).toContain(byKey.get(key))
    expect([...budgeted.retainedKeys, ...budgeted.omittedKeys].sort()).toEqual(
      entries.map((entry) => entry.key).sort()
    )
  })
})
