import { describe, it, expect } from 'vitest'
import { findTsOptOuts } from '../../scripts/lib/checkjs-directive-guard.mjs'

// Synthetic file contents keyed by path — no disk, so this is fast and isolates the
// directive logic that keeps the checkJS gate honest (Codex PR-3b-2 re-round P1-4).
const fs = (map) => (f) => {
  if (!(f in map)) throw new Error(`ENOENT ${f}`)
  return map[f]
}

describe('findTsOptOuts — the checkJS gate cannot be opted out at the source level', () => {
  it('a file with // @ts-check and no opt-out → clean', () => {
    expect(findTsOptOuts(['a.mjs'], fs({ 'a.mjs': '// @ts-check\nexport const x = 1\n' }))).toEqual([])
  })
  it('a // @ts-nocheck line → flagged (the exact mutant Codex used to false-green the gate)', () => {
    const p = findTsOptOuts(['a.mjs'], fs({ 'a.mjs': '// @ts-nocheck\n// @ts-check\nexport const x = 1\n' }))
    expect(p.some((m) => m.includes('@ts-nocheck'))).toBe(true)
  })
  it('a /* @ts-nocheck */ block comment → also flagged', () => {
    const p = findTsOptOuts(['a.mjs'], fs({ 'a.mjs': '/* @ts-nocheck */\n// @ts-check\n' }))
    expect(p.some((m) => m.includes('@ts-nocheck'))).toBe(true)
  })
  it('a /// @ts-nocheck triple-slash directive → flagged (TS honours it; the narrow regex did not) — Codex re-round P1-4b', () => {
    const p = findTsOptOuts(['a.mjs'], fs({ 'a.mjs': '// @ts-check\n/// @ts-nocheck\n/** @type {number} */ const x = "bad"\n' }))
    expect(p.some((m) => m.includes('@ts-nocheck'))).toBe(true)
  })
  it('a \\r-only line separator opt-out → flagged (no \\n to anchor on)', () => {
    const p = findTsOptOuts(['a.mjs'], fs({ 'a.mjs': '// @ts-check\r// @ts-nocheck\r' }))
    expect(p.some((m) => m.includes('@ts-nocheck'))).toBe(true)
  })
  it('a mid-file @ts-nocheck → flagged', () => {
    const p = findTsOptOuts(['a.mjs'], fs({ 'a.mjs': '// @ts-check\nexport const x = 1\n// @ts-nocheck\n' }))
    expect(p.some((m) => m.includes('@ts-nocheck'))).toBe(true)
  })
  it('a mixed-case // @TS-NOCHECK → flagged (TS normalizes pragma case) — Codex re-round-3', () => {
    const p = findTsOptOuts(['a.mjs'], fs({ 'a.mjs': '// @ts-check\n// @TS-NOCHECK\n/** @type {number} */ const x = "bad"\n' }))
    expect(p.some((m) => m.includes('@ts-nocheck'))).toBe(true)
  })
  it('a file MISSING @ts-check → flagged', () => {
    const p = findTsOptOuts(['a.mjs'], fs({ 'a.mjs': 'export const x = 1\n' }))
    expect(p.some((m) => m.includes('missing @ts-check'))).toBe(true)
  })
  it('an unreadable file → flagged (fail closed, never silently skipped)', () => {
    const p = findTsOptOuts(['missing.mjs'], fs({}))
    expect(p.some((m) => m.includes('cannot read'))).toBe(true)
  })
  it('reports every offending file across the set', () => {
    const p = findTsOptOuts(['a.mjs', 'b.mjs'], fs({ 'a.mjs': '// @ts-nocheck\n// @ts-check\n', 'b.mjs': 'export const y = 2\n' }))
    expect(p.length).toBe(2)
  })
})
