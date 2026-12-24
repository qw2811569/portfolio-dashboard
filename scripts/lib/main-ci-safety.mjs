// @ts-check
/** Main CI compensation controller. See docs/decisions/2026-10-25-optimistic-merge.md. */
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  appendFileSync,
  fsyncSync,
  existsSync,
  statSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseStrictJson } from './strict-json-projection.mjs'
import { MergePrReadError } from './gh-read-errors.mjs'
import { resolveBudgetValue } from './ci-verify-local-steps.mjs'
import {
  SEGMENT_REUSED_STEPS,
  PROOF_STEP_NAME,
  proofFromLog,
  verifyPrTree,
  githubReader,
} from '../ci-reuse-pr-verification.mjs'

class MainSafetyRefusal extends MergePrReadError {
  kind = 'main CI safety refusal'
  constructor(error) {
    super(String(error))
    this.retryable =
      /mutation lock unavailable|watch heartbeat missing|kernel watch lease is not held|three main merges|watch must be supervised|ESRCH/.test(
        this.message
      ) ||
      (/main safety is paused/.test(this.message) && !/BLOCKED/.test(this.message))
  }
}

class WatchCiBlock extends Error {
  constructor(ci, heading) {
    super(heading)
    this.ci = ci
  }
}

export const SAFETY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const WORKFLOW_PATH = '.github/workflows/ci.yml'
export const SAFETY_TOOL_FILES = Object.freeze([
  'scripts/main-ci-safety.mjs',
  'scripts/lib/main-ci-safety.mjs',
  'scripts/lib/main-ci-lock-holder.mjs',
  'scripts/lib/strict-json-projection.mjs',
  'scripts/lib/gh-read-errors.mjs',
  'scripts/lib/ci-verify-local-steps.mjs',
  'scripts/ci-reuse-pr-verification.mjs',
  'config/ci-verify-local-steps.json',
  '.github/workflows/ci.yml',
])
export const VERIFY_SEGMENTS = Object.freeze(['verify-static', 'verify-tests', 'verify-browser'])
export const MAIN_JOBS = ['detect-paths', ...VERIFY_SEGMENTS, 'verify-local']
export const SEGMENT_STEP_PREFIXES = Object.freeze({
  'verify-static': 'verify:local:static ',
  'verify-tests': 'verify:local:tests ',
  'verify-browser': 'verify:local:build ',
})
export const MAIN_STEP_PREFIXES = [
  'verify:local:static ',
  'verify:local:tests ',
  'verify:local:build ',
]
export const P1_REPO = 'qw2811569/portfolio-dashboard'
export const MAX_UNVERIFIED_MERGES = 3
const MAX_CI_REASON_LENGTH = 1_000
const SHA = /^[0-9a-f]{40}$/
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

export function assertSafetyDependencies() {
  // Static imports are resolved on load. The reuse verifier loads YAML on demand.
  const require = createRequire(new URL('../ci-reuse-pr-verification.mjs', import.meta.url))
  try {
    require.resolve('yaml')
  } catch (error) {
    // Context goes beside the error. Rebuilding it would lose its code and stack.
    console.error(`[main-ci-safety] dependency check failed for pin root ${SAFETY_ROOT}`)
    throw error
  }
}

/** Child output is bounded; mutations are never retried. Credentials stay inside gh. */
export function command(bin, args, cwd = SAFETY_ROOT, raw = false) {
  const result = spawnSync(bin, args, {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.status !== 0) {
    const error = new Error(
      `${bin} ${args[0]} failed (${result.status}): ${result.error?.message || result.stderr}`,
      result.error && { cause: result.error }
    )
    throw result.error ? Object.assign(error, { code: result.error.code }) : error
  }
  return raw ? result.stdout || '' : (result.stdout || '').trim()
}

export function git(args, cwd = SAFETY_ROOT) {
  return command(process.env.GIT_BIN || 'git', args, cwd)
}

export function gh(args) {
  return command(process.env.GH_BIN || 'gh', args)
}

export function api(repo, resource) {
  if (!REPO.test(repo)) throw new Error('invalid repository identity')
  return parseStrictJson(gh(['api', `repos/${repo}/${resource}`]))
}

function assert(condition, reason) {
  if (!condition) throw new Error(reason)
}

export function sha(value) {
  assert(typeof value === 'string' && SHA.test(value), 'missing or invalid SHA')
  return value
}

function positiveInteger(value) {
  assert(Number.isSafeInteger(value) && value > 0, 'missing or invalid positive integer')
  return value
}

/** Atomic replacement plus file and parent-directory fsync, also used before every mutation. */
export function saveState(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${randomUUID()}.tmp`
  const fd = openSync(temp, 'wx', 0o600)
  try {
    writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(temp, path)
  const dir = openSync(dirname(path), 'r')
  try {
    fsyncSync(dir)
  } finally {
    closeSync(dir)
  }
}

export function loadState(path) {
  const state = structuredClone(parseStrictJson(readFileSync(path, 'utf8')))
  assert(state.schema === 'main-ci-safety/v1' && REPO.test(state.repo), 'invalid safety state')
  sha(state.baseline)
  assert(['ARMED', 'PAUSED', 'VERIFYING', 'BLOCKED'].includes(state.phase), 'invalid safety phase')
  assert(
    Array.isArray(state.events) &&
      state.pending &&
      typeof state.pending === 'object' &&
      !Array.isArray(state.pending),
    'incomplete safety journal'
  )
  return state
}

export function toolDigest() {
  const hash = createHash('sha256')
  for (const path of SAFETY_TOOL_FILES) hash.update(readFileSync(resolve(SAFETY_ROOT, path)))
  return hash.digest('hex')
}

/** CI interpretation must match the exact current-main profiles on every P1 admission. */
function assertMainProfiles(tip) {
  for (const path of [WORKFLOW_PATH, 'config/ci-verify-local-steps.json']) {
    const current = command(
      process.env.GIT_BIN || 'git',
      ['show', `${sha(tip)}:${path}`],
      SAFETY_ROOT,
      true
    )
    assert(
      current === readFileSync(resolve(SAFETY_ROOT, path), 'utf8'),
      `main CI profile differs from pinned watch: ${path}`
    )
  }
}

/** Best-effort kernel/receipt correlation. Never used for lock or admission decisions. */
export function lockOwnerSnapshot(path, now = Date.now()) {
  const unknown = {
    verified: false,
    kernelPid: null,
    parentPid: null,
    holderPid: null,
    heldForAtLeastMs: null,
  }
  try {
    const stat = statSync(path, { bigint: true }),
      dev = stat.dev
    const major = ((dev >> 8n) & 0xfffn) | ((dev >> 32n) & 0xfffff000n)
    const minor = (dev & 0xffn) | ((dev >> 12n) & 0xffffff00n)
    const owner = readFileSync('/proc/locks', 'utf8')
      .split('\n')
      .map((line) =>
        line.match(/^\d+: FLOCK\s+ADVISORY\s+WRITE\s+(\d+)\s+([a-f\d]+):([a-f\d]+):(\d+)\s/i)
      )
      .find(
        (m) =>
          m &&
          BigInt('0x' + m[2]) === major &&
          BigInt('0x' + m[3]) === minor &&
          BigInt(m[4]) === stat.ino
      )
    if (!owner) return unknown
    const kernelPid = Number(owner[1])
    const prefix = path.slice(path.lastIndexOf('/') + 1) + '.'
    const startTicks = (pid) => {
      const value = readFileSync(`/proc/${pid}/stat`, 'utf8')
      return value.slice(value.lastIndexOf(')') + 2).split(/\s+/)[19]
    }
    for (const name of readdirSync(dirname(path)).filter(
      (name) => name.startsWith(prefix) && name.endsWith('.ready')
    )) {
      try {
        const receipt = parseStrictJson(readFileSync(resolve(dirname(path), name), 'utf8'))
        if (
          receipt.lockerPid !== kernelPid ||
          name !== `${prefix}${receipt.nonce}.ready` ||
          !Number.isSafeInteger(receipt.parentPid) ||
          receipt.parentPid <= 0 ||
          !Number.isSafeInteger(receipt.holderPid) ||
          receipt.holderPid <= 0 ||
          !Number.isSafeInteger(receipt.acquiredAt) ||
          receipt.acquiredAt > now ||
          !receipt.lockerStartTicks ||
          !receipt.holderStartTicks ||
          !receipt.parentStartTicks ||
          startTicks(kernelPid) !== receipt.lockerStartTicks ||
          startTicks(receipt.holderPid) !== receipt.holderStartTicks ||
          startTicks(receipt.parentPid) !== receipt.parentStartTicks
        )
          continue
        return {
          verified: true,
          kernelPid,
          parentPid: receipt.parentPid,
          holderPid: receipt.holderPid,
          heldForAtLeastMs: now - receipt.acquiredAt,
        }
      } catch {
        /* disappeared or unverifiable receipt; keep kernel evidence only */
      }
    }
    return { ...unknown, kernelPid }
  } catch {
    return unknown
  }
}

/** Kernel lock held by a child whose stdin closes when this parent dies. Never unlink the lock inode. */
export function acquireLock(path, waitMs = 30_000) {
  assert(
    Number.isSafeInteger(waitMs) && waitMs > 0 && waitMs <= 30_000,
    'invalid bounded lock wait'
  )
  mkdirSync(dirname(path), { recursive: true })
  const nonce = randomUUID(),
    ready = `${path}.${nonce}.ready`,
    released = `${path}.${nonce}.release`
  const abandoned = `${path}.abandoned.jsonl`
  const child = spawn(
    'flock',
    [
      '--exclusive',
      '--wait',
      String(waitMs / 1000),
      path,
      process.execPath,
      resolve(SAFETY_ROOT, 'scripts/lib/main-ci-lock-holder.mjs'),
      ready,
      released,
      abandoned,
      nonce,
      String(process.pid),
    ],
    { detached: true, stdio: ['pipe', 'ignore', 'ignore'] }
  )
  child.on('error', () => {})
  const waitStartedAt = Date.now()
  const deadline = waitStartedAt + waitMs + 1000
  while (!existsSync(ready)) {
    if (!child.pid || Date.now() >= deadline) {
      // No raw child stderr/command line: neither is evidence of kernel ownership.
      try {
        console.error(
          '[main-ci-safety] lock-wait ' +
            JSON.stringify({
              at: new Date().toISOString(),
              lock: path,
              waitMs,
              waitedMs: Date.now() - waitStartedAt,
              contenderPid: process.pid,
              helperPid: child.pid ?? null,
              owner: lockOwnerSnapshot(path),
            })
        )
      } catch {
        /* diagnostics cannot change the existing failure/cleanup path */
      }
      child.stdin?.destroy()
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGTERM')
        } catch {
          /* already exited */
        }
      }
      throw new Error('main safety mutation lock unavailable after bounded wait')
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
  }
  try {
    const receipt = parseStrictJson(readFileSync(ready, 'utf8'))
    assert(
      receipt.nonce === nonce && receipt.parentPid === process.pid,
      'lock ownership receipt mismatch'
    )
  } catch (error) {
    child.stdin?.destroy()
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      /* already exited */
    }
    throw error
  }
  let done = false
  const release = () => {
    if (done) return
    done = true
    try {
      writeFileSync(released + '.tmp', nonce, { mode: 0o600 })
      renameSync(released + '.tmp', released)
      const until = Date.now() + 5000
      while (existsSync(ready) && Date.now() < until)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
    } finally {
      child.stdin?.destroy()
    }
  }
  release.abandoned = abandoned
  return release
}

function localAlert(path, reason, phase = 'BLOCKED') {
  const key = `${path}:${phase}:${reason}`
  try {
    const receipt = `${path}.alert.json`
    if (existsSync(receipt) && parseStrictJson(readFileSync(receipt, 'utf8')).key === key) return
    saveState(receipt, { key, at: new Date().toISOString(), reason })
    const entry = { at: new Date().toISOString(), journal: path, phase, reason }
    const fallback = resolve(SAFETY_ROOT, '.tmp/main-ci-safety-alerts.jsonl')
    mkdirSync(dirname(fallback), { recursive: true })
    appendFileSync(fallback, `${JSON.stringify(entry)}\n`)
    const canonical = resolve(dirname(dirname(defaultStatePath())), '.tmp/session-coordination.md')
    mkdirSync(dirname(canonical), { recursive: true })
    appendFileSync(
      canonical,
      `\n- ${entry.at} main-ci-safety ${phase}: ${JSON.stringify(reason)}; journal=${path}\n`
    )
  } catch (error) {
    process.stderr.write(`[main-ci-safety] alert write failed: ${formatCiReason(String(error))}\n`)
  }
}

function recoveredLock(path, state, release) {
  if (!existsSync(release.abandoned)) return
  const line = readFileSync(release.abandoned, 'utf8').trim().split('\n').at(-1)
  if (!line) return
  const owner = parseStrictJson(line)
  if (state.lastAbandonedLock === owner.nonce) return
  state.lastAbandonedLock = owner.nonce
  record(path, state, 'lock-owner-exited', { owner })
  localAlert(path, `kernel lock recovered after owner ${owner.parentPid} exited`, 'LOCK_RECOVERED')
}

export function record(path, state, event, detail = {}) {
  state.events.push({
    at: new Date().toISOString(),
    event,
    phase: state.phase,
    baseline: state.baseline,
    incident: structuredClone(state.incident),
    ...detail,
  })
  saveState(path, state)
}

export function assertRepository(repo) {
  const origin = git(['remote', 'get-url', 'origin'])
    .replace(/^git@github\.com:/, '')
    .replace(/^https:\/\/github\.com\//, '')
    .replace(/\.git$/, '')
  assert(origin === repo, 'safety controller origin does not match repository')
}

export function mainHead(repo) {
  return sha(api(repo, 'git/ref/heads/main').object?.sha)
}

export function currentOwner() {
  const owner = parseStrictJson(gh(['api', 'user'])).login
  assert(typeof owner === 'string' && /^[A-Za-z0-9-]+$/.test(owner), 'invalid gh owner identity')
  return owner
}

const VERDICT_IDS = new Set([
  'static',
  'launcher-smoke',
  'tests',
  'backlog-tracker',
  'a11y-e2e',
  'hpi-e2e',
  'chips-verdict-e2e',
  'evidence-witness',
  'build',
  'tscheck-new',
  'content-boundary',
  'pre-delete',
  'no-gitlink',
  'skill-adapters',
])

/** The pinned files that interpret a failed run. Errors here are local, never GitHub's answer. */
function pinnedProfiles() {
  const path = 'config/ci-verify-local-steps.json'
  const manifest = parseStrictJson(readFileSync(resolve(SAFETY_ROOT, path), 'utf8'), path)
  return {
    stepIds: new Map(manifest.steps.map((step) => [step.name, step.id])),
    workflow: readFileSync(resolve(SAFETY_ROOT, WORKFLOW_PATH), 'utf8'),
  }
}

function jobSection(workflow, jobName) {
  const lines = workflow.split('\n')
  const start = lines.findIndex((line) => line === `  ${jobName}:`)
  if (start < 0) return ''
  let end = start + 1
  while (end < lines.length && !/^  [a-z][\w-]*:\s*$/u.test(lines[end])) end++
  return lines.slice(start, end).join('\n')
}

function hasCodeFailure(jobs, profiles) {
  for (const name of MAIN_JOBS) {
    const matching = jobs.filter((job) => job.name === name)
    if (matching.length !== 1 || matching[0].status !== 'completed') return false
    if (name === 'detect-paths' && matching[0].conclusion !== 'success') return false
    if (name === 'verify-local' && matching[0].conclusion !== 'failure') return false
  }
  const failedSegments = VERIFY_SEGMENTS.map((name) =>
    jobs.find((job) => job.name === name)
  ).filter((job) => job?.conclusion !== 'success')
  if (failedSegments.length === 0) return false
  const { stepIds, workflow } = profiles ?? pinnedProfiles()
  let verdict = false
  for (const seg of failedSegments) {
    if (
      seg.conclusion !== 'failure' ||
      !Number.isSafeInteger(seg.runner_id) ||
      seg.runner_id <= 0 ||
      !Array.isArray(seg.steps)
    )
      return false
    const section = jobSection(workflow, seg.name)
    if (!section) return false
    let segVerdict = false
    for (const step of seg.steps) {
      if (step.conclusion === 'success' || step.conclusion === 'skipped') continue
      const id = stepIds.get(step.name)
      if (id === 'final-guard') continue
      // Unknown, infrastructure and cancelled steps never authorize compensation.
      if (step.conclusion !== 'failure' || !VERDICT_IDS.has(id)) return false
      const key = `BUDGET_${id.toUpperCase().replaceAll('-', '_')}_MIN`
      const matches = [...section.matchAll(new RegExp(`^      ${key}: (.+)$`, 'gm'))]
      if (matches.length !== 1) return false
      const raw = matches[0][1]
      const literal = /^'([0-9]+)'$/.exec(raw)
      let budget
      if (literal) budget = Number(literal[1])
      else {
        if (!raw.startsWith('${{') || !Array.isArray(seg.labels)) return false
        const selfHosted = seg.labels.includes('self-hosted')
        const hosted = seg.labels.some((label) =>
          ['ubuntu-latest', 'ubuntu-24.04', 'ubuntu-22.04'].includes(label)
        )
        if (!selfHosted && !hosted) return false
        try {
          budget = Number(resolveBudgetValue(raw, !selfHosted, true))
        } catch {
          return false
        }
      }
      if (!Number.isSafeInteger(budget) || budget < 1) return false
      const start = typeof step.started_at === 'string' ? Date.parse(step.started_at) : NaN
      const end = typeof step.completed_at === 'string' ? Date.parse(step.completed_at) : NaN
      const threshold = budget * 60_000 - 60_000
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        end < start ||
        end - start >= threshold
      )
        return false
      segVerdict = true
    }
    if (!segVerdict) return false
    verdict = true
  }
  return verdict
}

function formatCiReason(message) {
  let reason = ''
  // Iterate by code point. Never cut a character or its escape at the length limit.
  for (const character of message) {
    const rendered = /[\p{Cc}\p{Cs}]/u.test(character)
      ? `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
      : character
    if (reason.length + rendered.length > MAX_CI_REASON_LENGTH) break
    reason += rendered
  }
  return reason
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

const COMMON_GUARDS = Object.freeze([
  'Refuse to pass when detect-paths did not succeed',
  'Checkout',
  'Setup Node.js',
  'Bind recovery identity and report runner capacity',
  'Install dependencies',
  PROOF_STEP_NAME,
  'Step outcomes and time budget report',
])
const STATIC_GUARDS = Object.freeze([
  'check:no-gitlink-entries (embedded repo guard)',
  'check:agent-skill-adapters (Codex skill 入口 guard)',
  'check:content-boundary (內容回流 guard)',
  'check:pre-delete (鐵律 17 破壞性裁決跨模型複審)',
])

/** Reuse text only locates evidence; every source fact is freshly read from GitHub.
 * Dependency injection is for the same API boundary the controller uses, not a verdict override.
 */
export function verifyMainReuse(
  repo,
  head,
  workflowId,
  run,
  jobs,
  readApi = api,
  readJobLog = (repository, job) =>
    githubReader(repository, { binary: process.env.GH_BIN || 'gh' })(`actions/jobs/${job}/logs`)
) {
  try {
    let verifiedProof = null
    for (const seg of VERIFY_SEGMENTS) {
      const segMatches = jobs.filter((job) => job?.name === seg)
      assert(segMatches.length === 1, `main reuse lacks unique ${seg}`)
      const segJob = segMatches[0]
      assert(
        positiveInteger(segJob.id) &&
          segJob.run_id === run.id &&
          segJob.run_attempt === run.run_attempt &&
          segJob.head_sha === head &&
          Array.isArray(segJob.steps),
        `main reuse job identity mismatch: ${seg}`
      )
      const guards = seg === 'verify-static' ? [...COMMON_GUARDS, ...STATIC_GUARDS] : COMMON_GUARDS
      for (const name of guards) {
        const steps = segJob.steps.filter((step) => step?.name === name)
        assert(
          steps.length === 1 &&
            steps[0].status === 'completed' &&
            steps[0].conclusion === 'success',
          `main reuse guard did not succeed in ${seg}: ${name}`
        )
      }
      const reusedNames = Object.values(SEGMENT_REUSED_STEPS[seg])
      const statuses = reusedNames.map((name) => {
        const steps = segJob.steps.filter((step) => step?.name === name)
        assert(
          steps.length === 1 && steps[0].status === 'completed',
          `main step missing in ${seg}: ${name}`
        )
        return steps[0].conclusion
      })
      const allSkipped = statuses.every((c) => c === 'skipped')
      const allSuccess = statuses.every((c) => c === 'success')
      assert(allSkipped || allSuccess, `main reuse step state mismatch in ${seg}`)
      if (allSkipped) {
        const claim = proofFromLog(readJobLog(repo, segJob.id))
        // Never accept the claim without independently validating the cited PR run.
        const verification = verifyPrTree({
          api: (resource) => {
            const log = /^actions\/jobs\/([1-9][0-9]*)\/logs$/u.exec(resource)
            return log ? readJobLog(repo, Number(log[1])) : readApi(repo, resource)
          },
          repo,
          mainSha: head,
          workflowId,
          claim,
        })
        assert(verification.reuse, verification.reason)
        verifiedProof = verification.proof
      }
    }
    assert(verifiedProof, 'main CI has neither full success nor verified reuse')
    return { state: 'success', run: run.id, attempt: run.run_attempt, reuse: verifiedProof }
  } catch (error) {
    return {
      state: 'unverified',
      run: run.id,
      attempt: run.run_attempt,
      reason: `main CI reuse not verified: ${errorMessage(error)}`,
    }
  }
}

/** Exact workflow, event, branch, SHA, run/attempt, and complete job inventory. */
export function mainCi(repo, head, workflowId, io = {}) {
  sha(head)
  const readApi = io.api || api
  const list = readApi(
    repo,
    `actions/workflows/${workflowId}/runs?event=push&branch=main&head_sha=${head}&per_page=100`
  )
  assert(
    Array.isArray(list.workflow_runs) && list.total_count === list.workflow_runs.length,
    'incomplete main CI run inventory'
  )
  const runs = list.workflow_runs
  for (const run of runs) {
    positiveInteger(run.id)
    positiveInteger(run.run_attempt)
    assert(
      run.workflow_id === workflowId &&
        run.path === WORKFLOW_PATH &&
        run.event === 'push' &&
        run.head_branch === 'main' &&
        run.head_sha === head &&
        run.repository?.full_name === repo,
      'main CI identity mismatch'
    )
    assert(typeof run.status === 'string', 'invalid main CI status')
  }
  if (!runs.length)
    return { state: 'pending', registered: false, reason: 'main push CI has not appeared' }
  // A platform cancellation is not evidence that code broke. It pauses admission,
  // while an assigned job with a failing step is eligible for compensation.
  for (const run of runs) {
    if (run.status === 'completed' && run.conclusion !== 'success') {
      const jobs = readApi(
        repo,
        `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`
      )
      assert(
        Array.isArray(jobs.jobs) && jobs.total_count === jobs.jobs.length,
        'incomplete failed main CI jobs'
      )
      const codeFailure = run.conclusion === 'failure' && hasCodeFailure(jobs.jobs, io.profiles)
      return {
        state: codeFailure ? 'failure' : 'unverified',
        run: run.id,
        attempt: run.run_attempt,
        reason: `main CI ${run.conclusion}`,
      }
    }
  }
  if (runs.some((run) => run.status !== 'completed'))
    return { state: 'pending', registered: true, reason: 'main CI running' }
  const run = [...runs].sort((a, b) => b.id - a.id)[0]
  const jobs = readApi(repo, `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`)
  assert(
    Array.isArray(jobs.jobs) && jobs.total_count === jobs.jobs.length,
    'incomplete main CI jobs'
  )
  for (const name of MAIN_JOBS) {
    const matching = jobs.jobs.filter((job) => job.name === name)
    if (
      matching.length !== 1 ||
      matching[0].status !== 'completed' ||
      matching[0].conclusion !== 'success'
    )
      return {
        state: 'unverified',
        run: run.id,
        attempt: run.run_attempt,
        reason: `main job ${name} did not succeed`,
      }
  }
  let allFull = true
  for (const seg of VERIFY_SEGMENTS) {
    const segJob = jobs.jobs.find((job) => job.name === seg)
    assert(Array.isArray(segJob.steps), `main CI ${seg} has no full step readback`)
    const prefix = SEGMENT_STEP_PREFIXES[seg]
    const matched = segJob.steps.filter(
      (step) => typeof step.name === 'string' && step.name.startsWith(prefix)
    )
    if (matched.length !== 1 || matched[0].conclusion !== 'success') allFull = false
  }
  if (!allFull) return verifyMainReuse(repo, head, workflowId, run, jobs.jobs, readApi, io.jobLog)
  return { state: 'success', run: run.id, attempt: run.run_attempt }
}

export function initState(path, repo, baseline, rollbackRoot) {
  assertRepository(repo)
  const owner = currentOwner()
  const workflow = api(repo, 'actions/workflows/ci.yml')
  const workflowId = positiveInteger(workflow.id)
  assert(
    workflow.path === WORKFLOW_PATH && workflow.state === 'active',
    'main CI workflow unavailable'
  )
  assert(mainHead(repo) === sha(baseline), 'baseline must be current main')
  const ci = mainCi(repo, baseline, workflowId)
  assert(ci.state === 'success', 'baseline needs exact main push full CI success')
  const state = {
    schema: 'main-ci-safety/v1',
    repo,
    owner,
    workflowId,
    toolDigest: toolDigest(),
    toolRoot: SAFETY_ROOT,
    phase: 'ARMED',
    baseline,
    baselineCi: ci,
    rollbackRoot: resolve(rollbackRoot),
    pending: {},
    events: [],
    incident: null,
  }
  // Never overwrite an earlier journal, including one interrupted before atomic rename.
  const release = acquireLock(`${path}.lock`)
  try {
    assert(mainHead(repo) === baseline, 'main moved during initialization')
    const fd = openSync(path, 'wx', 0o600)
    closeSync(fd)
    record(path, state, 'initialized')
  } finally {
    release()
  }
  return state
}

/** A regular merge cannot bypass a pause, dead watch, wrong journal, or changed safety tools. */
export function defaultStatePath() {
  const dotGit = resolve(SAFETY_ROOT, '.git')
  let common = dotGit
  if (!statSync(dotGit).isDirectory()) {
    const match = readFileSync(dotGit, 'utf8')
      .trim()
      .match(/^gitdir: (.+)$/)
    assert(match, 'invalid worktree gitdir')
    const gitdir = resolve(SAFETY_ROOT, match[1])
    common = resolve(gitdir, readFileSync(resolve(gitdir, 'commondir'), 'utf8').trim())
  }
  return resolve(common, 'jcv-main-safety.json')
}

export function acquireMergeSafety(repo, statePath = process.env.MERGE_SAFETY_STATE) {
  try {
    return acquireMergeSafetyImpl(repo, statePath)
  } catch (error) {
    throw new MainSafetyRefusal(error)
  }
}

function acquireMergeSafetyImpl(repo, statePath) {
  assert(typeof repo === 'string' && REPO.test(repo), 'invalid repository identity')
  if (repo.toLowerCase() === P1_REPO && repo !== P1_REPO)
    throw new Error(`use the canonical repository name ${P1_REPO}`)
  if (process.env.VITEST && !statePath)
    throw new Error(
      'Vitest callers must inject an explicit isolated safety journal or admission port'
    )
  // Shared git-common-dir covers every worktree. After policy activation a missing
  // journal also refuses; another checkout/host cannot silently fall back to strict.
  if (!statePath) {
    if (repo !== P1_REPO) return { armed: false, release() {} }
    statePath = defaultStatePath()
    if (!existsSync(statePath)) {
      assert(
        !existsSync(resolve(SAFETY_ROOT, 'config/optimistic-merge-policy.json')),
        'main safety must be initialized before using the activated policy'
      )
      return { armed: false, release() {} }
    }
  }
  const release = acquireLock(`${statePath}.lock`)
  try {
    const state = loadState(statePath)
    recoveredLock(statePath, state, release)
    assert(
      state.repo === repo && state.phase === 'ARMED',
      state.repo !== repo
        ? 'main safety belongs to another repository'
        : state.phase === 'BLOCKED'
          ? 'main safety is paused: BLOCKED; operator reconciliation required'
          : 'main safety is paused; wait for verified recovery'
    )
    const heartbeat = parseStrictJson(readFileSync(`${statePath}.heartbeat`, 'utf8'))
    assert(
      heartbeat.repo === repo &&
        heartbeat.toolDigest === state.toolDigest &&
        heartbeat.pid > 0 &&
        Number.isSafeInteger(heartbeat.pid) &&
        Number.isFinite(heartbeat.at) &&
        Date.now() - heartbeat.at >= 0 &&
        Date.now() - heartbeat.at < 90_000,
      'main safety watch heartbeat missing, stale, or mismatched'
    )
    process.kill(heartbeat.pid, 0)
    assert(
      typeof heartbeat.invocationId === 'string' && /^[0-9a-f]{32}$/.test(heartbeat.invocationId),
      'main safety watch must be supervised by the installed systemd user service'
    )
    const lease = spawnSync('flock', ['--nonblock', `${statePath}.watch-lock`, 'true'], {
      timeout: 5000,
    })
    assert(lease.status === 1, 'main safety kernel watch lease is not held')
    assert(state.toolDigest === toolDigest(), 'safety tools differ from pinned watch')
    assert(currentOwner() === state.owner, 'gh owner identity changed before merge')
    const tip = mainHead(repo)
    git(['fetch', 'origin', 'main', '--quiet'])
    if (repo === P1_REPO) assertMainProfiles(tip)
    git(['merge-base', '--is-ancestor', state.baseline, tip])
    const count = Number(
      git(['rev-list', '--first-parent', '--count', `${state.baseline}..${tip}`])
    )
    assert(
      Number.isSafeInteger(count) && count < MAX_UNVERIFIED_MERGES,
      'three main merges are awaiting full CI; admission paused'
    )
    return { armed: true, state, release }
  } catch (error) {
    release()
    throw error
  }
}

/** Only single-parent squash commits mapped to real merged PRs can be compensated. */
function rollbackCommits(state, tip) {
  git(['fetch', 'origin', 'main', '--quiet'])
  git(['merge-base', '--is-ancestor', state.baseline, tip])
  const commits = git(['rev-list', '--first-parent', `${state.baseline}..${tip}`])
    .split('\n')
    .filter(Boolean)
  assert(commits.length > 0 && commits.length <= 50, 'rollback range empty or exceeds 50 commits')
  for (const commit of commits) {
    const parents = git(['rev-list', '--parents', '-n', '1', commit]).split(' ')
    assert(parents.length === 2, 'rollback only supports single-parent squash commits')
    const prs = api(state.repo, `commits/${commit}/pulls?per_page=100`)
    assert(Array.isArray(prs) && prs.length < 100, 'incomplete commit PR associations')
    const matched = prs.filter(
      (pr) =>
        pr.merged_at &&
        pr.merge_commit_sha === commit &&
        pr.base?.ref === 'main' &&
        pr.base?.repo?.full_name === state.repo
    )
    assert(matched.length === 1, 'rollback commit does not identify exactly one merged PR')
    assert(
      Array.isArray(matched[0].labels) &&
        !matched[0].labels.some(
          (label) =>
            typeof label.name === 'string' && /^(?:hotfix|no-auto-revert)$/i.test(label.name)
        ),
      'protected hotfix in rollback range'
    )
  }
  return commits
}

function notify(path, state) {
  state.incident.notification = 'intent'
  record(path, state, 'notification-intent')
  // An issue created by the owner may not push-notify that same owner.
  localAlert(
    path,
    `main CI failed at ${state.incident.tip}; queue paused; automatic compensation starting`,
    'MAIN_RED'
  )
  try {
    state.incident.issue = gh([
      'issue',
      'create',
      '--repo',
      state.repo,
      '--title',
      `[main-ci-safety] queue paused at ${state.incident.tip.slice(0, 12)}`,
      '--body',
      `Main CI failed; regular merges are paused.\n\nBaseline: ${state.baseline}\nTip: ${state.incident.tip}\nCI: ${JSON.stringify(state.incident.ci)}\nAutomatic compensation is being attempted by the pinned owner controller.`,
    ])
    state.incident.notification = 'sent'
  } catch (error) {
    const reason = formatCiReason(String(error))
    state.incident.notification = 'unconfirmed'
    state.incident.notificationError = reason
    process.stderr.write(`[main-ci-safety] notification unconfirmed: ${reason}\n`)
    localAlert(path, reason, 'NOTIFICATION_UNCONFIRMED')
  }
  record(path, state, 'notification-result')
}

function notifyBlocked(path, state, message) {
  state.incident.blockedNotification = 'intent'
  record(path, state, 'blocked-notification-intent', { reason: message })
  try {
    const issue = state.incident.issue
    const expected = `https://github.com/${state.repo}/issues/`
    if (
      typeof issue === 'string' &&
      issue.startsWith(expected) &&
      /^[0-9]+$/.test(issue.slice(expected.length))
    ) {
      gh([
        'issue',
        'comment',
        issue,
        '--repo',
        state.repo,
        '--body',
        `Automatic compensation is BLOCKED.\n\n${message}\nJournal baseline: ${state.baseline}`,
      ])
    } else {
      state.incident.issue = gh([
        'issue',
        'create',
        '--repo',
        state.repo,
        '--title',
        `[main-ci-safety] BLOCKED at ${state.baseline.slice(0, 12)}`,
        '--body',
        `Automatic compensation is BLOCKED.\n\n${message}`,
      ])
    }
    state.incident.blockedNotification = 'sent'
  } catch (error) {
    state.incident.blockedNotification = 'unconfirmed'
    state.incident.blockedNotificationError = formatCiReason(String(error))
  }
  record(path, state, 'blocked-notification-result')
}

function revertBatch(path, state) {
  const tip = state.incident.tip
  const commits = rollbackCommits(state, tip)
  assert(
    currentOwner() === state.owner && mainHead(state.repo) === tip,
    'owner or main drift before rollback'
  )
  const branch = `safety/revert-${tip.slice(0, 12)}-${randomUUID().slice(0, 8)}`
  const cwd = resolve(state.rollbackRoot, branch.replace('/', '-'))
  state.incident.rollback = { branch, cwd, tip, commits, stage: 'worktree-intent' }
  record(path, state, 'rollback-worktree-intent')
  const compensateGit = (args, dir = SAFETY_ROOT) =>
    git(['-c', 'core.hooksPath=/dev/null', ...args], dir)
  compensateGit(['worktree', 'add', '-b', branch, cwd, tip])
  for (const commit of commits) compensateGit(['revert', '--no-commit', commit], cwd)
  const tree = compensateGit(['write-tree'], cwd)
  const head = compensateGit(
    [
      'commit-tree',
      tree,
      '-p',
      tip,
      '-m',
      `Revert unverified main batch ${state.baseline.slice(0, 12)}..${tip.slice(0, 12)}`,
    ],
    cwd
  )
  compensateGit(['update-ref', `refs/heads/${branch}`, head, tip], cwd)
  assert(
    tree === git(['rev-parse', `${state.baseline}^{tree}`], cwd),
    'rollback tree differs from green baseline'
  )
  Object.assign(state.incident.rollback, { head, tree, stage: 'push-intent' })
  record(path, state, 'rollback-push-intent')
  compensateGit(['push', 'origin', `HEAD:refs/heads/${branch}`], cwd)
  state.incident.rollback.stage = 'create-intent'
  record(path, state, 'rollback-create-intent')
  const url = gh([
    'pr',
    'create',
    '--repo',
    state.repo,
    '--head',
    branch,
    '--base',
    'main',
    '--title',
    `Revert failed main batch ${tip.slice(0, 12)}`,
    '--body',
    `Automatic main CI compensation.\n\nBaseline: ${state.baseline}\nTip: ${tip}\nExact revert head: ${head}\n\n## Authorized scope\n${git(
      ['diff', '--name-only', tip, head],
      cwd
    )
      .split('\n')
      .filter(Boolean)
      .map((file) => `- \`${file}\``)
      .join('\n')}`,
  ])
  assert(
    new RegExp(`^https://github\\.com/${state.repo}/pull/[0-9]+$`).test(url),
    'unconfirmed revert PR creation'
  )
  const pr = url.split('/').at(-1)
  state.incident.rollback.pr = pr
  const view = parseStrictJson(
    gh([
      'pr',
      'view',
      pr,
      '--repo',
      state.repo,
      '--json',
      'state,headRefOid,baseRefName,headRefName',
    ])
  )
  assert(
    view.state === 'OPEN' &&
      view.headRefOid === head &&
      view.headRefName === branch &&
      view.baseRefName === 'main',
    'revert PR identity mismatch'
  )
  assert(
    mainHead(state.repo) === tip && currentOwner() === state.owner,
    'main or owner drift before revert merge'
  )
  state.incident.rollback.stage = 'merge-intent'
  record(path, state, 'rollback-merge-intent')
  // This exact compensating PR is the sole CI bypass. An uncertain result is never re-sent.
  let mutationError = null
  try {
    gh([
      'pr',
      'merge',
      pr,
      '--repo',
      state.repo,
      '--admin',
      '--squash',
      '--match-head-commit',
      head,
    ])
  } catch (error) {
    mutationError = String(error)
    // The readback below may fail too and would then be the only error left.
    console.error('[main-ci-safety] revert merge command failed, reading back:', error)
  }
  const merged = parseStrictJson(
    gh(['pr', 'view', pr, '--repo', state.repo, '--json', 'state,mergeCommit'])
  )
  assert(merged.state === 'MERGED', `revert merge unconfirmed: ${mutationError || merged.state}`)
  const mergedSha = sha(merged.mergeCommit?.oid)
  git(['fetch', 'origin', 'main', '--quiet'])
  assert(
    mainHead(state.repo) === mergedSha &&
      git(['rev-parse', `${mergedSha}^`]) === tip &&
      git(['rev-parse', `${mergedSha}^{tree}`]) === tree,
    'revert merge main/parent/tree readback mismatch'
  )
  Object.assign(state.incident.rollback, {
    mergedSha,
    stage: 'merged',
    mutationError: mutationError === null ? null : formatCiReason(mutationError),
  })
  state.phase = 'VERIFYING'
  state.pending[mergedSha] = Date.now()
  record(path, state, 'rollback-merged')
}

/**
 * Read the pinned profiles first: their errors are local and leave unchanged. Every error after
 * that is a failed read of GitHub's answer, so it becomes CI evidence. Failures inside reuse
 * verification are not errors here: verifyMainReuse returns them as its unverified CI result.
 */
function readMainCi(state, head) {
  const profiles = pinnedProfiles()
  try {
    return mainCi(state.repo, head, state.workflowId, { profiles })
  } catch (error) {
    throw new WatchCiBlock({ state: 'unverified', reason: errorMessage(error) })
  }
}

function blockedText(rawReason, heading) {
  const reason = formatCiReason(rawReason)
  return heading ? `${heading}\n${reason}` : reason
}

function publishBlocked(
  path,
  state,
  rawReason,
  { heading, ci, observedTip, event = 'blocked', detail = {}, includeErrorLabel = true } = {}
) {
  const reason = formatCiReason(rawReason)
  const text = blockedText(rawReason, heading)
  const message = includeErrorLabel ? `Error: ${text}` : text
  state.phase = 'BLOCKED'
  state.incident ??= {
    tip: observedTip ?? state.baseline,
    baseline: state.baseline,
  }
  // The first code failure remains the reason compensation was authorized.
  if (state.incident.ci?.state === 'failure') state.incident.failedCi ??= state.incident.ci
  state.incident.ci = { ...ci, state: ci?.state ?? 'unverified', reason }
  localAlert(path, message)
  record(path, state, event, { ...detail, reason: message })
  notifyBlocked(path, state, message)
}

/**
 * Advance a journal that is not BLOCKED. This is the only tick code that may publish a block.
 * Every failure blocks; if the journal cannot record that, the watch still exits without a
 * heartbeat. Persisted copies of the reason are bounded, while errors other than CI evidence
 * leave the process unchanged (code, message and stack).
 */
function advanceJournal(path, state, release, maxWaitMs) {
  let observedTip
  try {
    recoveredLock(path, state, release)
    assertRepository(state.repo)
    assert(
      state.toolDigest === toolDigest() && state.toolRoot === SAFETY_ROOT,
      'pinned safety tool drift'
    )
    assert(currentOwner() === state.owner, 'gh owner identity changed')
    if (state.phase === 'PAUSED')
      throw new Error('unfinished compensation; reconcile journal before resuming')
    const tip = mainHead(state.repo)
    observedTip = tip
    git(['fetch', 'origin', 'main', '--quiet'])
    if (state.phase === 'VERIFYING') {
      const expected = state.incident.rollback.mergedSha
      assert(tip === expected, 'main moved while verifying compensation')
      const ci = readMainCi(state, expected)
      if (ci.state === 'success') {
        state.baseline = expected
        state.baselineCi = ci
        state.phase = 'ARMED'
        state.pending = {}
        const resolvedIncident = structuredClone(state.incident)
        state.incident = null
        record(path, state, 'recovery-green', { head: expected, ci, resolvedIncident })
        localAlert(path, `main full CI green at ${expected}; journal ARMED`, 'MAIN_GREEN')
      } else {
        const failureMessage = 'compensation full CI failed or unverified; no recursive rollback'
        if (ci.state === 'unverified' || ci.state === 'failure')
          throw new WatchCiBlock(ci, failureMessage)
        assert(
          Date.now() - state.pending[expected] < (ci.registered ? maxWaitMs : 10 * 60_000),
          'compensation CI timed out'
        )
      }
      return state
    }
    git(['merge-base', '--is-ancestor', state.baseline, tip])
    const commits = git(['rev-list', '--first-parent', '--reverse', `${state.baseline}..${tip}`])
      .split('\n')
      .filter(Boolean)
    assert(commits.length <= 50, 'unverified main batch exceeds 50 commits')
    let contiguous = true
    for (const head of commits) {
      state.pending[head] ??= Date.now()
      saveState(path, state)
      const ci = readMainCi(state, head)
      if (ci.state === 'unverified')
        throw new WatchCiBlock(
          ci,
          'main CI infrastructure/skip result is unverified; pause without reverting'
        )
      if (ci.state === 'failure') {
        assert(
          git(['rev-parse', `${tip}^{tree}`]) !== git(['rev-parse', `${state.baseline}^{tree}`]),
          'failure on the known green tree; no recursive or empty compensation'
        )
        state.phase = 'PAUSED'
        const failedCi = { ...ci, reason: formatCiReason(ci.reason) }
        state.incident = { tip, ci: failedCi, failedHead: head, baseline: state.baseline }
        record(path, state, 'main-red', { head, ci: failedCi })
        notify(path, state)
        revertBatch(path, state)
        return state
      }
      if (ci.state === 'success' && contiguous) {
        state.baseline = head
        state.baselineCi = ci
        delete state.pending[head]
        record(path, state, 'main-green', { head, ci })
      } else {
        contiguous = false
        assert(
          Date.now() - state.pending[head] < (ci.registered ? maxWaitMs : 10 * 60_000),
          'main full CI missing or timed out'
        )
      }
    }
    return state
  } catch (error) {
    const ci = error instanceof WatchCiBlock ? error.ci : undefined
    const rawReason = ci?.reason ?? errorMessage(error)
    const heading = ci ? error.message : undefined
    try {
      publishBlocked(path, state, rawReason, { ci, heading, observedTip })
    } catch (publishError) {
      console.error('[main-ci-safety] block publication failed:', publishError)
    }
    throw ci ? new Error(blockedText(rawReason, heading)) : error
  }
}

/**
 * One serialized reconciliation; restart with an unfinished mutation blocks instead of retrying.
 *
 * Journal at tick start      | lock receipt | may block  | other diagnostics
 * lock or journal unreadable | not read     | no         | local alert, original error on stderr
 * BLOCKED                    | not read     | no         | none, the tick leaves the journal as is
 * ARMED, PAUSED, VERIFYING   | read         | yes, once  | lock-owner-exited event, local alert
 *
 * A BLOCKED journal already holds its reason and only an operator command leaves that phase.
 * Receipts that arrive meanwhile stay in the receipt file. The next merge admission or the first
 * tick after resume reads its last line; a broken line refuses that admission or blocks that tick.
 */
export function tick(path, maxWaitMs = 6 * 60 * 60 * 1000) {
  let release
  let failed = true
  try {
    let state
    try {
      release = acquireLock(`${path}.lock`)
      state = loadState(path)
    } catch (error) {
      localAlert(path, String(error), 'WATCH_TICK_SKIPPED')
      throw error
    }
    const result =
      state.phase === 'BLOCKED' ? state : advanceJournal(path, state, release, maxWaitMs)
    failed = false
    return result
  } finally {
    try {
      release?.()
    } catch (error) {
      if (!failed) throw error
      console.error('[main-ci-safety] lock release failed:', error)
    }
  }
}

export function heartbeat(path, state) {
  if (state.phase !== 'BLOCKED') saveState(`${path}.alert.json`, { key: null })
  saveState(`${path}.heartbeat`, {
    pid: process.pid,
    repo: state.repo,
    toolDigest: state.toolDigest,
    at: Date.now(),
    invocationId: process.env.INVOCATION_ID || null,
  })
}

/** Explicit operator recovery; never silently erase an uncertain remote mutation. */
export function resumeState(path, acknowledgedDigest) {
  const release = acquireLock(`${path}.lock`)
  try {
    const digest = createHash('sha256').update(readFileSync(path)).digest('hex')
    assert(
      acknowledgedDigest === digest,
      'resume requires --ack-journal with the exact current journal SHA256'
    )
    const state = loadState(path)
    assert(
      state.phase === 'BLOCKED' || state.phase === 'PAUSED',
      'only a paused/blocked journal can be resumed'
    )
    const rollback = state.incident?.rollback
    assert(
      !rollback || ['merged', 'abandoned'].includes(rollback.stage),
      'unfinished mutation requires read-only reconciliation, not resume'
    )
    assertRepository(state.repo)
    assert(
      state.toolDigest === toolDigest() && state.toolRoot === SAFETY_ROOT,
      'pinned safety tool drift'
    )
    assert(currentOwner() === state.owner, 'gh owner identity changed')
    const tip = mainHead(state.repo)
    const ci = mainCi(state.repo, tip, state.workflowId)
    assert(
      ci.state === 'success' && mainHead(state.repo) === tip,
      'resume requires exact current main full push CI success'
    )
    state.baseline = tip
    state.baselineCi = ci
    state.pending = {}
    state.phase = 'ARMED'
    const resolvedIncident = structuredClone(state.incident)
    state.incident = null
    record(path, state, 'operator-resume', { acknowledgedDigest, ci, resolvedIncident })
    localAlert(
      path,
      `main full CI green at ${tip}; journal ARMED after acknowledged resume`,
      'MAIN_GREEN'
    )
    return state
  } finally {
    release()
  }
}

function acknowledgeJournal(path, acknowledgedDigest) {
  const actual = createHash('sha256').update(readFileSync(path)).digest('hex')
  assert(
    acknowledgedDigest === actual,
    'operation requires --ack-journal with the exact current journal SHA256'
  )
  return loadState(path)
}

/** Read-only remote reconciliation. Unknown create/merge results are never re-sent. */
export function reconcileState(path, acknowledgedDigest) {
  const release = acquireLock(`${path}.lock`)
  try {
    const state = acknowledgeJournal(path, acknowledgedDigest)
    assert(
      ['PAUSED', 'BLOCKED'].includes(state.phase),
      'only an interrupted compensation can be reconciled'
    )
    assertRepository(state.repo)
    assert(
      state.toolDigest === toolDigest() && state.toolRoot === SAFETY_ROOT,
      'pinned safety tool drift'
    )
    assert(currentOwner() === state.owner, 'gh owner identity changed')
    const rollback = state.incident?.rollback
    assert(rollback && typeof rollback.branch === 'string', 'no compensation intent to reconcile')
    const observations = {
      stage: rollback.stage,
      main: mainHead(state.repo),
      branch: rollback.branch,
    }
    const remote = git(['ls-remote', 'origin', `refs/heads/${rollback.branch}`])
    let remoteHead = null
    if (remote) {
      const fields = remote.split(/\s+/)
      assert(
        fields.length === 2 && fields[1] === `refs/heads/${rollback.branch}`,
        'ambiguous compensation branch'
      )
      remoteHead = sha(fields[0])
    }
    observations.remoteHead = remoteHead
    const prs = parseStrictJson(
      gh([
        'pr',
        'list',
        '--repo',
        state.repo,
        '--head',
        rollback.branch,
        '--state',
        'all',
        '--limit',
        '100',
        '--json',
        'number,state,headRefOid,headRefName,baseRefName,mergeCommit',
      ])
    )
    assert(Array.isArray(prs) && prs.length < 100, 'incomplete reconciliation PR inventory')
    observations.prs = prs
    const matched = prs.filter(
      (pr) => pr.headRefName === rollback.branch && pr.baseRefName === 'main'
    )
    if (matched.length > 1 || matched.length !== prs.length)
      return {
        proved: false,
        action: 'unproven',
        observations,
        reason: 'PR identity is ambiguous',
        journalUnchanged: true,
      }
    const pr = matched[0]
    if (pr?.state === 'MERGED' && rollback.head && rollback.tree) {
      const mergedSha = sha(pr.mergeCommit?.oid)
      git(['fetch', 'origin', 'main', '--quiet'])
      const parent = git(['rev-parse', `${mergedSha}^`])
      const tree = git(['rev-parse', `${mergedSha}^{tree}`])
      const treeMatches =
        tree === rollback.tree && git(['rev-parse', `${state.baseline}^{tree}`]) === tree
      git(['merge-base', '--is-ancestor', mergedSha, observations.main])
      assert(mainHead(state.repo) === observations.main, 'main moved during reconciliation')
      Object.assign(rollback, {
        pr: String(positiveInteger(pr.number)),
        mergedSha,
        stage: 'merged',
      })
      const foreignHead = pr.headRefOid !== rollback.head
      const exact =
        !foreignHead && observations.main === mergedSha && parent === rollback.tip && treeMatches
      state.pending[mergedSha] ??= Date.now()
      const detail = {
        acknowledgedDigest,
        observations,
        parent,
        tree,
        treeMatches,
        foreignHead,
        exact,
      }
      const event = 'compensation-reconciled-merged'
      if (exact) {
        state.phase = 'VERIFYING'
        record(path, state, event, detail)
      } else {
        publishBlocked(
          path,
          state,
          'compensation reconciled but main has advanced; exact current main green required',
          { event, detail, includeErrorLabel: false }
        )
      }
      return {
        proved: true,
        action: exact ? 'verify-new-main' : 'operator-resume-after-main-green',
        observations,
      }
    }
    // Before create-intent the ordering proves no create/merge was sent. An OPEN PR or
    // a missing PR after create/merge-intent can still be in flight; absence is not proof.
    const noCreateWasSent = ['worktree-intent', 'push-intent'].includes(rollback.stage) && !pr
    const closedWithoutMerge =
      pr?.state === 'CLOSED' &&
      pr.mergeCommit === null &&
      (pr.headRefOid === rollback.head || remoteHead === null)
    const cancelledCreate = rollback.stage === 'create-intent' && remoteHead === null && !pr
    const remoteMatches = remoteHead === null || (rollback.head && remoteHead === rollback.head)
    if ((noCreateWasSent || closedWithoutMerge || cancelledCreate) && remoteMatches) {
      rollback.stage = 'abandoned'
      if (pr) rollback.pr = String(positiveInteger(pr.number))
      publishBlocked(
        path,
        state,
        'compensation abandoned after read-only reconciliation; exact current main green required',
        {
          event: 'compensation-reconciled-abandoned',
          detail: { acknowledgedDigest, observations },
          includeErrorLabel: false,
        }
      )
      return { proved: true, action: 'abandoned-main-still-needs-full-green', observations }
    }
    return {
      proved: false,
      action: 'unproven',
      observations,
      reason: 'remote result remains open, in flight, or drifted; do not retry mutation',
      journalUnchanged: true,
    }
  } finally {
    release()
  }
}

/** Upgrade only at a completely verified idle point; never delete the journal. */
export function repinState(path, acknowledgedDigest, expectedToolDigest) {
  assertSafetyDependencies()
  const release = acquireLock(`${path}.lock`)
  try {
    const state = acknowledgeJournal(path, acknowledgedDigest)
    const watch = spawnSync('flock', ['--nonblock', `${path}.watch-lock`, 'true'], {
      timeout: 5000,
    })
    assert(watch.status === 0, 'stop the supervised watch before repinning')
    assert(
      state.phase === 'ARMED' && Object.keys(state.pending).length === 0,
      'repin requires ARMED with no unverified commits'
    )
    assert(
      !state.incident?.rollback || ['merged', 'abandoned'].includes(state.incident.rollback.stage),
      'repin cannot hide unfinished mutation'
    )
    assertRepository(state.repo)
    assert(currentOwner() === state.owner, 'gh owner identity changed')
    const tip = mainHead(state.repo)
    assert(tip === state.baseline, 'repin requires current main equal to the verified baseline')
    if (state.repo === P1_REPO) {
      git(['fetch', 'origin', 'main', '--quiet'])
      assertMainProfiles(tip)
    }
    const ci = mainCi(state.repo, tip, state.workflowId)
    assert(
      ci.state === 'success' && mainHead(state.repo) === tip,
      'repin requires stable exact current main full push CI success'
    )
    const next = toolDigest()
    assert(
      expectedToolDigest === next,
      'repin requires --expect-tool-digest matching the reviewed new artifact'
    )
    const previous = { toolRoot: state.toolRoot, toolDigest: state.toolDigest }
    state.toolRoot = SAFETY_ROOT
    state.toolDigest = next
    state.baselineCi = ci
    record(path, state, 'operator-repin', { acknowledgedDigest, previous, next, ci })
    return state
  } finally {
    release()
  }
}
