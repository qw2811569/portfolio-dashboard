import { describe, expect, it, vi } from 'vitest'
import {
  buildBudgetedBrainContext,
  buildBudgetedCoverageContext,
  buildBudgetedHoldingSummary,
  comparePromptWeightDesc,
  formatRecentLessons,
  resolveHoldingPromptWeight,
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
      {
        key: 'parent',
        code: 'P',
        name: 'P',
        weight: 100,
        text: `LONG-PARENT ${'x'.repeat(120)} CHILD-TEXT ${'y'.repeat(80)}`,
      },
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

  describe('PD-96 B7: resolveHoldingPromptWeight fallback order and null-last ranking', () => {
    it('follows value -> price*qty -> cost*qty -> genuine 0 -> null (three missing)', () => {
      // 1. value wins when positive (including formatted string "1,080")
      expect(resolveHoldingPromptWeight({ value: '1,080', price: 10, cost: 5, qty: 10 })).toBe(1080)
      // 2. price * qty when value is missing/null/empty/dash
      for (const blank of [undefined, null, '', '—']) {
        expect(resolveHoldingPromptWeight({ value: blank, price: '1,080', cost: 5, qty: 2 })).toBe(
          2160
        )
      }
      // 3. cost * qty when both value and price are missing/null/empty/dash/zero
      for (const blank of [undefined, null, '', '—', 0]) {
        expect(
          resolveHoldingPromptWeight({ value: blank, price: blank, cost: '1,080', qty: 2 })
        ).toBe(2160)
      }
      // 4. genuine 0 stays 0; unpriced held position (qty>0, price=0, no cost/value) is null!
      expect(resolveHoldingPromptWeight({ value: 0, price: 0, cost: 0, qty: 10 })).toBe(0)
      expect(resolveHoldingPromptWeight({ value: 0, price: 100, cost: 90, qty: 0 })).toBe(0)
      expect(resolveHoldingPromptWeight({ value: null, price: 0, cost: null, qty: 10 })).toBeNull()
      expect(resolveHoldingPromptWeight({ value: 0, price: 0, cost: null, qty: 10 })).toBeNull()
      expect(resolveHoldingPromptWeight({ value: 0, price: 0, cost: 100, qty: 10 })).toBe(1000)
      // 5. all three missing -> null
      for (const blank of [undefined, null, '', '—']) {
        expect(
          resolveHoldingPromptWeight({ value: blank, price: blank, cost: blank, qty: 10 })
        ).toBeNull()
      }
      expect(resolveHoldingPromptWeight({ value: null, price: 100, cost: 90, qty: '—' })).toBeNull()
    })

    it('PD-105 m2: delegates price*qty and cost*qty weights to holdingMath without changing sort order', async () => {
      vi.resetModules()
      const mvMock = vi.fn(() => 888.5)
      const costMock = vi.fn(() => 444.25)
      vi.doMock('../../src/lib/holdingMath.js', async (importOriginal) => {
        const actual = await importOriginal()
        return {
          ...actual,
          calculateHoldingMarketValue: mvMock,
          calculateHoldingCostBasis: costMock,
        }
      })
      try {
        const { resolveHoldingPromptWeight: resolveWithMock } =
          await import('../../src/lib/promptBudget.js')
        expect(resolveWithMock({ price: 10.4, qty: 1, cost: 8 })).toBe(888.5)
        expect(mvMock).toHaveBeenCalledWith(10.4, 1)

        expect(resolveWithMock({ price: 0, qty: 2, cost: 8 })).toBe(444.25)
        expect(costMock).toHaveBeenCalledWith(8, 2)
      } finally {
        vi.doUnmock('../../src/lib/holdingMath.js')
        vi.resetModules()
      }
    })

    it('sorts genuine 0 before null/missing weight in buildBudgetedHoldingSummary', () => {
      const entries = [
        { key: 'missing', code: '2454', name: '缺值', weight: null, text: '缺值'.repeat(60) },
        { key: 'zero', code: '2317', name: '零部位', weight: 0, text: '零部位' },
        {
          key: 'cost-only',
          code: '2330',
          name: '成本排序',
          weight: resolveHoldingPromptWeight({ value: null, price: null, cost: '1,080', qty: 10 }),
          text: '成本排序',
        },
      ]
      const budgeted = buildBudgetedHoldingSummary(entries, { maxChars: 120, maxEntries: 2 })
      expect(budgeted.truncated).toBe(true)
      expect(budgeted.retainedKeys).toEqual(['cost-only', 'zero'])
      expect(budgeted.omittedKeys).toEqual(['missing'])
      expect(comparePromptWeightDesc(0, null)).toBeLessThan(0)
    })

    it('PD-96 M5: computes final omission count after char truncation and merges outer+inner omissions into one note', () => {
      // 4 entries with maxEntries=25 (so count cap omits 0), but maxChars=300 cuts entries,
      // plus extraOmittedCount=2 from an outer cap -> single honest note reports exact omitted & retained!
      const entries = Array.from({ length: 4 }, (_, index) => ({
        key: `T00${index + 1}`,
        code: `T00${index + 1}`,
        name: `測試股${index + 1}`,
        weight: 400 - index * 100,
        text: `測試股${index + 1}：${'基本面重點說明'.repeat(12)}`,
      }))
      const budgeted = buildBudgetedHoldingSummary(entries, {
        maxChars: 300,
        maxEntries: 25,
        extraOmittedCount: 2,
      })
      expect(budgeted.truncated).toBe(true)
      expect(budgeted.text.length).toBeLessThanOrEqual(300)
      const finalOmitted = budgeted.omittedKeys.length + 2
      expect(budgeted.omittedKeys.length).toBeGreaterThan(0)
      expect(budgeted.text).toContain(
        `已省略較小部位${finalOmitted}檔，僅保留最大部位${budgeted.retainedKeys.length}檔`
      )
      expect(budgeted.text).not.toContain('已省略較小部位0檔')
    })

    it('PD-96 M5: keeps all entries intact when outer omission note + full body fits within maxChars', () => {
      const entries = Array.from({ length: 20 }, (_, index) => ({
        key: `T${String(index + 1).padStart(3, '0')}`,
        code: `T${String(index + 1).padStart(3, '0')}`,
        name: `股${index + 1}`,
        weight: 2000 - index * 10,
        text: `T${String(index + 1).padStart(3, '0')}:${'摘'.repeat(94)}`,
      }))
      const budgeted = buildBudgetedHoldingSummary(entries, {
        maxChars: 3000,
        maxEntries: 5,
        extraOmittedCount: 1,
      })
      expect(budgeted.truncated).toBe(true)
      expect(budgeted.text.length).toBeLessThanOrEqual(3000)
      expect(budgeted.retainedKeys).toHaveLength(20)
      expect(budgeted.omittedKeys).toEqual([])
      expect(budgeted.text).toContain('已省略較小部位1檔，僅保留最大部位20檔')
    })

    it('PD-96 M5: never oscillates or overstates on the 3 boundary fixtures, 0-retained boundary (2199..2202), and sweeps', () => {
      function makeTaggedEntry({ key, name, weight, totalLen, fill }) {
        const start = `«S:${key}»`
        const end = `«E:${key}»`
        const pad = Math.max(0, totalLen - start.length - end.length)
        return {
          key,
          code: key,
          name,
          weight,
          text: `${start}${fill.repeat(pad)}${end}`,
        }
      }

      function assertHonestBudget(entries, options) {
        const extra = Number.isInteger(options.extraOmittedCount)
          ? Math.max(0, options.extraOmittedCount)
          : 0
        const budgeted = buildBudgetedHoldingSummary(entries, options)
        expect(budgeted.text.length).toBeLessThanOrEqual(options.maxChars)

        // Independently count complete entries from start/end markers in the output text itself —
        // never treat budgeted.retainedKeys.length as the oracle.
        const completeWithPos = entries
          .map((entry) => {
            const startIdx = budgeted.text.indexOf(`«S:${entry.key}»`)
            const endIdx = budgeted.text.indexOf(`«E:${entry.key}»`)
            return startIdx >= 0 && endIdx > startIdx ? { key: entry.key, pos: startIdx } : null
          })
          .filter(Boolean)
          .sort((a, b) => a.pos - b.pos)
        const actualCompleteKeys = completeWithPos.map((item) => item.key)
        const actualCompleteSet = new Set(actualCompleteKeys)
        for (const entry of entries) {
          if (actualCompleteSet.has(entry.key)) expect(budgeted.text).toContain(entry.text)
        }
        const actualOmittedKeys = entries
          .filter((entry) => !actualCompleteSet.has(entry.key))
          .map((entry) => entry.key)

        expect(budgeted.retainedKeys).toEqual(actualCompleteKeys)
        expect(budgeted.omittedKeys).toEqual(actualOmittedKeys)

        const expectedOmitted = actualOmittedKeys.length + extra
        const expectedRetained = actualCompleteKeys.length
        if (expectedRetained > 0) {
          expect(budgeted.text).toContain(
            `已省略較小部位${expectedOmitted}檔，僅保留最大部位${expectedRetained}檔`
          )
          expect(budgeted.text).not.toContain('...(已截斷)')
        } else {
          expect(budgeted.text).toContain(`已省略較小部位${expectedOmitted}檔，僅保留0檔完整內容`)
        }
        return budgeted
      }

      // Fixture 1: 2,200 chars / 5 maxEntries / 12 entries (previously oscillated 5 <-> 4)
      const f1 = Array.from({ length: 12 }, (_, i) =>
        makeTaggedEntry({
          key: `T${String(i + 1).padStart(3, '0')}`,
          name: i === 10 ? '長名甲' : `股${String.fromCharCode(65 + i)}`,
          weight: 1200 - i * 100,
          totalLen: i === 4 ? 446 : 420,
          fill: '甲',
        })
      )
      assertHonestBudget(f1, { maxChars: 2200, maxEntries: 5 })

      // Fixture 2: 3,000 chars / 5 maxEntries / 12 entries
      const f2 = Array.from({ length: 12 }, (_, i) =>
        makeTaggedEntry({
          key: `T${String(i + 1).padStart(3, '0')}`,
          name: i === 10 ? '長名乙' : `股${String.fromCharCode(65 + i)}`,
          weight: 1200 - i * 100,
          totalLen: i === 4 ? 606 : 580,
          fill: '乙',
        })
      )
      assertHonestBudget(f2, { maxChars: 3000, maxEntries: 5 })

      // Fixture 3: 12,000 chars / 25 maxEntries / 20 entries + outer 1; 10th entry +80 chars so
      // old multi-pass loop truly hits the 9 <-> 10 digit boundary oscillation.
      const f3 = Array.from({ length: 20 }, (_, i) =>
        makeTaggedEntry({
          key: `T${String(i + 1).padStart(3, '0')}`,
          name: i >= 9 ? `三字${i}` : `二${i}`,
          weight: 2000 - i * 50,
          totalLen: i === 9 ? 1275 : 1180,
          fill: '丙',
        })
      )
      assertHonestBudget(f3, { maxChars: 12000, maxEntries: 25, extraOmittedCount: 1 })

      // Fixture 4 (PD-96 fix-3 #1): 8 entries, first entry 2,134 chars, first 6 names 2-char,
      // 7th name 4-char, budgets 2,199..2,202 where 0-retained note is shorter than 1-retained note.
      const f4 = Array.from({ length: 8 }, (_, i) =>
        makeTaggedEntry({
          key: `T${String(i + 1).padStart(3, '0')}`,
          name: i === 6 ? '四字名七' : `股${String.fromCharCode(65 + i)}`,
          weight: 800 - i * 100,
          totalLen: i === 0 ? 2134 : 120,
          fill: '戊',
        })
      )
      for (const maxChars of [2199, 2200, 2201, 2202]) {
        const res = assertHonestBudget(f4, { maxChars, maxEntries: 5 })
        if (maxChars <= 2201) {
          expect(res.retainedKeys).toEqual([])
          expect(res.text).toContain('...(已截斷)')
        } else {
          expect(res.retainedKeys).toEqual(['T001'])
        }
      }

      // Sweep: varying name lengths, crossing 9/10 retained count, +/-1 char steps around exact fit
      const sweepEntries = Array.from({ length: 14 }, (_, i) =>
        makeTaggedEntry({
          key: `T${String(i + 1).padStart(3, '0')}`,
          name: i % 3 === 0 ? `長公司名${i}` : i % 3 === 1 ? `甲${i}` : `乙丙丁${i}`,
          weight: 1400 - i * 50,
          totalLen: 100,
          fill: '丁',
        })
      )
      for (const extraOmittedCount of [0, 1]) {
        for (let maxChars = 980; maxChars <= 1120; maxChars += 1) {
          assertHonestBudget(sweepEntries, { maxChars, maxEntries: 12, extraOmittedCount })
        }
      }
    })
  })
})
