// @vitest-environment node
// @ts-check
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import YAML from 'yaml'
import {
  checkedOutCommit,
  githubReader,
  inventory,
  main,
  parseProof,
  proofFromLog,
  reportProof,
  verifyPrTree,
} from '../../scripts/ci-reuse-pr-verification.mjs'
import { checkOutcomes } from '../../scripts/ci-verify-local-final.mjs'
import {
  parseCondition,
  readManifest,
  shouldRun,
} from '../../scripts/lib/ci-verify-local-steps.mjs'
import {
  fixture,
  HEAD,
  MAIN,
  REPO,
  WORKFLOW,
  rejectionCases,
} from '../fixtures/ci-pr-tree-reuse.mjs'

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal()),
  execFileSync: vi.fn(),
}))

it('allows 60s for job logs and 15s for JSON within a shared 180s deadline', () => {
  const exec = vi.mocked(execFileSync)
  const start = Date.now()
  vi.setSystemTime(start)
  exec.mockReturnValueOnce('job log').mockReturnValueOnce('{}').mockReturnValueOnce('job log')
  try {
    const read = githubReader(REPO, { binary: 'fake-gh' })
    expect(read('actions/jobs/123/logs')).toBe('job log')
    expect(exec).toHaveBeenLastCalledWith(
      'fake-gh',
      ['api', `repos/${REPO}/actions/jobs/123/logs`],
      expect.objectContaining({ timeout: 60_000 })
    )

    expect(read('actions/jobs/123')).toEqual({})
    expect(exec).toHaveBeenLastCalledWith(
      'fake-gh',
      ['api', `repos/${REPO}/actions/jobs/123`],
      expect.objectContaining({ timeout: 15_000 })
    )

    vi.setSystemTime(start + 179_000)
    expect(read('actions/jobs/123/logs')).toBe('job log')
    expect(exec.mock.lastCall?.[2]).toMatchObject({ timeout: 1_000 })

    vi.setSystemTime(start + 180_000)
    expect(() => read('actions/jobs/123/logs')).toThrow('GitHub API verification deadline exceeded')
    expect(exec).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
    exec.mockReset()
  }
})

describe('staged main reuse activation', () => {
  const env = {
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: REPO,
    GITHUB_SHA: MAIN,
  }
  it.each([undefined, '', 'false', 'other', 'TRUE', 'True', 'true ', '1'])(
    'probe requires full work when CI_MAIN_TREE_REUSE is %j, even with valid same-tree evidence',
    (value) => {
      const f = fixture()
      expect(verifyPrTree(f.options).reuse).toBe(true)
      f.calls.length = 0
      const result = main(
        ['probe'],
        { ...env, CI_MAIN_TREE_REUSE: value },
        { api: f.api, out: () => {} }
      )
      expect(result.reuse).toBe(false)
      expect(f.calls).toEqual([])
    }
  )
  it('only literal true plus valid evidence enables the actual probe entry', () => {
    const f = fixture()
    expect(
      main(['probe'], { ...env, CI_MAIN_TREE_REUSE: 'true' }, { api: f.api, out: () => {} }).reuse
    ).toBe(true)
    f.responses[`commits/${HEAD}`].commit.tree.sha = 'd'.repeat(40)
    expect(
      main(['probe'], { ...env, CI_MAIN_TREE_REUSE: 'true' }, { api: f.api, out: () => {} }).reuse
    ).toBe(false)
  })
  it('passes the raw repository variable into the probe without case normalization or a default true', () => {
    const workflow = YAML.parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
    for (const seg of ['verify-static', 'verify-tests', 'verify-browser']) {
      expect(
        workflow.jobs[seg].steps.find((s) => s.id === 'npm-ci').env.CI_MAIN_TREE_REUSE
      ).toBe('${{ vars.CI_MAIN_TREE_REUSE }}')
    }
  })
})

describe('PR tree verification', () => {
  it('same tree and complete successful latest PR run can be reused', () => {
    const f = fixture()
    expect(verifyPrTree(f.options)).toEqual({
      reuse: true,
      reason: 'same tree verified by complete successful PR CI',
      proof: f.proof,
    })
    expect(f.calls).toContain(`contents/.github/workflows/ci.yml?ref=${HEAD}`)
    expect(f.calls).toContain(`commits/${HEAD}`)
  })
  it.each(rejectionCases())('%s requires full work', (_name, mutate) => {
    const f = fixture()
    mutate(f)
    expect(verifyPrTree(f.options).reuse).toBe(false)
  })
  it.each(['pull_request', 'workflow_dispatch', 'schedule'])('%s never reuses', (event) => {
    const f = fixture()
    expect(verifyPrTree({ ...f.options, event }).reuse).toBe(false)
    expect(f.calls).toEqual([])
  })
  it('push to another ref never reuses', () => {
    expect(verifyPrTree({ ...fixture().options, ref: 'refs/heads/release' }).reuse).toBe(false)
  })
  it('the real workflow explicitly checks out PR head; default or merge checkout is refused', () => {
    expect(checkedOutCommit(readFileSync('.github/workflows/ci.yml', 'utf8'), HEAD)).toBe(HEAD)
    expect(() => checkedOutCommit(WORKFLOW.replace(/          ref:.*\n/u, ''), HEAD)).toThrow()
    expect(() =>
      checkedOutCommit(WORKFLOW.replace('github.event.pull_request.head.sha', 'github.sha'), HEAD)
    ).toThrow()
    expect(() =>
      checkedOutCommit(
        WORKFLOW.replace('        id: checkout', '        if: true\n        id: checkout'),
        HEAD
      )
    ).toThrow()
  })
  it('unknown pagination shape/count and bounded overflow cannot produce partial evidence', () => {
    expect(() => inventory(() => ({ jobs: [], total_count: 1 }), 'jobs', 'jobs')).toThrow()
    expect(() => inventory(() => Array(100).fill({ number: 42 }), 'pulls', null)).toThrow('bounded')
  })
  it('a stale cited attempt or forged tree is rejected against independent API values', () => {
    const f = fixture()
    expect(verifyPrTree({ ...f.options, claim: { ...f.proof, attempt: 2 } }).reuse).toBe(false)
    expect(verifyPrTree({ ...f.options, claim: { ...f.proof, job: 999 } }).reuse).toBe(false)
    expect(() => parseProof({ ...f.proof, untrusted: true })).toThrow()
  })
  it('one exact proof marker binds PR, run, job, head and both trees', () => {
    const f = fixture(),
      lines = []
    reportProof(
      JSON.stringify(f.proof),
      {
        GITHUB_EVENT_NAME: 'push',
        GITHUB_REF: 'refs/heads/main',
        GITHUB_SHA: MAIN,
        GITHUB_REPOSITORY: REPO,
      },
      (line) => lines.push(line)
    )
    expect(proofFromLog(lines.join('\n'))).toEqual(f.proof)
    expect(lines.join('\n')).toContain('Not rerun on this push: static, launcher-smoke')
    expect(() => proofFromLog(lines.join('\n') + '\n' + lines.at(-1))).toThrow('unique')
    expect(() => proofFromLog('echo PD32_REUSE_PROOF=' + JSON.stringify(f.proof))).toThrow()
    expect(() =>
      reportProof(JSON.stringify(f.proof), { GITHUB_EVENT_NAME: 'pull_request' })
    ).toThrow()
  })
})

describe('workflow outcomes on reuse', () => {
  const steps = readManifest().steps
  const filters = {
    dashboard: true,
    'app-changed': true,
    'tests-changed': true,
    'a11y-e2e': true,
    'backlog-tracker': true,
  }
  const skipIds = [
    'static',
    'launcher-smoke',
    'playwright-install',
    'tests',
    'dev-server-start',
    'a11y-e2e',
    'hpi-e2e',
    'chips-verdict-e2e',
    'evidence-witness',
    'build',
    'dev-server-stop',
  ]
  const env = {
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_SHA: MAIN,
    GITHUB_REPOSITORY: REPO,
  }
  const outcomes = () => {
    const table = Object.fromEntries(
      steps.map((s) => [
        s.id,
        { outcome: skipIds.includes(s.id) ? 'skipped' : 'success', outputs: {} },
      ])
    )
    const proof = JSON.stringify(fixture().proof)
    table['npm-ci'].outputs = { reuse: 'true', proof }
    table['tscheck-new'].outputs = { proof }
    return table
  }
  it('reused heavy steps really skip while cheap guards still must succeed', () => {
    expect(checkOutcomes(steps, filters, outcomes(), env).problems).toEqual([])
    for (const id of [
      'no-gitlink',
      'skill-adapters',
      'content-boundary',
      'pre-delete',
      'tscheck-new',
    ]) {
      const table = outcomes()
      table[id].outcome = 'skipped'
      expect(checkOutcomes(steps, filters, table, env).problems.length).toBeGreaterThan(0)
    }
  })
  it('missing proof, wrong event, source output alone or disguised heavy success cannot pass', () => {
    expect(
      checkOutcomes(steps, filters, outcomes(), { ...env, GITHUB_EVENT_NAME: 'pull_request' })
        .problems.length
    ).toBeGreaterThan(0)
    const noProof = outcomes()
    delete noProof['tscheck-new'].outputs.proof
    expect(checkOutcomes(steps, filters, noProof, env).problems.length).toBeGreaterThan(0)
    const fakeSuccess = outcomes()
    fakeSuccess.static.outcome = 'success'
    expect(checkOutcomes(steps, filters, fakeSuccess, env).problems.length).toBeGreaterThan(0)
  })
  it('every heavy condition retains the original path gate when reuse is false', () => {
    const workflow = YAML.parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
    for (const seg of ['verify-static', 'verify-tests', 'verify-browser']) {
      for (const step of workflow.jobs[seg].steps.filter((s) => skipIds.includes(s.id))) {
        const parsed = parseCondition(step.if)
        expect(shouldRun(parsed, filters, false)).toBe(true)
        expect(shouldRun(parsed, filters, true)).toBe(false)
      }
    }
    expect(() =>
      parseCondition(
        "steps.npm-ci.outputs.reuse == 'true' && (needs.detect-paths.outputs.dashboard == 'true')"
      )
    ).toThrow()
  })
  it('opening reuse passes on all three segments and fails if any segment drops tscheck-new proof', () => {
    const manifest = readManifest()
    for (const seg of manifest.jobs ?? []) {
      const segSteps = manifest.steps.filter((s) => s.jobs?.includes(seg))
      const segOutcomes = () => {
        const table = Object.fromEntries(
          segSteps.map((s) => [
            s.id,
            { outcome: skipIds.includes(s.id) ? 'skipped' : 'success', outputs: {} },
          ])
        )
        const proof = JSON.stringify(fixture().proof)
        table['npm-ci'].outputs = { reuse: 'true', proof }
        table['tscheck-new'].outputs = { proof }
        return table
      }
      expect(checkOutcomes(segSteps, filters, segOutcomes(), env).problems, seg).toEqual([])
      const missingProof = segOutcomes()
      delete missingProof['tscheck-new'].outputs.proof
      expect(
        checkOutcomes(segSteps, filters, missingProof, env).problems.length,
        `${seg} missing tscheck-new proof`
      ).toBeGreaterThan(0)
    }
  })
})
