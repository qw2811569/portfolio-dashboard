#!/usr/bin/env node
// @ts-check
//
// Layer3 freshness regression gate (post-close data-freshness contract R4,
// CLAUDE.md 2026-06-14 + docs/decisions/2026-06-14-post-close-data-freshness-contract.md).
//
// Fails CI if any banned "today/this-period missing → data being completed"
// freshness copy appears in src/ that is NOT in the reviewed allowlist
// (config/freshness-banned-copy-allowlist.json). The contract forbids showing
// 「資料補齊中 / 資料更新中 / 今日尚無資料 / 尚未產出 / 資料未齊 / 無近期收盤分析 / …」
// as a today-missing state instead of walking back to the last complete trading
// day; an honest empty state is only allowed for a genuinely zero-history user.
//
// The 29 baseline occurrences were classified by a 24-agent audit (2026-06-19)
// as legitimate (copy-token defs, hook plumbing, conditional honest-empty/
// loading states, comments) — the 6 real violations were fixed in PR #544/#545.
// This gate locks that cleaned state so the copy can never silently drift back.
//
// Usage:
//   node scripts/check-freshness-banned-copy.mjs           # check (CI)
//   node scripts/check-freshness-banned-copy.mjs --update   # regenerate allowlist
//                                                           # (review the git diff!)
//
// Two failure modes (both block CI):
//   - NEW DRIFT  : a banned token on a src/ line not covered by the allowlist.
//   - STALE ENTRY: an allowlist entry that no longer matches anything (the
//                  occurrence was fixed/moved) — forces cleanup so a fixed line
//                  can't be silently re-covered by an orphan entry later.

import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative, sep } from 'node:path'

const ROOT = process.cwd()
const SRC_DIR = join(ROOT, 'src')
const ALLOWLIST_PATH = join(ROOT, 'config', 'freshness-banned-copy-allowlist.json')

// Contract-banned tokens (substring match, Traditional Chinese, no word boundaries).
export const BANNED_TOKENS = [
  '資料補齊中',
  '資料更新中',
  '今日尚無資料',
  '尚未產出',
  '資料未齊',
  '無近期收盤分析',
  '資料未更新',
  '尚未更新',
  '尚未產生',
]

function toPosix(p) {
  return p.split(sep).join('/')
}

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === '__tests__' || name === '__mocks__') continue
      out.push(...walk(full))
    } else if (/\.(js|jsx)$/.test(name) && !/\.test\.(js|jsx)$/.test(name)) {
      out.push(full)
    }
  }
  return out
}

/** Scan src/ for every banned-token occurrence. */
export function scanOccurrences() {
  const occ = []
  for (const file of walk(SRC_DIR)) {
    const rel = toPosix(relative(ROOT, file))
    const lines = readFileSync(file, 'utf8').split('\n')
    lines.forEach((lineText, i) => {
      for (const token of BANNED_TOKENS) {
        if (lineText.includes(token)) {
          occ.push({ file: rel, token, lineHint: i + 1, anchor: lineText.trim() })
        }
      }
    })
  }
  // Stable order for deterministic allowlist + diffs.
  occ.sort((a, b) => a.file.localeCompare(b.file) || a.lineHint - b.lineHint || a.token.localeCompare(b.token))
  return occ
}

export function loadAllowlist() {
  try {
    return JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'))
  } catch {
    return { version: 1, allow: [] }
  }
}

// Stable identity for an occurrence / allow entry: file + token + anchor (the
// exact trimmed source line). JSON.stringify avoids any separator-collision and
// keeps the source ASCII (no NUL/control bytes that would make git treat the file
// as binary). Line number is deliberately NOT part of the key — the gate survives
// refactors that shift lines but re-reviews any line whose CONTENT changed.
export function keyOf(o) {
  return JSON.stringify([toPosix(o.file), o.token, o.anchor])
}

// Count-based matching so DUPLICATE occurrences of an already-allowlisted line are
// still caught: each allow entry covers exactly ONE occurrence. If a (file,token,
// anchor) appears N times in src/ but the allowlist has M entries for it, the
// (N-M) excess are NEW drift (M>N → the surplus entries are STALE).
export function computeGateResult(occurrences, allow) {
  const occByKey = new Map()
  for (const o of occurrences) {
    const k = keyOf(o)
    ;(occByKey.get(k) || occByKey.set(k, []).get(k)).push(o)
  }
  const allowByKey = new Map()
  for (const e of allow) {
    const k = keyOf(e)
    ;(allowByKey.get(k) || allowByKey.set(k, []).get(k)).push(e)
  }
  const newDrift = []
  for (const [k, occs] of occByKey) {
    const covered = (allowByKey.get(k) || []).length
    if (occs.length > covered) newDrift.push(...occs.slice(covered))
  }
  const stale = []
  for (const [k, entries] of allowByKey) {
    const present = (occByKey.get(k) || []).length
    if (entries.length > present) stale.push(...entries.slice(present))
  }
  return { newDrift, stale }
}

function main() {
const isUpdate = process.argv.includes('--update')
const occurrences = scanOccurrences()

if (isUpdate) {
  const existing = loadAllowlist()
  const byKey = new Map(
    (existing.allow || []).map((e) => [keyOf(e), e])
  )
  const allow = occurrences.map((o) => {
    const prior = byKey.get(keyOf(o))
    return {
      file: o.file,
      token: o.token,
      anchor: o.anchor,
      lineHint: o.lineHint,
      kind: prior?.kind || 'review',
      justification:
        prior?.justification ||
        'AUDIT 2026-06-19: classified legitimate (verify: honest-empty/loading/token-def/comment, not a today-missing render).',
    }
  })
  const next = {
    $note:
      'Layer3 freshness banned-copy allowlist. Each entry whitelists ONE verified-legitimate occurrence, keyed by file + token + anchor (the trimmed source line). A banned token on a src/ line not covered here FAILS scripts/check-freshness-banned-copy.mjs. Regenerate with `node scripts/check-freshness-banned-copy.mjs --update` then review the git diff + set kind/justification.',
    version: 1,
    allow,
  }
  writeFileSync(ALLOWLIST_PATH, `${JSON.stringify(next, null, 2)}\n`)
  console.log(`[freshness-gate] allowlist regenerated: ${allow.length} entries → ${toPosix(relative(ROOT, ALLOWLIST_PATH))}`)
  process.exit(0)
}

const { allow = [] } = loadAllowlist()
const { newDrift, stale: staleEntries } = computeGateResult(occurrences, allow)

if (newDrift.length === 0 && staleEntries.length === 0) {
  console.log(
    `[freshness-gate] OK · ${occurrences.length} banned-copy occurrence(s) all covered by the reviewed allowlist.`
  )
  process.exit(0)
}

if (newDrift.length > 0) {
  console.error(`\n[freshness-gate] ✗ NEW banned freshness copy (${newDrift.length}) — not in allowlist:`)
  for (const o of newDrift) {
    console.error(`  ${o.file}:${o.lineHint}  「${o.token}」\n     ${o.anchor}`)
  }
  console.error(
    '\n  Fix it: today/this-period-missing must walk back to the last complete trading day +\n' +
      '  show <AsOfLabel> 截至 X/XX — never these "being completed" strings. If this is a\n' +
      '  genuinely-legitimate occurrence (true zero-history honest-empty / loading / token def),\n' +
      '  run `node scripts/check-freshness-banned-copy.mjs --update` and set a real justification.'
  )
}
if (staleEntries.length > 0) {
  console.error(`\n[freshness-gate] ✗ STALE allowlist entries (${staleEntries.length}) — no longer match any line (clean them up):`)
  for (const e of staleEntries) {
    console.error(`  ${toPosix(e.file)}  「${e.token}」  anchor: ${e.anchor}`)
  }
  console.error('\n  Run `node scripts/check-freshness-banned-copy.mjs --update` to refresh the allowlist.')
}
process.exit(1)
}

// Run the CLI only when invoked directly (not when imported by tests).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
