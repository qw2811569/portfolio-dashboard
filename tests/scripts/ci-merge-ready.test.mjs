import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { prepareCi, READY_LABEL } from '../../scripts/pr-ci.mjs'
import { auditMergeReady } from '../../scripts/check-ci-merge-ready.mjs'
import { loadWorkflows } from '../../scripts/check-workflow-runner-routing.mjs'

const roots = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { force: true, recursive: true })))
const temporary = () => {
  const root = mkdtempSync(join(tmpdir(), 'pd23-'))
  roots.push(root)
  return root
}
const current = loadWorkflows(process.cwd())
const head = 'a'.repeat(40)

function platform(options = {}) {
  let labels = options.retained ? [{ name: READY_LABEL }] : []
  let reads = 0
  const calls = []
  const run = (args) => {
    calls.push(args)
    if (args[0] === 'pr' && args[1] === 'view') {
      reads++
      return JSON.stringify({
        state: 'OPEN',
        baseRefName: 'main',
        isCrossRepository: false,
        headRefOid: options.moveAt === reads ? 'b'.repeat(40) : head,
        labels,
        ...options.identity,
      })
    }
    if (args[0] === 'label' && args[1] === 'list')
      return JSON.stringify(options.missingLabel ? [] : [{ name: READY_LABEL }])
    if (args.includes('--remove-label')) labels = []
    if (args.includes('--add-label')) labels = [{ name: READY_LABEL }]
    return ''
  }
  return { run, calls }
}

describe('explicit merge-time CI preparation', () => {
  it.each([false, true])('requests one exact head, retained label=%s', (retained) => {
    const p = platform({ retained })
    expect(prepareCi(7, p.run)).toEqual({
      status: 'requested-not-verified',
      pr: 7,
      head,
      label: READY_LABEL,
    })
    expect(p.calls.filter((args) => args.includes('--add-label'))).toHaveLength(1)
    expect(p.calls.filter((args) => args.includes('--remove-label'))).toHaveLength(retained ? 1 : 0)
    expect(p.calls.some((args) => args.includes('merge'))).toBe(false)
  })
  it('creates only the named preparation label when missing', () => {
    const p = platform({ missingLabel: true })
    prepareCi(7, p.run)
    expect(p.calls.filter((args) => args[1] === 'create')[0][2]).toBe(READY_LABEL)
  })
  it.each([
    { state: 'CLOSED' },
    { baseRefName: 'other' },
    { isCrossRepository: true },
    { headRefOid: 'bad' },
  ])('rejects inadmissible PR identity: %j', (identity) => {
    const p = platform({ identity })
    expect(() => prepareCi(7, p.run)).toThrow('requires an open')
    expect(p.calls).toHaveLength(1)
  })
  it.each([2, 3])('refuses a changed head at read %s', (moveAt) => {
    const p = platform({ moveAt })
    expect(() => prepareCi(7, p.run)).toThrow('head changed')
    expect(p.calls.filter((args) => args.includes('--add-label'))).toHaveLength(
      moveAt === 2 ? 0 : 1
    )
  })
  it('runs the real CLI through a fake gh process without any remote writes', () => {
    const root = temporary(),
      fake = join(root, 'gh'),
      calls = join(root, 'calls.jsonl')
    writeFileSync(
      fake,
      `#!/usr/bin/env node\nconst fs=require('node:fs');const a=process.argv.slice(2);fs.appendFileSync(process.env.PD23_CALLS,JSON.stringify(a)+'\\n');if(a[0]==='pr'&&a[1]==='view')console.log(JSON.stringify({state:'OPEN',baseRefName:'main',isCrossRepository:false,headRefOid:'${head}',labels:fs.existsSync(process.env.PD23_CALLS+'.label')?[{name:'${READY_LABEL}'}]:[]}));if(a[0]==='label'&&a[1]==='list')console.log(JSON.stringify([{name:'${READY_LABEL}'}]));if(a.includes('--add-label'))fs.writeFileSync(process.env.PD23_CALLS+'.label','1');\n`
    )
    chmodSync(fake, 0o755)
    const result = spawnSync(process.execPath, [resolve('scripts/pr-ci.mjs'), '--pr', '7'], {
      encoding: 'utf8',
      env: { ...process.env, GH_BIN: fake, PD23_CALLS: calls },
    })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).status).toBe('requested-not-verified')
    expect(readFileSync(calls, 'utf8')).not.toContain('workflow')
  })
})

describe('actual workflow event replay', () => {
  it('preserves demand, cancellation and full main witnesses', () =>
    expect(auditMergeReady(current)).toEqual([]))
  it.each([
    'required-name',
    'heavy-every-push',
    'dispatch-group',
    'main-cancel',
    'visual-paths',
    'recovery-heavy',
    'recovery-eviction',
    'recovery-runner',
  ])('rejects mutation: %s', (kind) => {
    const workflows = structuredClone(current),
      ci = workflows.get('ci.yml')
    if (kind === 'required-name') ci.jobs['verify-local'].name = 'verify-local'
    if (kind === 'heavy-every-push') ci.jobs['verify-local'].if = '${{ !cancelled() }}'
    if (kind === 'dispatch-group') ci.concurrency.group = 'ci-${{ github.ref }}'
    if (kind === 'main-cancel') ci.concurrency['cancel-in-progress'] = true
    if (kind === 'recovery-eviction')
      ci.concurrency.group = ci.concurrency.group.replace(
        'inputs.source_run && github.run_id || ',
        ''
      )
    if (kind === 'recovery-runner') delete ci.jobs['detect-paths'].if
    if (kind === 'recovery-heavy') {
      ci.jobs['verify-local'].if = ci.jobs['verify-local'].if.replace(' && !inputs.source_run', '')
    }
    if (kind === 'visual-paths')
      workflows.get('visual-canonical-gate.yml').on.pull_request.paths = ['src/**']
    expect(auditMergeReady(workflows).length).toBeGreaterThan(0)
  })
})

it('quick checks fail on invalid committed syntax and pass after fixing the same file', () => {
  const root = temporary()
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q')
  git('config', 'user.name', 'fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(root, 'README.md'), 'fixture\n')
  git('add', 'README.md')
  git('commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD')
  mkdirSync(join(root, 'scripts'))
  writeFileSync(join(root, 'scripts/example.mjs'), 'export const =\n')
  git('add', 'scripts/example.mjs')
  git('commit', '-qm', 'invalid syntax')
  const run = () =>
    spawnSync(process.execPath, [resolve('scripts/ci-quick-check.mjs')], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, QUICK_BASE_SHA: base, QUICK_HEAD_SHA: git('rev-parse', 'HEAD') },
    })
  expect(run().status).toBe(1)
  writeFileSync(join(root, 'scripts/example.mjs'), 'export const answer = 42\n')
  git('add', 'scripts/example.mjs')
  git('commit', '-qm', 'fix syntax')
  const result = run()
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({ checkedScripts: 1, diff: 'clean' })
})

it('quick checks reject a renamed script with newly invalid syntax', () => {
  const root = temporary()
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q')
  git('config', 'user.name', 'fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  mkdirSync(join(root, 'scripts'))
  const valid = Array.from({ length: 30 }, (_, i) => `export const value${i} = ${i}\n`).join('')
  writeFileSync(join(root, 'scripts/original.mjs'), valid)
  git('add', 'scripts/original.mjs')
  git('commit', '-qm', 'valid base')
  const base = git('rev-parse', 'HEAD')
  git('mv', 'scripts/original.mjs', 'scripts/renamed.mjs')
  writeFileSync(join(root, 'scripts/renamed.mjs'), valid + 'export const broken =\n')
  git('add', 'scripts/renamed.mjs')
  git('commit', '-qm', 'rename with invalid syntax')
  expect(git('diff', '--name-status', '--find-renames', base, 'HEAD')).toMatch(/^R\d+/u)
  const result = spawnSync(process.execPath, [resolve('scripts/ci-quick-check.mjs')], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, QUICK_BASE_SHA: base, QUICK_HEAD_SHA: git('rev-parse', 'HEAD') },
  })
  expect(result.status, result.stdout + result.stderr).toBe(1)
})
