import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import YAML from 'yaml'
import { describe, expect, it } from 'vitest'
import { gitRunner, resolveNightlyBase } from '../../scripts/ci-nightly-ratchet-base.mjs'
import { resolveBase as rawNumberBase } from '../../scripts/lib/raw-number-source.mjs'
import { resolveFiniteFlowBaseCommit } from '../../scripts/check-finite-flow-ratchet.mjs'
import { resolveBase as sinksBase } from '../../scripts/check-missing-data-sinks.mjs'

const SCRIPT = resolve('scripts/ci-nightly-ratchet-base.mjs')
const GIT_ENV = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
}

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-base-'))
  const g = (...args) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, ...GIT_ENV },
    }).trim()
  g('init', '-q', '-b', 'main')
  const commit = (name) => {
    writeFileSync(join(dir, name), name)
    g('add', name)
    g('commit', '-q', '-m', name)
    return g('rev-parse', 'HEAD')
  }
  return { dir, g, commit, git: gitRunner(dir) }
}

const schedule = (sha) => ({
  GITHUB_EVENT_NAME: 'schedule',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: sha,
})

describe('nightly ratchet base (PD-12)', () => {
  it('reproduces the nightly red, then gives both ratchets one first-parent base', () => {
    const { dir, commit, git } = repo()
    const parent = commit('a')
    const head = commit('b')
    // Before: the scheduled job had no base and CI mode refuses to guess (runs 47306898290/47455850130).
    expect(() => rawNumberBase(dir, null, { GITHUB_ACTIONS: 'true' })).toThrow(/BASE_REQUIRED/)
    const result = resolveNightlyBase({ env: schedule(head), git })
    expect(result).toEqual({ event: 'schedule', head, base: parent })
    expect(result.base).not.toBe(head)
    expect(rawNumberBase(dir, result.base, { GITHUB_ACTIONS: 'true' })).toBe(parent)
    expect(resolveFiniteFlowBaseCommit({ root: dir, baseRef: result.base, env: {} })).toBe(parent)
    expect(
      sinksBase(dir, {
        GITHUB_ACTIONS: 'true',
        RAW_NUMBER_RATCHET_BASE_REF: result.base,
        FINITE_FLOW_RATCHET_BASE_REF: result.base,
      })
    ).toBe(parent)
  })

  it('uses the main-line first parent for a merge commit', () => {
    const { g, commit, git } = repo()
    const mainTip = commit('a')
    g('checkout', '-q', '-b', 'side')
    commit('side')
    g('checkout', '-q', 'main')
    commit('c')
    const before = g('rev-parse', 'HEAD')
    g('merge', '-q', '--no-ff', '-m', 'merge', 'side')
    const head = g('rev-parse', 'HEAD')
    expect(before).not.toBe(mainTip)
    expect(resolveNightlyBase({ env: schedule(head), git }).base).toBe(before)
  })

  it.each([
    ['workflow_dispatch', 'NIGHTLY_BASE_EVENT'],
    ['push', 'NIGHTLY_BASE_EVENT'],
    ['pull_request', 'NIGHTLY_BASE_EVENT'],
    ['', 'NIGHTLY_BASE_EVENT'],
  ])('refuses %s instead of treating it as a schedule or recovery', (event, code) => {
    const { commit, git } = repo()
    commit('a')
    const head = commit('b')
    expect(() =>
      resolveNightlyBase({ env: { ...schedule(head), GITHUB_EVENT_NAME: event }, git })
    ).toThrow(code)
  })

  it('fails closed on wrong ref, malformed or moved head, root commit and shallow history', () => {
    const { dir, g, commit, git } = repo()
    const root = commit('a')
    const head = commit('b')
    expect(() =>
      resolveNightlyBase({ env: { ...schedule(head), GITHUB_REF: 'refs/heads/feature' }, git })
    ).toThrow('NIGHTLY_BASE_REF')
    for (const sha of ['', 'HEAD', head.slice(0, 39), head.toUpperCase()])
      expect(() => resolveNightlyBase({ env: schedule(sha), git })).toThrow('NIGHTLY_BASE_HEAD')
    // Head moved: checkout is not the scheduled SHA (a valid 40-hex id alone is not enough).
    expect(() => resolveNightlyBase({ env: schedule(root), git })).toThrow('NIGHTLY_BASE_HEAD')
    g('checkout', '-q', root)
    expect(() => resolveNightlyBase({ env: schedule(root), git })).toThrow('NIGHTLY_BASE_PARENT')
    const shallow = mkdtempSync(join(tmpdir(), 'nightly-shallow-'))
    execFileSync(
      'git',
      ['clone', '-q', '--depth', '1', '--branch', 'main', `file://${dir}`, shallow],
      {
        env: { ...process.env, ...GIT_ENV },
      }
    )
    expect(gitRunner(shallow)(['rev-parse', 'HEAD'])).toBe(head)
    expect(() => resolveNightlyBase({ env: schedule(head), git: gitRunner(shallow) })).toThrow(
      'NIGHTLY_BASE_PARENT'
    )
  })

  it('refuses a parent that is missing, self or unrelated even if git reports one', () => {
    const { commit, git } = repo()
    const parent = commit('a')
    const head = commit('b')
    const fake = (override) => (args) =>
      args[0] === 'rev-list' ? `${head} ${override}` : git(args)
    expect(() => resolveNightlyBase({ env: schedule(head), git: fake(head) })).toThrow(
      'NIGHTLY_BASE_SELF'
    )
    expect(() => resolveNightlyBase({ env: schedule(head), git: fake('f'.repeat(40)) })).toThrow(
      'NIGHTLY_BASE_ANCESTRY'
    )
    const other = repo()
    const unrelated = other.commit('x')
    expect(() => resolveNightlyBase({ env: schedule(head), git: fake(unrelated) })).toThrow(
      'NIGHTLY_BASE_ANCESTRY'
    )
    expect(resolveNightlyBase({ env: schedule(head), git }).base).toBe(parent)
  })

  it('CLI writes exactly one base output and fails without GITHUB_OUTPUT', () => {
    const { dir, commit } = repo()
    const parent = commit('a')
    const head = commit('b')
    const out = join(dir, 'out.txt')
    writeFileSync(out, '')
    const ok = spawnSync('node', [SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...schedule(head), GITHUB_OUTPUT: out },
    })
    expect(ok.status).toBe(0)
    expect(readFileSync(out, 'utf8')).toBe(`base=${parent}\n`)
    const bad = spawnSync('node', [SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...schedule(head), GITHUB_EVENT_NAME: 'workflow_dispatch' },
    })
    expect(bad.status).toBe(1)
    expect(bad.stderr).toContain('NIGHTLY_BASE_EVENT')
  })
})

describe('nightly workflow wiring keeps the schedule-only full chain', () => {
  const wf = YAML.parse(readFileSync('.github/workflows/nightly-full.yml', 'utf8'))
  const steps = wf.jobs['verify-full'].steps
  const index = (pred) => steps.findIndex(pred)

  it('stays schedule-only and checks out the exact scheduled SHA with full history', () => {
    expect(Object.keys(wf.on)).toEqual(['schedule'])
    expect(steps[0].with).toMatchObject({ ref: '${{ github.sha }}', 'fetch-depth': 0 })
  })

  it('resolves the base before static and feeds the same output to both ratchets', () => {
    const resolver = index((s) => s.id === 'ratchet-base')
    const staticStep = index((s) => s.run === 'npm run verify:local:static')
    expect(steps[resolver].run).toBe('node scripts/ci-nightly-ratchet-base.mjs')
    expect(steps[resolver].if).toBeUndefined()
    expect(steps[resolver]['continue-on-error']).toBeUndefined()
    expect(resolver).toBeGreaterThan(0)
    expect(staticStep).toBeGreaterThan(resolver)
    expect(steps[staticStep].env).toEqual({
      RAW_NUMBER_RATCHET_BASE_REF: '${{ steps.ratchet-base.outputs.base }}',
      FINITE_FLOW_RATCHET_BASE_REF: '${{ steps.ratchet-base.outputs.base }}',
    })
  })

  it('keeps static, full Vitest, dev server and build in order without skips', () => {
    const runs = steps.map((s) => s.run).filter(Boolean)
    const order = [
      'npm run verify:local:static',
      'npm run verify:local:tests',
      'node scripts/ci-dev-server.mjs start',
      'npm run verify:local:build',
    ].map((cmd) => runs.indexOf(cmd))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    for (const s of steps.filter((s) => s.run && s.name !== 'Stop local dev server')) {
      expect(s.if).toBeUndefined()
      expect(s['continue-on-error']).toBeUndefined()
    }
  })
})
