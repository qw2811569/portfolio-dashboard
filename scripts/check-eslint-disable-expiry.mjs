#!/usr/bin/env node
// @ts-check
/**
 * Per docs/decisions/2026-05-03-code-rules-governance.md §3 expiration:
 *   - escape hatch syntax: `// eslint-disable-next-line <rule> -- expires=YYYY-MM-DD reason=<text>`
 *   - this script scans src/ for those annotations
 *   - emits warnings for past-due entries; exits non-zero only when --strict
 *   - calendar (followups #25): `expires` is a Taipei calendar day and is inclusive —
 *     the escape hatch is still active on that Taipei day and expires at the next Taipei 00:00.
 *     The old code compared against the UTC day, so 00:00–08:00 Taipei still treated
 *     yesterday's expiry as active.
 *
 * Usage:
 *   node scripts/check-eslint-disable-expiry.mjs            # warn-only (CI nightly)
 *   node scripts/check-eslint-disable-expiry.mjs --strict   # fail when any expired (PR gate)
 *   node scripts/check-eslint-disable-expiry.mjs --json     # machine-readable
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { formatTaipeiDate } from '../src/lib/datetime.js'

const ROOT = process.cwd()
// 原本用 `fs.globSync`（Node 22 才有）；CI 是 Node 20，換成 Node 20 就有的 recursive readdirSync。
// 範圍照原碼的宣告：三個根目錄與副檔名不變，原 IGNORE 列的 node_modules／dist／build／.next 與 `.` 開頭
// 路徑都跳過。舊版 globSync 的 ignore 在 Node 24 實測沒生效、會多掃那三種目錄；這版照宣告排除（#25-A R1 A1-I1）。
const SCAN_ROOTS = [
  ['src', /\.(?:js|jsx|ts|tsx|mjs|cjs)$/u],
  ['eslint-rules', /\.(?:js|mjs|cjs)$/u],
  ['scripts', /\.(?:js|mjs|cjs)$/u],
]
const IGNORED_SEGMENT = /(?:^|\/)(?:node_modules|dist|build|\.next)(?:\/|$)|(?:^|\/)\./u

const args = new Set(process.argv.slice(2))
const STRICT = args.has('--strict')
const AS_JSON = args.has('--json')

const RE_DISABLE_WITH_EXPIRY =
  /\/\/\s*eslint-disable(?:-next-line|-line)?\s+([^\s]+)\s+--\s+(?=.*\bexpires=(\d{4}-\d{2}-\d{2})\b)([^\n]*)/u

// Taipei calendar day; `expires < today` keeps the expiry day itself active
const today = formatTaipeiDate(new Date())
const findings = []

const files = SCAN_ROOTS.flatMap(([dir, ext]) =>
  existsSync(path.join(ROOT, dir))
    ? readdirSync(path.join(ROOT, dir), { recursive: true })
        .map((rel) => `${dir}/${String(rel).split(path.sep).join('/')}`)
        .filter((rel) => ext.test(rel) && !IGNORED_SEGMENT.test(rel))
        .map((rel) => path.join(ROOT, rel))
    : []
)

for (const file of files) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/')
  let source
  try {
    source = readFileSync(file, 'utf8')
  } catch {
    continue
  }
  const lines = source.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(RE_DISABLE_WITH_EXPIRY)
    if (!m) continue
    const [, rule, expires, rest] = m
    const expired = expires < today
    findings.push({
      file: rel,
      line: i + 1,
      rule,
      expires,
      expired,
      reasonTail: rest.trim(),
    })
  }
}

const expired = findings.filter((f) => f.expired)
const upcoming = findings.filter((f) => !f.expired)

if (AS_JSON) {
  console.log(
    JSON.stringify(
      { today, calendar: 'Asia/Taipei', expired, upcoming, total: findings.length },
      null,
      2
    )
  )
} else {
  if (findings.length === 0) {
    console.log('[check-eslint-disable-expiry] OK · no eslint-disable annotations with expiry tag')
  } else {
    console.log(
      `[check-eslint-disable-expiry] today=${today} (Asia/Taipei) · ${findings.length} annotation(s) with expiry`
    )
    if (expired.length > 0) {
      console.log(`\n  ${expired.length} EXPIRED (action required):`)
      for (const f of expired) {
        console.log(`    ${f.file}:${f.line}  rule=${f.rule}  expires=${f.expires}`)
      }
    }
    if (upcoming.length > 0 && !STRICT) {
      console.log(`\n  ${upcoming.length} active (will expire later):`)
      for (const f of upcoming) {
        console.log(`    ${f.file}:${f.line}  rule=${f.rule}  expires=${f.expires}`)
      }
    }
  }
}

if (STRICT && expired.length > 0) {
  console.error(
    `\n[check-eslint-disable-expiry] FAIL · ${expired.length} expired escape hatch(es) past today=${today} (Asia/Taipei)`
  )
  console.error(
    'Per docs/decisions/2026-05-03-code-rules-governance.md §3, fix or extend expires=YYYY-MM-DD before merge.'
  )
  process.exit(1)
}
