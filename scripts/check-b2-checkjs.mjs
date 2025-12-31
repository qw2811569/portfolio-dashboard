#!/usr/bin/env node
// Blocking checkJS gate for the B2 ledger modules (Codex R6-6 / R8-2 / R10 + the
// PR-3b-2 re-review rounds). The repo has no checkJS lane covering scripts/lib
// (typecheck:full is `|| true` advisory; the wider src import graph carries a large
// pre-existing baseline — measured at 700+ diagnostics — so a repo-wide checkJS lane
// is infeasible). This gate type-checks the 5 EXPECTED B2 modules PLUS their entire
// scripts/lib import CLOSURE (any helper they import, e.g. a re-export facade's impl)
// and fails iff ANY closure file has diagnostics — NO baseline exclusion.
//
// It uses the installed TypeScript compiler API DIRECTLY (not a `npx tsc` subprocess),
// so it cannot be spoofed into a false-green by a PATH/launcher trick (Codex R10): a
// missing/malformed config, an unbuildable program, or a global compiler diagnostic
// all fail CLOSED. It also rejects source-level opt-outs (`@ts-nocheck` in any case/
// comment form, cross-checked against TypeScript's own parsed checkJsDirective) across
// the whole closure. THREAT MODEL: this defends ACCIDENTAL regression in the B2 code
// and its scripts/lib helpers — NOT a developer deliberately restructuring topology to
// evade checking (a dynamic `import(spec)` defeats all static analysis by construction;
// an out-of-tree helper or a gate/CI edit is a code-review concern). A green result
// means "the TypeScript compiler really ran and the B2 scripts/lib closure was clean".
import ts from 'typescript'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { findTsOptOuts } from './lib/checkjs-directive-guard.mjs'

const CONFIG = process.argv[2] || 'tsconfig.checkjs.b2.json'
// The exact 5 B2 modules this gate MUST type-check (roots), as canonical absolute paths.
const EXPECTED = [
  'scripts/lib/official-corporate-actions.mjs',
  'scripts/lib/podcast-official-events.mjs',
  'scripts/lib/podcast-official-ohlc.mjs',
  'scripts/lib/podcast-b2-return.mjs',
  // PR-3b-3: the catalog-identity attestation + the input orchestrator that composes
  // identity/normalize/OHLC into the `fetchB2Inputs` hook. Both carry the fail-closed
  // scalar/date guards the shadow's correctness rests on, so they must be gated.
  'scripts/lib/podcast-b2-identity.mjs',
  'scripts/lib/podcast-b2-inputs.mjs',
  // The integration seam that actually WIRES B2 into the row: it destructures the B2
  // options and reads the B2 result fields, so its @ts-check contract must be gated
  // too — otherwise the compiler gate is green while the seam has real diagnostics
  // (Codex PR-3b-2 H-c). The gate filters to EXPECTED files, so the module's large
  // import baseline is still ignored on purpose.
  'scripts/lib/podcast-return-reconciliation.mjs',
].map((p) => path.resolve(process.cwd(), p))
const canon = (/** @type {string} */ p) => path.resolve(p.replace(/\\/g, '/'))

function fatal(msg, detail = []) {
  console.error(`B2 gate FAIL-CLOSED: ${msg}`)
  for (const l of detail) console.error(`  ${l}`)
  process.exit(1)
}
const flat = (d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`

const configPath = path.resolve(process.cwd(), CONFIG)
const read = ts.readConfigFile(configPath, ts.sys.readFile)
if (read.error) fatal('cannot read tsconfig', [flat(read.error)])
const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(configPath))
if (parsed.errors?.length) fatal('tsconfig parse/resolve errors', parsed.errors.map(flat))
if (!parsed.fileNames.length) fatal('tsconfig matched no input files')

// Config drift guard (Codex R11-3): the config MUST still be a strict, JS-checking,
// non-skipped gate over EXACTLY the expected B2 modules. A drifted config that dropped a
// target, added unrelated roots, or disabled checking must fail closed.
const o = parsed.options
if (o.checkJs !== true || o.allowJs !== true || o.strict !== true || o.noCheck === true) {
  fatal('gate config must be strict + allowJs + checkJs and not noCheck', [
    `checkJs=${o.checkJs} allowJs=${o.allowJs} strict=${o.strict} noCheck=${o.noCheck}`,
  ])
}
const rootSet = new Set(parsed.fileNames.map(canon))
for (const e of EXPECTED) if (!rootSet.has(e)) fatal(`expected target NOT in config roots: ${e}`)
if (rootSet.size !== EXPECTED.length) {
  fatal('config roots are not EXACTLY the expected B2 modules', [...rootSet])
}

const program = ts.createProgram(parsed.fileNames, parsed.options)

// THREAT MODEL (on-record, Codex re-round-4): this gate defends ACCIDENTAL regression —
// a type error slipping into the B2 code or its scripts/lib helpers. It is NOT a defense
// against a developer DELIBERATELY restructuring topology to evade type-checking (a
// dynamic `import(spec)` defeats ALL static analysis by construction; an out-of-tree
// helper or an edit to the grandfathered baseline is a code-review concern). So the gate
// covers the EXPECTED roots + their scripts/lib import CLOSURE — where B2 code lives.

// The closure = every program source under scripts/lib/ (EXPECTED + any helper they
// import, e.g. a re-export facade's impl.mjs). TS only loads files reachable from the
// config roots, so node_modules / src baselines stay out.
const LIB_DIR = path.resolve(process.cwd(), 'scripts/lib') + path.sep
const closure = program.getSourceFiles().filter((sf) => canon(sf.fileName).startsWith(LIB_DIR))
const closurePaths = closure.map((sf) => canon(sf.fileName))

// Source-opt-out guard over the WHOLE closure, not just EXPECTED (Codex re-round-4 #2):
// a helper `impl.mjs` carrying `// @ts-nocheck` emits zero diagnostics, so a root-only
// opt-out check would miss it. Text guard (case-insensitive, any comment form) +
// TypeScript's own authoritative `checkJsDirective`.
const optOuts = findTsOptOuts(closurePaths, (f) => readFileSync(f, 'utf8'))
if (optOuts.length) fatal('a gated/closure source opted out of type-checking', optOuts)
for (const e of EXPECTED) if (!closurePaths.includes(e)) fatal(`expected module not in program closure: ${e}`)
for (const sf of closure) {
  const d = /** @type {any} */ (sf).checkJsDirective
  if (d && d.enabled === false) fatal(`closure source disabled checking via @ts-nocheck (TS-parsed): ${sf.fileName}`)
}

const diagnostics = ts.getPreEmitDiagnostics(program)

// Global (no-file) diagnostics indicate a mis-built program → fail closed.
const globalDiag = diagnostics.filter((d) => !d.file)
if (globalDiag.length) fatal('global compiler diagnostics (program not built)', globalDiag.map(flat))

// NO baseline exclusion. total-return-calc.mjs — the module that computes B2's numbers
// (computeFactorChainReturn + round2) — was hardened to fully @ts-check-clean, so the
// gate now requires ZERO diagnostics across the ENTIRE scripts/lib closure. A count-cap
// grandfather was substitution-vulnerable: a normal refactor could FIX one baseline
// diagnostic and ADD a B2-breaking one (e.g. round2 → r.toFixed(2), returning a string)
// while the count stayed put, and the gate stayed green (Codex re-round-5 #2). With no
// exclusion there is nothing to substitute against.
const libDiags = diagnostics.filter((d) => d.file && canon(d.file.fileName).startsWith(LIB_DIR))
if (libDiags.length) {
  fatal(
    `${libDiags.length} checkJS diagnostic(s) in the B2 scripts/lib closure`,
    libDiags.map((d) => {
      const pos = d.file.getLineAndCharacterOfPosition(d.start ?? 0)
      return `${d.file.fileName}(${pos.line + 1},${pos.character + 1}): ${flat(d)}`
    })
  )
}
console.log('B2 ledger checkJS clean (5 B2 modules + scripts/lib closure, no baseline)')
