#!/usr/bin/env node
// Grandfather codemod for ROOT-A gate (codebase-rules/no-missing-as-zero).
// Runs ESLint, finds every existing violation, and inserts an
// `eslint-disable-next-line` carrying a grandfather reason at the exact line.
// Idempotent (skips lines already disabled). Descending insertion so earlier
// line numbers don't shift. Existing violations become a greppable migration
// backlog: `grep -rn "grandfathered/2026-06-21" src`.
import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const RULE = 'codebase-rules/no-missing-as-zero'
const REASON = `// eslint-disable-next-line ${RULE} -- grandfathered/2026-06-21 (ROOT-A pending migration)`

// The rule is wired as 'error' in eslint.config.js for src/{components,hooks,pages,lib}
// and api/**; run config-driven ESLint over both trees and filter by ruleId below.
let raw
try {
  raw = execSync(`npx eslint src/ api/ --format json`, {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
} catch (err) {
  // ESLint exits non-zero when it reports errors — that's expected; use its stdout.
  raw = err.stdout
}
if (!raw) {
  console.error('no eslint output')
  process.exit(1)
}

const results = JSON.parse(raw)
let filesTouched = 0
let inserted = 0
/** @type {string[]} sites that can't be grandfathered with a comment (template/JSX) */
const manualFix = []

for (const file of results) {
  const hits = (file.messages || []).filter((m) => m.ruleId === RULE)
  if (!hits.length) continue
  const lines = readFileSync(file.filePath, 'utf8').split('\n')
  // Unique target lines, descending so insertions don't shift later targets.
  const targetLines = [...new Set(hits.map((m) => m.line))].sort((a, b) => b - a)
  let changed = false
  for (const lineNo of targetLines) {
    const idx = lineNo - 1
    const prev = lines[idx - 1] || ''
    if (prev.includes(RULE)) continue // already disabled (idempotent)
    // A `// eslint-disable` line inside a template literal becomes literal string
    // text (corrupts the value) AND fails to suppress. Backtick-parity heuristic:
    // odd backtick count before this line → inside a template literal → skip and
    // report for a hand-fix (same for JSX text, which trips jsx-no-comment-textnodes).
    const backticksBefore = lines.slice(0, idx).join('\n').split('`').length - 1
    if (backticksBefore % 2 === 1) {
      manualFix.push(`${file.filePath}:${lineNo} (inside template literal — fix in code)`)
      continue
    }
    const indent = (lines[idx].match(/^\s*/) || [''])[0]
    lines.splice(idx, 0, indent + REASON)
    inserted += 1
    changed = true
  }
  if (changed) {
    writeFileSync(file.filePath, lines.join('\n'))
    filesTouched += 1
  }
}

console.log(`grandfathered ${inserted} violations across ${filesTouched} files`)
if (manualFix.length) {
  console.log(`\n${manualFix.length} site(s) need a hand-fix (cannot grandfather inside template/JSX):`)
  manualFix.forEach((m) => console.log(`  - ${m}`))
}
