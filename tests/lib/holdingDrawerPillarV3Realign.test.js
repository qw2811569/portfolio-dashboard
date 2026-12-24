// @ts-check
/**
 * DRAWER-SPEC follow-up · P-13 removed the permanently-empty 論述支柱 section
 * and its unused `.holding-drawer-pillar*` styles from the canonical drawer.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const PANE_PATH = join(REPO_ROOT, 'src/components/holdings/HoldingDetailPane.jsx')
const CSS_PATH = join(REPO_ROOT, 'src/index.css')

describe('DRAWER-SPEC · drawer has no unused pillars section or styles', () => {
  const src = readFileSync(PANE_PATH, 'utf-8')
  const css = readFileSync(CSS_PATH, 'utf-8')

  it('does not render pillars UI or status markers in HoldingDetailPane', () => {
    expect(src).not.toContain('論述支柱')
    expect(src).not.toContain('holding-drawer-pillar')
    expect(src).not.toContain('holding-drawer-pillars-grid')
    expect(src).not.toContain('holding-drawer-pillars-empty')
  })

  it('removes pillar mapping helpers from HoldingDetailPane', () => {
    expect(src).not.toContain('detail?.thesis?.pillars')
    expect(src).not.toContain('mapPillarChipStatus')
    expect(src).not.toContain('resolvePillars')
    expect(src).not.toContain('isStopLossName')
    expect(src).not.toContain('needsUpdate')
  })

  it('keeps the canonical --negative token while removing unused pillar CSS selectors', () => {
    expect(css).toMatch(/--negative:\s*#3c3c3c/i)
    expect(css).not.toContain('.holding-drawer-pillar')
  })

  it('does not keep the retired safe / danger helper vocabulary in the drawer pane', () => {
    expect(src).not.toContain('normalizePillarStatusKey')
    expect(src).not.toContain('getPillarTone')
  })
})
