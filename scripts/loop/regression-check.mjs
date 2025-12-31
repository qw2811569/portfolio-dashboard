// Marathon CLASS LEDGER regression check.
//
// Reads scripts/loop/ledger.json and asserts every killed bug class is still fenced:
//   - eslint gate  -> the rule is still registered in eslint.config.js, and its rule file + test file exist
//   - helper gate  -> the canonical helper symbol still exists in its file, and its test file exists
//
// If any fence is missing, the loop's structural protection has been (accidentally) dismantled — exit 1.
// Run directly (`node scripts/loop/regression-check.mjs` / `npm run loop:regression`) or via the vitest
// wrapper tests/loop/ledger-regression.test.js, which keeps this enforced in CI.

import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(__dirname, '..', '..')
const LEDGER_PATH = path.join(REPO_ROOT, 'scripts', 'loop', 'ledger.json')

/** Verify every class in the ledger is still fenced. Returns { ok, failures, checked }. */
export async function checkLedger() {
  const ledger = JSON.parse(readFileSync(LEDGER_PATH, 'utf8'))
  // Resolve severity with ESLint's OWN config resolution (calculateConfigForFile), not a hand-rolled
  // walk: flat config is files-scoped and a rule can appear in several blocks, so the effective severity
  // for a given file is whatever ESLint actually applies there. We check a representative in-scope file
  // per gate. A name-only grep, or a naive last-block-wins, both miss a scoped 'error'->'off' downgrade.
  const eslint = new ESLint({
    cwd: REPO_ROOT,
    overrideConfigFile: path.join(REPO_ROOT, 'eslint.config.js'),
  })
  const failures = []
  let checked = 0

  const fileExists = (rel) => existsSync(path.join(REPO_ROOT, rel))
  const fileIncludes = (rel, needle) =>
    fileExists(rel) && readFileSync(path.join(REPO_ROOT, rel), 'utf8').includes(needle)

  for (const cls of ledger.classes) {
    checked += 1
    const fail = (msg) => failures.push(`[${cls.id}] ${msg}`)

    // Every class must keep its regression test.
    if (!cls.testFile) fail('ledger entry has no testFile')
    else if (!fileExists(cls.testFile)) fail(`testFile missing: ${cls.testFile}`)

    if (cls.gateType === 'eslint') {
      if (!cls.gateFile || !fileExists(cls.gateFile)) {
        fail(`eslint gate file missing: ${cls.gateFile}`)
      }
      // The rule must still be ENABLED at error severity for a file it is meant to guard — not merely
      // named, and not downgraded to 'off'/'warn' (warnings don't fail CI, so a warn gate has no teeth).
      const rep = cls.representativeFile
      if (!rep || !fileExists(rep)) {
        fail(`representativeFile missing (cannot resolve gate severity): ${rep}`)
      } else {
        const config = await eslint.calculateConfigForFile(path.join(REPO_ROOT, rep))
        const entry = config.rules ? config.rules[cls.gateRule] : undefined
        const level = Array.isArray(entry) ? entry[0] : entry // ESLint normalizes to 0|1|2
        if (level !== 2) {
          fail(
            `eslint rule not enabled at error severity for ${rep}: ${cls.gateRule} ` +
              `(effective severity: ${JSON.stringify(level ?? 'unset')})`,
          )
        }
      }
    } else if (cls.gateType === 'helper') {
      if (!cls.helperFile || !fileExists(cls.helperFile)) {
        fail(`helper file missing: ${cls.helperFile}`)
      } else if (!cls.helperSymbol || !fileIncludes(cls.helperFile, cls.helperSymbol)) {
        fail(`helper symbol missing from ${cls.helperFile}: ${cls.helperSymbol}`)
      }
    } else {
      fail(`unknown gateType: ${cls.gateType}`)
    }
  }

  return { ok: failures.length === 0, failures, checked }
}

// CLI entry: only when run directly, not when imported by the vitest wrapper.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { ok, failures, checked } = await checkLedger()
  if (ok) {
    console.log(`✓ marathon class ledger: all ${checked} class gates still wired`)
    process.exit(0)
  }
  console.error(`✗ marathon class ledger: ${failures.length} broken fence(s):`)
  for (const f of failures) console.error(`  - ${f}`)
  console.error('\nA killed bug class lost its CI gate. Restore the gate or update scripts/loop/ledger.json.')
  process.exit(1)
}
