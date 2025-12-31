#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

// GITHUB_BASE_REF in PR context is the bare branch name (e.g. "main"); the CI
// checkout only fetches origin refs, so prepend "origin/" unless the caller
// already passed a fully-qualified ref. Local fallback already includes prefix.
const rawBaseRef = process.env.GITHUB_BASE_REF || 'origin/main'
const baseRef = rawBaseRef.startsWith('origin/') ? rawBaseRef : `origin/${rawBaseRef}`

const newFiles = execFileSync(
  'git',
  [
    'diff',
    '--name-only',
    '--diff-filter=A',
    '--find-renames',
    `${baseRef}...HEAD`,
  ],
  { encoding: 'utf8' }
)
  .split('\n')
  .filter((f) =>
    /^src\/(components|hooks|pages|lib)\/.*\.(js|jsx)$/.test(f)
  )
  .filter((f) => !/\.test\.(js|jsx)$/.test(f))

const violations = []
for (const file of newFiles) {
  try {
    const head = readFileSync(file, 'utf8').split('\n').slice(0, 5).join('\n')
    if (!/\/\/\s*@ts-check\b/.test(head)) {
      violations.push(file)
    }
  } catch {
    // file may be removed later in the PR diff
  }
}

if (violations.length > 0) {
  console.error(
    '[check-new-file-has-tscheck] new files missing // @ts-check in first 5 lines:'
  )
  violations.forEach((f) => console.error('  - ' + f))
  console.error(
    '\nAdd `// @ts-check` to the top per docs/decisions/2026-05-03-typecheck-strategy.md'
  )
  process.exit(1)
}

console.log(
  `[check-new-file-has-tscheck] OK · ${newFiles.length} new file(s) all have @ts-check`
)
