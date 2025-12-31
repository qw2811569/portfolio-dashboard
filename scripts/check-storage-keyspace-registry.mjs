#!/usr/bin/env node
// #1119 A0 gate: the hand-written storage keyspace registry
// (api/_lib/storage-keyspace-registry.js) must match
//   G1 every factory construction site the AST provenance rules recognise in the scanned
//      roots — both ways; every value those rules mark factory-bearing (module provenance
//      incl. re-exports) used only in an approved way (closed table, FIX2); recognised
//      values in an unsupported producer or an ambiguous same-name binding are refused
//      (FIX3). Not a JavaScript value-flow verifier: unrecognised sources can still slip
//      through — scope and known limits in the api/_lib/storage-keyspace-registry.js header,
//   G2 every STORAGE_(PRIMARY|SHADOW_READ|SHADOW_WRITE)_* name in source,
//   G3 hybrid construction args, G4 CAS/create-only ⇒ authoritySource 'remote',
//   G5 the effective primary the real code reports with no env set (child process),
//   G6 what api/__diag/storage.js prints vs the store (known misreports pinned exactly),
//   G7 writer / guard / witness pointers.
// Read-only: no file writes, no network, no .env reads, no auto-update flag.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  ENV_NAME_EXCLUSIONS,
  FACTORY_BODY_EXCLUSIONS,
  GATE_SELF_EXCLUSIONS,
  PROBE_ENV,
  PROBE_ENV_PASSTHROUGH,
  PROBE_MARKER,
  analyzeFactoryProvenance,
  checkRegistry,
  collectTestTitles,
  collectTopLevelConsts,
  discoverConstructionSites,
  discoverEnvNameSites,
  discoverEnvPrefixLiterals,
  formatReport,
  indexFunctions,
  inspectTableProjections,
  listCandidateFiles,
  listTrackedFiles,
  loadSources,
  mayHoldEnvNames,
  parseSource,
  registryReferencedFiles,
  repoFileAccess,
} from './lib/storage-keyspace-discovery.mjs'

const PROBE_TIMEOUT_MS = 60_000

export function buildProbeEnv(parentEnv = process.env) {
  const env = { ...PROBE_ENV }
  for (const key of PROBE_ENV_PASSTHROUGH) {
    if (parentEnv[key] != null) env[key] = parentEnv[key]
  }
  return env
}

export function runProbe(repoRoot, { parentEnv = process.env } = {}) {
  const child = spawnSync(
    process.execPath,
    [path.join(repoRoot, 'scripts/lib/storage-keyspace-probe.mjs'), repoRoot],
    { cwd: repoRoot, env: buildProbeEnv(parentEnv), encoding: 'utf8', timeout: PROBE_TIMEOUT_MS }
  )
  if (child.error) return { error: `probe spawn failed: ${child.error.message}` }
  const marker = child.stdout.lastIndexOf(PROBE_MARKER)
  if (child.status !== 0 || marker < 0) {
    return {
      error: `probe exit ${child.status}: ${String(child.stderr || '')
        .trim()
        .slice(-2000)}`,
    }
  }
  try {
    return { result: JSON.parse(child.stdout.slice(marker + PROBE_MARKER.length).trim()) }
  } catch (error) {
    return { error: `probe output unparseable: ${error.message}` }
  }
}

export async function runGate(repoRoot, { parentEnv = process.env } = {}) {
  const started = Date.now()
  const registry = await import(
    pathToFileURL(path.join(repoRoot, 'api/_lib/storage-keyspace-registry.js')).href
  )
  const candidates = listCandidateFiles(repoRoot)
  const siteExcluded = new Set([
    ...Object.keys(FACTORY_BODY_EXCLUSIONS),
    ...Object.keys(GATE_SELF_EXCLUSIONS),
  ])
  const envExcluded = new Set([
    ...Object.keys(ENV_NAME_EXCLUSIONS),
    ...Object.keys(GATE_SELF_EXCLUSIONS),
  ])
  // every scanned file is parsed (factory provenance runs before any text prefilter)
  const sources = loadSources(
    repoRoot,
    candidates.filter((file) => !Object.hasOwn(GATE_SELF_EXCLUSIONS, file))
  )
  const provenance = analyzeFactoryProvenance(sources, repoFileAccess(repoRoot))
  const { sites, strayReferences, loaderProblems, dynamicLoads } = discoverConstructionSites(
    sources.filter((source) => !siteExcluded.has(source.file)),
    provenance
  )
  const scanned = sources.filter(mayHoldEnvNames)
  const envSources = scanned.filter((source) => !envExcluded.has(source.file))
  const { names: envNames, dynamic: envDynamic } = discoverEnvNameSites(envSources)
  const envPrefixLiterals = discoverEnvPrefixLiterals(scanned)

  const parsed = new Map()
  const parseRepoFile = (file) => {
    if (!parsed.has(file)) {
      let ast = null
      try {
        ast = parseSource(readFileSync(path.join(repoRoot, file), 'utf8'), file)
      } catch {
        ast = null // a missing / unparsable file shows up as "not found" in G7
      }
      parsed.set(file, ast)
    }
    return parsed.get(file)
  }
  const { functionFiles, witnessFiles } = registryReferencedFiles(registry)
  const functionIndexes = new Map()
  for (const file of functionFiles) {
    const ast = parseRepoFile(file)
    if (ast) functionIndexes.set(file, indexFunctions(ast))
  }
  const testTitles = new Map()
  for (const file of witnessFiles) {
    const ast = parseRepoFile(file)
    if (ast) testTitles.set(file, collectTestTitles(ast))
  }
  const fileConsts = new Map()
  for (const row of registry.STORAGE_KEYSPACES) {
    for (const site of row.sites || []) {
      if (!site.keyspaceConst) continue
      const ast = parseRepoFile(site.file)
      if (ast) fileConsts.set(site.file, collectTopLevelConsts(ast))
    }
  }

  const probe = runProbe(repoRoot, { parentEnv })
  const { problems, report } = checkRegistry({
    registry,
    sites,
    strayReferences,
    loaderProblems,
    dynamicLoads,
    provenanceProblems: provenance.problems,
    projectionProblems: inspectTableProjections(sources, registry),
    envNames,
    envDynamic,
    envPrefixLiterals,
    fileConsts,
    probe: probe.result ?? probe.error,
    functionIndexes,
    testTitles,
    trackedFiles: listTrackedFiles(repoRoot),
  })
  return {
    problems,
    report,
    probeEnvKeys: probe.result?.envKeys ?? Object.keys(buildProbeEnv(parentEnv)).sort(),
    elapsedMs: Date.now() - started,
  }
}

async function main() {
  const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
  const { problems, report, probeEnvKeys, elapsedMs } = await runGate(repoRoot)
  if (problems.length > 0) {
    console.error(`storage keyspace registry FAIL (#1119 A0): ${problems.length} problem(s)`)
    for (const problem of problems) console.error(`  - ${problem}`)
    console.error(
      'The registry is hand-written: fix the code or edit api/_lib/storage-keyspace-registry.js ' +
        '(there is no auto-update mode).'
    )
    process.exit(1)
  }
  console.log(formatReport(report, { probeEnvKeys, elapsedMs }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[check-storage-keyspace-registry] ${error?.stack || error}`)
    process.exit(1)
  })
}
