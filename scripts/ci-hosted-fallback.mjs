#!/usr/bin/env node
// @ts-check
import fs from 'node:fs'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const CI_PATH = '.github/workflows/ci.yml'
const migration = JSON.parse(fs.readFileSync('config/ci-runner-migration.json', 'utf8'))
if (typeof migration.runner21Retained !== 'boolean')
  throw new Error('runner21 retention must be explicitly boolean')
// PD-35 routes recovery to the development runner, independently of legacy registration.
const RECOVERY_LABELS = ['self-hosted', 'jcv-code-dev-ci']
const SHA = /^[a-f0-9]{40}$/u
const REFUSAL =
  /(?:spending limit|billing|payment|paid minutes|included minutes|quota|account.*(?:locked|blocked))/iu

/** @param {any} value @param {string} label */
function requireValue(value, label) {
  if (!value) throw new Error(label)
}
/** @param {any} run */
export function sourceIdentity(run) {
  requireValue(run?.event === 'pull_request' && run.path === CI_PATH, 'not a PR CI run')
  requireValue(
    Number.isSafeInteger(run.id) &&
      run.id > 0 &&
      Number.isSafeInteger(run.run_attempt) &&
      run.run_attempt > 0,
    'invalid run identity'
  )
  requireValue(run.pull_requests?.length === 1, 'ambiguous PR inventory')
  const pr = run.pull_requests[0]
  requireValue(
    pr.base?.ref === 'main' && SHA.test(pr.base.sha) && SHA.test(pr.head?.sha),
    'invalid source PR refs'
  )
  requireValue(
    run.head_sha === pr.head.sha && run.head_branch === pr.head.ref,
    'source head mismatch'
  )
  requireValue(
    Number.isSafeInteger(pr.base.repo?.id) &&
      pr.base.repo.id > 0 &&
      pr.base.repo.id === pr.head.repo?.id,
    'fork or invalid repo identity is not admitted to the self-hosted recovery pool'
  )
  requireValue(Number.isSafeInteger(pr.number) && pr.number > 0, 'invalid PR number')
  return {
    number: pr.number,
    head: pr.head.sha,
    base: pr.base.sha,
    branch: pr.head.ref,
    repoId: pr.head.repo.id,
  }
}

// 2026-11-16 (PD-31): new routes use ubuntu-24.04; retain older labels to read
// historical refused runs. This allowlist does not select a runner.
// Explicit standard Linux labels observed in P1; unknown/larger/ARM pools are not admitted.
const HOSTED_LABELS = new Set(['ubuntu-latest', 'ubuntu-24.04', 'ubuntu-22.04'])
/** @param {any} job */
function hostedJob(job) {
  return (
    Array.isArray(job.labels) &&
    !job.labels.includes('self-hosted') &&
    job.labels.some((label) => HOSTED_LABELS.has(label))
  )
}

/** Native skipped/waiting jobs use null; refused jobs use 0. Missing identity is
 * not admitted. Both known forms mean no runner was assigned.
 * @param {any} job */
const unassigned = (job) => job.runner_id === 0 || job.runner_id === null

const GUARD_JOBS = new Set(['verify-local', 'verify-static', 'verify-tests', 'verify-browser'])
const GATE_STEP = 'detect-paths and all three verify jobs must be success'

/** @param {any} run @param {any[]} jobs @param {any[]} annotations @param {number} now */
export function refusalReason(run, jobs, annotations, now) {
  if (run.event !== 'pull_request' || run.path !== CI_PATH) return null
  const unstarted = (/** @type {any} */ job) =>
    unassigned(job) && Array.isArray(job.steps) && job.steps.length === 0 && hostedJob(job)
  // Only the known guard/final failures caused by detect-paths refusal are
  // admissible. A real test failure/cancel/timeout remains red, even alongside it.
  if (
    jobs.some((job) =>
      job.steps?.some(
        (/** @type {any} */ step) =>
          ['failure', 'cancelled', 'timed_out'].includes(step.conclusion) &&
          !(
            step.conclusion === 'failure' &&
            ((GUARD_JOBS.has(job.name) &&
              [
                'Refuse to pass when detect-paths did not succeed',
                'Step outcomes and time budget report',
              ].includes(step.name)) ||
              (job.name === 'verify-local' && step.name === GATE_STEP))
          )
      )
    )
  )
    return null
  const failed = jobs.filter((job) =>
    ['failure', 'startup_failure', 'timed_out', 'cancelled'].includes(job.conclusion)
  )
  if (run.status === 'completed' && ['failure', 'startup_failure'].includes(run.conclusion)) {
    // A downstream detect-guard may fail because detect-paths never started.
    const refused = failed.filter(unstarted)
    const codeFailure = failed.some(
      (job) =>
        !unstarted(job) &&
        !(
          GUARD_JOBS.has(job.name) &&
          job.steps?.find(
            (/** @type {any} */ s) =>
              s.name === 'Refuse to pass when detect-paths did not succeed' ||
              (job.name === 'verify-local' && s.name === GATE_STEP)
          )?.conclusion === 'failure' &&
          !job.steps?.some(
            (/** @type {any} */ s) => s.name === 'Checkout' && s.conclusion === 'success'
          )
        )
    )
    if (refused.length && !codeFailure) return 'hosted-refused-before-setup'
    if (
      !jobs.length &&
      annotations.some((a) => REFUSAL.test(`${a.title ?? ''} ${a.message ?? ''}`))
    )
      return 'platform-billing-refusal-without-jobs'
  }
  const age = now - Date.parse(run.created_at)
  if (
    run.status === 'queued' &&
    Number.isFinite(age) &&
    age >= 15 * 60 * 1000 &&
    jobs.length > 0 &&
    jobs.every((job) => unassigned(job) && job.steps?.length === 0) &&
    jobs.some(unstarted)
  )
    return 'hosted-queued-without-any-runner-15m'
  return null
}

/** @param {any} source @param {any} pr @param {string} repo */
export function validateLivePr(source, pr, repo) {
  requireValue(
    pr.state === 'open' && pr.number === source.number && pr.base?.ref === 'main',
    'PR no longer open on main'
  )
  requireValue(
    pr.head?.repo?.full_name === repo &&
      pr.base?.repo?.full_name === repo &&
      pr.head.repo.id === source.repoId,
    'repository identity changed'
  )
  requireValue(
    pr.head.sha === source.head && pr.head.ref === source.branch && pr.base.sha === source.base,
    'PR head/base moved; refuse stale replay'
  )
}

/** @param {string} repo @param {string} token */
export function githubApi(repo, token) {
  requireValue(/^[\w.-]+\/[\w.-]+$/u.test(repo), 'invalid repository')
  requireValue(token, 'missing job-scoped GITHUB_TOKEN')
  return async (
    /** @type {string} */ resource,
    /** @type {string} */ method = 'GET',
    /** @type {any} */ body
  ) => {
    const response = await fetch(`https://api.github.com/repos/${repo}/${resource}`, {
      method,
      signal: AbortSignal.timeout(20000),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (!response.ok) throw new Error(`GitHub ${method} ${resource}: HTTP ${response.status}`)
    return method !== 'GET' || response.status === 204 ? null : response.json()
  }
}

/** Complete bounded pagination: hitting the cap is an error, never partial evidence.
 * @param {any} api @param {string} resource @param {string | null} key */
export async function inventory(api, resource, key) {
  const all = []
  for (let page = 1; page <= 20; page++) {
    const value = await api(
      `${resource}${resource.includes('?') ? '&' : '?'}per_page=100&page=${page}`
    )
    const rows = key ? value[key] : value
    requireValue(Array.isArray(rows), 'invalid API inventory')
    all.push(...rows)
    if (rows.length < 100) {
      if (key) requireValue(value.total_count === all.length, 'incomplete API inventory')
      return all
    }
  }
  throw new Error('inventory exceeds bounded 2000 rows')
}

/** @param {any} api @param {any} run */
export async function evidence(api, run) {
  const jobs = await inventory(
    api,
    `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`,
    'jobs'
  )
  let annotations = []
  if (jobs.length === 0 && run.check_suite_id) {
    const checks = await inventory(
      api,
      `check-suites/${run.check_suite_id}/check-runs`,
      'check_runs'
    )
    for (const check of checks)
      annotations.push(...(await inventory(api, `check-runs/${check.id}/annotations`, null)))
  }
  return { jobs, annotations }
}

/** Dispatch must be accepted first: a failed dispatch must leave the source
 * queued so a later external observation can retry. An accepted replacement repairs a failed
 * cancellation on the next observation without dispatching a second replacement.
 * @param {any} api @param {any} run @param {number} now */
async function cancelQueued(api, run, now) {
  try {
    const latest = await api(`actions/runs/${run.id}`)
    requireValue(
      latest.run_attempt === run.run_attempt && latest.status === 'queued',
      'source moved before cancellation'
    )
    const { jobs, annotations } = await evidence(api, latest)
    requireValue(
      refusalReason(latest, jobs, annotations, now) === 'hosted-queued-without-any-runner-15m',
      'source acquired a runner before cancellation'
    )
    await api(`actions/runs/${run.id}/cancel`, 'POST')
    return { sourceCancellation: 'accepted-not-completed' }
  } catch (error) {
    return { sourceCancellation: 'failed', cancellationError: String(error) }
  }
}

/** @param {any} api @param {string} repo @param {any} run @param {number} now */
export async function recover(api, repo, run, now) {
  const { jobs, annotations } = await evidence(api, run)
  const reason = refusalReason(run, jobs, annotations, now)
  if (!reason) return { status: 'not-a-hosted-refusal', sourceRun: run.id }
  const source = sourceIdentity(run)
  const marker = `CI fallback ${run.id}/${run.run_attempt}`
  const replacements = await inventory(
    api,
    `actions/workflows/ci.yml/runs?event=workflow_dispatch&created=${encodeURIComponent(`>=${run.created_at}`)}`,
    'workflow_runs'
  )
  if (replacements.some((r) => r.display_title === marker)) {
    const receipt = {
      status: 'already-dispatched',
      sourceRun: run.id,
      sourceAttempt: run.run_attempt,
    }
    if (run.status === 'queued') {
      validateLivePr(source, await api(`pulls/${source.number}`), repo)
      return { ...receipt, ...(await cancelQueued(api, run, now)) }
    }
    return receipt
  }
  validateLivePr(source, await api(`pulls/${source.number}`), repo)
  const ref = await api(
    `git/ref/heads/${source.branch.split('/').map(encodeURIComponent).join('/')}`
  )
  requireValue(ref.object?.sha === source.head, 'branch moved before dispatch')
  const latest = await api(`actions/runs/${run.id}`)
  requireValue(
    latest.run_attempt === run.run_attempt && latest.head_sha === run.head_sha,
    'source attempt changed before dispatch'
  )
  validateLivePr(source, await api(`pulls/${source.number}`), repo)
  await api('actions/workflows/ci.yml/dispatches', 'POST', {
    ref: source.branch,
    inputs: {
      runner: 'self-hosted',
      source_run: String(run.id),
      source_attempt: String(run.run_attempt),
      source_head: source.head,
      source_base: source.base,
    },
  })
  return {
    status: 'dispatch-accepted-not-completed',
    sourceRun: run.id,
    sourceAttempt: run.run_attempt,
    reason,
    ...source,
    requestedLabels: RECOVERY_LABELS,
    ...(run.status === 'queued' ? await cancelQueued(api, run, now) : {}),
  }
}

/** @param {any} api @param {string} repo @param {any} event @param {string} checkoutSha */
export async function validateRecovery(api, repo, event, checkoutSha) {
  const inputs = event.inputs ?? {}
  if (!inputs.source_run) {
    requireValue(
      !inputs.source_attempt && !inputs.source_head && !inputs.source_base,
      'partial recovery identity'
    )
    return { status: 'ordinary-run' }
  }
  requireValue(
    inputs.runner === 'self-hosted' &&
      /^\d+$/u.test(inputs.source_run) &&
      /^\d+$/u.test(inputs.source_attempt),
    'invalid recovery inputs'
  )
  const run = await api(`actions/runs/${inputs.source_run}`)
  requireValue(String(run.run_attempt) === inputs.source_attempt, 'source attempt moved')
  const source = sourceIdentity(run)
  requireValue(
    inputs.source_head === source.head &&
      inputs.source_base === source.base &&
      checkoutSha === source.head,
    'recovery checkout/head/base mismatch'
  )
  const { jobs, annotations } = await evidence(api, run)
  requireValue(
    refusalReason(run, jobs, annotations, Date.now()) ||
      (run.status === 'completed' &&
        run.conclusion === 'cancelled' &&
        jobs.length > 0 &&
        jobs.every((j) => unassigned(j) && j.steps?.length === 0) &&
        jobs.some(hostedJob)),
    'source was not refused before setup'
  )
  validateLivePr(source, await api(`pulls/${source.number}`), repo)
  return { status: 'recovery-bound-to-exact-head', sourceRun: run.id, ...source }
}

/** @param {any} receipt */
function report(receipt) {
  const date = new Date()
  const day = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(date)
  const line = JSON.stringify({
    timestamp: `${date.toISOString().slice(0, 10)}(${day}) ${date.toISOString().slice(11)}`,
    ...receipt,
  })
  console.log(line)
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n\`\`\`json\n${line}\n\`\`\`\n`)
}

async function main() {
  const mode = process.argv[2]
  const repo = process.env.GITHUB_REPOSITORY ?? ''
  const api = githubApi(repo, process.env.GITHUB_TOKEN ?? '')
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH ?? '', 'utf8'))
  if (mode === 'watch') {
    // Only the default-branch controller has actions:write; PR code never receives it.
    const runs = event.workflow_run
      ? [await api(`actions/runs/${event.workflow_run.id}`)]
      : await inventory(
          api,
          `actions/workflows/ci.yml/runs?event=pull_request&created=${encodeURIComponent(`>=${new Date(Date.now() - 86400000).toISOString()}`)}`,
          'workflow_runs'
        )
    for (const run of runs) {
      if (
        !(
          run.status === 'queued' ||
          (run.status === 'completed' && ['failure', 'startup_failure'].includes(run.conclusion))
        )
      )
        continue
      try {
        const receipt = await recover(api, repo, run, Date.now())
        report(receipt)
        if (receipt.sourceCancellation === 'failed') process.exitCode = 1
      } catch (error) {
        report({ status: 'refused', sourceRun: run.id, reason: String(error) })
        process.exitCode = 1
      }
    }
    return
  }
  requireValue(mode === 'bind' || mode === 'profile', 'unknown command')
  const checkoutSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  requireValue(
    checkoutSha === (process.env.EXPECTED_HEAD_SHA ?? process.env.GITHUB_SHA),
    'checkout is not exact event head'
  )
  report(await validateRecovery(api, repo, event, checkoutSha))
  if (mode === 'profile') {
    const disk = fs.statfsSync(process.cwd())
    report({
      runnerName: process.env.RUNNER_NAME,
      cpus: os.availableParallelism(),
      ramBytes: os.totalmem(),
      diskAvailableBytes: disk.bavail * disk.bsize,
      node: process.version,
      python: execFileSync('python3', ['--version'], { encoding: 'utf8' }).trim(),
    })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error) => {
    console.error(`[ci-hosted-fallback] ${error.message}`)
    process.exitCode = 1
  })
