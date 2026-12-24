// @ts-check
import { describe, expect, it } from 'vitest'
import { mainCi } from '../../scripts/lib/main-ci-safety.mjs'
import { fixture, MAIN, REPO, rejectionCases } from '../fixtures/ci-pr-tree-reuse.mjs'

describe('main safety independently verifies PR tree reuse', () => {
  it.each([undefined, '', 'false', 'other', 'true'])(
    'valid receipts remain verifiable when the probe switch is %j',
    (value) => {
      const previous = process.env.CI_MAIN_TREE_REUSE
      try {
        if (value === undefined) delete process.env.CI_MAIN_TREE_REUSE
        else process.env.CI_MAIN_TREE_REUSE = value
        const f = fixture()
        expect(mainCi(REPO, MAIN, 9, f.io).state).toBe('success')
      } finally {
        if (previous === undefined) delete process.env.CI_MAIN_TREE_REUSE
        else process.env.CI_MAIN_TREE_REUSE = previous
      }
    }
  )
  it('marks an exact reused main green only after its own GitHub reads', () => {
    const f = fixture()
    expect(mainCi(REPO, MAIN, 9, f.io)).toEqual({
      state: 'success',
      run: 200,
      attempt: 1,
      reuse: f.proof,
    })
    expect(f.calls).toContain('actions/runs/100/attempts/1/jobs?per_page=100&page=1')
    expect(f.calls).toContain(`commits/${f.proof.head}`)
  })
  it.each(rejectionCases())('a plausible main marker cannot conceal %s', (_name, mutate) => {
    const f = fixture()
    mutate(f)
    expect(mainCi(REPO, MAIN, 9, f.io).state).toBe('unverified')
  })
  it.each(['', 'PD32_REUSE_PROOF={}', 'PD32_REUSE_PROOF={"schema":"unknown"}'])(
    'refuses missing/malformed proof: %s',
    (log) => {
      const f = fixture()
      f.io.jobLog = () => log
      expect(mainCi(REPO, MAIN, 9, f.io).state).toBe('unverified')
    }
  )
  it('log/API failure remains unverified, never a code-failure revert authorization', () => {
    const f = fixture()
    f.io.jobLog = () => {
      throw new Error('log unavailable')
    }
    expect(mainCi(REPO, MAIN, 9, f.io).state).toBe('unverified')
  })
  it.each(['run', 'attempt', 'job', 'pr'])(
    'does not trust a forged %s in the main marker',
    (key) => {
      const f = fixture()
      f.proof[key]++
      expect(mainCi(REPO, MAIN, 9, f.io).state).toBe('unverified')
    }
  )
  it('requires cheap guards to succeed and heavy steps to be genuinely skipped', () => {
    const f = fixture()
    f.mainSegmentJobs['verify-static'].steps.find((s) =>
      s.name.startsWith('check:pre-delete')
    ).conclusion = 'skipped'
    expect(mainCi(REPO, MAIN, 9, f.io).state).toBe('unverified')
    const g = fixture()
    g.mainSegmentJobs['verify-browser'].steps.find(
      (s) => s.name === 'test:launcher-smoke'
    ).conclusion = 'success'
    expect(mainCi(REPO, MAIN, 9, g.io).state).toBe('unverified')
  })
  it('keeps the original full main verification path', () => {
    const f = fixture()
    for (const seg of Object.values(f.mainSegmentJobs)) {
      for (const step of seg.steps) step.conclusion = 'success'
    }
    f.io.jobLog = () => {
      throw new Error('full runs need no proof log')
    }
    expect(mainCi(REPO, MAIN, 9, f.io)).toEqual({ state: 'success', run: 200, attempt: 1 })
    expect(f.calls.some((path) => path.startsWith('commits/'))).toBe(false)
  })
  it('allows independent segment reuse results when every reused segment has valid proof', () => {
    const f = fixture()
    for (const step of f.mainSegmentJobs['verify-static'].steps) step.conclusion = 'success'
    expect(mainCi(REPO, MAIN, 9, f.io)).toMatchObject({ state: 'success', run: 200, attempt: 1 })
  })
  it('refuses a reused segment when its proof log is missing', () => {
    const f = fixture()
    const orig = f.io.jobLog
    f.io.jobLog = (repo, job) => (job === 212 ? '' : orig(repo, job))
    expect(mainCi(REPO, MAIN, 9, f.io).state).toBe('unverified')
  })
})
