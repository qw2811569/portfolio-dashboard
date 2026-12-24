import { evaluate } from '../../scripts/check-workflow-runner-routing.mjs'
import { renderGroup, eventContext } from '../../scripts/check-ci-merge-ready.mjs'
// @ts-check
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import {
  inventory,
  recover,
  refusalReason,
  sourceIdentity,
  validateRecovery,
} from '../../scripts/ci-hosted-fallback.mjs'

const head = 'a'.repeat(40),
  base = 'b'.repeat(40)
const repo = 'owner/repo'
const now = Date.parse('2026-10-13T10:00:00Z')
const source = () => ({
  id: 100,
  run_attempt: 1,
  event: 'pull_request',
  path: '.github/workflows/ci.yml',
  status: 'completed',
  conclusion: 'failure',
  head_sha: head,
  head_branch: 'ci/example',
  created_at: '2026-10-13T09:00:00Z',
  pull_requests: [
    {
      number: 7,
      head: { sha: head, ref: 'ci/example', repo: { id: 1 } },
      base: { sha: base, ref: 'main', repo: { id: 1 } },
    },
  ],
})
const live = () => ({
  number: 7,
  state: 'open',
  head: { sha: head, ref: 'ci/example', repo: { id: 1, full_name: repo } },
  base: { sha: base, ref: 'main', repo: { id: 1, full_name: repo } },
})
const refused = () => ({
  name: 'detect-paths',
  runner_id: 0,
  steps: [],
  labels: ['ubuntu-24.04'],
  status: 'completed',
  conclusion: 'failure',
})
/** @param {any} options */
function platform(options = {}) {
  const calls = []
  const run = options.run ?? source()
  const jobs = options.jobs ?? [refused()]
  const api = async (resource, method = 'GET', body) => {
    calls.push({ resource, method, body })
    if (resource.includes('/jobs?')) return { total_count: jobs.length, jobs }
    if (resource.includes('runs?event=workflow_dispatch'))
      return {
        total_count: options.replacements?.length ?? 0,
        workflow_runs: options.replacements ?? [],
      }
    if (resource.startsWith('pulls/')) return options.pr ?? live()
    if (resource.startsWith('git/ref/')) return { object: { sha: options.refSha ?? head } }
    if (resource === 'actions/runs/100') return options.latest ?? run
    if (resource.endsWith('/cancel')) {
      if (options.cancelError) throw new Error('cancel temporarily rejected')
      return null
    }
    if (resource.endsWith('/dispatches')) {
      if (options.dispatchError) throw new Error('dispatch temporarily rejected')
      return null
    }
    if (resource.includes('/check-runs?')) return { total_count: 1, check_runs: [{ id: 4 }] }
    if (resource.includes('/annotations?')) return options.annotations ?? []
    throw new Error(`unexpected API ${resource}`)
  }
  return { api, calls, run }
}

describe('hosted refusal and exact-head recovery', () => {
  it('native hosted refusal dispatches one self-hosted run with immutable PR identities', async () => {
    const p = platform()
    const receipt = await recover(p.api, repo, p.run, now)
    expect(receipt.status).toBe('dispatch-accepted-not-completed')
    expect(receipt.requestedLabels).toEqual(['self-hosted', 'jcv-code-dev-ci'])
    expect(receipt.runner).toBeUndefined()
    expect(p.calls.filter((c) => c.method === 'POST')).toEqual([
      {
        resource: 'actions/workflows/ci.yml/dispatches',
        method: 'POST',
        body: {
          ref: 'ci/example',
          inputs: {
            runner: 'self-hosted',
            source_run: '100',
            source_attempt: '1',
            source_head: head,
            source_base: base,
          },
        },
      },
    ])
  })
  // Keep historical run labels covered; new workflow routes are pinned to ubuntu-24.04.
  it.each(['ubuntu-24.04', 'ubuntu-latest', 'ubuntu-22.04'])(
    'standard hosted label %s supports refusal, queue and cancelled binding',
    async (label) => {
      const jobs = [{ ...refused(), labels: [label] }]
      const p = platform({ jobs })
      expect((await recover(p.api, repo, p.run, now)).status).toBe(
        'dispatch-accepted-not-completed'
      )
      expect(
        refusalReason({ ...source(), status: 'queued', conclusion: null }, jobs, [], now)
      ).toBe('hosted-queued-without-any-runner-15m')
      const cancelled = platform({
        run: { ...source(), conclusion: 'cancelled' },
        jobs: [{ ...jobs[0], conclusion: 'cancelled' }],
      })
      const event = {
        inputs: {
          runner: 'self-hosted',
          source_run: '100',
          source_attempt: '1',
          source_head: head,
          source_base: base,
        },
      }
      expect((await validateRecovery(cancelled.api, repo, event, head)).status).toBe(
        'recovery-bound-to-exact-head'
      )
    }
  )
  it.each([
    ['windows-latest'],
    ['macos-latest'],
    ['ubuntu-24.04-arm'],
    ['ubuntu-22.04-8core'],
    ['self-hosted', 'ubuntu-24.04'],
  ])('unknown or self-hosted pool %j cannot trigger recovery', async (...labels) => {
    const p = platform({ jobs: [{ ...refused(), labels }] })
    expect((await recover(p.api, repo, p.run, now)).status).toBe('not-a-hosted-refusal')
    expect(p.calls.some((call) => call.method === 'POST')).toBe(false)
  })
  it('long queued jobs are replayed before cancellation; an assigned sibling prevents it', async () => {
    const run = { ...source(), status: 'queued', conclusion: null }
    const p = platform({ run, jobs: [{ ...refused(), status: 'queued', conclusion: null }] })
    await recover(p.api, repo, run, now)
    expect(p.calls.filter((c) => c.method === 'POST').map((c) => c.resource)).toEqual([
      'actions/workflows/ci.yml/dispatches',
      'actions/runs/100/cancel',
    ])
    expect(refusalReason(run, [refused(), { ...refused(), runner_id: 21 }], [], now)).toBe(null)
    expect(refusalReason(run, [refused()], [], Date.parse(run.created_at) + 14 * 60000)).toBe(null)
  })
  it('native null waiting/skipped runner identity participates in queued cancellation binding', async () => {
    const queued = { ...source(), status: 'queued', conclusion: null }
    const jobs = [
      refused(),
      {
        ...refused(),
        name: 'verify-local',
        runner_id: null,
        labels: ['self-hosted'],
        conclusion: null,
      },
    ]
    expect(refusalReason(queued, jobs, [], now)).toBe('hosted-queued-without-any-runner-15m')
    expect(refusalReason(queued, [...jobs, { ...refused(), runner_id: undefined }], [], now)).toBe(
      null
    )
    const cancelled = { ...source(), conclusion: 'cancelled' }
    const p = platform({
      run: cancelled,
      jobs: [
        { ...refused(), conclusion: 'cancelled' },
        { ...jobs[1], conclusion: 'skipped' },
      ],
    })
    const event = {
      inputs: {
        runner: 'self-hosted',
        source_run: '100',
        source_attempt: '1',
        source_head: head,
        source_base: base,
      },
    }
    expect((await validateRecovery(p.api, repo, event, head)).status).toBe(
      'recovery-bound-to-exact-head'
    )
  })
  it('transient dispatch failure leaves source queued; cancellation failure repairs without a second dispatch', async () => {
    const run = { ...source(), status: 'queued', conclusion: null }
    const denied = platform({ run, dispatchError: true })
    await expect(recover(denied.api, repo, run, now)).rejects.toThrow('dispatch temporarily')
    expect(denied.calls.some((c) => c.resource.endsWith('/cancel'))).toBe(false)
    const cancelFailed = platform({ run, cancelError: true })
    expect((await recover(cancelFailed.api, repo, run, now)).sourceCancellation).toBe('failed')
    const repaired = platform({ run, replacements: [{ display_title: 'CI fallback 100/1' }] })
    expect((await recover(repaired.api, repo, run, now)).sourceCancellation).toBe(
      'accepted-not-completed'
    )
    expect(repaired.calls.filter((c) => c.method === 'POST').map((c) => c.resource)).toEqual([
      'actions/runs/100/cancel',
    ])
  })
  it('an accepted replacement cannot cancel a newer source attempt', async () => {
    const run = { ...source(), status: 'queued', conclusion: null }
    const p = platform({
      run,
      latest: { ...run, run_attempt: 2 },
      replacements: [{ display_title: 'CI fallback 100/1' }],
    })
    expect((await recover(p.api, repo, run, now)).sourceCancellation).toBe('failed')
    expect(p.calls.some((c) => c.resource.endsWith('/cancel'))).toBe(false)
  })
  it.each(['failure', 'timed_out', 'cancelled'])(
    'an actual code %s never triggers replay',
    async (conclusion) => {
      const p = platform({
        jobs: [
          refused(),
          {
            name: 'verify-local',
            runner_id: 21,
            labels: ['self-hosted'],
            conclusion,
            steps: [
              { name: 'Checkout', conclusion: 'success' },
              { name: 'vitest', conclusion },
            ],
          },
        ],
      })
      expect((await recover(p.api, repo, p.run, now)).status).toBe('not-a-hosted-refusal')
      expect(p.calls.some((c) => c.method === 'POST')).toBe(false)
    }
  )
  it('detect-guard failure before checkout can recover', () => {
    expect(
      refusalReason(
        source(),
        [
          refused(),
          {
            name: 'verify-local',
            runner_id: 21,
            conclusion: 'failure',
            steps: [
              { name: 'Refuse to pass when detect-paths did not succeed', conclusion: 'failure' },
              { name: 'Checkout', conclusion: 'skipped' },
            ],
          },
        ],
        [],
        now
      )
    ).toBe('hosted-refused-before-setup')
  })
  it('a guard failure cannot conceal a second real failure in the same job', () => {
    expect(
      refusalReason(
        source(),
        [
          refused(),
          {
            name: 'verify-local',
            runner_id: 21,
            conclusion: 'failure',
            steps: [
              { name: 'Refuse to pass when detect-paths did not succeed', conclusion: 'failure' },
              { name: 'vitest', conclusion: 'failure' },
            ],
          },
        ],
        [],
        now
      )
    ).toBe(null)
  })
  it('zero jobs needs an explicit billing annotation, not merely startup_failure', async () => {
    const run = { ...source(), conclusion: 'startup_failure', check_suite_id: 3 }
    const p = platform({
      run,
      jobs: [],
      annotations: [
        {
          message:
            'The job was not started because recent account payments have failed. Please check billing.',
        },
      ],
    })
    expect((await recover(p.api, repo, run, now)).reason).toBe(
      'platform-billing-refusal-without-jobs'
    )
    expect(refusalReason(run, [], [{ message: 'Invalid workflow YAML' }], now)).toBe(null)
  })
  it.each(['head', 'base', 'ref', 'closed'])(
    'moved %s identity rejects without any write',
    async (kind) => {
      const pr = live()
      if (kind === 'head') pr.head.sha = 'c'.repeat(40)
      if (kind === 'base') pr.base.sha = 'c'.repeat(40)
      if (kind === 'ref') pr.head.ref = 'other'
      if (kind === 'closed') pr.state = 'closed'
      const p = platform({ pr })
      await expect(recover(p.api, repo, p.run, now)).rejects.toThrow()
      expect(p.calls.some((c) => c.method === 'POST')).toBe(false)
    }
  )
  it('fork and ambiguous source PR inventories are not admitted', () => {
    const run = source()
    run.pull_requests[0].head.repo.id = 2
    expect(() => sourceIdentity(run)).toThrow('fork')
    expect(() => sourceIdentity({ ...source(), pull_requests: [] })).toThrow('ambiguous')
  })
  it('source rerun and branch movement are rejected before dispatch', async () => {
    for (const options of [
      { latest: { ...source(), run_attempt: 2 } },
      { refSha: 'c'.repeat(40) },
    ]) {
      const p = platform(options)
      await expect(recover(p.api, repo, p.run, now)).rejects.toThrow()
      expect(p.calls.some((c) => c.resource.endsWith('/dispatches'))).toBe(false)
    }
  })
  it('source attempt marker stops repeated observations, including failed replacements', async () => {
    const p = platform({
      replacements: [
        { display_title: 'CI fallback 100/1', status: 'completed', conclusion: 'failure' },
      ],
    })
    expect((await recover(p.api, repo, p.run, now)).status).toBe('already-dispatched')
    expect(p.calls.some((c) => c.method === 'POST')).toBe(false)
  })
  it('incomplete native inventory refuses, and later pages participate in totals', async () => {
    await expect(
      inventory(async () => ({ jobs: [], total_count: 1 }), 'jobs', 'jobs')
    ).rejects.toThrow('incomplete')
    let pages = 0
    const rows = await inventory(
      async () => ({ total_count: 101, jobs: ++pages === 1 ? Array(100).fill({}) : [{}] }),
      'jobs',
      'jobs'
    )
    expect(rows).toHaveLength(101)
    expect(pages).toBe(2)
  })
  it('recovery binding checks source attempt, checkout, refusal, and live base at both boundaries', async () => {
    const event = {
      inputs: {
        runner: 'self-hosted',
        source_run: '100',
        source_attempt: '1',
        source_head: head,
        source_base: base,
      },
    }
    const p = platform()
    expect((await validateRecovery(p.api, repo, event, head)).status).toBe(
      'recovery-bound-to-exact-head'
    )
    await expect(validateRecovery(p.api, repo, event, 'c'.repeat(40))).rejects.toThrow('checkout')
    await expect(
      validateRecovery(p.api, repo, { inputs: { ...event.inputs, source_attempt: '2' } }, head)
    ).rejects.toThrow('attempt')
    const code = platform({
      jobs: [{ ...refused(), runner_id: 5, steps: [{ name: 'Checkout', conclusion: 'success' }] }],
    })
    await expect(validateRecovery(code.api, repo, event, head)).rejects.toThrow('not refused')
    await expect(
      validateRecovery(p.api, repo, { inputs: { source_head: head } }, head)
    ).rejects.toThrow('partial')
  })
  it.each(['missing', 'forged'])(
    'recovery rejects a %s source_base before static can use it',
    async (mutation) => {
      const p = platform()
      const inputs = {
        runner: 'self-hosted',
        source_run: '100',
        source_attempt: '1',
        source_head: head,
        source_base: mutation === 'forged' ? 'c'.repeat(40) : undefined,
      }
      await expect(validateRecovery(p.api, repo, { inputs }, head)).rejects.toThrow(
        'recovery checkout/head/base mismatch'
      )
      expect(p.calls.map((call) => call.resource)).toEqual(['actions/runs/100'])
    }
  )
  it('standalone source_base without source_run is rejected without API access', async () => {
    const p = platform()
    await expect(
      validateRecovery(p.api, repo, { inputs: { source_base: base } }, head)
    ).rejects.toThrow('partial recovery identity')
    expect(p.calls).toEqual([])
  })
  it('M1: an unassigned self-hosted failure is never a hosted refusal', async () => {
    const p = platform({ jobs: [{ ...refused(), labels: ['self-hosted', 'jcv-ci-1'] }] })
    expect((await recover(p.api, repo, p.run, now)).status).toBe('not-a-hosted-refusal')
    expect(p.calls.some((c) => c.method === 'POST')).toBe(false)
  })
  it('M8: binding rejects a recovery requested on hosted', async () => {
    const p = platform()
    await expect(
      validateRecovery(
        p.api,
        repo,
        {
          inputs: {
            runner: 'hosted',
            source_run: '100',
            source_attempt: '1',
            source_head: head,
            source_base: base,
          },
        },
        head
      )
    ).rejects.toThrow('invalid recovery inputs')
  })
  it('M16: cancelled jobs that never requested hosted cannot bind', async () => {
    const p = platform({
      run: { ...source(), conclusion: 'cancelled' },
      jobs: [{ ...refused(), conclusion: 'cancelled', labels: ['self-hosted', 'jcv-ci-1'] }],
    })
    await expect(
      validateRecovery(
        p.api,
        repo,
        {
          inputs: {
            runner: 'self-hosted',
            source_run: '100',
            source_attempt: '1',
            source_head: head,
            source_base: base,
          },
        },
        head
      )
    ).rejects.toThrow('not refused')
  })
  it('M6: a successful Checkout cannot be concealed by a claimed detect guard failure', () => {
    expect(
      refusalReason(
        source(),
        [
          refused(),
          {
            name: 'verify-local',
            runner_id: 5,
            conclusion: 'failure',
            steps: [
              { name: 'Refuse to pass when detect-paths did not succeed', conclusion: 'failure' },
              { name: 'Checkout', conclusion: 'success' },
            ],
          },
        ],
        [],
        now
      )
    ).toBe(null)
  })
  it('dispatch replacements never recursively recover', () => {
    expect(refusalReason({ ...source(), event: 'workflow_dispatch' }, [refused()], [], now)).toBe(
      null
    )
  })
  it('split topology: detect-guard failures across all three segments + gate recover; real segment failure never recovers', () => {
    const segGuardJobs = ['verify-static', 'verify-tests', 'verify-browser'].map((name) => ({
      name,
      runner_id: 21,
      conclusion: 'failure',
      steps: [
        { name: 'Refuse to pass when detect-paths did not succeed', conclusion: 'failure' },
        { name: 'Checkout', conclusion: 'skipped' },
      ],
    }))
    const gateJob = {
      name: 'verify-local',
      runner_id: 22,
      conclusion: 'failure',
      steps: [
        { name: 'detect-paths and all three verify jobs must be success', conclusion: 'failure' },
      ],
    }
    expect(refusalReason(source(), [refused(), ...segGuardJobs, gateJob], [], now)).toBe(
      'hosted-refused-before-setup'
    )
    const realFailure = segGuardJobs.map((j) =>
      j.name === 'verify-tests'
        ? {
            ...j,
            steps: [
              { name: 'Checkout', conclusion: 'success' },
              { name: 'verify:local:tests (vitest)', conclusion: 'failure' },
            ],
          }
        : j
    )
    expect(refusalReason(source(), [refused(), ...realFailure, gateJob], [], now)).toBe(null)
  })
})

const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
describe('external process witness', () => {
  it('real watch CLI calls the platform dispatch API; malformed inventory exits nonzero without dispatch', () => {
    for (const [badInventory, queued] of [
      [false, false],
      [true, false],
      [false, true],
    ]) {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'p1-hosted-watch-'))
      dirs.push(dir)
      const eventPath = path.join(dir, 'event.json'),
        ledger = path.join(dir, 'writes.jsonl'),
        preload = path.join(dir, 'platform.mjs')
      writeFileSync(eventPath, JSON.stringify({ workflow_run: { id: 100 } }))
      // Test observer owns expected payload and records actual API writes outside the CLI.
      writeFileSync(
        preload,
        `import fs from 'node:fs';\nconst run=${JSON.stringify(queued ? { ...source(), status: 'queued', conclusion: null } : source())},pr=${JSON.stringify(live())};\nglobalThis.fetch=async(url,options)=>{const r=new URL(url).pathname;let value;\nif(options.method==='POST'){fs.appendFileSync(${JSON.stringify(ledger)},JSON.stringify({path:r,body:options.body?JSON.parse(options.body):null})+'\\n');return new Response(null,{status:r.endsWith('/cancel')?202:204});}\nif(r.endsWith('/jobs'))value={total_count:1,jobs:${badInventory ? '[]' : JSON.stringify([refused()])}};else if(r.endsWith('/pulls/7'))value=pr;else if(r.includes('/git/ref/'))value={object:{sha:${JSON.stringify(head)}}};else if(r.endsWith('/runs/100'))value=run;else if(r.endsWith('/runs'))value={workflow_runs:[],total_count:0};else throw new Error('unknown path '+r);\nreturn Response.json(value);};`
      )
      const child = spawnSync(
        process.execPath,
        ['--import', preload, 'scripts/ci-hosted-fallback.mjs', 'watch'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            GITHUB_REPOSITORY: repo,
            GITHUB_TOKEN: 'fixture-only',
            GITHUB_EVENT_PATH: eventPath,
            GITHUB_STEP_SUMMARY: path.join(dir, 'summary.md'),
          },
        }
      )
      expect(child.status, child.stderr).toBe(badInventory ? 1 : 0)
      if (badInventory) {
        expect(child.stdout).toContain('incomplete API inventory')
        expect(() => readFileSync(ledger)).toThrow()
      } else {
        const writes = readFileSync(ledger, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
        if (queued) expect(writes[1].path).toBe('/repos/owner/repo/actions/runs/100/cancel')
        expect(writes).toHaveLength(queued ? 2 : 1)
        const actual = writes[0]
        expect(actual.path).toBe('/repos/owner/repo/actions/workflows/ci.yml/dispatches')
        expect(actual.body.inputs.source_head).toBe(head)
        expect(child.stdout).toContain('dispatch-accepted-not-completed')
      }
    }
  })
})

describe('workflow wiring boundaries', () => {
  it('dispatch forces complete P1 filters and has no hosted prerequisite for replay', () => {
    const ci = YAML.parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
    expect(ci.on.workflow_dispatch.inputs.runner.options).toEqual(['hosted', 'self-hosted'])
    for (const key of ['dashboard', 'app-changed', 'tests-changed', 'a11y-e2e', 'backlog-tracker'])
      expect(ci.jobs['detect-paths'].outputs[key]).toContain(
        "github.event_name == 'workflow_dispatch' && 'true'"
      )
    for (const seg of ['verify-static', 'verify-tests', 'verify-browser']) {
      expect(ci.jobs[seg].steps.find((s) => s.id === 'runner-profile').run).toBe(
        'node scripts/ci-hosted-fallback.mjs profile'
      )
      expect(ci.jobs[seg].steps.at(-1).run).toContain(
        'node scripts/ci-hosted-fallback.mjs bind'
      )
    }
    const scope = YAML.parse(readFileSync('.github/workflows/pr-scope.yml', 'utf8'))
    expect(scope.jobs['pr-scope']['runs-on']).toBe(
      `\${{ vars.CI_HOSTED_AVAILABLE == 'true' && 'ubuntu-24.04' || fromJSON('["self-hosted","jcv-code-dev-ci"]') }}`
    )
    const controller = YAML.parse(readFileSync('.github/workflows/ci-hosted-fallback.yml', 'utf8'))
    expect(
      evaluate(controller.jobs.recover['runs-on'], { vars: { CI_HOSTED_AVAILABLE: '' } })
    ).toEqual(['self-hosted', 'jcv-code-dev-ci'])
    expect(controller.on.schedule).toBeUndefined()
    expect(controller.jobs.recover.steps[0].with.ref).toBe('${{ github.sha }}')
    expect(controller.jobs.recover.steps.at(-1).run).toBe(
      'node scripts/ci-hosted-fallback.mjs watch'
    )
  })
})

// VM-unavailable fixture: a successful hosted detector plus unassigned heavy
// jobs expiring/cancelled is never a hosted refusal, including an overall failure.
it.each(['cancelled', 'failure'])(
  'successful detector with 24-hour queued heavy: %s does not dispatch',
  async (conclusion) => {
    const run = { ...source(), conclusion, created_at: '2026-10-12T09:00:00Z' }
    const p = platform({
      run,
      jobs: [
        {
          ...refused(),
          runner_id: 42,
          conclusion: 'success',
          steps: [{ name: 'Checkout', conclusion: 'success' }],
        },
        ...['verify-local', 'verify-agent-bridge'].map((name) => ({
          ...refused(),
          name,
          labels: ['self-hosted', 'jcv-code-dev-ci'],
          runner_id: null,
          conclusion: 'cancelled',
        })),
      ],
    })
    expect((await recover(p.api, repo, p.run, now)).status).toBe('not-a-hosted-refusal')
    expect(p.calls.filter((c) => c.method === 'POST')).toEqual([])
  }
)
it('waiting fallback events keep distinct groups for every source run and attempt', () => {
  const controller = YAML.parse(readFileSync('.github/workflows/ci-hosted-fallback.yml', 'utf8'))
  const events = [
    { id: 100, run_attempt: 1 },
    { id: 101, run_attempt: 1 },
    { id: 102, run_attempt: 1 },
    { id: 100, run_attempt: 2 },
  ]
  // Resolve the actual YAML context references with each event; missing fields fail.
  const groups = events.map((event) =>
    controller.concurrency.group.replace(
      /\$\{\{ github\.event\.workflow_run\.(\w+) \}\}/gu,
      (_, key) => {
        expect(event[key]).toBeDefined()
        return String(event[key])
      }
    )
  )
  expect(new Set(groups).size, 'unrelated queued events would evict each other').toBe(events.length)
  expect(groups.every((group) => !group.includes('${{'))).toBe(true)
  expect(controller.concurrency['cancel-in-progress']).toBe(false)
  expect(
    evaluate(controller.jobs.recover['runs-on'], { vars: { CI_HOSTED_AVAILABLE: '' } })
  ).toEqual(['self-hosted', 'jcv-code-dev-ci'])
})

// Run the real unconditional pre-static profile command in a child process.
// API is a local preload fixture; the sentinel observes whether failure escapes the command.
it.each(['no-source-run', 'no-source-base', 'forged-source-base'])(
  'actual profile rejects %s before a following static sentinel',
  (mutation) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'recovery-ratchet-'))
    try {
      const ci = YAML.parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
      const steps = ci.jobs['verify-static'].steps
      const index = steps.findIndex((s) => s.id === 'runner-profile')
      expect(index).toBeGreaterThan(-1)
      expect(index).toBeLessThan(steps.findIndex((s) => s.id === 'static'))
      expect(steps[index].if).toBeUndefined()
      const checkout = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
      const inputs = {
        runner: 'self-hosted',
        source_run: '100',
        source_attempt: '1',
        source_head: checkout,
        source_base: base,
      }
      if (mutation === 'no-source-run') delete inputs.source_run
      if (mutation === 'no-source-base') delete inputs.source_base
      if (mutation === 'forged-source-base') inputs.source_base = 'c'.repeat(40)
      const eventFile = path.join(dir, 'event.json')
      const mockFile = path.join(dir, 'api.cjs')
      writeFileSync(eventFile, JSON.stringify({ inputs }))
      const run = source()
      run.head_sha = checkout
      run.pull_requests[0].head.sha = checkout
      writeFileSync(
        mockFile,
        `globalThis.fetch = async (url) => {
        if (!String(url).endsWith('/actions/runs/100')) throw Error('unexpected API request');
        return { ok: true, json: async () => (${JSON.stringify(run)}) };
      };`
      )
      const child = spawnSync(
        'bash',
        ['-e', '-c', steps[index].run + '\nprintf "STATIC_SENTINEL_REACHED\\n"'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            NODE_OPTIONS: '--require ' + mockFile,
            GITHUB_EVENT_PATH: eventFile,
            GITHUB_REPOSITORY: repo,
            GITHUB_TOKEN: 'fixture-token',
            EXPECTED_HEAD_SHA: checkout,
            GITHUB_STEP_SUMMARY: '',
          },
        }
      )
      expect(child.status, child.stderr).toBe(1)
      expect(child.stderr).toContain(
        mutation === 'no-source-run'
          ? 'partial recovery identity'
          : 'recovery checkout/head/base mismatch'
      )
      expect(child.stdout).not.toContain('STATIC_SENTINEL_REACHED')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
)

it('hosted mode never dispatches the legacy self-hosted PR recovery', () => {
  const controller = YAML.parse(readFileSync('.github/workflows/ci-hosted-fallback.yml', 'utf8'))
  for (const value of ['', 'false', 'true']) {
    const ctx = {
      status: 'success',
      vars: { CI_HOSTED_AVAILABLE: value },
      github: { event: { workflow_run: { event: 'pull_request', conclusion: 'failure' } } },
    }
    expect(evaluate(controller.jobs.recover.if, ctx, true)).toBe(value !== 'true')
    expect(evaluate(controller.jobs.recover['runs-on'], ctx)).toEqual(
      value === 'true' ? 'ubuntu-24.04' : ['self-hosted', 'jcv-code-dev-ci']
    )
  }
})

describe('PD-23 recovery does not authorize merge-time work', () => {
  it('a real recovery payload for an unprepared PR stays inert', async () => {
    const p = platform({
      run: { ...source(), check_suite_id: 3 },
      jobs: [],
      annotations: [{ message: 'Account billing limit reached' }],
    })
    const result = await recover(p.api, repo, p.run, now)
    expect(result.status).toBe('dispatch-accepted-not-completed')
    const dispatch = p.calls.find((call) => call.resource.endsWith('/dispatches'))
    const workflow = YAML.parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
    const ctx = {
      status: 'success',
      vars: { CI_HOSTED_AVAILABLE: 'false' },
      github: { event_name: 'workflow_dispatch' },
      inputs: dispatch.body.inputs,
      needs: { 'detect-paths': { result: 'success', outputs: { 'agent-bridge': 'true' } } },
    }
    expect(evaluate(workflow.jobs['detect-paths'].if, ctx, true)).toBe(false)
    expect(evaluate(workflow.jobs['verify-local'].if, ctx, true)).toBe(false)
    expect(evaluate(workflow.jobs['verify-local'].name, ctx)).toBe('verify-local-deferred')
    expect(evaluate(workflow.jobs['verify-agent-bridge'].if, ctx, true)).toBe(false)
  })
})

describe('PD-23 late recovery cannot evict a newer preparation', () => {
  it.each(['pending', 'in_progress'])('keeps a newer %s full run intact', async (state) => {
    const p = platform({
      run: { ...source(), check_suite_id: 3 },
      jobs: [],
      annotations: [{ message: 'Account billing limit reached' }],
    })
    const receipt = await recover(p.api, repo, p.run, now)
    expect(receipt.status).toBe('dispatch-accepted-not-completed')
    const dispatch = p.calls.find((call) => call.resource.endsWith('/dispatches'))
    const workflow = YAML.parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
    const prepared = eventContext({ action: 'labeled', label: 'ci:merge-ready' })
    const recovery = eventContext({
      eventName: 'workflow_dispatch',
      sourceRun: dispatch.body.inputs.source_run,
    })
    const current = { group: renderGroup(workflow.concurrency.group, prepared), state }
    expect(renderGroup(workflow.concurrency.group, recovery)).not.toBe(current.group)
    expect(evaluate(workflow.jobs['detect-paths'].if, recovery, true)).toBe(false)
    expect(evaluate(workflow.jobs['verify-local'].if, recovery, true)).toBe(false)
  })
})
