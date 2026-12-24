// @ts-check
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fixture as reuseFixture } from '../fixtures/ci-pr-tree-reuse.mjs'

// Each case starts several CLI processes; a loaded runner needs more than the default.
vi.setConfig({ testTimeout: 120_000 })
const roots = [],
  children = []
const BASE = 'b'.repeat(40),
  HEAD = 'a'.repeat(40),
  REPO = 'witness/repo'
afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL')
  // A lock holder that lost its release may still append its receipt while we clean up.
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})
const GH = `#!/usr/bin/env node
import {appendFileSync,chmodSync,readFileSync,writeFileSync} from 'node:fs'
const args=process.argv.slice(2), root=process.env.ENTRY_FIXTURE
appendFileSync(root+'/gh-calls.jsonl',JSON.stringify(args)+'\\n')
const reply=v=>process.stdout.write(JSON.stringify(v))
const base='b'.repeat(40),head='a'.repeat(40)
if(args[0]==='pr'&&args[1]==='merge') {reply({error:'merge must never be sent'});process.exit(91)}
if(args[0]==='pr'&&args[1]==='view') reply({headRefOid:head,baseRefOid:base,baseRefName:'main',headRefName:'fixture',state:'OPEN',mergeable:'MERGEABLE',mergeStateStatus:'CLEAN'})
else if(args[0]==='issue'&&args[1]==='create') process.stdout.write('https://github.com/witness/repo/issues/1')
else if(args[0]==='api') {
 const route=args[1]
 if(route==='user') reply({login:'witness-owner'})
 else if(route==='graphql') reply({data:{repository:{rulesets:{pageInfo:{hasNextPage:false},nodes:[{enforcement:'ACTIVE',rules:{pageInfo:{hasNextPage:false},nodes:[{parameters:{__typename:'RequiredStatusChecksParameters',requiredStatusChecks:[{context:'verify-local',integrationId:15368}]}}]}}]}}}})
 else if(route.includes('/git/ref/heads/main')) {
   // The tool digest is already checked here and no CI evidence has been read yet.
   if(process.env.ENTRY_PIN_FAULT==='revoke') chmodSync(root+'/config/ci-verify-local-steps.json',0)
   if(process.env.ENTRY_PIN_FAULT==='truncate') writeFileSync(root+'/config/ci-verify-local-steps.json','{"steps":[')
   if(process.env.ENTRY_PIN_FAULT==='no steps') writeFileSync(root+'/config/ci-verify-local-steps.json','{}')
   if(process.env.ENTRY_PIN_FAULT==='workflow') chmodSync(root+'/.github/workflows/ci.yml',0)
   reply({object:{sha:process.env.ENTRY_TIP||base}})
 }
 else if(process.env.ENTRY_REUSE) {
   if(process.env.ENTRY_PIN_FAULT==='during CI read'&&route.includes('/jobs?')) writeFileSync(root+'/config/ci-verify-local-steps.json','{"steps":[')
   const url=new URL(route,'https://fixture.invalid/')
   const resource=url.pathname.slice('/repos/witness/repo/'.length)
   const key=resource==='actions/workflows/9/runs'
     ? url.searchParams.get('event')==='push'?'mainRuns':'sourceRuns'
     : resource
   const responses=JSON.parse(readFileSync(process.env.ENTRY_REUSE,'utf8'))
   if(!Object.hasOwn(responses,key)) throw Error('unexpected reuse API '+route)
   if(key==='mainRuns'&&typeof responses.runListStderr==='string') {
     process.stderr.write(responses.runListStderr)
     process.exitCode=1
   } else if(key==='mainRuns'&&typeof responses.rawRunList==='string') process.stdout.write(responses.rawRunList)
   else if(resource.endsWith('/logs')) process.stdout.write(responses[key])
   else reply(responses[key])
 }
 else if(route.endsWith('/actions/workflows/ci.yml')) reply({id:9,path:'.github/workflows/ci.yml',state:'active'})
 else if(route.includes('/actions/workflows/9/runs?')) reply({total_count:1,workflow_runs:[{id:10,run_attempt:1,workflow_id:9,path:'.github/workflows/ci.yml',event:'push',head_branch:'main',head_sha:base,repository:{full_name:'witness/repo'},status:'completed',conclusion:'success'}]})
 else if(route.includes('/actions/runs/10/attempts/1/jobs')) { const m=JSON.parse(readFileSync(root+'/config/ci-verify-local-steps.json')); const seg=n=>({name:n,runner_id:1,status:'completed',conclusion:'success',steps:m.steps.filter(s=>s.jobs.includes(n)).map(s=>({name:s.name,conclusion:'success',started_at:'2026-10-25T00:00:00Z',completed_at:'2026-10-25T00:00:01Z'}))}); reply({total_count:5,jobs:[{name:'detect-paths',status:'completed',conclusion:'success'},seg('verify-static'),seg('verify-tests'),seg('verify-browser'),{name:'verify-local',runner_id:1,status:'completed',conclusion:'success',steps:[{name:'detect-paths and all three verify jobs must be success',conclusion:'success'}]}]}) }
 else if(route.includes('/check-runs')) reply({total_count:1,check_runs:[{id:1,name:'verify-local',status:'completed',conclusion:'success',started_at:'2026-10-25T00:00:00Z',completed_at:'2026-10-25T00:01:00Z',app:{id:15368,slug:'github-actions'}}]})
 else if(route.split('?')[0].endsWith('/status')) reply({total_count:0,state:'success',statuses:[]})
 else throw Error('unexpected hermetic gh route '+route)
} else throw Error('unexpected hermetic gh '+args.join(' '))
`
const GIT = `#!/usr/bin/env node
import {appendFileSync,readFileSync} from 'node:fs'
const args=process.argv.slice(2)
appendFileSync(process.env.ENTRY_FIXTURE+'/git-calls.jsonl',JSON.stringify(args)+'\\n')
if(args.join(' ')==='remote get-url origin') console.log('https://github.com/witness/repo.git')
else if(args[0]==='show') {
 const path=args[1].split(':').slice(1).join(':')
 process.stdout.write(readFileSync(process.env.ENTRY_FIXTURE+'/'+path,'utf8')+(process.env.PROFILE_DRIFT===path?'\\nprofile-drift':''))
}
else if(args[0]==='rev-parse') console.log('b'.repeat(40))
else if(args[0]==='merge-base'||args[0]==='fetch') {}
else if(args[0]==='rev-list') console.log(args.includes('--count')?'0':process.env.ENTRY_TIP||'')
else throw Error('unexpected hermetic git '+args.join(' '))
`
function fixture(repo = REPO, { withYaml = true, longPin = false } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'main-safety-entry-'))
  roots.push(base)
  const root = longPin ? join(base, ...Array(5).fill('pin'.repeat(80))) : base
  mkdirSync(root, { recursive: true })
  cpSync(resolve('scripts'), join(root, 'scripts'), { recursive: true })
  if (withYaml)
    cpSync(resolve('node_modules/yaml'), join(root, 'node_modules/yaml'), { recursive: true })
  if (process.env.PROFILE_ADMISSION_MUTANT) {
    const lib = join(root, 'scripts/lib/main-ci-safety.mjs')
    const source = readFileSync(lib, 'utf8')
    const anchor = 'if (repo === P1_REPO) assertMainProfiles(tip)'
    if (source.split(anchor).length !== 2) throw Error('mutation anchor mismatch')
    writeFileSync(lib, source.replace(anchor, 'void tip'))
  }
  mkdirSync(join(root, '.git'))
  mkdirSync(join(root, 'config'))
  mkdirSync(join(root, '.github/workflows'), { recursive: true })
  for (const file of ['config/ci-verify-local-steps.json', '.github/workflows/ci.yml'])
    cpSync(resolve(file), join(root, file))
  const gh = join(root, 'gh.mjs'),
    git = join(root, 'git.mjs'),
    state = join(root, 'state.json')
  writeFileSync(gh, GH.replaceAll('witness/repo', repo))
  writeFileSync(git, GIT.replaceAll('witness/repo', repo))
  chmodSync(gh, 0o755)
  chmodSync(git, 0o755)
  const env = {
    ...process.env,
    GH_BIN: gh,
    GIT_BIN: git,
    MERGE_SAFETY_STATE: state,
    ENTRY_FIXTURE: root,
    INVOCATION_ID: '1'.repeat(32),
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --no-global-search-paths`.trim(),
  }
  const node = (args) =>
    spawnSync(process.execPath, args, {
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 30_000,
    })
  const run = (script, args = []) => node([join(root, script), ...args])
  const init = run('scripts/main-ci-safety.mjs', [
    'init',
    '--state',
    state,
    '--repo',
    repo,
    '--baseline',
    BASE,
    '--rollback-root',
    join(root, 'reverts'),
  ])
  expect(init.status, init.stderr).toBe(0)
  const manifest = join(root, 'manifest.json')
  writeFileSync(
    manifest,
    JSON.stringify({
      repo,
      batch: 'entry-test',
      members: [
        { pr: 11, head: HEAD, reviewEvidence: join(root, 'a.md') },
        { pr: 12, head: BASE, reviewEvidence: join(root, 'b.md') },
      ],
    })
  )
  return {
    root,
    repo,
    state,
    env,
    node,
    run,
    manifest,
    calls: () =>
      existsSync(join(root, 'gh-calls.jsonl'))
        ? readFileSync(join(root, 'gh-calls.jsonl'), 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map(JSON.parse)
        : [],
  }
}
function invoke(f, entry) {
  if (entry === 'merge-pr') return f.run('scripts/merge-pr.mjs', ['--pr', '1', '--repo', f.repo])
  if (entry === 'merge-queue')
    return f.run('scripts/merge-queue.mjs', ['--pr', '1', '--repo', f.repo])
  return f.run('scripts/merge-batch.mjs', [
    '--manifest',
    f.manifest,
    '--state',
    join(f.root, 'batch.json'),
    '--execute',
  ])
}
describe('three real CLI admission entrypoints in a hermetic tool root', () => {
  it.each(['merge-pr', 'merge-queue', 'merge-batch'])(
    '%s refuses BLOCKED before gh merge',
    (entry) => {
      const f = fixture(),
        state = JSON.parse(readFileSync(f.state, 'utf8'))
      state.phase = 'BLOCKED'
      writeFileSync(f.state, JSON.stringify(state))
      const result = invoke(f, entry)
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain('main safety is paused')
      expect(f.calls().filter((a) => a[0] === 'pr' && a[1] === 'merge')).toEqual([])
      expect(existsSync(join(f.root, 'batch.json'))).toBe(false)
    },
    30_000
  )
  it.each(['merge-pr', 'merge-queue', 'merge-batch'])(
    '%s refuses after SIGKILL of a proven live watch',
    async (entry) => {
      const f = fixture()
      const watcher = spawn(
        process.execPath,
        [join(f.root, 'scripts/main-ci-safety.mjs'), 'watch', '--state', f.state],
        { cwd: f.root, env: f.env, stdio: 'ignore' }
      )
      children.push(watcher)
      for (let i = 0; i < 100 && !existsSync(f.state + '.heartbeat'); i++)
        await new Promise((done) => setTimeout(done, 40))
      expect(existsSync(f.state + '.heartbeat')).toBe(true)
      const lib = join(f.root, 'scripts/lib/main-ci-safety.mjs')
      const live = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import {acquireMergeSafety} from ${JSON.stringify(lib)};acquireMergeSafety(${JSON.stringify(REPO)},${JSON.stringify(f.state)}).release()`,
        ],
        { cwd: f.root, env: f.env, encoding: 'utf8', timeout: 5000 }
      )
      expect(live.status, live.stderr).toBe(0)
      const heartbeat = JSON.parse(readFileSync(f.state + '.heartbeat', 'utf8'))
      process.kill(heartbeat.pid, 'SIGKILL')
      await new Promise((done) => setTimeout(done, 150))
      const result = invoke(f, entry)
      expect(result.status, result.stderr).toBe(entry === 'merge-pr' ? 4 : 1)
      expect(result.stderr).toMatch(/ESRCH|kernel watch lease/)
      expect(f.calls().filter((a) => a[0] === 'pr' && a[1] === 'merge')).toEqual([])
      expect(existsSync(join(f.root, 'batch.json'))).toBe(false)
    },
    30_000
  )
})

describe('CI profile drift refuses every P1 entrypoint', () => {
  it.each(
    ['merge-pr', 'merge-queue', 'merge-batch'].flatMap((entry) => [
      [entry, '.github/workflows/ci.yml'],
      [entry, 'config/ci-verify-local-steps.json'],
    ])
  )(
    '%s refuses changed %s with the unchanged pinned tool',
    async (entry, path) => {
      const f = fixture('qw2811569/portfolio-dashboard')
      const watcher = spawn(
        process.execPath,
        [join(f.root, 'scripts/main-ci-safety.mjs'), 'watch', '--state', f.state],
        { cwd: f.root, env: f.env, stdio: 'ignore' }
      )
      children.push(watcher)
      for (let i = 0; i < 100 && !existsSync(f.state + '.heartbeat'); i++)
        await new Promise((done) => setTimeout(done, 40))
      expect(existsSync(f.state + '.heartbeat')).toBe(true)
      // main's profile changes, while the running tool bytes and journal pin stay unchanged.
      f.env.PROFILE_DRIFT = path
      const result = invoke(f, entry)
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain('main CI profile differs from pinned watch: ' + path)
      expect(f.calls().filter((a) => a[0] === 'pr' && a[1] === 'merge')).toEqual([])
      expect(existsSync(join(f.root, 'batch.json'))).toBe(false)
    },
    30000
  )
})

it.each(['.github/workflows/ci.yml', 'config/ci-verify-local-steps.json'])(
  'repin refuses a new tool profile different from exact main: %s',
  (path) => {
    const f = fixture('qw2811569/portfolio-dashboard')
    f.env.PROFILE_DRIFT = path
    const original = readFileSync(f.state, 'utf8')
    const result = f.run('scripts/main-ci-safety.mjs', [
      'repin',
      '--state',
      f.state,
      '--ack-journal',
      createHash('sha256').update(original).digest('hex'),
      '--expect-tool-digest',
      JSON.parse(original).toolDigest,
    ])
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('main CI profile differs from pinned watch: ' + path)
    expect(readFileSync(f.state, 'utf8')).toBe(original)
  },
  30000
)

function replayMainReuse(f, { proofLog, rawRunList, runListStderr } = {}) {
  const reuse = reuseFixture()
  const responses = join(f.root, 'reuse-api.json')
  writeFileSync(
    responses,
    JSON.stringify({
      ...reuse.responses,
      'actions/jobs/211/logs': proofLog ?? reuse.io.jobLog(REPO, 211),
      'actions/jobs/212/logs': proofLog ?? reuse.io.jobLog(REPO, 212),
      'actions/jobs/213/logs': proofLog ?? reuse.io.jobLog(REPO, 213),
      rawRunList,
      runListStderr,
    })
  )
  f.env.ENTRY_REUSE = responses
  f.env.ENTRY_TIP = HEAD
}

function captureCliError(f, args, fault) {
  const entry = join(f.root, 'scripts/main-ci-safety.mjs')
  const capture = join(f.root, 'capture-safety-error.mjs')
  writeFileSync(
    capture,
    `import fs from 'node:fs'
     import { syncBuiltinESMExports } from 'node:module'
     const fault = ${JSON.stringify(fault ?? null)}
     if (fault) {
       const write = fs.writeFileSync
       fs.writeFileSync = (path, ...args) => {
         if (
           fault === 'release'
             ? typeof path === 'string' && path.endsWith('.release.tmp')
             : typeof path === 'number' && String(args[0]).includes('"phase": "BLOCKED"')
         )
           throw Object.assign(new Error('test ' + fault + ' ENOSPC'), { code: 'ENOSPC' })
         return write(path, ...args)
       }
       syncBuiltinESMExports()
     }
     process.argv = ${JSON.stringify([process.execPath, entry, ...args])}
     try { await import(${JSON.stringify(entry)}) }
     catch (error) {
       console.log(JSON.stringify({ code: error.code, message: error.message, stack: error.stack }))
       throw error
     }`
  )
  const result = f.node([capture])
  expect(result.status, result.stderr).toBe(1)
  return { result, error: JSON.parse(result.stdout) }
}

function ciReads(f) {
  return f.calls().filter(([command, route]) => command === 'api' && /\/actions\//u.test(route))
}

function watchArgs(state) {
  return ['watch', '--state', state, '--lease-held', '--once']
}

describe('unverified main CI reuse diagnostics', () => {
  it('reports the reuse failure in stderr, the incident, and the issue body without reverting', () => {
    const f = fixture(REPO, { withYaml: false })
    replayMainReuse(f)
    expect(existsSync(join(f.root, 'node_modules'))).toBe(false)

    // Start with a tick so the witness covers a dependency disappearing after startup.
    const lib = join(f.root, 'scripts/lib/main-ci-safety.mjs')
    const tick = f.node([
      '--input-type=module',
      '-e',
      `import { tick } from ${JSON.stringify(lib)}; tick(${JSON.stringify(f.state)})`,
    ])
    const reason = "main CI reuse not verified: Cannot find module 'yaml'"
    expect(tick.status, tick.stderr).toBe(1)
    expect(tick.stderr).toContain(reason)
    const state = JSON.parse(readFileSync(f.state, 'utf8'))
    expect(state.phase).toBe('BLOCKED')
    expect(state.baseline).toBe(BASE)
    expect(state.incident.ci).toMatchObject({ state: 'unverified', run: 200, attempt: 1 })
    expect(state.incident.ci.reason).toContain(reason)
    expect(tick.stderr).toContain(state.incident.ci.reason)
    expect(state.incident).not.toHaveProperty('rollback')
    const calls = f.calls()
    expect(calls).toContainEqual(['api', `repos/${REPO}/actions/jobs/211/logs`])
    const issues = calls.filter(([command]) => command === 'issue')
    expect(issues).toHaveLength(1)
    expect(issues[0][issues[0].indexOf('--body') + 1]).toContain(state.incident.ci.reason)
    expect(calls.filter(([command]) => command === 'pr')).toEqual([])
  })

  it.each([
    { label: 'reuse proof with emoji token', proofLog: 'PD32_REUSE_PROOF={"bad":😀}', reuse: true },
    {
      label: 'reuse proof with NUL',
      proofLog: 'PD32_REUSE_PROOF={"bad":\u0000}',
      reuse: true,
      includes: '\\u0000',
    },
    {
      label: 'reuse proof with NUL and lock release ENOSPC',
      proofLog: 'PD32_REUSE_PROOF={"bad":\u0000}',
      reuse: true,
      releaseError: true,
      includes: '\\u0000',
    },
    {
      label: 'run list duplicate NUL key',
      rawRunList: '{"\\u0000":0,"\\u0000":1}',
      includes: '\\u0000',
    },
    {
      label: 'run list isolated surrogate',
      rawRunList: '{"workflow_runs":😀}',
      includes: '\\ud83d',
    },
    {
      label: 'run list larger than the read limit',
      rawRunList: 'x'.repeat(17 * 1024 * 1024),
      includes: 'ENOBUFS',
    },
    {
      label: 'run list stderr with 1,200 characters',
      stderr: () => 'x'.repeat(1200),
      length: 1000,
    },
    {
      label: 'run list stderr with Unicode and controls',
      stderr: () => '正常😀\t\n\u001b\u007f\u0085',
      includes: '正常😀\\u0009\\u000a\\u001b\\u007f\\u0085',
    },
    {
      label: 'run list stderr with an escape ending at the limit',
      stderr: (remaining) => `正常😀${'x'.repeat(remaining - 10)}\u0000tail`,
      includes: '正常😀',
      suffix: '\\u0000',
      length: 1000,
    },
    {
      label: 'run list stderr with an escape crossing the limit',
      stderr: (remaining) => `${'x'.repeat(remaining - 5)}\u0000tail`,
      suffix: 'xxxxx',
      length: 995,
    },
  ])('uses one bounded diagnostic at every output: $label', (testCase) => {
    const f = fixture()
    const stderrPrefix = `${f.env.GH_BIN} api failed (1): `
    replayMainReuse(f, {
      proofLog: testCase.proofLog,
      rawRunList: testCase.rawRunList,
      runListStderr: testCase.stderr?.(1000 - stderrPrefix.length),
    })

    const { result, error } = captureCliError(
      f,
      watchArgs(f.state),
      testCase.releaseError && 'release'
    )
    const state = JSON.parse(readFileSync(f.state, 'utf8'))
    expect(state.phase, result.stderr).toBe('BLOCKED')
    expect(state.baseline).toBe(BASE)
    expect(state.incident.ci).toMatchObject(
      testCase.reuse ? { state: 'unverified', run: 200, attempt: 1 } : { state: 'unverified' }
    )
    expect(state.incident).not.toHaveProperty('rollback')
    expect(state.incident.blockedNotification, state.incident.blockedNotificationError).toBe('sent')
    const reason = state.incident.ci.reason
    expect(error.message.split('\n').at(-1)).toBe(reason)
    // CI evidence leaves as the bounded diagnostic itself, not as the error behind it.
    expect(error).not.toHaveProperty('code')
    const message = `Error: ${error.message}`
    expect(result.stderr).toContain(`${message}\n`)
    expect(state.events.findLast((event) => event.event === 'blocked').reason).toBe(message)
    expect(JSON.parse(readFileSync(`${f.state}.alert.json`, 'utf8')).reason).toBe(message)
    expect(reason.length).toBeLessThanOrEqual(1000)
    expect(reason).not.toMatch(/[\p{Cc}\p{Cs}]/u)
    if (testCase.reuse) expect(reason).toMatch(/^main CI reuse not verified: .+/u)
    if (testCase.stderr) expect(reason.startsWith(stderrPrefix)).toBe(true)
    if (testCase.includes) expect(reason).toContain(testCase.includes)
    if (testCase.suffix) expect(reason.endsWith(testCase.suffix)).toBe(true)
    if (testCase.length) expect(reason.length).toBe(testCase.length)
    const calls = f.calls()
    if (testCase.reuse) expect(calls).toContainEqual(['api', `repos/${REPO}/actions/jobs/211/logs`])
    const issues = calls.filter(([command]) => command === 'issue')
    expect(issues).toHaveLength(1)
    expect(issues[0][issues[0].indexOf('--body') + 1]).toBe(
      `Automatic compensation is BLOCKED.\n\n${message}`
    )
    expect(calls.filter(([command]) => command === 'pr')).toEqual([])
    if (testCase.releaseError) {
      expect(result.stderr).toMatch(/lock release failed[\s\S]*ENOSPC/u)
      const again = f.run('scripts/main-ci-safety.mjs', ['watch', '--state', f.state, '--once'])
      expect(again.status, again.stderr).toBe(0)
      expect(f.calls()).toEqual(calls)
    }
  })

  it.each([
    {
      label: 'an answer over the read limit',
      rawRunList: 'x'.repeat(17 * 1024 * 1024),
      includes: 'ENOBUFS',
    },
    { label: '1,200 characters on stderr', stderr: 'x'.repeat(1200), length: 1000 },
  ])('a VERIFYING read of GitHub keeps the same bounded diagnostic: $label', (testCase) => {
    const f = fixture()
    replayMainReuse(f, { rawRunList: testCase.rawRunList, runListStderr: testCase.stderr })
    const failedCi = { state: 'failure', reason: 'main CI failure' }
    const rollback = { stage: 'merged', mergedSha: HEAD }
    writeFileSync(
      f.state,
      JSON.stringify({
        ...JSON.parse(readFileSync(f.state, 'utf8')),
        phase: 'VERIFYING',
        pending: { [HEAD]: Date.now() },
        incident: { tip: BASE, baseline: BASE, ci: failedCi, rollback },
      })
    )

    const { result, error } = captureCliError(f, watchArgs(f.state))
    const state = JSON.parse(readFileSync(f.state, 'utf8'))
    expect(state).toMatchObject({ phase: 'BLOCKED', baseline: BASE })
    expect(state.incident).toMatchObject({ failedCi, rollback })
    const { reason } = state.incident.ci
    expect(state.incident.ci).toEqual({ state: 'unverified', reason })
    // The error that leaves the process is the bounded reason itself, not the read error behind it.
    expect(error.message).toBe(reason)
    expect(error).not.toHaveProperty('code')
    expect(result.stderr).toContain(`Error: ${reason}\n`)
    expect(reason.startsWith(`${f.env.GH_BIN} api failed (`)).toBe(true)
    expect(reason.length).toBeLessThanOrEqual(1000)
    if (testCase.includes) expect(reason).toContain(testCase.includes)
    if (testCase.length) expect(reason.length).toBe(testCase.length)
    expect(f.calls().filter(([command]) => command === 'issue')).toHaveLength(1)
    expect(f.calls().filter(([command]) => command === 'pr')).toEqual([])
  })
})

describe('non-CI errors retain their original CLI diagnostics', () => {
  it.each([
    ['unknown argument', 'ERR_PARSE_ARGS_UNKNOWN_OPTION'],
    ['status missing journal', 'ENOENT'],
    ['watch missing journal', 'ENOENT'],
    ['release ENOSPC', 'ENOSPC'],
  ])('%s does not publish a CI block', (scenario, code) => {
    const f = fixture()
    const before = readFileSync(f.state, 'utf8')
    const missing = join(f.root, 'absent.json')
    const args =
      scenario === 'unknown argument'
        ? ['status', '--state', f.state, '--bad-option']
        : scenario === 'status missing journal'
          ? ['status', '--state', missing]
          : watchArgs(scenario === 'watch missing journal' ? missing : f.state)
    const { result, error } = captureCliError(f, args, scenario === 'release ENOSPC' && 'release')
    expect(error.code).toBe(code)
    expect(result.stderr).toContain(error.message)
    if (code === 'ENOENT') expect(error.stack).toContain('readFileSync')
    if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') expect(error.stack).toContain('parseArgs')
    expect(readFileSync(f.state, 'utf8')).toBe(before)
    expect(f.calls().filter(([command]) => command === 'issue' || command === 'pr')).toEqual([])
  })

  // The block is still published. Only the copies outside the process are bounded.
  function expectOriginalError(f, { result, error }, code) {
    expect(error.code).toBe(code)
    expect(result.stderr).toContain(error.message)
    if (code) expect(result.stderr).toContain(`code: '${code}'`)
    const state = JSON.parse(readFileSync(f.state, 'utf8'))
    expect(state.phase).toBe('BLOCKED')
    expect(state.incident.ci.state).toBe('unverified')
    const reason = state.incident.ci.reason
    expect(reason.length).toBeLessThanOrEqual(1000)
    expect(error.message.startsWith(reason)).toBe(true)
    const issues = f.calls().filter(([command]) => command === 'issue')
    expect(issues).toHaveLength(1)
    expect(issues[0].at(-1)).toBe(`Automatic compensation is BLOCKED.\n\nError: ${reason}`)
    expect(f.calls().filter(([command]) => command === 'pr')).toEqual([])
    return { error, reason }
  }

  it.runIf(process.getuid?.() !== 0)(
    'a pin file that becomes unreadable after the journal loads stays an EACCES error',
    () => {
      const f = fixture(REPO, { longPin: true })
      const pin = join(f.root, 'config/ci-verify-local-steps.json')
      chmodSync(pin, 0)
      const reads = ciReads(f).length
      const captured = captureCliError(f, watchArgs(f.state))
      const { error, reason } = expectOriginalError(f, captured, 'EACCES')
      expect(error.message).toBe(`EACCES: permission denied, open '${pin}'`)
      expect(error.message.length).toBeGreaterThan(1000)
      expect(reason.length).toBe(1000)
      expect(error.stack).toContain('toolDigest')
      expect(ciReads(f)).toHaveLength(reads)
    }
  )

  it.each([
    ...(process.getuid?.() === 0
      ? []
      : [['revoke', 'EACCES', /^EACCES: permission denied, open /u]]),
    ['truncate', undefined, /^config\/ci-verify-local-steps\.json：回應不是嚴格 JSON/u],
    ['no steps', undefined, /^Cannot read properties of undefined/u],
    ...(process.getuid?.() === 0 ? [] : [['workflow', 'EACCES', /\/ci\.yml'$/u]]),
  ])('a pinned profile that breaks after the tool digest stays a local error: %s', (...row) => {
    const [pinFault, code, message] = row
    const f = fixture()
    replayMainReuse(f)
    f.env.ENTRY_PIN_FAULT = pinFault
    const reads = ciReads(f).length
    const captured = captureCliError(f, watchArgs(f.state))
    const { error } = expectOriginalError(f, captured, code)
    expect(error.message).toMatch(message)
    expect(error.stack).toContain('pinnedProfiles')
    expect(ciReads(f)).toHaveLength(reads)
  })

  it('the CI verdict uses the profiles read before GitHub answered', () => {
    const f = fixture()
    replayMainReuse(f)
    const responses = JSON.parse(readFileSync(f.env.ENTRY_REUSE, 'utf8'))
    const [run] = responses.mainRuns.workflow_runs
    run.conclusion = 'failure'
    const { jobs } = responses[`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`]
    const heavy = jobs.find((job) => job.name === 'verify-static')
    const gate = jobs.find((job) => job.name === 'verify-local')
    Object.assign(heavy, { conclusion: 'failure', runner_id: 1 })
    Object.assign(gate, { conclusion: 'failure', runner_id: 1 })
    // A failed infrastructure step: the verdict needs the profile and is unverified.
    heavy.steps.find((step) => step.name === 'Checkout').conclusion = 'failure'
    writeFileSync(f.env.ENTRY_REUSE, JSON.stringify(responses))
    f.env.ENTRY_PIN_FAULT = 'during CI read'
    const { error } = captureCliError(f, watchArgs(f.state))
    expect(() =>
      JSON.parse(readFileSync(join(f.root, 'config/ci-verify-local-steps.json'), 'utf8'))
    ).toThrow()
    const reason = 'main CI failure'
    expect(error.message.split('\n').at(-1)).toBe(reason)
    expect(JSON.parse(readFileSync(f.state, 'utf8')).incident.ci).toEqual({
      state: 'unverified',
      run: run.id,
      attempt: run.run_attempt,
      reason,
    })
  })

  it('a git binary that cannot start keeps its spawn code', () => {
    const f = fixture()
    f.env.GIT_BIN = join(f.root, 'absent-git')
    const captured = captureCliError(f, watchArgs(f.state))
    const { error } = expectOriginalError(f, captured, 'ENOENT')
    expect(error.message).toContain(`spawnSync ${f.env.GIT_BIN} ENOENT`)
  })

  it.each(process.getuid?.() === 0 ? ['CI evidence'] : ['EACCES', 'CI evidence'])(
    'a block that cannot be recorded does not hide the original failure: %s',
    (failure) => {
      const f = fixture()
      const local = failure === 'EACCES'
      if (local) chmodSync(join(f.root, 'config/ci-verify-local-steps.json'), 0)
      else replayMainReuse(f, { proofLog: 'PD32_REUSE_PROOF={}' })
      const { result, error } = captureCliError(f, watchArgs(f.state), 'journal')
      expect(error.code).toBe(local ? 'EACCES' : undefined)
      expect(error.message).toContain(local ? 'permission denied' : 'main CI reuse not verified: ')
      expect(result.stderr).toContain(error.message)
      expect(result.stderr).toMatch(/block publication failed: [\s\S]*journal ENOSPC/u)
      expect(JSON.parse(readFileSync(f.state, 'utf8'))).toMatchObject({
        phase: 'ARMED',
        baseline: BASE,
      })
      expect(existsSync(`${f.state}.heartbeat`)).toBe(false)
      expect(f.calls().filter(([command]) => command === 'issue')).toEqual([])
    }
  )

  it('preserves the complete missing-yaml error for a long pin root at startup', () => {
    const f = fixture(REPO, { withYaml: false, longPin: true })
    const before = readFileSync(f.state, 'utf8')
    const calls = f.calls()
    const { result, error } = captureCliError(f, watchArgs(f.state))
    const verifier = join(f.root, 'scripts/ci-reuse-pr-verification.mjs')
    expect(error.code).toBe('MODULE_NOT_FOUND')
    expect(error.message).toBe(`Cannot find module 'yaml'\nRequire stack:\n- ${verifier}`)
    expect(error.message.length).toBeGreaterThan(1000)
    expect(error.stack).toContain('_resolveFilename')
    expect(result.stderr).toContain(`pin root ${f.root}`)
    expect(result.stderr).toContain(error.message)
    expect(result.stderr).toContain("code: 'MODULE_NOT_FOUND'")
    expect(readFileSync(f.state, 'utf8')).toBe(before)
    expect(f.calls()).toEqual(calls)
  })
})

describe('lock receipts and journal phases', () => {
  const receiptPath = (f) => `${f.state}.lock.abandoned.jsonl`
  const owner = { at: '2026-11-22T00:00:00.000Z', nonce: 'receipt-owner', parentPid: 4242 }
  const read = (f) => JSON.parse(readFileSync(f.state, 'utf8'))
  const watch = (f) => f.run('scripts/main-ci-safety.mjs', watchArgs(f.state))
  const notifications = (f) => f.calls().filter(([command]) => command === 'issue')
  const evidence = (f) => ({
    journal: readFileSync(f.state, 'utf8'),
    alert: readFileSync(`${f.state}.alert.json`, 'utf8'),
    alertLog: readFileSync(join(f.root, '.tmp/main-ci-safety-alerts.jsonl'), 'utf8'),
    coordination: readFileSync(join(f.root, '.tmp/session-coordination.md'), 'utf8'),
    gh: readFileSync(join(f.root, 'gh-calls.jsonl'), 'utf8'),
    git: readFileSync(join(f.root, 'git-calls.jsonl'), 'utf8'),
  })
  function blockOnMainCi() {
    const f = fixture()
    replayMainReuse(f, { proofLog: 'PD32_REUSE_PROOF={}' })
    const first = watch(f)
    expect(first.status, first.stderr).toBe(1)
    expect(read(f).phase).toBe('BLOCKED')
    expect(read(f).incident.ci.reason).toMatch(/^main CI reuse not verified: /u)
    expect(notifications(f)).toHaveLength(1)
    return f
  }

  it.each([
    ['malformed', (f) => writeFileSync(receiptPath(f), `${JSON.stringify(owner)}\nnot json\n`)],
    ['truncated', (f) => writeFileSync(receiptPath(f), JSON.stringify(owner).slice(0, -5))],
    ['null', (f) => writeFileSync(receiptPath(f), 'null\n')],
    ['unreadable', (f) => mkdirSync(receiptPath(f))],
    ['a valid new owner', (f) => writeFileSync(receiptPath(f), `${JSON.stringify(owner)}\n`)],
  ])('two BLOCKED ticks keep the reason and stay silent: %s receipt', (_case, writeReceipt) => {
    const f = blockOnMainCi()
    const { reason } = read(f).incident.ci
    writeReceipt(f)
    const reads = ciReads(f).length
    const before = evidence(f)
    for (const attempt of [1, 2]) {
      const result = watch(f)
      // Report the published damage before the exit code.
      expect(read(f).incident.ci.reason, `tick ${attempt}`).toBe(reason)
      expect(notifications(f), `tick ${attempt}`).toHaveLength(1)
      expect(ciReads(f), `tick ${attempt}`).toHaveLength(reads)
      expect(evidence(f), `tick ${attempt}`).toEqual(before)
      expect(result.status, result.stderr).toBe(0)
      expect(result.stderr).toBe('')
      expect(JSON.parse(result.stdout)).toMatchObject({ phase: 'BLOCKED', baseline: BASE })
    }
  })

  it('a BLOCKED tick that cannot release its lock changes nothing, nor does the next one', () => {
    const f = blockOnMainCi()
    writeFileSync(receiptPath(f), 'not json\n')
    const before = evidence(f)
    const { error } = captureCliError(f, watchArgs(f.state), 'release')
    expect(error.code).toBe('ENOSPC')
    expect(evidence(f)).toEqual(before)
    const result = watch(f)
    expect(evidence(f)).toEqual(before)
    expect(result.status, result.stderr).toBe(0)
  })

  it('a receipt left while BLOCKED is journaled by the first tick after resume', () => {
    const f = blockOnMainCi()
    writeFileSync(receiptPath(f), `${JSON.stringify(owner)}\n`)
    expect(watch(f).status).toBe(0)
    delete f.env.ENTRY_REUSE
    delete f.env.ENTRY_TIP
    const journal = readFileSync(f.state, 'utf8')
    const resumed = f.run('scripts/main-ci-safety.mjs', [
      'resume',
      '--state',
      f.state,
      '--ack-journal',
      createHash('sha256').update(journal).digest('hex'),
    ])
    expect(resumed.status, resumed.stderr).toBe(0)
    expect(read(f).events.filter((event) => event.event === 'lock-owner-exited')).toEqual([])
    for (let i = 0; i < 2; i += 1) {
      const result = watch(f)
      expect(result.status, result.stderr).toBe(0)
      expect(read(f).phase).toBe('ARMED')
    }
    const exits = read(f).events.filter((event) => event.event === 'lock-owner-exited')
    expect(exits.map((event) => event.owner)).toEqual([owner])
    expect(notifications(f)).toHaveLength(1)
  })

  it.each(['ARMED', 'PAUSED', 'VERIFYING'])(
    'a malformed receipt still blocks a %s journal, exactly once',
    (phase) => {
      const f = fixture()
      const failedCi = { state: 'failure', reason: 'main CI failure' }
      const state = { ...read(f), phase }
      if (phase !== 'ARMED')
        state.incident = {
          tip: HEAD,
          baseline: BASE,
          ci: failedCi,
          rollback: { stage: 'merged', mergedSha: HEAD },
        }
      writeFileSync(f.state, JSON.stringify(state))
      writeFileSync(receiptPath(f), 'not json\n')
      const reads = ciReads(f).length
      const { result, error } = captureCliError(f, watchArgs(f.state))
      const blocked = read(f)
      expect(blocked.phase).toBe('BLOCKED')
      expect(blocked.incident.ci).toEqual({ state: 'unverified', reason: error.message })
      expect(error.stack).toContain('recoveredLock')
      expect(result.stderr).toContain(error.message)
      if (phase === 'ARMED') expect(blocked.incident).not.toHaveProperty('failedCi')
      else {
        expect(blocked.incident.failedCi).toEqual(failedCi)
        expect(blocked.incident.rollback).toEqual(state.incident.rollback)
      }
      expect(notifications(f)).toHaveLength(1)
      const before = evidence(f)
      for (let i = 0; i < 2; i += 1) {
        const again = watch(f)
        expect(evidence(f)).toEqual(before)
        expect(again.status, again.stderr).toBe(0)
      }
      expect(ciReads(f)).toHaveLength(reads)
    }
  )
})

describe('missing runtime dependency in the pinned tool root', () => {
  it.each(['watch', 'repin'])(
    '%s reports missing yaml before reading GitHub or updating state',
    (mode) => {
      const f = fixture(REPO, { withYaml: false })
      const before = readFileSync(f.state, 'utf8')
      const calls = f.calls()
      const args =
        mode === 'watch'
          ? ['--once']
          : [
              '--ack-journal',
              createHash('sha256').update(before).digest('hex'),
              '--expect-tool-digest',
              JSON.parse(before).toolDigest,
            ]
      const result = f.run('scripts/main-ci-safety.mjs', [mode, '--state', f.state, ...args])
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain("Cannot find module 'yaml'")
      expect(result.stderr).toContain(`pin root ${f.root}`)
      expect(f.calls()).toEqual(calls)
      expect(readFileSync(f.state, 'utf8')).toBe(before)
      expect(existsSync(f.state + '.heartbeat')).toBe(false)
    }
  )
})
