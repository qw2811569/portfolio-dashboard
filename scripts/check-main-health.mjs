#!/usr/bin/env node
// @ts-check
/** Bounded main-only preflight. List/rationale: docs/runbooks/merge-queue-main-health.md.
 * No PASS cache: every call checks one immutable SHA in a fresh detached worktree.
 * This is not full CI, PR scope validation, or permission to merge.
 */
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

const SCRIPT = fileURLToPath(import.meta.url)
export const MAIN_GATES = [
  ['node', 'scripts/check-doc-freshness-stamp.mjs'],
  ['node', 'scripts/check-decisions-indexed.mjs'],
  ['node', 'scripts/check-raw-number-ratchet.mjs', '--base', '$SHA'],
  ['node', 'scripts/check-hooks-wired.mjs'],
  ['node', 'scripts/check-global-tap-target-inventory.mjs'],
  ['node', 'scripts/check-workflow-readme-matches-ci.mjs'],
  [
    'node_modules/.bin/vitest',
    'run',
    'tests/scripts/check-pr-scope.test.mjs',
    'tests/scripts/preflight-pr-scope.test.mjs',
  ],
]
function run(bin, args, cwd, timeout = 120000) {
  const r = spawnSync(bin, args, { cwd, encoding: 'utf8', timeout, maxBuffer: 20 * 1024 * 1024 })
  return {
    status: r.status ?? 1,
    out: r.stdout || '',
    err: r.stderr || r.error?.message || '',
    errorCode: r.error?.code,
    signal: r.signal,
  }
}
function must(bin, args, cwd) {
  const r = run(bin, args, cwd)
  if (r.status !== 0) throw new Error(`${bin} ${args.join(' ')}: ${r.err || r.out}`)
  return r.out.trim()
}

// Keep this reporter in the trusted helper (already covered by queue tool identity).
// Vitest's built-in JSON reporter omits nested suite errors and unhandled errors.
// Preserve every task error, including beforeAll/afterAll, without parsing console text.
export default class MainHealthReporter {
  onInit(ctx) {
    this.outputFile = ctx.config.outputFile
  }
  onTestRunEnd(testModules, unhandledErrors, reason) {
    const errors = (items = []) => items.map(({ name, message }) => ({ name, message }))
    const task = (t) => ({
      name: t.name,
      state: t.result?.state || t.mode,
      errors: errors(t.result?.errors),
      children: (t.tasks || []).map(task),
    })
    writeFileSync(
      this.outputFile,
      JSON.stringify({
        schema: 'main-health-vitest/v1',
        complete: true,
        reason,
        unhandledErrors: errors(unhandledErrors),
        tasks: testModules.map((m) => task(m.task)),
      })
    )
  }
}

export function onlyVitestTimeouts(report) {
  if (
    report?.schema !== 'main-health-vitest/v1' ||
    report.complete !== true ||
    report.reason !== 'failed' ||
    !Array.isArray(report.unhandledErrors) ||
    report.unhandledErrors.length ||
    !Array.isArray(report.tasks) ||
    !report.tasks.length
  )
    return false
  let timeouts = 0
  const visit = (task, inheritedTimeout = false) => {
    if (
      !task ||
      !['pass', 'fail', 'skip', 'todo'].includes(task.state) ||
      !Array.isArray(task.errors) ||
      !Array.isArray(task.children)
    )
      return false
    for (const error of task.errors) {
      // Match the whole native message, not a mention in a test title, assertion,
      // stack, or log. Accept bare messages too; only the known Vitest hint may follow.
      const match = /^(Hook|Test) timed out in \d+ms/u.exec(error?.message || '')
      if (task.state !== 'fail' || error?.name !== 'Error' || !match) return false
      const type = match[1].toLowerCase()
      const bare = match[0]
      const hint = `.\nIf this is a long-running ${type}, pass a timeout value as the last argument or configure it globally with "${type}Timeout".`
      if (![bare, bare + '.', bare + hint].includes(error.message)) return false
      timeouts++
    }
    if (
      task.state === 'fail' &&
      !task.errors.length &&
      !inheritedTimeout &&
      !task.children.some((child) => child?.state === 'fail')
    )
      return false
    const hookTimeout = task.errors.some((error) => error.message.startsWith('Hook timed out in '))
    return task.children.every((child) => visit(child, inheritedTimeout || hookTimeout))
  }
  return report.tasks.every((task) => visit(task)) && timeouts > 0
}

export function runGates(sha, worktree, evidence, runner = run) {
  const checks = []
  for (const [i, gate] of MAIN_GATES.entries()) {
    const [bin, ...args] = gate.map((x) => (x === '$SHA' ? sha : x))
    const reportPath = bin === 'node_modules/.bin/vitest' ? join(evidence, 'vitest.json') : ''
    if (reportPath) {
      rmSync(reportPath, { force: true })
      args.push('--reporter=default', `--reporter=${SCRIPT}`, `--outputFile=${reportPath}`)
    }
    const command = [bin, ...args].join(' ')
    const r = runner(bin, args, worktree)
    const log = join(evidence, `${i + 1}.log`)
    writeFileSync(log, `${command}\n${r.out}\n${r.err}`)
    checks.push({ command, status: r.status, log, ...(reportPath ? { reportPath } : {}) })
    if (r.status !== 0) {
      const detail = r.err.trim() || r.out.trim() || `exit ${r.status}`
      const firstAssertion = detail
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 3)
        .join(' | ')
      const infrastructure =
        r.errorCode ||
        r.signal ||
        r.status !== 1 ||
        /\b(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ENOENT|EACCES|ENOSPC)\b|Cannot find (?:module|package)/u.test(
          detail
        )
      let timeoutOnly = false
      let reportedFailure = false
      if (reportPath) {
        try {
          const report = JSON.parse(readFileSync(reportPath, 'utf8'))
          reportedFailure =
            report?.schema === 'main-health-vitest/v1' && Array.isArray(report.tasks)
          const onlyTimeouts = onlyVitestTimeouts(report)
          // A parsed mixed failure cannot be washed out by an interrupted run,
          // a later signal, or infrastructure keywords in an assertion message.
          // Incomplete structured evidence never proves timeout-only either.
          reportedFailure = reportedFailure && !onlyTimeouts
          timeoutOnly = r.status === 1 && !r.errorCode && !r.signal && onlyTimeouts
        } catch {
          // No complete structured evidence: retain the existing exit-1 RED verdict.
        }
      }
      return {
        ok: false,
        kind:
          timeoutOnly || (infrastructure && !reportedFailure)
            ? 'MAIN_HEALTH_UNVERIFIED'
            : 'MAIN_RED',
        ...(timeoutOnly ? { failureClass: 'vitest-timeout-only' } : {}),
        command,
        firstAssertion,
        checks,
      }
    }
  }
  return { ok: true, checks }
}
export function checkMainHealth({
  sha,
  repoRoot = resolve(dirname(SCRIPT), '..'),
  noticeDir = process.env.MAIN_HEALTH_NOTICE_DIR,
}) {
  const id = `main-health-${randomUUID()}`
  // Fallback paths allow a failed common-dir lookup to produce a local receipt too.
  let root = resolve(repoRoot)
  let evidence = join(root, '.tmp', 'main-health', id)
  let worktree = ''
  let result = {
    ok: false,
    kind: 'MAIN_HEALTH_UNVERIFIED',
    command: 'setup',
    firstAssertion: 'preflight did not complete',
    checks: [],
  }
  let added = false
  try {
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('main SHA must be a full commit SHA')
    const common = must(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      repoRoot
    )
    root = dirname(common)
    evidence = join(root, '.tmp', 'main-health', id)
    worktree = join(`${root}.worktrees`, id)
    mkdirSync(evidence, { recursive: true })
    mkdirSync(dirname(worktree), { recursive: true })
    must('git', ['worktree', 'add', '--detach', worktree, sha], repoRoot)
    added = true
    if (must('git', ['rev-parse', 'HEAD'], worktree) !== sha)
      throw new Error('worktree SHA mismatch')
    if (must('git', ['status', '--porcelain', '--untracked-files=no'], worktree))
      throw new Error('dirty main worktree')
    symlinkSync('../_shared-deps-main/node_modules', join(worktree, 'node_modules'))
    // One slot covers the complete cheap suite. Missing slot/dependencies is unverified.
    const slot = run(
      'bash',
      [
        join(root, '.tmp/tools/static-slot.sh'),
        process.execPath,
        SCRIPT,
        '--gates',
        sha,
        worktree,
        evidence,
      ],
      repoRoot,
      0
    )
    writeFileSync(join(evidence, 'static-slot.log'), slot.out + slot.err)
    result = JSON.parse(readFileSync(join(evidence, 'gates.json'), 'utf8'))
    if (slot.status !== 0 && result.ok) throw new Error(`static-slot exited ${slot.status}`)
    if (
      must('git', ['rev-parse', 'HEAD'], worktree) !== sha ||
      must('git', ['status', '--porcelain', '--untracked-files=no'], worktree)
    )
      throw new Error('gate modified main worktree')
  } catch (error) {
    result = {
      ...result,
      ok: false,
      kind: 'MAIN_HEALTH_UNVERIFIED',
      command: result.command || 'setup',
      firstAssertion: String(error),
    }
  } finally {
    if (added) {
      const cleanup = run('git', ['worktree', 'remove', '--force', worktree], repoRoot)
      if (cleanup.status !== 0)
        result = {
          ...result,
          ok: false,
          kind: 'MAIN_HEALTH_UNVERIFIED',
          command: 'git worktree remove',
          firstAssertion: cleanup.err || cleanup.out,
        }
    }
  }
  const receiptPath = join(evidence, 'receipt.json')
  const receipt = {
    ...result,
    mainSha: sha,
    at: new Date().toISOString(),
    worktree,
    receiptPath,
    recordingErrors: [],
  }
  try {
    mkdirSync(evidence, { recursive: true })
    writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n')
  } catch (error) {
    receipt.ok = false
    receipt.kind = 'MAIN_HEALTH_UNVERIFIED'
    receipt.recordingErrors.push(`receipt write failed: ${error}`)
  }
  if (!receipt.ok) {
    const message =
      `[${receipt.kind}] main=${sha} command=${receipt.command} first=${receipt.firstAssertion} receipt=${receiptPath}`.replace(
        /[\r\n]/g,
        ' '
      )
    // Tests/repair witnesses can redirect notices without changing common-dir discovery.
    const notices = noticeDir ? resolve(noticeDir) : join(root, '.tmp')
    for (const target of ['session-coordination.md', 'test-3d-inbox.md']) {
      try {
        mkdirSync(notices, { recursive: true })
        appendFileSync(join(notices, target), `\n${message}\n`)
      } catch (error) {
        receipt.recordingErrors.push(`${target}: ${error}`)
      }
    }
    // Even when the filesystem cannot record evidence, return a fail-closed diagnostic.
    try {
      writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n')
    } catch {
      /* reported above */
    }
  }
  return {
    ...receipt,
    reason: receipt.ok
      ? ''
      : `${receipt.kind} main=${sha}: ${receipt.firstAssertion}; receipt=${receiptPath}; ${receipt.recordingErrors.join('; ')}`,
  }
}

if (process.argv[1] && resolve(process.argv[1]) === SCRIPT) {
  if (process.argv[2] === '--gates') {
    const [, , , sha, worktree, evidence] = process.argv
    const result = runGates(sha, worktree, evidence)
    writeFileSync(join(evidence, 'gates.json'), JSON.stringify(result))
    process.exitCode = result.ok ? 0 : 1
  } else {
    try {
      if (process.argv.length !== 4 || process.argv[2] !== '--base-sha')
        throw new Error('usage: check-main-health.mjs --base-sha <full SHA>')
      const result = checkMainHealth({ sha: process.argv[3] })
      console.log(JSON.stringify(result))
      process.exitCode = result.ok ? 0 : 1
    } catch (e) {
      console.error(`[main-health] ${e.message}`)
      process.exitCode = 1
    }
  }
}
