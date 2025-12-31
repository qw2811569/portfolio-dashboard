// @ts-check
// PR-1 charter lockdown · canvas `window.__designState` hook
//
// `scripts/capture-canonical-baselines.mjs` (PR-2) needs to set
// `window.__designState = { tab, drawer, dailyState, device, ... }` BEFORE
// the canvas mounts so it can capture per-surface baselines. This test
// pins the hook in `app.jsx` + `panes.jsx` via source-string structural
// assertion (canvas runs from a static HTML file via Babel and is not
// trivially renderable in jsdom).
//
// See `docs/decisions/2026-05-08-canonical-visual-acceptance-charter.md`
// PR-1.

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const APP_JSX = readFileSync(
  join(REPO_ROOT, 'docs/design-handoff/2026-05-05設計交接檔/project/v2/app.jsx'),
  'utf-8'
)
const PANES_JSX = readFileSync(
  join(REPO_ROOT, 'docs/design-handoff/2026-05-05設計交接檔/project/v2/panes.jsx'),
  'utf-8'
)

describe('canonical-canvas/designState hook', () => {
  it('app.jsx initializes tab/drawer/eventDrawer/device from window.__designState', () => {
    expect(APP_JSX).toContain('window.__designState')
    expect(APP_JSX).toMatch(/useState\(initial\.tab\s*\|\|\s*'dashboard'\)/)
    expect(APP_JSX).toMatch(/useState\(initial\.drawer\s*\|\|\s*null\)/)
    expect(APP_JSX).toMatch(/useState\(initial\.eventDrawer\s*\|\|\s*null\)/)
    expect(APP_JSX).toMatch(/useState\(initial\.device\s*\|\|\s*'desktop'\)/)
  })

  it('panes.jsx PaneDaily initializes dailyState from window.__designState.dailyState', () => {
    expect(PANES_JSX).toContain('window.__designState?.dailyState')
    expect(PANES_JSX).toMatch(/useState\(initialDailyState\)/)
  })

  it('hook is SSR-safe (typeof window !== "undefined" guard)', () => {
    expect(APP_JSX).toContain("typeof window !== 'undefined' && window.__designState")
    expect(PANES_JSX).toContain("typeof window !== 'undefined' && window.__designState")
  })
})
