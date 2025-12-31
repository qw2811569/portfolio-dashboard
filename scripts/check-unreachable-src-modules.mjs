// @ts-check
/**
 * check:unreachable-src-modules — #894.
 *
 * ORACLE (Codex R6 on #1117): production reachability is Vite's own resolved
 * module graph — `vite build({ write:false })` with the repo's `vite.config.*`,
 * `index.html` entries and every plugin, collecting `this.getModuleIds()` from the
 * page build and from every module-worker sub-build, plus the ORIGINAL file of
 * every emitted asset (`new URL('./x.js', import.meta.url)`, CSS `url()`; inlining is
 * disabled for the oracle build so each one is emitted) — a module production
 * consumes as an asset is consumed. A
 * hand-written walker is not the resolver: it dropped root-absolute `/src/`
 * specifiers, could not see a computed `resolve.alias`, and started from a single
 * `src/main.jsx` while `index.html` may carry a second `<script type="module">`
 * — each one a real Vite bundle module reported "unreachable" (a false green for
 * any module already in the manifest). The set of `src/` modules Vite did NOT
 * resolve is compared against a **manifest** (`config/unreachable-src-modules.json`).
 *
 * Every manifest entry carries a reason AND evidence, and the evidence is
 * verified — a label alone would be an allowlist (Codex R2):
 * - `test-fed`      → `tests`: every listed test exists and EVERY one reaches the
 *                     module through its own import graph; AND a lifecycle
 *                     (Codex R6: a test importer is not a reason to keep a module):
 *                     `trackingIssue` (#n), `disposition` (delete | rewire |
 *                     move-fixture | governance), `exitCriteria`;
 * - `runtime-import` → `importers`: source modules under `api/` `scripts/`
 *                     `workers/` `agent-bridge-standalone/` that EACH reach the module
 *                     through their import graph (a shell file is not evidence);
 * - `cjs-twin`      → `twin`: the ESM module this CJS copy mirrors.
 *
 * Evidence identity is CANONICAL (Codex R6: `tests/../src/orphan.js` used to pass
 * as a witness for `src/orphan.js`): every path is normalised first; a path that
 * escapes the root, equals the module, or lives under `src/` is refused; each
 * reason only accepts witnesses under its own roots. On a git checkout every
 * module and evidence path must also be tracked (`git ls-files`).
 *
 * All of these fail: an unreachable module not in the manifest (new dead code, or a
 * wiring regression); a manifest entry now reachable or missing (stale); an entry
 * whose evidence does not hold (invalid); a duplicate path or a malformed entry
 * (rejected); a Vite build that fails (the oracle cannot answer → fail closed).
 *
 * Entries can only be deleted, never added, without a reviewed reason.
 * Type declarations (`*.d.ts` / `*.d.mts` / `*.d.cts`) are not modules and are ignored.
 *
 * Usage: node scripts/check-unreachable-src-modules.mjs [--root <dir>] [--json]
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve, dirname, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildLiveImportGraph } from './lib/live-import-graph.mjs'
import { viteResolvedSrcModules } from './lib/vite-resolved-src-modules.mjs'
import { CJS_PATH, ESM_PATH, checkContractsCjsTwin } from './check-contracts-cjs-twin.mjs'

export { viteResolvedSrcModules }

export const MANIFEST_PATH = 'config/unreachable-src-modules.json'
// the universe is the JS / TS SOURCE-MODULE family — every script extension Vite resolves
// (Codex R10 on #1117: cjs / mts / cts were missing, so a dead module with one of those was
// invisible). JSON / CSS / images / fonts are NOT in it by design (Codex R14: the claim used to
// read "every extension Vite resolves"; #894's 422-module denominator was code modules, and a
// dead `src/x.json` is not this gate's finding); declaration files are never modules
const MODULE_RE = /\.(jsx?|mjs|cjs|tsx?|mts|cts)$/u
const SOURCE_RE = /\.(jsx?|mjs|cjs|tsx?|mts|cts)$/u
const DECLARATION_RE = /\.d\.(ts|mts|cts)$/u
/** reason → the evidence key it must carry */
export const REASON_EVIDENCE = Object.freeze({
  'test-fed': 'tests',
  'runtime-import': 'importers',
  'cjs-twin': 'twin',
})
/** where each reason's evidence may live (canonical path prefixes); never `src/` */
export const EVIDENCE_ROOTS = Object.freeze({
  'test-fed': ['tests/'],
  'runtime-import': ['api/', 'scripts/', 'workers/', 'agent-bridge-standalone/'],
})
export const DISPOSITIONS = Object.freeze(['delete', 'rewire', 'move-fixture', 'governance'])
const TRACKING_ISSUE_RE = /^#\d+$/u

function listSrcModules(root) {
  const out = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (
        MODULE_RE.test(entry.name) &&
        !DECLARATION_RE.test(entry.name) &&
        !/\.test\./u.test(entry.name)
      )
        out.push(relative(root, full))
    }
  }
  walk(join(root, 'src'))
  return out.sort()
}

/** @param {string} root */
export async function computeUnreachableSrcModules(root, options = {}) {
  // code AND assets: a file production consumes either way is not dead (the tap
  // inventory, by contrast, parses only `code` — Codex R16)
  const reachable = (await viteResolvedSrcModules(root, options)).all
  return listSrcModules(root).filter((f) => !reachable.has(f))
}

/** Canonical, root-relative posix path; null when it escapes the root or is absolute. */
export function canonicalRepoPath(value) {
  const text = String(value ?? '').replace(/\\/gu, '/')
  if (!text.trim() || text.startsWith('/') || /^[A-Za-z]:/u.test(text)) return null
  const normalized = posix.normalize(text)
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) return null
  return normalized.replace(/^\.\//u, '')
}

function isStringArray(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((v) => typeof v === 'string' && v.trim())
  )
}

/** @param {string} root */
export function readManifest(root) {
  const full = join(root, MANIFEST_PATH)
  if (!existsSync(full)) throw new Error(`manifest missing: ${MANIFEST_PATH}`)
  const parsed = JSON.parse(readFileSync(full, 'utf8'))
  if (!parsed || !Array.isArray(parsed.modules))
    throw new Error(`manifest malformed: ${MANIFEST_PATH}`)
  const seen = new Set()
  for (const entry of parsed.modules) {
    const evidenceKey =
      entry && typeof entry.reason === 'string' ? REASON_EVIDENCE[entry.reason] : undefined
    if (!entry || typeof entry.path !== 'string' || !entry.path.trim() || !evidenceKey) {
      throw new Error(`manifest entry malformed: ${JSON.stringify(entry)}`)
    }
    const canonical = canonicalRepoPath(entry.path)
    if (canonical !== entry.path) {
      throw new Error(
        `manifest entry malformed: path must be canonical (${entry.path} → ${canonical})`
      )
    }
    const evidence = entry[evidenceKey]
    const shapeOk =
      evidenceKey === 'twin'
        ? typeof evidence === 'string' && evidence.trim()
        : isStringArray(evidence)
    if (!shapeOk) {
      throw new Error(
        `manifest entry malformed: ${entry.path} (${entry.reason}) needs non-empty \`${evidenceKey}\``
      )
    }
    if (entry.reason === 'test-fed') {
      if (typeof entry.trackingIssue !== 'string' || !TRACKING_ISSUE_RE.test(entry.trackingIssue)) {
        throw new Error(
          `manifest entry malformed: ${entry.path} (test-fed) needs \`trackingIssue\` like "#123"`
        )
      }
      if (!DISPOSITIONS.includes(entry.disposition)) {
        throw new Error(
          `manifest entry malformed: ${entry.path} (test-fed) needs \`disposition\` in ${DISPOSITIONS.join(' | ')}`
        )
      }
      if (typeof entry.exitCriteria !== 'string' || !entry.exitCriteria.trim()) {
        throw new Error(
          `manifest entry malformed: ${entry.path} (test-fed) needs a non-empty \`exitCriteria\``
        )
      }
    }
    if (seen.has(entry.path)) throw new Error(`manifest entry duplicated: ${entry.path}`)
    seen.add(entry.path)
  }
  return parsed.modules
}

function reaches(root, entryPath, targetRel) {
  const target = resolve(root, targetRel)
  try {
    return buildLiveImportGraph({ rootDir: root, entryPath }).includes(target)
  } catch {
    return false
  }
}

/** The identity an evidence path must have before its graph is even consulted. */
function evidenceIdentityProblem(entry, evidencePath) {
  const canonical = canonicalRepoPath(evidencePath)
  if (!canonical) return 'is not a canonical in-repo path'
  if (canonical !== String(evidencePath))
    return `is not written canonically (${evidencePath} → ${canonical})`
  if (canonical === entry.path) return 'is the module itself'
  if (canonical.startsWith('src/'))
    return 'is under src/ (a src module cannot vouch for a src module)'
  if (!SOURCE_RE.test(canonical))
    return 'is not a source module (shell / text files are not importers)'
  const roots = EVIDENCE_ROOTS[entry.reason] || []
  if (!roots.some((prefix) => canonical.startsWith(prefix))) {
    return `is outside the ${entry.reason} evidence roots (${roots.join(', ')})`
  }
  return null
}

/** `git ls-files` for a git checkout; `null` when the root is not a repository. */
export function trackedPaths(root) {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, stdio: 'ignore' })
    const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    return new Set(out.split('\0').filter(Boolean))
  } catch {
    return null
  }
}

/**
 * Verify each entry's evidence. Entries whose module is missing are left to the
 * stale check.
 * @param {string} root
 * @param {Array<Record<string, any>>} manifest
 * @param {{ tracked?: Set<string> | null }} [options]
 */
export function verifyManifestEvidence(root, manifest, { tracked = trackedPaths(root) } = {}) {
  const invalid = []
  const flag = (entry, why) => invalid.push({ path: entry.path, reason: entry.reason, why })
  for (const entry of manifest) {
    if (!existsSync(join(root, entry.path))) continue
    if (tracked && !tracked.has(entry.path)) {
      flag(entry, 'module is not tracked by git')
      continue
    }
    if (entry.reason === 'test-fed' || entry.reason === 'runtime-import') {
      const label = entry.reason === 'test-fed' ? 'test' : 'importer'
      const evidence = entry.reason === 'test-fed' ? entry.tests : entry.importers
      const identity = evidence
        .map((e) => [e, evidenceIdentityProblem(entry, e)])
        .filter(([, why]) => why)
      if (identity.length) {
        flag(entry, identity.map(([e, why]) => `${label} ${e} ${why}`).join('; '))
        continue
      }
      const missing = evidence.filter((e) => !existsSync(join(root, e)))
      if (missing.length) {
        flag(entry, `${label} missing: ${missing.join(', ')}`)
        continue
      }
      const untracked = tracked ? evidence.filter((e) => !tracked.has(e)) : []
      if (untracked.length) {
        flag(entry, `${label} not tracked by git: ${untracked.join(', ')}`)
        continue
      }
      // EVERY listed witness must reach the module (Codex R12: `.some` let a list carry one
      // true importer and any number of false ones — a witness that does not reach is a lie)
      const dead = evidence.filter((e) => !reaches(root, e, entry.path))
      if (dead.length) {
        flag(entry, `listed ${label}(s) do not import it (transitively): ${dead.join(', ')}`)
      }
      continue
    }
    if (entry.reason === 'cjs-twin') {
      // ONLY the contracts pair, verified by executing its own verifier (Codex R14: a twin
      // that merely existed was an allowlist — `orphan.cjs` + any reachable `.mjs` passed)
      if (entry.path !== CJS_PATH || entry.twin !== ESM_PATH) {
        flag(
          entry,
          `cjs-twin is only the generated pair ${CJS_PATH} ↔ ${ESM_PATH} (verifier: check:contracts-cjs-twin); another pair needs its own verifier, not this reason`
        )
        continue
      }
      if (!existsSync(join(root, ESM_PATH))) {
        flag(entry, `twin missing: ${ESM_PATH}`)
        continue
      }
      if (tracked && !tracked.has(ESM_PATH)) {
        flag(entry, `twin not tracked by git: ${ESM_PATH}`)
        continue
      }
      try {
        if (!checkContractsCjsTwin(root).ok)
          flag(entry, `${CJS_PATH} is not the transform of ${ESM_PATH} (check:contracts-cjs-twin is red)`)
      } catch (error) {
        flag(entry, `twin verifier failed: ${String(error?.message || error)}`)
      }
    }
  }
  return invalid
}

/** @param {string} root */
export async function checkUnreachableSrcModules(root, options = {}) {
  const unreachable = await computeUnreachableSrcModules(root, options)
  const manifest = readManifest(root)
  const tracked = options.tracked === undefined ? trackedPaths(root) : options.tracked
  const declared = new Set(manifest.map((m) => m.path))
  const actual = new Set(unreachable)
  const undeclared = unreachable.filter((f) => !declared.has(f))
  const stale = manifest
    .filter((m) => !actual.has(m.path))
    .map((m) => ({ ...m, why: existsSync(join(root, m.path)) ? 'now reachable' : 'file missing' }))
  const invalid = verifyManifestEvidence(root, manifest, { tracked })
  return {
    oracle: 'vite',
    trackedCheck: tracked ? 'checked' : 'skipped: not a git checkout',
    unreachable,
    undeclared,
    stale,
    invalid,
    ok: undeclared.length === 0 && stale.length === 0 && invalid.length === 0,
  }
}

async function main() {
  const args = process.argv.slice(2)
  const rootIndex = args.indexOf('--root')
  const root =
    rootIndex >= 0
      ? resolve(args[rootIndex + 1])
      : resolve(dirname(fileURLToPath(import.meta.url)), '..')
  let result
  try {
    result = await checkUnreachableSrcModules(root)
  } catch (error) {
    process.stdout.write(
      `[unreachable-src] FAIL · oracle or manifest error: ${error?.message || error}\n`
    )
    process.exit(1)
  }
  if (args.includes('--json')) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } else {
    for (const f of result.undeclared)
      process.stdout.write(
        `[unreachable-src] UNDECLARED ${f} — Vite did not resolve it from index.html and it is not in ${MANIFEST_PATH}\n`
      )
    for (const m of result.stale)
      process.stdout.write(
        `[unreachable-src] STALE ${m.path} (${m.reason}) — ${m.why}; remove it from ${MANIFEST_PATH}\n`
      )
    for (const m of result.invalid)
      process.stdout.write(`[unreachable-src] INVALID ${m.path} (${m.reason}) — ${m.why}\n`)
    process.stdout.write(
      result.ok
        ? `[unreachable-src] PASS · ${result.unreachable.length} module(s) Vite does not resolve, all declared with verified evidence (tracked: ${result.trackedCheck})\n`
        : `[unreachable-src] FAIL · undeclared=${result.undeclared.length} stale=${result.stale.length} invalid=${result.invalid.length}\n`
    )
  }
  process.exit(result.ok ? 0 : 1)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
