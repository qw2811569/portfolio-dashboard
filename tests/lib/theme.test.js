import { describe, expect, it } from 'vitest'

import { C, TOKENS, alpha, applyThemeVars } from '../../src/theme.js'

describe('theme facade', () => {
  it('keeps generated tokens immutable', () => {
    expect(Object.isFrozen(TOKENS)).toBe(true)
    expect(() => {
      TOKENS.ink = '#ffffff'
    }).toThrow()
    expect(TOKENS.ink).toBe('#0B120E')
  })

  it('maps legacy aliases to canonical positive and negative tones', () => {
    expect(C.up).toBe(TOKENS.positive)
    expect(C.down).toBe(TOKENS.negative)
  })

  it('supports numeric alpha edges and leaves invalid opacity untouched', () => {
    expect(alpha('#ec662d', 0)).toBe('#ec662d00')
    expect(alpha('#ec662d', 1)).toBe('#ec662dff')
    expect(alpha('#ec662d', 'nope')).toBe('#ec662d')
  })

  it('applies canonical vars and app aliases to a target node', () => {
    const target = document.createElement('div')
    applyThemeVars(target)

    expect(target.style.getPropertyValue('--positive')).toBe(TOKENS.positive)
    expect(target.style.getPropertyValue('--font-headline')).toBe(TOKENS.fontHeadline)
    expect(target.style.getPropertyValue('--app-bg')).toBe(C.bg)
  })
})
