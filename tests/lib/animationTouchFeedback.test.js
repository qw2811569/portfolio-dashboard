import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const cssSource = readFileSync('src/index.css', 'utf8')

/**
 * v2 HOLDINGS-PAGE-SPEC §7.99 Animation 8 (手機版觸控反饋) locks:
 *   1. `.mobile-bottomnav .mtab` must transition both color 200ms and
 *      transform 140ms so the active scale doesn't pop instantly.
 *   2. `.holding-row:active` inside `@media (hover: none) and (pointer: coarse)`
 *      must scale to 0.99 over 100ms — touch-only so desktop mouse-down does
 *      not flash the press feedback.
 */

function extractRule(source, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`)
  const match = source.match(re)
  return match ? match[1] : null
}

function extractMediaBlock(source, query) {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`@media\\s+${escaped}\\s*\\{([\\s\\S]*?)\\n\\}\\s*\\n`)
  const match = source.match(re)
  return match ? match[1] : null
}

describe('v2 §7.99 Animation 8 mobile touch feedback locks', () => {
  it('.mobile-bottomnav .mtab transitions color 200ms and transform 140ms (per spec)', () => {
    const body = extractRule(cssSource, '.mobile-bottomnav .mtab')
    expect(body, '.mobile-bottomnav .mtab rule must exist').not.toBeNull()
    expect(body).toMatch(/transition\s*:/)
    expect(body).toMatch(/color\s+200ms/)
    expect(body).toMatch(/transform\s+140ms/)
  })

  it('.holding-row:active scale(0.99) lives inside @media (hover: none) and (pointer: coarse)', () => {
    const mediaBody = extractMediaBlock(cssSource, '(hover: none) and (pointer: coarse)')
    expect(mediaBody, 'touch-only media block must exist').not.toBeNull()
    expect(mediaBody).toMatch(/\.holding-row:active\s*\{[\s\S]*transform\s*:\s*scale\(0\.99\)/)
    expect(mediaBody).toMatch(/transition\s*:\s*transform\s+100ms/)
  })

  it('mobile-bottom-tab-bar .ui-btn:active still scales to 0.92 (unchanged from prior PR)', () => {
    expect(cssSource).toMatch(
      /\[data-testid='mobile-bottom-tab-bar'\]\s+\.ui-btn:active\s*\{[\s\S]*transform\s*:\s*scale\(0\.92\)/
    )
  })
})
