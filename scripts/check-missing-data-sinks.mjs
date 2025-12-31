#!/usr/bin/env node
// @ts-check
/** #1124: discovery is output, never the source of expected receipts. */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import {
  discoverSinks,
  receiptRows,
  validateSinks,
  SOURCE_PATTERN,
  KNOWN_LIMITATIONS,
} from './lib/missing-data-sinks.mjs'
import { validateScheduleSources } from './lib/missing-data-schedule-sources.mjs'

export const RECEIPT_PATH = 'config/missing-data-sink-receipts.json'
function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
  })
}
export function resolveBase(root, env = process.env) {
  if (env.GITHUB_ACTIONS === 'true') {
    const pinned = env.RAW_NUMBER_RATCHET_BASE_REF
    if (!/^[a-f0-9]{40}$/u.test(pinned || '') || pinned !== env.FINITE_FLOW_RATCHET_BASE_REF)
      throw new Error('CI requires matching immutable base pins from the existing static step')
    const resolved = git(root, ['rev-parse', '--verify', `${pinned}^{commit}`]).trim()
    git(root, ['merge-base', '--is-ancestor', resolved, 'HEAD'])
    return resolved
  }
  // Local comparison derives the branch point. No HEAD^ or caller-selected ref.

  const ref = 'refs/remotes/origin/main'
  const target = git(root, ['rev-parse', '--verify', `${ref}^{commit}`]).trim()
  return git(root, ['merge-base', 'HEAD', target]).trim()
}
export function readBaseSources(root, base) {
  const files = git(root, ['ls-tree', '-r', '--name-only', '-z', base, '--', 'src'])
    .split('\0')
    .filter((f) => SOURCE_PATTERN.test(f))
  const result = spawnSync('git', ['cat-file', '--batch'], {
    cwd: root,
    input: files.map((file) => `${base}:${file}\n`).join(''),
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0 || result.error)
    throw new Error('cannot read trusted base source objects')
  const sources = new Map()
  let offset = 0
  for (const file of files) {
    const end = result.stdout.indexOf(10, offset)
    const header = result.stdout.subarray(offset, end).toString('utf8')
    const match = /^[a-f0-9]+ blob (\d+)$/u.exec(header)
    if (!match) throw new Error(`invalid trusted blob: ${file}`)
    const size = Number(match[1])
    sources.set(file, result.stdout.subarray(end + 1, end + 1 + size).toString('utf8'))
    offset = end + size + 2
  }
  return sources
}
export function readWorkingSources(root) {
  const sources = new Map()
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = path.posix.join(dir, entry.name)
      if (entry.isSymbolicLink()) throw new Error(`unresolved symlink source: ${file}`)
      if (entry.isDirectory()) walk(file)
      else if (SOURCE_PATTERN.test(file))
        sources.set(file, fs.readFileSync(path.join(root, file), 'utf8'))
    }
  }
  walk('src')
  const inventory = git(root, [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '-z',
    '--',
    'src',
  ])
    .split('\0')
    .filter((f) => SOURCE_PATTERN.test(f))
  for (const file of new Set(inventory))
    if (!sources.has(file) && fs.existsSync(path.join(root, file)))
      throw new Error(`inventory omitted source: ${file}`)
  return sources
}
function readBaseReceipts(root, base) {
  const family = git(root, ['ls-tree', '-r', '--name-only', base, '--', 'config'])
    .split('\n')
    .filter((file) => /^config\/missing-data-sink-receipts[^/]*\.json$/u.test(file))
  if (family.length && (family.length !== 1 || family[0] !== RECEIPT_PATH))
    throw new Error(
      'RECEIPT_LOCATION: base receipt family differs from canonical path; no bootstrap fallback'
    )
  if (!family.length) return null
  return JSON.parse(git(root, ['show', `${base}:${RECEIPT_PATH}`]))
}

/** Base controls are source policy. Changing them needs a future reviewed migration.
 * This catches coordinated catalog/field/token/receipt-location edits, not just copy.
 * As with every source gate, replacement of this validator itself requires code review.
 */
export function checkPolicy(root, base) {
  const controls = git(root, ['ls-tree', '-r', '--name-only', base, '--', 'scripts', 'src/lib'])
    .split('\n')
    .filter(
      (file) =>
        file === 'scripts/check-missing-data-sinks.mjs' ||
        /^scripts\/lib\/missing-data-[^/]+\.mjs$/u.test(file) ||
        file === 'src/lib/missingDataCopy.js'
    )
  return controls.flatMap((file) => {
    const current = path.join(root, file)
    return fs.existsSync(current) &&
      git(root, ['show', `${base}:${file}`]) === fs.readFileSync(current, 'utf8')
      ? []
      : [
          {
            code: 'POLICY_REVIEW_REQUIRED',
            detail: `${file}: policy bytes changed; reviewed migration not available in PR-1a`,
          },
        ]
  })
}
export function check(root = process.cwd(), { calibration = false } = {}) {
  const base = resolveBase(root)
  const manifest = discoverSinks(readWorkingSources(root), { requireCatalog: true })
  const previous = readBaseReceipts(root, base)
  // First introduction compares with immutable BASE SOURCE, not this run's discovery.
  // The candidate still needs independent review; re-running proposal never approves it.
  const trustedRows = previous
    ? previous.sinks
    : receiptRows(discoverSinks(readBaseSources(root, base), { requireCatalog: true }))
  // No approved state exists in PR-1a. Optional packets are diagnostic proposals.
  // With no packet, compare against immutable base debt; never current discovery.
  const candidateFile = path.join(root, RECEIPT_PATH)
  const candidate = fs.existsSync(candidateFile)
    ? JSON.parse(fs.readFileSync(candidateFile, 'utf8'))
    : { version: 1, baseCommit: base, sinks: trustedRows }
  const issues = validateSinks(manifest, candidate.sinks, trustedRows, { calibration })
  issues.push(...checkPolicy(root, base))
  const packetKeys = new Set([
    'version',
    'baseCommit',
    'sinks',
    'status',
    'approvalSupported',
    'unresolvedCount',
    'review',
  ])
  for (const key of Object.keys(candidate))
    if (!packetKeys.has(key))
      issues.push({ code: 'PACKET_SCHEMA', detail: `unknown packet field: ${key}` })
  if (Object.hasOwn(candidate, 'review'))
    issues.push({
      code: 'APPROVAL_UNSUPPORTED',
      detail:
        'PR-1a accepts no review or approval state; proposals are not exemptions approved for strict CI',
    })
  if (candidate.version !== 1 || (!previous && candidate.baseCommit !== base))
    issues.push({
      code: 'CANDIDATE_BASE_MISMATCH',
      detail: 'proposal must bind the immutable bootstrap base',
    })
  issues.push(...validateScheduleSources(root))
  return {
    base,
    status: 'NOT GATING',
    approvalSupported: false,
    knownLimitations: KNOWN_LIMITATIONS,
    mode: calibration ? 'calibration-no-exemptions' : 'debt-report',
    files: manifest.files.length,
    rawSinks: manifest.sinks.length,
    unresolved: manifest.issues.length,
    receipts: candidate.sinks.length,
    issues,
    manifest,
  }
}
export function main(argv = process.argv.slice(2)) {
  const allowed = new Set(['--json', '--calibration', '--propose-bootstrap'])
  if (argv.some((arg) => !allowed.has(arg)))
    throw new Error(
      'unknown argument; there is deliberately no --update/--manifest/--base override'
    )
  const root = process.cwd()
  if (argv.includes('--propose-bootstrap')) {
    const base = resolveBase(root)
    const manifest = discoverSinks(readBaseSources(root, base), { requireCatalog: true })
    console.log(
      JSON.stringify(
        {
          version: 1,
          baseCommit: base,
          status: 'NOT GATING',
          approvalSupported: false,
          sinks: receiptRows(manifest),
          unresolvedCount: manifest.issues.length,
        },
        null,
        2
      )
    )
    return 0
  }
  const result = check(root, { calibration: argv.includes('--calibration') })
  if (argv.includes('--json')) console.log(JSON.stringify(result, null, 2))
  else {
    console.log(
      `[missing-data-sinks] NOT GATING ${result.mode}: ${result.files} files / ${result.rawSinks} raw / ${result.unresolved} unresolved / base ${result.base}`
    )
    console.log('[missing-data-sinks] 已知漏抓與限制（PR-1b follow-up）：')
    for (const limitation of result.knownLimitations)
      console.log(`  ${limitation.id}: ${limitation.detail}`)
    for (const issue of result.issues.slice(0, 25)) console.error(`${issue.code}: ${issue.detail}`)
    console.log(
      `[missing-data-sinks] ${result.issues.length ? 'FAIL' : 'PASS'}; NOT GATING, diagnostic comparison only; no approval supported`
    )
  }
  return result.issues.length ? 1 : 0
}
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
