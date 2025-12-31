#!/usr/bin/env node
// @ts-check
/**
 * check:no-test-fixtures-in-build — #1126 FIX3.
 *
 * Production must not load a test fixture. Two rounds of cross-model review broke an import
 * parser (R1 `?query`, comments; R2 a relay outside src/, `/@fs`), and a third broke the
 * plain-text scan of the build output that replaced it (R3: `?worker&inline` base64-encodes
 * the worker, fixture and marker included). So the primary layer is now the bundler's own
 * module resolution, which no encoding can hide:
 *
 *   1. Module manifest (`scripts/lib/vite-module-manifest.mjs`, wired in `vite.config.js`
 *      for the main build and for every worker build). Red when any module Rollup loaded,
 *      or any emitted asset's source file, lies under `tests/`. Fails closed when the
 *      manifest is missing, from another version, has an empty main build, says the worker
 *      plugin is not declared in `worker.plugins`, or lacks a worker build for a `?worker`
 *      import the main build loaded — and when any list it reads is malformed (FIX4, R4-F2):
 *      `main.moduleIds` / `main.assets` / `main.workerImports` / `workers` must be arrays,
 *      every worker record needs a path `entry` and a NON-EMPTY `moduleIds` that includes
 *      that entry, and every listed path is a non-empty root-relative string. A worker record
 *      with an absent, `null` or empty module list is no evidence of that worker's graph.
 *      `main.assets`, `main.workerImports` and `workers` may be empty (no emitted asset, no
 *      `?worker` import, no worker); a module list may not (a build always loads its entry).
 *   2. Marker scan (kept as the second, independent layer): each guarded fixture carries a
 *      top-level `Reflect.set(globalThis, '__TEST_FIXTURE_ONLY__', '<marker>')`; the gate looks
 *      for the marker in every output file, as plain bytes and inside every base64 run
 *      (decoded recursively — inline workers, `data:` URIs). It catches a guarded fixture the
 *      manifest cannot name, e.g. a byte copy placed under `public/`.
 *
 * The manifest is stricter than "shipped": a module loaded and then tree-shaken out still
 * counts — production source importing a test module is the defect either way.
 *
 * Not covered: a fixture's DATA hand-copied into src/ (no import, no marker); the Vite dev
 * server, which serves any workspace file through `/@fs/` — it is not shipped, and every src
 * import it serves is in the production build checked here; a non-Vite build of src/.
 *
 * Usage: node scripts/check-no-test-fixtures-in-build.mjs [--root <dir>] [--dist <dir>]
 * (`--dist` is relative to `--root`, default `dist`). Runs right after `npm run build`
 * inside `verify:local:build`; it does not build.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import {
  FORBIDDEN_ROOTS,
  MANIFEST_FILE,
  MANIFEST_VERSION,
  isForbidden,
} from './lib/vite-module-manifest.mjs'

export const MARKER_PREFIX = '__TEST_FIXTURE_ONLY__'

/** fixtures that must never reach production, each with its marker */
export const GUARDED_FIXTURES = [
  'tests/fixtures/chips/chipsMockData.js',
  'tests/fixtures/chips/chipsDemoFixtures.js',
]

export const markerFor = (/** @type {string} */ fixture) => `${MARKER_PREFIX}:${fixture}`

/**
 * The fixture must hold, at top level, `Reflect.set(globalThis, '<prefix>', '<marker>')`.
 * A marker inside an export or a function could be tree-shaken while other exports ship.
 * @param {string} root
 * @returns {string[]} problems
 */
export function fixtureMarkerProblems(root) {
  const problems = []
  for (const fixture of GUARDED_FIXTURES) {
    let text
    try {
      text = readFileSync(resolve(root, fixture), 'utf8')
    } catch {
      problems.push(`${fixture}: missing — a guarded fixture cannot be checked`)
      continue
    }
    const source = ts.createSourceFile(fixture, text, ts.ScriptTarget.Latest, false)
    const hasStatement = source.statements.some((statement) => {
      if (!ts.isExpressionStatement(statement)) return false
      const call = statement.expression
      if (!ts.isCallExpression(call) || call.expression.getText(source) !== 'Reflect.set')
        return false
      const [target, key, value] = call.arguments
      return (
        call.arguments.length === 3 &&
        target.getText(source) === 'globalThis' &&
        ts.isStringLiteral(key) &&
        key.text === MARKER_PREFIX &&
        ts.isStringLiteral(value) &&
        value.text === markerFor(fixture)
      )
    })
    if (!hasStatement) {
      problems.push(
        `${fixture}: no top-level Reflect.set(globalThis, '${MARKER_PREFIX}', '${markerFor(fixture)}') — the build scan is blind to it`
      )
    }
  }
  return problems
}

/** a non-empty root-relative path, as `toRootRelative` writes it (an absolute path would
 * slip past the `tests/` prefix test) */
const isPath = (/** @type {unknown} */ value) =>
  typeof value === 'string' && value !== '' && !value.startsWith('/')
const isRecord = (/** @type {unknown} */ value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
/** @param {unknown} value */
const describe = (value) => {
  if (value === undefined) return 'missing'
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'an array'
  return typeof value === 'object' ? 'an object' : `a ${typeof value}`
}

/**
 * Layer 1: the module manifest the build wrote.
 * @param {string} distDir
 * @returns {{ problems: string[], hits: string[] }}
 */
export function checkModuleManifest(distDir) {
  const file = join(distDir, MANIFEST_FILE)
  let manifest
  try {
    manifest = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return {
      problems: [
        `${MANIFEST_FILE}: missing or unreadable in the build — vite.config.js must install moduleManifestPlugin()`,
      ],
      hits: [],
    }
  }
  const problems = []
  /** @param {string} message */
  const problem = (message) => problems.push(`${MANIFEST_FILE}: ${message}`)
  if (manifest?.version !== MANIFEST_VERSION)
    problem(`version ${manifest?.version}, expected ${MANIFEST_VERSION}`)
  if (manifest?.workerPluginWired !== true)
    problem(
      'worker.plugins does not declare moduleManifestWorkerPlugin() — worker builds go unrecorded'
    )

  const hits = []
  /**
   * One list the manifest must hold: an array of root-relative paths, non-empty when it is a
   * module list. Anything else is a problem, never an empty list.
   * @param {string} where @param {string} field @param {unknown} list
   * @returns {string[]} the valid paths
   */
  const pathList = (where, field, list, { modules = false } = {}) => {
    if (!Array.isArray(list)) {
      problem(`${where}: ${field} is ${describe(list)}, expected an array of root-relative paths`)
      return []
    }
    list.forEach((path, index) => {
      if (!isPath(path))
        problem(
          `${where}: ${field}[${index}] is ${JSON.stringify(path) ?? 'undefined'}, expected a non-empty root-relative path`
        )
    })
    if (modules && list.length === 0) problem(`${where} lists no module — the record is empty`)
    return list.filter(isPath)
  }
  /** @param {string} build @param {string} kind @param {string[]} paths */
  const collect = (build, kind, paths) => {
    for (const path of paths) if (isForbidden(path)) hits.push(`${build} ${kind}: ${path}`)
  }

  const main = manifest?.main
  if (!isRecord(main)) problem(`main is ${describe(main)}, expected an object`)
  collect(
    'main build',
    'module',
    pathList('main build', 'moduleIds', main?.moduleIds, { modules: true })
  )
  collect('main build', 'asset', pathList('main build', 'assets', main?.assets))
  const workerImports = pathList('main build', 'workerImports', main?.workerImports)

  if (!Array.isArray(manifest?.workers))
    problem(`workers is ${describe(manifest?.workers)}, expected an array`)
  const workers = Array.isArray(manifest?.workers) ? manifest.workers : []
  const workerEntries = new Set()
  workers.forEach((/** @type {any} */ worker, index) => {
    const entry = worker?.entry
    const where = isPath(entry) ? `worker ${entry}` : `workers[${index}]`
    if (!isRecord(worker)) problem(`${where} is ${describe(worker)}, expected an object`)
    if (!isPath(entry))
      problem(
        `${where}: entry is ${JSON.stringify(entry) ?? 'missing'}, expected a non-empty root-relative path`
      )
    const moduleIds = pathList(where, 'moduleIds', worker?.moduleIds, { modules: true })
    if (isPath(entry)) {
      // a worker build always loads its own entry: a list without it is not that graph
      if (moduleIds.length > 0 && !moduleIds.includes(entry))
        problem(`${where}: moduleIds does not include its own entry`)
      workerEntries.add(entry)
    }
    collect(where, 'module', moduleIds)
  })
  for (const entry of workerImports) {
    if (!workerEntries.has(entry))
      problem(`worker ${entry} was bundled but its build is not recorded`)
  }
  return { problems, hits }
}

/** @param {string} dir @returns {string[]} */
function listFiles(dir) {
  return readdirSync(dir, { recursive: true })
    .map((entry) => join(dir, String(entry)))
    .filter((file) => statSync(file).isFile())
}

const MARKER_RE = /__TEST_FIXTURE_ONLY__(?::[\w./-]+)?/gu
// a base64 payload long enough to hold a marker; Vite's inline worker and data: URIs both
// start the run right after a quote or a comma, so it decodes from an aligned offset
const BASE64_RUN_RE = /[A-Za-z0-9+/]{40,}={0,2}/gu
const MAX_DECODE_DEPTH = 3

/**
 * Markers in `text`, plus those inside base64 runs, decoded recursively.
 * @param {string} text latin1
 * @param {number} depth
 * @returns {Set<string>}
 */
function markersIn(text, depth = 0) {
  const found = new Set([...text.matchAll(MARKER_RE)].map((match) => match[0]))
  if (depth >= MAX_DECODE_DEPTH) return found
  for (const [run] of text.matchAll(BASE64_RUN_RE)) {
    const decoded = Buffer.from(run, 'base64').toString('latin1')
    for (const marker of markersIn(decoded, depth + 1)) found.add(`${marker} (base64)`)
  }
  return found
}

/**
 * Layer 2: every marker in the build output, with the file it was found in.
 * @param {string} distDir
 * @returns {{ problems: string[], hits: string[], scanned: number }}
 */
export function scanBuildOutput(distDir) {
  const problems = []
  let files = []
  try {
    files = listFiles(distDir)
  } catch {
    return {
      problems: [`${distDir}: build directory missing — run \`npm run build\` first`],
      hits: [],
      scanned: 0,
    }
  }
  const names = files.map((file) => relative(distDir, file))
  if (!names.includes('index.html'))
    problems.push(`${distDir}: no index.html — not a Vite build output`)
  if (!names.some((name) => name.endsWith('.js')))
    problems.push(`${distDir}: no .js file — empty build`)

  const hits = []
  for (const file of files) {
    for (const marker of markersIn(readFileSync(file).toString('latin1')))
      hits.push(`${relative(distDir, file)}: ${marker}`)
  }
  return { problems, hits, scanned: files.length }
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const options = { root: process.cwd(), dist: 'dist' }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    const value = argv[i + 1]
    if ((flag === '--root' || flag === '--dist') && value) {
      options[flag.slice(2)] = value
      i += 1
    } else {
      throw new Error(`unknown argument: ${flag}`)
    }
  }
  return options
}

function main() {
  const { root, dist } = parseArgs(process.argv.slice(2))
  const rootDir = resolve(root)
  const distDir = resolve(rootDir, dist)
  const markerProblems = fixtureMarkerProblems(rootDir)
  const scan = scanBuildOutput(distDir)
  const manifest = scan.scanned > 0 ? checkModuleManifest(distDir) : { problems: [], hits: [] }
  const failures = [
    ...markerProblems,
    ...scan.problems,
    ...manifest.problems,
    ...manifest.hits.map((hit) => `test module in build · ${hit}`),
    ...scan.hits.map((hit) => `test fixture shipped · ${hit}`),
  ]
  if (failures.length > 0) {
    console.error('check:no-test-fixtures-in-build FAIL')
    for (const failure of failures) console.error(`  - ${failure}`)
    process.exit(1)
  }
  console.log(
    `check:no-test-fixtures-in-build PASS · module manifest: nothing under ${FORBIDDEN_ROOTS.join(', ')} · ${GUARDED_FIXTURES.length} fixture marker(s) · ${scan.scanned} file(s) in ${relative(rootDir, distDir) || '.'}`
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
