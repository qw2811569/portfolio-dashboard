#!/usr/bin/env node
// @ts-check
// PD-32: read-only, fail-closed proof that main is the tree a full PR CI tested.
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
export const WORKFLOW_PATH = '.github/workflows/ci.yml'
export const PROOF_MARKER = 'PD32_REUSE_PROOF='
export const PROOF_STEP_NAME = 'Check @ts-check on new src files'
export const REUSE_CONDITION = "steps.npm-ci.outputs.reuse != 'true' && "
export const SEGMENT_JOBS = Object.freeze(['verify-static', 'verify-tests', 'verify-browser'])
export const REUSED_STEPS = Object.freeze({
  static: 'verify:local:static (lint + typecheck + checks)',
  'launcher-smoke': 'test:launcher-smoke',
  'playwright-install': 'Install Playwright Chromium',
  tests: 'verify:local:tests (vitest)',
  'dev-server-start': 'Start local dev server',
  'a11y-e2e': 'a11y e2e (browser accessibility tree)',
  'hpi-e2e': 'HPI consumers e2e (hook to three surfaces)',
  'chips-verdict-e2e': 'chips verdict geometry e2e (375 / 1280)',
  'evidence-witness': 'e2e evidence output witness (screenshots stay out of tracked trees)',
  build: 'verify:local:build (build + health + smoke + spectrum + global tap-target + overlay)',
  'dev-server-stop': 'Stop local dev server',
})
export const SEGMENT_REUSED_STEPS = Object.freeze({
  'verify-static': Object.freeze({
    static: REUSED_STEPS.static,
  }),
  'verify-tests': Object.freeze({
    'playwright-install': REUSED_STEPS['playwright-install'],
    tests: REUSED_STEPS.tests,
  }),
  'verify-browser': Object.freeze({
    'launcher-smoke': REUSED_STEPS['launcher-smoke'],
    'playwright-install': REUSED_STEPS['playwright-install'],
    'dev-server-start': REUSED_STEPS['dev-server-start'],
    'a11y-e2e': REUSED_STEPS['a11y-e2e'],
    'hpi-e2e': REUSED_STEPS['hpi-e2e'],
    'chips-verdict-e2e': REUSED_STEPS['chips-verdict-e2e'],
    'evidence-witness': REUSED_STEPS['evidence-witness'],
    build: REUSED_STEPS.build,
    'dev-server-stop': REUSED_STEPS['dev-server-stop'],
  }),
})
const SHA = /^[0-9a-f]{40}$/u
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u
const proofKeys = [
  'schema',
  'repo',
  'mainSha',
  'pr',
  'run',
  'attempt',
  'job',
  'head',
  'checkout',
  'mainTree',
  'testedTree',
]

function insist(value, reason) {
  if (!value) throw new Error(reason)
}
const positive = (value) => Number.isSafeInteger(value) && value > 0
const success = (value) => value?.status === 'completed' && value?.conclusion === 'success'

/** Both the workflow and the watch get a fresh, bounded API inventory.
 * @param {(resource: string) => any} api @param {string} resource @param {string | null} key
 */
export function inventory(api, resource, key) {
  const all = []
  let total
  for (let page = 1; page <= 10; page++) {
    const value = api(`${resource}${resource.includes('?') ? '&' : '?'}per_page=100&page=${page}`)
    const rows = key === null ? value : value?.[key]
    insist(Array.isArray(rows) && rows.length <= 100, 'malformed API inventory')
    insist(
      rows.every((row) => row && typeof row === 'object' && !Array.isArray(row)),
      'malformed API inventory row'
    )
    if (key !== null) {
      insist(
        Number.isSafeInteger(value.total_count) && value.total_count >= 0,
        'missing inventory count'
      )
      if (total === undefined) total = value.total_count
      insist(total === value.total_count, 'API inventory changed during pagination')
    }
    all.push(...rows)
    if (rows.length < 100) {
      insist(total === undefined || all.length === total, 'incomplete API inventory')
      return all
    }
  }
  throw new Error('API inventory exceeds bounded pagination')
}

/** Deliberately accept only the checkout configurations we can prove select PR head.
 * YAML is loaded only after npm ci, or on the watch's reuse path (legacy full runs need no dependency).
 */
export function checkedOutCommit(workflowText, head) {
  const workflow = require('yaml').parse(workflowText)
  for (const jobName of SEGMENT_JOBS) {
    const steps = workflow?.jobs?.[jobName]?.steps
    insist(Array.isArray(steps), `workflow has no ${jobName} steps`)
    const checkouts = steps.filter((step) =>
      String(step?.uses ?? '').startsWith('actions/checkout@')
    )
    insist(checkouts.length === 1, `workflow ${jobName} checkout is not unique`)
    const checkout = checkouts[0]
    insist(
      checkout.id === 'checkout' && checkout.name === 'Checkout' && checkout.if === undefined,
      `unsupported workflow checkout step in ${jobName}`
    )
    insist(
      [
        "${{ github.event_name == 'pull_request' && github.event.pull_request.head.sha || github.sha }}",
        '${{ github.event.pull_request.head.sha || github.sha }}',
      ].includes(checkout.with?.ref),
      `workflow ${jobName} does not explicitly checkout PR head`
    )
  }
  insist(SHA.test(head), 'invalid checkout commit')
  return head
}

export function parseProof(raw) {
  const proof = typeof raw === 'string' ? JSON.parse(raw) : raw
  insist(proof && typeof proof === 'object' && !Array.isArray(proof), 'invalid reuse proof')
  insist(
    Object.keys(proof).sort().join(',') === [...proofKeys].sort().join(','),
    'unknown reuse proof shape'
  )
  insist(
    proof.schema === 'ci-pr-tree-reuse/v1' && REPO.test(proof.repo),
    'invalid reuse proof identity'
  )
  for (const key of ['mainSha', 'head', 'checkout', 'mainTree', 'testedTree'])
    insist(SHA.test(proof[key]), `invalid proof ${key}`)
  for (const key of ['pr', 'run', 'attempt', 'job'])
    insist(positive(proof[key]), `invalid proof ${key}`)
  insist(
    proof.checkout === proof.head && proof.mainTree === proof.testedTree,
    'inconsistent reuse proof'
  )
  return proof
}

/** Used by the watch on the exact main job's log, never another run's summary. */
export function proofFromLog(log) {
  const lines = String(log).split(/\r?\n/u)
  const matches = lines.flatMap((line) => {
    const match = /^(?:[0-9T:.-]+Z )?PD32_REUSE_PROOF=(\{.*\})$/u.exec(line)
    return match ? [match[1]] : []
  })
  insist(matches.length === 1, 'main job has no unique reuse proof')
  return parseProof(matches[0])
}

/** The PR's merge workflow can differ from its checkout source. Require the run's
 * own final-guard readback too, rather than inferring an executed SHA from a current ref.
 */
export function checkoutFromLog(log, run, head) {
  const pattern = new RegExp(
    `^(?:[0-9T:.-]+Z )?\\[verify-local final\\] run ${run.id} attempt ${run.run_attempt} · checkout HEAD ([0-9a-f]{40}) · 預期 head ([0-9a-f]{40})$`,
    'gmu'
  )
  const matches = [...String(log).replace(/\r/gu, '').matchAll(pattern)]
  insist(
    matches.length === 1 && matches[0][1] === head && matches[0][2] === head,
    'PR run log does not prove the actual checkout was final PR head'
  )
  return matches[0][1]
}

/** @param {{ api: (resource: string) => any, repo: string, mainSha: string,
 * event?: string, ref?: string, claim?: any, workflowId?: number }} options */
export function verifyPrTree({
  api,
  repo,
  mainSha,
  event = 'push',
  ref = 'refs/heads/main',
  claim,
  workflowId,
}) {
  let comparison
  try {
    insist(
      event === 'push' && ref === 'refs/heads/main',
      'only push to main can reuse PR verification'
    )
    insist(REPO.test(repo) && SHA.test(mainSha), 'invalid main identity')
    const main = api(`commits/${mainSha}`)
    insist(main?.sha === mainSha && SHA.test(main.commit?.tree?.sha), 'malformed main commit')
    const associated = inventory(api, `commits/${mainSha}/pulls`, null)
    insist(
      associated.length === 1 && positive(associated[0]?.number),
      'main commit must have exactly one associated PR'
    )
    const pr = api(`pulls/${associated[0].number}`)
    insist(
      pr?.number === associated[0].number &&
        pr.merged === true &&
        pr.state === 'closed' &&
        pr.merge_commit_sha === mainSha &&
        pr.base?.ref === 'main' &&
        pr.base?.repo?.full_name === repo &&
        pr.head?.repo?.full_name === repo &&
        SHA.test(pr.head?.sha) &&
        Number.isFinite(Date.parse(pr.merged_at)),
      'PR is not an exact merged main PR'
    )
    const workflow = api('actions/workflows/ci.yml')
    insist(
      positive(workflow?.id) &&
        workflow.name === 'CI' &&
        workflow.path === WORKFLOW_PATH &&
        workflow.state === 'active' &&
        (workflowId === undefined || workflow.id === workflowId),
      'CI workflow identity mismatch'
    )
    const runs = inventory(
      api,
      `actions/workflows/${workflow.id}/runs?event=pull_request&head_sha=${pr.head.sha}`,
      'workflow_runs'
    )
    insist(
      runs.length > 0 &&
        runs.every((run) => positive(run?.id)) &&
        new Set(runs.map((run) => run.id)).size === runs.length,
      'missing or malformed PR run inventory'
    )
    const latest = [...runs].sort((a, b) => b.id - a.id)[0]
    const run = api(`actions/runs/${latest.id}`)
    insist(
      run?.id === latest.id &&
        positive(run.run_attempt) &&
        run.workflow_id === workflow.id &&
        run.path === WORKFLOW_PATH &&
        run.event === 'pull_request' &&
        run.head_sha === pr.head.sha &&
        run.repository?.full_name === repo &&
        run.head_repository?.full_name === repo &&
        success(run),
      'latest PR run is not successful exact-head pull_request CI'
    )
    insist(
      Number.isFinite(Date.parse(run.updated_at)) &&
        Date.parse(run.updated_at) <= Date.parse(pr.merged_at),
      'PR run was not complete before merge'
    )
    if (claim) {
      parseProof(claim)
      insist(
        claim.repo === repo &&
          claim.mainSha === mainSha &&
          claim.pr === pr.number &&
          claim.run === run.id &&
          claim.attempt === run.run_attempt,
        'reuse reference is not the latest exact PR run'
      )
    }
    const jobs = inventory(api, `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`, 'jobs')
    const gates = jobs.filter((job) => job?.name === 'verify-local')
    insist(
      gates.length === 1 && !jobs.some((job) => job?.name === 'verify-local-deferred'),
      'PR run is deferred or lacks unique verify-local'
    )
    const gate = gates[0]
    insist(
      positive(gate.id) &&
        gate.run_id === run.id &&
        gate.run_attempt === run.run_attempt &&
        gate.head_sha === pr.head.sha &&
        success(gate),
      'PR verify-local job did not succeed at exact head/attempt'
    )
    const segmentJobs = []
    for (const seg of SEGMENT_JOBS) {
      const segMatches = jobs.filter((job) => job?.name === seg)
      insist(segMatches.length === 1, `PR run lacks unique ${seg}`)
      const segJob = segMatches[0]
      insist(
        positive(segJob.id) &&
          segJob.run_id === run.id &&
          segJob.run_attempt === run.run_attempt &&
          segJob.head_sha === pr.head.sha &&
          success(segJob) &&
          Array.isArray(segJob.steps),
        `PR ${seg} job did not succeed at exact head/attempt`
      )
      for (const name of [
        'Checkout',
        'Step outcomes and time budget report',
        ...Object.values(SEGMENT_REUSED_STEPS[seg]),
      ]) {
        const steps = segJob.steps.filter((step) => step?.name === name)
        insist(
          steps.length === 1 && success(steps[0]),
          `PR step did not succeed in ${seg}: ${name}`
        )
      }
      segmentJobs.push(segJob)
    }
    const file = api(`contents/${WORKFLOW_PATH}?ref=${pr.head.sha}`)
    insist(
      file?.type === 'file' &&
        file.path === WORKFLOW_PATH &&
        file.encoding === 'base64' &&
        typeof file.content === 'string',
      'missing tested workflow source'
    )
    const encoded = file.content.replace(/\s/gu, '')
    const source = Buffer.from(encoded, 'base64')
    insist(
      source.length <= 1024 * 1024 && source.toString('base64') === encoded,
      'malformed tested workflow source'
    )
    const checkout = checkedOutCommit(source.toString('utf8'), pr.head.sha)
    for (const segJob of segmentJobs)
      checkoutFromLog(api(`actions/jobs/${segJob.id}/logs`), run, checkout)
    const tested = api(`commits/${checkout}`)
    insist(
      tested?.sha === checkout && SHA.test(tested.commit?.tree?.sha),
      'malformed tested commit'
    )
    comparison = {
      mainSha,
      checkout,
      mainTree: main.commit.tree.sha,
      testedTree: tested.commit.tree.sha,
    }
    insist(
      main.commit.tree.sha === tested.commit.tree.sha,
      'main tree differs from the tested checkout tree'
    )
    const proof = {
      schema: 'ci-pr-tree-reuse/v1',
      repo,
      mainSha,
      pr: pr.number,
      run: run.id,
      attempt: run.run_attempt,
      job: gate.id,
      head: pr.head.sha,
      checkout,
      mainTree: main.commit.tree.sha,
      testedTree: tested.commit.tree.sha,
    }
    if (claim)
      insist(
        proofKeys.every((key) => proof[key] === claim[key]),
        'reuse proof differs from independent API evidence'
      )
    return { reuse: true, reason: 'same tree verified by complete successful PR CI', proof }
  } catch (error) {
    return {
      reuse: false,
      reason: error instanceof Error ? error.message : 'unknown verification error',
      ...(comparison ? { comparison } : {}),
    }
  }
}

/** Bounded read-only gh transport; credentials stay inside gh. No response/log bodies in errors. */
export function githubReader(repo, { deadlineMs = 180_000, binary = 'gh' } = {}) {
  insist(REPO.test(repo), 'invalid repository')
  const deadline = Date.now() + deadlineMs
  return (resource) => {
    insist(Date.now() < deadline, 'GitHub API verification deadline exceeded')
    try {
      const isLog = /^actions\/jobs\/[1-9][0-9]*\/logs$/u.test(resource)
      const output = execFileSync(binary, ['api', `repos/${repo}/${resource}`], {
        encoding: 'utf8',
        timeout: Math.max(1, Math.min(isLog ? 60_000 : 15_000, deadline - Date.now())),
        maxBuffer: (isLog ? 64 : 4) * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      return isLog ? output : JSON.parse(output)
    } catch (error) {
      throw new Error(
        `GitHub API read failed: ${resource} (${error.code || error.status || 'transport/JSON error'})`
      )
    }
  }
}

export function reportProof(raw, env, out = console.log) {
  if (!raw) return
  const proof = parseProof(raw)
  insist(
    env.GITHUB_EVENT_NAME === 'push' &&
      env.GITHUB_REF === 'refs/heads/main' &&
      env.GITHUB_SHA === proof.mainSha &&
      env.GITHUB_REPOSITORY === proof.repo,
    'proof does not belong to this main push'
  )
  const skipped =
    env.GITHUB_JOB && Object.hasOwn(SEGMENT_REUSED_STEPS, env.GITHUB_JOB)
      ? Object.keys(SEGMENT_REUSED_STEPS[env.GITHUB_JOB])
      : Object.keys(REUSED_STEPS)
  const lines = [
    '### PR tree verification reused',
    '',
    `PR #${proof.pr}; run ${proof.run}, attempt ${proof.attempt}, job ${proof.job}.`,
    `PR head / tested checkout: ${proof.head} / ${proof.checkout}.`,
    `Main tree: ${proof.mainTree}; tested tree: ${proof.testedTree}.`,
    `Not rerun on this push: ${skipped.join(', ')}.`,
    '',
  ]
  for (const line of lines) out(line)
  out(`${PROOF_MARKER}${JSON.stringify(proof)}`)
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, lines.join('\n'))
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `proof=${JSON.stringify(proof)}\n`)
}

/** Activation belongs only to the push probe. The watch and readonly replay must
 * still verify existing reuse receipts after the switch has been turned off.
 */
export function probeReuse(env, api) {
  if (env.GITHUB_EVENT_NAME !== 'push' || env.GITHUB_REF !== 'refs/heads/main')
    return { reuse: false, reason: 'only push to main can reuse PR verification' }
  if (env.CI_MAIN_TREE_REUSE !== 'true')
    return {
      reuse: false,
      reason: 'CI_MAIN_TREE_REUSE is not exactly true; full CI remains enabled',
    }
  const repo = env.GITHUB_REPOSITORY
  return verifyPrTree({ api: api ?? githubReader(repo), repo, mainSha: env.GITHUB_SHA })
}

export function main(args, env = process.env, io = {}) {
  const out = io.out ?? console.log
  const mode = args[0] ?? 'probe'
  if (mode === 'report') return reportProof(env.PR_TREE_REUSE_PROOF, env)
  if (mode === 'history') {
    const repo = args[1],
      api = io.api ?? githubReader(repo)
    const commits = api('commits?sha=main&per_page=30')
    insist(Array.isArray(commits), 'malformed main history')
    for (const commit of commits) {
      const result = verifyPrTree({ api, repo, mainSha: commit?.sha })
      out(`${commit?.sha}: ${result.reuse ? 'REUSE' : 'FULL RUN'}: ${result.reason}`)
      if (result.comparison && !result.reuse) {
        out(JSON.stringify(result.comparison))
        return result
      }
    }
    throw new Error(
      'no successfully tested PR with a different main tree found in the latest 30 commits'
    )
  }
  const replay = mode === 'replay'
  insist(mode === 'probe' || replay, 'expected probe, report or replay')
  const repo = replay ? args[1] : env.GITHUB_REPOSITORY
  let mainSha = replay ? args[2] : env.GITHUB_SHA
  let result
  if (!replay) result = probeReuse(env, io.api)
  else {
    const api = io.api ?? githubReader(repo)
    if (replay && /^[0-9a-f]{7,40}$/u.test(mainSha)) mainSha = api(`commits/${mainSha}`)?.sha
    result = verifyPrTree({ api, repo, mainSha })
  }
  out(`[PR tree reuse] ${result.reuse ? 'REUSE' : 'FULL RUN'}: ${result.reason}`)
  if (result.proof) out(JSON.stringify(result.proof))
  if (result.comparison) out(JSON.stringify(result.comparison))
  if (!replay && env.GITHUB_OUTPUT)
    appendFileSync(
      env.GITHUB_OUTPUT,
      `reuse=${result.reuse}\nproof=${result.proof ? JSON.stringify(result.proof) : ''}\n`
    )
  return result
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(
      `[PR tree reuse] ${error instanceof Error ? error.message : 'verification failed'}`
    )
    process.exitCode = 1
  }
}
