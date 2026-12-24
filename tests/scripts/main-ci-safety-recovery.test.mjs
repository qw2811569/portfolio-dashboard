// @ts-check
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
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
import { spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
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
          if(id===(kind==='static-timeout'?'static':kind)) conclusion='failure'
          if(kind==='final-only'&&id==='tests') conclusion='skipped'
          if(['checkout','detect-guard'].includes(kind)&&['static','tests','build'].includes(id)) conclusion='skipped'
          if(kind==='tests'&&id==='build') conclusion='skipped'
          if(kind==='static-timeout'&&id==='static') seconds=budget*60-60
        }
        const step={name,conclusion,started_at:'2026-10-25T00:00:00Z',completed_at:new Date(Date.parse('2026-10-25T00:00:00Z')+seconds*1000).toISOString()}
        if(kind==='missing-time'&&id==='tests') {step.conclusion='failure';delete step.started_at}
        return step
      })
      const segFailed = failed && (
        ['checkout','detect-guard'].includes(kind) ||
        (kind==='static-timeout' && seg==='verify-static') ||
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
  log({event:'notification',main:main()}); if(f.notificationFailure) {process.stderr.write('synthetic notification outage');process.exit(1)}; process.stdout.write('https://github.com/witness/repo/issues/1')
} else if(args[0]==='pr' && args[1]==='create') {
  f.branch=args[args.indexOf('--head')+1]; f.head=git(['rev-parse','refs/heads/'+f.branch]); save()
  log({event:'revert-pr-created',head:f.head}); process.stdout.write('https://github.com/witness/repo/pull/3')
} else if(args[0]==='pr' && args[1]==='list') {
  json(f.prList||(f.branch?[{number:3,state:f.merged?'MERGED':'OPEN',headRefOid:f.head,headRefName:f.branch,baseRefName:'main',mergeCommit:f.merged?{oid:f.merged}:null}]:[]))
} else if(args[0]==='pr' && args[1]==='view') {
  if(f.premergeOwnerDrift&&args[args.indexOf('--json')+1]!=='state,mergeCommit') {f.owner='other-owner';save()}
  if(args[args.indexOf('--json')+1]==='state,mergeCommit') json({state:f.merged?'MERGED':'OPEN',mergeCommit:f.merged?{oid:f.merged}:null})
  else json({state:'OPEN',headRefOid:f.head,baseRefName:'main',headRefName:f.branch})
} else if(args[0]==='pr' && args[1]==='merge') {
  if(args[args.indexOf('--match-head-commit')+1]!==f.head) throw Error('wrong exact revert head')
  const before=main(), tree=git(['rev-parse',f.head+'^{tree}'])
  const r=spawnSync('git',['--git-dir',f.remote,'commit-tree',tree,'-p',before,'-m','squash compensating PR'],{encoding:'utf8',env:{...process.env,GIT_AUTHOR_NAME:'Witness',GIT_AUTHOR_EMAIL:'witness@example.invalid',GIT_COMMITTER_NAME:'Witness',GIT_COMMITTER_EMAIL:'witness@example.invalid'}})
  if(r.status!==0) throw Error(r.stderr)
  f.merged=r.stdout.trim(); git(['update-ref','refs/heads/main',f.merged,before]); f.commits[f.merged]=true; save()
  log({event:'revert-merged',before,head:f.merged})
  if(f.lostMergeResponse) process.exit(1)
} else if(args[0]==='run'&&args[1]==='cancel') {log({event:'cancel-run'})}
else throw Error('unexpected gh '+args.join(' '))
`

function editState(f, patch) {
  const state = f.read()
  Object.assign(state, patch)
  writeFileSync(f.state, JSON.stringify(state))
}
function ack(f) {
  return createHash('sha256').update(readFileSync(f.state)).digest('hex')
}
function intent(f, stage, branch) {
  editState(f, {
    phase: 'PAUSED',
    incident: {
      tip: f.baseline,
      baseline: f.baseline,
      ci: { state: 'failure' },
      rollback: { stage, branch, head: f.baseline, tip: f.baseline },
    },
  })
}
function noCompensationMutation(f) {
  expect(
    f
      .events()
      .filter(
        (e) =>
          e.event === 'gh-call' && e.args[0] === 'pr' && ['create', 'merge'].includes(e.args[1])
      )
  ).toHaveLength(0)
}
function fixture({ hosted = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'main-safety-witness-'))
  roots.push(root)
  const remote = join(root, 'origin.git'),
    controller = join(root, 'controller')
  git(['init', '--bare', remote], root)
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
    adapter = join(root, 'git.mjs'),
    data = join(root, 'fixture.json'),
    log = join(root, 'events.jsonl')
  writeFileSync(fake, PLATFORM)
  chmodSync(fake, 0o755)
  writeFileSync(
    adapter,
    `#!/usr/bin/env node\nimport {spawnSync} from 'node:child_process'\nconst args=process.argv.slice(2)\nif(args.join(' ')==='remote get-url origin') console.log('https://github.com/witness/repo.git')\nelse {const r=spawnSync('git',args,{stdio:'inherit'});process.exit(r.status??1)}\n`
  )
  chmodSync(adapter, 0o755)
  writeFileSync(data, JSON.stringify({ remote, log, commits: {}, stepProfiles, runnerLabels }))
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

describe.each([false, true])('R5 recovery exits and notification fallback hosted=%s', (hosted) => {
  it('push-intent can be abandoned after an independently repaired main advances', () => {
    const f = fixture({ hosted })
    const tip = f.merge('c.txt', '3')
    intent(f, 'push-intent', 'safety/no-create')
    const result = f.invoke('reconcile', ['--ack-journal', ack(f)])
    expect(result.code, result.err).toBe(0)
    expect(f.read().phase).toBe('BLOCKED')
    expect(f.read().incident.rollback.stage).toBe('abandoned')
    noCompensationMutation(f)
    expect(f.events().some((e) => e.event === 'notification')).toBe(true)
    expect(f.invoke('resume', ['--ack-journal', ack(f)]).code).toBe(0)
    expect(f.read().baseline).toBe(tip)
  }, 30000)
  it('OPEN create remains unproven until CLOSED, even after main advances', () => {
    const f = fixture({ hosted }),
      branch = 'safety/open-cancel'
    git(['push', 'origin', `${f.baseline}:refs/heads/${branch}`], f.controller)
    const tip = f.merge('c.txt', '3')
    intent(f, 'create-intent', branch)
    const pr = {
      number: 3,
      state: 'OPEN',
      headRefOid: f.baseline,
      headRefName: branch,
      baseRefName: 'main',
      mergeCommit: null,
    }
    f.update({ prList: [pr] })
    const before = readFileSync(f.state, 'utf8')
    expect(f.invoke('reconcile', ['--ack-journal', ack(f)]).code).toBe(1)
    expect(readFileSync(f.state, 'utf8')).toBe(before)
    f.update({ prList: [{ ...pr, state: 'CLOSED' }] })
    expect(f.invoke('reconcile', ['--ack-journal', ack(f)]).code).toBe(0)
    expect(f.read().incident.rollback.stage).toBe('abandoned')
    noCompensationMutation(f)
    expect(f.invoke('resume', ['--ack-journal', ack(f)]).code).toBe(0)
    expect(f.read().baseline).toBe(tip)
  }, 30000)
  it('cancelled exact create branch with no PR is reconcilable without resending', () => {
    const f = fixture({ hosted }),
      branch = 'safety/deleted-create'
    git(['push', 'origin', `${f.baseline}:refs/heads/${branch}`], f.controller)
    intent(f, 'create-intent', branch)
    f.update({ prList: [] })
    expect(f.invoke('reconcile', ['--ack-journal', ack(f)]).code).toBe(1)
    git(['push', 'origin', `--delete`, branch], f.controller)
    expect(f.invoke('reconcile', ['--ack-journal', ack(f)]).code).toBe(0)
    expect(f.read().incident.rollback.stage).toBe('abandoned')
    noCompensationMutation(f)
  }, 30000)
  it('deleting a merge-intent branch never proves that an in-flight merge was cancelled', () => {
    const f = fixture({ hosted })
    intent(f, 'merge-intent', 'safety/unknown-merge')
    f.update({ prList: [] })
    const before = readFileSync(f.state, 'utf8')
    expect(f.invoke('reconcile', ['--ack-journal', ack(f)]).code).toBe(1)
    expect(readFileSync(f.state, 'utf8')).toBe(before)
    noCompensationMutation(f)
  }, 30000)
  it('failed main-red issue creation still compensates and writes accurate local fallback', () => {
    const f = fixture({ hosted })
    f.merge('a.txt', '2')
    f.merge('b.txt', '2')
    f.update({ notificationFailure: true })
    expectCompensation(f)
    expect(f.read().incident.notification).toBe('unconfirmed')
    const alerts = readFileSync(join(f.controller, '.tmp/main-ci-safety-alerts.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse)
    expect(alerts.some((a) => a.phase === 'NOTIFICATION_UNCONFIRMED')).toBe(true)
    expect(readFileSync(join(f.controller, '.tmp/session-coordination.md'), 'utf8')).toContain(
      'NOTIFICATION_UNCONFIRMED'
    )
    expect(f.events().filter((e) => e.event === 'revert-merged')).toHaveLength(1)
    expect(f.invoke('watch', ['--once']).code).toBe(0)
    expect(f.read().phase).toBe('ARMED')
  }, 30000)
})
