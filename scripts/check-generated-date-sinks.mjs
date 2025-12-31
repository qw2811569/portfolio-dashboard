#!/usr/bin/env node
// #1105 research-date contract, static part. The files that write dates onto research output
// and analyst reports must not take the calendar day as a slice of an ISO string: that is the
// UTC day, one day early between Taipei 00:00 and 08:00. They take it from formatTaipeiDate
// (src/lib/datetime.js) instead. ESLint's no-browser-local-datetime covers the unpinned toLocale*
// form in all of api/; this covers the ISO-slice form, only in the files listed here — the claim
// is no wider than that. Which dates are right is witnessed by the behaviour tests that
// check:generated-date-contract runs after this.

import { existsSync, readFileSync } from 'node:fs'

const FILES = ['api/research.js', 'api/analyst-reports.js']

const ISO = String.raw`\.\s*to(?:ISOString|JSON)\s*\(\s*\)\s*`
const PATTERNS = [
  { name: 'ISO string .slice(0, 10)', regex: new RegExp(ISO + String.raw`\.\s*slice\s*\(\s*0\s*,\s*10\s*\)`, 'g') },
  { name: 'ISO string .substring(0, 10)', regex: new RegExp(ISO + String.raw`\.\s*substring\s*\(\s*0\s*,\s*10\s*\)`, 'g') },
  { name: 'ISO string .substr(0, 10)', regex: new RegExp(ISO + String.raw`\.\s*substr\s*\(\s*0\s*,\s*10\s*\)`, 'g') },
  { name: "ISO string .split('T')[0]", regex: new RegExp(ISO + String.raw`\.\s*split\s*\(\s*['"]T['"]\s*\)\s*\[\s*0\s*\]`, 'g') },
]

const findings = []
for (const file of FILES) {
  if (!existsSync(file)) {
    console.error(`[check-generated-date-sinks] FAIL: listed file is missing: ${file}`)
    process.exit(1)
  }
  const text = readFileSync(file, 'utf8')
  for (const { name, regex } of PATTERNS) {
    for (const match of text.matchAll(regex)) {
      const line = text.slice(0, match.index).split('\n').length
      findings.push(`${file}:${line}: ${name}`)
    }
  }
}

if (findings.length > 0) {
  console.error('[check-generated-date-sinks] FAIL: UTC calendar day taken from an ISO string:')
  for (const finding of findings) console.error(`  ${finding}`)
  console.error('  Use formatTaipeiDate(new Date(instant)) from src/lib/datetime.js (#1105).')
  process.exit(1)
}

console.log(
  `[check-generated-date-sinks] OK: ${FILES.length} file(s) scanned for ${PATTERNS.length} ISO-slice form(s), 0 found.`
)
