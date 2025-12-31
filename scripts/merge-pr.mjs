// @ts-check
/**
 * Merge guard + merge, in one command (2026-07-29).
 *
 * PROTECTION LEVEL
 * 保護等級：約定（convention），非強制（enforcement）。
 * 繞過路徑不只一條 —— 本工具只覆蓋「有人記得跑它」的那條：
 *   gh pr merge · GitHub web UI 的 Merge 按鈕 · GitHub mobile app ·
 *   REST PUT /pulls/:n/merge · GraphQL mergePullRequest ·
 *   任何其他機器或 agent 的既有腳本 · 任何未更新的文件所教的舊路徑
 * 也就是說，它擋的是疏忽，不是決心。
 * 真正的強制需要移除 ruleset 的 owner bypass；merge queue 在本 repo
 * （private + personal account）資格上不可用。
 *
 * WHY THIS IS A SCRIPT AND NOT A RULE IN A DOC (鐵律 15):
 * The main ruleset declares `strictRequiredStatusChecksPolicy: true`, which is supposed to
 * force a branch to be up to date before merging. It does not stop us: the owner account is
 * on the ruleset bypass list (CLAUDE.md 鐵律 4), so `gh pr merge` succeeds on a branch whose
 * green CI ran against a base that no longer exists. `gh pr view` reports such a branch as
 * UNSTABLE, never BEHIND, so there is no signal to notice it either.
 *
 * That is not hypothetical. PR #902 was merged while one commit behind main; its green run
 * had never seen `ceb0a7ed`. Nothing broke, but nothing checked either — the merge was
 * unsound and the operator (Claude) did not notice until the trio reconstructed the ruleset
 * via GraphQL afterwards.
 *
 * A prose rule ("verify the ancestor before merging") is a deferred decision that costs
 * attention on every single merge, and the #902 merge is proof that the attention is not
 * always paid. Within this convention the check and the merge are the same command. That
 * reduces operator error, but it does not turn the wrapper into a repository security
 * boundary: the raw GitHub CLI/API path remains available.
 *
 * WHAT IT CHECKS
 *   1. current worktree's `origin` matches `--repo`, then current `origin/<base>` is an
 *      ancestor of the PR head SHA
 *      → the CI that went green actually saw everything that is on the base branch now
 *   2. every required check-run and same-name commit status is SUCCESS *on that exact head
 *      SHA*, including a ruleset-bound expected GitHub App when one is present
 *      → not "the PR is green", which can be a stale run from an older head
 *   3. no unresolved merge state (UNKNOWN / CONFLICTING / DIRTY / BLOCKED / BEHIND)
 *   4. `gh pr merge --match-head-commit` binds the merge request to the head checked above
 *
 * Required contexts are normally read live from the branch ruleset (GraphQL — the REST rulesets
 * endpoint is plan-gated to 403 on this private repo), which avoids hardcoded-context drift.
 * `--require <name>` is repeatable and supplies an auditable policy when the ruleset was read
 * COMPLETELY and validly but declares no required check (jcv-self-media's shape: `nodes: []`). If
 * it declares some, explicit names are UNIONED with them: an operator can add a requirement, never
 * remove a server-declared one. A ruleset read that FAILS (network, 403, malformed, more than one
 * page) is refused even with `--require` (#1139, design C): a failed read cannot prove that no
 * server-required check was missed. Only the ruleset projection is read — legacy branch-protection
 * required checks are not — so "read completely" means "the ruleset projection", nothing more.
 * This client-side projection is still not GitHub's server-side effective-policy enforcement.
 *
 * READS, RETRIES AND FAILURES (#1139, `.tmp/merge-pr-transient/discussion.md`, Codex R25 GO)
 *   - Every GitHub read goes through scripts/lib/gh-projected.mjs `readProjected`: a bounded retry
 *     of recognised transient errors, strict parsing and a declared schema. This file never sees a
 *     raw response, so a wrong-typed field cannot be coerced into a passing value here.
 *   - One deadline for the whole command, created before the first read: `--wait N` → N minutes,
 *     otherwise MERGE_PR_READ_BUDGET_SECONDS (default 90). Reads, retries, poll sleeps and the
 *     mergeState re-reads all spend it; the merge is not sent with less than 30 s left.
 *   - Any read failure is a clean `REFUSED … — <class>：<reason>`, exit 1. Exit 3 is only ever a
 *     genuinely pending `--poll-once`. Anything else is printed as INTERNAL ERROR (a merge-pr bug).
 *   - `gh pr merge` is sent exactly once and never re-sent. Success is decided by reading the PR
 *     back as MERGED; its own output is printed only after that, or labelled 未驗證 otherwise.
 *
 * The resulting policy is also unioned with `LOCAL_REQUIRED_CHECKS` — contexts this repo treats as required
 * that GitHub will not enforce for us. As of 2026-08-01 that is `pr-scope`, which was split out
 * of `verify-local` into its own workflow and therefore left the ruleset's list. Adding it back
 * to the ruleset is not possible on this plan: both the REST endpoint and the GraphQL
 * `updateRepositoryRuleset` mutation answer "Upgrade to GitHub Pro or make this repository
 * public" (reads work, writes do not). So the floor lives here — and only covers merges that
 * go through this command.
 *
 * Run:
 *   node scripts/merge-pr.mjs --pr 895                 (check, then squash-merge)
 *   node scripts/merge-pr.mjs --pr 895 --check-only    (check, never merge)
 *   node scripts/merge-pr.mjs --repo owner/name --pr 42 --require test
 *   node scripts/merge-pr.mjs --pr 895 --poll-once --expect-head <sha>   (one poll; exit 3 = pending)
 *
 * exit 0 = merged (or check passed in --check-only), 1 = refused with the reason,
 * 4 = temporary safety admission refusal (retry within the caller's bounded budget).
 * 3 = --poll-once found the required checks still unsettled (nothing merged; poll again later).
 *
 * --poll-once exists because an agent's shell tool caps a single command well below a CI run
 * (10 minutes vs ~30): `--wait` blocks for the whole budget in one process. `--poll-once` does
 * exactly ONE read of the same identity + check-run oracle `--wait` loops over, and either
 * proceeds to the unchanged verdict/merge path or exits 3. The caller re-invokes it from a
 * monitor; it never spins on CI here. (The verdict path itself re-reads GitHub's mergeStateStatus
 * before deciding and may re-read UNKNOWN up to MERGE_STATE_REREADS times, a few seconds apart —
 * that applies to every mode, including a settled --poll-once.) `--expect-head` pins the SHA the caller verified locally so a
 * push between polls cannot hand back a verdict for a commit nobody looked at.
 */
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { argv } from 'node:process'
import { fileURLToPath } from 'node:url'

import {
  AFTER_MERGE,
  CHECK_RUNS,
  COMBINED_STATUS,
  LANE_SOURCE,
  MERGE_STATE,
  MergePrReadError,
  PR_IDENTITY,
  PR_VIEW,
  PolicyConflictError,
  RULESETS,
  ResponseShapeError,
  ghMutate,
  readProjected,
} from './lib/gh-projected.mjs'

import { acquireMergeSafety, SAFETY_ROOT, saveState } from './lib/main-ci-safety.mjs'
import {
  admitLane,
  LaneRefusal,
  laneHash,
  LaneStore,
  lanePolicyDigest as stableDigest,
  printLaneCiObservation as printCiObservation,
} from './lib/global-path-lane.mjs'
import {
  assessOptimisticHistory,
  assertOptimisticToolIdentity,
  optimisticPolicyEnabled,
} from './lib/optimistic-merge-policy.mjs'

const GIT = process.env.GIT_BIN || 'git'
const DEFAULT_REPOSITORY = 'qw2811569/portfolio-dashboard'
const USAGE =
  'usage: node scripts/merge-pr.mjs --pr <number> [--repo <owner/name>] ' +
  '[--require <check-name>]... [--check-only] [--admin] [--wait[=<minutes>]] ' +
  '[--poll-once --expect-head <sha> [--overlap-receipt <toolroot/.tmp/path>]]'
/** `--poll-once` exit code: required checks not settled yet; nothing was merged. */
const EXIT_PENDING = 3

/** A command-line mistake: print the message and exit 1 before any GitHub I/O. */
class UsageError extends Error {}
class OverlapReceiptError extends MergePrReadError {
  kind = '本機重驗收據無法寫入'
}

/** Read budget without `--wait` (seconds); tests shrink it through the environment. */
const READ_BUDGET_SECONDS = Number(process.env.MERGE_PR_READ_BUDGET_SECONDS ?? 90)
/**
 * Do not send the merge with less than this left: the read-back needs time (design B). Fixed — no environment
 * override (Codex #1139 R27: an override let `NaN` switch the floor off and still merge).
 */
export const MERGE_MIN_REMAINING_MS = 30_000
/** The merge call's own timeout is the remaining budget minus this reserve for the read-back. Fixed, same reason. */
export const MERGE_READBACK_RESERVE_MS = 15_000
/** Read-backs after the merge (OPEN may still be converging) and the pause between them. */
export const AFTER_MERGE_READS = 3
const AFTER_MERGE_SLEEP_SECONDS = Number(process.env.MERGE_PR_AFTER_MERGE_SLEEP_SECONDS ?? 5)

/**
 * The timing knobs tests may set, each a pause or the no-`--wait` budget. Every one is checked before any I/O
 * (Codex R27): a non-number would otherwise slip through `Number(...)` and change behaviour silently. Pauses are cut
 * short by the single clock anyway; only the budget itself must be positive.
 */
const TIMING_ENV = Object.freeze({
  MERGE_PR_READ_BUDGET_SECONDS: 'positive',
  MERGE_PR_READ_RETRY_SLEEP_SECONDS: 'non-negative',
  MERGE_PR_WAIT_SLEEP_SECONDS: 'non-negative',
  MERGE_PR_MERGE_STATE_SLEEP_SECONDS: 'non-negative',
  MERGE_PR_AFTER_MERGE_SLEEP_SECONDS: 'non-negative',
})

/** @returns {string[]} one line per malformed timing variable */
function timingEnvProblems() {
  const problems = []
  for (const [name, rule] of Object.entries(TIMING_ENV)) {
    const raw = process.env[name]
    if (raw === undefined) continue
    const value = Number(raw)
    const ok =
      raw.trim() !== '' && Number.isFinite(value) && (rule === 'positive' ? value > 0 : value >= 0)
    if (!ok)
      problems.push(`${name} must be a ${rule} number of seconds, got ${quotedEnvValue(raw)}`)
  }
  return problems
}

/** quote an environment value for a message without any parser */
const quotedEnvValue = (/** @type {string} */ raw) => `"${raw.replace(/["\\]/g, (c) => `\\${c}`)}"`

/**
 * GitHub says how many records the list endpoint holds; one page is all this tool reads. If the page is not the whole
 * list, a required context — or its newer failing run — may sit on a page never read: refuse instead of judging a
 * partial inventory (Codex #1139 R27, item 11). Paging through is a separate change.
 * @param {readonly unknown[]} records @param {number} total @param {string} what
 */
function assertCompleteInventory(records, total, what) {
  if (total !== records.length) {
    throw new ResponseShapeError(
      `${what}：total_count ${total} 與這一頁的 ${records.length} 筆不符，沒讀完不判`
    )
  }
}

/**
 * Every `gh pr` call must bind the repository instead of inheriting it from cwd.
 * @param {string} repository
 * @param {string[]} args
 */
function prArgs(repository, args) {
  return [...args, '--repo', repository]
}

/**
 * The single command-wide deadline (design B). Created once in `main()` before the first read and
 * passed to every read, retry, poll and sleep — `waitForSettled` does not start a clock of its own.
 *
 * @param {number} budgetMs
 * @param {string} label
 * @returns {import('./lib/gh-projected.mjs').ReadClock}
 */
export function createClock(budgetMs, label, absoluteDeadline) {
  const deadline = absoluteDeadline ?? Date.now() + budgetMs
  return Object.freeze({
    label,
    remainingMs: () => deadline - Date.now(),
    sleep(seconds) {
      const ms = Math.min(seconds * 1000, deadline - Date.now())
      if (ms > 0) sleepSync(ms / 1000)
    },
  })
}

/** @param {string} text */
function lastLine(text) {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) ?? ''
  )
}

/** @param {string[]} args */
function git(args) {
  const r = spawnSync(GIT, args, { encoding: 'utf8' })
  return { status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }
}

/**
 * @param {string} remoteUrl
 * @returns {string|null}
 */
function repositoryFromGitHubRemote(remoteUrl) {
  const normalized = remoteUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
  const scpStyle = normalized.match(/^git@github\.com:([^/]+\/[^/]+)$/)
  if (scpStyle) return scpStyle[1]
  const urlStyle = normalized.match(/^(?:https?|ssh):\/\/(?:git@)?github\.com\/([^/]+\/[^/]+)$/)
  return urlStyle?.[1] ?? null
}

/**
 * `--repo` selects the GitHub policy/check namespace; cwd selects the local git object graph.
 * They are two concepts, but not two free-form flags: npm runs this script from the package's
 * own worktree, and this guard proves that worktree belongs to the selected remote before any
 * fetch/ancestor decision. A mismatched cwd must never validate another repo's `origin/<base>`.
 *
 * @param {string} repository
 * @returns {{ok:true}|{ok:false, reason:string}}
 */
export function checkLocalRepository(repository) {
  if (repository.toLowerCase() === DEFAULT_REPOSITORY && repository !== DEFAULT_REPOSITORY)
    return { ok: false, reason: `use the canonical repository name ${DEFAULT_REPOSITORY}` }
  const remote = git(['remote', 'get-url', 'origin'])
  if (remote.status !== 0) {
    return {
      ok: false,
      reason: `could not resolve current git worktree origin: ${remote.err || 'unknown git error'}`,
    }
  }
  const actual = repositoryFromGitHubRemote(remote.out)
  if (!actual) {
    return {
      ok: false,
      reason: `current git worktree origin is not a supported GitHub remote: ${remote.out || '(empty)'}`,
    }
  }
  if (actual.toLowerCase() !== repository.toLowerCase()) {
    return {
      ok: false,
      reason:
        `current git worktree belongs to ${actual}, but --repo selected ${repository}. ` +
        `Run this command from the ${repository} worktree so origin/<base> is the right graph.`,
    }
  }
  return { ok: true }
}

/**
 * Fetch the current base and apply the one canonical ancestor predicate.
 *
 * Both sides of a wait call this function. Keeping fetch, resolution, merge-base, behind-count,
 * and the actionable refusal text together prevents the pre-wait and post-wait checks from
 * drifting into two definitions of "up to date."
 *
 * @returns {{ok: true, baseHead: string} | {ok: false, baseHead: string, reason: string}}
 */
function checkBaseAncestor(base, head, repository) {
  const fetched = git(['fetch', 'origin', base, '--quiet'])
  if (fetched.status !== 0) {
    return {
      ok: false,
      baseHead: '?',
      reason: `git fetch origin ${base} failed: ${fetched.err || 'unknown git error'}`,
    }
  }

  const resolvedBase = git(['rev-parse', `origin/${base}`])
  if (resolvedBase.status !== 0) {
    return {
      ok: false,
      baseHead: '?',
      reason: `could not resolve origin/${base}: ${resolvedBase.err || 'unknown git error'}`,
    }
  }

  const baseHead = resolvedBase.out
  const ancestor = git(['merge-base', '--is-ancestor', `origin/${base}`, head])
  if (ancestor.status === 0) return { ok: true, baseHead }

  if (ancestor.status !== 1) {
    return {
      ok: false,
      baseHead,
      reason:
        `could not test whether origin/${base} is an ancestor of ${head.slice(0, 8)}: ` +
        `${ancestor.err || `git merge-base exited ${ancestor.status ?? 'unknown'}`}`,
    }
  }

  if (repository === DEFAULT_REPOSITORY && base === 'main' && optimisticPolicyEnabled()) {
    let proof
    try {
      assertOptimisticToolIdentity(baseHead)
      proof = assessOptimisticHistory(head, baseHead)
    } catch (error) {
      return { ok: false, baseHead, reason: `optimistic proof unavailable: ${error.message}` }
    }
    if (proof.ok) return { ok: true, baseHead, optimistic: true, proof }
    return {
      ok: false,
      baseHead,
      overlapProof: proof,
      reason:
        `origin/${base} is NOT an ancestor of ${head.slice(0, 8)}; optimistic overlap refused.\n` +
        `      shared paths: ${proof.overlap.join(', ') || 'none'}; global paths: ${proof.global.join(', ') || 'none'}\n` +
        '      Action: rebase onto current main in a fresh branch and reverify the new exact head; no force push.',
    }
  }
  const behindResult = git(['rev-list', '--count', `${head}..origin/${base}`])
  const behind = behindResult.status === 0 ? behindResult.out || '?' : '?'
  return {
    ok: false,
    baseHead,
    reason:
      `origin/${base} is NOT an ancestor of ${head.slice(0, 8)} ` +
      `(head is ${behind} commit(s) behind).\n` +
      `      The green run never saw the current base. Waiting cannot produce a usable result.\n` +
      `      Action: rebase onto origin/${base} → push the rebased head → rerun this command.\n` +
      `      (The ruleset's strict policy does not stop this: the owner is on the bypass list.)`,
  }
}

function refuse(label, failures, details = []) {
  console.error(`[merge-pr] REFUSED ${label}`)
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  for (const detail of details) console.error(`  · ${detail}`)
  process.exit(1)
}

function printConventionNotice(repository) {
  console.log('[merge-pr] 保護等級：約定（convention），非強制（enforcement）。')
  console.log('[merge-pr] 繞過路徑：gh pr merge / web UI / mobile app / REST PUT /pulls/:n/merge /')
  console.log(
    '[merge-pr]   GraphQL mergePullRequest / 其他機器或 agent 的既有腳本。擋疏忽，不擋決心。'
  )
  console.log(
    '[merge-pr] 真正的強制需要移除 ruleset 的 owner bypass；merge queue 在本 repo（private + personal account）資格上不可用。'
  )
  const localOnly = localRequiredChecks(repository)
    .map((check) => check.context)
    .join(', ')
  console.log(
    `[merge-pr] 只有本工具額外擋的 check（不在 ruleset，GitHub 端不會擋）：${localOnly || '無'}。`
  )
}

function parseArgs() {
  const argv = process.argv.slice(2)
  const prIndex = argv.indexOf('--pr')
  if (prIndex === -1 || !argv[prIndex + 1]) {
    throw new UsageError(USAGE)
  }
  const repoIndex = argv.indexOf('--repo')
  const repository = repoIndex === -1 ? DEFAULT_REPOSITORY : argv[repoIndex + 1]
  if (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new UsageError(`--repo needs owner/name, got ${repository || 'nothing'}`)
  }
  const receiptIndex = argv.indexOf('--overlap-receipt')
  let overlapReceipt = null
  if (argv.some((a) => a.startsWith('--overlap-receipt=')))
    throw new UsageError('--overlap-receipt requires a separate path')
  if (receiptIndex !== -1) {
    const value = argv[receiptIndex + 1]
    if (
      !argv.includes('--poll-once') ||
      !value ||
      value.startsWith('--') ||
      argv.lastIndexOf('--overlap-receipt') !== receiptIndex
    )
      throw new UsageError('--overlap-receipt requires --poll-once and one toolroot/.tmp path')
    overlapReceipt = resolve(value)
    if (!overlapReceipt.startsWith(resolve(SAFETY_ROOT, '.tmp') + sep))
      throw new UsageError('--overlap-receipt must stay inside the trusted toolroot .tmp directory')
  }
  if (
    argv.some(
      (a) =>
        a.startsWith('--observe-ci-once=') ||
        a.startsWith('--deadline=') ||
        a.startsWith('--lane-generation=')
    )
  )
    throw new UsageError('observation flags require their documented separate arguments')
  const observeCiOnce = argv.includes('--observe-ci-once')
  const generationIndex = argv.indexOf('--lane-generation')
  const laneGeneration = generationIndex === -1 ? null : argv[generationIndex + 1]
  if (
    generationIndex !== -1 &&
    (generationIndex !== argv.lastIndexOf('--lane-generation') ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(laneGeneration || ''))
  )
    throw new UsageError('--lane-generation requires one generation identity')
  const deadlineIndex = argv.indexOf('--deadline')
  const deadline = deadlineIndex === -1 ? null : Number(argv[deadlineIndex + 1])
  if (
    deadlineIndex !== -1 &&
    (deadlineIndex !== argv.lastIndexOf('--deadline') ||
      !Number.isSafeInteger(deadline) ||
      deadline <= Date.now())
  )
    throw new UsageError('--deadline needs a future epoch-millisecond value')
  if (observeCiOnce && !argv.some((a) => a === '--expect-head' || a.startsWith('--expect-head=')))
    throw new UsageError('--observe-ci-once requires --expect-head <sha>')
  if (
    observeCiOnce &&
    (argv.includes('--poll-once') ||
      argv.includes('--check-only') ||
      parseWaitMinutes(argv) !== null ||
      argv.includes('--admin'))
  )
    throw new UsageError('--observe-ci-once is exclusive with --poll-once, --check-only and --wait')
  return {
    laneGeneration,
    overlapReceipt,
    pr: argv[prIndex + 1],
    repository,
    explicitRequirements: parseExplicitRequirements(argv),
    checkOnly: argv.includes('--check-only'),
    // --admin is deliberately NOT a bypass of these checks; it only forwards to gh so a genuine
    // emergency hotfix can still ask GitHub to bypass its own requirements. The ancestor and
    // per-SHA check verification below always run.
    admin: argv.includes('--admin'),
    // --wait polls until the required checks settle ON THE SHA WE STARTED WAITING ON. Waiting
    // without binding the identity is how you accept a previous run's verdict: twice in one
    // session an operator watched "is verify-local SUCCESS?" and got a green that belonged to
    // a pre-rebase head. A wait that cannot tell you WHICH commit it is reporting on is not a
    // wait, it is a coin flip with a delay. See docs/decisions/2026-07-29-*-unwired-controls.md.
    waitMinutes: parseWaitMinutes(argv),
    observeCiOnce,
    deadline,
    ...parsePollOnce(argv),
  }
}

/**
 * `--poll-once --expect-head <sha>`: a single settle read instead of a blocking wait. Both halves
 * are mandatory together — a poll that does not say which head it is polling is the same coin
 * flip `--wait` was built to remove — and it cannot be combined with `--wait`.
 *
 * @param {string[]} argv
 * @returns {{pollOnce: boolean, expectHead: string | null}}
 */
function parsePollOnce(argv) {
  // `--poll-once=true` (or any `=` spelling) is NOT the flag. Silently ignoring it would drop the
  // caller into a plain merge with no head pin and no exit-3 contract — fail closed instead.
  const misspelt = argv.find((a) => a.startsWith('--poll-once='))
  if (misspelt) {
    throw new UsageError(
      `${USAGE}\n--poll-once takes no value; got "${misspelt}" (write --poll-once)`
    )
  }
  const pollOnce = argv.includes('--poll-once')
  const inline = argv.find((a) => a.startsWith('--expect-head='))
  const i = argv.indexOf('--expect-head')
  let expectHead = null
  if (inline) expectHead = inline.slice('--expect-head='.length)
  else if (i !== -1) expectHead = argv[i + 1] ?? ''
  if (expectHead !== null) {
    expectHead = expectHead.trim().toLowerCase()
    if (!/^[0-9a-f]{40}$/.test(expectHead)) {
      throw new UsageError(
        `${USAGE}\n--expect-head needs a full 40-hex commit SHA, got "${expectHead}"`
      )
    }
  }
  if (pollOnce && expectHead === null) {
    throw new UsageError(
      `${USAGE}\n--poll-once requires --expect-head <sha> (the head you verified)`
    )
  }
  if (!pollOnce && !argv.includes('--observe-ci-once') && expectHead !== null) {
    throw new UsageError(`${USAGE}\n--expect-head is only meaningful with --poll-once`)
  }
  if (pollOnce && parseWaitMinutes(argv) !== null) {
    throw new UsageError(
      `${USAGE}\n--poll-once and --wait are exclusive: poll once, or block for the budget`
    )
  }
  return { pollOnce, expectHead }
}

/**
 * `--require <name>` supplies an additional required context. The policy merge happens later;
 * parsing only turns the operator's exact spelling into the same shape as a ruleset check. An
 * empty value is never equivalent to an empty policy.
 *
 * @param {string[]} argv
 * @returns {RequiredCheck[]}
 */
function parseExplicitRequirements(argv) {
  /** @type {RequiredCheck[]} */
  const checks = []
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument !== '--require' && !argument.startsWith('--require=')) continue
    const inline = argument.startsWith('--require=')
    const value = inline ? argument.slice('--require='.length) : argv[index + 1]
    if (!value || value.startsWith('--') || value.trim() === '') {
      throw new UsageError(`${USAGE}\n--require needs a non-empty check name`)
    }
    checks.push({ context: value.trim(), integrationId: null })
    if (!inline) index += 1
  }
  return checks
}

/**
 * The bare `--wait` budget has to outlast one CI run. On 2026-10-01 verify-local on the single
 * self-hosted runner took ~50 min (run 36770519026: static 12 + vitest 20 + e2e/build), and the old
 * 45 stopped the queue twice with the PR turning green minutes later (followup #20).
 */
export const DEFAULT_WAIT_MINUTES = 90

/** `--wait` → default budget; `--wait=90` / `--wait 90` → explicit minutes; absent → null. */
export function parseWaitMinutes(argv) {
  const inline = argv.find((a) => a.startsWith('--wait='))
  if (inline) {
    const n = Number(inline.slice('--wait='.length))
    if (!Number.isFinite(n) || n <= 0)
      throw new UsageError(`--wait needs positive minutes, got ${inline}`)
    return n
  }
  const i = argv.indexOf('--wait')
  if (i === -1) return null
  const next = argv[i + 1]
  if (next && !next.startsWith('--')) {
    const n = Number(next)
    if (!Number.isFinite(n) || n <= 0)
      throw new UsageError(`--wait needs positive minutes, got ${next}`)
    return n
  }
  return DEFAULT_WAIT_MINUTES
}

/**
 * @typedef {object} RequiredCheck
 * @property {string} context
 * @property {number|null} integrationId
 */

/**
 * 本 runner 自己要求的 check，**不管 ruleset 有沒有列**。
 *
 * 2026-08-01：`pr-scope`（Authorized scope gate）從 `verify-local` 拆出來變成
 * 獨立 workflow 之後，它不在 main ruleset 的 required 清單裡——所以它紅燈時
 * 這支 runner 照樣會合。Codex 實測：`pr-scope=FAILURE` 時 `--check-only`
 * 仍回 `OK #937`。
 *
 * 正解本來是把它加進 ruleset，但**這個方案改不了**：REST 與 GraphQL mutation
 * 都回「Upgrade to GitHub Pro or make this repository public」。ruleset 讀得到、
 * 寫不了。
 *
 * 所以把下限放在這裡。**這擋不住從 GitHub 網頁按 Merge**——那條路我們管不到；
 * 本 repo 的紀律是合併一律走 `npm run pr:merge`，這條下限守的是那條路。
 *
 * `integrationId` 15368 = GitHub Actions app，跟 ruleset 對 `verify-local`
 * 綁的是同一個。**不要把它拿掉**：沒有它，任何 GitHub App 都能 post 一個叫
 * `pr-scope` 的綠燈來滿足下限——包括在 scope gate 真的紅燈時 post 一個假的。
 *
 * ## 加新 context 之前先讀這段：會產生一個死結窗口
 *
 * GitHub 的 `pull_request` workflow 讀的是 **PR head commit** 上的 workflow 檔。
 * 所以在 `pr-scope.yml` 合進 main 之後、其他 PR rebase 之前，那些 PR 的 head
 * 沒有這個檔案，GitHub 就不會跑它，check 永遠不會出現，這裡會一路拒絕。
 *
 * 解法是操作順序，不是程式碼 fallback：對每支開著的 PR
 * `git rebase origin/main && git push --force-with-lease`，等 `pr-scope` 跑完再合。
 * **不要加「head 沒有這個 workflow 就跳過」的邏輯**——那等於讓人靠「不帶 gate」
 * 來繞過 gate（Qwen review #937 F3）。
 *
 * @type {readonly RequiredCheck[]}
 */
export const LOCAL_REQUIRED_CHECKS = Object.freeze([
  // PD-23: deferred heavy CI must remain required even when the remote policy is incomplete.
  Object.freeze({ context: 'verify-local', integrationId: 15368 }),
  Object.freeze({ context: 'pr-scope', integrationId: 15368 }),
])

/**
 * Main's local floor must not leak into repositories whose rulesets define different checks.
 * @param {string} repository
 * @returns {readonly RequiredCheck[]}
 */
export function localRequiredChecks(repository) {
  return repository.toLowerCase() === DEFAULT_REPOSITORY.toLowerCase() ? LOCAL_REQUIRED_CHECKS : []
}

/**
 * ruleset 的清單 ∪ 本地下限 ∪ 明文 `--require`。
 * **同名時取比較嚴的那個 App 綁定，不是無條件用 ruleset 的。**
 *
 * 第一版寫「同名以 ruleset 為準」，因為它是 GitHub 真正會擋的那份。那是錯的：
 * ruleset 的 required check 在 GitHub UI 加的時候，來源預設是 **Any source**
 * （`integrationId: null`）。所以有人把 `pr-scope` 加進 ruleset 的那一刻，
 * 這裡就會拿 `{context:'pr-scope', integrationId:null}` **覆蓋掉**本地釘死的
 * `15368`——本來是加強保護的動作，反而把 App 綁定拆了，任何 App 貼一個叫
 * `pr-scope` 的假綠燈都過得去。
 *
 * 正確的合併語意是「取嚴的」：ruleset 有綁 App 就用它的（那是權威），
 * ruleset 沒綁而本地有，就保留本地的。兩邊都綁但綁不同 App 是設定衝突，
 * 不猜——直接拋出來讓人去看。
 *
 * @param {readonly RequiredCheck[]} fromRuleset
 * @param {readonly RequiredCheck[]} localChecks
 * @returns {RequiredCheck[]}
 */
export function mergeRequiredChecks(fromRuleset, localChecks = LOCAL_REQUIRED_CHECKS) {
  const merged = new Map(fromRuleset.map((check) => [check.context, check]))
  for (const local of localChecks) {
    const existing = merged.get(local.context)
    if (!existing) {
      merged.set(local.context, local)
      continue
    }
    if (existing.integrationId == null) {
      // ruleset 收錄了它但沒綁來源 → 保留本地釘的 App，不要退化成 Any source。
      merged.set(local.context, { context: local.context, integrationId: local.integrationId })
      continue
    }
    if (local.integrationId != null && existing.integrationId !== local.integrationId) {
      throw new PolicyConflictError(
        `required check "${local.context}" 的 App 綁定衝突：` +
          `ruleset 說 ${existing.integrationId}，本地下限說 ${local.integrationId}。` +
          '不猜哪個對——先確認 ruleset 的設定，再改 LOCAL_REQUIRED_CHECKS。'
      )
    }
  }
  return [...merged.values()]
}

/**
 * Required status checks, including their expected App when the ruleset binds one.
 *
 * The answer is either a COMPLETE ruleset projection (possibly with zero checks — the "valid empty
 * policy" `--require` may fill) or a thrown `MergePrReadError`. Nothing in between: a failed read,
 * a malformed answer, or a second page is never turned into "no policy" (design C‴／C⁗).
 *
 * @param {string} repository
 * @param {import('./lib/gh-projected.mjs').ReadClock} clock
 * @returns {RequiredCheck[]}
 */
export function requiredChecks(repository, clock) {
  const [owner, name] = repository.split('/')
  // first:100 + pageInfo on both connections: a policy that does not fit one page is refused below,
  // not silently truncated (the old first:10 / first:30 cut the 11th ruleset and the 31st rule).
  const query = `
    query($owner:String!, $name:String!) {
      repository(owner:$owner, name:$name) {
        rulesets(first:100) {
          pageInfo { hasNextPage }
          nodes {
            enforcement
            rules(first:100) {
              pageInfo { hasNextPage }
              nodes {
                parameters {
                  __typename
                  ... on RequiredStatusChecksParameters {
                    requiredStatusChecks { context integrationId }
                  }
                }
              }
            }
          }
        }
      }
    }`
  const what = 'ruleset（GraphQL）'
  const { data } = readProjected(
    ['api', 'graphql', '-F', `owner=${owner}`, '-F', `name=${name}`, '-f', `query=${query}`],
    RULESETS,
    clock,
    what
  )
  const { rulesets } = data.repository
  if (rulesets.pageInfo.hasNextPage) {
    throw new ResponseShapeError(`${what}：ruleset 超過一頁，沒讀完不判`)
  }
  /** @type {Map<string, RequiredCheck>} */
  const checks = new Map()
  for (const ruleset of rulesets.nodes) {
    if (ruleset.rules.pageInfo.hasNextPage) {
      throw new ResponseShapeError(`${what}：某個 ruleset 的規則超過一頁，沒讀完不判`)
    }
    // Only an explicit DISABLED／EVALUATE is skipped; the schema already rejected anything else.
    if (ruleset.enforcement !== 'ACTIVE') continue
    for (const rule of ruleset.rules.nodes) {
      const parameters = rule.parameters
      if (parameters === null || parameters.__typename !== 'RequiredStatusChecksParameters')
        continue
      for (const { context, integrationId } of parameters.requiredStatusChecks) {
        const previous = checks.get(context)
        if (previous && previous.integrationId !== integrationId) {
          throw new PolicyConflictError(
            `required policy has conflicting expected Apps for "${context}": ` +
              `${previous.integrationId ?? 'unbound'} vs ${integrationId ?? 'unbound'}`
          )
        }
        checks.set(context, { context, integrationId })
      }
    }
  }
  return [...checks.values()]
}

/** @param {string | null} value a TIMESTAMP leaf: null or a string Date.parse accepts */
function timestamp(value) {
  return value === null ? Number.NEGATIVE_INFINITY : Date.parse(value)
}

/**
 * Select an authoritative latest record without trusting REST array order.
 * `completed_at` is the primary key requested by the policy. An incomplete rerun has no
 * completion time, so its `started_at` is used instead; otherwise a newer in-progress rerun could
 * be hidden behind an older success. Numeric ID is the deterministic final tie-break. Every value
 * here is already projected (TIMESTAMP / SAFE_INT), so nothing is coerced.
 *
 * @template {{ id: number }} T
 * @param {readonly T[]} records
 * @param {(record: T) => (string | null)[]} timeValues
 * @returns {T | undefined}
 */
function selectLatest(records, timeValues) {
  return [...records].sort((left, right) => {
    const leftTimes = timeValues(left)
    const rightTimes = timeValues(right)
    const maxLength = Math.max(leftTimes.length, rightTimes.length)
    for (let index = 0; index < maxLength; index += 1) {
      const leftTime = timestamp(leftTimes[index] ?? null)
      const rightTime = timestamp(rightTimes[index] ?? null)
      if (leftTime !== rightTime) return rightTime > leftTime ? 1 : -1
    }
    return right.id - left.id
  })[0]
}

/**
 * Block until every required context has SETTLED on `head` — nothing more.
 *
 * Deliberately narrow: this decides only "has it finished?", never "did it pass?". The pass/fail
 * rules below are subtle (same-name reruns, expected-app matching, commit statuses shadowing
 * check-runs) and must have exactly one home. A waiter that re-derives them becomes a second
 * source of truth that drifts — the same shape as four `normalizePortfolioId` copies with three
 * different contracts. So: settle here, judge there.
 *
 * The identity binding is the point. `head` and `baseHead` are captured before waiting. If the
 * PR's head moves (a push, a rebase), or the base moves underneath the same head, we abort rather
 * than spend the rest of the budget on a verdict that cannot be used. Answering "is it green?"
 * without answering "green on what?" is how a pre-rebase run gets accepted as the verdict for a
 * post-rebase branch — which happened twice in one session before this existed.
 *
 * Watching `baseRefOid` is not a second ancestor predicate. It is a cheap identity tripwire on the
 * GitHub poll already made for `headRefOid`; the exact ancestor decision remains exclusively in
 * `checkBaseAncestor`, which runs before and after this wait.
 *
 * The budget is the command's single clock (design B), not a deadline of its own. The loop catches
 * NOTHING: a read that fails (after its own bounded retry) ends the command through the top-level
 * REFUSED exit, so a malformed answer can never be mistaken for "still pending".
 *
 * @param {import('./lib/gh-projected.mjs').ReadClock} clock
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function waitForSettled(
  pr,
  repository,
  head,
  base,
  baseHead,
  required,
  clock,
  // Tests drive this to 0 so a poll loop does not cost wall-clock; production never sets it.
  sleepSeconds = Number(process.env.MERGE_PR_WAIT_SLEEP_SECONDS ?? 30),
  // The ONLY settle oracle. Injectable so a test can prove the loop never reads GitHub on its
  // own: re-inlining the old poll here would leave the injected oracle uncalled and go red.
  pollImpl = pollSettledOnce
) {
  const names = required.map((r) => r.context).join(', ')
  console.log(`[merge-pr] --wait: ${names} on ${head.slice(0, 8)}, budget ${clock.label}`)

  for (;;) {
    const once = pollImpl(pr, repository, head, base, baseHead, required, clock)
    if (once.state === 'refused') return { ok: false, reason: once.reason }
    if (once.state === 'settled') return { ok: true }

    if (clock.remainingMs() <= 0) {
      return {
        ok: false,
        reason: `budget ${clock.label} exhausted; still unsettled: ${once.unsettled.join(', ')}`,
      }
    }
    clock.sleep(sleepSeconds)
  }
}

/**
 * ONE read of the settle oracle: identity tripwire (head/base moved → refused), then the
 * check-run status of every required context on this exact head. `--wait` loops over this;
 * `--poll-once` calls it exactly once. There is deliberately no second oracle — both modes see
 * the same three outcomes, so a poll cannot be "more lenient" than a wait.
 *
 * Both reads are projected (PR_IDENTITY, CHECK_RUNS): a head or base that is not a 40-hex SHA, or a
 * `check_runs` that is not an array of well-typed runs, is a ResponseShapeError — never "moved",
 * never "pending".
 *
 * @param {import('./lib/gh-projected.mjs').ReadClock} clock
 * @returns {{state: 'settled'} | {state: 'pending', unsettled: string[]} | {state: 'refused', reason: string}}
 */
export function pollSettledOnce(pr, repository, head, base, baseHead, required, clock) {
  const identity = readProjected(
    prArgs(repository, ['pr', 'view', pr, '--json', 'headRefOid,baseRefOid']),
    PR_IDENTITY,
    clock,
    'wait 身分（pr view headRefOid,baseRefOid）'
  )
  const nowHead = identity.headRefOid
  if (nowHead !== head) {
    return {
      state: 'refused',
      reason:
        `head moved while waiting: ${head.slice(0, 8)} → ${nowHead.slice(0, 8)}. ` +
        `Whatever finishes now belongs to a commit this wait never verified; re-run against the new head.`,
    }
  }

  const nowBase = identity.baseRefOid
  if (
    nowBase !== baseHead &&
    !(repository === DEFAULT_REPOSITORY && base === 'main' && optimisticPolicyEnabled())
  ) {
    return {
      state: 'refused',
      reason:
        `base moved while waiting: ${baseHead.slice(0, 8)} → ${nowBase.slice(0, 8)}. ` +
        `This head may no longer contain origin/${base}; stop now instead of spending the rest ` +
        `of the CI budget. Rebase onto origin/${base}, push, then rerun this command.`,
    }
  }

  const { check_runs: allRuns, total_count: runCount } = readProjected(
    ['api', `repos/${repository}/commits/${head}/check-runs?filter=all&per_page=100`],
    CHECK_RUNS,
    clock,
    'wait check-runs'
  )
  assertCompleteInventory(allRuns, runCount, 'wait check-runs')
  const unsettled = required.filter(({ context }) => {
    const named = allRuns.filter((run) => run.name === context)
    // No run yet counts as unsettled: CI may not have registered the check on this SHA. The
    // budget (or the caller's next poll), not an optimistic read, is what ends the wait.
    return named.length === 0 || named.some((run) => run.status !== 'completed')
  })
  if (unsettled.length === 0) return { state: 'settled' }
  return { state: 'pending', unsettled: unsettled.map((u) => u.context) }
}

/** Block the process without pulling in a timer library. */
function sleepSync(seconds) {
  spawnSync(process.execPath, ['-e', `setTimeout(()=>{}, ${seconds * 1000})`], { stdio: 'ignore' })
}

/** UNKNOWN 最多再讀幾次；每次間隔秒數（測試設 0） */
export const MERGE_STATE_REREADS = 6
const MERGE_STATE_REREAD_SECONDS = Number(process.env.MERGE_PR_MERGE_STATE_SLEEP_SECONDS ?? 5)

/**
 * GitHub 已知、而且本工具一向放行的 mergeStateStatus（其他已知值 CONFLICTING／DIRTY／BLOCKED／BEHIND／
 * UNKNOWN 拒絕）。用允許清單：沒見過的值拒絕——舊寫法用 String() 轉了再比拒絕清單，`undefined` 會變成
 * 字串 "undefined" 而放行（Codex #28 R2）。缺欄位與 null 現在在投影（MERGE_STATE）就是形狀錯（#1139）。
 */
const MERGEABLE_STATES = new Set(['CLEAN', 'HAS_HOOKS', 'UNSTABLE', 'DRAFT'])

/**
 * 判定前重讀 GitHub 的 mergeStateStatus（followups #28）。GitHub 是 lazy 算這個值的：剛 push 的
 * head、剛跑完的 check，讀到的常是 UNKNOWN。讀到 UNKNOWN 就隔幾秒重讀，最多 MERGE_STATE_REREADS
 * 次；其他狀態照實回傳，不重讀。讀取失敗不在這裡接（#1139）：錯誤往上丟，由頂層出口拒絕；睡眠走
 * 同一個 clock。
 * @param {string} pr @param {string} repository
 * @param {import('./lib/gh-projected.mjs').ReadClock} clock
 * @returns {{headRefOid: string, mergeStateStatus: string, reads: number}}
 */
export function readMergeState(pr, repository, clock) {
  for (let reads = 1; ; reads++) {
    const fresh = readProjected(
      prArgs(repository, ['pr', 'view', pr, '--json', 'headRefOid,mergeStateStatus']),
      MERGE_STATE,
      clock,
      '判定前重讀 mergeStateStatus'
    )
    if (fresh.mergeStateStatus !== 'UNKNOWN' || reads > MERGE_STATE_REREADS) {
      return { headRefOid: fresh.headRefOid, mergeStateStatus: fresh.mergeStateStatus, reads }
    }
    clock.sleep(MERGE_STATE_REREAD_SECONDS)
  }
}

/** Shared exact-head verdict for individual and batch PRs; policy and reads fail closed.
 * @param {string} repository @param {string} head
 * @param {RequiredCheck[]} required @param {import('./lib/gh-projected.mjs').ReadClock} clock
 */
export function verifyRequiredChecks(repository, head, required, clock) {
  const { check_runs: allRuns, total_count: runCount } = readProjected(
    ['api', `repos/${repository}/commits/${head}/check-runs?filter=all&per_page=100`],
    CHECK_RUNS,
    clock,
    '判定 check-runs'
  )
  assertCompleteInventory(allRuns, runCount, '判定 check-runs')
  // per_page=100: the endpoint's default page is 30 contexts
  const { statuses: allStatuses, total_count: statusCount } = readProjected(
    ['api', `repos/${repository}/commits/${head}/status?per_page=100`],
    COMBINED_STATUS,
    clock,
    '判定 commit status'
  )
  assertCompleteInventory(allStatuses, statusCount, '判定 commit status')

  return evaluateRequiredCheckInventory(head, required, allRuns, allStatuses)
}

/** Same verdict over already projected inventories; fixtures use this without replacing the read boundary. */
export function evaluateRequiredCheckInventory(head, required, allRuns, allStatuses) {
  const failures = []
  const details = []
  for (const { context, integrationId } of required) {
    const sameNameRuns = allRuns.filter((run) => run.name === context)
    const matchingAppRuns =
      integrationId === null
        ? sameNameRuns
        : sameNameRuns.filter((run) => run.app !== null && run.app.id === integrationId)
    const sameNameStatuses = allStatuses.filter((status) => status.context === context)

    if (integrationId === null) {
      details.push(`required check "${context}"：此 context 未綁 app，無法驗來源`)
    } else if (matchingAppRuns.length === 0) {
      const observedApps = [
        ...new Set(sameNameRuns.flatMap((run) => (run.app === null ? [] : [run.app.id]))),
      ]
      failures.push(
        `required check "${context}" has no run from expected app ${integrationId} on ` +
          `${head.slice(0, 8)} (observed app(s): ${observedApps.join(', ') || 'none'})`
      )
    }

    // An attempt that has not finished is the newest word on this check, whatever the timestamps say: a re-run queued
    // after an old success has neither started_at nor completed_at, so choosing "the latest" by time picked the old
    // success, judged green and merged (followups #31; Codex #1139 R27 witness, on this commit's parent too). Same
    // definition as the wait's "not settled": any matching run whose status is not completed.
    const unfinished = matchingAppRuns.filter((run) => run.status !== 'completed')
    const selectedRun =
      unfinished.length > 0
        ? undefined
        : selectLatest(matchingAppRuns, (run) => [
            run.completed_at ?? run.started_at,
            run.started_at,
          ])
    if (unfinished.length > 0)
      failures.push(
        `required check "${context}" has ${unfinished.length} attempt(s) not finished on ` +
          `${head.slice(0, 8)} (${unfinished.map((run) => `id=${run.id} ${run.status}`).join(', ')}; ` +
          `need every attempt completed)`
      )
    if (selectedRun) {
      const got = `${selectedRun.status}/${selectedRun.conclusion ?? '-'}`
      if (sameNameRuns.length > 1) {
        const sourceDetail =
          integrationId === null
            ? ''
            : `（expected app ${integrationId} 符合 ${matchingAppRuns.length} 筆）`
        details.push(
          `required check "${context}" 同名 ${sameNameRuns.length} 筆${sourceDetail}，` +
            `取最新 id=${selectedRun.id} (${got})`
        )
      }
      if (selectedRun.status !== 'completed' || selectedRun.conclusion !== 'success') {
        failures.push(
          `required check "${context}" is ${got} on ${head.slice(0, 8)} ` +
            `(need completed/success)`
        )
      }
    }

    const selectedStatus = selectLatest(sameNameStatuses, (status) => [
      status.updated_at ?? status.created_at,
      status.created_at,
    ])
    if (selectedStatus) {
      if (sameNameStatuses.length > 1) {
        details.push(
          `commit status "${context}" 同名 ${sameNameStatuses.length} 筆，` +
            `取最新 id=${selectedStatus.id} (${selectedStatus.state})`
        )
      }
      if (selectedStatus.state !== 'success') {
        failures.push(
          `commit status "${context}" is ${selectedStatus.state} on ` +
            `${head.slice(0, 8)} (need success)`
        )
      }
    }

    // This exact-head inventory is also the spelling validation for `--require`. A typo such as
    // `tests` when only `test` exists reaches this branch and is ABSENT; a second, preflight name
    // lookup would query the same source and risk drifting into a different definition.
    if (integrationId === null && matchingAppRuns.length === 0 && sameNameStatuses.length === 0) {
      failures.push(`required context "${context}" is ABSENT on ${head.slice(0, 8)}`)
    }
  }
  return { failures, details, runs: allRuns, statuses: allStatuses }
}

export function readRequiredPolicy(repository, explicitRequirements, clock) {
  const failures = [],
    details = []
  const fromRuleset = requiredChecks(repository, clock)
  const rulesetPolicyEmpty = fromRuleset.length === 0
  if (rulesetPolicyEmpty && explicitRequirements.length === 0) {
    // 零筆＝ruleset 投影讀完、形狀全對、沒有下一頁，但沒有任何 required check（jcv-self-media 目前
    // 的 GraphQL 形狀）。這不能退化成「看到任一綠 check 就算」：沒有一份 server-declared required
    // set，就不知道 exact-SHA 驗證應涵蓋什麼。
    // **這個判斷要在併入本地下限之前**，否則 main 的本地下限會讓「ruleset 是空的」
    // 看起來像「有 required check」。custom repo 也不繼承 main 的 pr-scope 下限。
    failures.push(
      `could not read any required status check from the ruleset for ${repository} ` +
        '(no required checks were exposed; this may be a GitHub plan limitation). ' +
        'Refusing to guess; pass --require <name> once for every required check.'
    )
  } else if (rulesetPolicyEmpty) {
    details.push(
      `ruleset for ${repository} was read completely but declares no required check ` +
        '(this may be a GitHub plan limitation); ' +
        `enforcing explicit policy: ${explicitRequirements.map((check) => check.context).join(', ')}`
    )
  }
  const localRequirements = localRequiredChecks(repository)
  // Explicit policy fills an EMPTY policy, never replaces a known one: when the ruleset declares
  // checks all three sources are unioned; when it declares none, explicit names still union with
  // this repository's local floor. Therefore `--require test` cannot erase `verify-local`,
  // `pr-scope`, or any future server/local requirement.
  const required =
    rulesetPolicyEmpty && explicitRequirements.length === 0
      ? []
      : mergeRequiredChecks(fromRuleset, [...localRequirements, ...explicitRequirements])
  return { required, fromRuleset, localRequirements, failures, details }
}

/** A failure verdict is authoritative; classification only decides whether to wait. */
export function classifyCiObservation(head, required, verdict) {
  if (!verdict.failures.length) return 'success'
  for (const { context, integrationId } of required) {
    const named = verdict.runs.filter((r) => r.name === context)
    const matching = named.filter((r) => integrationId === null || r.app?.id === integrationId)
    if (named.length && !matching.length) return 'refused'
    if (!matching.some((r) => r.status !== 'completed')) {
      const selected = selectLatest(matching, (r) => [r.completed_at ?? r.started_at, r.started_at])
      if (selected && selected.conclusion !== 'success') return 'refused'
    }
    const status = selectLatest(
      verdict.statuses.filter((r) => r.context === context),
      (r) => [r.updated_at ?? r.created_at, r.created_at]
    )
    if (status && !['success', 'pending'].includes(status.state)) return 'refused'
  }
  return 'pending'
}

function observeCi(options, head, baseHead, clock) {
  const policy = readRequiredPolicy(options.repository, options.explicitRequirements, clock)
  if (policy.failures.length) {
    printCiObservation('refused', {
      ...options,
      head,
      baseHead,
      required: policy.required,
      reason: policy.failures.join('; '),
    })
    return 1
  }
  const verdict = verifyRequiredChecks(options.repository, head, policy.required, clock)
  const identity = readProjected(
    prArgs(options.repository, ['pr', 'view', options.pr, '--json', 'headRefOid,baseRefOid']),
    PR_IDENTITY,
    clock,
    'CI observation identity'
  )
  const status =
    identity.headRefOid !== head ? 'refused' : classifyCiObservation(head, policy.required, verdict)
  printCiObservation(status, {
    ...options,
    head,
    baseHead,
    required: policy.required,
    verdict,
    reason:
      identity.headRefOid !== head
        ? 'head moved during CI observation'
        : verdict.failures.join('; '),
  })
  return status === 'success' ? 0 : status === 'pending' ? EXIT_PENDING : 1
}

/** @param {ReturnType<typeof parseArgs>} options */
function main(options) {
  const {
    pr,
    repository,
    explicitRequirements,
    checkOnly,
    admin,
    waitMinutes,
    pollOnce,
    expectHead,
    overlapReceipt,
    observeCiOnce,
    deadline,
    laneGeneration,
  } = options
  const failures = []
  const details = []
  let lastVerdict

  // One deadline for the whole command, before the first GitHub read (design B).
  const clock =
    deadline !== null
      ? createClock(0, `--deadline ${deadline}`, deadline)
      : waitMinutes !== null
        ? createClock(waitMinutes * 60_000, `--wait ${waitMinutes} 分鐘`)
        : createClock(READ_BUDGET_SECONDS * 1000, `${READ_BUDGET_SECONDS} 秒（沒有 --wait）`)

  const localRepository = checkLocalRepository(repository)
  if (!localRepository.ok) {
    refuse(`#${pr} (${repository})`, [localRepository.reason])
  }

  // An activated P1 policy cannot be used by an old shell or foreign checkout
  // without the shared healthy watch, including the strict ancestor case.
  if (!observeCiOnce) {
    const initialSafety = acquireMergeSafety(repository)
    initialSafety.release()
  }

  if (checkOnly) printConventionNotice(repository)

  const view = readProjected(
    prArgs(repository, [
      'pr',
      'view',
      pr,
      '--json',
      'headRefOid,baseRefName,headRefName,state,mergeable,mergeStateStatus',
    ]),
    PR_VIEW,
    clock,
    '起手 pr view'
  )

  const head = view.headRefOid
  const base = view.baseRefName
  const label = `#${pr} (${view.headRefName} → ${base}, head ${head.slice(0, 8)})`
  const refuseBase = (result) => {
    if (overlapReceipt && result.overlapProof) {
      try {
        saveState(overlapReceipt, {
          schema: 'optimistic-overlap-refusal/v1',
          repo: repository,
          pr: Number(pr),
          head,
          main: result.baseHead,
          base,
          branch: view.headRefName,
          proof: result.overlapProof,
        })
      } catch (error) {
        throw new OverlapReceiptError(String(error))
      }
    }
    refuse(label, [result.reason])
  }

  if (observeCiOnce) {
    if (view.state !== 'OPEN' || (expectHead !== null && head !== expectHead)) {
      printCiObservation('refused', {
        ...options,
        head,
        baseHead: null,
        required: [],
        reason: 'PR state/head differs from observation request',
      })
      process.exit(1)
    }
    process.exit(observeCi(options, head, null, clock))
  }

  // A terminal PR cannot become mergeable while this command waits. Stop before policy/CI I/O.
  if (view.state !== 'OPEN') {
    refuse(label, [`PR #${pr} is ${view.state}, not OPEN`])
  }

  // --poll-once binds to the head the CALLER verified, not whatever GitHub shows now. A push
  // between two polls would otherwise let this command report on a commit nobody looked at.
  if (expectHead !== null && head !== expectHead) {
    refuse(label, [
      `PR head is ${head.slice(0, 8)} but --expect-head named ${expectHead.slice(0, 8)}; ` +
        `the head moved since you verified it. Re-verify the new head, then poll again with it.`,
    ])
  }

  // Phase 1 · fail fast before waiting. A green result on an already-stale head is unusable.
  const beforeWait = checkBaseAncestor(base, head, repository)
  if (!beforeWait.ok) {
    refuseBase(beforeWait)
  }
  let baseHead = beforeWait.baseHead

  // 2 · required checks must be SUCCESS on THIS head SHA, not merely "the PR looks green".
  // No try/catch here (#1139): a ruleset read that fails or is malformed refuses the whole command
  // through the top-level exit. Only a complete, valid projection with zero checks reaches the
  // "empty policy" branch below.
  const policy = readRequiredPolicy(repository, explicitRequirements, clock)
  const { required, fromRuleset, localRequirements } = policy
  failures.push(...policy.failures)
  details.push(...policy.details)
  if (required.length === 0) {
    // 已經在上面記過原因了
  } else {
    // Phase 2 · wait on the exact head/base identities. The pass/fail verdict below is unchanged.
    if (waitMinutes !== null) {
      const waited = waitForSettled(pr, repository, head, base, baseHead, required, clock)
      if (!waited.ok) {
        console.error(`[merge-pr] REFUSED #${pr} — ${waited.reason}`)
        process.exit(1)
      }
    } else if (pollOnce) {
      // Same oracle as --wait, read exactly once. Pending is not a refusal: exit 3, merge nothing,
      // and let the caller's monitor invoke this again. Settled falls through to the unchanged
      // verdict path below (which re-reads the runs and re-checks the ancestor predicate). A read
      // failure is not pending: it leaves through the top-level exit with 1, never 3.
      const once = pollSettledOnce(pr, repository, head, base, baseHead, required, clock)
      if (once.state === 'refused') {
        console.error(`[merge-pr] REFUSED #${pr} — ${once.reason}`)
        process.exit(1)
      }
      if (once.state === 'pending') {
        console.log(
          `[merge-pr] PENDING #${pr} — still unsettled on ${head.slice(0, 8)}: ${once.unsettled.join(', ')} (nothing merged; poll again)`
        )
        process.exit(EXIT_PENDING)
      }
      console.log(`[merge-pr] --poll-once: required checks settled on ${head.slice(0, 8)}`)
    }
    const verdict = verifyRequiredChecks(repository, head, required, clock)
    lastVerdict = verdict
    failures.push(...verdict.failures)
    details.push(...verdict.details)
  }

  // 3 · GitHub's own merge state, for the failure modes the two checks above do not cover.
  // 開頭那次 `pr view` 是在等 CI **之前**讀的：剛 push 的 head 那時常是 UNKNOWN，等完 CI 早就是
  // CLEAN。舊版拿等待前的舊值判，#1224（2026-10-01）就這樣在 CI 全綠後被拒（followups #28）。
  // 所以判定前重讀；head 在這段期間變了就拒絕——上面驗綠的是舊 head。
  const mergeState = readMergeState(pr, repository, clock)
  if (mergeState.headRefOid !== head) {
    refuse(label, [
      `PR head is now ${mergeState.headRefOid.slice(0, 8)}, but checks were verified on ` +
        `${head.slice(0, 8)}; re-run on the new head`,
    ])
  }
  if (mergeState.reads > 1) {
    details.push(`mergeStateStatus 讀了 ${mergeState.reads} 次（UNKNOWN 會隔幾秒重讀）`)
  }

  // Phase 3 · fetch and apply the same predicate again after the final check verdict and the
  // merge-state re-read. Putting this as close to OK/merge as possible narrows the remaining
  // client-side TOCTOU window. It used to run only after --wait/--poll-once; the re-read above can
  // add up to MERGE_STATE_REREADS × a few seconds to every path, so every path re-checks the base
  // (Codex #28 R2).
  // Hold the same lock as the independent compensation watch through the merge readback.
  // Without MERGE_SAFETY_STATE the current ancestor policy remains unchanged.
  const safetyLease = acquireMergeSafety(repository)
  process.once('exit', safetyLease.release)
  const afterWait = checkBaseAncestor(base, head, repository)
  if (!afterWait.ok) {
    refuseBase(afterWait)
  }
  baseHead = afterWait.baseHead

  const laneAdmission =
    repository === 'qw2811569/portfolio-dashboard'
      ? admitLane({
          pr: Number(pr),
          head,
          main: baseHead,
          preflight: true,
          generation: laneGeneration,
        })
      : { assertLive() {}, remainingMs: () => Infinity, source: null }
  const refuseLaneKnown = (reasons, extra = []) => {
    if (!checkOnly) laneAdmission.rejectKnown?.(reasons.join('; '), safetyLease)
    refuse(label, reasons, extra)
  }
  let finalState = mergeState
  let useAdmin = admin
  if (afterWait.optimistic) {
    if (!safetyLease.armed) refuse(label, ['optimistic merge requires an armed safety lease'])
    const finalChecks = verifyRequiredChecks(repository, head, required, clock)
    lastVerdict = finalChecks
    failures.push(...finalChecks.failures)
    details.push(...finalChecks.details)
    finalState = readMergeState(pr, repository, clock)
    if (finalState.headRefOid !== head) refuseLaneKnown(['head moved before the optimistic merge'])
    const finalIdentity = readProjected(
      prArgs(repository, ['pr', 'view', pr, '--json', 'headRefOid,baseRefName,headRefName,state']),
      PR_VIEW,
      clock,
      'optimistic final PR identity'
    )
    if (
      finalIdentity.headRefOid !== head ||
      finalIdentity.baseRefName !== base ||
      finalIdentity.state !== 'OPEN'
    )
      refuseLaneKnown(['PR target/head/state changed before the optimistic merge'])
    useAdmin = admin || finalState.mergeStateStatus === 'BEHIND'
  }
  if (
    !MERGEABLE_STATES.has(finalState.mergeStateStatus) &&
    !(finalState.mergeStateStatus === 'BEHIND' && afterWait.optimistic)
  ) {
    failures.push(`mergeStateStatus is ${finalState.mergeStateStatus}`)
  }

  if (failures.length) {
    if (!checkOnly && laneAdmission.generation && !policy.failures.length && lastVerdict) {
      const state = classifyCiObservation(head, required, lastVerdict)
      if (state !== 'refused')
        throw new LaneRefusal(failures.join('; '), state === 'pending' ? EXIT_PENDING : 4)
    }
    refuseLaneKnown(failures, details)
  }

  // Before OK is printed (design B): a merge sent with almost no budget left could not be read
  // back, and an unconfirmed merge is exactly what this command must never report as done.
  if (!checkOnly && clock.remainingMs() < MERGE_MIN_REMAINING_MS) {
    refuse(
      label,
      [
        `剩餘預算不足 ${MERGE_MIN_REMAINING_MS / 1000} 秒，不送出合併（送出後要留時間讀回確認）；` +
          '加大 --wait 或稍後重跑',
      ],
      details
    )
  }

  console.log(`[merge-pr] OK ${label}`)
  console.log(
    afterWait.optimistic
      ? `  ✓ disjoint files from tested base ${afterWait.proof.base} to main ${baseHead}; main CI safety armed`
      : `  ✓ origin/${base} is an ancestor of the tested head`
  )
  // 把「誰在擋」標在每個 context 旁邊。以前這行只列名字，操作者在 merge 路徑上
  // 看到的是「兩個都綠」，沒有任何線索說 `pr-scope` 只有本工具擋、GitHub 端不擋
  // （Qwen review #937 F4：convention banner 只在 `--check-only` 印）。
  const localOnly = new Set(localRequirements.map((check) => check.context))
  // 用上面已經讀到的那一份，不要再問一次 GraphQL —— 兩次讀之間 ruleset 可能變，
  // 那會讓標註跟實際據以放行的清單對不起來。
  const fromRulesetContexts = new Set(fromRuleset.map((check) => check.context))
  console.log(
    `  ✓ required check(s) green on this exact SHA: ${required
      .map(({ context }) =>
        localOnly.has(context) && !fromRulesetContexts.has(context)
          ? `${context}（本工具擋，GitHub 端不擋）`
          : context
      )
      .join(', ')}`
  )
  for (const detail of details) console.log(`  · ${detail}`)

  if (checkOnly) {
    safetyLease.release()
    console.log('[merge-pr] --check-only: not merging.')
    return
  }

  // The ONE mutation. Its own timeout leaves the read-back a reserve; whatever it returns (success,
  // non-zero, timeout) the result is decided only by reading the PR back. Never sent twice.
  const mergeArgs = ['pr', 'merge', pr, '--squash', '--match-head-commit', head]
  if (useAdmin) mergeArgs.push('--admin')
  if (laneAdmission.generation) {
    const candidate = readProjected(
      prArgs(repository, ['pr', 'view', pr, '--json', 'headRefOid,body,state,baseRefName']),
      LANE_SOURCE,
      clock,
      'lane candidate approval identity'
    )
    if (
      candidate.headRefOid !== head ||
      candidate.state !== 'OPEN' ||
      candidate.baseRefName !== 'main' ||
      laneHash(candidate.body) !== laneAdmission.replacement?.bodyDigest
    )
      refuseLaneKnown(['lane candidate identity/approval changed before submission'])
    const latestPolicy = readRequiredPolicy(repository, explicitRequirements, clock)
    const latestChecks = verifyRequiredChecks(repository, head, latestPolicy.required, clock)
    if (stableDigest(latestPolicy.required) !== stableDigest(required))
      refuseLaneKnown(['required policy changed before lane activation'])
    if (
      latestPolicy.failures.length ||
      !latestPolicy.required.length ||
      latestChecks.failures.length
    ) {
      if (
        !latestPolicy.failures.length &&
        latestPolicy.required.length &&
        classifyCiObservation(head, latestPolicy.required, latestChecks) === 'pending'
      )
        throw new LaneRefusal('latest required checks are pending; no activation', EXIT_PENDING)
      refuseLaneKnown([...latestPolicy.failures, ...latestChecks.failures])
    }
    if (laneAdmission.source) {
      const source = laneAdmission.source
      const liveSource = readProjected(
        prArgs(repository, [
          'pr',
          'view',
          String(source.pr),
          '--json',
          'headRefOid,body,state,baseRefName',
        ]),
        LANE_SOURCE,
        clock,
        'lane source approval identity'
      )
      if (
        liveSource.headRefOid !== source.head ||
        laneHash(liveSource.body) !== source.bodyDigest ||
        liveSource.state !== 'OPEN' ||
        liveSource.baseRefName !== 'main'
      )
        refuseLaneKnown(['lane source identity/approval changed before submission'])
    }
    const finalCandidate = readProjected(
      prArgs(repository, ['pr', 'view', pr, '--json', 'headRefOid,body,state,baseRefName']),
      LANE_SOURCE,
      clock,
      'lane final candidate identity'
    )
    if (
      finalCandidate.headRefOid !== head ||
      finalCandidate.state !== 'OPEN' ||
      finalCandidate.baseRefName !== 'main' ||
      laneHash(finalCandidate.body) !== laneAdmission.replacement?.bodyDigest
    )
      refuseLaneKnown(['lane candidate identity/approval changed before submission'])
    const latestBase = checkBaseAncestor(base, head, repository)
    if (!latestBase.ok || latestBase.baseHead !== baseHead) {
      if (latestBase.baseHead && latestBase.baseHead !== baseHead) {
        laneAdmission.yieldKnown?.('main changed before lane activation/submission', safetyLease)
        throw new LaneRefusal('main changed before lane activation/submission', 5)
      }
      refuse(label, ['main read unverified before lane activation/submission'])
    }
    if (clock.remainingMs() < 45_000)
      refuse(label, ['lane admission requires 45 seconds readback budget'])
  }
  if (laneAdmission.generation && !safetyLease.armed)
    refuse(label, ['registered lane merge requires an armed safety lease'])
  laneAdmission.activate?.(safetyLease)
  laneAdmission.assertLive()
  if (laneAdmission.generation) new LaneStore().beginMerge(laneAdmission.generation, safetyLease)
  const mergeResult = ghMutate(prArgs(repository, mergeArgs), {
    timeoutMs: Math.max(
      1000,
      Math.min(clock.remainingMs(), laneAdmission.remainingMs()) - MERGE_READBACK_RESERVE_MS
    ),
  })
  const outcome = confirmMerged(pr, repository, clock)

  const unverified =
    `[merge-pr] gh pr merge 的原始回應（未驗證）：exit ${mergeResult.status ?? '—'}` +
    `${mergeResult.timedOut ? '（逾時中止）' : ''}｜${lastLine(mergeResult.stdout) || '（無 stdout）'}` +
    `｜${lastLine(mergeResult.stderr) || '（無 stderr）'}` +
    `${mergeResult.outputComplete ? '' : '（輸出不完整）'}`

  if (outcome.state === 'CLOSED') {
    console.error('[merge-pr] PR 已關閉，沒有合併')
    console.error(unverified)
    process.exit(1)
  }
  if (outcome.state === 'UNPROVEN') {
    if (laneAdmission.generation) {
      try {
        new LaneStore().stop(
          laneAdmission.generation,
          'unknown merge outcome; readback only',
          safetyLease
        )
      } catch (error) {
        console.error(`[merge-pr] unknown result quarantine unconfirmed: ${error.message}`)
      }
    }
    console.error(
      `[merge-pr] 合併結果未證實；不要重送，先只讀確認：gh pr view ${pr} --repo ${repository} --json state`
    )
    console.error(`[merge-pr] 原因：${outcome.reason}`)
    console.error(unverified)
    process.exit(1)
  }

  // Read back as MERGED: only now is gh's own output shown as output — byte for byte when it was kept whole, and
  // not a single fragment of it when it was not (Codex R27: the old trimEnd changed the original, and the exit-status
  // notice leaked a stderr line of an incomplete capture).
  if (mergeResult.status !== 0) {
    console.log(
      `[merge-pr] gh pr merge 回 exit ${mergeResult.status ?? '—'}` +
        `${mergeResult.timedOut ? '（逾時中止）' : ''}；讀回已是 MERGED，以讀回為準`
    )
  }
  if (mergeResult.outputComplete) {
    process.stdout.write(mergeResult.stdout)
    process.stderr.write(mergeResult.stderr)
  } else {
    console.log(
      mergeResult.timedOut
        ? '[merge-pr] gh pr merge 逾時被中止，輸出沒有完整保留；合併已由讀回確認'
        : '[merge-pr] gh pr merge 的輸出沒有完整保留（超過 16 MB 上限，或程序沒有正常結束）；合併已由讀回確認'
    )
  }
  if (laneAdmission.generation) {
    try {
      new LaneStore().complete(laneAdmission.generation, safetyLease)
    } catch (error) {
      console.error(
        `[merge-pr] MERGED but lane release unconfirmed; fixed expiry remains: ${error.message}`
      )
    }
  }
  safetyLease.release()
  console.log(`[merge-pr] MERGED ${label} → ${outcome.oid?.slice(0, 8) ?? '?'}`)
  console.log(
    `[merge-pr] 已驗 head=${head}、最後一次 ancestor 檢查的 base=${baseHead}；` +
      'base 若在最後一次檢查與 GitHub merge 之間前進，本工具仍無法偵測。'
  )
}

/**
 * Read-only confirmation after the single merge call (design E′). Up to AFTER_MERGE_READS reads
 * (OPEN may still be converging), each with the read retry, all on the same clock. This is the only
 * place that catches read errors: once the merge has been sent, a failed read means "unknown", and
 * must be reported as unproven — never as "did not merge", never as a reason to send it again.
 *
 * @param {string} pr @param {string} repository
 * @param {import('./lib/gh-projected.mjs').ReadClock} clock
 * @returns {{state: 'MERGED', oid: string | null} | {state: 'CLOSED'} | {state: 'UNPROVEN', reason: string}}
 */
function confirmMerged(pr, repository, clock) {
  try {
    for (let read = 1; ; read += 1) {
      const after = readProjected(
        prArgs(repository, ['pr', 'view', pr, '--json', 'state,mergeCommit']),
        AFTER_MERGE,
        clock,
        '合併後讀回'
      )
      if (after.state === 'MERGED') return { state: 'MERGED', oid: after.mergeCommit?.oid ?? null }
      if (after.state === 'CLOSED') return { state: 'CLOSED' }
      if (read >= AFTER_MERGE_READS) {
        return { state: 'UNPROVEN', reason: `讀回 ${read} 次仍是 OPEN` }
      }
      clock.sleep(AFTER_MERGE_SLEEP_SECONDS)
    }
  } catch (error) {
    if (error instanceof MergePrReadError) {
      return { state: 'UNPROVEN', reason: `${error.kind}：${error.message}` }
    }
    throw error
  }
}

/**
 * Top-level exit (design D). A usage mistake prints its message. Any `MergePrReadError` — transient
 * retries used up, budget gone, rate limit, permanent gh failure, launch failure, malformed
 * response, policy conflict — is one REFUSED line, exit 1. Anything else is a merge-pr bug.
 */
function run() {
  let options
  try {
    options = parseArgs()
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message)
      process.exit(1)
    }
    throw error
  }
  const timingProblems = timingEnvProblems()
  if (timingProblems.length) {
    for (const problem of timingProblems) console.error(`[merge-pr] ${problem}`)
    process.exit(1)
  }
  try {
    main(options)
  } catch (error) {
    if (options.observeCiOnce) {
      printCiObservation('unverified', {
        ...options,
        head: options.expectHead,
        required: [],
        reason: error.message,
      })
      process.exit(error.retryable === true ? 4 : 1)
    }
    if (error instanceof LaneRefusal) {
      console.error(`[merge-pr] REFUSED lane: ${error.message}`)
      process.exit(error.code)
    }
    if (error instanceof MergePrReadError) {
      console.error(`[merge-pr] REFUSED #${options.pr} — ${error.kind}：${error.message}`)
      process.exit(error.retryable === true ? 4 : 1)
    }
    console.error('[merge-pr] INTERNAL ERROR（merge-pr 程式故障，不是 GitHub 的回應）')
    console.error(error instanceof Error ? error.stack : error)
    process.exit(1)
  }
}

// import 進來只拿 `mergeRequiredChecks` / `LOCAL_REQUIRED_CHECKS` 這種純函式，
// 不要順便跑整套 CLI（沒有 `--pr` 會直接 throw usage）。測試因此得以直接
// 斷言合併語意，而不是只能透過 subprocess 觀察副作用。
const invokedDirectly = (() => {
  try {
    return realpathSync(argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (invokedDirectly) run()
