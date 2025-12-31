#!/usr/bin/env node

import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

const ALLOWLIST_MARKER = 'finmind-number-coercion: allow'
const DATA_ADAPTERS_DIR = 'src/lib/dataAdapters'
const DEFAULT_TARGETS = [
  ...readdirSync(DATA_ADAPTERS_DIR)
    .filter((name) => /^finmind.*\.js$/.test(name))
    .map((name) => path.join(DATA_ADAPTERS_DIR, name)),
  'api/_lib/chips/finmind-cross-source.js',
  'api/finmind.js',
  'api/event-calendar.js',
]

const targetArgs = process.argv.slice(2)
const targets = targetArgs.length > 0 ? targetArgs : DEFAULT_TARGETS

// A row-member access chain: `row.x`, `row?.x`, `row['x']`, `row?.['x']` (Qwen QA: the optional-chain
// + bracket form `row?.['x']` bypassed the original dot-only pattern).
const ROW_ACCESS = String.raw`row\s*(?:(?:\?\.|\.)\s*[A-Za-z_$][\w$]*|\??\.?\[[^\]\r\n]+\])`

const PATTERNS = [
  {
    name: 'local nullable-number helper',
    regex:
      /\b(?:function\s+(to(?:Finite|Nullable)?Number)\s*\(|(?:const|let|var)\s+(to(?:Finite|Nullable)?Number)\s*=)/g,
  },
  {
    name: 'raw Number(row.field)',
    regex: new RegExp(String.raw`\bNumber\s*\(\s*${ROW_ACCESS}`, 'g'),
  },
  {
    name: 'raw Number(readField(row, ...))',
    regex: /\bNumber\s*\(\s*readField\s*\(\s*row\b/g,
  },
  // Qwen QA: close the coercion-primitive bypasses that also skip toNullableNumber's typeof guard.
  {
    name: 'parseFloat/parseInt(row.field)',
    regex: new RegExp(String.raw`\bparse(?:Float|Int)\s*\(\s*${ROW_ACCESS}`, 'g'),
  },
  {
    name: 'unary + on row.field',
    regex: new RegExp(String.raw`(?<![\w)\]$])\+\s*${ROW_ACCESS}`, 'g'),
  },
  {
    name: 'Number(`${row.field}`) template coercion',
    regex: /\bNumber\s*\(\s*`[^`]*\$\{[^}]*\brow\s*(?:\?\.|\.|\[)/g,
  },
]

function collectFiles(target) {
  const absolute = path.resolve(target)
  const stats = statSync(absolute)
  if (stats.isFile()) return path.extname(absolute) === '.js' ? [absolute] : []
  if (!stats.isDirectory()) return []

  return readdirSync(absolute).flatMap((entry) => {
    if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.')) return []
    return collectFiles(path.join(absolute, entry))
  })
}

function lineNumberAt(source, index) {
  return source.slice(0, index).split('\n').length
}

function isAllowlisted(lines, lineNumber) {
  return [lines[lineNumber - 1], lines[lineNumber - 2]].some((line) =>
    String(line || '').includes(ALLOWLIST_MARKER)
  )
}

const findings = []
const files = [...new Set(targets.flatMap(collectFiles))]

for (const file of files) {
  const source = readFileSync(file, 'utf8')
  const lines = source.split(/\r?\n/)

  for (const pattern of PATTERNS) {
    pattern.regex.lastIndex = 0
    for (const match of source.matchAll(pattern.regex)) {
      const line = lineNumberAt(source, match.index)
      if (isAllowlisted(lines, line)) continue
      findings.push({
        file: path.relative(process.cwd(), file),
        line,
        pattern: pattern.name,
        text: lines[line - 1]?.trim() || match[0],
      })
    }
  }
}

if (findings.length > 0) {
  console.error('[check-finmind-number-coercion] unsafe FinMind number coercion found:')
  for (const finding of findings) {
    console.error(`${finding.file}:${finding.line}: ${finding.pattern}: ${finding.text}`)
  }
  console.error(
    'Import canonical toNullableNumber from src/lib/numericUtils.js. ' +
      `For a schema-validated exception, add // ${ALLOWLIST_MARKER} -- <reason>.`
  )
  process.exit(1)
}

console.log(`[check-finmind-number-coercion] OK: ${files.length} file(s) scanned.`)
