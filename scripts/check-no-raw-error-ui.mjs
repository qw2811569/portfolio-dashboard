#!/usr/bin/env node
// Verified 2026-05-03 by Phase H.3: no --diff-filter usage; rename detection
// not applicable to this script's logic.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const roots = process.argv.slice(2)
const targets = roots.length > 0 ? roots : ['src/components']
const EXTENSIONS = new Set(['.js', '.jsx'])
const ERROR_IDENTIFIER = String.raw`(?:err|error|e(?=\??\s*(?:[.)}\]<,;]|$))|[A-Za-z_]\w*(?:[Ee]rror|[Ee]rr|Failure|Fault|Reason))`
const ERROR_REFERENCE = String.raw`(?:${ERROR_IDENTIFIER}\??|[A-Za-z_]\w*\.error)`

const PATTERNS = [
  { name: 'String(error)', regex: new RegExp(String.raw`\bString\s*\(\s*${ERROR_IDENTIFIER}\s*\)`) },
  {
    name: 'error.toString()',
    regex: new RegExp(String.raw`\b${ERROR_IDENTIFIER}\??\s*\.\s*toString\s*\(`),
  },
  { name: 'raw error reason copy', regex: /錯誤原因/ },
  {
    name: 'setError(error.message)',
    regex: new RegExp(
      String.raw`\bset[A-Za-z0-9_]*Error\s*\(\s*${ERROR_REFERENCE}\s*\.\s*message\b`
    ),
  },
  {
    name: 'toast error.message',
    regex: new RegExp(
      String.raw`\b(?:emitSaved|flashSaved|toast|notify|setStatus|setMessage)\s*\([^)]*${ERROR_REFERENCE}\s*\.\s*message\b`
    ),
  },
  {
    name: 'template error.message',
    regex: new RegExp(String.raw`\$\{\s*${ERROR_REFERENCE}\s*\.\s*message\b`),
  },
  {
    name: 'object error: error.message',
    regex: new RegExp(String.raw`\{\s*error\s*:\s*${ERROR_REFERENCE}\s*\.\s*message\b`),
  },
  {
    name: 'message property from error.message',
    regex: new RegExp(String.raw`\bmessage\s*:\s*${ERROR_REFERENCE}\s*\.\s*message\b`),
  },
  {
    name: 'formatter receives error.message',
    regex: new RegExp(
      String.raw`\b[A-Za-z][A-Za-z0-9_]*\s*\(\s*${ERROR_REFERENCE}\s*\.\s*message\b`
    ),
  },
  {
    name: 'destructured error.message',
    regex: new RegExp(
      String.raw`\{\s*message\s*(?::\s*[A-Za-z_]\w*)?\s*\}\s*=\s*${ERROR_REFERENCE}\b`
    ),
  },
  {
    name: 'jsx error.message expression',
    regex: new RegExp(String.raw`>\s*\{[^}]*${ERROR_REFERENCE}\s*\.\s*message[^}]*\}\s*<`),
  },
  {
    name: 'inline jsx error.message expression',
    regex: new RegExp(String.raw`>[^<{}]*\{[^}]*${ERROR_REFERENCE}\s*\.\s*message[^}]*\}\s*<`),
  },
  {
    name: 'standalone jsx error.message expression',
    regex: new RegExp(String.raw`^\s*\{\s*${ERROR_REFERENCE}\s*\.\s*message[^}]*\}\s*$`),
  },
  {
    name: 'bare error JSX child',
    regex: new RegExp(String.raw`>\s*\{\s*${ERROR_IDENTIFIER}\s*\}\s*<`),
  },
  {
    name: 'inline bare error JSX child',
    regex: new RegExp(String.raw`>[^<{}]*\{\s*${ERROR_IDENTIFIER}\s*\}\s*<`),
  },
  {
    name: 'standalone bare error JSX child',
    regex: new RegExp(String.raw`^\s*\{\s*${ERROR_IDENTIFIER}\s*\}\s*$`),
  },
]

function collectFiles(target) {
  const absolute = path.resolve(target)
  let stats
  try {
    stats = statSync(absolute)
  } catch {
    return []
  }

  if (stats.isFile()) {
    return EXTENSIONS.has(path.extname(absolute)) ? [absolute] : []
  }

  if (!stats.isDirectory()) return []

  return readdirSync(absolute).flatMap((entry) => {
    if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.')) return []
    return collectFiles(path.join(absolute, entry))
  })
}

function lineHasAllowlist(lines, index) {
  return /safe-error-render:/.test(lines[index] || '') || /safe-error-render:/.test(lines[index - 1] || '')
}

const findings = []
const files = targets.flatMap(collectFiles)

for (const file of files) {
  const text = readFileSync(file, 'utf8')
  const lines = text.split(/\r?\n/)

  lines.forEach((line, index) => {
    if (lineHasAllowlist(lines, index)) return
    for (const pattern of PATTERNS) {
      if (pattern.regex.test(line)) {
        findings.push({
          file: path.relative(process.cwd(), file),
          line: index + 1,
          pattern: pattern.name,
          text: line.trim(),
        })
      }
    }
  })
}

if (findings.length > 0) {
  console.error('[check-no-raw-error-ui] raw error render patterns found:')
  for (const finding of findings) {
    console.error(`${finding.file}:${finding.line}: ${finding.pattern}: ${finding.text}`)
  }
  console.error('Use a safe public-message helper, or add // safe-error-render: <reason>.')
  process.exit(1)
}

console.log(`[check-no-raw-error-ui] OK: ${files.length} file(s) scanned.`)
