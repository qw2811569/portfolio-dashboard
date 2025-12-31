// @ts-check
/**
 * DRAWER-SPEC follow-up · drawer pillar status realignment.
 *
 * The canonical HoldingDetailPane drawer now owns its pillar states locally:
 * `ok / watch / risk`, rendered as calm structural markers. The risk lane
 * uses the v2 editorial red negative token for the risk lane.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const PANE_PATH = join(REPO_ROOT, 'src/components/holdings/HoldingDetailPane.jsx')
const CSS_PATH = join(REPO_ROOT, 'src/index.css')

describe('DRAWER-SPEC · drawer pillar canonical status enum', () => {
  const src = readFileSync(PANE_PATH, 'utf-8')
  const css = readFileSync(CSS_PATH, 'utf-8')

  it('renders the canonical ok / watch / risk statuses in the drawer body', () => {
    expect(src).toContain("ok: { symbol: '●', text: 'OK' }")
    expect(src).toContain("watch: { symbol: '◐', text: 'WATCH' }")
    expect(src).toContain("risk: { symbol: '◆', text: 'RISK' }")
    expect(src).toContain('className={`holding-drawer-pillar is-${status}`}')
  })

  it('derives pillars from the holding detail dossier slice (no per-stock hardcode)', () => {
    // Per Sprint A · B12: drawer is a pure renderer of `detail.thesis.pillars`
    // emitted by `buildHoldingDetailDossier`. Hardcoded `isStopLossName` /
    // `needsUpdate` per-stock branches were removed because they made the
    // drawer lie about every other stock the user owns.
    expect(src).toContain('detail?.thesis?.pillars')
    expect(src).toContain('mapPillarChipStatus')
    expect(src).not.toContain('isStopLossName')
    expect(src).not.toContain('needsUpdate')
    // Dossier status enum (intact / wobbly / broken) maps to drawer chip enum.
    expect(src).toContain("if (status === 'broken') return 'risk'")
    expect(src).toContain("if (status === 'wobbly') return 'watch'")
  })

  // 2026-05-24 Charter P2 R3 #2: risk lane uses the `--negative` token,
  // which is now deep gray (#3C3C3C) per UI-UX-SPEC §1.1 — NOT red. The
  // pre-R3 wording "red negative token" reflected the prior broken state.
  // We still lock that the risk lane is *wired* to the `--negative` token
  // (so a future regression won't switch to a hardcoded color), but the
  // color is whatever the canonical token says.
  it('risk lane is wired to the canonical --negative token (deep gray, not red)', () => {
    expect(css).toMatch(/--negative:\s*#3c3c3c/i)
    expect(css).toMatch(
      /\.holding-drawer-pillar\.is-risk\s*\{[\s\S]{0,120}border-top-color:\s*var\(--negative,\s*#3c3c3c\)/i
    )
    expect(css).toMatch(
      /\.holding-drawer-pillar\.is-risk \.holding-drawer-pillar-symbol,[\s\S]{0,160}color:\s*var\(--negative,\s*#3c3c3c\)/i
    )
  })

  it('does not keep the retired safe / danger helper vocabulary in the drawer pane', () => {
    expect(src).not.toContain('normalizePillarStatusKey')
    expect(src).not.toContain('getPillarTone')
    expect(src).toContain("'watch'")
    expect(src).toContain("'risk'")
  })
})
