import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const cssSource = readFileSync('src/index.css', 'utf8')

/**
 * v2 HOLDINGS-PAGE-SPEC §7.99 動畫總原則:
 *   "只動 transform，不動 opacity — webview 動畫卡 pending 時會整片消失，
 *    避免使用者看到「白屏一秒」"
 *   "不要加 opacity: 0 → 1（已踩過坑）"
 *
 * These keyframes were silently regressed to opacity 0→1 before PR #408
 * caught the drift. This test locks them so they cannot regress again.
 */

const PROTECTED_KEYFRAMES = [
  'pane-fade',
  'pane-slide-l',
  'pane-slide-r',
  'holdings-glance-view-fade',
  'news-stream-fade-up',
  // PR #416 (2026-06-09): the cross-fade keyframe used to smooth the
  // dashboard headline no-claim → has-claim transition. Same §7.99
  // contract — transform-only, no opacity.
  'dashboard-headline-reveal',
]

function extractKeyframe(source, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`@keyframes\\s+${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`)
  const match = source.match(re)
  return match ? match[1] : null
}

describe('animation keyframe opacity anti-pattern guard (v2 spec §7.99)', () => {
  for (const name of PROTECTED_KEYFRAMES) {
    it(`@keyframes ${name} contains no opacity property`, () => {
      const body = extractKeyframe(cssSource, name)
      expect(body, `@keyframes ${name} must exist`).not.toBeNull()
      expect(body).not.toMatch(/\bopacity\s*:/)
    })
  }

  it('all protected keyframes retain a transform-only animation surface', () => {
    for (const name of PROTECTED_KEYFRAMES) {
      const body = extractKeyframe(cssSource, name)
      expect(body, `@keyframes ${name} should exist`).not.toBeNull()
      expect(body).toMatch(/\btransform\s*:/)
    }
  })
})
