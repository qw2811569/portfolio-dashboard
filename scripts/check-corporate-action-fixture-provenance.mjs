#!/usr/bin/env node
// @ts-check
//
// Corporate-action fixture provenance gate (Codex R16 on PR-HPI-2b).
//
// `tests/fixtures/corporate-actions/` keeps live-captured raw source bodies. Each `<source>/MANIFEST.md`
// declares, per file, the capture timestamp / bytes / sha256; the README declares which capture-date
// cohort every fixture belongs to. Before this gate nothing read either document: the README could say
// the TPEx preannouncement capture was `2026-09-10(Thu)` while the manifest said `2026-09-11(Fri)` and
// every suite stayed green (Codex R16 mutant m68). The declarations are now falsifiable:
//
//   1. every fixture file has exactly one manifest entry and every entry names an existing file
//   2. the entry's bytes and sha256 are the file's actual bytes and sha256
//   3. the capture timestamp is `YYYY-MM-DD(Ddd)Thh:mm[:ss]+0800` where the day is a real calendar day,
//      `Ddd` is that day's actual weekday (`2026-09-11(Thu)` is a lie, not a typo) and the clock is a
//      real time of day (hour 00..23, minute / second 00..59)
//   4. the README's `## Capture cohorts` table assigns every fixture to exactly one capture date, and
//      that date is the manifest's; `<source>/*` in a cohort row means "every fixture of that source not
//      named explicitly in another row" (still falsifiable: a new file captured on another day turns
//      the wildcard row red)
//   5. every `YYYY-MM-DD(Ddd)Thh:mm` timestamp the README prose mentions is the prefix of a manifest
//      capture timestamp
//
// Wired into `verify:local:static`. Run: node scripts/check-corporate-action-fixture-provenance.mjs

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { isCalendarDate } from '../api/_lib/jcs.js'

export const FIXTURE_ROOT = 'tests/fixtures/corporate-actions'
export const SOURCES = ['twse', 'tpex', 'finmind']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
// the clock is a VALUE domain, not a digit shape: hour 00..23, minute / second 00..59 (Codex R18 m72: `T24:99` passed)
const CAPTURE_RE = /^(\d{4}-\d{2}-\d{2})\((Mon|Tue|Wed|Thu|Fri|Sat|Sun)\)T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\+0800$/u
const SHA256_RE = /^[0-9a-f]{64}$/u
const README_TIMESTAMP_RE = /\d{4}-\d{2}-\d{2}\((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\)T\d{2}:\d{2}/gu

/** @param {string} dateText */
export function weekdayLabel(dateText) {
  return WEEKDAYS[new Date(`${dateText}T00:00:00Z`).getUTCDay()]
}

/** `2026-09-11(Fri)` — the calendar day with its (verified) weekday label, or null */
export function captureDay(timestamp) {
  const match = CAPTURE_RE.exec(timestamp)
  if (!match) return null
  const [, day, label] = match
  if (!isCalendarDate(day) || weekdayLabel(day) !== label) return null
  return `${day}(${label})`
}

/** split one markdown table line into trimmed cells (outer pipes dropped) */
function tableCells(line) {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null
  return trimmed.slice(1, -1).split('|').map((cell) => cell.trim())
}

const unbacktick = (cell) => cell.replace(/^`|`$/gu, '')

/**
 * Parse every table of a MANIFEST.md whose header has `fixture`, `抓取時間`, `bytes`, `sha256` columns.
 * @returns {{ entries: Array<{ file: string, captured: string, bytes: string, sha256: string, line: number }>, problems: string[] }}
 */
export function parseManifest(text, label) {
  const entries = []
  const problems = []
  const lines = text.split('\n')
  let columns = null
  for (let index = 0; index < lines.length; index += 1) {
    const cells = tableCells(lines[index])
    if (!cells) { columns = null; continue }
    if (cells.every((cell) => /^:?-+:?$/u.test(cell))) continue // separator row
    const headerIndex = { file: cells.indexOf('fixture'), captured: cells.indexOf('抓取時間'), bytes: cells.indexOf('bytes'), sha256: cells.indexOf('sha256') }
    if (Object.values(headerIndex).every((position) => position >= 0)) { columns = headerIndex; continue }
    if (!columns) continue // a table of another shape
    if (cells.length <= Math.max(...Object.values(columns))) { problems.push(`${label}:${index + 1}: row has ${cells.length} cells, fewer than the header`); continue }
    entries.push({ file: unbacktick(cells[columns.file]), captured: cells[columns.captured], bytes: cells[columns.bytes], sha256: unbacktick(cells[columns.sha256]), line: index + 1 })
  }
  return { entries, problems }
}

/**
 * Parse the README `## Capture cohorts` table: rows of `| <capture day> | <comma-separated fixtures> |`.
 * @returns {{ rows: Array<{ day: string, fixtures: string[], line: number }>, problems: string[] }}
 */
export function parseCohorts(text, label) {
  const rows = []
  const problems = []
  const lines = text.split('\n')
  const start = lines.findIndex((line) => line.trim() === '## Capture cohorts')
  if (start < 0) return { rows, problems: [`${label}: missing the '## Capture cohorts' section`] }
  let inTable = false
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.startsWith('## ')) break
    const cells = tableCells(line)
    if (!cells) { if (inTable) break; continue }
    if (cells.every((cell) => /^:?-+:?$/u.test(cell))) continue
    if (!inTable) { inTable = true; if (cells[0] === 'capture date') continue }
    if (cells.length !== 2) { problems.push(`${label}:${index + 1}: cohort row must have 2 cells`); continue }
    rows.push({ day: unbacktick(cells[0]), fixtures: cells[1].split(',').map((cell) => unbacktick(cell.trim())).filter(Boolean), line: index + 1 })
  }
  if (rows.length === 0) problems.push(`${label}: the '## Capture cohorts' table has no rows`)
  return { rows, problems }
}

/**
 * @param {string} repoRoot
 * @returns {{ ok: boolean, problems: string[], fixtures: number, cohorts: number }}
 */
export function checkFixtureProvenance(repoRoot = '.') {
  const problems = []
  const root = path.join(repoRoot, FIXTURE_ROOT)
  /** @type {Map<string, string>} `<source>/<file>` → verified capture day */
  const captureDayOf = new Map()
  for (const source of SOURCES) {
    const dir = path.join(root, source)
    const manifestPath = path.join(dir, 'MANIFEST.md')
    const label = `${FIXTURE_ROOT}/${source}/MANIFEST.md`
    if (!existsSync(manifestPath)) { problems.push(`${label}: missing`); continue }
    const { entries, problems: parseProblems } = parseManifest(readFileSync(manifestPath, 'utf8'), label)
    problems.push(...parseProblems)
    const files = readdirSync(dir).filter((name) => name !== 'MANIFEST.md').sort()
    const seen = new Map()
    for (const entry of entries) {
      const key = `${source}/${entry.file}`
      if (seen.has(entry.file)) { problems.push(`${label}:${entry.line}: '${entry.file}' declared twice (also line ${seen.get(entry.file)})`); continue }
      seen.set(entry.file, entry.line)
      const filePath = path.join(dir, entry.file)
      if (!files.includes(entry.file)) { problems.push(`${label}:${entry.line}: '${entry.file}' has no file`); continue }
      const actualBytes = statSync(filePath).size
      if (String(actualBytes) !== entry.bytes) problems.push(`${label}:${entry.line}: '${entry.file}' declares bytes ${entry.bytes}, file has ${actualBytes}`)
      if (!SHA256_RE.test(entry.sha256)) problems.push(`${label}:${entry.line}: '${entry.file}' sha256 is not 64 hex chars`)
      else {
        const actualSha = createHash('sha256').update(readFileSync(filePath)).digest('hex')
        if (actualSha !== entry.sha256) problems.push(`${label}:${entry.line}: '${entry.file}' declares sha256 ${entry.sha256}, file is ${actualSha}`)
      }
      const day = captureDay(entry.captured)
      if (!day) problems.push(`${label}:${entry.line}: '${entry.file}' capture timestamp '${entry.captured}' is not 'YYYY-MM-DD(Ddd)Thh:mm[:ss]+0800' with the real weekday`)
      else captureDayOf.set(key, day)
    }
    for (const file of files) if (!seen.has(file)) problems.push(`${label}: '${file}' exists but is not declared`)
  }

  const readmePath = path.join(root, 'README.md')
  const readmeLabel = `${FIXTURE_ROOT}/README.md`
  if (!existsSync(readmePath)) return { ok: false, problems: [...problems, `${readmeLabel}: missing`], fixtures: captureDayOf.size, cohorts: 0 }
  const readme = readFileSync(readmePath, 'utf8')
  const { rows, problems: cohortProblems } = parseCohorts(readme, readmeLabel)
  problems.push(...cohortProblems)
  /** @type {Map<string, number>} fixture → cohort row line */
  const assigned = new Map()
  const wildcardRows = []
  for (const row of rows) {
    if (captureDay(`${row.day}T00:00+0800`) !== row.day) problems.push(`${readmeLabel}:${row.line}: cohort date '${row.day}' is not 'YYYY-MM-DD(Ddd)' with the real weekday`)
    for (const fixture of row.fixtures) {
      if (/^(twse|tpex|finmind)\/\*$/u.test(fixture)) { wildcardRows.push({ row, source: fixture.slice(0, -2) }); continue }
      if (!captureDayOf.has(fixture)) { problems.push(`${readmeLabel}:${row.line}: '${fixture}' is not a declared fixture`); continue }
      if (assigned.has(fixture)) { problems.push(`${readmeLabel}:${row.line}: '${fixture}' already assigned on line ${assigned.get(fixture)}`); continue }
      assigned.set(fixture, row.line)
      if (captureDayOf.get(fixture) !== row.day) problems.push(`${readmeLabel}:${row.line}: '${fixture}' is in cohort ${row.day} but its manifest capture is ${captureDayOf.get(fixture)}`)
    }
  }
  for (const { row, source } of wildcardRows) {
    for (const [fixture, day] of captureDayOf) {
      if (!fixture.startsWith(`${source}/`) || assigned.has(fixture)) continue
      assigned.set(fixture, row.line)
      if (day !== row.day) problems.push(`${readmeLabel}:${row.line}: '${source}/*' claims cohort ${row.day} but '${fixture}' was captured ${day}`)
    }
  }
  for (const fixture of captureDayOf.keys()) if (!assigned.has(fixture)) problems.push(`${readmeLabel}: '${fixture}' is in no capture cohort`)

  const manifestCaptures = new Set()
  for (const source of SOURCES) {
    const manifestPath = path.join(root, source, 'MANIFEST.md')
    if (!existsSync(manifestPath)) continue
    for (const entry of parseManifest(readFileSync(manifestPath, 'utf8'), source).entries) manifestCaptures.add(entry.captured)
  }
  for (const stamp of readme.match(README_TIMESTAMP_RE) ?? []) {
    if (![...manifestCaptures].some((captured) => captured.startsWith(stamp))) problems.push(`${readmeLabel}: mentions capture timestamp '${stamp}' that no manifest entry has`)
  }

  return { ok: problems.length === 0, problems, fixtures: captureDayOf.size, cohorts: rows.length }
}

if (process.argv[1] && process.argv[1].endsWith('check-corporate-action-fixture-provenance.mjs')) {
  const result = checkFixtureProvenance('.')
  if (result.ok) {
    console.log(`check:corporate-action-fixture-provenance — ${result.fixtures} fixtures / ${result.cohorts} capture cohorts verified OK`)
  } else {
    for (const problem of result.problems) console.error(`check:corporate-action-fixture-provenance — ${problem}`)
    process.exit(1)
  }
}
