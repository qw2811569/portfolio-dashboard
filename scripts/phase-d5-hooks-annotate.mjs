#!/usr/bin/env node
// One-off: insert `// eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03`
// immediately above every `try {` in src/hooks/**/*.js (excluding hooks/api/).
// Per Phase D.5: each site needs typed-error mapping but volume (~80) requires bulk-annotate first.
// Use grep `legacy/2026-05-03` later to enumerate refactor backlog.

import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const ROOT = '/Users/chenkuichen/app/test'
const DISABLE_COMMENT =
  '// eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03'

const filesRaw = execFileSync(
  'grep',
  ['-lrn', '^\\s*try\\s*{', `${ROOT}/src/hooks/`, '--include=*.js'],
  { encoding: 'utf8' }
)

const files = filesRaw
  .split('\n')
  .filter(Boolean)
  .filter((f) => !f.includes('/hooks/api/'))

let totalInserted = 0

for (const file of files) {
  const original = readFileSync(file, 'utf8')
  const lines = original.split('\n')
  const tryRegex = /^(\s*)try\s*{/
  const out = []
  let inserted = 0

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const match = line.match(tryRegex)
    if (match) {
      const prev = i > 0 ? lines[i - 1] : ''
      if (!/codebase-rules\/no-component-trycatch/.test(prev)) {
        out.push(`${match[1]}${DISABLE_COMMENT}`)
        inserted++
      }
    }
    out.push(line)
  }

  if (inserted > 0) {
    writeFileSync(file, out.join('\n'))
    console.log(`  ${file.replace(ROOT + '/', '')} · +${inserted}`)
    totalInserted += inserted
  }
}

console.log(`\nTotal: ${totalInserted} disable comments inserted across ${files.length} files`)
