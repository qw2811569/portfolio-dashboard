// @ts-check
/**
 * Fixture provenance gate (Codex R16 on PR-HPI-2b): the manifests and the README cohort table are
 * falsifiable declarations about the raw fixture bytes. Each tooth below tampers ONE thing in a temp
 * copy of the real fixture tree and expects the gate to name it.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FIXTURE_ROOT, captureDay, checkFixtureProvenance, parseCohorts, parseManifest } from '../../scripts/check-corporate-action-fixture-provenance.mjs'

const repoRoot = process.cwd()
const SCRIPT = path.join(repoRoot, 'scripts/check-corporate-action-fixture-provenance.mjs')

const roots = []
function copyOfRepoFixtures() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'fixture-provenance-'))
  roots.push(root)
  cpSync(path.join(repoRoot, FIXTURE_ROOT), path.join(root, FIXTURE_ROOT), { recursive: true })
  return root
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true })
})

/** replace exactly one occurrence of `from` in the file, asserting it exists */
function edit(root, relative, from, to) {
  const file = path.join(root, FIXTURE_ROOT, relative)
  const text = readFileSync(file, 'utf8')
  expect(text.split(from).length - 1, `'${from}' must occur exactly once in ${relative}`).toBe(1)
  writeFileSync(file, text.replace(from, () => to))
}

describe('check:corporate-action-fixture-provenance', () => {
  it('the committed fixture tree passes: 30 fixtures across 2 capture cohorts', () => {
    const result = checkFixtureProvenance(repoRoot)
    expect(result.problems).toEqual([])
    expect(result).toMatchObject({ ok: true, fixtures: 30, cohorts: 2 })
    const out = execFileSync('node', [SCRIPT], { cwd: repoRoot, encoding: 'utf8' })
    expect(out).toMatch(/30 fixtures \/ 2 capture cohorts verified OK/u)
  })

  it('captureDay: real calendar day with its real weekday label, else null', () => {
    expect(captureDay('2026-09-11(Fri)T01:25:09+0800')).toBe('2026-09-11(Fri)')
    expect(captureDay('2026-09-10(Thu)T23:41+0800')).toBe('2026-09-10(Thu)')
    expect(captureDay('2026-09-11(Thu)T01:25:09+0800')).toBeNull() // wrong weekday
    expect(captureDay('2026-02-30(Mon)T01:25:09+0800')).toBeNull() // not a day
    expect(captureDay('2026-09-11T01:25:09+0800')).toBeNull() // no weekday label
    expect(captureDay('2026-09-11(Fri)T01:25:09+0900')).toBeNull() // not Taipei
    // Codex R18 m72: the clock is a value domain, not a digit shape
    expect(captureDay('2026-09-10(Thu)T24:00+0800')).toBeNull()
    expect(captureDay('2026-09-10(Thu)T23:60+0800')).toBeNull()
    expect(captureDay('2026-09-10(Thu)T23:59:60+0800')).toBeNull()
    expect(captureDay('2026-09-10(Thu)T23:59:59+0800')).toBe('2026-09-10(Thu)')
    expect(captureDay('2026-09-10(Thu)T00:00+0800')).toBe('2026-09-10(Thu)')
  })

  it('Codex R18 m72: a manifest capture timestamp with an impossible clock (`T24:99`) is red end to end', () => {
    const root = copyOfRepoFixtures()
    edit(root, 'twse/MANIFEST.md', '2026-09-10(Thu)T23:41+0800', '2026-09-10(Thu)T24:99+0800')
    const { ok, problems } = checkFixtureProvenance(root)
    expect(ok).toBe(false)
    expect(problems).toContainEqual(expect.stringMatching(/twse\/MANIFEST\.md:\d+: 't187ap03_L-listed-catalog\.json' capture timestamp '2026-09-10\(Thu\)T24:99\+0800' is not/u))
  })

  it('Codex R16 m68: the README moving the preannouncement cohort back to 2026-09-10(Thu) is red', () => {
    const root = copyOfRepoFixtures()
    edit(root, 'README.md', '| `2026-09-11(Fri)` | `tpex/decap-current-2026-09-11.json`, `tpex/pvchgann-current-2026-09-11.json`', '| `2026-09-10(Thu)` | `tpex/decap-current-2026-09-11.json`, `tpex/pvchgann-current-2026-09-11.json`')
    const { ok, problems } = checkFixtureProvenance(root)
    expect(ok).toBe(false)
    expect(problems).toContainEqual(expect.stringMatching(/README\.md:\d+: 'tpex\/decap-current-2026-09-11\.json' is in cohort 2026-09-10\(Thu\) but its manifest capture is 2026-09-11\(Fri\)/u))
    expect(problems).toContainEqual(expect.stringMatching(/'tpex\/pvchgann-current-2026-09-11\.json' is in cohort 2026-09-10\(Thu\)/u))
  })

  it('a fixture dropped from every cohort row (so the wildcard row claims it) is red on the wildcard row', () => {
    const root = copyOfRepoFixtures()
    edit(root, 'README.md', '`tpex/decap-current-2026-09-11.json`, `tpex/pvchgann-current-2026-09-11.json`', '`tpex/pvchgann-current-2026-09-11.json`')
    const { problems } = checkFixtureProvenance(root)
    expect(problems).toEqual([expect.stringMatching(/README\.md:\d+: 'tpex\/\*' claims cohort 2026-09-10\(Thu\) but 'tpex\/decap-current-2026-09-11\.json' was captured 2026-09-11\(Fri\)/u)])
  })

  it('a fixture in no row at all, or in two rows, is red', () => {
    const root = copyOfRepoFixtures()
    edit(root, 'README.md', '| `2026-09-10(Thu)` | `twse/*`, `tpex/*`, `finmind/*`', '| `2026-09-10(Thu)` | `twse/*`, `finmind/*`, `tpex/pvchgann-current-2026-09-11.json`')
    const { problems } = checkFixtureProvenance(root)
    expect(problems).toContainEqual(expect.stringMatching(/'tpex\/pvchgann-current-2026-09-11\.json' already assigned on line \d+/u))
    expect(problems).toContainEqual(expect.stringMatching(/'tpex\/exdailyq-2024-12-26\.json' is in no capture cohort/u))
  })

  it('README prose mentioning a capture timestamp no manifest has is red', () => {
    const root = copyOfRepoFixtures()
    edit(root, 'README.md', '2026-09-11(Fri)T01:25 Asia/Taipei', '2026-09-10(Thu)T01:25 Asia/Taipei')
    const { problems } = checkFixtureProvenance(root)
    expect(problems).toEqual([expect.stringMatching(/README\.md: mentions capture timestamp '2026-09-10\(Thu\)T01:25' that no manifest entry has/u)])
  })

  it('a manifest capture timestamp with the WRONG weekday label is red', () => {
    const root = copyOfRepoFixtures()
    edit(root, 'tpex/MANIFEST.md', '| 2026-09-11(Fri)T01:25:09+0800 |              200 |   973 |', '| 2026-09-11(Thu)T01:25:09+0800 |              200 |   973 |')
    const { problems } = checkFixtureProvenance(root)
    expect(problems).toContainEqual(expect.stringMatching(/tpex\/MANIFEST\.md:\d+: 'decap-current-2026-09-11\.json' capture timestamp '2026-09-11\(Thu\)T01:25:09\+0800' is not/u))
  })

  it('tampered fixture bytes are red on both bytes and sha256; a manifest with the wrong sha256 is red', () => {
    const root = copyOfRepoFixtures()
    const file = path.join(root, FIXTURE_ROOT, 'tpex/pvchgann-current-2026-09-11.json')
    writeFileSync(file, `${readFileSync(file, 'utf8')} `)
    const { problems } = checkFixtureProvenance(root)
    expect(problems).toEqual([
      expect.stringMatching(/'pvchgann-current-2026-09-11\.json' declares bytes 317, file has 318/u),
      expect.stringMatching(/'pvchgann-current-2026-09-11\.json' declares sha256 906da8fe/u),
    ])
    const root2 = copyOfRepoFixtures()
    edit(root2, 'twse/MANIFEST.md', '`b56869179d6237ee5f744326cf0deba7768dcb77652abdc2196ad9fe432c47fa`', '`b56869179d6237ee5f744326cf0deba7768dcb77652abdc2196ad9fe432c47fb`')
    expect(checkFixtureProvenance(root2).problems).toEqual([expect.stringMatching(/'t187ap03_L-listed-catalog\.json' declares sha256 b568…?[0-9a-f]*fb, file is b568[0-9a-f]*fa/u)])
  })

  it('an undeclared file, a declared file that does not exist, and a duplicate declaration are red', () => {
    const root = copyOfRepoFixtures()
    writeFileSync(path.join(root, FIXTURE_ROOT, 'finmind/stray.json'), '{}')
    edit(root, 'finmind/MANIFEST.md', '| `TaiwanStockSplitPrice-0050.json`', '| `TaiwanStockSplitPrice-0051.json`')
    const { problems } = checkFixtureProvenance(root)
    expect(problems).toContainEqual(expect.stringMatching(/finmind\/MANIFEST\.md: 'stray\.json' exists but is not declared/u))
    expect(problems).toContainEqual(expect.stringMatching(/finmind\/MANIFEST\.md:\d+: 'TaiwanStockSplitPrice-0051\.json' has no file/u))
    expect(problems).toContainEqual(expect.stringMatching(/finmind\/MANIFEST\.md: 'TaiwanStockSplitPrice-0050\.json' exists but is not declared/u))
    const root2 = copyOfRepoFixtures()
    const manifest = path.join(root2, FIXTURE_ROOT, 'finmind/MANIFEST.md')
    const text = readFileSync(manifest, 'utf8')
    const row = text.split('\n').find((line) => line.startsWith('| `TaiwanStockSplitPrice-0050.json`'))
    writeFileSync(manifest, text.replace(row, () => `${row}\n${row}`))
    expect(checkFixtureProvenance(root2).problems).toEqual([expect.stringMatching(/'TaiwanStockSplitPrice-0050\.json' declared twice/u)])
  })

  it('a README without the cohort section, or a manifest missing, is red (not silently empty)', () => {
    const root = copyOfRepoFixtures()
    edit(root, 'README.md', '## Capture cohorts', '## Capture cohort')
    expect(checkFixtureProvenance(root).problems[0]).toMatch(/README\.md: missing the '## Capture cohorts' section/u)
    rmSync(path.join(root, FIXTURE_ROOT, 'tpex/MANIFEST.md'))
    expect(checkFixtureProvenance(root).problems).toContainEqual(expect.stringMatching(/tpex\/MANIFEST\.md: missing/u))
  })

  it('parsers: manifest rows are read by header name (column order free); cohort rows need exactly two cells', () => {
    const manifest = '| sha256 | fixture | bytes | 抓取時間 |\n| --- | --- | --- | --- |\n| `ab` | `x.json` | 3 | 2026-09-10(Thu)T00:00+0800 |\n'
    expect(parseManifest(manifest, 'm').entries).toEqual([{ file: 'x.json', captured: '2026-09-10(Thu)T00:00+0800', bytes: '3', sha256: 'ab', line: 3 }])
    const cohorts = '## Capture cohorts\n\n| capture date | fixtures |\n| --- | --- |\n| `2026-09-10(Thu)` | `a/x.json`, `b/*` |\n| bad |\n'
    const parsed = parseCohorts(cohorts, 'r')
    expect(parsed.rows).toEqual([{ day: '2026-09-10(Thu)', fixtures: ['a/x.json', 'b/*'], line: 5 }])
    expect(parsed.problems).toEqual(['r:6: cohort row must have 2 cells'])
  })
})
