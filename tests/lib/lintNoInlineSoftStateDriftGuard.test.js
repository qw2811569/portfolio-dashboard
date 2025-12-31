import fs from 'node:fs'
import path from 'node:path'
import * as espree from 'espree'
import { Linter } from 'eslint'
import { describe, expect, it } from 'vitest'
import noInlineSoftState from '../../eslint-rules/no-inline-soft-state.js'
import {
  SOFT_STATE_LIST,
  SOFT_STATE_SURFACES,
  getSoftStateMessage,
} from '../../src/lib/copyTokens.js'

/**
 * B-020 split B4 (full-sweep 2026-05-25). The lint rule
 * `codebase-rules/no-inline-soft-state` carries a hardcoded
 * `BANNED_PHRASES` set so it can run without importing the runtime
 * registry. This test catches the obvious drift: every label that
 * `getSoftStateMessage` emits for any (surface, state) combination
 * MUST appear in the lint rule's banned set, otherwise the rule
 * could silently miss a new registry phrase.
 *
 * The test extracts the rule's `BANNED_PHRASES` literal by reading
 * the rule source file (same pattern as
 * `viteLocalApiBridgeDrift.test.js`).
 */

const repoRoot = path.resolve(import.meta.dirname, '..', '..')

function extractBannedPhrases() {
  const source = fs.readFileSync(
    path.join(repoRoot, 'eslint-rules', 'no-inline-soft-state.js'),
    'utf8'
  )
  const start = source.indexOf('const BANNED_PHRASES = new Set([')
  if (start < 0) throw new Error('BANNED_PHRASES literal not found')
  const end = source.indexOf('])', start)
  const body = source.slice(start, end)
  const phrases = new Set()
  for (const match of body.matchAll(/'([^'\n]+)'/g)) {
    phrases.add(match[1])
  }
  return phrases
}

// R2 (Codex Wave 4d P2): derive the surface list from the registry
// itself so a future surface addition automatically widens this
// cross-check. Pre-R2 the test hardcoded a 6-item list; if
// `copyTokens.js` shipped a new surface (e.g. `alerts`) the new
// label could land without being in the rule's BANNED_PHRASES.

describe('eslint-rules/no-inline-soft-state · B-020 B4 drift guard', () => {
  it('exposes a non-empty BANNED_PHRASES set (sanity)', () => {
    const phrases = extractBannedPhrases()
    expect(phrases.size).toBeGreaterThan(5)
  })

  it('R2: SOFT_STATE_SURFACES is exported and contains the documented surfaces', () => {
    // Sanity: registry exports the canonical surface keys; the drift
    // guard relies on this list (rather than a frozen test-local
    // literal) so new surfaces are auto-covered.
    expect(SOFT_STATE_SURFACES.length).toBeGreaterThanOrEqual(5)
    for (const surface of ['default', 'news', 'overview', 'holdings', 'daily', 'research']) {
      expect(SOFT_STATE_SURFACES).toContain(surface)
    }
  })

  it('every registry label is present in BANNED_PHRASES (derives surfaces from registry)', () => {
    const phrases = extractBannedPhrases()
    const missing = []
    for (const surface of SOFT_STATE_SURFACES) {
      for (const state of SOFT_STATE_LIST) {
        const message = getSoftStateMessage({
          surface: /** @type {any} */ (surface),
          state,
        })
        if (!phrases.has(message.label)) {
          missing.push({ surface, state, label: message.label })
        }
      }
    }
    expect(
      missing,
      `Lint rule BANNED_PHRASES missing labels: ${JSON.stringify(missing, null, 2)}`
    ).toEqual([])
  })

  it('keeps the service banner registry copy in lint parity and retains prior headlines', () => {
    const source = fs.readFileSync(path.join(repoRoot, 'src/hooks/useUpstreamHealth.js'), 'utf8')
    const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
    const banner = ast.body
      .flatMap((node) => node.declarations || [])
      .find((node) => node.id.name === 'SERVICE_BANNER')
    expect(banner).toBeDefined()
    const phrases = extractBannedPhrases()
    for (const field of ['headline', 'body']) {
      const text = banner.init.properties.find((node) => node.key.name === field).value.value
      expect(text).toBeTruthy()
      expect(phrases.has(text), `missing SERVICE_BANNER.${field}: ${text}`).toBe(true)
    }
    for (const text of [
      '多項資料狀態需確認 · 請檢查日期與範圍',
      '資料源暫時卡住 · 系統先用前一版數字撐 · 稍後自動補正',
    ])
      expect(phrases.has(text)).toBe(true)
  })

  it('allows the canonical SERVICE_BANNER declaration but rejects duplicates elsewhere', () => {
    const linter = new Linter()
    const config = [
      {
        languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
        plugins: { 'codebase-rules': { rules: { 'no-inline-soft-state': noInlineSoftState } } },
        rules: { 'codebase-rules/no-inline-soft-state': 'error' },
      },
    ]
    const source = fs.readFileSync(path.join(repoRoot, 'src/hooks/useUpstreamHealth.js'), 'utf8')
    const filename = path.join(repoRoot, 'src/hooks/useUpstreamHealth.js')
    expect(linter.verify(source, config, { filename })).toEqual([])
    const duplicate = `const OTHER_COPY = '部分資料狀態異常或更新失敗'`
    expect(linter.verify(source + '\n' + duplicate, config, { filename })).toHaveLength(1)
    expect(
      linter.verify(duplicate, config, { filename: path.join(repoRoot, 'src/hooks/other.js') })
    ).toHaveLength(1)
  })

  it('rule module exports a valid ESLint rule shape (meta + create)', () => {
    expect(noInlineSoftState).toMatchObject({
      meta: { type: 'problem', schema: [] },
      create: expect.any(Function),
    })
  })

  it('create() returns visitors for JSXText, Literal, TemplateLiteral', () => {
    const visitors = noInlineSoftState.create({
      getFilename: () => 'src/components/example.jsx',
      report: () => {},
    })
    expect(typeof visitors.JSXText).toBe('function')
    expect(typeof visitors.Literal).toBe('function')
    expect(typeof visitors.TemplateLiteral).toBe('function')
  })

  it('flags JSXText nodes containing a banned phrase', () => {
    const reports = []
    const visitors = noInlineSoftState.create({
      getFilename: () => 'src/components/example.jsx',
      report: (msg) => reports.push(msg),
    })
    visitors.JSXText({ value: '資料還在補齊', type: 'JSXText' })
    expect(reports).toHaveLength(1)
    expect(reports[0].message).toContain('資料還在補齊')
  })

  it('flags Literal strings containing a banned phrase', () => {
    const reports = []
    const visitors = noInlineSoftState.create({
      getFilename: () => 'src/components/example.jsx',
      report: (msg) => reports.push(msg),
    })
    visitors.Literal({ value: '新聞脈絡整理中', type: 'Literal' })
    expect(reports).toHaveLength(1)
  })

  it('flags TemplateLiteral quasis containing a banned phrase', () => {
    const reports = []
    const visitors = noInlineSoftState.create({
      getFilename: () => 'src/components/example.jsx',
      report: (msg) => reports.push(msg),
    })
    visitors.TemplateLiteral({
      type: 'TemplateLiteral',
      quasis: [{ value: { cooked: '組合資料補齊中' } }],
    })
    expect(reports).toHaveLength(1)
  })

  it('does NOT flag bespoke domain copy that lacks any banned phrase', () => {
    const reports = []
    const visitors = noInlineSoftState.create({
      getFilename: () => 'src/components/example.jsx',
      report: (msg) => reports.push(msg),
    })
    // Bespoke holding-domain copy in HoldingDrillPane.jsx — must
    // NOT trigger because no registry phrase appears verbatim.
    visitors.JSXText({ value: '估值資料暫時還沒跟上，晚點再回來看一眼。', type: 'JSXText' })
    visitors.JSXText({
      value: '估值計算中 · 明早 06:00 自動更新',
      type: 'JSXText',
    })
    expect(reports).toEqual([])
  })

  it('does NOT flag the copyTokens.js source file itself', () => {
    const reports = []
    const visitors = noInlineSoftState.create({
      getFilename: () => 'src/lib/copyTokens.js',
      report: (msg) => reports.push(msg),
    })
    visitors.Literal({ value: '資料還在補齊', type: 'Literal' })
    expect(reports).toEqual([])
  })

  // R2 (Codex Wave 4d P3): old test claimed it covered "concatenation"
  // but actually exercised substring-in-a-single-JSXText. Rename for
  // honesty, then add a separate explicit concat case.
  it('flags JSXText where a banned phrase appears as a substring of a longer message', () => {
    const reports = []
    const visitors = noInlineSoftState.create({
      getFilename: () => 'src/components/example.jsx',
      report: (msg) => reports.push(msg),
    })
    visitors.JSXText({ value: '⚠ 卡住了，請稍候', type: 'JSXText' })
    expect(reports.length).toBeGreaterThan(0)
  })

  it('R2: flags multi-literal concatenation where one operand carries the banned phrase', () => {
    // Production pattern: `'前綴 ' + '資料還在補齊'`. ESLint visits
    // each Literal independently; the second one alone must fire.
    const reports = []
    const visitors = noInlineSoftState.create({
      getFilename: () => 'src/components/example.jsx',
      report: (msg) => reports.push(msg),
    })
    // Two separate Literal node visits (simulates ESLint walking a
    // BinaryExpression with two string operands).
    visitors.Literal({ value: '前綴 ', type: 'Literal' })
    visitors.Literal({ value: '資料還在補齊', type: 'Literal' })
    expect(reports).toHaveLength(1)
    expect(reports[0].message).toContain('資料還在補齊')
  })
})
