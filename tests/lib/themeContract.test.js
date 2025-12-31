import { describe, it, expect } from 'vitest'
import { TOKENS } from '../../src/theme.generated.js'

describe('canonical theme token contract', () => {
  it('preserves Editorial Quiet core palette', () => {
    expect(TOKENS.ink).toBe('#0B120E')
    expect(TOKENS.inkSoft).toBe('#2A312E')
    expect(TOKENS.iron).toBe('#6B7672')
    expect(TOKENS.bone).toBe('#F4F1EC')
    expect(TOKENS.boneSoft).toBe('#FAFAF7')
    expect(TOKENS.boneDeep).toBe('#E5E2DD')
    expect(TOKENS.cta).toBe('#EC662D')
    expect(TOKENS.ctaSoft).toBe('#C8884A')
  })

  it('keeps anti-anxiety negative gray for main app surfaces', () => {
    // 2026-05-24 decision: main app negative state stays neutral gray
    // to avoid red-green stress signals. Strong red is reserved for
    // dense table / PDF contexts via --neg-strong.
    expect(TOKENS.negative).toBe('#3C3C3C')
  })

  it('exposes dense-context positive/strong-negative tokens', () => {
    expect(TOKENS.pos).toBe('#2F7A45')
    expect(TOKENS.negStrong).toBe('#B83A3A')
  })
})
