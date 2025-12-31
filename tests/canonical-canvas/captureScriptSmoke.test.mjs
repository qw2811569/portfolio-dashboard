// @ts-check

import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CANVAS_HTML,
  DEFAULT_OUTPUT_DIR,
  loadRow,
  parseArgs,
  resolveCaptureTargets,
  surfaceIdToSlug,
} from '../../scripts/capture-canonical-baselines.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/capture-canonical-baselines.mjs')
const SAMPLE_ROW_PATH = path.join(REPO_ROOT, 'docs/charters/sample-row-daily-waiting.yml')

describe('canonical-canvas/capture script smoke', () => {
  it('ships the executable capture script and sample row', () => {
    expect(existsSync(SCRIPT_PATH)).toBe(true)
    expect(existsSync(SAMPLE_ROW_PATH)).toBe(true)
    expect(existsSync(DEFAULT_CANVAS_HTML)).toBe(true)
  })

  it('exports helper functions and resolves canonical baseline output paths', async () => {
    expect(parseArgs(['--row', 'docs/charters/sample-row-daily-waiting.yml'])).toEqual({
      rowPath: 'docs/charters/sample-row-daily-waiting.yml',
    })
    expect(surfaceIdToSlug('/daily-waiting')).toBe('daily-waiting')

    const row = await loadRow(SAMPLE_ROW_PATH)
    expect(row.captureState).toEqual({
      tab: 'daily',
      dailyState: 'waiting',
      device: 'desktop',
    })
    expect(row.visualGate).toEqual({ threshold: 0, blocking: true })

    const targets = resolveCaptureTargets(row)
    expect(targets).toHaveLength(2)
    expect(targets.map((target) => path.relative(REPO_ROOT, target.outputPath))).toEqual([
      'tests/visual/canonical-baselines/daily-waiting--chromium--desktop-1280x800.png',
      'tests/visual/canonical-baselines/daily-waiting--webkit--mobile-390x844.png',
    ])
    expect(DEFAULT_OUTPUT_DIR).toBe(path.join(REPO_ROOT, 'tests/visual/canonical-baselines'))
  })

  it('pins pre-goto state injection and first-viewport screenshots without launching Playwright', () => {
    const source = readFileSync(SCRIPT_PATH, 'utf8')

    expect(source).toContain('// @ts-check')
    expect(source).toContain('createServer')
    expect(source).toContain("await import('playwright')")
    expect(source).toContain('page.addInitScript')
    expect(source).toContain('window.__designState = state')
    expect(source).toContain("waitForSelector('#root > *'")
    expect(source).toContain('fullPage: false')
  })

  it('reports clear row file and YAML parse failures', async () => {
    await expect(loadRow('docs/charters/missing-row.yml')).rejects.toThrow('Row file not found:')

    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'canonical-row-'))
    const invalidRow = path.join(tempDir, 'invalid.yml')
    try {
      await writeFile(invalidRow, 'surface_id: [unterminated\n', 'utf8')
      await expect(loadRow(invalidRow)).rejects.toThrow('Invalid YAML in row file')
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('rejects rows that pass a string code as drawer payload (per PR-2 retro #2)', async () => {
    // Codex retro on PR #52 caught: drawer.jsx:27-29 deref `stock.market`.
    // If a row injects `drawer: "2330"` (code string) instead of full stock
    // object, drawer surface crashes mid-capture. Validator must fail fast.
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'canonical-row-drawer-'))
    const badRow = path.join(tempDir, 'drawer-string.yml')
    try {
      await writeFile(
        badRow,
        [
          'surface_id: "/holdings-drawer"',
          'canonical_ref:',
          '  capture_state:',
          '    tab: "holdings"',
          '    drawer: "2330"', // ← string · should fail
          'viewports:',
          '  - { browser: "chromium", label: "desktop-1280x800", width: 1280, height: 800 }',
        ].join('\n'),
        'utf8'
      )
      await expect(loadRow(badRow)).rejects.toThrow(/must be a stock-shaped object/)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('accepts rows that inject a full stock object as drawer payload', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'canonical-row-drawer-ok-'))
    const goodRow = path.join(tempDir, 'drawer-object.yml')
    try {
      await writeFile(
        goodRow,
        [
          'surface_id: "/holdings-drawer"',
          'canonical_ref:',
          '  capture_state:',
          '    tab: "holdings"',
          '    drawer:',
          '      code: "2330"',
          '      name: "台積電"',
          '      industry: "半導體"',
          '      kind: "stock"',
          '      pnl: 2380',
          '      pct: 2.4',
          '      shares: 1000',
          '      market: 580000',
          '      cost: 550',
          '      price: 580',
          'viewports:',
          '  - { browser: "chromium", label: "desktop-1280x800", width: 1280, height: 800 }',
        ].join('\n'),
        'utf8'
      )
      const row = await loadRow(goodRow)
      expect(row.captureState.drawer).toEqual({
        code: '2330',
        name: '台積電',
        industry: '半導體',
        kind: 'stock',
        pnl: 2380,
        pct: 2.4,
        shares: 1000,
        market: 580000,
        cost: 550,
        price: 580,
      })
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('rejects partial stock drawer objects that only provide a code', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'canonical-row-drawer-partial-'))
    const badRow = path.join(tempDir, 'drawer-partial.yml')
    try {
      await writeFile(
        badRow,
        [
          'surface_id: "/holdings-drawer"',
          'canonical_ref:',
          '  capture_state:',
          '    tab: "holdings"',
          '    drawer:',
          '      code: "2330"',
          'viewports:',
          '  - { browser: "chromium", label: "desktop-1280x800", width: 1280, height: 800 }',
        ].join('\n'),
        'utf8'
      )
      await expect(loadRow(badRow)).rejects.toThrow(/capture_state\.drawer\.name/)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('also enforces full-object shape on eventDrawer payload', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'canonical-row-event-'))
    const badRow = path.join(tempDir, 'event-string.yml')
    try {
      await writeFile(
        badRow,
        [
          'surface_id: "/news-event-drawer"',
          'canonical_ref:',
          '  capture_state:',
          '    tab: "news"',
          '    eventDrawer: "EVENT-123"', // ← string · should fail
          'viewports:',
          '  - { browser: "chromium", label: "desktop-1280x800", width: 1280, height: 800 }',
        ].join('\n'),
        'utf8'
      )
      await expect(loadRow(badRow)).rejects.toThrow(/must be an event-shaped object/)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('accepts rows that inject a full canonical event object as eventDrawer payload', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'canonical-row-event-ok-'))
    const goodRow = path.join(tempDir, 'event-object.yml')
    try {
      await writeFile(
        goodRow,
        [
          'surface_id: "/news-event-drawer"',
          'canonical_ref:',
          '  capture_state:',
          '    tab: "news"',
          '    eventDrawer:',
          '      id: "event-2330-1"',
          '      lane: "macro"',
          '      dayOffset: -1',
          '      time: 13.6',
          '      title: "台積電法說更新"',
          '      source: "TWSE"',
          '      impact: "positive"',
          '      ticker: "2330"',
          'viewports:',
          '  - { browser: "chromium", label: "desktop-1280x800", width: 1280, height: 800 }',
        ].join('\n'),
        'utf8'
      )
      const row = await loadRow(goodRow)
      expect(row.captureState.eventDrawer).toEqual({
        id: 'event-2330-1',
        lane: 'macro',
        dayOffset: -1,
        time: 13.6,
        title: '台積電法說更新',
        source: 'TWSE',
        impact: 'positive',
        ticker: '2330',
      })
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('rejects event drawer payloads that omit the required time field', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'canonical-row-event-missing-time-'))
    const badRow = path.join(tempDir, 'event-missing-time.yml')
    try {
      await writeFile(
        badRow,
        [
          'surface_id: "/news-event-drawer"',
          'canonical_ref:',
          '  capture_state:',
          '    tab: "news"',
          '    eventDrawer:',
          '      id: "event-2330-1"',
          '      lane: "macro"',
          '      dayOffset: -1',
          '      title: "台積電法說更新"',
          '      source: "TWSE"',
          '      impact: "positive"',
          'viewports:',
          '  - { browser: "chromium", label: "desktop-1280x800", width: 1280, height: 800 }',
        ].join('\n'),
        'utf8'
      )
      await expect(loadRow(badRow)).rejects.toThrow(/capture_state\.eventDrawer\.time/)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})
