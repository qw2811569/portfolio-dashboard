// @ts-check
// #18 (decision 2026-10-03-e2e-evidence-output, D3; Codex R13 F4): the UX-21 measurements report, EXECUTED — real files
// on disk, the Markdown actually written, and every emitted link resolved from where that Markdown lives back to the
// file the row cites. The spec's call site is locked by scripts/check-e2e-evidence-output.mjs.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { persistMeasurementRows } from '../e2e/support/uxMeasurementsReport.mjs'

let root = ''
let outside = ''
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'ux-report-repo-'))
  outside = mkdtempSync(path.join(os.tmpdir(), 'ux-report-out-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

const row = (overrides = {}) => ({
  phase: 'after',
  projectName: 'chromium',
  viewportId: 'w375',
  viewportLabel: '375',
  viewportWidth: 375,
  scenarioKey: 's1',
  scenarioLabel: 'S1',
  viewMode: 'portfolio',
  stickyHeight: 10,
  rootHeight: 20,
  hasUrgentAlert: false,
  hasHeaderNotice: false,
  screenshotPath: '',
  ...overrides,
})
/**
 * The report read as a document, not a string to search (Codex R17 P5: wrapping the table in a code fence kept every
 * `[shot](…)` text and made none of them a link — a text search still found them all). The format is fixed by D3: the
 * heading, a blank line, the header row, the delimiter row, then one table row per data row; every table line starts
 * with `|` at column 0 (no indent, no fence) and has the nine cells; nothing else. Links are read only from the last
 * cell of a table row — the place a Markdown renderer turns them into links.
 */
const HEADER =
  '| Project | Viewport | Scenario | View mode | Sticky px | Root px | Urgent | Notice | Screenshot |'
const DELIMITER = '| --- | --- | --- | --- | ---: | ---: | --- | --- | --- |'
const tableRows = (markdown, phase) => {
  const lines = markdown.split('\n')
  expect(lines.at(-1), 'the file ends with one newline').toBe('')
  const body = lines.slice(0, -1)
  expect(body.slice(0, 4)).toEqual([`# UX-21 ${phase} measurements`, '', HEADER, DELIMITER])
  return body.slice(4).map((line) => {
    expect(line, 'a table row at column 0').toMatch(/^\| .* \|$/u)
    const cells = line.slice(2, -2).split(' | ')
    expect(cells, line).toHaveLength(9)
    return cells
  })
}
const linksIn = (markdown, phase = 'after') =>
  tableRows(markdown, phase)
    .map((cells) => /^\[shot\]\(([^)]*)\)$/u.exec(cells[8])?.[1])
    .filter((href) => href !== undefined)
/**
 * The file a link destination opens (Codex R15b N4): only `A-Z a-z 0-9 - . _ ~ % /` may appear — no space, `#`, `?`,
 * `<` or parenthesis, so CommonMark reads one destination — then it is resolved as a URL from the Markdown's own file
 * URL and decoded. Resolving the raw text with path.resolve passed links a reader could not follow.
 */
const opens = (markdownPath, href) => {
  if (!/^[A-Za-z0-9\-._~%/]+$/u.test(href)) throw new Error(`not a safe link destination: ${href}`)
  return fileURLToPath(new URL(href, pathToFileURL(markdownPath)))
}
/** a real file at `file`, its directory created */
const plant = (file) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, 'PNG')
  return file
}

describe('persistMeasurementRows (UX-21 report, D3)', () => {
  it('every emitted link resolves, from where the Markdown is, to the file its row cites', () => {
    const inRepo = plant(path.join(root, '.playwright-artifacts', 'ux', 'a.png'))
    const elsewhere = plant(path.join(outside, 'run', 'b.png'))
    const markdownPath = path.join(root, '.tmp', 'ux-21', 'deep', 'after.md')
    mkdirSync(path.dirname(markdownPath), { recursive: true })

    persistMeasurementRows({
      jsonPath: path.join(root, '.tmp', 'ux-21', 'after.json'),
      markdownPath,
      phase: 'after',
      rootDir: root,
      nextRows: [
        row({ scenarioKey: 's1', screenshotPath: '.playwright-artifacts/ux/a.png' }),
        row({ scenarioKey: 's2', scenarioLabel: 'S2', screenshotPath: elsewhere }),
      ],
    })

    const links = linksIn(readFileSync(markdownPath, 'utf8'))
    expect(links).toHaveLength(2)
    const resolved = links.map((link) => opens(markdownPath, link))
    for (const target of resolved) expect(existsSync(target), target).toBe(true)
    expect(resolved.map((target) => realpathSync(target)).sort()).toEqual(
      [realpathSync(inRepo), realpathSync(elsewhere)].sort()
    )
  })

  it('the same links resolve when the Markdown lives somewhere else — the anchor follows markdownPath', () => {
    const shot = plant(path.join(root, '.playwright-artifacts', 'ux', 'a.png'))
    for (const markdownPath of [
      path.join(root, 'top.md'),
      path.join(root, '.tmp', 'a', 'b', 'c', 'deep.md'),
      path.join(outside, 'report', 'away.md'),
    ]) {
      mkdirSync(path.dirname(markdownPath), { recursive: true })
      persistMeasurementRows({
        jsonPath: `${markdownPath}.json`,
        markdownPath,
        phase: 'after',
        rootDir: root,
        nextRows: [row({ screenshotPath: '.playwright-artifacts/ux/a.png' })],
      })
      const [link] = linksIn(readFileSync(markdownPath, 'utf8'))
      expect(realpathSync(opens(markdownPath, link)), markdownPath).toBe(realpathSync(shot))
    }
  })

  it('directories with a space, #, ? or parenthesis: every row still links to its own file (Codex R15b N4)', () => {
    const tails = [
      'export receipts/a.png',
      'export#1/b.png',
      'run?2/c.png',
      'x (y)/d).png',
      '證據/e.png',
    ]
    const planted = tails.map((tail) => plant(path.join(root, '.playwright-artifacts', tail)))
    const markdownPath = path.join(root, '.tmp', 'ux 21', 'after.md')
    mkdirSync(path.dirname(markdownPath), { recursive: true })
    persistMeasurementRows({
      jsonPath: path.join(root, '.tmp', 'ux 21', 'after.json'),
      markdownPath,
      phase: 'after',
      rootDir: root,
      nextRows: tails.map((tail, index) =>
        row({
          scenarioKey: `s${index}`,
          scenarioLabel: `S${index}`,
          screenshotPath: `.playwright-artifacts/${tail}`,
        })
      ),
    })
    const links = linksIn(readFileSync(markdownPath, 'utf8'))
    expect(links).toHaveLength(tails.length)
    expect(links.map((link) => realpathSync(opens(markdownPath, link))).sort()).toEqual(
      planted.map((file) => realpathSync(file)).sort()
    )
  })

  // Codex R17b Q3: the sets of links matched, so a renderer that took each link from the unsorted index passed
  it('every table row links to its own file, also when the rows have to be re-sorted', () => {
    const planted = {
      Zeta: plant(path.join(root, '.playwright-artifacts', 'zeta', 'shot.png')),
      Alpha: plant(path.join(root, '.playwright-artifacts', 'alpha', 'shot.png')),
      Mu: plant(path.join(root, '.playwright-artifacts', 'mu', 'shot.png')),
    }
    const markdownPath = path.join(root, 'rows.md')
    persistMeasurementRows({
      jsonPath: path.join(root, 'rows.json'),
      markdownPath,
      phase: 'after',
      rootDir: root,
      // given out of order on purpose: the table sorts by scenario label
      nextRows: ['Zeta', 'Alpha', 'Mu'].map((label) =>
        row({
          scenarioKey: label.toLowerCase(),
          scenarioLabel: label,
          screenshotPath: `.playwright-artifacts/${label.toLowerCase()}/shot.png`,
        })
      ),
    })
    const rows = tableRows(readFileSync(markdownPath, 'utf8'), 'after')
    expect(rows.map((cells) => cells[2])).toEqual(['Alpha', 'Mu', 'Zeta'])
    for (const cells of rows) {
      const href = /^\[shot\]\(([^)]*)\)$/u.exec(cells[8])?.[1]
      expect(href, cells[2]).toBeDefined()
      expect(realpathSync(opens(markdownPath, href)), cells[2]).toBe(
        realpathSync(planted[cells[2]])
      )
    }
  })

  it('writes the table to markdownPath and the merged rows beside it; nothing else', () => {
    const markdownPath = path.join(root, 'report.md')
    const jsonPath = path.join(root, 'report.json')
    const rows = persistMeasurementRows({
      jsonPath,
      markdownPath,
      phase: 'before',
      rootDir: root,
      nextRows: [row({ phase: 'before' })],
    })
    const markdown = readFileSync(markdownPath, 'utf8')
    expect(tableRows(markdown, 'before')).toHaveLength(1)
    expect(markdown.startsWith('# UX-21 before measurements\n')).toBe(true)
    expect(markdown).toContain('| chromium | 375 | S1 | portfolio | 10 | 20 | no | no |')
    expect(JSON.parse(readFileSync(jsonPath, 'utf8'))).toEqual(rows)
  })

  it('merges by phase × project × viewport × scenario: a newer row replaces the older one', () => {
    const jsonPath = path.join(root, 'rows.json')
    const markdownPath = path.join(root, 'rows.md')
    const base = { jsonPath, markdownPath, phase: 'after', rootDir: root }
    persistMeasurementRows({
      ...base,
      nextRows: [row({ stickyHeight: 1 }), row({ scenarioKey: 's2', stickyHeight: 2 })],
    })
    const rows = persistMeasurementRows({ ...base, nextRows: [row({ stickyHeight: 99 })] })
    expect(rows.map((r) => [r.scenarioKey, r.stickyHeight]).sort()).toEqual([
      ['s1', 99],
      ['s2', 2],
    ])
  })

  it.each([
    ['not JSON', 'oops'],
    ['an object, not an array', '{"rows": []}'],
  ])('a previous file that is %s counts as no previous rows', (_label, previous) => {
    const jsonPath = path.join(root, 'rows.json')
    writeFileSync(jsonPath, previous)
    const rows = persistMeasurementRows({
      jsonPath,
      markdownPath: path.join(root, 'rows.md'),
      phase: 'after',
      rootDir: root,
      nextRows: [row()],
    })
    expect(rows).toHaveLength(1)
  })

  it('a row without a screenshot gets an empty cell, not a link to nowhere', () => {
    const markdownPath = path.join(root, 'empty.md')
    persistMeasurementRows({
      jsonPath: path.join(root, 'empty.json'),
      markdownPath,
      phase: 'after',
      rootDir: root,
      nextRows: [row({ screenshotPath: '' })],
    })
    expect(linksIn(readFileSync(markdownPath, 'utf8'))).toEqual([])
  })
})
