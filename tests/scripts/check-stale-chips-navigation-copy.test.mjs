// @vitest-environment node

import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  analyzeNavigationSource,
  CANONICAL_CONSUMERS,
  scanStaleChipsNavigationCopy,
} from '../../scripts/check-stale-chips-navigation-copy.mjs'

describe('Chips navigation semantic-class gate', () => {
  it('keeps the current source tree on the canonical label with no stale routing copy', () => {
    expect(CANONICAL_CONSUMERS).toEqual(
      expect.arrayContaining([
        'src/components/Header.jsx',
        'src/components/reports/DailyReadyMetaDisclosure.jsx',
        'src/hooks/useCmdK.js',
      ])
    )
    expect(scanStaleChipsNavigationCopy()).toEqual([])
  })

  it.each([
    [
      'src/components/Header.jsx',
      "import { CHIPS_NAV_LABEL } from '../lib/navigationTabs.js'\nconst labels = { research: '深度研究' }\nvoid CHIPS_NAV_LABEL\n",
      'research-route-label',
    ],
    [
      'src/hooks/useCmdK.js',
      "import { CHIPS_NAV_LABEL } from '../lib/navigationTabs.js'\nconst item = { key: 'research', label: '深度研究' }\nconst command = ['打開研究頁', '切到深度研究']\nvoid CHIPS_NAV_LABEL\n",
      'stale-navigation-copy',
    ],
    [
      'src/components/reports/DailyReadyMetaDisclosure.jsx',
      "import { CHIPS_NAV_LABEL } from '../../lib/navigationTabs.js'\nconst label = '前往深度研究'\nvoid CHIPS_NAV_LABEL\n",
      'daily-deep-research-cta',
    ],
  ])('rejects the exact pre-fix copy in %s', (file, source, expectedSignal) => {
    const messages = analyzeNavigationSource(file, source).violations.flatMap((violation) => [
      violation.kind,
      violation.patternId,
    ])
    expect(messages).toContain(expectedSignal)
  })

  it('rejects a correct-looking 籌碼 hardcode in a known consumer', () => {
    const source =
      "import { CHIPS_NAV_LABEL } from '../lib/navigationTabs.js'\nconst label = '籌碼'\nvoid CHIPS_NAV_LABEL\n"
    const result = analyzeNavigationSource('src/components/Header.jsx', source)

    expect(result.violations.map((violation) => violation.kind)).toContain(
      'hardcoded-canonical-label'
    )
  })

  it('keeps the exact genuine research accuracy-resource label outside this navigation class', () => {
    const source = "const RESOURCE_LABELS = {\n  research: '深度研究',\n}\n"
    expect(analyzeNavigationSource('src/lib/accuracyGateUi.js', source).violations).toEqual([])
  })

  it('runs as the check:chips-navigation-copy CLI gate', () => {
    const output = execFileSync('node', ['scripts/check-stale-chips-navigation-copy.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    expect(output).toMatch(/\[chips-navigation-copy\] OK/u)
    expect(readFileSync('scripts/check-stale-chips-navigation-copy.mjs', 'utf8')).not.toContain(
      '\0'
    )
  })
})

describe('#884 concept scan, independent of canonical consumers', () => {
  const cases = [
    ["export const label = '籌碼面'", 'legacy-page-name'],
    ['export const label = "籌碼面"', 'legacy-page-name'],
    ['export const label = `籌碼面 · ${day}`', 'legacy-page-name'],
    ['export const label = <h1>籌碼面</h1>', 'legacy-page-name'],
    ["export const label = '籌碼'", 'hardcoded-canonical-label'],
    ['export const label = "籌碼"', 'hardcoded-canonical-label'],
    ["export const label = '籌碼 ·'", 'hardcoded-canonical-label'],
    ['export const label = "籌碼 ·"', 'hardcoded-canonical-label'],
    ['export const label = `籌碼`', 'hardcoded-canonical-label'],
    ['export const label = `籌碼 ·`', 'hardcoded-canonical-label'],
    ['export const label = `籌碼 · ${day}`', 'hardcoded-canonical-label'],
    ['export const label = <h1>籌碼</h1>', 'hardcoded-canonical-label'],
    ['export const label = <h1> 籌碼 · </h1>', 'hardcoded-canonical-label'],
    [String.raw`export const label = '\u7c4c\u78bc'`, 'hardcoded-canonical-label'],
  ]
  it.each(cases)('rejects new non-importing surface: %s', (source, kind) => {
    expect(analyzeNavigationSource('src/components/NewSurface.jsx', source).violations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind })])
    )
  })
  it('preserves domain terms only at their reviewed function + line + bounded count', () => {
    const file = 'src/lib/analysisFramework.js'
    const source = readFileSync(file, 'utf8')
    expect(analyzeNavigationSource(file, source).violations).toEqual([])
    expect(analyzeNavigationSource(file, source + "\nconst title = '籌碼面'").violations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'legacy-page-name' })])
    )
    const anchor = "sections: ['基本面', '技術面', '籌碼面', '事件催化'],"
    expect(
      analyzeNavigationSource(file, source.replace(anchor, anchor + '\n' + anchor)).violations
    ).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'legacy-page-name' })]))
    expect(
      analyzeNavigationSource(file, source.replace('selectAnalysisFramework(', 'anotherFunction('))
        .violations
    ).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'legacy-page-name' })]))
  })
  it('does not mistake composite labels or comments for page names', () => {
    const source = "// 籌碼面\nconst tags = ['持倉籌碼', '籌碼焦點']; /* 籌碼 */"
    expect(analyzeNavigationSource('src/components/Other.jsx', source).violations).toEqual([])
  })
  it('runs the actual CLI against new surfaces, both existing sinks and allowance drift', () => {
    const root = mkdtempSync(join(tmpdir(), 'chips-page-name-'))
    const script = resolve('scripts/check-stale-chips-navigation-copy.mjs')
    const files = [
      'src/lib/navigationTabs.js',
      ...CANONICAL_CONSUMERS,
      'src/lib/accuracyGateUi.js',
      'src/lib/analysisFramework.js',
      'src/lib/fixedMarketNote.js',
    ]
    const put = (file, source) => {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), source)
    }
    const cli = () => spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' })
    try {
      for (const file of files) put(file, readFileSync(file, 'utf8'))
      put('src/data/tags.json', JSON.stringify({ tags: ['籌碼', '籌碼面'] }))
      expect(cli().status).toBe(0)
      const mutants = cases.map(([source, kind], index) => {
        const file = `src/components/NewSurface${index}.jsx`
        put(file, source)
        return { file, kind }
      })
      for (const ext of ['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs']) {
        const file = `src/new-page.${ext}`
        put(file, "export const title = '籌碼'")
        mutants.push({ file, kind: 'hardcoded-canonical-label' })
      }
      // One CLI run verifies every diagnostic independently; avoid paying the TS
      // parser startup once per spelling when the full CI suite is competing.
      const mutated = cli()
      expect(mutated.status, mutated.stderr).toBe(1)
      for (const { file, kind } of mutants) {
        expect(mutated.stderr).toContain(`${file}:1 [${kind}]`)
        rmSync(join(root, file))
      }
      for (const file of ['src/components/AppPanels.jsx', 'src/components/chips/ChipsPanel.jsx']) {
        const source = readFileSync(file, 'utf8')
        // Actual production sinks, retaining the import so it cannot be mistaken for coverage.
        const changed = file.endsWith('AppPanels.jsx')
          ? source.replace('title: CHIPS_NAV_LABEL', "title: '籌碼'")
          : source.replace('`${CHIPS_NAV_LABEL} ·`', "'籌碼 ·'")
        expect(changed).not.toBe(source)
        put(file, changed)
        expect(cli().status).toBe(1)
        put(file, source)
      }
      const domain = 'src/lib/analysisFramework.js'
      put(domain, readFileSync(domain, 'utf8').replace("'籌碼面',", "'分析分類',"))
      const result = cli()
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('[stale-allowance]')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 30000)
})
