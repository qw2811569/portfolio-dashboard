import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'

describe('.serif typography contract', () => {
  it('no component places inline fontWeight on the same element as .serif', () => {
    // Lint-style check: find JSX where className contains "serif" AND style
    // has fontWeight on same element. This would suppress the .serif 900
    // visual DNA per HANDOFF.md §2.2.
    const out = execSync(`node scripts/check-serif-fontweight-conflict.mjs`, {
      encoding: 'utf-8',
    })
    expect(out.trim()).toBe('OK')
  }, // execSync spawns a full source-tree scan; the default 5s test timeout flakes
  // under CI parallel load (seen on PR #592: "Test timed out in 5000ms" while
  // passing locally). Give the child-process scan realistic headroom.
  30000)
})
