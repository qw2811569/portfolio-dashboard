#!/usr/bin/env node
// @ts-check

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'

const DEFAULT_ROOT = process.cwd()
const BASELINE_RELATIVE_PATH = 'config/finite-flow-ratchet-baseline.json'
const RULE = 'codebase-rules/no-isfinite-number-coercion'
const MESSAGE_PREFIX = '__FINITE_FLOW_FINGERPRINT__'
const SCAN_DIRECTORIES = ['src', 'api']

const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0)
const toPosix = (value) => value.split(path.sep).join('/')

/** @param {{ file: string, sourceAnchor: string, guardAnchor: string }} entry */
export const finiteFlowKey = (entry) =>
  JSON.stringify([toPosix(entry.file), entry.sourceAnchor, entry.guardAnchor])

/** @param {{ flows?: Array<Record<string, any>> }} inventory */
function flowCounts(inventory) {
  return new Map(
    (inventory.flows || []).map((entry) => [finiteFlowKey(entry), Number(entry.count) || 0])
  )
}

/**
 * The checked-in baseline must match the live source inventory exactly. This catches new source
 * flows when the baseline was not updated and stale entries after a flow was removed.
 *
 * @param {{ flows?: Array<Record<string, any>> }} current
 * @param {{ flows?: Array<Record<string, any>> }} baseline
 */
export function computeExactFiniteFlowGate(current, baseline) {
  const currentCounts = flowCounts(current)
  const baselineCounts = flowCounts(baseline)
  const newFlows = []
  const staleFlows = []

  for (const [key, count] of currentCounts) {
    const oldCount = baselineCounts.get(key) || 0
    if (count <= oldCount) continue
    const [file, sourceAnchor, guardAnchor] = JSON.parse(key)
    newFlows.push({ file, sourceAnchor, guardAnchor, count: count - oldCount })
  }
  for (const [key, count] of baselineCounts) {
    const nextCount = currentCounts.get(key) || 0
    if (count <= nextCount) continue
    const [file, sourceAnchor, guardAnchor] = JSON.parse(key)
    staleFlows.push({ file, sourceAnchor, guardAnchor, count: count - nextCount })
  }

  return { newFlows, staleFlows }
}

/**
 * A feature baseline is valid only when it is a multiset subset of the immutable PR-base
 * baseline. Exact fingerprint identity matters: replacing an entry or increasing its count is
 * growth, even when total count stays flat.
 *
 * @param {{ flows?: Array<Record<string, any>> }} next
 * @param {{ flows?: Array<Record<string, any>> }} base
 */
export function computeFiniteFlowNonGrowth(next, base) {
  const baseCounts = flowCounts(base)
  const violations = []

  for (const entry of next.flows || []) {
    const oldCount = baseCounts.get(finiteFlowKey(entry)) || 0
    if (entry.count > oldCount) {
      violations.push({ ...entry, added: entry.count - oldCount })
    }
  }

  return violations
}

/** @param {Record<string, any>} baseline */
export function validateFiniteFlowSummary(baseline) {
  const errors = []
  if (!Array.isArray(baseline?.flows)) return ['baseline flows must be an array']

  const total = baseline.flows.reduce(
    (sum, entry) => sum + (Number.isInteger(entry?.count) ? entry.count : 0),
    0
  )
  const fileCount = new Set(baseline.flows.map((entry) => entry?.file).filter(Boolean)).size
  if (baseline.total !== total) errors.push(`baseline total=${baseline.total}, flow sum=${total}`)
  if (baseline.fileCount !== fileCount) {
    errors.push(`baseline fileCount=${baseline.fileCount}, unique files=${fileCount}`)
  }

  const keys = new Set()
  for (const entry of baseline.flows) {
    if (
      !entry?.file ||
      !entry?.sourceAnchor ||
      !entry?.guardAnchor ||
      !Number.isInteger(entry?.count) ||
      entry.count < 1
    ) {
      errors.push(`malformed flow entry: ${JSON.stringify(entry)}`)
      continue
    }
    const key = finiteFlowKey(entry)
    if (keys.has(key)) errors.push(`duplicate flow fingerprint: ${key}`)
    keys.add(key)
  }

  return errors
}

/**
 * Run the real ESLint rule in collector mode. The rule owns alias/control-flow semantics; this
 * scanner only converts emitted fingerprints into deterministic generated data.
 *
 * @param {{ root?: string, revision?: string | null }} [options]
 */
export async function scanFiniteFlowInventory(options = {}) {
  const root = options.root || DEFAULT_ROOT
  const revision = String(options.revision || '').trim() || null
  const directories = revision
    ? SCAN_DIRECTORIES
    : SCAN_DIRECTORIES.filter((directory) => existsSync(path.join(root, directory)))
  if (directories.length === 0) throw new Error('finite-flow scan found no source directories')

  const filePatterns = directories.flatMap((directory) =>
    directory === 'src'
      ? ['src/*.{js,jsx}', 'src/**/*.{js,jsx}']
      : [`${directory}/**/*.{js,jsx}`]
  )
  const eslint = new ESLint({
    cwd: root,
    errorOnUnmatchedPattern: false,
    overrideConfigFile: path.join(root, 'eslint.config.js'),
    overrideConfig: [
      {
        files: filePatterns,
        ignores: ['src/lib/numericUtils.js', 'src/lib/holdingsActionRail.js'],
        rules: {
          [RULE]: [
            'error',
            {
              traceGuardAliases: true,
              grandfatheredFiniteFlows: [],
              emitFiniteFlowFingerprints: true,
            },
          ],
        },
      },
    ],
  })

  let results
  if (revision) {
    const files = listGitSourceFilesAtCommit(revision, { root }).filter(
      (file) => file !== 'src/lib/numericUtils.js' && file !== 'src/lib/holdingsActionRail.js'
    )
    if (files.length === 0) throw new Error(`finite-flow scan found no source files at ${revision}`)
    results = (
      await Promise.all(
        files.map((file) =>
          eslint.lintText(readGitTextAtCommit(file, revision, { root }), {
            filePath: path.join(root, file),
            warnIgnored: false,
          })
        )
      )
    ).flat()
  } else {
    results = await eslint.lintFiles(filePatterns)
  }

  const counts = new Map()
  for (const result of results) {
    const fatal = result.messages.find((message) => message.fatal)
    if (fatal) throw new Error(`${path.relative(root, result.filePath)}: ${fatal.message}`)

    const collectorMessages = [...result.messages, ...(result.suppressedMessages || [])]
    for (const message of collectorMessages) {
      if (message.ruleId !== RULE || message.messageId !== 'finiteFlowFingerprint') continue
      if (!message.message.startsWith(MESSAGE_PREFIX)) {
        throw new Error(`collector message is missing ${MESSAGE_PREFIX}`)
      }

      let fingerprint
      try {
        fingerprint = JSON.parse(message.message.slice(MESSAGE_PREFIX.length))
      } catch {
        throw new Error(`collector emitted invalid fingerprint JSON: ${message.message}`)
      }
      fingerprint.file = toPosix(path.relative(root, result.filePath))
      const key = finiteFlowKey(fingerprint)
      const previous = counts.get(key)
      counts.set(key, { ...fingerprint, count: (previous?.count || 0) + 1 })
    }
  }

  const flows = [...counts.values()].sort(
    (left, right) =>
      compareText(left.file, right.file) ||
      compareText(left.sourceAnchor, right.sourceAnchor) ||
      compareText(left.guardAnchor, right.guardAnchor)
  )
  return {
    total: flows.reduce((sum, entry) => sum + entry.count, 0),
    fileCount: new Set(flows.map((entry) => entry.file)).size,
    flows,
  }
}

/** @param {string} root @param {string[]} args */
function gitOutput(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
}

/**
 * @param {string} revision
 * @param {{ root?: string }} [options]
 */
export function listGitSourceFilesAtCommit(revision, options = {}) {
  const root = options.root || DEFAULT_ROOT
  let output
  try {
    output = execFileSync(
      'git',
      ['ls-tree', '-r', '--name-only', '-z', revision, '--', ...SCAN_DIRECTORIES],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    )
  } catch {
    throw new Error(`cannot list ratchet source files at base commit ${revision}`)
  }
  return output
    .split('\0')
    .filter((file) => /\.(?:js|jsx)$/.test(file))
    .map(toPosix)
    .sort(compareText)
}

/**
 * @param {string} relativePath
 * @param {string} revision
 * @param {{ root?: string }} [options]
 */
export function readGitTextAtCommit(relativePath, revision, options = {}) {
  const root = options.root || DEFAULT_ROOT
  try {
    return execFileSync('git', ['show', `${revision}:${toPosix(relativePath)}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    throw new Error(`cannot read ${relativePath} at base commit ${revision}`)
  }
}

/**
 * @param {string} relativePath
 * @param {string} revision
 * @param {{ root?: string }} [options]
 */
export function readGitJsonAtCommit(relativePath, revision, options = {}) {
  const root = options.root || DEFAULT_ROOT
  let entry
  try {
    entry = gitOutput(root, ['ls-tree', revision, '--', relativePath])
  } catch {
    throw new Error(`cannot inspect ${relativePath} at base commit ${revision}`)
  }
  if (!entry) return null
  if (!/^(?:100644|100755) blob\s/u.test(entry)) {
    throw new Error(`${relativePath} at base commit ${revision} is not a regular file`)
  }

  let source
  try {
    source = gitOutput(root, ['show', `${revision}:${relativePath}`])
  } catch {
    throw new Error(`cannot read ${relativePath} at base commit ${revision}`)
  }
  try {
    return JSON.parse(source)
  } catch {
    throw new Error(`${relativePath} at base commit ${revision} is not valid JSON`)
  }
}

/**
 * @param {string[]} [argv]
 * @param {NodeJS.ProcessEnv} [env]
 */
export function parseFiniteFlowCli(argv = process.argv.slice(2), env = process.env) {
  let update = false
  let baseRef = String(env.FINITE_FLOW_RATCHET_BASE_REF || '').trim() || null

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--update') {
      update = true
      continue
    }
    if (arg === '--base') {
      const value = argv[index + 1]
      if (!value || value.startsWith('--')) throw new Error('--base requires a git revision')
      baseRef = value
      index += 1
      continue
    }
    if (arg.startsWith('--base=')) {
      const value = arg.slice('--base='.length).trim()
      if (!value) throw new Error('--base requires a git revision')
      baseRef = value
      continue
    }
    throw new Error(`unknown argument: ${arg}`)
  }

  return { update, baseRef }
}

/**
 * Resolve to the immutable comparison commit. HEAD^ is deliberately not a fallback because a
 * follow-up commit would launder baseline growth from an earlier commit in the same PR.
 *
 * @param {{ root?: string, baseRef?: string | null, env?: NodeJS.ProcessEnv }} [options]
 */
export function resolveFiniteFlowBaseCommit(options = {}) {
  const root = options.root || DEFAULT_ROOT
  const env = options.env || process.env
  const explicit = String(options.baseRef || '').trim()
  if (explicit) {
    try {
      return gitOutput(root, ['rev-parse', '--verify', `${explicit}^{commit}`])
    } catch {
      throw new Error(`base ref ${JSON.stringify(explicit)} cannot be resolved to a commit`)
    }
  }

  const githubBase = String(env.GITHUB_BASE_REF || '').trim()
  const candidates = githubBase
    ? [githubBase.startsWith('origin/') ? githubBase : `origin/${githubBase}`, githubBase]
    : ['origin/main', 'main']
  for (const candidate of candidates) {
    try {
      gitOutput(root, ['rev-parse', '--verify', `${candidate}^{commit}`])
      return gitOutput(root, ['merge-base', 'HEAD', candidate])
    } catch {
      // Try the next canonical representation of the same base branch.
    }
  }
  throw new Error(
    'no finite-flow ratchet base is available; pass --base <sha> or set FINITE_FLOW_RATCHET_BASE_REF'
  )
}

/**
 * @param {Record<string, any>} metadata
 * @param {{ total: number, fileCount: number, flows: Array<Record<string, any>> }} inventory
 */
function buildFiniteFlowBaseline(metadata, inventory) {
  return {
    $comment: metadata.$comment,
    version: metadata.version || 1,
    scope: metadata.scope,
    total: inventory.total,
    fileCount: inventory.fileCount,
    flows: inventory.flows,
  }
}

/** @param {string} label @param {Array<Record<string, any>>} entries */
function printFlows(label, entries) {
  if (entries.length === 0) return
  console.error(`\n[finite-flow-ratchet] ${label} (${entries.length})`)
  for (const entry of entries) {
    const count = entry.added || entry.count
    console.error(
      `  ${entry.file} x${count}\n    source: ${entry.sourceAnchor}\n    guard: ${entry.guardAnchor}`
    )
  }
}

async function main() {
  const root = process.cwd()
  let cli
  let baseCommit
  let baseBaseline
  try {
    cli = parseFiniteFlowCli()
    baseCommit = resolveFiniteFlowBaseCommit({ root, baseRef: cli.baseRef })
    baseBaseline = readGitJsonAtCommit(BASELINE_RELATIVE_PATH, baseCommit, { root })
  } catch (error) {
    console.error(`[finite-flow-ratchet] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }

  const baselinePath = path.join(root, BASELINE_RELATIVE_PATH)
  if (!existsSync(baselinePath)) {
    console.error(`[finite-flow-ratchet] missing ${BASELINE_RELATIVE_PATH}`)
    process.exit(1)
  }

  let existing
  let inventory
  try {
    existing = JSON.parse(readFileSync(baselinePath, 'utf8'))
    inventory = await scanFiniteFlowInventory({ root })
    if (!baseBaseline) {
      baseBaseline = await scanFiniteFlowInventory({ root, revision: baseCommit })
      console.log(
        `[finite-flow-ratchet] bootstrap: baseline absent at ${baseCommit}; ` +
          `using base source inventory ${baseBaseline.total}/${baseBaseline.fileCount}`
      )
    }
  } catch (error) {
    console.error(`[finite-flow-ratchet] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }

  const existingErrors = validateFiniteFlowSummary(existing)
  const baseErrors = validateFiniteFlowSummary(baseBaseline)
  for (const error of existingErrors) {
    console.error(`[finite-flow-ratchet] malformed checked-in baseline: ${error}`)
  }
  for (const error of baseErrors) {
    console.error(`[finite-flow-ratchet] malformed base baseline: ${error}`)
  }
  if (existingErrors.length > 0 || baseErrors.length > 0) process.exit(1)

  const next = buildFiniteFlowBaseline(existing, inventory)
  const growth = computeFiniteFlowNonGrowth(cli.update ? next : existing, baseBaseline)
  printFlows('NON-GROWTH FAIL', growth)
  if (growth.length > 0) process.exit(1)

  if (cli.update) {
    writeFileSync(baselinePath, `${JSON.stringify(next, null, 2)}\n`)
    console.log(
      `[finite-flow-ratchet] baseline updated · flows=${next.total}/${next.fileCount} files`
    )
    return
  }

  const exact = computeExactFiniteFlowGate(inventory, existing)
  printFlows('NEW or changed finite flow', exact.newFlows)
  printFlows('STALE finite-flow baseline entry', exact.staleFlows)
  if (exact.newFlows.length > 0 || exact.staleFlows.length > 0) {
    console.error(
      '\n[finite-flow-ratchet] Migrate the raw coercion or remove stale entries; ' +
        'baseline fingerprints cannot be added, increased, or replaced relative to the PR base.'
    )
    process.exit(1)
  }

  console.log(
    `[finite-flow-ratchet] PASS · flows=${existing.total}/${existing.fileCount} files · base=${baseCommit}`
  )
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main()
