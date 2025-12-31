import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { TOKENS } from '../../src/theme.generated.js'

const css = readFileSync('src/index.css', 'utf8')

const canonicalBrandTokens = [
  ['bone', 'bone', '#F4F1EC'],
  ['bone-soft', 'boneSoft', '#FAFAF7'],
  ['bone-deep', 'boneDeep', '#E5E2DD'],
  ['ink', 'ink', '#0B120E'],
  ['ink-soft', 'inkSoft', '#2A312E'],
  ['iron', 'iron', '#6B7672'],
  ['cta', 'cta', '#EC662D'],
  ['cta-soft', 'ctaSoft', '#C8884A'],
  // 2026-05-24 Charter P2 R3 #2: negative is deep gray, NOT red, per
  // UI-UX-SPEC §1.1 ("負值用 --negative 深灰，不用紅") + §8 hard rule.
  // Pre-R3 this test locked the wrong value (#B83A3A) — testing the
  // bug, not the spec.
  ['negative', 'negative', '#3C3C3C'],
  ['surface', 'surface', '#F2EDE5'],
]

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function cssRule(selector) {
  const pattern = new RegExp(`${escapeRegex(selector)}\\s*\\{([\\s\\S]*?)\\n\\}`)
  const match = css.match(pattern)
  expect(match, `${selector} rule exists`).toBeTruthy()
  return match[1]
}

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const fullPath = join(dir, entry)
    const stats = statSync(fullPath)

    if (stats.isDirectory()) return sourceFiles(fullPath)
    if (/\.(css|js|jsx|ts|tsx)$/.test(fullPath)) return [fullPath]
    return []
  })
}

describe('canonical design-system tokens', () => {
  it('locks v2 DESIGN-SYSTEM brand tokens in src/index.css :root', () => {
    const root = cssRule(':root')

    for (const [cssName, , value] of canonicalBrandTokens) {
      expect(root).toMatch(new RegExp(`--${cssName}:\\s*${escapeRegex(value)};`))
    }
  })

  it('locks v2 DESIGN-SYSTEM brand tokens in the generated theme surface', () => {
    for (const [, tokenKey, value] of canonicalBrandTokens) {
      expect(TOKENS[tokenKey]).toBe(value)
    }
  })

  it('locks UI-UX-SPEC §1.2 caps tracking and removes old 0.08em overrides', () => {
    const caps = cssRule('.caps')

    expect(caps).toMatch(/font-size:\s*var\(--fs-caps,\s*11px\);/)
    expect(caps).toMatch(/letter-spacing:\s*0\.18em;/)
    expect(caps).toMatch(/text-transform:\s*uppercase;/)
    expect(caps).toMatch(/font-weight:\s*600;/)

    for (const filePath of sourceFiles('src')) {
      const source = readFileSync(filePath, 'utf8')
      expect(source, `${filePath} still contains old caps tracking`).not.toContain('0.08em')
    }
  })

  it('locks UI-UX-SPEC §1.2 display sizes', () => {
    const root = cssRule(':root')
    const displayXl = cssRule('.display-xl')
    const displaySection = cssRule('.display-section')

    expect(root).toMatch(/--fs-display-xl:\s*clamp\(56px,\s*7\.5vw,\s*104px\);/)
    expect(TOKENS.fsDisplayXl).toBe('clamp(56px, 7.5vw, 104px)')
    expect(displayXl).toMatch(
      /font-size:\s*var\(--fs-display-xl,\s*clamp\(56px,\s*7\.5vw,\s*104px\)\);/
    )
    expect(displayXl).toMatch(/font-weight:\s*900;/)
    expect(displaySection).toMatch(/font-size:\s*clamp\(40px,\s*5vw,\s*72px\);/)
    expect(displaySection).toMatch(/font-weight:\s*900;/)
  })
})
