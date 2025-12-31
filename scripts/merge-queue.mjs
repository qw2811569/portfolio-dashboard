#!/usr/bin/env node
// @ts-check
/**
 * Serial merge queue: rebase → hash-only derived refresh/fold → wait for green → merge.
 *
 * Why this exists (2026-08-08):
 *   CI here runs on a single self-hosted lane, and `merge-pr.mjs` refuses any
 *   head that does not contain the current `origin/<base>` (correctly — a green
 *   that never saw the current base is not a green). Together those mean N open
 *   PRs need N sequential rounds of rebase → ~22min CI → merge, and every merge
 *   invalidates the rest.
 *
 *   On 2026-08-08 that loop was hand-driven roughly a dozen times to land ten
 *   PRs. The output is fully determined by the input and it will be run again,
 *   so it belongs in a runner rather than in an operator's head.
 *
 * What this does NOT do: re-implement any of the merge safety. The exact-head
 * binding, base-ancestor check and required-check policy all stay in
 * `merge-pr.mjs`; this only sequences it and prepares each branch. If you find
 * yourself copying a check out of merge-pr.mjs into here, stop — that is how
 * two divergent gates get born.
 *
 * Before any PR is touched, the tool identity gate (retro 2026-10-01): the queue
 * file that is running and the merge-pr.mjs it will spawn must be byte-identical
 * to origin/main's. On 2026-09-30 the queue was run from a checkout 38 commits
 * behind, without #1194's stale-base retry, and stopped four times on a race the
 * current version absorbs. A checkout from BEFORE this gate cannot check itself,
 * so run the queue from a worktree fast-forwarded to origin/main.
 * merge-pr.mjs is resolved from this file's own checkout, never from the PR
 * worktree it runs in: a relative path there would let the PR under merge supply
 * the gate that judges it.
 *
 * Pre-merge gates applied per PR, before any push:
 *   1. The branch is checked out in AT MOST ONE worktree. On 2026-08-08 a rebase
 *      worker and an interactive session held the same branch in two worktrees;
 *      the rebase in one silently reset the other and swept its untracked
 *      scratch directory. git normally forbids this, so hitting it means someone
 *      worked around it.
 *   2. The worktree has no tracked modifications. A rebase over local edits is
 *      how work disappears.
 *   3. Fresh main-health gates on one immutable SHA, before rebase and before push.
 *   4. Live main still equals that SHA immediately before push; otherwise STOP.
 *
 * Usage:
 *   node scripts/merge-queue.mjs --pr 964 --pr 966 --pr 967
 *   node scripts/merge-queue.mjs --pr 14 --require test
 *   --repo may identify this P1 repository only; foreign worktrees are refused.
 *   node scripts/merge-queue.mjs --pr 964 --dry-run
 *   node scripts/merge-queue.mjs --pr 964 --receipt-file /path/queue.ndjson
 *   node scripts/merge-queue.mjs --pr 964 --wait 90   (minutes merge-pr waits for CI; default: merge-pr's own)
 *
 * Exit 3 = a fresh replacement PR awaits its own review/CI; the ordered sequence pauses.
 * Exit 0 = every PR merged. 1 = stopped at the first failure (the queue does not
 * skip ahead; a later PR may depend on an earlier one landing).
 *
 * Tests: tests/scripts/merge-queue.test.mjs and tests/scripts/check-main-health.test.mjs
 */

import { checkMainHealth } from './check-main-health.mjs'
import { acquireMergeSafety, saveState } from './lib/main-ci-safety.mjs'
import { parseStrictJson } from './lib/strict-json-projection.mjs'
import { optimisticPolicyEnabled } from './lib/optimistic-merge-policy.mjs'
import { LaneStore, LaneRefusal, laneHash, legacyAckPending } from './lib/global-path-lane.mjs'
import { parseAuthorizedScope } from './check-pr-scope.mjs'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  appendFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { argv, exit } from 'node:process'
import { fileURLToPath } from 'node:url'

const GH = process.env.GH_BIN || '/opt/homebrew/bin/gh'
const GIT = process.env.GIT_BIN || 'git'
const NODE = process.env.NODE_BIN || process.execPath
/** The checkout this file runs from (not the PR worktree merge-pr runs in). */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const MERGE_PR = resolve(REPO_ROOT, process.env.MERGE_PR_SCRIPT || 'scripts/merge-pr.mjs')
// 15min slot wait + two 3min candidate commands + 1min cleanup reserve.
export const REFRESH_TIMEOUT_MS = 22 * 60 * 1000
const MAX_STALE_RETRIES = 1
// One fresh-worktree retry tolerates transient contention without hiding a hang.
// Release the health slot, then give competing work five seconds to progress.
export const MAIN_HEALTH_MAX_RETRIES = 1
export const MAIN_HEALTH_RETRY_DELAY_MS = 5_000
const TOOL_BASE = 'main'
/** [file that actually executes, its path on origin/main] */
export const TOOL_FILES = [
  [fileURLToPath(import.meta.url), 'scripts/merge-queue.mjs'],
  [MERGE_PR, 'scripts/merge-pr.mjs'],
  [
    resolve(REPO_ROOT, 'scripts/lib/optimistic-merge-policy.mjs'),
    'scripts/lib/optimistic-merge-policy.mjs',
  ],
  [
    resolve(REPO_ROOT, 'config/optimistic-merge-policy.json'),
    'config/optimistic-merge-policy.json',
  ],
  [resolve(REPO_ROOT, 'scripts/merge-batch.mjs'), 'scripts/merge-batch.mjs'],
  [resolve(REPO_ROOT, 'scripts/lib/main-ci-safety.mjs'), 'scripts/lib/main-ci-safety.mjs'],
  [
    resolve(REPO_ROOT, 'scripts/lib/main-ci-lock-holder.mjs'),
    'scripts/lib/main-ci-lock-holder.mjs',
  ],
  [resolve(REPO_ROOT, 'scripts/lib/merge-batch-state.mjs'), 'scripts/lib/merge-batch-state.mjs'],
  [resolve(REPO_ROOT, 'scripts/main-ci-safety.mjs'), 'scripts/main-ci-safety.mjs'],
  [resolve(REPO_ROOT, 'scripts/with-static-slot.sh'), 'scripts/with-static-slot.sh'],
  [
    resolve(REPO_ROOT, 'scripts/refresh-raw-number-hashes.py'),
    'scripts/refresh-raw-number-hashes.py',
  ],
  [resolve(REPO_ROOT, 'scripts/check-main-health.mjs'), 'scripts/check-main-health.mjs'],
  ...[
    'scripts/lib/global-path-lane.mjs',
    'scripts/lib/merge-equivalence.mjs',
    'scripts/lib/global-path-lane-driver.mjs',
    'scripts/global-path-lane.mjs',
  ].map((p) => [resolve(REPO_ROOT, p), p]),
  [resolve(REPO_ROOT, 'scripts/lib/merge-reverify.mjs'), 'scripts/lib/merge-reverify.mjs'],
  [resolve(REPO_ROOT, 'scripts/pr-create.mjs'), 'scripts/pr-create.mjs'],
  [resolve(REPO_ROOT, 'scripts/check-pr-scope.mjs'), 'scripts/check-pr-scope.mjs'],
  [resolve(REPO_ROOT, 'scripts/lib/gh-projected.mjs'), 'scripts/lib/gh-projected.mjs'],
  [resolve(REPO_ROOT, 'scripts/lib/gh-read-errors.mjs'), 'scripts/lib/gh-read-errors.mjs'],
  [
    resolve(REPO_ROOT, 'scripts/lib/strict-json-projection.mjs'),
    'scripts/lib/strict-json-projection.mjs',
  ],
  [resolve(REPO_ROOT, 'config/ci-verify-local-steps.json'), 'config/ci-verify-local-steps.json'],
  [resolve(REPO_ROOT, '.github/workflows/ci.yml'), '.github/workflows/ci.yml'],
]

/** @param {string} bin @param {string[]} args @param {string} [cwd] @param {{timeout?: number, raw?: boolean, input?: string, env?: NodeJS.ProcessEnv, maxBuffer?: number}} [options] */
export function run(bin, args, cwd, options = {}) {
  const { raw = false, ...spawnOptions } = options
  const r = spawnSync(bin, args, { encoding: 'utf8', cwd, ...spawnOptions, killSignal: 'SIGTERM' })
  return {
    status: r.error ? 1 : (r.status ?? 1),
    out: raw ? r.stdout || '' : (r.stdout || '').trim(),
    err: [
      r.error?.code === 'ETIMEDOUT'
        ? `step timed out after ${options.timeout}ms: ${bin} ${args.join(' ')}`
        : r.error?.message,
      r.stderr,
    ]
      .filter(Boolean)
      .join('\n')
      .trim(),
  }
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** @param {string} root @param {string} spec @returns {Buffer | null} exact blob bytes */
function gitBlob(root, spec) {
  const r = spawnSync(GIT, ['show', spec], { cwd: root })
  return r.status === 0 ? r.stdout : null
}

/**
 * The bytes that will execute, compared with origin/main's — the working-tree file,
 * not HEAD:path, so an uncommitted edit counts. Fetches first so "main" is current.
 */
export function toolIdentity(deps = {}) {
  const root = deps.root || REPO_ROOT
  if (!deps.files) {
    try {
      if (realpathSync(MERGE_PR) !== realpathSync(resolve(REPO_ROOT, 'scripts/merge-pr.mjs')))
        return {
          ok: false,
          reason: 'MERGE_PR_SCRIPT must select this checkout canonical merge-pr.mjs',
        }
    } catch {
      return { ok: false, reason: 'cannot resolve canonical merge-pr.mjs' }
    }
  }
  const runner = deps.run || run
  const readFile = deps.readFile || readFileSync
  const blob = deps.gitBlob || gitBlob
  const files = deps.files || TOOL_FILES
  const fetch = runner(GIT, ['fetch', 'origin', TOOL_BASE], root)
  if (fetch.status !== 0) {
    return { ok: false, reason: `could not fetch origin/${TOOL_BASE}: ${fetch.err || fetch.out}` }
  }
  const drift = []
  for (const [executed, onMain] of files) {
    let local
    try {
      local = sha256(readFile(executed))
    } catch {
      drift.push(`${onMain} (cannot read ${executed})`)
      continue
    }
    const main = blob(root, `origin/${TOOL_BASE}:${onMain}`)
    if (!main) drift.push(`${onMain} (missing on origin/${TOOL_BASE})`)
    else if (sha256(main) !== local) drift.push(`${onMain} (${executed} differs)`)
  }
  if (drift.length === 0) return { ok: true }
  const head = runner(GIT, ['rev-parse', '--short', 'HEAD'], root)
  const tip = runner(GIT, ['rev-parse', '--short', `origin/${TOOL_BASE}`], root)
  return {
    ok: false,
    reason:
      `the queue tooling that would run is not origin/${TOOL_BASE}'s:\n    ${drift.join('\n    ')}\n` +
      `  checkout ${root} at ${head.out || '?'}; origin/${TOOL_BASE} is ${tip.out || '?'}.\n` +
      `  Run the queue from a worktree fast-forwarded to origin/${TOOL_BASE}. Only --dry-run proceeds.`,
  }
}

/** Every worktree path that currently has `branch` checked out. */
export function worktreesHolding(branch, runner = run) {
  const r = runner(GIT, ['worktree', 'list', '--porcelain'])
  if (r.status !== 0) return []
  /** @type {string[]} */
  const holders = []
  let current = ''
  for (const line of r.out.split('\n')) {
    if (line.startsWith('worktree ')) current = line.slice('worktree '.length).trim()
    else if (line.startsWith('branch ')) {
      const b = line
        .slice('branch '.length)
        .trim()
        .replace(/^refs\/heads\//, '')
      if (b === branch && current) holders.push(current)
    }
  }
  return holders
}

/** Tracked modifications only — untracked scratch is not a reason to refuse. */
export function trackedDirtyCount(cwd, runner = run) {
  const r = runner(GIT, ['status', '--porcelain'], cwd)
  if (r.status !== 0) return -1
  return r.out.split('\n').filter((l) => l.trim() && !l.startsWith('??')).length
}

export function parseArgs(args) {
  /** @type {string[]} */
  const prs = []
  /** @type {string[]} */
  const requires = []
  let repo = ''
  let dryRun = false
  let receiptFile = ''
  let waitMinutes = 0
  let ackLaneReceipt = ''
  let deadline
  let laneGeneration
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--pr') {
      const v = args[++i]
      if (!v || !/^\d+$/.test(v)) throw new Error(`--pr needs a number, got ${v || 'nothing'}`)
      prs.push(v)
    } else if (args[i] === '--repo') {
      repo = args[++i] || ''
      if (!/^[^/]+\/[^/]+$/.test(repo))
        throw new Error(`--repo needs owner/name, got ${repo || 'nothing'}`)
    } else if (args[i] === '--require') {
      const v = args[++i]
      if (!v) throw new Error('--require needs a check name')
      requires.push(v)
    } else if (args[i] === '--dry-run') {
      dryRun = true
    } else if (args[i] === '--receipt-file') {
      receiptFile = args[++i] || ''
      if (!receiptFile) throw new Error('--receipt-file needs a path')
    } else if (args[i] === '--ack-lane-receipt') {
      ackLaneReceipt = args[++i] || ''
      if (!/^[a-f0-9]{64}$/.test(ackLaneReceipt))
        throw new Error('--ack-lane-receipt requires full SHA256')
    } else if (args[i] === '--lane-generation') {
      const value = args[++i]
      if (laneGeneration !== undefined || !/^[A-Za-z0-9_-]{1,128}$/.test(value || ''))
        throw new Error('--lane-generation requires one generation identity')
      laneGeneration = value
    } else if (args[i] === '--deadline') {
      const value = args[++i]
      if (
        deadline !== undefined ||
        !/^\d+$/.test(value || '') ||
        !Number.isSafeInteger(Number(value)) ||
        Number(value) <= 0
      )
        throw new Error('--deadline needs one absolute epoch-millisecond value')
      deadline = Number(value)
    } else if (args[i] === '--wait') {
      // merge-pr's default budget can be shorter than one CI run; the queue has to be able to pass a
      // longer one instead of stopping with the PR green a few minutes later.
      const v = args[++i]
      // a safe integer, checked HERE: an overflowing value would pass a digits-only check and be refused by
      // merge-pr only after this queue had already rebased and pushed the PR
      if (!v || !/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)) || Number(v) <= 0)
        throw new Error(`--wait needs whole minutes > 0, got ${v || 'nothing'}`)
      waitMinutes = Number(v)
    } else {
      throw new Error(`unknown argument ${args[i]}`)
    }
  }
  if (!prs.length)
    throw new Error(
      'usage: node scripts/merge-queue.mjs --pr <n> [--pr <n>...] [--repo owner/name] [--require <check>]... [--wait <minutes>] [--receipt-file path] [--dry-run]'
    )
  if (laneGeneration && (prs.length !== 1 || ackLaneReceipt || dryRun))
    throw new Error('--lane-generation requires one PR and cannot acknowledge or prepare')
  // Same PR twice would rebase-and-wait a second time on an already merged head.
  const dup = prs.find((p, i) => prs.indexOf(p) !== i)
  if (dup) throw new Error(`--pr ${dup} listed more than once`)
  return {
    prs,
    repo,
    requires,
    dryRun,
    receiptFile,
    waitMinutes,
    ...(deadline === undefined ? {} : { deadline }),
    ...(laneGeneration === undefined ? {} : { laneGeneration }),
    ...(ackLaneReceipt ? { ackLaneReceipt } : {}),
  }
}

/** @returns {{ok: true, branch: string, base: string, worktree: string} | {ok: false, reason: string}} */
export function preflight(pr, repo, deps = {}) {
  const runner = deps.run || run
  const holders = deps.worktreesHolding || worktreesHolding
  const dirty = deps.trackedDirtyCount || trackedDirtyCount

  const repoArgs = repo ? ['--repo', repo] : []
  const view = runner(GH, [
    'pr',
    'view',
    pr,
    ...repoArgs,
    '--json',
    'headRefName,baseRefName,state',
  ])
  if (view.status !== 0) return { ok: false, reason: `gh pr view failed: ${view.err || view.out}` }
  let meta
  try {
    meta = JSON.parse(view.out)
  } catch {
    return { ok: false, reason: `could not parse gh pr view output for #${pr}` }
  }
  if (meta.state !== 'OPEN') return { ok: false, reason: `PR #${pr} is ${meta.state}, not OPEN` }

  const held = holders(meta.headRefName, runner)
  if (held.length === 0) {
    return {
      ok: false,
      reason: `no worktree has ${meta.headRefName} checked out; check it out first`,
    }
  }
  if (held.length > 1) {
    return {
      ok: false,
      reason:
        `${meta.headRefName} is checked out in ${held.length} worktrees:\n    ${held.join('\n    ')}\n` +
        `  Rebasing one silently resets the others and sweeps their untracked files. ` +
        `Remove the extra worktree(s) before queueing this PR.`,
    }
  }
  const n = dirty(held[0], runner)
  if (n !== 0) {
    return {
      ok: false,
      reason:
        n < 0
          ? `could not read git status in ${held[0]}`
          : `${held[0]} has ${n} tracked modification(s); rebasing over them loses work`,
    }
  }
  return { ok: true, branch: meta.headRefName, base: meta.baseRefName, worktree: held[0] }
}

function log(msg) {
  console.log(`[merge-queue] ${msg}`)
}

// Only merge-pr's explicit ancestor refusal is retryable. A different refusal can
// contain the same words in diagnostic detail, so anchor both the refusal and reason.
export function isStaleBaseRefusal(result) {
  return (
    result.status === 1 &&
    /^\[merge-pr\] REFUSED #\d+ .*\n  ✗ origin\/[^\n]+ is NOT an ancestor of [0-9a-f]{8}\b/m.test(
      result.err
    )
  )
}

export function unchangedRangeDiff(output) {
  const lines = output.split('\n').filter(Boolean)
  return (
    lines.length > 0 &&
    lines.every((line) => /^\s*\d+:\s+[0-9a-f]+\s+=\s+\d+:\s+[0-9a-f]+\s+/.test(line))
  )
}

/**
 * Prove the original net change on a pinned new base before sourceHash refresh.
 * Only '=' and independently base-contained '<' rows are eligible. All Git writes
 * are objects/index in a disposable bare repository, never refs or the PR index.
 */
export function verifyRebasedRange(cwd, ids, runner = run) {
  const commands = []
  const evidence = { ...ids, commands, dropped: [] }
  let scratch
  let rangeDiff = ''
  try {
    if (!Object.values(ids).every((id) => /^[0-9a-f]{40}$/.test(id)))
      throw new Error('unresolved commit identity')
    scratch = mkdtempSync(join(tmpdir(), 'queue-range-proof-'))
    // No inherited Git config, attributes, replace refs, or caller index. The
    // original object store is read through alternates; new objects stay here.
    const env = {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_ATTR_NOSYSTEM: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
    }
    const invoke = (args, dir, extra = {}) => {
      const r = runner(GIT, args, dir, {
        raw: true,
        timeout: 60000,
        maxBuffer: 20 * 1024 * 1024,
        env,
        ...extra,
      })
      commands.push({
        args,
        status: r.status,
        stdoutSha256: sha256(r.out),
        stderrSha256: sha256(r.err),
      })
      if (r.status !== 0) {
        // Global options can precede the subcommand, and merge-tree reports
        // conflicts on stdout even when stderr is empty. Keep both bounded.
        const excerpt = (text) =>
          text ? text.slice(0, 2048) + (text.length > 2048 ? ' [truncated]' : '') : '(empty)'
        throw new Error(
          `git ${args.map((arg) => JSON.stringify(arg)).join(' ')} failed (${r.status}); ` +
            `stderr: ${excerpt(r.err)}; stdout: ${excerpt(r.out)}`
        )
      }
      return r.out
    }
    evidence.gitVersion = invoke(['--version'], cwd).trim()
    const objects = invoke(
      ['rev-parse', '--path-format=absolute', '--git-path', 'objects'],
      cwd
    ).trim()
    if (!objects.startsWith('/') || /[\n\r:]/.test(objects))
      throw new Error('ambiguous object directory')
    const bare = join(scratch, 'proof.git')
    invoke(['init', '--bare', '--template=', bare], scratch)
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES = objects
    env.GIT_INDEX_FILE = join(scratch, 'index')
    const git = (args, extra = {}) =>
      invoke(
        [
          '--git-dir',
          bare,
          '-c',
          'core.attributesFile=/dev/null',
          '-c',
          'merge.renormalize=false',
          ...args,
        ],
        scratch,
        extra
      )
    for (const id of Object.values(ids)) {
      if (git(['rev-parse', '--verify', `${id}^{commit}`]).trim() !== id)
        throw new Error('commit identity mismatch')
    }
    const { oldBase, oldHead, newBase, newHead } = ids
    if (git(['merge-base', '--all', oldHead, newBase]).trim() !== oldBase)
      throw new Error('ambiguous or changed merge base')
    git(['merge-base', '--is-ancestor', newBase, newHead])
    // Unknown attributes may select custom/binary/union merges or normalization.
    // Support only inert text/whitespace declarations; reject rather than guess.
    for (const id of new Set(Object.values(ids))) {
      const entries = git(['ls-tree', '-r', '-z', id]).split('\0').filter(Boolean)
      for (const entry of entries) {
        const path = entry.slice(entry.indexOf('\t') + 1)
        if (!/(^|\/)\.gitattributes$/.test(path)) continue
        if (!entry.startsWith('100644 blob ')) throw new Error('special attributes file')
        const attrs = git(['show', `${id}:${path}`])
        if (
          attrs.split('\n').some((line) => {
            const text = line.trim()
            return (
              text &&
              !text.startsWith('#') &&
              !/^\S+(?:\s+(?:[-!]?text|[-!]?whitespace|eol=(?:lf|crlf)))+$/.test(text)
            )
          })
        )
          throw new Error(`unsupported merge attributes: ${path}`)
      }
    }
    rangeDiff = git([
      'range-diff',
      '--no-color',
      '--no-dual-color',
      '--no-abbrev',
      '--no-patch',
      `${oldBase}..${oldHead}`,
      `${newBase}..${newHead}`,
    ])
    const commits = (base, head) =>
      // Match range-diff's log order; merge-only content is checked by projection.
      git(['rev-list', '--reverse', '--no-merges', '--date-order', `${base}..${head}`])
        .trim()
        .split('\n')
        .filter(Boolean)
    const before = commits(oldBase, oldHead)
    const after = commits(newBase, newHead)
    const seenOld = new Set()
    const seenNew = new Set()
    const dropped = []
    const rows = rangeDiff.trim().split('\n')
    for (const row of rows) {
      const match = row.match(
        /^\s*(\d+):\s+([0-9a-f]{40})\s+(=|<)\s+(?:(\d+):\s+([0-9a-f]{40})|-:\s+-+)\s+.+$/
      )
      if (!match) throw new Error('range-diff changed, empty, or malformed')
      const [, oldIndex, oldId, kind, newIndex, newId] = match
      if (before[Number(oldIndex) - 1] !== oldId || seenOld.has(oldId))
        throw new Error('incomplete or duplicate old range')
      seenOld.add(oldId)
      if (kind === '=') {
        if (!newId || after[Number(newIndex) - 1] !== newId || seenNew.has(newId))
          throw new Error('incomplete or duplicate new range')
        seenNew.add(newId)
      } else {
        if (newId) throw new Error('malformed dropped row')
        dropped.push(oldId)
      }
    }
    if (seenOld.size !== before.length || seenNew.size !== after.length)
      throw new Error('truncated range-diff')
    const baseTree = git(['rev-parse', `${newBase}^{tree}`]).trim()
    for (const commit of dropped) {
      const parents = git(['rev-list', '--parents', '-n', '1', commit]).trim().split(' ')
      if (parents.length !== 2) throw new Error(`dropped commit is not single-parent: ${commit}`)
      const parent = parents[1]
      const raw = git(['diff', '--raw', '-z', '--no-abbrev', '--no-renames', parent, commit]).split(
        '\0'
      )
      raw.pop()
      if (!raw.length || raw.length % 2)
        throw new Error(`empty or malformed dropped change: ${commit}`)
      for (let i = 0; i < raw.length; i += 2) {
        const m = raw[i].match(/^:(100644|100755) (100644|100755) ([0-9a-f]{40}) ([0-9a-f]{40}) M$/)
        if (!m || m[1] !== m[2]) throw new Error(`special dropped change: ${commit}`)
        // Numstat samples only a prefix. Inspect complete exact blobs too;
        // reject NUL anywhere and conservative UTF-8 replacement characters.
        for (const blob of [m[3], m[4]]) {
          const text = git(['cat-file', 'blob', blob])
          if (text.includes('\0') || text.includes('\ufffd'))
            throw new Error(`non-text dropped blob: ${commit}`)
        }
      }
      const stats = git(['diff', '--numstat', '-z', '--no-renames', parent, commit])
        .split('\0')
        .filter(Boolean)
      if (stats.length !== raw.length / 2 || stats.some((s) => !/^\d+\t\d+\t/.test(s)))
        throw new Error(`binary dropped change: ${commit}`)
      const patch = git([
        'diff',
        '--binary',
        '--full-index',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        parent,
        commit,
      ])
      // Each patch starts at exactly the same base, independent of other drops.
      git(['read-tree', newBase])
      git(['apply', '--cached', '--reverse', '--check', '--whitespace=nowarn', '-'], {
        input: patch,
      })
      git(['apply', '--cached', '--reverse', '--whitespace=nowarn', '-'], { input: patch })
      const reversedTree = git(['write-tree']).trim()
      git(['apply', '--cached', '--check', '--whitespace=nowarn', '-'], { input: patch })
      git(['apply', '--cached', '--whitespace=nowarn', '-'], { input: patch })
      const restoredTree = git(['write-tree']).trim()
      if (restoredTree !== baseTree)
        throw new Error(`dropped patch did not restore base: ${commit}`)
      evidence.dropped.push({
        commit,
        parent,
        patch,
        patchSha256: sha256(patch),
        reversedTree,
        restoredTree,
        reason:
          'exact patch reverse-applies independently to newBase and forward-restores its tree',
      })
    }
    const projectedTree = git([
      'merge-tree',
      '--write-tree',
      '--no-messages',
      `--merge-base=${oldBase}`,
      newBase,
      oldHead,
    ]).trim()
    const rebasedTree = git(['rev-parse', `${newHead}^{tree}`]).trim()
    if (!/^[0-9a-f]{40}$/.test(projectedTree) || projectedTree !== rebasedTree)
      throw new Error('net-change projection differs from rebased tree')
    const diffArgs = [
      'diff',
      '--binary',
      '--full-index',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      newBase,
    ]
    const projectedDiff = git([...diffArgs, projectedTree])
    const rebasedDiff = git([...diffArgs, newHead])
    if (projectedDiff !== rebasedDiff) throw new Error('projected net diff differs')
    Object.assign(evidence, {
      baseTree,
      projectedTree,
      rebasedTree,
      projectedDiffSha256: sha256(projectedDiff),
      rebasedDiffSha256: sha256(rebasedDiff),
      rangeDiffSha256: sha256(rangeDiff),
      mode: dropped.length ? 'base-contained-drops' : 'unchanged',
    })
    return { ok: true, rangeDiff, evidence }
  } catch (error) {
    return { ok: false, reason: `range-diff proof refused: ${error.message}`, rangeDiff, evidence }
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true })
  }
}

/** @param {string} branch @param {string} cwd @param {typeof run} runner */
function remoteHead(branch, cwd, runner) {
  const r = runner(GIT, ['ls-remote', 'origin', `refs/heads/${branch}`], cwd)
  if (r.status !== 0) return { ok: false, reason: `remote head lookup failed: ${r.err || r.out}` }
  const match = r.out.match(/^([0-9a-f]{40})\s+refs\/heads\/[^\s]+$/)
  if (!match) return { ok: false, reason: `remote branch ${branch} is missing or ambiguous` }
  return { ok: true, sha: match[1] }
}

/** Rebase only while the expected remote identity is still ours. */
function prepareAttempt(pre, expectedRemote, runner, healthCheck, root, verifyRange) {
  const cwd = pre.worktree
  const commonArgs = ['rev-parse', '--path-format=absolute', '--git-common-dir']
  const own = runner(GIT, commonArgs, root)
  const target = runner(GIT, commonArgs, cwd)
  if (own.status !== 0 || target.status !== 0 || !own.out || own.out !== target.out) {
    return {
      ok: false,
      reason: 'main-health only supports this P1 git repository; foreign or unreadable common-dir',
    }
  }
  const remote = remoteHead(pre.branch, cwd, runner)
  if (!remote.ok) return remote
  if (remote.sha !== expectedRemote) {
    return {
      ok: false,
      reason: `remote head moved: expected ${expectedRemote}, found ${remote.sha}`,
    }
  }
  const fetch = runner(GIT, ['fetch', 'origin', pre.base], cwd)
  if (fetch.status !== 0) return { ok: false, reason: `fetch failed: ${fetch.err || fetch.out}` }
  const old = runner(GIT, ['rev-parse', 'HEAD'], cwd)
  const base = runner(GIT, ['rev-parse', `origin/${pre.base}`], cwd)
  const fork = runner(GIT, ['merge-base', old.out, base.out], cwd)
  if ([old, base, fork].some((r) => r.status !== 0)) {
    return { ok: false, reason: 'could not resolve old head, new base, or merge base' }
  }
  if (pre.base !== 'main' || !/^[0-9a-f]{40}$/.test(base.out)) {
    return { ok: false, reason: 'main-health only supports a pinned main commit' }
  }
  log(`MAIN_HEALTH_PIN=${base.out}`)
  const health = healthCheck({ sha: base.out })
  if (!health.ok) return health
  const rebase = runner(GIT, ['rebase', base.out], cwd)
  // Keep the origin/<base> diagnostic spelling: the local driver matches this interface.
  if (rebase.status !== 0) {
    runner(GIT, ['rebase', '--abort'], cwd)
    return {
      ok: false,
      reason: `rebase onto origin/${pre.base} conflicted (aborted): ${rebase.err || rebase.out}`,
    }
  }
  let next = runner(GIT, ['rev-parse', 'HEAD'], cwd)
  if (next.status !== 0) return { ok: false, reason: `could not resolve rebased head: ${next.err}` }
  const proof = verifyRange(
    cwd,
    {
      oldBase: fork.out,
      oldHead: old.out,
      newBase: base.out,
      newHead: next.out,
    },
    runner
  )
  if (!proof.ok) return proof
  // Original patch identity is checked above. The trusted Python guard controls
  // hash-only acceptance; the isolated generator/checker still come from this PR.
  const rangeDiffHead = next.out
  const refresh = runner(
    'bash',
    [
      resolve(REPO_ROOT, 'scripts/with-static-slot.sh'),
      'python3',
      resolve(REPO_ROOT, 'scripts/refresh-raw-number-hashes.py'),
      base.out,
      '--fold',
      '--base-ref',
      `origin/${pre.base}`,
    ],
    cwd,
    { timeout: REFRESH_TIMEOUT_MS }
  )
  if (refresh.status !== 0) {
    return { ok: false, reason: `ratchet hash refresh refused: ${refresh.err || refresh.out}` }
  }
  let ratchetRefresh
  try {
    const line = refresh.out
      .split('\n')
      .filter((s) => s.startsWith('RATCHET_REFRESH_RECEIPT '))
      .at(-1)
    ratchetRefresh = JSON.parse(line?.slice('RATCHET_REFRESH_RECEIPT '.length) || '')
  } catch {
    return { ok: false, reason: 'ratchet refresh omitted its verified receipt' }
  }
  next = runner(GIT, ['rev-parse', 'HEAD'], cwd)
  if (
    next.status !== 0 ||
    ratchetRefresh.baseSha !== base.out ||
    ratchetRefresh.preFoldSha !== rangeDiffHead ||
    ratchetRefresh.postFoldSha !== next.out
  ) {
    return { ok: false, reason: 'ratchet refresh receipt identity does not match the final head' }
  }
  const folded = runner(GIT, ['diff', '--name-only', rangeDiffHead, 'HEAD'], cwd)
  const expectedPaths =
    next.out === rangeDiffHead ? [] : ['config/raw-number-ratchet-baseline.json']
  if (
    folded.status !== 0 ||
    JSON.stringify(folded.out.split('\n').filter(Boolean)) !== JSON.stringify(expectedPaths)
  ) {
    return {
      ok: false,
      reason: `ratchet refresh final diff refused: expected ${JSON.stringify(expectedPaths)}; ${folded.err || folded.out}`,
    }
  }
  // Recheck environment availability immediately before push; no PASS cache spans phases.
  // For fixed SHA these gates do not become RED as time passes; ls-remote detects main drift.
  const beforePush = healthCheck({ sha: base.out })
  if (!beforePush.ok) return beforePush
  const current = runner(GIT, ['ls-remote', 'origin', `refs/heads/${pre.base}`], cwd)
  if (current.status !== 0 || current.out.split(/\s+/)[0] !== base.out) {
    return { ok: false, reason: `main moved or unavailable after health check; pinned ${base.out}` }
  }
  const push = runner(
    GIT,
    ['push', `--force-with-lease=refs/heads/${pre.branch}:${expectedRemote}`, 'origin', pre.branch],
    cwd
  )
  if (push.status !== 0) {
    return {
      ok: false,
      reason: `push rejected (lease mismatch or remote error): ${push.err || push.out}`,
    }
  }
  const after = remoteHead(pre.branch, cwd, runner)
  if (!after.ok) return after
  if (after.sha !== next.out) {
    return {
      ok: false,
      reason: `remote head moved after push: expected ${next.out}, found ${after.sha}`,
    }
  }
  return {
    ok: true,
    oldSha: old.out,
    newSha: next.out,
    baseSha: base.out,
    remoteHead: after.sha,
    rangeDiff: proof.rangeDiff,
    rangeProof: proof.evidence,
    rangeDiffHead,
    ratchetRefresh,
  }
}

/**
 * Spawn merge-pr: this checkout's file (absolute), with the PR worktree as cwd so its git
 * checks read that branch. The JS that judges the PR never comes from the PR itself.
 * @param {string[]} args @param {string} cwd @param {string} [script]
 */
export function runMergePr(args, cwd, script = MERGE_PR, options = {}) {
  const r = spawnSync(NODE, [script, ...args], {
    encoding: 'utf8',
    cwd,
    maxBuffer: 20 * 1024 * 1024,
    ...(options.timeout ? { timeout: options.timeout } : {}),
  })
  return {
    status: r.status ?? 1,
    out: (r.stdout || '').trim(),
    err: (r.stderr || r.error?.message || '').trim(),
  }
}

export function readOverlapRefusal(path, expected) {
  if (!existsSync(path)) return null
  const value = parseStrictJson(readFileSync(path, 'utf8'), 'queue overlap refusal')
  const p = value.proof
  if (
    value.schema !== 'optimistic-overlap-refusal/v1' ||
    value.repo !== expected.repo ||
    value.pr !== Number(expected.pr) ||
    value.head !== expected.head ||
    value.base !== 'main' ||
    value.branch !== expected.branch ||
    !/^[0-9a-f]{40}$/.test(value.main) ||
    p?.ok !== false ||
    p.mode !== 'optimistic' ||
    p.head !== value.head ||
    p.main !== value.main ||
    !Array.isArray(p.overlap) ||
    !Array.isArray(p.global) ||
    !(p.overlap.length || p.global.length)
  )
    throw new Error('overlap refusal identity/proof mismatch; no replacement prepared')
  return value
}

export function runReverification(inputPath, runner = run, globalLane = false) {
  const child = runner(
    NODE,
    [resolve(REPO_ROOT, 'scripts/lib/merge-reverify.mjs'), '--input', inputPath],
    REPO_ROOT,
    { timeout: globalLane ? 60 * 60_000 : REFRESH_TIMEOUT_MS }
  )
  if (!child.out)
    return { status: 'unknown', reason: child.err || 'replacement child has no confirmed readback' }
  const value = parseStrictJson(child.out, 'replacement readback')
  if (value.status === 'pending' && child.status !== 3)
    throw new Error('replacement pending exit contract mismatch')
  if (value.status === 'yielded' && child.status !== 5)
    throw new Error('replacement yield exit contract mismatch')
  if (value.status !== 'pending' && child.status === 0)
    throw new Error('replacement child must never report merge success')
  return value
}

/** Follow one fresh exact candidate. Never recursively create a replacement. */
export const EXIT_LANE_OBSERVATION = 7
export function followLaneReplacement(context, deps) {
  const { replacement: r, input, opts, pre, reqArgs, repoArgs, deadline } = context
  const source = { pr: input.pr, head: input.head, bodyDigest: input.bodyDigest }
  const { laneStore, run: runner, merge, now, sleep } = deps
  const writeReceipt = (r) =>
    deps.writeReceipt({
      schema: 'global-lane-follow/v2',
      requestedPr: context.requestedPr ?? input.pr,
      sourceHead: input.head,
      candidateHead: context.replacement.newHead,
      generation: context.replacement.lane.generation,
      ...r,
    })
  const generation = r.lane.generation
  let poll = 0
  let lastPollKind = ''
  const pollReceipt = (detail) => {
    const receipt = {
      observedAt: new Date(now()).toISOString(),
      poll: ++poll,
      sourcePr: input.pr,
      sourceHead: input.head,
      candidatePr: r.replacementPr.number,
      candidateHead: r.newHead,
      main: input.main,
      ...detail,
    }
    // Structured fields only. Child stdout/stderr may contain untrusted or secret data.
    // Every poll is durable below; sample repeated stderr rows to keep long CI logs bounded.
    const kind = `${receipt.result}:${receipt.phase}:${receipt.status}`
    if (kind !== lastPollKind || receipt.poll % 10 === 0)
      console.error('[global-path-lane] poll ' + JSON.stringify(receipt))
    lastPollKind = kind
    writeReceipt(receipt)
  }
  const stop = (reason, human = false) => {
    try {
      if (laneStore.candidate(r.replacementPr.number, r.newHead)?.generation !== generation) {
        writeReceipt({
          pr: input.pr,
          result: 'lane-stopped',
          reason: 'generation changed; readback only',
        })
        return 6
      }
      const receipt = human
        ? laneStore.needsHuman(source, reason, generation)
        : laneStore.yield(source, reason, generation)
      writeReceipt({ pr: input.pr, result: human ? 'needs-human' : 'lane-yielded', ...receipt })
      return receipt.code
    } catch (error) {
      writeReceipt({
        pr: input.pr,
        result: 'lane-stopped',
        reason: `transition unconfirmed; readback only: ${error.message}`,
      })
      return 1
    }
  }
  const observedEnd = opts.waitMinutes ? deadline : Infinity
  const overallEnd = opts.deadline ?? Infinity
  const pause = (phase, phaseDeadline, reason) => {
    writeReceipt({
      schema: 'lane-observation-ended/v1',
      pr: input.pr,
      candidatePr: r.replacementPr.number,
      result: 'lane-observation-ended',
      phase,
      generation,
      phaseDeadline,
      deadline: opts.deadline ?? null,
      reason,
    })
    return EXIT_LANE_OBSERVATION
  }
  for (;;) {
    const candidate = laneStore.candidate(r.replacementPr.number, r.newHead)
    if (!candidate || candidate.generation !== generation || candidate.blocked) {
      writeReceipt({
        pr: input.pr,
        result: 'lane-stopped',
        reason: 'generation changed or unknown mutation; readback only',
      })
      return 1
    }
    const active = candidate.lane
    const history = candidate.history
    const phase = active ? 'active' : 'awaitingCi'
    const phaseDeadline = active?.expires ?? history.ciDeadline ?? history.expires
    if (active && phaseDeadline - now() <= 45_000)
      return stop('merge window readback deadline reached')
    if (!active && now() >= phaseDeadline) return stop('CI/publication deadline expired', true)
    if (!candidate.reservation && !active) return 6
    const end = Math.min(phaseDeadline, observedEnd, overallEnd)
    if (end - now() < 45_000) {
      if (!active && end === phaseDeadline) {
        sleep(Math.max(0, end - now()))
        continue
      }
      return pause(phase, phaseDeadline, 'caller observation budget ended')
    }
    if (!(deps.toolIdentity || toolIdentity)().ok) return stop('tool identity drift')
    const timeout = Math.min(90_000, end - now())
    const current = runner(GIT, ['ls-remote', 'origin', 'refs/heads/main'], pre.worktree, {
      timeout,
    })
    if (current.status !== 0) return pause(phase, phaseDeadline, 'main read unverified')
    if (current.out.split(/\s+/)[0] !== input.main)
      return stop('main drift while following replacement')
    for (const [pr, head, digest, cwd] of [
      [r.replacementPr.number, r.newHead, r.replacementBodyDigest, r.worktree],
      [input.pr, input.head, input.bodyDigest, pre.worktree],
    ]) {
      const read = runner(
        GH,
        [
          'pr',
          'view',
          String(pr),
          '--repo',
          input.repo,
          '--json',
          'headRefOid,body,state,baseRefName',
        ],
        cwd,
        { timeout }
      )
      if (read.status !== 0) return pause(phase, phaseDeadline, 'PR identity read unverified')
      const identity = parseStrictJson(read.out, 'lane follow identity')
      if (
        identity.headRefOid !== head ||
        laneHash(identity.body) !== digest ||
        identity.state !== 'OPEN' ||
        identity.baseRefName !== 'main'
      )
        return stop('source/replacement identity drift', true)
    }
    const args = [
      '--pr',
      String(r.replacementPr.number),
      ...repoArgs,
      ...reqArgs,
      '--expect-head',
      r.newHead,
      '--lane-generation',
      generation,
      '--deadline',
      String(Math.min(end, now() + 90_000)),
    ]
    if (!active) {
      const read = merge([...args, '--observe-ci-once'], r.worktree, {
        timeout: Math.min(timeout, end - now()),
      })
      let value
      try {
        value = parseStrictJson(read.out, 'CI-only observation')
      } catch {
        return pause(phase, phaseDeadline, 'CI observation read unverified')
      }
      if (
        value.status === 'unverified' &&
        value.repo === input.repo &&
        value.candidatePr === r.replacementPr.number &&
        value.candidateHead === r.newHead
      ) {
        pollReceipt({
          pr: input.pr,
          result: 'lane-ci-observation',
          generation,
          phase,
          phaseDeadline,
          deadline: opts.deadline ?? null,
          status: 'unverified',
          childStatus: read.status,
          reason: 'CI observation unverified',
        })
        sleep(Math.min(30_000, Math.max(0, end - now())))
        continue
      }
      if (
        value.schema !== 'merge-pr-ci-observation/v1' ||
        value.repo !== input.repo ||
        value.candidatePr !== r.replacementPr.number ||
        value.candidateHead !== r.newHead ||
        value.generation !== generation ||
        value.reservedMain !== input.main ||
        value.sourcePr !== input.pr ||
        value.sourceHead !== input.head ||
        value.sourceBodyDigest !== input.bodyDigest ||
        value.candidateBodyDigest !== r.replacementBodyDigest
      )
        return stop('CI observation identity changed', true)
      pollReceipt({
        pr: input.pr,
        result: 'lane-ci-observation',
        generation,
        phase,
        phaseDeadline,
        deadline: opts.deadline ?? null,
        status: value.status,
        childStatus: read.status,
        unsettled: (Array.isArray(value.unsettled) ? value.unsettled : [])
          .filter((context) => typeof context === 'string' && /^[\w .:/()\-]{1,120}$/.test(context))
          .slice(0, 20),
        reason:
          value.status === 'refused'
            ? 'required CI refused'
            : value.status === 'success'
              ? 'required CI success'
              : 'required CI pending',
      })
      if (value.status === 'refused') return stop('required CI refused', true)
      if (value.status !== 'success') {
        if (!['pending', 'unverified'].includes(value.status)) return 1
        sleep(Math.min(30_000, Math.max(0, end - now())))
        continue
      }
      if (read.status !== 0) return 1
    }
    // This fresh command owns final CI/policy/identity/armed admission and activation.
    const submitEnd = Math.min(observedEnd, overallEnd, active?.expires ?? Infinity, now() + 90_000)
    if (submitEnd - now() < 45_000) return pause(phase, phaseDeadline, 'readback budget ended')
    const result = merge(
      [...args.slice(0, -2), '--deadline', String(submitEnd), '--poll-once'],
      r.worktree,
      { timeout: submitEnd - now() + 30_000 }
    )
    const submissionPoll = {
      pr: input.pr,
      replacementPr: r.replacementPr.number,
      head: r.newHead,
      result: 'lane-poll',
      status: result.status,
      generation,
      phase,
      phaseDeadline,
      deadline: opts.deadline ?? null,
      childStatus: result.status,
    }
    if (result.status === 0) {
      pollReceipt(submissionPoll)
      try {
        laneStore.complete(generation)
      } catch (error) {
        console.error(`[merge-queue] merged; lane release unconfirmed: ${error.message}`)
      }
      writeReceipt({
        pr: input.pr,
        replacementPr: r.replacementPr.number,
        result: 'merged',
        head: r.newHead,
      })
      return 0
    }
    // Exit codes alone cannot authorize another submission. Read canonical ownership and
    // intent first; a pre-intent read failure is safe to observe again, an uncertain merge is not.
    let after
    try {
      after = laneStore.candidate(r.replacementPr.number, r.newHead)
    } catch (error) {
      pollReceipt({
        ...submissionPoll,
        result: 'lane-stopped',
        reason: 'canonical read unverified',
      })
      return 1
    }
    if (!after || after.generation !== generation) {
      pollReceipt({
        ...submissionPoll,
        result: 'lane-stopped',
        reason: 'generation changed; readback only',
      })
      return 6
    }
    if (after.blocked) {
      pollReceipt({
        ...submissionPoll,
        result: 'lane-stopped',
        reason: 'unknown merge outcome; readback only',
      })
      return 1
    }
    if (after.phase === 'needs-human') {
      pollReceipt({ ...submissionPoll, result: 'needs-human' })
      return 6
    }
    if (after.phase === 'waiting') {
      pollReceipt({ ...submissionPoll, result: 'lane-yielded', code: 5 })
      return 5
    }
    if (result.status === 5) return stop('owner admission deadline/main drift')
    if (![1, 3, 4].includes(result.status) || (!after.lane && !after.reservation)) {
      pollReceipt({
        ...submissionPoll,
        result: 'lane-stopped',
        reason: 'non-resumable canonical phase',
      })
      return 1
    }
    pollReceipt({
      ...submissionPoll,
      retryable: true,
      phase: after.lane ? 'active' : 'awaitingCi',
      phaseDeadline: after.lane?.expires ?? after.history.ciDeadline,
    })
    sleep(Math.min(30_000, Math.max(0, end - now())))
  }
}

/** Acknowledgement uses durable source identity, including when its remote head moved. */
function acknowledgeRecordedSource(
  store,
  seen,
  pr,
  digest,
  legacyOnly = false,
  remoteHead = undefined
) {
  let matches =
    seen.state?.entries?.filter(
      (e) =>
        (e.pr === Number(pr) ||
          (!legacyOnly && e.history.at(-1)?.replacement?.pr === Number(pr))) &&
        (e.status === 'needs-human' || (legacyOnly && legacyAckPending(seen.state, e)))
    ) || []
  if (matches.length > 1 && remoteHead) {
    const exact = matches.filter(
      (e) => e.head === remoteHead || e.history.at(-1)?.replacement?.head === remoteHead
    )
    if (exact.length) matches = exact
  }
  if (!seen.enabled || seen.digest !== digest || matches.length !== 1)
    throw Error(
      'ack requires one recorded source and its exact state digest; inspect recorded identities before retrying' +
        (legacyOnly ? '; use --ack-legacy with recorded --pr and --head for v1' : '')
    )
  const entry = matches[0]
  const receipt = legacyOnly
    ? store.ack(entry.pr, entry.head, digest, { legacyOnly: true })
    : store.ack(entry.pr, entry.head, digest)
  return { ...receipt, sourceHead: entry.head }
}

/** @param {ReturnType<typeof parseArgs>} opts */
export function executeQueue(opts, deps = {}) {
  const laneStore = deps.laneStore || new LaneStore()
  const writeReceipt =
    deps.writeReceipt ||
    ((receipt) => {
      const line = JSON.stringify(receipt)
      log(`receipt ${line}`)
      if (opts.receiptFile) appendFileSync(opts.receiptFile, `${line}\n`)
    })
  // v1 is frozen until explicit migration. Administrative ack must not depend on
  // an open remote PR, its current head, main health, or any merge admission.
  if (
    opts.ackLaneReceipt &&
    !opts.dryRun &&
    (opts.repo || 'qw2811569/portfolio-dashboard') === 'qw2811569/portfolio-dashboard'
  ) {
    try {
      const seen = laneStore.inspect()
      if (seen.enabled && seen.state?.schema === 'global-path-lane/v1') {
        if (opts.prs.length !== 1) throw Error('legacy acknowledgement requires one source PR')
        const result = acknowledgeRecordedSource(
          laneStore,
          seen,
          opts.prs[0],
          opts.ackLaneReceipt,
          true
        )
        writeReceipt({ pr: Number(opts.prs[0]), result: 'lane-legacy-acknowledged', ...result })
        return 0
      }
    } catch (error) {
      console.error(`[merge-queue] STOP: ${error.message}`)
      return 1
    }
  }
  let deferredSafety
  try {
    const lease = (deps.acquireMergeSafety || acquireMergeSafety)(
      opts.repo || 'qw2811569/portfolio-dashboard'
    )
    lease.release()
  } catch (error) {
    if (
      error.retryable === true &&
      (opts.repo || 'qw2811569/portfolio-dashboard') === 'qw2811569/portfolio-dashboard' &&
      (deps.optimisticPolicyEnabled || optimisticPolicyEnabled)()
    ) {
      deferredSafety = error
      // Read-only preparation can proceed; merge-pr waits/rechecks admission before mutation.
      console.error(`[merge-queue] WAIT for safety admission: ${error.message}`)
    } else {
      console.error(`[merge-queue] STOP before any PR: ${error.message}`)
      return 1
    }
  }
  const runner = deps.run || run
  const preflightImpl = deps.preflight || preflight
  const mergeImpl = deps.merge || ((args, cwd, options) => runMergePr(args, cwd, MERGE_PR, options))
  const repoArgs = opts.repo ? ['--repo', opts.repo] : []
  const reqArgs = opts.requires.flatMap((r) => ['--require', r])
  const sleep =
    deps.sleep || ((ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms))
  const healthCheck = (input) => {
    const healthAttempts = []
    for (let retry = 0; retry <= MAIN_HEALTH_MAX_RETRIES; retry++) {
      const health = (deps.mainHealth || checkMainHealth)(input)
      const kind = health.ok ? 'PASS' : health.kind || 'MAIN_RED'
      healthAttempts.push({
        kind,
        receiptPath: health.receiptPath || null,
        reason: health.reason || '',
      })
      if (health.ok) return { ...health, healthAttempts }
      if (kind !== 'MAIN_HEALTH_UNVERIFIED' || retry === MAIN_HEALTH_MAX_RETRIES) {
        const needsHuman = kind === 'MAIN_HEALTH_UNVERIFIED'
        return {
          ...health,
          kind,
          healthAttempts,
          needsHuman,
          reason: `${kind} main=${input.sha}: ${health.reason || health.firstAssertion || 'health check failed'}; attempts=${healthAttempts.length}${needsHuman ? '; needs human inspection (persistent timeout may be a regression)' : ''}`,
        }
      }
      log(
        `  MAIN_HEALTH_UNVERIFIED main=${input.sha}; retry ${retry + 1}/${MAIN_HEALTH_MAX_RETRIES} in ${MAIN_HEALTH_RETRY_DELAY_MS}ms; receipt=${health.receiptPath || 'unavailable'}`
      )
      sleep(MAIN_HEALTH_RETRY_DELAY_MS)
    }
  }
  const stopHealth = (pr, health, mode) => {
    console.error(`[merge-queue] STOP at #${pr}: ${health.reason}`)
    try {
      writeReceipt({
        pr,
        result: 'stopped',
        mode,
        healthKind: health.kind,
        healthAttempts: health.healthAttempts,
        needsHuman: health.needsHuman,
        refusalReason: health.reason,
      })
    } catch (error) {
      console.error(`[merge-queue] STOP at #${pr}: receipt write failed: ${error}`)
    }
    return 1
  }

  const identity = (deps.toolIdentity || toolIdentity)()
  if (!identity.ok) {
    if (!opts.dryRun) {
      console.error(`[merge-queue] STOP before any PR: ${identity.reason}`)
      return 1
    }
    log(`WARNING (dry-run only): ${identity.reason}`)
  }

  if (opts.receiptFile && !opts.dryRun) {
    try {
      appendFileSync(opts.receiptFile, '')
    } catch (error) {
      console.error(`[merge-queue] STOP: receipt file is not writable: ${error}`)
      return 1
    }
  }

  log(`queue: ${opts.prs.map((p) => `#${p}`).join(' → ')}${opts.dryRun ? ' (dry-run)' : ''}`)

  for (const [i, pr] of opts.prs.entries()) {
    log(`── ${i + 1}/${opts.prs.length} · #${pr} ──`)
    const pre = preflightImpl(pr, opts.repo)
    if (!pre.ok) {
      console.error(`[merge-queue] STOP at #${pr}: ${pre.reason}`)
      return 1
    }
    log(`  ${pre.branch} → ${pre.base}  (worktree ${pre.worktree})`)

    if (deferredSafety && pre.base !== 'main') {
      console.error(`[merge-queue] STOP at #${pr}: ${deferredSafety.message}`)
      return 1
    }
    if (
      opts.laneGeneration &&
      ((opts.repo || 'qw2811569/portfolio-dashboard') !== 'qw2811569/portfolio-dashboard' ||
        pre.base !== 'main' ||
        !(deps.optimisticPolicyEnabled || optimisticPolicyEnabled)())
    ) {
      console.error('[merge-queue] generation resume requires the existing P1/main lane protocol')
      return 6
    }
    if (opts.dryRun) {
      log('  dry-run: would rebase, wait for green, then merge')
      continue
    }
    const local = runner(GIT, ['rev-parse', 'HEAD'], pre.worktree)
    const remote = remoteHead(pre.branch, pre.worktree, runner)
    if (local.status !== 0 || !remote.ok || local.out !== remote.sha) {
      console.error(
        `[merge-queue] STOP at #${pr}: local and remote head differ; inspect before rebasing`
      )
      return 1
    }
    if (
      (opts.repo || 'qw2811569/portfolio-dashboard') === 'qw2811569/portfolio-dashboard' &&
      pre.base === 'main' &&
      (deps.optimisticPolicyEnabled || optimisticPolicyEnabled)()
    ) {
      // No preparation rewrite: merge-pr owns exact checks and the history proof.
      // Only a durable exact overlap refusal can enter fresh-branch revalidation; no source branch rewrite.
      const fetched = runner(GIT, ['fetch', 'origin', pre.base], pre.worktree)
      const pinned = runner(GIT, ['rev-parse', `origin/${pre.base}`], pre.worktree)
      if (fetched.status !== 0 || pinned.status !== 0) {
        const reason = `optimistic base fetch/resolve unavailable: ${fetched.err || pinned.err || 'unknown git error'}`
        console.error(`[merge-queue] STOP at #${pr}: ${reason}`)
        writeReceipt({ pr, result: 'stopped', mode: 'optimistic-policy', refusalReason: reason })
        return 1
      }
      // All health retries finish before snapshot/ack. Ack is never replayed here.
      // PR #1690 must land first to keep no-op lane polls from expiring its digest.
      const health = healthCheck({ sha: pinned.out })
      if (!health.ok) return stopHealth(pr, health, 'optimistic-policy')
      const now = deps.now || Date.now
      let sourceSnapshot
      try {
        if (laneStore.inspect().enabled) {
          const snapshot = runner(
            GH,
            [
              'pr',
              'view',
              pr,
              '--repo',
              opts.repo || 'qw2811569/portfolio-dashboard',
              '--json',
              'headRefOid,body',
            ],
            pre.worktree
          )
          if (snapshot.status !== 0) throw new Error('source snapshot unavailable')
          sourceSnapshot = parseStrictJson(snapshot.out, 'source review snapshot')
          if (sourceSnapshot.headRefOid !== remote.sha || typeof sourceSnapshot.body !== 'string')
            throw new Error('source snapshot drift')
          sourceSnapshot.bodyDigest = laneHash(sourceSnapshot.body)
          sourceSnapshot.scope = parseAuthorizedScope(sourceSnapshot.body).map((d) => d.pattern)
          writeReceipt({
            pr,
            result: 'source-snapshot',
            head: remote.sha,
            bodyDigest: sourceSnapshot.bodyDigest,
            scope: sourceSnapshot.scope,
          })
          if (opts.ackLaneReceipt)
            acknowledgeRecordedSource(
              laneStore,
              laneStore.inspect(),
              pr,
              opts.ackLaneReceipt,
              false,
              remote.sha
            )
        }
      } catch (error) {
        console.error(`[merge-queue] STOP: ${error.message}`)
        return 1
      }
      const deadline = Math.min(
        now() + (opts.waitMinutes || 90) * 60_000,
        opts.deadline ?? Infinity
      )
      let knownCandidate = laneStore.candidate(Number(pr), remote.sha)
      if (!knownCandidate) {
        const entry = laneStore
          .inspect()
          .state?.entries.find((e) => e.pr === Number(pr) && e.head === remote.sha)
        const bound = entry?.history.at(-1)?.replacement
        if (bound && ['awaitingCi', 'active'].includes(entry.status))
          knownCandidate = laneStore.candidate(bound.pr, bound.head)
      }
      if (opts.laneGeneration && knownCandidate?.generation !== opts.laneGeneration) {
        writeReceipt({
          schema: 'global-lane-follow/v2',
          requestedPr: Number(pr),
          pr: Number(pr),
          sourceHead: remote.sha,
          generation: opts.laneGeneration,
          result: 'lane-stopped',
          reason: 'requested generation no longer owns this reservation',
        })
        return 6
      }
      if (knownCandidate?.blocked) {
        console.error('[merge-queue] terminal/unknown merge outcome; readback only')
        return 6
      }
      if (knownCandidate && !knownCandidate.manual && knownCandidate.reviewStatus !== 'MANUAL') {
        if (!knownCandidate.lane && !knownCandidate.reservation) {
          console.error(
            `[merge-queue] NEEDS_HUMAN inactive registered candidate; receipt ${knownCandidate.receipt}`
          )
          return 6
        }
        const entry = knownCandidate.replacement
        const followed = followLaneReplacement(
          {
            requestedPr: Number(pr),
            replacement: {
              lane: knownCandidate.lane || knownCandidate.reservation,
              newHead: entry.head,
              worktree: entry.worktree,
              replacementBodyDigest: entry.bodyDigest,
              replacementPr: { number: entry.pr },
            },
            input: {
              ...knownCandidate.source,
              main: (knownCandidate.lane || knownCandidate.reservation).main,
              repo: opts.repo || 'qw2811569/portfolio-dashboard',
            },
            opts,
            pre,
            reqArgs,
            repoArgs,
            deadline,
          },
          { ...deps, laneStore, merge: mergeImpl, run: runner, writeReceipt, now, sleep }
        )
        if (followed === 0) continue
        return followed
      }
      const overlapPath = join(
        deps.receiptDir || resolve(REPO_ROOT, '.tmp/merge-policy'),
        `overlap-${pr}-${randomUUID()}.json`
      )
      let merged
      do {
        const freshIdentity = (deps.toolIdentity || toolIdentity)()
        if (!freshIdentity.ok) {
          merged = { status: 1, out: '', err: freshIdentity.reason }
          break
        }
        merged = mergeImpl(
          [
            '--pr',
            pr,
            ...repoArgs,
            ...reqArgs,
            '--poll-once',
            '--expect-head',
            remote.sha,
            '--overlap-receipt',
            overlapPath,
          ],
          pre.worktree
        )
        if (![3, 4].includes(merged.status)) break
        const remaining = deadline - now()
        if (remaining <= 0) {
          merged = {
            ...merged,
            err: `wait budget exhausted (last exit ${merged.status}): ${merged.err || merged.out}`,
          }
          break
        }
        log(
          `  waiting: ${merged.status === 4 ? 'temporary safety admission' : 'exact-head checks pending'}`
        )
        sleep(Math.min(30_000, remaining))
      } while (true)
      if (merged.out) console.log(merged.out)
      if (merged.err) console.error(merged.err)
      writeReceipt({
        pr,
        attempt: 1,
        oldSha: remote.sha,
        newSha: remote.sha,
        baseSha: pinned.out,
        result: merged.status === 0 ? 'merged' : 'stopped',
        mode: 'optimistic-policy',
        refusalReason: merged.status === 0 ? null : merged.err || merged.out,
      })
      if (merged.status !== 0) {
        console.error(
          `[merge-queue] STOP at #${pr}: ${merged.err || merged.out || `merge-pr exited ${merged.status}`}`
        )
        try {
          const overlap = readOverlapRefusal(overlapPath, {
            repo: opts.repo || 'qw2811569/portfolio-dashboard',
            pr,
            head: remote.sha,
            branch: pre.branch,
          })
          if (overlap) {
            const current = runner(
              GH,
              ['pr', 'view', pr, '--repo', overlap.repo, '--json', 'headRefOid,body'],
              pre.worktree
            )
            if (current.status !== 0) throw new Error(current.err || 'source PR body unavailable')
            const source = parseStrictJson(current.out, 'source scope snapshot')
            if (source.headRefOid !== overlap.head || typeof source.body !== 'string')
              throw new Error('source PR head/body changed')
            const input = {
              repo: overlap.repo,
              pr: Number(pr),
              head: overlap.head,
              main: overlap.main,
              bodyDigest: createHash('sha256').update(source.body).digest('hex'),
              branch: pre.branch,
              worktree: pre.worktree,
              base: 'main',
              root: REPO_ROOT,
              ...(opts.deadline === undefined ? {} : { deadline: opts.deadline }),
            }
            const laneSource = { pr: Number(pr), head: input.head, bodyDigest: input.bodyDigest }
            const laneEligible =
              !knownCandidate?.manual && sourceSnapshot && overlap.proof.global.length > 0
            if (laneEligible) {
              if (sourceSnapshot.bodyDigest !== input.bodyDigest) {
                writeReceipt({
                  pr,
                  result: 'manual-required',
                  reason: 'source body drift since original snapshot',
                })
                return 6
              }
              const availability = laneStore.availability(laneSource)
              if (
                availability.code === 3 &&
                availability.entry?.history.at(-1)?.reviewStatus === 'MANUAL'
              ) {
                writeReceipt({
                  pr,
                  result: 'manual-replacement',
                  candidate: availability.entry.history.at(-1).replacement,
                })
                console.error(
                  '[merge-queue] MANUAL source: review latest candidate and use a direct entry'
                )
                return 3
              }
              if (availability.code === 6) {
                writeReceipt({ pr, result: 'needs-human', ...availability })
                return 6
              }
              if (availability.code === 5) {
                const yielded = laneStore.yield(laneSource, availability.reason)
                writeReceipt({ pr, result: 'lane-yielded', ...yielded })
                return yielded.code
              }
              if (
                !availability.manual ||
                availability.entry?.history.at(-1)?.reviewStatus === 'MANUAL'
              )
                input.globalLane = true
            }
            const inputPath = overlapPath + '.input.json'
            saveState(inputPath, input)
            const replacement = (
              deps.reverify ||
              ((_input, path) => runReverification(path, runner, !!input.globalLane))
            )(input, inputPath)
            if (replacement?.status === 'yielded') {
              writeReceipt({ pr, result: 'lane-yielded', replacement })
              return replacement.laneYield?.code || 5
            }
            if (
              replacement?.status === 'pending' &&
              replacement.originalPr === Number(pr) &&
              replacement.sourceHead === input.head &&
              replacement.main === input.main &&
              replacement.reviewInherited === false &&
              replacement.ciInherited === false &&
              /^[0-9a-f]{40}$/.test(replacement.newHead) &&
              Number.isSafeInteger(replacement.replacementPr?.number) &&
              replacement.replacementPr.number > 0 &&
              replacement.replacementPr.number !== Number(pr) &&
              replacement.replacementPr.head === replacement.newHead &&
              replacement.replacementPr.url ===
                `https://github.com/${input.repo}/pull/${replacement.replacementPr.number}`
            ) {
              writeReceipt({
                pr,
                result: 'replacement-pending',
                mode: 'fresh-branch-reverification',
                inputPath,
                overlapPath,
                replacement,
              })
              if (
                replacement.mechanicalReview?.status === 'PASS' &&
                replacement.lane &&
                input.globalLane
              ) {
                const followed = followLaneReplacement(
                  {
                    replacement,
                    input,
                    opts,
                    pre,
                    reqArgs,
                    repoArgs,
                    deadline,
                    requestedPr: Number(pr),
                  },
                  { ...deps, laneStore, merge: mergeImpl, run: runner, writeReceipt, now, sleep }
                )
                if (followed === 0) continue
                return followed
              }
              console.log(
                `[merge-queue] replacement #${replacement.replacementPr.number} prepared at ${replacement.newHead}; complete exact-head review and CI; use a separate pr:queue/pr:merge direct entry inside its window (nothing merged)`
              )
              return 3
            }
            writeReceipt({
              pr,
              result: 'reverification-unconfirmed',
              inputPath,
              overlapPath,
              replacement,
            })
            console.error(
              `[merge-queue] STOP: replacement ${replacement?.status || 'unconfirmed'}; inspect receipt, do not resend`
            )
            if (
              input.globalLane &&
              replacement?.status === 'blocked' &&
              replacement.mutationStarted === false
            ) {
              laneStore.needsHuman(laneSource, replacement.reason, replacement.lane?.generation)
              return 6
            }
          }
        } catch (error) {
          console.error(`[merge-queue] STOP: ${error.message}`)
          if (error instanceof LaneRefusal) return error.code
        }
        return 1
      }
      continue
    }
    let expectedRemote = remote.sha
    for (let attempt = 0; attempt <= MAX_STALE_RETRIES; attempt++) {
      const prepared = prepareAttempt(
        pre,
        expectedRemote,
        runner,
        healthCheck,
        deps.root || REPO_ROOT,
        deps.verifyRange || verifyRebasedRange
      )
      if (!prepared.ok) {
        if (prepared.healthAttempts) return stopHealth(pr, prepared, 'rebase')
        console.error(`[merge-queue] STOP at #${pr}: ${prepared.reason}`)
        return 1
      }
      log(
        `  rebased+pushed ${prepared.newSha.slice(0, 8)}; handing to merge-pr (it owns the green/ancestor checks)`
      )
      const waitArg = opts.waitMinutes ? `--wait=${opts.waitMinutes}` : '--wait'
      const merge = mergeImpl(['--pr', pr, ...repoArgs, ...reqArgs, waitArg], pre.worktree)
      if (merge.out) console.log(merge.out)
      if (merge.err) console.error(merge.err)
      const stale = isStaleBaseRefusal(merge)
      const verdictRemote =
        merge.status === 0
          ? { ok: true, sha: prepared.remoteHead }
          : remoteHead(pre.branch, pre.worktree, runner)
      try {
        writeReceipt({
          pr,
          attempt: attempt + 1,
          oldSha: prepared.oldSha,
          newSha: prepared.newSha,
          baseSha: prepared.baseSha,
          remoteHead: verdictRemote.ok ? verdictRemote.sha : null,
          rangeDiff: prepared.rangeDiff,
          rangeProof: prepared.rangeProof,
          rangeDiffHead: prepared.rangeDiffHead,
          ratchetRefresh: prepared.ratchetRefresh,
          refusalReason: merge.status === 0 ? null : merge.err || merge.out,
          result: merge.status === 0 ? 'merged' : stale ? 'stale-base' : 'stopped',
        })
      } catch (error) {
        console.error(`[merge-queue] STOP at #${pr}: receipt write failed: ${error}`)
        return 1
      }
      if (merge.status === 0) break
      if (!verdictRemote.ok || verdictRemote.sha !== prepared.newSha) {
        console.error(
          `[merge-queue] STOP at #${pr}: remote head changed or could not be read after merge-pr refusal`
        )
        return 1
      }
      if (!stale || attempt === MAX_STALE_RETRIES) {
        console.error(`[merge-queue] STOP at #${pr}: merge-pr exited ${merge.status}`)
        return 1
      }
      log(`  #${pr} base became stale; retrying once from ${prepared.newSha.slice(0, 8)}`)
      expectedRemote = prepared.newSha
    }
    log(`  #${pr} merged`)
  }
  log(`all ${opts.prs.length} PR(s) merged`)
  return 0
}

function main() {
  try {
    exit(executeQueue(parseArgs(argv.slice(2))))
  } catch (e) {
    console.error(`[merge-queue] ${e.message}`)
    exit(2)
  }
}

const invokedDirectly = argv[1] && argv[1].endsWith('merge-queue.mjs')
if (invokedDirectly) main()
