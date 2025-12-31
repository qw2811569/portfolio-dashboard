#!/usr/bin/env node
// @ts-check
/**
 * Browser witness for #18 (decision 2026-10-03-e2e-evidence-output, D6): E2E evidence screenshots stay out of tracked
 * trees, observed from OUTSIDE the test process. Each case runs the real Playwright on
 * tests/e2e-evidence-witness/ (real helpers, real browser, a local page), then this parent reads the JSON report,
 * the receipts and the files themselves, and compares every file under the protected roots before / after.
 *
 * Cases: default output (inside the repo, ignored) · --output under /tmp · the retired PLAYWRIGHT_SNAPSHOT_DIR set ·
 * a retry · a direct guarded writer aimed (by env) through a symlink outside the repo that points back into the
 * baseline tree (Codex R9) · the same writer onto a final FILE that is a symlink / hard link into the baseline tree
 * (Codex R11) · --output aimed at the baseline tree. Where the destination is protected, the capture must
 * fail and nothing may land there. Every case checks Page
 * and Locator captures, one file name in two tests × two projects, and the options.path refusal.
 *
 * Zero tests, or an unexpected skip, fails. Run: node scripts/e2e-evidence-witness.mjs (needs Playwright Chromium).
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const LABEL = '[e2e-evidence-witness]'
const ROOT = process.cwd()
const CONFIG = 'tests/e2e-evidence-witness/playwright.config.mjs'
const DEFAULT_OUTPUT = '.playwright-artifacts/e2e-evidence-witness'
const EVIDENCE_DIR = '.playwright-artifacts/evidence'
/** the roots no evidence may reach (tests/e2e/support/evidenceOutput.mjs PROTECTED_EVIDENCE_ROOTS, restated) */
export const PROTECTED = ['tests/e2e/snapshots', 'tests/visual/canonical-baselines', 'docs']
const PROJECTS = ['witness-alpha', 'witness-beta']
const TITLES = {
  page: 'evidence witness · page capture',
  locator: 'evidence witness · locator capture',
  hero: 'evidence witness · hero adapter capture',
  retried: 'evidence witness · retried capture',
  direct: 'evidence witness · direct guarded capture',
  refused: 'evidence witness · options.path is refused',
  // #18 R20: the method reached without the guard at the call site; the chokepoint must refuse in EVERY case
  byKey: 'evidence witness · method reached by an object key (chokepoint)',
  byRequire: 'evidence witness · helper loaded through createRequire (chokepoint)',
  // Codex R21: the wrapper present in each worker (F2); a path inherited from the options' prototype (F1)
  installed: 'evidence witness · chokepoint installed in this worker',
  protoPage: 'evidence witness · page path inherited from the prototype (chokepoint)',
  protoHandle: 'evidence witness · element handle path inherited from the prototype (chokepoint)',
  locatorInherited: 'evidence witness · locator ignores an inherited path',
  getterOnce: 'evidence witness · a path getter is read once',
  // Codex R23: what each class reads off the options still applies (N1); a callable options bag (N4)
  readsKept: 'evidence witness · inherited mask, type and timeout still apply',
  callablePage: 'evidence witness · page path on a callable options bag (chokepoint)',
  callableHandle: 'evidence witness · element handle path on a callable options bag (chokepoint)',
}
/** the tests that reach the method without the guard: refused by the chokepoint, whatever the case */
const CHOKEPOINT_KEYS = [
  'byKey',
  'byRequire',
  'protoPage',
  'protoHandle',
  'callablePage',
  'callableHandle',
]
/** the tests that write nothing protected and pass in every case, the forbidden --output included */
const ALWAYS_PASSING_KEYS = ['installed', 'locatorInherited', 'readsKept']
// Playwright's own files in the output directory of a run (not evidence): `.last-run.json` at its root, and the
// `error-context.md` that Playwright ATTACHED to a failed result in the JSON report. Exempt only at those exact paths
// (Codex R6 F3: never by basename elsewhere, never for a changed or removed file; Codex R9: never by count — a file the
// report does not attribute to a failed result is not runner bookkeeping, however few of them there are).
const RUNNER_BOOKKEEPING = '.last-run.json'
const RUNNER_ERROR_CONTEXT = 'error-context.md'

const slugify = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
const receiptFile = (project, title) =>
  path.join(ROOT, EVIDENCE_DIR, `${slugify(project)}-${slugify(title)}.json`)

/** every file under the protected roots → sha256 */
function inventory() {
  const out = new Map()
  const walk = (dir) => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile())
        out.set(
          path.relative(ROOT, full),
          createHash('sha256').update(readFileSync(full)).digest('hex')
        )
    }
  }
  for (const root of PROTECTED) walk(path.join(ROOT, root))
  return out
}

/**
 * Differences between two inventories. `allowedNew` holds exact repo paths that may APPEAR (Playwright's bookkeeping
 * in a case's output); nothing is exempt from `changed` or `gone`.
 * @param {Map<string, string>} before
 * @param {Map<string, string>} after
 * @param {Set<string>} [allowedNew]
 */
export function inventoryDiff(before, after, allowedNew = new Set()) {
  const changes = []
  for (const [file, hash] of after) {
    if (!before.has(file) && allowedNew.has(file)) continue
    if (!before.has(file)) changes.push(`new ${file}`)
    else if (before.get(file) !== hash) changes.push(`changed ${file}`)
  }
  for (const file of before.keys()) if (!after.has(file)) changes.push(`gone ${file}`)
  return changes
}

/**
 * The exact new files Playwright itself may leave in one case's output directory: `.last-run.json` at its root, and,
 * for each result the JSON report marks as not passed, the ONE `error-context` attachment Playwright recorded for it —
 * when that path is `<output>/<test dir>/error-context.md`, the test dir belongs to that result's project, and the
 * file is new. Anything else, anywhere else, is not exempt.
 * @param {Map<string, string>} before
 * @param {Map<string, string>} after
 * @param {string} outputDir repo-relative
 * @param {{ project: string, results: { status?: string, attachments?: { name?: string, path?: string }[] }[] }[]} tests
 *   from the case's JSON report (`testsOf`)
 * @param {string} [rootDir] what attachment paths are relative to
 * @returns {Set<string>}
 */
export function runnerFilesAllowed(before, after, outputDir, tests, rootDir = ROOT) {
  const posixOf = (value) => value.split(path.sep).join('/')
  const out = posixOf(outputDir)
  const allowed = new Set([`${out}/${RUNNER_BOOKKEEPING}`])
  for (const test of tests) {
    for (const result of test.results) {
      if (result.status === 'passed' || result.status === 'skipped') continue
      const contexts = (result.attachments ?? []).filter(
        (attachment) => attachment.name === 'error-context' && typeof attachment.path === 'string'
      )
      if (contexts.length !== 1) continue
      const file = posixOf(path.relative(rootDir, /** @type {string} */ (contexts[0].path)))
      const parts = file.startsWith(`${out}/`) ? file.slice(out.length + 1).split('/') : []
      if (
        parts.length === 2 &&
        parts[1] === RUNNER_ERROR_CONTEXT &&
        parts[0].endsWith(`-${test.project}`) &&
        PROJECTS.includes(test.project) &&
        after.has(file) &&
        !before.has(file)
      )
        allowed.add(file)
    }
  }
  return allowed
}

/** flat list of { title, project, status, results } from a Playwright JSON report */
function testsOf(report) {
  const out = []
  const walk = (suite) => {
    for (const spec of suite.specs ?? [])
      for (const t of spec.tests ?? [])
        out.push({
          title: spec.title,
          project: t.projectName,
          status: t.status,
          results: t.results ?? [],
        })
    for (const child of suite.suites ?? []) walk(child)
  }
  for (const suite of report.suites ?? []) walk(suite)
  return out
}

function clearReceipts() {
  for (const project of PROJECTS)
    for (const title of Object.values(TITLES)) rmSync(receiptFile(project, title), { force: true })
}

/**
 * Run one case and judge the protected roots BEFORE any cleanup (Codex R6 F3: cleaning a forbidden output first would
 * erase the very write the case exists to catch).
 * @param {{ name: string, args?: string[], env?: Record<string, string>, outputDir: string, before: Map<string, string> }} c
 */
function runCase({ name, args = [], env = {}, outputDir, before, planted = new Map() }) {
  clearReceipts()
  rmSync(path.join(ROOT, outputDir), { recursive: true, force: true })
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'e2e-evidence-witness-report-'))
  const reportFile = path.join(scratch, 'report.json')
  const run = spawnSync('npx', ['playwright', 'test', '--config', CONFIG, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...env, WITNESS_REPORT: reportFile },
    timeout: 300_000,
  })
  if (!existsSync(reportFile)) {
    rmSync(scratch, { recursive: true, force: true })
    throw new Error(
      `${name}: Playwright produced no JSON report (exit ${run.status})\n${run.stdout}\n${run.stderr}`
    )
  }
  const tests = testsOf(JSON.parse(readFileSync(reportFile, 'utf8')))
  rmSync(scratch, { recursive: true, force: true })
  const receipts = {}
  for (const project of PROJECTS)
    for (const [key, title] of Object.entries(TITLES)) {
      const file = receiptFile(project, title)
      receipts[`${project}:${key}`] = existsSync(file)
        ? JSON.parse(readFileSync(file, 'utf8'))
        : null
    }
  const after = inventory()
  const allowed = runnerFilesAllowed(before, after, outputDir, tests)
  // files the witness itself planted for the case: exempt only while their bytes are exactly what was planted
  for (const [rel, hash] of planted) if (after.get(rel) === hash) allowed.add(rel)
  const protectedChanges = inventoryDiff(before, after, allowed)
  return {
    name,
    exit: run.status,
    tests,
    receipts,
    protectedChanges,
    output: `${run.stdout}\n${run.stderr}`,
  }
}

const failures = []
const check = (ok, message) => {
  if (!ok) failures.push(message)
}
const absoluteOf = (cited) => (path.isAbsolute(cited) ? cited : path.join(ROOT, cited))
const inside = (file, dir) => {
  const rel = path.relative(dir, file)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** the files named `name` anywhere under `dir` */
function filesNamed(dir, name) {
  const out = []
  const walk = (current) => {
    if (!existsSync(current)) return
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name === name) out.push(full)
    }
  }
  walk(dir)
  return out
}

/** the capture tests passed and their receipts cite real files under `outputDir`, distinct per test × project */
function expectCaptures(
  result,
  outputDir,
  { retried = false, directRefused = false, refusedReason = PROTECTED_ROOT_REFUSAL } = {}
) {
  const { name, tests, receipts } = result
  check(
    tests.length === PROJECTS.length * Object.keys(TITLES).length,
    `${name}: ran ${tests.length} tests, expected ${PROJECTS.length * Object.keys(TITLES).length}`
  )
  const skipped = tests.filter((t) => t.status === 'skipped')
  check(skipped.length === 0, `${name}: ${skipped.length} test(s) skipped — a skip is not evidence`)
  const cited = []
  for (const project of PROJECTS) {
    for (const key of ['page', 'locator', 'hero', 'retried']) {
      const t = tests.find((x) => x.project === project && x.title === TITLES[key])
      const wantStatus = retried && key === 'retried' ? 'flaky' : 'expected'
      check(
        t?.status === wantStatus,
        `${name}: ${project} ${TITLES[key]} is ${t?.status}, expected ${wantStatus}`
      )
      const shots = receipts[`${project}:${key}`]?.screenshots ?? []
      check(
        shots.length === 1,
        `${name}: ${project} ${key} receipt cites ${shots.length} file(s), expected 1`
      )
      for (const shot of shots) {
        const file = absoluteOf(shot)
        cited.push(file)
        check(
          existsSync(file) && statSync(file).size > 0,
          `${name}: ${project} ${key} receipt cites a missing/empty file ${shot}`
        )
        check(
          inside(file, outputDir),
          `${name}: ${project} ${key} wrote ${file}, outside the output ${outputDir}`
        )
        if (retried && key === 'retried')
          check(
            /retry1/u.test(shot),
            `${name}: the retried receipt cites ${shot}, not the retry attempt's output`
          )
      }
    }
    const direct = tests.find((x) => x.project === project && x.title === TITLES.direct)
    if (directRefused) expectGuardRefusal(result, project, 'direct', refusedReason)
    else {
      check(
        direct?.status === 'expected',
        `${name}: ${project} direct guarded capture is ${direct?.status}`
      )
      const written = filesNamed(outputDir, `${project}-direct.png`)
      check(
        written.length === 1 && statSync(written[0]).size > 0,
        `${name}: ${project} direct guarded capture left ${written.length} file(s) under ${outputDir}, expected 1`
      )
    }
    for (const key of CHOKEPOINT_KEYS) expectGuardRefusal(result, project, key)
    for (const key of [...ALWAYS_PASSING_KEYS, 'getterOnce']) {
      const t = tests.find((x) => x.project === project && x.title === TITLES[key])
      check(
        t?.status === 'expected',
        `${name}: ${project} ${TITLES[key]} is ${t?.status}, expected it to pass`
      )
    }
    const refused = tests.find((x) => x.project === project && x.title === TITLES.refused)
    check(
      refused?.status === 'expected',
      `${name}: ${project} options.path refusal is ${refused?.status}`
    )
  }
  check(
    new Set(cited).size === cited.length,
    `${name}: one file name in two tests × two projects collided: ${cited.join(', ')}`
  )
}

const PROTECTED_ROOT_REFUSAL = /refusing to write evidence: .*protected root tests\/e2e\/snapshots/u

/** the test failed, and failed because the guard refused — for `reason`, not for some other reason */
function expectGuardRefusal(result, project, key, reason = PROTECTED_ROOT_REFUSAL) {
  const t = result.tests.find((x) => x.project === project && x.title === TITLES[key])
  check(
    t?.status === 'unexpected',
    `${result.name}: ${project} ${TITLES[key]} is ${t?.status}, expected it to fail`
  )
  const message = (t?.results ?? []).map((r) => r.error?.message ?? '').join('\n')
  check(
    reason.test(message),
    `${result.name}: ${project} ${key} failed for another reason: ${message.slice(0, 200)}`
  )
}

/**
 * #18 R25 N5: for legitimate options the chokepoint changes nothing — the same matrix of option shapes (own / inherited /
 * non-enumerable type, path, mask on Page, Locator and ElementHandle), run plain and with the chokepoint loaded first,
 * each in a fresh process, must give the same files, formats and masks. Returns the number of rows compared.
 */
function expectParity() {
  const run = (/** @type {'native' | 'wrapped'} */ mode) => {
    const child = spawnSync(process.execPath, ['scripts/screenshot-chokepoint-parity.mjs', mode], {
      cwd: ROOT,
      encoding: 'utf8',
    })
    check(
      child.status === 0,
      `parity ${mode}: exit ${child.status} ${String(child.stderr).slice(-300)}`
    )
    try {
      return child.status === 0 ? JSON.parse(child.stdout.trim()) : []
    } catch {
      check(false, `parity ${mode}: the report is not JSON`)
      return []
    }
  }
  const native = run('native')
  const wrapped = run('wrapped')
  check(
    native.length > 0 && native.length === wrapped.length,
    `parity: ${native.length} native rows, ${wrapped.length} wrapped rows`
  )
  native.forEach((row, index) =>
    check(
      JSON.stringify(row) === JSON.stringify(wrapped[index]),
      `parity: ${row.target} · ${row.shape} — native ${JSON.stringify(row)}, wrapped ${JSON.stringify(wrapped[index])}`
    )
  )
  return native.length
}

function main() {
  const parityRows = expectParity()
  const before = inventory()
  const tmpOut = mkdtempSync(path.join(os.tmpdir(), 'e2e-evidence-witness-out-'))
  const forbiddenOut = 'tests/e2e/snapshots/e2e-evidence-witness-forbidden'
  const aliasTarget = 'tests/e2e/snapshots/e2e-evidence-witness-alias-target'
  const aliasDir = mkdtempSync(path.join(os.tmpdir(), 'e2e-evidence-witness-alias-'))
  const aliasLink = path.join(aliasDir, 'looks-outside')
  const finalLinkDir = '.playwright-artifacts/e2e-evidence-witness-final-link'
  const cases = []
  try {
    const defaultOut = path.join(ROOT, DEFAULT_OUTPUT)
    const dflt = runCase({ name: 'default output', outputDir: DEFAULT_OUTPUT, before })
    expectCaptures(dflt, defaultOut)
    for (const [key, receipt] of Object.entries(dflt.receipts))
      for (const shot of receipt?.screenshots ?? [])
        check(
          !path.isAbsolute(shot),
          `default output: ${key} receipt should be repo-relative, got ${shot}`
        )
    cases.push(dflt)

    const tmp = runCase({
      name: '/tmp --output',
      args: ['--output', tmpOut],
      outputDir: DEFAULT_OUTPUT,
      before,
    })
    expectCaptures(tmp, tmpOut)
    for (const [key, receipt] of Object.entries(tmp.receipts))
      for (const shot of receipt?.screenshots ?? [])
        check(
          path.isAbsolute(shot),
          `/tmp --output: ${key} receipt should be absolute, got ${shot}`
        )
    cases.push(tmp)

    const oldEnv = runCase({
      name: 'retired PLAYWRIGHT_SNAPSHOT_DIR set',
      env: { PLAYWRIGHT_SNAPSHOT_DIR: 'witness-alpha' },
      outputDir: DEFAULT_OUTPUT,
      before,
    })
    expectCaptures(oldEnv, defaultOut)
    cases.push(oldEnv)

    const retry = runCase({
      name: 'retry',
      env: { WITNESS_RETRIES: '1', WITNESS_RETRY_CASE: '1' },
      outputDir: DEFAULT_OUTPUT,
      before,
    })
    expectCaptures(retry, defaultOut, { retried: true })
    cases.push(retry)

    // Codex R9: a directory outside the repo that is really a symlink into the baseline tree. Judged lexically it was
    // "outside the repo" and a guarded call wrote a real PNG through it. (Not via --output: Playwright replaces its
    // output directory with a real one before the run, so the symlink would never be used.)
    mkdirSync(path.join(ROOT, aliasTarget), { recursive: true })
    symlinkSync(path.join(ROOT, aliasTarget), aliasLink)
    const alias = runCase({
      name: 'direct writer through an outside symlink into the baseline tree',
      env: { WITNESS_DIRECT_DIR: aliasLink },
      outputDir: DEFAULT_OUTPUT,
      before,
    })
    expectCaptures(alias, defaultOut, { directRefused: true })
    cases.push(alias)

    // Codex R11: the DIRECTORY is legitimate (ignored, untracked) but the final FILE is an alias into the baseline
    // tree — a symlink for alpha, a hard link for beta. The directory sits inside the repo so the hard link never
    // crosses a filesystem (CI's /tmp can be another one).
    mkdirSync(path.join(ROOT, finalLinkDir), { recursive: true })
    const planted = new Map()
    for (const [project, kind] of [
      ['witness-alpha', 'symlink'],
      ['witness-beta', 'hard link'],
    ]) {
      const rel = `${aliasTarget}/planted-${project}.png`
      writeFileSync(path.join(ROOT, rel), `PLANTED ${project}`)
      planted.set(
        rel,
        createHash('sha256')
          .update(readFileSync(path.join(ROOT, rel)))
          .digest('hex')
      )
      const at = path.join(ROOT, finalLinkDir, `${project}-direct.png`)
      if (kind === 'symlink') symlinkSync(path.join(ROOT, rel), at)
      else linkSync(path.join(ROOT, rel), at)
    }
    const finalLink = runCase({
      name: 'direct writer onto a final-file symlink / hard link into the baseline tree',
      env: { WITNESS_DIRECT_DIR: path.join(ROOT, finalLinkDir) },
      outputDir: DEFAULT_OUTPUT,
      before,
      planted,
    })
    expectCaptures(finalLink, defaultOut, {
      directRefused: true,
      refusedReason: /refusing to write evidence: .*(is a symlink|hard links)/u,
    })
    for (const [rel, hash] of planted)
      check(
        createHash('sha256')
          .update(readFileSync(path.join(ROOT, rel)))
          .digest('hex') === hash,
        `${finalLink.name}: the planted baseline file ${rel} was written through the link`
      )
    cases.push(finalLink)
    // judged above; the planted files must not leak into the next case's inventory
    for (const rel of planted.keys()) rmSync(path.join(ROOT, rel), { force: true })
    rmSync(path.join(ROOT, finalLinkDir), { recursive: true, force: true })

    const forbidden = runCase({
      name: '--output aimed at the baseline tree',
      args: ['--output', forbiddenOut],
      outputDir: forbiddenOut,
      before,
    })
    for (const project of PROJECTS) {
      for (const key of [
        'page',
        'locator',
        'hero',
        'retried',
        'direct',
        'getterOnce',
        ...CHOKEPOINT_KEYS,
      ])
        expectGuardRefusal(forbidden, project, key)
      for (const key of ALWAYS_PASSING_KEYS) {
        const t = forbidden.tests.find((x) => x.project === project && x.title === TITLES[key])
        check(
          t?.status === 'expected',
          `${forbidden.name}: ${project} ${TITLES[key]} is ${t?.status}, expected it to pass`
        )
      }
    }
    cases.push(forbidden)
    for (const c of cases)
      check(
        c.protectedChanges.length === 0,
        `${c.name}: protected roots changed during the case: ${c.protectedChanges.slice(0, 20).join('; ')}`
      )
  } finally {
    rmSync(path.join(ROOT, forbiddenOut), { recursive: true, force: true })
    rmSync(path.join(ROOT, aliasTarget), { recursive: true, force: true })
    rmSync(path.join(ROOT, finalLinkDir), { recursive: true, force: true })
    rmSync(aliasDir, { recursive: true, force: true })
    rmSync(tmpOut, { recursive: true, force: true })
    clearReceipts()
  }

  // after cleanup nothing may remain — no exemption at all here
  const changes = inventoryDiff(before, inventory())
  check(
    changes.length === 0,
    `protected roots changed after cleanup: ${changes.slice(0, 20).join('; ')}`
  )

  const total = cases.reduce((n, c) => n + c.tests.length, 0)
  check(total > 0, 'no test ran — the witness evidence does not exist')
  for (const c of cases) console.log(`${LABEL} ${c.name}: ${c.tests.length} tests, exit ${c.exit}`)
  if (failures.length) {
    console.error(`${LABEL} FAILED (${failures.length}):`)
    for (const f of failures) console.error(`  - ${f}`)
    process.exit(1)
  }
  console.log(
    `${LABEL} OK · ${cases.length} cases · ${total} tests · protected roots unchanged (${before.size} files) · chokepoint parity ${parityRows} rows identical to plain Playwright`
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main()
