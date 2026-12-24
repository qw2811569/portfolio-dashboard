// @ts-check
import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import YAML from 'yaml'
import { resolveBudgetLane } from '../../scripts/lib/ci-verify-local-steps.mjs'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function run(bin, args, cwd, env = {}) {
  const result = spawnSync(bin, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 30_000,
  })
  return { code: result.status, out: result.stdout, err: result.stderr }
}

function git(args, cwd) {
  const result = run('git', args, cwd)
  if (result.code !== 0) throw new Error(result.err)
  return result.out.trim()
}

/**
 * External platform adapter. All commits, squash merges, ref CAS, pushes, revert trees and
 * CI contract executions are real child processes. Only GitHub transport/identity is simulated.
 * The CI oracle is independent of the controller and evaluates the committed pair, not its state.
 */
const PLATFORM = `#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
const [,,...args] = process.argv
const f = JSON.parse(readFileSync(process.env.SAFETY_FIXTURE, 'utf8'))
const save = () => writeFileSync(process.env.SAFETY_FIXTURE, JSON.stringify(f))
const log = (event) => appendFileSync(f.log, JSON.stringify(event)+'\\n')
log({event:'gh-call',args})
function git(args) {
  const r=spawnSync('git',['--git-dir',f.remote,...args], {encoding:'utf8'})
  if(r.status!==0) throw Error(r.stderr)
  return r.stdout.trim()
}
const main=()=>git(['rev-parse','refs/heads/main'])
const json=(v)=>process.stdout.write(JSON.stringify(v))
function ci(head) {
  const a=git(['show',head+':a.txt']), b=git(['show',head+':b.txt'])
  const result=spawnSync(process.execPath,['-e',"process.exit(process.env.CI_A === '1' || process.env.CI_B === '1' ? 0 : 1)"],{env:{...process.env,CI_A:a,CI_B:b}})
  log({event:'ci-executed',head,a,b,exit:result.status})
  return result.status===0?'success':'failure'
}
if(args[0]==='ci-pr') { process.stdout.write(ci(args[1])) }
else if(args[0]==='api') {
  const route=args[1]
  if(route==='user') json({login:f.owner||'witness-owner'})
  else if(route.endsWith('/git/ref/heads/main')) { if(f.delayMain){log({event:'tick-delayed'});Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2000)};json({object:{sha:main()}}) }
  else if(route.endsWith('/actions/workflows/ci.yml')) json({id:9,path:'.github/workflows/ci.yml',state:'active'})
  else if(route.includes('/actions/workflows/9/runs?')) {
    const head=new URLSearchParams(route.split('?')[1]).get('head_sha')
    if(f.missingCi) json({total_count:0,workflow_runs:[]})
    else {
      const outcome=f.ciByHead?.[head]||{}
      const id=Number.parseInt(head.slice(0,10),16), attempt=outcome.attempt||f.attempt||1
      const conclusion=outcome.conclusion||ci(head)
      f.runs||={}; f.runs[id+':'+attempt]={head,conclusion,kind:outcome.kind||f.failureKind}
      json({total_count:1,workflow_runs:[{id,run_attempt:attempt,workflow_id:9,path:'.github/workflows/ci.yml',event:f.event||'push',head_branch:'main',head_sha:head,repository:{full_name:'witness/repo'},status:(f.pending||f.pendingHeads?.includes(head))?'in_progress':'completed',conclusion}]}); save()
    }
  } else if(route.match(/actions\\/runs\\/[^/]+\\/attempts\\//)) {
    const match=route.match(/actions\\/runs\\/(\\d+)\\/attempts\\/(\\d+)/), receipt=f.runs[match[1]+':'+match[2]]
    if(!receipt) throw Error('unknown SHA/run/attempt jobs')
    log({event:'jobs-read',head:receipt.head,run:Number(match[1]),attempt:Number(match[2])})
    const kind=receipt.kind||'tests', failed=receipt.conclusion==='failure'
    const segNameFor = (id) => (f.stepProfiles.find((p) => p.id === id)?.jobs || ['verify-static'])[0]
    const buildSegJobs = (seg) => {
      const steps = f.stepProfiles.filter((p) => !p.jobs || p.jobs.includes(seg)).map(({id,name,budget})=>{
        let conclusion='success', seconds=1
        if(failed) {
          if(id==='final-guard') conclusion='failure'
          if(kind==='mixed-infra'&&['dev-server-start','a11y-e2e'].includes(id)) conclusion='failure'
          if(id===(kind==='static-timeout'?'static':kind)) conclusion='failure'
          if(kind==='final-only'&&id==='tests') conclusion='skipped'
          if(['checkout','detect-guard'].includes(kind)&&['static','tests','build'].includes(id)) conclusion='skipped'
          if(kind==='tests'&&id==='build') conclusion='skipped'
          if(kind==='static-timeout'&&id==='static') seconds=budget*60-60
        }
        if(f.stepSeconds && Object.hasOwn(f.stepSeconds,id)) seconds=f.stepSeconds[id]
        const step={name,conclusion,started_at:'2026-10-25T00:00:00Z',completed_at:new Date(Date.parse('2026-10-25T00:00:00Z')+seconds*1000).toISOString()}
        if(kind==='missing-time'&&id==='tests') {step.conclusion='failure';delete step.started_at}
        return step
      })
      const segFailed = failed && (
        ['checkout','detect-guard'].includes(kind) ||
        (kind==='static-timeout' && seg==='verify-static') ||
        (kind==='mixed-infra' && seg==='verify-browser') ||
        (kind==='final-only' && seg==='verify-tests') ||
        (kind==='missing-time' && seg==='verify-tests') ||
        (segNameFor(kind)===seg)
      )
      return {name:seg,runner_id:1,labels:f.runnerLabels,status:'completed',conclusion:f.skippedJob?'skipped':(segFailed?'failure':'success'),steps}
    }
    const segJobs = ['verify-static','verify-tests','verify-browser'].map(buildSegJobs)
    json({total_count:5,jobs:[{name:'detect-paths',status:'completed',conclusion:kind==='detect-guard'&&failed?'failure':'success'},...segJobs,{name:'verify-local',runner_id:1,labels:f.runnerLabels,status:'completed',conclusion:f.skippedJob?'skipped':receipt.conclusion,steps:[{name:'detect-paths and all three verify jobs must be success',conclusion:receipt.conclusion}]}]})
  } else if(route.includes('/pulls?')) {
    const head=route.split('/commits/')[1].split('/')[0]
    json(f.commits[head]?[{labels:(f.labels||[]).map(name=>({name})),merged_at:'2026-10-25T00:00:00Z',merge_commit_sha:head,base:{ref:'main',repo:{full_name:'witness/repo'}}}]:[])
  } else throw Error('unexpected API '+route)
} else if(args[0]==='issue' && ['create','comment'].includes(args[1])) {
  const coordination=f.controller+'/.tmp/session-coordination.md'
  log({event:'notification',main:main(),redPresentBeforeIssue:existsSync(coordination)&&readFileSync(coordination,'utf8').includes('MAIN_RED:')}); process.stdout.write('https://github.com/witness/repo/issues/1')
} else if(args[0]==='pr' && args[1]==='create') {
  f.branch=args[args.indexOf('--head')+1]; f.head=git(['rev-parse','refs/heads/'+f.branch]); save()
  log({event:'revert-pr-created',head:f.head}); process.stdout.write('https://github.com/witness/repo/pull/3')
} else if(args[0]==='pr' && args[1]==='list') {
  json(f.prList||(f.branch?[{number:3,state:f.merged?'MERGED':'OPEN',headRefOid:f.head,headRefName:f.branch,baseRefName:'main',mergeCommit:f.merged?{oid:f.merged}:null}]:[]))
} else if(args[0]==='pr' && args[1]==='view') {
  if(f.failMergeReadback&&args.includes('state,mergeCommit')) {process.stderr.write('readback unavailable');process.exit(1)}
  if(f.premergeOwnerDrift&&args[args.indexOf('--json')+1]!=='state,mergeCommit') {f.owner='other-owner';save()}
  if(args[args.indexOf('--json')+1]==='state,mergeCommit') json({state:f.merged?'MERGED':'OPEN',mergeCommit:f.merged?{oid:f.merged}:null})
  else json({state:'OPEN',headRefOid:f.head,baseRefName:'main',headRefName:f.branch})
} else if(args[0]==='pr' && args[1]==='merge') {
  if(args[args.indexOf('--match-head-commit')+1]!==f.head) throw Error('wrong exact revert head')
  let before=main(), tree=git(['rev-parse',f.head+'^{tree}'])
  const extraTree=(source)=>{
    const blob=spawnSync('git',['--git-dir',f.remote,'hash-object','-w','--stdin'],{encoding:'utf8',input:'3\\n'})
    if(blob.status!==0)throw Error(blob.stderr)
    const rows=git(['ls-tree',source]).split('\\n').filter(x=>!x.endsWith('\\tc.txt'))
    rows.push('100644 blob '+blob.stdout.trim()+'\\tc.txt')
    const t=spawnSync('git',['--git-dir',f.remote,'mktree'],{encoding:'utf8',input:rows.sort().join('\\n')+'\\n'})
    if(t.status!==0)throw Error(t.stderr)
    return t.stdout.trim()
  }
  if(f.externalInsert){
    const e=spawnSync('git',['--git-dir',f.remote,'-c','user.name=Witness','-c','user.email=witness@example.invalid','commit-tree',extraTree(before),'-p',before,'-m','external interleaved PR'],{encoding:'utf8'})
    if(e.status!==0)throw Error(e.stderr)
    const inserted=e.stdout.trim();git(['update-ref','refs/heads/main',inserted,before]);before=inserted
    tree=extraTree(tree)
  } else if(f.wrongRecoveryTree) tree=extraTree(tree)
  const r=spawnSync('git',['--git-dir',f.remote,'commit-tree',tree,'-p',before,'-m','squash compensating PR'],{encoding:'utf8',env:{...process.env,GIT_AUTHOR_NAME:'Witness',GIT_AUTHOR_EMAIL:'witness@example.invalid',GIT_COMMITTER_NAME:'Witness',GIT_COMMITTER_EMAIL:'witness@example.invalid'}})
  if(r.status!==0) throw Error(r.stderr)
  f.merged=r.stdout.trim(); git(['update-ref','refs/heads/main',f.merged,before]); f.commits[f.merged]=true; save()
  log({event:'revert-merged',before,head:f.merged})
  if(f.lostMergeResponse) process.exit(1)
} else if(args[0]==='run'&&args[1]==='cancel') {log({event:'cancel-run'})}
else throw Error('unexpected gh '+args.join(' '))
`

// Mutate only each disposable controller before init, so its own digest is honestly pinned.
// A mutant must fail the same behavior assertion as the green baseline, never a hash/syntax check.
const MUTANTS = {
  m1: ["state.repo === repo && state.phase === 'ARMED'", 'state.repo === repo'],
  m2: ['MAX_UNVERIFIED_MERGES = 3', 'MAX_UNVERIFIED_MERGES = 999'],
  m3: ["state: codeFailure ? 'failure' : 'unverified'", "state: 'failure'"],
  m4: [
    "state.toolDigest === toolDigest(), 'safety tools differ from pinned watch'",
    "true, 'safety tools differ from pinned watch'",
  ],
  m9: [
    "lease.status === 1, 'main safety kernel watch lease is not held'",
    "true, 'main safety kernel watch lease is not held'",
  ],
  m10: [
    "if (ci.state === 'unverified' || ci.state === 'failure')",
    "if (ci.state === 'unverified')",
  ],
  verifyUnverifiedGeneric: [
    "if (ci.state === 'unverified' || ci.state === 'failure')\n          throw new WatchCiBlock(ci, failureMessage)",
    "if (ci.state === 'failure') throw new WatchCiBlock(ci, failureMessage)\n        assert(ci.state !== 'unverified', failureMessage)",
  ],
  m11: ["ci.state === 'success' && contiguous", "ci.state === 'success'"],
  m13: [
    "git(['rev-parse', `${tip}^{tree}`]) !== git(['rev-parse', `${state.baseline}^{tree}`])",
    'true',
  ],
  m14: ['!matched[0].labels.some(', '![].some('],
  m15: ['mainHead(state.repo) === tip && currentOwner() === state.owner', 'true'],
  m17: ['        revertBatch(path, state)', '        void state'],
  k1: ['!VERDICT_IDS.has(id)) return false', '!VERDICT_IDS.has(id)) continue'],
  k5: ['remoteHead === null || (rollback.head && remoteHead === rollback.head)', 'true'],
  k7: ['&& treeMatches', ''],
  fa: ['!foreignHead &&', ''],
  cb: ['(pr.headRefOid === rollback.head || remoteHead === null)', 'true'],
  n10: [
    "(pr) => pr.headRefName === rollback.branch && pr.baseRefName === 'main'",
    "(pr) => pr.headRefName === rollback.branch && pr.baseRefName === 'main' && pr.headRefOid === rollback.head",
  ],
  k10b: ['if (!released())', 'if (true)', 'scripts/lib/main-ci-lock-holder.mjs'],
  m16: [
    'Date.now() - heartbeat.at < 90_000',
    'Date.now() - heartbeat.at < Number.MAX_SAFE_INTEGER',
  ],
}
function applyMutant(controller) {
  const id = process.env.MAIN_SAFETY_MUTANT
  if (!id) return
  if (!MUTANTS[id]) throw Error(`unknown MAIN_SAFETY_MUTANT ${id}`)
  const [from, to, relative = 'scripts/lib/main-ci-safety.mjs'] = MUTANTS[id]
  const file = join(controller, relative)
  const source = readFileSync(file, 'utf8')
  if (source.split(from).length !== 2) throw Error(`mutation anchor must occur once: ${id}`)
  writeFileSync(file, source.replace(from, to))
}
function moduleRun(f, code) {
  return run(
    process.execPath,
    ['--input-type=module', '-e', `import * as safety from ${JSON.stringify(f.lib)}; ${code}`],
    f.controller,
    f.env
  )
}
function admit(f) {
  return moduleRun(
    f,
    `const lease=safety.acquireMergeSafety('witness/repo',${JSON.stringify(f.state)}); console.log(JSON.stringify({armed:lease.armed})); lease.release()`
  )
}
function editState(f, patch) {
  const state = f.read()
  Object.assign(state, patch)
  writeFileSync(f.state, JSON.stringify(state))
}
function ack(f) {
  return createHash('sha256').update(readFileSync(f.state)).digest('hex')
}
const children = new Set()
afterEach(() => {
  for (const child of children) {
    child.stdin?.destroy()
    child.kill('SIGKILL')
  }
  children.clear()
})
async function lease(f) {
  const child = spawn(
    'flock',
    [
      `${f.state}.watch-lock`,
      process.execPath,
      '-e',
      "console.log('LEASE');process.stdin.resume()",
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  )
  children.add(child)
  await new Promise((done, reject) => {
    child.stdout.once('data', done)
    child.once('error', reject)
    child.once('exit', (code) => reject(Error(`lease died ${code}`)))
  })
  writeHeartbeat(f)
  return child
}
function writeHeartbeat(f, patch = {}) {
  writeFileSync(
    `${f.state}.heartbeat`,
    JSON.stringify({
      pid: process.pid,
      repo: 'witness/repo',
      toolDigest: f.read().toolDigest,
      at: Date.now(),
      invocationId: '1'.repeat(32),
      ...patch,
    })
  )
}
function blocked(f, reason) {
  const result = f.invoke('watch', ['--once'])
  expect(result.code, result.err).toBe(1)
  expect(f.read().phase).toBe('BLOCKED')
  expect(
    f.read().events.at(-1).event === 'notification-result' ||
      f.read().events.some((e) => e.event === 'blocked')
  ).toBe(true)
  if (reason) expect(f.read().events.findLast((e) => e.event === 'blocked').reason).toMatch(reason)
  expect(f.events().filter((e) => e.event === 'revert-merged')).toHaveLength(0)
}

function fixture({ hosted = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'main-safety-witness-'))
  roots.push(root)
  const remote = join(root, 'origin.git'),
    controller = join(root, 'controller')
  git(['init', '--bare', remote], root)
  git(['--git-dir', remote, 'config', 'user.name', 'Witness'], root)
  git(['--git-dir', remote, 'config', 'user.email', 'witness@example.invalid'], root)
  git(['clone', remote, controller], root)
  git(['config', 'user.name', 'Witness'], controller)
  git(['config', 'user.email', 'witness@example.invalid'], controller)
  git(['checkout', '-b', 'main'], controller)
  writeFileSync(join(controller, 'a.txt'), '1\n')
  writeFileSync(join(controller, 'b.txt'), '1\n')
  git(['add', '.'], controller)
  git(['commit', '-m', 'green baseline'], controller)
  git(['push', 'origin', 'main'], controller)
  const baseline = git(['rev-parse', 'HEAD'], controller)
  cpSync(resolve('scripts'), join(controller, 'scripts'), { recursive: true })
  cpSync(resolve('node_modules/yaml'), join(controller, 'node_modules/yaml'), { recursive: true })
  mkdirSync(join(controller, 'config'), { recursive: true })
  mkdirSync(join(controller, '.github/workflows'), { recursive: true })
  for (const file of ['config/ci-verify-local-steps.json', '.github/workflows/ci.yml'])
    cpSync(resolve(file), join(controller, file))
  applyMutant(controller)
  const workflow = resolveBudgetLane(
    YAML.parse(readFileSync(join(controller, '.github/workflows/ci.yml'), 'utf8')),
    hosted
  )
  expect(Number(workflow.jobs['verify-static'].env.BUDGET_STATIC_MIN)).toBe(96)
  expect(Number(workflow.jobs['verify-tests'].env.BUDGET_TESTS_MIN)).toBe(90)
  const runnerLabels = hosted ? ['ubuntu-24.04'] : ['self-hosted', 'jcv-code-dev-ci']
  const stepProfiles = JSON.parse(
    readFileSync(join(controller, 'config/ci-verify-local-steps.json'), 'utf8')
  ).steps.map((step) => {
    const seg = step.jobs?.[0] ?? 'verify-static'
    return {
      ...step,
      budget: Number(
        workflow.jobs[seg].env[`BUDGET_${step.id.toUpperCase().replaceAll('-', '_')}_MIN`]
      ),
    }
  })
  const fake = join(root, 'gh.mjs'),
    adapter = join(root, 'git'),
    data = join(root, 'fixture.json'),
    log = join(root, 'events.jsonl')
  writeFileSync(fake, PLATFORM)
  chmodSync(fake, 0o755)
  writeFileSync(
    adapter,
    `#!/bin/sh
if [ "$#" -eq 3 ] && [ "$1" = remote ] && [ "$2" = get-url ] && [ "$3" = origin ]; then
  printf '%s\\n' 'https://github.com/witness/repo.git'
else
  exec git "$@"
fi
`
  )
  chmodSync(adapter, 0o755)
  writeFileSync(
    data,
    JSON.stringify({ remote, log, controller, commits: {}, stepProfiles, runnerLabels })
  )
  const state = join(root, 'state.json')
  const env = { GH_BIN: fake, GIT_BIN: adapter, SAFETY_FIXTURE: data }
  const invoke = (mode, extra = []) =>
    run(
      process.execPath,
      [join(controller, 'scripts/main-ci-safety.mjs'), mode, '--state', state, ...extra],
      controller,
      env
    )
  const initial = invoke('init', [
    '--repo',
    'witness/repo',
    '--baseline',
    baseline,
    '--rollback-root',
    join(root, 'reverts'),
  ])
  expect(initial.code, initial.err).toBe(0)
  function update(patch) {
    writeFileSync(data, JSON.stringify({ ...JSON.parse(readFileSync(data, 'utf8')), ...patch }))
  }
  let prSequence = 0
  function merge(file, value) {
    const branch = `pr-${++prSequence}`
    git(['checkout', '-b', branch, baseline], controller)
    writeFileSync(join(controller, file), value + '\n')
    git(['add', file], controller)
    git(['commit', '--allow-empty', '-m', `PR changing ${file}`], controller)
    const tested = git(['rev-parse', 'HEAD'], controller)
    git(['push', 'origin', branch], controller)
    const prCi = run(fake, ['ci-pr', tested], controller, env)
    expect(prCi.code, prCi.err).toBe(0)
    expect(prCi.out).toBe('success')
    git(['checkout', 'main'], controller)
    git(['merge', '--squash', branch], controller)
    git(['commit', '--allow-empty', '-m', `squash merged ${branch}`], controller)
    git(['push', 'origin', 'main'], controller)
    const head = git(['rev-parse', 'HEAD'], controller)
    const f = JSON.parse(readFileSync(data, 'utf8'))
    f.commits[head] = true
    writeFileSync(data, JSON.stringify(f))
    return head
  }

  return {
    root,
    controller,
    remote,
    state,
    env,
    invoke,
    update,
    merge,
    baseline,
    lib: join(controller, 'scripts/lib/main-ci-safety.mjs'),
    data,
    read: () => JSON.parse(readFileSync(state, 'utf8')),
    events: () =>
      readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  }
}

function expectCompensation(f) {
  const result = f.invoke('watch', ['--once'])
  expect(result.code, result.err).toBe(0)
  expect(f.read().phase).toBe('VERIFYING')
}

function expectBlockedMessage(f, result, reason, event = 'blocked') {
  const state = f.read()
  expect(state.phase).toBe('BLOCKED')
  expect(state.incident.ci).toMatchObject({ reason })
  const entry = state.events.findLast((row) => row.event === event)
  expect(entry.incident.ci.reason).toBe(reason)
  if (event !== 'blocked') expect(entry.reason).toBe(reason)
  if (event === 'blocked') expect(result.err).toContain(`${entry.reason}\n`)
  const issue = f.events().findLast((row) => row.event === 'gh-call' && row.args[0] === 'issue')
  expect(issue.args[issue.args.indexOf('--body') + 1]).toContain(
    `Automatic compensation is BLOCKED.\n\n${entry.reason}`
  )
  expect(entry.reason.endsWith(reason)).toBe(true)
  expect(state.incident.blockedNotification).toBe('sent')
  return state
}

describe('independent main CI compensation witness', () => {
  it('real Git: two individually valid PR changes interact, watch pauses, reverts batch, then new exact CI returns green', () => {
    const f = fixture()
    // a=2,b=1 and a=1,b=2 each pass; merged a=2,b=2 fails in the external CI process.
    const first = f.merge('a.txt', '2')
    f.update({ pendingHeads: [first] })
    const bad = f.merge('b.txt', '2')
    expectCompensation(f)
    expect(f.read().incident.tip).toBe(bad)
    const red = f.read()
    expect(red.incident.ci).toMatchObject({ state: 'failure', reason: 'main CI failure' })
    expect(red.events.find((event) => event.event === 'main-red').incident.ci).toEqual(
      red.incident.ci
    )
    const alert = f.events().find((event) => event.event === 'gh-call' && event.args[0] === 'issue')
    expect(alert.args.at(-1)).toContain(`CI: ${JSON.stringify(red.incident.ci)}`)
    const mainRedNotice = readFileSync(join(f.controller, '.tmp/session-coordination.md'), 'utf8')
    expect(mainRedNotice).toContain('MAIN_RED:')
    expect(mainRedNotice).toContain(bad)
    const newMain = git(['--git-dir', f.remote, 'rev-parse', 'main'], f.root)
    expect(newMain).not.toBe(f.baseline)
    expect(git(['--git-dir', f.remote, 'rev-parse', `${newMain}^{tree}`], f.root)).toBe(
      git(['--git-dir', f.remote, 'rev-parse', `${f.baseline}^{tree}`], f.root)
    )
    const green = f.invoke('watch', ['--once'])
    expect(green.code, green.err).toBe(0)
    expect(f.read().phase).toBe('ARMED')
    expect(f.read().baseline).toBe(newMain)
    const recoveredNotice = readFileSync(join(f.controller, '.tmp/session-coordination.md'), 'utf8')
    expect(recoveredNotice).toContain('MAIN_GREEN:')
    expect(recoveredNotice).toContain(newMain)
    const events = f.events()
    expect(events.some((e) => e.event === 'ci-executed' && e.head === bad && e.exit === 1)).toBe(
      true
    )
    expect(events.filter((e) => e.event === 'revert-merged')).toHaveLength(1)
    expect(events.some((e) => e.event === 'notification')).toBe(true)
    expect(events.find((e) => e.event === 'notification').redPresentBeforeIssue).toBe(true)
    expect(
      events.some((e) => e.event === 'ci-executed' && e.head === newMain && e.exit === 0)
    ).toBe(true)
    expect(f.read().events.map((e) => e.event)).toContain('recovery-green')
  }, 30_000)

  it('reads back a lost merge response, without sending the mutation twice', () => {
    const f = fixture()
    f.update({ lostMergeResponse: true })
    f.merge('a.txt', '2')
    f.merge('b.txt', '2')
    expect(f.invoke('watch', ['--once']).code).toBe(0)
    expect(f.invoke('watch', ['--once']).code).toBe(0)
    expect(f.events().filter((e) => e.event === 'revert-merged')).toHaveLength(1)
    expect(f.read().phase).toBe('ARMED')
  }, 30_000)

  it('a lost merge response stays on stderr when its readback fails too', () => {
    const f = fixture()
    f.update({ lostMergeResponse: true, failMergeReadback: true })
    f.merge('a.txt', '2')
    f.merge('b.txt', '2')
    const result = f.invoke('watch', ['--once'])
    expect(result.code, result.err).toBe(1)
    expect(f.read().phase).toBe('BLOCKED')
    expect(f.read().incident.ci.reason).toContain('readback unavailable')
    expect(result.err).toMatch(/revert merge command failed, reading back: Error: .* pr failed/u)
    expect(result.err).toContain('readback unavailable')
    expect(f.events().filter((e) => e.event === 'revert-merged')).toHaveLength(1)
  }, 30_000)

  it.each(['owner drift', 'wrong event', 'skipped required job', 'main moved during recovery'])(
    'fails closed: %s',
    (kind) => {
      const f = fixture()
      if (kind === 'owner drift') f.update({ owner: 'other-owner' })
      if (kind === 'wrong event') {
        f.merge('a.txt', '2')
        f.update({ event: 'pull_request' })
      }
      if (kind === 'skipped required job') {
        f.merge('a.txt', '2')
        f.update({ skippedJob: true })
      }
      if (kind === 'main moved during recovery') {
        f.merge('a.txt', '2')
        f.merge('b.txt', '2')
        expect(f.invoke('watch', ['--once']).code).toBe(0)
        git(['fetch', 'origin', 'main'], f.controller)
        git(['reset', '--hard', 'origin/main'], f.controller)
        f.merge('c.txt', '3')
      }
      const result = f.invoke('watch', ['--once'])
      // An unverified infrastructure/skip outcome pauses; it is never mistaken for green.
      expect(result.code).toBe(1)
      expect(f.read().phase).toBe('BLOCKED')
    },
    30_000
  )

  it('unfinished mutation after restart blocks without repeating it', () => {
    const f = fixture()
    const state = f.read()
    state.phase = 'PAUSED'
    state.incident = { rollback: { stage: 'merge-intent' } }
    writeFileSync(f.state, JSON.stringify(state))
    expect(f.invoke('watch', ['--once']).code).toBe(1)
    expect(f.read().phase).toBe('BLOCKED')
    expect(f.events().filter((e) => e.event === 'revert-merged')).toHaveLength(0)
  })

  it('operator resume binds the journal and requires fresh exact-main CI success', () => {
    const f = fixture()
    f.update({ owner: 'other-owner' })
    expect(f.invoke('watch', ['--once']).code).toBe(1)
    const digest = createHash('sha256').update(readFileSync(f.state)).digest('hex')
    expect(f.invoke('resume', ['--ack-journal', '0'.repeat(64)]).code).toBe(1)
    f.update({ owner: 'witness-owner' })
    const result = f.invoke('resume', ['--ack-journal', digest])
    expect(result.code, result.err).toBe(0)
    expect(f.read().phase).toBe('ARMED')
    expect(f.read().events.at(-1).event).toBe('operator-resume')
  })

  it('dead or absent watch never permits a regular merge', () => {
    const f = fixture()
    expect(admit(f).code).toBe(1)
  })
})

describe('watch lifetime and admission', () => {
  it('kill -9 of the independent watch invalidates admission from another process', async () => {
    const f = fixture()
    const watcher = spawn(
      process.execPath,
      [join(f.controller, 'scripts/main-ci-safety.mjs'), 'watch', '--state', f.state],
      {
        cwd: f.controller,
        env: { ...process.env, ...f.env, INVOCATION_ID: '1'.repeat(32) },
        stdio: 'ignore',
      }
    )
    try {
      for (let i = 0; i < 100 && !existsSync(`${f.state}.heartbeat`); i++)
        await new Promise((done) => setTimeout(done, 100))
      expect(existsSync(`${f.state}.heartbeat`)).toBe(true)
      const lib = join(f.controller, 'scripts/lib/main-ci-safety.mjs')
      const check = () =>
        run(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `import {acquireMergeSafety} from ${JSON.stringify(lib)}; const lease=acquireMergeSafety('witness/repo',${JSON.stringify(f.state)}); lease.release()`,
          ],
          f.controller,
          f.env
        )
      expect(check().code).toBe(0)
      const heartbeat = JSON.parse(readFileSync(`${f.state}.heartbeat`, 'utf8'))
      process.kill(heartbeat.pid, 'SIGKILL')
      await new Promise((done) => setTimeout(done, 200))
      expect(check().code).toBe(1)
    } finally {
      watcher.kill('SIGTERM')
    }
  }, 30_000)
})

describe('main workflow wiring', () => {
  it('every main push uses all P1 filters, exact checkout and non-cancelling SHA-specific concurrency', () => {
    const workflow = YAML.parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
    expect(workflow.on.push).toEqual({ branches: ['main'] })
    expect(workflow.concurrency.group).toContain('github.sha')
    expect(workflow.concurrency['cancel-in-progress']).toContain("github.event_name != 'push'")
    for (const name of ['dashboard', 'app-changed', 'tests-changed', 'a11y-e2e', 'backlog-tracker'])
      expect(workflow.jobs['detect-paths'].outputs[name]).toContain(
        "github.event_name == 'push' && 'true'"
      )
    const staticSteps = workflow.jobs['verify-static'].steps
    for (const id of ['content-boundary', 'pre-delete']) {
      const step = staticSteps.find((step) => step.id === id)
      expect(step.run).toContain("github.event_name == 'push' && github.event.before")
    }
    const staticEnv = staticSteps.find((step) => step.id === 'static').env
    for (const name of ['RAW_NUMBER_RATCHET_BASE_REF', 'FINITE_FLOW_RATCHET_BASE_REF'])
      expect(staticEnv[name]).toContain("github.event_name == 'push' && github.event.before")
    for (const seg of ['verify-static', 'verify-tests', 'verify-browser']) {
      const checkout = workflow.jobs[seg].steps.find(
        (step) => step.uses === 'actions/checkout@v4'
      )
      expect(checkout.with.ref).toContain('github.sha')
    }
    const allSteps = ['verify-static', 'verify-tests', 'verify-browser'].flatMap(
      (seg) => workflow.jobs[seg].steps
    )
    for (const command of [
      'ci-static-without-launcher.mjs',
      'verify:local:tests',
      'verify:local:build',
    ])
      expect(allSteps.some((step) => step.run?.includes(command))).toBe(true)
  })
})

describe.each([false, true])('F1 external CI failure classification hosted=%s', (hosted) => {
  it.each([
    'checkout',
    'static-timeout',
    'final-only',
    'detect-guard',
    'missing-time',
    'mixed-infra',
  ])(
    'm3 infra %s is BLOCKED without compensation',
    (kind) => {
      const f = fixture({ hosted })
      const head = f.merge('a.txt', '2')
      f.update({ ciByHead: { [head]: { conclusion: 'failure', kind } } })
      blocked(f, /infrastructure|unverified/)
      expect(f.events().some((e) => e.event === 'notification')).toBe(true)
    },
    30_000
  )
  it('real tests assertion failure compensates with static success and build skipped', () => {
    const f = fixture({ hosted })
    f.merge('a.txt', '2')
    f.merge('b.txt', '2')
    expectCompensation(f)
    expect(f.events().filter((e) => e.event === 'revert-merged')).toHaveLength(1)
    const reads = f.events().filter((e) => e.event === 'jobs-read')
    expect(new Set(reads.map((e) => e.head)).size).toBeGreaterThan(1)
    expect(
      reads.every((e) => e.run === Number.parseInt(e.head.slice(0, 10), 16) && e.attempt === 1)
    ).toBe(true)
  }, 30_000)
})

describe('PD-35 observed runner budget boundaries', () => {
  it.each([false, true])(
    'one hour static failure uses the observed lane hosted=%s',
    (hosted) => {
      const f = fixture({ hosted })
      f.merge('a.txt', '2')
      f.merge('b.txt', '2')
      f.update({ failureKind: 'static', stepSeconds: { static: 60 * 60 } })
      expectCompensation(f)
    },
    30_000
  )

  it.each([undefined, [], ['linux'], ['ubuntu-99.99']])(
    'unknown labels %j remain blocked even with matching budget lanes',
    (runnerLabels) => {
      const f = fixture({ hosted: true })
      f.merge('a.txt', '2')
      f.merge('b.txt', '2')
      f.update({ runnerLabels, failureKind: 'static', stepSeconds: { static: 60 * 60 } })
      blocked(f, /infrastructure|unverified/)
    },
    30_000
  )

  it('uses the self-hosted budget when hosted-looking labels are also present', () => {
    const f = fixture({ hosted: true })
    f.merge('a.txt', '2')
    f.merge('b.txt', '2')
    f.update({
      runnerLabels: ['self-hosted', 'ubuntu-24.04'],
      failureKind: 'static',
      stepSeconds: { static: 60 * 60 },
    })
    expectCompensation(f)
  }, 30_000)

  it.each([false, true])(
    'still reads historical unequal budget lanes from observed labels hosted=%s',
    (hosted) => {
      const f = fixture({ hosted })
      const file = join(f.controller, '.github/workflows/ci.yml')
      const source = readFileSync(file, 'utf8')
      const current = "${{ vars.CI_HOSTED_AVAILABLE == 'true' && '96' || '96' }}"
      expect(source.split(current)).toHaveLength(2)
      writeFileSync(
        file,
        source.replace(current, "${{ vars.CI_HOSTED_AVAILABLE == 'true' && '96' || '32' }}")
      )
      f.merge('a.txt', '2')
      const head = f.merge('b.txt', '2')
      f.update({ failureKind: 'static', stepSeconds: { static: 60 * 60 } })
      const result = moduleRun(
        f,
        `console.log(JSON.stringify(safety.mainCi('witness/repo', '${head}', 9)))`
      )
      expect(result.code, result.err).toBe(0)
      expect(JSON.parse(result.out).state).toBe(hosted ? 'failure' : 'unverified')
    },
    30_000
  )

  it('keeps legacy quoted budgets readable without conditional runner metadata', () => {
    const f = fixture()
    const file = join(f.controller, '.github/workflows/ci.yml')
    const workflow = resolveBudgetLane(YAML.parse(readFileSync(file, 'utf8')), false)
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        /^(      BUDGET_[A-Z0-9_]+: )(.+)$/gm,
        (line, prefix) => {
          const key = prefix.trim().slice(0, -1)
          const value =
            workflow.jobs['verify-static'].env[key] ??
            workflow.jobs['verify-tests'].env[key] ??
            workflow.jobs['verify-browser'].env[key]
          return value === undefined ? line : `${prefix}'${value}'`
        }
      )
    )
    f.merge('a.txt', '2')
    const head = f.merge('b.txt', '2')
    f.update({ runnerLabels: undefined })
    const result = moduleRun(
      f,
      `console.log(JSON.stringify(safety.mainCi('witness/repo', '${head}', 9)))`
    )
    expect(result.code, result.err).toBe(0)
    expect(JSON.parse(result.out).state).toBe('failure')
  }, 30_000)

  it('pins the imported budget parser in the controller tool digest', () => {
    const f = fixture()
    const pinned = f.read().toolDigest
    const parser = join(f.controller, 'scripts/lib/ci-verify-local-steps.mjs')
    writeFileSync(parser, readFileSync(parser, 'utf8') + '\n// changed budget parser\n')
    const current = moduleRun(f, 'console.log(safety.toolDigest())')
    expect(current.code, current.err).toBe(0)
    expect(current.out.trim()).not.toBe(pinned)
    blocked(f, /pinned safety tool drift/)
  })
})

describe('F9 same assertion mutation matrix', () => {
  it('m1 rejects BLOCKED despite fresh live watch and valid tool identity', async () => {
    const f = fixture()
    await lease(f)
    editState(f, { phase: 'BLOCKED' })
    const result = admit(f)
    expect(result.code, result.err).toBe(1)
    expect(result.err).toContain('main safety is paused')
  }, 30_000)
  it('m2 refuses fourth unverified merge at the exact three-merge limit', async () => {
    const f = fixture()
    f.merge('a.txt', '2')
    f.merge('c.txt', '3')
    f.merge('d.txt', '4')
    await lease(f)
    const result = admit(f)
    expect(result.code, result.err).toBe(1)
    expect(result.err).toContain('three main merges')
  }, 30_000)
  it('m4 rejects changed controller bytes after an otherwise valid live heartbeat', async () => {
    const f = fixture()
    await lease(f)
    writeFileSync(f.lib, readFileSync(f.lib, 'utf8') + '\n// deliberate post-pin drift\n')
    const result = admit(f)
    expect(result.code, result.err).toBe(1)
    expect(result.err).toContain('safety tools differ')
  }, 30_000)
  it('m9 refuses a live PID and fresh heartbeat without a kernel watch lease', () => {
    const f = fixture()
    writeHeartbeat(f)
    const result = admit(f)
    expect(result.code, result.err).toBe(1)
    expect(result.err).toContain('kernel watch lease')
  })
  it('m10 recovery CI red BLOCKS and notifies instead of attempting another compensation', () => {
    const f = fixture()
    f.merge('a.txt', '2')
    f.merge('b.txt', '2')
    expectCompensation(f)
    const original = f.read().incident
    const head = original.rollback.mergedSha
    f.update({ ciByHead: { [head]: { conclusion: 'failure', kind: 'tests', attempt: 2 } } })
    const notifications = f.events().filter((e) => e.event === 'notification').length
    const result = f.invoke('watch', ['--once'])
    expect(result.code, result.err).toBe(1)
    const state = expectBlockedMessage(f, result, 'main CI failure')
    expect(state.incident.ci).toMatchObject({
      state: 'failure',
      attempt: 2,
      run: Number.parseInt(head.slice(0, 10), 16),
    })
    expect(state.incident.failedCi).toEqual(original.ci)
    expect(state.incident.rollback).toEqual(original.rollback)
    expect(f.events().filter((e) => e.event === 'notification').length).toBeGreaterThan(
      notifications
    )
    expect(f.events().filter((e) => e.event === 'revert-merged')).toHaveLength(1)
    expect(readFileSync(join(f.controller, '.tmp/session-coordination.md'), 'utf8')).toContain(
      'BLOCKED'
    )
  }, 30_000)
  const beforeEmoji = 'x'.repeat(999 - 'main CI '.length)
  it.each([
    ['cancelled', 'cancelled', 'main CI cancelled'],
    ['emoji at the length limit', `${beforeEmoji}😀tail`, `main CI ${beforeEmoji}`],
  ])(
    'recovery CI unverified preserves diagnostics and the completed rollback: %s',
    (_case, conclusion, expectedReason) => {
      const f = fixture()
      const baseline = f.merge('a.txt', '2')
      f.merge('b.txt', '2')
      expectCompensation(f)
      const { issue, ci: originalCi, rollback } = f.read().incident
      const head = rollback.mergedSha
      f.update({ ciByHead: { [head]: { conclusion, attempt: 2 } } })

      const result = f.invoke('watch', ['--once'])
      const blocked = f.read()
      const message = `compensation full CI failed or unverified; no recursive rollback\n${expectedReason}`
      expect(result.code, result.err).toBe(1)
      expect(blocked.phase).toBe('BLOCKED')
      expect(blocked.baseline).toBe(baseline)
      expect(blocked.incident.ci).toEqual({
        state: 'unverified',
        run: Number.parseInt(head.slice(0, 10), 16),
        attempt: 2,
        reason: expectedReason,
      })
      expect(result.err).toContain(`Error: ${message}\n`)
      expect(blocked.incident.failedCi).toEqual(originalCi)
      expect(blocked.incident.issue).toBe(issue)
      expect(blocked.incident.rollback).toEqual(rollback)

      // Even a subsequent green fixture must not restart or repeat compensation.
      f.update({ ciByHead: {} })
      const later = f.invoke('watch', ['--once'])
      expect(later.code, later.err).toBe(0)
      expect(f.read().phase).toBe('BLOCKED')
      expect(f.read().incident).toEqual(blocked.incident)
      const events = f.events()
      const issueCalls = events.filter((e) => e.event === 'gh-call' && e.args[0] === 'issue')
      expect(issueCalls.map((e) => e.args[1])).toEqual(['create', 'comment'])
      expect(issueCalls[1].args[2]).toBe(issue)
      expect(issueCalls[1].args.at(-1)).toBe(
        `Automatic compensation is BLOCKED.\n\nError: ${message}\nJournal baseline: ${baseline}`
      )
      expect(events.filter((e) => e.event === 'revert-merged')).toHaveLength(1)
      expect(git(['--git-dir', f.remote, 'rev-parse', 'main'], f.root)).toBe(head)
    },
    30_000
  )
  it('m11 a later green cannot advance baseline past an earlier pending SHA', () => {
    const f = fixture()
    const first = f.merge('a.txt', '2')
    const second = f.merge('c.txt', '3')
    f.update({
      pendingHeads: [first],
      ciByHead: { [second]: { conclusion: 'success', attempt: 2 } },
    })
    const result = f.invoke('watch', ['--once'])
    expect(result.code, result.err).toBe(0)
    expect(f.read().baseline).toBe(f.baseline)
    expect(Object.keys(f.read().pending)).toEqual([first, second])
    expect(
      f.events().some((e) => e.event === 'jobs-read' && e.head === second && e.attempt === 2)
    ).toBe(true)
  }, 30_000)
  it('m13 an exact known-green tree turning red BLOCKS without creating a rollback worktree', () => {
    const f = fixture()
    const head = f.merge('a.txt', '1')
    f.update({ ciByHead: { [head]: { conclusion: 'failure', kind: 'tests' } } })
    blocked(f)
    expect(existsSync(join(f.root, 'reverts'))).toBe(false)
    expect(f.read().events.findLast((e) => e.event === 'blocked').reason).toMatch(
      /known green tree/
    )
    expect(f.events().filter((e) => e.event === 'revert-pr-created')).toHaveLength(0)
  }, 30_000)
  it.each(['hotfix', 'no-auto-revert'])(
    'm14 protects %s labels and notifies on BLOCKED',
    (label) => {
      const f = fixture()
      f.merge('a.txt', '2')
      f.merge('b.txt', '2')
      f.update({ labels: [label] })
      blocked(f, /protected hotfix/)
      expect(f.events().filter((e) => e.event === 'notification')).toHaveLength(2)
      expect(readFileSync(join(f.controller, '.tmp/session-coordination.md'), 'utf8')).toContain(
        'BLOCKED'
      )
    },
    30_000
  )
  it('m15 owner drift after PR creation stops before the exact revert merge', () => {
    const f = fixture()
    f.merge('a.txt', '2')
    f.merge('b.txt', '2')
    f.update({ premergeOwnerDrift: true })
    blocked(f, /drift before revert merge/)
    expect(f.events().filter((e) => e.event === 'revert-pr-created')).toHaveLength(1)
  }, 30_000)
  it('m16 refuses a heartbeat older than 90 seconds despite the live kernel lease', async () => {
    const f = fixture()
    await lease(f)
    writeHeartbeat(f, { at: Date.now() - 91_000 })
    const result = admit(f)
    expect(result.code, result.err).toBe(1)
    expect(result.err).toContain('heartbeat missing, stale, or mismatched')
  }, 30_000)
})

async function processOutput(child, marker) {
  children.add(child)
  let output = ''
  await new Promise((done, reject) => {
    child.stdout.on('data', (part) => {
      output += part
      if (output.includes(marker)) done()
    })
    child.once('error', reject)
    child.once('exit', (code) => reject(Error(`child exited ${code}: ${output}`)))
  })
}
function lockHolder(f, expression) {
  return spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import * as safety from ${JSON.stringify(f.lib)}; ${expression}`,
    ],
    { cwd: f.controller, env: { ...process.env, ...f.env }, stdio: ['pipe', 'pipe', 'pipe'] }
  )
}
describe('F2 crash and bounded lock contention', () => {
  it('watch mutation lock yields to admission after bounded normal contention', async () => {
    const f = fixture()
    await lease(f)
    const child = lockHolder(
      f,
      `const release=safety.acquireLock(${JSON.stringify(f.state + '.lock')});console.log('LOCKED');setTimeout(()=>{release();process.exit(0)},700)`
    )
    await processOutput(child, 'LOCKED')
    const start = Date.now(),
      result = admit(f)
    expect(result.code, result.err).toBe(0)
    expect(Date.now() - start).toBeGreaterThan(200)
    expect(Date.now() - start).toBeLessThan(5000)
  }, 30_000)
  it('admission mutation lock yields to watch tick after bounded normal contention', async () => {
    const f = fixture()
    await lease(f)
    const child = lockHolder(
      f,
      `const lease=safety.acquireMergeSafety('witness/repo',${JSON.stringify(f.state)});console.log('LOCKED');setTimeout(()=>{lease.release();process.exit(0)},700)`
    )
    await processOutput(child, 'LOCKED')
    const start = Date.now(),
      result = f.invoke('watch', ['--lease-held', '--once'])
    expect(result.code, result.err).toBe(0)
    expect(Date.now() - start).toBeGreaterThan(200)
    expect(Date.now() - start).toBeLessThan(5000)
  }, 30_000)
  it('SIGKILL during tick releases mutation lock and a restarted watch produces a fresh receipt', async () => {
    const f = fixture()
    f.update({ delayMain: true })
    const watcher = spawn(
      process.execPath,
      [
        join(f.controller, 'scripts/main-ci-safety.mjs'),
        'watch',
        '--state',
        f.state,
        '--lease-held',
        '--once',
      ],
      { cwd: f.controller, env: { ...process.env, ...f.env }, stdio: ['pipe', 'pipe', 'pipe'] }
    )
    children.add(watcher)
    let observed = false
    for (let i = 0; i < 100; i++) {
      if (f.events().some((e) => e.event === 'tick-delayed')) {
        observed = true
        break
      }
      await new Promise((done) => setTimeout(done, 30))
    }
    expect(observed).toBe(true)
    const inode = statSync(`${f.state}.lock`).ino
    watcher.kill('SIGKILL')
    await new Promise((done) => watcher.once('exit', done))
    f.update({ delayMain: false })
    const result = f.invoke('watch', ['--lease-held', '--once'])
    expect(result.code, result.err).toBe(0)
    expect(f.read().phase).toBe('ARMED')
    expect(existsSync(`${f.state}.heartbeat`)).toBe(true)
    // Kernel lock inode persists; crash recovery must not remove and recreate it.
    expect(existsSync(`${f.state}.lock`)).toBe(true)
    expect(statSync(`${f.state}.lock`).ino).toBe(inode)
    expect(f.read().events.some((e) => /lock.*exited|lock.*recover/.test(e.event))).toBe(true)
    const canonical = readFileSync(join(f.controller, '.tmp/session-coordination.md'), 'utf8')
    expect(canonical).toContain('LOCK_RECOVERED:')
    expect(canonical).toContain('kernel lock recovered after owner')
    expect(canonical).toContain(String(watcher.pid))
    expect(canonical).not.toContain('main-ci-safety BLOCKED:')
  }, 30_000)
})

describe('F6 BLOCKED notification witness', () => {
  it('recovery timeout has an external notification and canonical local fallback', () => {
    const f = fixture()
    f.merge('a.txt', '2')
    f.merge('b.txt', '2')
    expectCompensation(f)
    const original = f.read().incident
    const head = original.rollback.mergedSha
    f.update({ missingCi: true })
    editState(f, { pending: { [head]: Date.now() - 11 * 60_000 } })
    const result = f.invoke('watch', ['--once'])
    expect(result.code, result.err).toBe(1)
    const blocked = expectBlockedMessage(f, result, 'compensation CI timed out')
    expect(blocked.incident.ci.state).toBe('unverified')
    expect(blocked.incident.failedCi).toEqual(original.ci)
    expect(blocked.incident.rollback).toEqual(original.rollback)
    expect(readFileSync(join(f.controller, '.tmp/session-coordination.md'), 'utf8')).toContain(
      'compensation CI timed out'
    )
    f.update({ missingCi: false })
    expect(f.invoke('watch', ['--once']).code).toBe(0)
    expect(f.read().incident).toEqual(blocked.incident)
    expect(f.events().filter((e) => e.event === 'revert-merged')).toHaveLength(1)
    expect(f.events().filter((e) => e.event === 'notification')).toHaveLength(2)
  }, 30_000)
})

describe('F3 read-only reconciliation and acknowledged resume', () => {
  it.each(['worktree-intent', 'push-intent'])(
    '%s with proven absent remote branch and PR becomes abandoned without mutation',
    (stage) => {
      const f = fixture()
      const incident = {
        tip: f.baseline,
        baseline: f.baseline,
        ci: { state: 'failure' },
        rollback: {
          stage,
          branch: 'safety/not-submitted',
          cwd: join(f.root, 'never-submitted'),
          tip: f.baseline,
          head: f.baseline,
          tree: git(['rev-parse', `${f.baseline}^{tree}`], f.controller),
        },
      }
      editState(f, { phase: 'BLOCKED', incident })
      const n = f
        .events()
        .filter((e) => ['revert-pr-created', 'revert-merged'].includes(e.event)).length
      const result = f.invoke('reconcile', ['--ack-journal', ack(f)])
      expect(result.code, result.err).toBe(0)
      expectBlockedMessage(
        f,
        result,
        'compensation abandoned after read-only reconciliation; exact current main green required',
        'compensation-reconciled-abandoned'
      )
      expect(f.read().phase).toBe('BLOCKED')
      expect(f.read().incident.rollback.stage).toBe('abandoned')
      expect(
        f.events().filter((e) => ['revert-pr-created', 'revert-merged'].includes(e.event))
      ).toHaveLength(n)
      const resumed = f.invoke('resume', ['--ack-journal', ack(f)])
      expect(resumed.code, resumed.err).toBe(0)
      expect(f.read().phase).toBe('ARMED')
    },
    30_000
  )
  it('merge-intent already merged is reconciled to VERIFYING without resending and only fresh CI resumes', () => {
    const f = fixture()
    f.merge('a.txt', '2')
    f.merge('b.txt', '2')
    expectCompensation(f)
    const state = f.read()
    state.phase = 'BLOCKED'
    state.incident.rollback.stage = 'merge-intent'
    delete state.incident.rollback.mergedSha
    writeFileSync(f.state, JSON.stringify(state))
    const before = f
      .events()
      .filter(
        (e) =>
          e.event === 'gh-call' && e.args[0] === 'pr' && ['create', 'merge'].includes(e.args[1])
      ).length
    const result = f.invoke('reconcile', ['--ack-journal', ack(f)])
    expect(result.code, result.err).toBe(0)
    expect(f.read().phase).toBe('VERIFYING')
    expect(f.read().incident.rollback.stage).toBe('merged')
    expect(
      f
        .events()
        .filter(
          (e) =>
            e.event === 'gh-call' && e.args[0] === 'pr' && ['create', 'merge'].includes(e.args[1])
        )
    ).toHaveLength(before)
    expect(f.invoke('watch', ['--once']).code).toBe(0)
    expect(f.read().phase).toBe('ARMED')
  }, 30_000)
  it('merged reconciliation after main advanced remains BLOCKED and never resends', () => {
    const f = fixture()
    f.merge('a.txt', '2')
    f.merge('b.txt', '2')
    expectCompensation(f)
    const state = f.read(),
      mergedSha = state.incident.rollback.mergedSha
    git(['fetch', 'origin', 'main'], f.controller)
    git(['reset', '--hard', 'origin/main'], f.controller)
    const tip = f.merge('c.txt', '3')
    state.phase = 'BLOCKED'
    state.incident.rollback.stage = 'merge-intent'
    delete state.incident.rollback.mergedSha
    writeFileSync(f.state, JSON.stringify(state))
    const result = f.invoke('reconcile', ['--ack-journal', ack(f)])
    expect(result.code, result.err).toBe(0)
    expect(f.read().phase).toBe('BLOCKED')
    expect(f.read().incident.rollback.stage).toBe('merged')
    expect(f.read().incident.rollback.mergedSha).toBe(mergedSha)
    expect(f.events().filter((e) => e.event === 'revert-merged')).toHaveLength(1)
    const resumed = f.invoke('resume', ['--ack-journal', ack(f)])
    expect(resumed.code, resumed.err).toBe(0)
    expect(f.read().baseline).toBe(tip)
  }, 30_000)
  it('OPEN unresolved PR and wrong journal acknowledgement preserve exact journal bytes', () => {
    const f = fixture()
    const branch = 'safety/open-uncertain'
    editState(f, {
      phase: 'BLOCKED',
      incident: {
        tip: f.baseline,
        rollback: { stage: 'create-intent', branch, head: f.baseline, tip: f.baseline },
      },
    })
    git(['push', 'origin', `${f.baseline}:refs/heads/${branch}`], f.controller)
    f.update({
      prList: [
        {
          number: 3,
          state: 'OPEN',
          headRefOid: f.baseline,
          headRefName: branch,
          baseRefName: 'main',
          mergeCommit: null,
        },
      ],
    })
    const bytes = readFileSync(f.state, 'utf8')
    expect(f.invoke('reconcile', ['--ack-journal', '0'.repeat(64)]).code).toBe(1)
    expect(readFileSync(f.state, 'utf8')).toBe(bytes)
    const result = f.invoke('reconcile', ['--ack-journal', ack(f)])
    expect(result.code, result.err).toBe(1)
    expect(readFileSync(f.state, 'utf8')).toBe(bytes)
    expect(f.events().filter((e) => e.event === 'revert-merged')).toHaveLength(0)
    expect(f.invoke('resume', ['--ack-journal', ack(f)]).code).toBe(1)
  }, 30_000)
  it('create-intent missing PR is still in flight and cannot be abandoned by absence alone', () => {
    const f = fixture(),
      branch = 'safety/in-flight-create'
    git(['push', 'origin', `${f.baseline}:refs/heads/${branch}`], f.controller)
    editState(f, {
      phase: 'BLOCKED',
      incident: {
        tip: f.baseline,
        rollback: { stage: 'create-intent', branch, head: f.baseline, tip: f.baseline },
      },
    })
    f.update({ prList: [] })
    const before = readFileSync(f.state, 'utf8')
    const result = f.invoke('reconcile', ['--ack-journal', ack(f)])
    expect(result.code, result.err).toBe(1)
    expect(JSON.parse(result.out).action).toBe('unproven')
    expect(readFileSync(f.state, 'utf8')).toBe(before)
    expect(
      f
        .events()
        .filter(
          (e) =>
            e.event === 'gh-call' && e.args[0] === 'pr' && ['create', 'merge'].includes(e.args[1])
        )
    ).toHaveLength(0)
  }, 30_000)
  it('CLOSED unmerged PR becomes abandoned and is eligible only for acknowledged green resume', () => {
    const f = fixture(),
      branch = 'safety/closed'
    git(['push', 'origin', `${f.baseline}:refs/heads/${branch}`], f.controller)
    editState(f, {
      phase: 'BLOCKED',
      incident: {
        tip: f.baseline,
        rollback: { stage: 'create-intent', branch, head: f.baseline, tip: f.baseline },
      },
    })
    f.update({
      prList: [
        {
          number: 3,
          state: 'CLOSED',
          headRefOid: f.baseline,
          headRefName: branch,
          baseRefName: 'main',
          mergeCommit: null,
        },
      ],
    })
    const result = f.invoke('reconcile', ['--ack-journal', ack(f)])
    expect(result.code, result.err).toBe(0)
    expect(f.read().incident.rollback.stage).toBe('abandoned')
    f.update({ ciByHead: { [f.baseline]: { conclusion: 'failure', kind: 'tests' } } })
    expect(f.invoke('resume', ['--ack-journal', ack(f)]).code).toBe(1)
    expect(f.read().phase).toBe('BLOCKED')
    f.update({ ciByHead: {} })
    expect(f.invoke('resume', ['--ack-journal', ack(f)]).code).toBe(0)
  }, 30_000)
})

describe('F8 explicit tool upgrade repin', () => {
  it('stopped watch and exact green idle ARMED journal can repin changed controller bytes', () => {
    const f = fixture(),
      old = f.read().toolDigest
    writeFileSync(f.lib, readFileSync(f.lib, 'utf8') + '\n// reviewed new controller version\n')
    const expected = moduleRun(f, 'console.log(safety.toolDigest())').out.trim()
    expect(expected).not.toBe(old)
    const result = f.invoke('repin', ['--ack-journal', ack(f), '--expect-tool-digest', expected])
    expect(result.code, result.err).toBe(0)
    expect(f.read().toolDigest).toBe(expected)
    expect(f.read().toolRoot).toBe(f.controller)
    expect(f.read().events.at(-1).event).toMatch(/repin/)
  })
  it.each([
    'running-watch',
    'pending',
    'wrong-owner',
    'wrong-digest',
    'wrong-ack',
    'red-main',
    'advanced-tip',
    'BLOCKED',
  ])(
    'repin refuses %s and preserves journal bytes',
    async (kind) => {
      const f = fixture()
      if (kind === 'running-watch') await lease(f)
      if (kind === 'pending') editState(f, { pending: { [f.baseline]: Date.now() } })
      if (kind === 'wrong-owner') f.update({ owner: 'other-owner' })
      if (kind === 'red-main')
        f.update({ ciByHead: { [f.baseline]: { conclusion: 'failure', kind: 'tests' } } })
      if (kind === 'advanced-tip') f.merge('a.txt', '2')
      if (kind === 'BLOCKED') editState(f, { phase: 'BLOCKED' })
      const before = readFileSync(f.state, 'utf8')
      const result = f.invoke('repin', [
        '--ack-journal',
        kind === 'wrong-ack' ? '0'.repeat(64) : ack(f),
        '--expect-tool-digest',
        kind === 'wrong-digest' ? '0'.repeat(64) : f.read().toolDigest,
      ])
      expect(result.code, result.err).toBe(1)
      expect(readFileSync(f.state, 'utf8')).toBe(before)
    },
    30_000
  )
})

describe('R2 completed mutation recovery and quiet locks', () => {
  it.each(['externalInsert', 'wrongRecoveryTree'])(
    'k7 known merged %s is BLOCKED then resumes only current exact green',
    (flag) => {
      const f = fixture()
      f.merge('a.txt', '2')
      f.merge('b.txt', '2')
      f.update({ [flag]: true })
      expect(f.invoke('watch', ['--once']).code).toBe(1)
      expect(f.read().incident.rollback.stage).toBe('merge-intent')
      const result = f.invoke('reconcile', ['--ack-journal', ack(f)])
      expect(result.code, result.err).toBe(0)
      expect(f.read().incident.rollback.stage).toBe('merged')
      expect(f.read().phase).toBe('BLOCKED')
      expectBlockedMessage(
        f,
        result,
        'compensation reconciled but main has advanced; exact current main green required',
        'compensation-reconciled-merged'
      )
      expect(f.events().filter((e) => e.event === 'revert-merged')).toHaveLength(1)
      expect(f.invoke('resume', ['--ack-journal', ack(f)]).code).toBe(0)
      expect(f.read().incident).toBe(null)
      expect(f.events().filter((e) => e.event === 'revert-merged')).toHaveLength(1)
    },
    30000
  )
  it('N3 a resolved incident is archived and a later infrastructure failure opens a new issue', () => {
    const f = fixture()
    f.merge('a.txt', '2')
    f.merge('b.txt', '2')
    expectCompensation(f)
    const original = f.read().incident
    expect(f.invoke('watch', ['--once']).code).toBe(0)
    expect(f.read().incident).toBe(null)
    expect(
      f.read().events.find((e) => e.event === 'recovery-green').resolvedIncident.rollback.mergedSha
    ).toBe(original.rollback.mergedSha)
    git(['fetch', 'origin', 'main'], f.controller)
    git(['reset', '--hard', 'origin/main'], f.controller)
    const head = f.merge('c.txt', '3')
    f.update({ ciByHead: { [head]: { conclusion: 'failure', kind: 'checkout' } } })
    const next = f.invoke('watch', ['--once'])
    expect(next.code, next.err).toBe(1)
    expect(f.read().phase).toBe('BLOCKED')
    expect(f.events().filter((e) => e.event === 'revert-merged')).toHaveLength(1)
    expect(f.read().incident.tip).toBe(head)
    expect(f.read().incident.rollback).toBeUndefined()
    const calls = f.events().filter((e) => e.event === 'gh-call' && e.args[0] === 'issue')
    expect(calls.filter((e) => e.args[1] === 'create')).toHaveLength(2)
    expect(calls.filter((e) => e.args[1] === 'comment')).toHaveLength(0)
    expect(f.invoke('reconcile', ['--ack-journal', ack(f)]).code).toBe(1)
  }, 30000)
  it('k5 a CLOSED PR with a different remote branch head stays unproven', () => {
    const f = fixture(),
      branch = 'safety/foreign-head'
    const other = f.merge('c.txt', '3')
    git(['push', 'origin', `${other}:refs/heads/${branch}`], f.controller)
    editState(f, {
      phase: 'BLOCKED',
      incident: {
        tip: f.baseline,
        rollback: { stage: 'create-intent', branch, head: f.baseline, tip: f.baseline },
      },
    })
    f.update({
      prList: [
        {
          number: 3,
          state: 'CLOSED',
          headRefOid: f.baseline,
          headRefName: branch,
          baseRefName: 'main',
          mergeCommit: null,
        },
      ],
    })
    const before = readFileSync(f.state, 'utf8')
    expect(f.invoke('reconcile', ['--ack-journal', ack(f)]).code).toBe(1)
    expect(readFileSync(f.state, 'utf8')).toBe(before)
  }, 30000)
  it('k10b one hundred normal lock releases leave no abandoned owner or recovery alert', () => {
    const f = fixture()
    const r = moduleRun(
      f,
      `for(let i=0;i<100;i++)safety.acquireLock(${JSON.stringify(f.state + '.lock')})()`
    )
    expect(r.code, r.err).toBe(0)
    expect(existsSync(f.state + '.lock.abandoned.jsonl')).toBe(false)
    expect(f.invoke('watch', ['--once']).code).toBe(0)
    expect(existsSync(join(f.controller, '.tmp/session-coordination.md'))).toBe(false)
  }, 30000)
  it('N5 Vitest module callers cannot consume the live default journal', async () => {
    const { acquireMergeSafety } = await import('../../scripts/lib/main-ci-safety.mjs')
    expect(() => acquireMergeSafety('qw2811569/portfolio-dashboard', null)).toThrow(
      /Vitest.*isolated/
    )
  })
})

describe('R3 terminal foreign compensation head recovery', () => {
  it.each(['CLOSED', 'MERGED'])(
    'N10 foreign %s head has a read-only terminal exit',
    (terminal) => {
      const f = fixture()
      f.merge('a.txt', '2')
      f.merge('b.txt', '2')
      f.update({ premergeOwnerDrift: true })
      expect(f.invoke('watch', ['--once']).code).toBe(1)
      f.update({ premergeOwnerDrift: false, owner: 'witness-owner' })
      const rollback = f.read().incident.rollback
      const branch = rollback.branch,
        head = rollback.head
      const foreign = git(
        [
          '--git-dir',
          f.remote,
          'commit-tree',
          `${head}^{tree}`,
          '-p',
          head,
          '-m',
          'external update branch',
        ],
        f.controller
      )
      git(
        ['--git-dir', f.remote, 'update-ref', `refs/heads/${branch}`, foreign, head],
        f.controller
      )
      const pr = (state) => ({
        number: 3,
        state,
        headRefOid: foreign,
        headRefName: branch,
        baseRefName: 'main',
        mergeCommit: state === 'MERGED' ? { oid: foreign } : null,
      })
      f.update({ prList: [pr('OPEN')] })
      const before = readFileSync(f.state, 'utf8')
      expect(f.invoke('reconcile', ['--ack-journal', ack(f)]).code).toBe(1)
      expect(readFileSync(f.state, 'utf8')).toBe(before)
      f.update({ prList: [pr(terminal)] })
      if (terminal === 'CLOSED') {
        expect(f.invoke('reconcile', ['--ack-journal', ack(f)]).code).toBe(1)
        git(['--git-dir', f.remote, 'update-ref', '-d', `refs/heads/${branch}`], f.controller)
      } else {
        git(['--git-dir', f.remote, 'update-ref', 'refs/heads/main', foreign], f.controller)
      }
      const result = f.invoke('reconcile', ['--ack-journal', ack(f)])
      expect(result.code, result.err).toBe(0)
      expect(f.read().phase).toBe('BLOCKED')
      expect(f.read().incident.rollback.stage).toBe(terminal === 'CLOSED' ? 'abandoned' : 'merged')
      if (terminal === 'MERGED') {
        const event = f.read().events.find((e) => e.event === 'compensation-reconciled-merged')
        expect(event.foreignHead).toBe(true)
        expect(event.exact).toBe(false)
      }
      const tip = git(['--git-dir', f.remote, 'rev-parse', 'main'], f.controller)
      f.update({ ciByHead: { [tip]: { conclusion: 'success' } } })
      expect(f.invoke('resume', ['--ack-journal', ack(f)]).code).toBe(0)
      expect(f.read().incident).toBe(null)
      expect(
        f
          .events()
          .filter((e) => e.event === 'gh-call' && e.args[0] === 'pr' && e.args[1] === 'create')
      ).toHaveLength(1)
      expect(
        f
          .events()
          .filter((e) => e.event === 'gh-call' && e.args[0] === 'pr' && e.args[1] === 'merge')
      ).toHaveLength(0)
    },
    60000
  )
})

function interruptedCompensation() {
  const f = fixture()
  f.merge('a.txt', '2')
  f.merge('b.txt', '2')
  f.update({ premergeOwnerDrift: true })
  expect(f.invoke('watch', ['--once']).code).toBe(1)
  f.update({ premergeOwnerDrift: false, owner: 'witness-owner' })
  const rollback = f.read().incident.rollback
  return { f, rollback, remoteGit: (args) => git(['--git-dir', f.remote, ...args], f.controller) }
}
describe('N12 independent terminal identity boundaries', () => {
  it('fa foreign message-only head with an exact-equivalent squash remains BLOCKED', () => {
    const { f, rollback: r, remoteGit: git } = interruptedCompensation()
    const foreign = git([
      'commit-tree',
      `${r.head}^{tree}`,
      '-p',
      r.head,
      '-m',
      'message-only update',
    ])
    git(['update-ref', `refs/heads/${r.branch}`, foreign, r.head])
    const squash = git([
      'commit-tree',
      r.tree,
      '-p',
      r.tip,
      '-m',
      'external exact-equivalent squash',
    ])
    git(['update-ref', 'refs/heads/main', squash, r.tip])
    f.update({
      prList: [
        {
          number: 3,
          state: 'MERGED',
          headRefOid: foreign,
          headRefName: r.branch,
          baseRefName: 'main',
          mergeCommit: { oid: squash },
        },
      ],
    })
    const result = f.invoke('reconcile', ['--ack-journal', ack(f)])
    expect(result.code, result.err).toBe(0)
    const event = f.read().events.find((e) => e.event === 'compensation-reconciled-merged')
    expect([event.foreignHead, event.treeMatches, event.parent === r.tip]).toEqual([
      true,
      true,
      true,
    ])
    expect(event.exact).toBe(false)
    expect(f.read().phase).toBe('BLOCKED')
    expect(
      f.events().filter((e) => e.event === 'gh-call' && e.args[0] === 'pr' && e.args[1] === 'merge')
    ).toHaveLength(0)
  }, 60000)
  it('cb a CLOSED foreign-head PR whose branch was reset to exact head stays unproven', () => {
    const { f, rollback: r } = interruptedCompensation()
    f.update({
      prList: [
        {
          number: 3,
          state: 'CLOSED',
          headRefOid: 'f'.repeat(40),
          headRefName: r.branch,
          baseRefName: 'main',
          mergeCommit: null,
        },
      ],
    })
    const before = readFileSync(f.state, 'utf8')
    expect(f.invoke('reconcile', ['--ack-journal', ack(f)]).code).toBe(1)
    expect(readFileSync(f.state, 'utf8')).toBe(before)
  }, 60000)
})

it('M29 acknowledged resume writes MAIN_GREEN with the exact independently green main', () => {
  const f = fixture()
  editState(f, { phase: 'BLOCKED' })
  const result = f.invoke('resume', ['--ack-journal', ack(f)])
  expect(result.code, result.err).toBe(0)
  expect(f.read().phase).toBe('ARMED')
  const noticePath = join(f.controller, '.tmp/session-coordination.md')
  expect(existsSync(noticePath)).toBe(true)
  const notice = readFileSync(noticePath, 'utf8')
  expect(notice).toContain('MAIN_GREEN:')
  expect(notice).toContain(f.baseline)
}, 30000)
