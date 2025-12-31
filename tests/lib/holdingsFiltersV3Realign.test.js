// @ts-check
/**
 * v3 UI-UX-SPEC realignment lockdown · §5.2 (no emoji) + §3.3 (drawer width).
 *
 * Pure asset/string-level lockdowns so a future re-introduction of emoji
 * into the canonical chip vocabulary, or a regression of the drawer width
 * away from `min(720px, 100vw)`, fails this test even before visual review.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { HOLDINGS_FILTER_PRIMARY_META } from '../../src/lib/holdingsFilters.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')

// Source: https://www.unicode.org/reports/tr51 ranges that cover the
// emoji prefixes the production primary chips were carrying (🔥 ✅
// ⚠️ 📊). Picks up the bulk of pictographic / emoji-presentation
// codepoints used in product copy.
const EMOJI_REGEX = /[\u{1F300}-\u{1F6FF}\u{1F900}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F100}-\u{1F1FF}️]/u

describe('v3 UI-UX-SPEC realignment · holdings primary chip vocabulary', () => {
  it('§5.2 — no emoji in HOLDINGS_FILTER_PRIMARY_META labels (canonical bans 表情符號)', () => {
    for (const [key, meta] of Object.entries(HOLDINGS_FILTER_PRIMARY_META)) {
      expect(meta.label, `${key} label has emoji: ${meta.label}`).not.toMatch(EMOJI_REGEX)
      expect(meta.shortLabel, `${key} shortLabel has emoji: ${meta.shortLabel}`).not.toMatch(
        EMOJI_REGEX
      )
    }
  })

  it('§5.2 — labels are non-empty Han-script strings (Codex review #1: tighten the "Chinese-only" claim)', () => {
    // Per Codex review, the prior `toBeTruthy` did not actually verify
    // Chinese script — `attention` could regress to e.g. `Attention` and
    // still pass. Lock to CJK Unified Ideographs (U+4E00-U+9FFF) which
    // is what 需關注 / 穩的 / 要處理 / 全部 sit in.
    const HAN_REGEX = /[一-鿿]/
    for (const [key, meta] of Object.entries(HOLDINGS_FILTER_PRIMARY_META)) {
      expect(meta.label, `${key} label empty`).toBeTruthy()
      expect(meta.shortLabel, `${key} shortLabel empty`).toBeTruthy()
      expect(meta.label, `${key} label "${meta.label}" missing Han characters`).toMatch(HAN_REGEX)
      expect(
        meta.shortLabel,
        `${key} shortLabel "${meta.shortLabel}" missing Han characters`
      ).toMatch(HAN_REGEX)
    }
  })
})

describe('v3 UI-UX-SPEC realignment · holding detail drawer width', () => {
  it('DRAWER-SPEC follow-up — desktop drawer uses canonical right pane max 720px', () => {
    const src = readFileSync(
      join(REPO_ROOT, 'src/components/holdings/HoldingDetailPane.jsx'),
      'utf-8'
    )
    expect(src).toContain("'min(720px, 100vw)'")
    // Old value must not regress.
    expect(src).not.toContain("'min(560px, calc(100vw - 24px))'")
  })
})
