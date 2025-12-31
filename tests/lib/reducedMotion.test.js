// @ts-check
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync('src/index.css', 'utf8')

describe('v2 reduced-motion guard', () => {
  it('collapses global animation and transition durations to 0.01ms', () => {
    const guard = css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\n\}/)?.[0] || ''

    expect(guard).toContain('animation-duration: 0.01ms !important')
    expect(guard).toContain('transition-duration: 0.01ms !important')
    expect(guard).toContain('animation-iteration-count: 1 !important')
  })

  it('keeps the News NOW affordance as a one-shot reduced-motion exception', () => {
    const reducedBlock =
      css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.skeleton-circle/)?.[0] ||
      ''

    expect(reducedBlock).toMatch(
      /\.information-now-pulse\s*\{[\s\S]*?animation-duration: 1s !important;[\s\S]*?animation-iteration-count: 1 !important;/
    )
    expect(reducedBlock).toMatch(
      /\.information-now-sweep\s*\{[\s\S]*?animation-duration: 1s !important;[\s\S]*?animation-iteration-count: 1 !important;/
    )
  })
})
