import { describe, expect, it } from 'vitest'
import { formatCaseItem } from '../../src/lib/knowledgeBase.js'

// SWEEP-38c (Qwen R1 F-1) — formatCaseItem took the +/- sign from the raw
// item.return while rounding the magnitude via (item.return*100).toFixed(0),
// so a return that rounds to zero rendered a misleading "-0%".
const resultOf = (item) => /結果：([^（]+)/.exec(formatCaseItem(item))?.[1].trim()
const base = { title: 't', fact: 'f', lessons: 'l', outcome: 'fail' }

describe('knowledgeBase.formatCaseItem signed-zero', () => {
  it('renders +0% (never -0%) for a return that rounds to zero', () => {
    expect(resultOf({ ...base, return: -0.003 })).toBe('+0%')
    expect(resultOf({ ...base, return: 0.003 })).toBe('+0%')
  })
  it('keeps genuine signs', () => {
    expect(resultOf({ ...base, return: 0.152, outcome: 'success' })).toBe('+15%')
    expect(resultOf({ ...base, return: -0.08 })).toBe('-8%')
  })
})
