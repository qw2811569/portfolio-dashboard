// @ts-check
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { LaneStore, laneHash } from '../../scripts/lib/global-path-lane.mjs'
import { legacyMergeToolsRoot } from './helpers/legacy-merge-tools.mjs'
const legacyRoot = legacyMergeToolsRoot()
afterAll(() => rmSync(legacyRoot, { recursive: true, force: true }))
const ROOT = process.cwd(),
  A = 'a'.repeat(40),
  B = 'b'.repeat(40),
  M = 'd'.repeat(40),
  H = 'c'.repeat(40)
const roots = []
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'batch-cli-'))
  roots.push(dir)
  const bin = join(dir, 'fake'),
    data = join(dir, 'server.json'),
    state = join(dir, 'state.json'),
    manifest = join(dir, 'manifest.json')
  const source = `#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path')
const data=process.env.BATCH_FAKE_DATA,root=process.env.BATCH_FAKE_ROOT
const s=JSON.parse(fs.readFileSync(data)),args=process.argv.slice(2)
const A='a'.repeat(40),B='b'.repeat(40),M='d'.repeat(40),H='c'.repeat(40),T='e'.repeat(40),J='9'.repeat(40)
const out=(v)=>process.stdout.write(typeof v==='string'?v:JSON.stringify(v))
const save=()=>fs.writeFileSync(data,JSON.stringify(s))
s.calls.push(args);save()
if(args[0]==='remote')out('https://github.com/qw2811569/portfolio-dashboard.git')
else if(args[0]==='fetch'){if(args[2]?.includes('/pull/'))s.fetched=args[2].includes('/11/')?A:B;save()}
else if(args[0]==='show')out(fs.readFileSync(path.join(root,args[1].split(':').slice(1).join(':')),'utf8'))
else if(args[0]==='ls-remote')out((args[2]==='refs/heads/main'?(s.merged?(s.mainAfter||J):M):H)+'\\t'+args[2])
else if(args[0]==='rev-parse'){
 const ref=args.at(-1);out(ref==='FETCH_HEAD'?s.fetched:ref==='--abbrev-ref'?'batch/fixture':args.includes('--abbrev-ref')?'batch/fixture':ref==='origin/main'?(s.merged?(s.mainAfter||J):M):ref.includes('^{tree}')?(s.treeBad?A:T):ref===J+'^'?M:ref==='--short'?'1234567':H)
}
else if(args[0]==='worktree'){fs.mkdirSync(args.at(-2),{recursive:true})}
else if(args[0]==='diff'){
 const paths=s.paths||['src/a.js','src/b.js']; const quote=p=>[...Buffer.from(p)].some(b=>b>127)?'"'+[...Buffer.from(p)].map(b=>b<128?String.fromCharCode(b):String.fromCharCode(92)+b.toString(8)).join('')+'"':p
 out(args.includes('--binary')?'binary-patch':args.includes('-z')?paths.join(String.fromCharCode(0))+String.fromCharCode(0):paths.map(quote).join(String.fromCharCode(10)))
}
else if(args[0]==='merge-base'&&args[1]==='--is-ancestor')process.exit(args[2]===args[3]||s.ancestors?.includes(args[2]+':'+args[3])?0:1)
else if(args[0]==='push'||(args[0]==='-c'&&args.includes('merge'))){}
else if(args[0]==='api'){
 if(args[1]==='graphql')out({data:{repository:{rulesets:{pageInfo:{hasNextPage:false},nodes:[{enforcement:'ACTIVE',rules:{pageInfo:{hasNextPage:false},nodes:[{parameters:{__typename:'RequiredStatusChecksParameters',requiredStatusChecks:[{context:'verify-local',integrationId:15368}]}}]}}]}}}})
 else if(args[1].includes('check-runs'))out({total_count:2,check_runs:['verify-local','pr-scope'].map((name,i)=>({id:i+1,name,status:args[1].includes(H)&&s.runStatus?s.runStatus:'completed',conclusion:args[1].includes(H)&&s.runStatus?null:(args[1].includes(H)?s.conclusion:'success'),started_at:'2026-10-13T00:00:00Z',completed_at:args[1].includes(H)&&s.runStatus?null:'2026-10-13T00:01:00Z',app:{id:15368}}))})
 else if(args[1].includes('/status?'))out({statuses:[],total_count:0})
 else if(args[1].includes('/comments'))out([s.notes.map(body=>({body}))])
 else process.exit(88)
}
else if(args[0]==='pr'){
 const n=Number(args[2])
 if(args[1]==='list')out(s.created?[{number:42}]:[])
 else if(args[1]==='create'){s.created=true;s.body=fs.readFileSync(args[args.indexOf('--body-file')+1],'utf8');save();out('https://github.com/qw2811569/portfolio-dashboard/pull/42')}
 else if(args[1]==='view'){
 let mergeStateStatus='CLEAN';if(args.includes('headRefOid,mergeStateStatus')&&s.mergeStates?.length){mergeStateStatus=s.mergeStates.shift();save()}
 out({number:n,headRefOid:n===11?A:n===12?B:H,baseRefName:'main',state:n===42?(s.merged?'MERGED':'OPEN'):s.closed.includes(n)?'CLOSED':'OPEN',body:n===42?s.body:'## Authorized scope\\n- \\x60src/'+(n===11?'a':'b')+'.js\\x60\\n',mergeCommit:n===42&&s.merged?{oid:J}:null,mergeStateStatus})}
 else if(args[1]==='merge'){if(s.mergeUnknown)process.exit(1);s.merged=true;save()}
 else if(args[1]==='close'){s.closed.push(n);save()}
 else if(args[1]==='comment'){s.notes.push(args[args.indexOf('--body')+1]);save()}
 else process.exit(89)
}
else process.exit(90)
`
  writeFileSync(bin, source)
  chmodSync(bin, 0o755)
  // Scope's standalone trusted-base CLI invokes git through PATH, not GIT_BIN.
  const git = join(dir, 'git')
  writeFileSync(git, source)
  chmodSync(git, 0o755)
  const config = {
    repo: 'qw2811569/portfolio-dashboard',
    batch: 'fixture',
    members: [
      { pr: 11, head: A, reviewEvidence: join(dir, 'a.md') },
      { pr: 12, head: B, reviewEvidence: join(dir, 'b.md') },
    ],
  }
  for (const name of ['a', 'b', 'h']) writeFileSync(join(dir, name + '.md'), 'reviewed fixture')
  writeFileSync(manifest, JSON.stringify(config))
  writeFileSync(data, JSON.stringify({ calls: [], notes: [], closed: [], conclusion: 'success' }))
  const server = () => JSON.parse(readFileSync(data, 'utf8'))
  const change = (delta) => writeFileSync(data, JSON.stringify({ ...server(), ...delta }))
  const invoke = () =>
    spawnSync(
      process.execPath,
      [
        resolve(legacyRoot, 'scripts/merge-batch.mjs'),
        '--manifest',
        manifest,
        '--state',
        state,
        '--execute',
      ],
      {
        encoding: 'utf8',
        timeout: 60000,
        env: {
          ...process.env,
          // This child loads a private cloned toolroot, not the Vitest parent live journal.
          VITEST: undefined,
          GH_BIN: bin,
          GIT_BIN: bin,
          PATH: dir + ':' + process.env.PATH,
          BATCH_FAKE_DATA: data,
          BATCH_FAKE_ROOT: ROOT,
          MERGE_PR_MERGE_STATE_SLEEP_SECONDS: '0',
        },
      }
    )
  const review = () => {
    const s = JSON.parse(readFileSync(state, 'utf8'))
    config.integrationReview = { head: H, path: join(dir, 'h.md'), policyDigest: s.policyDigest }
    writeFileSync(manifest, JSON.stringify(config))
  }
  return { invoke, server, change, review, state, dir }
}
const mutations = (f, op) => f.server().calls.filter((a) => a[0] === 'pr' && a[1] === op)
// Each scenario starts several bounded CLI processes; allow VM contention without changing assertions.
const cliIt = (name, test) => it(name, test, 120_000)
describe('real CLI and adapters with fake git/GitHub only', () => {
  cliIt('creates via pr-create scope gate then resumes to verified tree and member close', () => {
    const f = fixture()
    let r = f.invoke()
    expect(r.stderr).toBe('')
    expect(r.status).toBe(3)
    expect(mutations(f, 'create')).toHaveLength(1)
    const merges = f.server().calls.filter((a) => a[0] === '-c' && a.includes('merge'))
    expect(merges.map((a) => a.at(-1))).toEqual([A, B])
    expect(merges.every((a) => a.includes('--no-ff'))).toBe(true)
    expect(
      f
        .server()
        .calls.find((a) => a[0] === 'worktree')
        .at(-1)
    ).toBe(M)
    f.review()
    r = f.invoke()
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).not.toContain('action:')
    const report = spawnSync(
      process.execPath,
      [resolve(legacyRoot, 'scripts/merge-batch.mjs'), '--report', f.state],
      { encoding: 'utf8' }
    )
    expect(report.status).toBe(0)
    expect(JSON.parse(report.stdout).humanActionPending).toBe(0)
    const [mergeArgs] = mutations(f, 'merge')
    expect(mutations(f, 'merge')).toHaveLength(1)
    expect(mergeArgs).toContain('--match-head-commit')
    expect(mergeArgs[mergeArgs.indexOf('--match-head-commit') + 1]).toBe(H)
    expect(mergeArgs).toContain('--squash')
    expect(mutations(f, 'close')).toHaveLength(2)
    expect(f.server().calls.some((a) => a[0] === 'diff' && a.includes('-z'))).toBe(true)
    expect(f.invoke().status).toBe(0)
    expect(mutations(f, 'create')).toHaveLength(1)
    expect(mutations(f, 'merge')).toHaveLength(1)
  })
  cliIt('integration CI in_progress waits without STOP or merge', () => {
    const f = fixture()
    f.change({ runStatus: 'in_progress' })
    const r = f.invoke()
    expect(r.status).toBe(3)
    expect(r.stderr).toBe('')
    expect(mutations(f, 'merge')).toHaveLength(0)
  })
  cliIt('main advanced after merge stops before closing members', () => {
    const f = fixture()
    expect(f.invoke().status).toBe(3)
    f.review()
    f.change({ mainAfter: 'f'.repeat(40) })
    const r = f.invoke()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('main changed/merge not current')
    expect(mutations(f, 'merge')).toHaveLength(1)
    expect(mutations(f, 'close')).toHaveLength(0)
  })
  cliIt('integration skipped blocks actual merge adapter', () => {
    const f = fixture()
    f.change({ conclusion: 'skipped' })
    const r = f.invoke()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('completed/success')
    expect(mutations(f, 'merge')).toHaveLength(0)
  })
  cliIt('tree mismatch through git adapter prevents close', () => {
    const f = fixture()
    expect(f.invoke().status).toBe(3)
    f.review()
    f.change({ treeBad: true })
    const r = f.invoke()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('tree/base mismatch')
    expect(mutations(f, 'close')).toHaveLength(0)
  })
  cliIt('unknown actual merge subprocess is never resent after restart', () => {
    const f = fixture()
    expect(f.invoke().status).toBe(3)
    f.review()
    f.change({ mergeUnknown: true })
    expect(f.invoke().status).toBe(1)
    expect(f.invoke().status).toBe(1)
    expect(mutations(f, 'merge')).toHaveLength(1)
  })
  cliIt(
    'native git no-index fixture proves Chinese quoted output differs from NUL paths without commits',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'batch-native-'))
      roots.push(dir)
      mkdirSync(join(dir, 'before'))
      mkdirSync(join(dir, 'after'))
      writeFileSync(join(dir, 'after', '投資.md'), 'fixture')
      const args = ['-c', 'core.quotePath=true', 'diff', '--no-index', '--name-only']
      const quoted = spawnSync('git', [...args, join(dir, 'before'), join(dir, 'after')], {
        encoding: 'utf8',
      })
      const nul = spawnSync('git', [...args, '-z', join(dir, 'before'), join(dir, 'after')], {
        encoding: 'utf8',
      })
      expect(quoted.status).toBe(1)
      expect(nul.status).toBe(1)
      expect(quoted.stdout).toContain('\\')
      expect(quoted.stdout).not.toContain('投資.md')
      expect(nul.stdout.split('\0').filter(Boolean)[0]).toContain('投資.md')
    }
  )
  cliIt('shared merge-state read retries UNKNOWN then CLEAN and merges only once', () => {
    const f = fixture()
    expect(f.invoke().status).toBe(3)
    f.review()
    f.change({ mergeStates: ['UNKNOWN', 'CLEAN'] })
    const r = f.invoke()
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(
      f
        .server()
        .calls.filter(
          (a) => a[0] === 'pr' && a[1] === 'view' && a.includes('headRefOid,mergeStateStatus')
        )
    ).toHaveLength(2)
    expect(mutations(f, 'merge')).toHaveLength(1)
  })
  cliIt('exhausted UNKNOWN remains pending and can resume without duplicate PR', () => {
    const f = fixture()
    expect(f.invoke().status).toBe(3)
    f.review()
    f.change({ mergeStates: Array(7).fill('UNKNOWN') })
    expect(f.invoke().status).toBe(3)
    expect(mutations(f, 'merge')).toHaveLength(0)
    expect(f.invoke().status).toBe(0)
    expect(mutations(f, 'create')).toHaveLength(1)
  })
  cliIt('Chinese actual paths survive producer, body ledger and standalone scope consumer', () => {
    const f = fixture()
    f.change({ paths: ['src/a.js', 'src/b.js', 'docs/投資課程.md'] })
    const r = f.invoke()
    expect(r.stderr).toBe('')
    expect(r.status).toBe(3)
    const state = JSON.parse(readFileSync(f.state, 'utf8'))
    expect(state.actualScope).toEqual(['docs/投資課程.md', 'src/a.js', 'src/b.js'])
    expect(state.body).toContain('docs/投資課程.md')
    expect(
      f
        .server()
        .calls.filter((a) => a[0] === 'diff' && a.includes('--name-only'))
        .every((a) => a.includes('-z'))
    ).toBe(true)
  })
  cliIt('second CLI cannot delete existing lock or mutate GitHub', () => {
    const f = fixture()
    writeFileSync(f.state + '.lock', 'other owner')
    expect(f.invoke().status).toBe(1)
    expect(existsSync(f.state + '.lock')).toBe(true)
    expect(mutations(f, 'create')).toHaveLength(0)
  })
})

cliIt(
  'lane blocks real batch adapter BEFORE durable merge-intent; ordinary batch works after release',
  () => {
    const f = fixture()
    let r = f.invoke()
    expect(r.status, r.stderr).toBe(3)
    f.review()
    const store = new LaneStore({
      path: join(legacyRoot, '.git/global-path-lane/state.json'),
      safety: () => ({ release() {} }),
      verifyMain: () => true,
    })
    try {
      store.init()
      const a = store.reserve(
        { pr: 100, head: M, bodyDigest: laneHash('source') },
        M,
        '/fixture-attempt'
      )
      store.bind(a.lane.generation, {
        pr: 200,
        head: A,
        bodyDigest: laneHash('candidate'),
        machineDigest: laneHash('proof'),
      })
      store.activate(a.lane.generation, { pr: 200, head: A, main: M }, { armed: true })
      const before = JSON.parse(readFileSync(f.state, 'utf8')).phase
      r = f.invoke()
      expect(r.status, r.stderr).toBe(4)
      expect(r.stderr).toContain('global lane held')
      expect(JSON.parse(readFileSync(f.state, 'utf8')).phase).toBe(before)
      expect(mutations(f, 'merge')).toHaveLength(0)
      store.complete(a.lane.generation)
      r = f.invoke()
      expect(r.status, r.stderr).toBe(0)
      expect(mutations(f, 'merge')).toHaveLength(1)
    } finally {
      rmSync(join(legacyRoot, '.git/global-path-lane'), { recursive: true, force: true })
    }
  }
)

function memberReservation(bound = true, boundHead = A, boundPr = 11) {
  const store = new LaneStore({
    path: join(legacyRoot, '.git/global-path-lane/state.json'),
    safety: () => ({ release() {} }),
    verifyMain: () => true,
  })
  store.init()
  const r = store.reserve(
    { pr: 100, head: 'f'.repeat(40), bodyDigest: laneHash('source') },
    M,
    '/fixture-member',
    undefined,
    'PASS',
    undefined,
    boundHead
  )
  if (bound)
    store.bind(r.lane.generation, {
      pr: boundPr,
      head: boundHead,
      bodyDigest: laneHash('member'),
      machineDigest: laneHash('proof'),
    })
  return store
}
cliIt('registered replacement member is refused before batch assembly or publication', () => {
  const f = fixture(),
    store = memberReservation(),
    before = store.inspect().digest
  try {
    const r = f.invoke()
    expect(mutations(f, 'create')).toHaveLength(0)
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('registered replacement member')
    expect(f.server().calls.filter((a) => a[0] === '-c' && a.includes('merge'))).toHaveLength(0)
    expect(store.inspect().digest).toBe(before)
  } finally {
    rmSync(join(legacyRoot, '.git/global-path-lane'), { recursive: true, force: true })
  }
})
cliIt('member registered after assembly is refused by final batch safety admission', () => {
  const f = fixture()
  expect(f.invoke().status).toBe(3)
  f.review()
  const store = memberReservation(true, '8'.repeat(40)),
    before = store.inspect().digest
  try {
    const r = f.invoke()
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('registered replacement head changed')
    expect(mutations(f, 'merge')).toHaveLength(0)
    expect(mutations(f, 'close')).toHaveLength(0)
    expect(JSON.parse(readFileSync(f.state, 'utf8')).phase).not.toBe('merge-intent')
    expect(store.inspect().digest).toBe(before)
  } finally {
    rmSync(join(legacyRoot, '.git/global-path-lane'), { recursive: true, force: true })
  }
})

cliIt('unbound replacement head cannot hide as a batch member', () => {
  const f = fixture(),
    store = memberReservation(false),
    before = store.inspect().digest
  try {
    const r = f.invoke()
    expect(mutations(f, 'create')).toHaveLength(0)
    expect(r.stderr).toContain('registered replacement member')
    expect(mutations(f, 'merge')).toHaveLength(0)
    expect(store.inspect().digest).toBe(before)
  } finally {
    rmSync(join(legacyRoot, '.git/global-path-lane'), { recursive: true, force: true })
  }
})

cliIt('bound replacement changed head cannot hide as a batch member', () => {
  const f = fixture(),
    store = memberReservation(true, '8'.repeat(40)),
    before = store.inspect().digest
  try {
    const r = f.invoke()
    expect(mutations(f, 'create')).toHaveLength(0)
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('registered replacement head changed')
    expect(mutations(f, 'merge')).toHaveLength(0)
    expect(store.inspect().digest).toBe(before)
    expect(store.inspect().state.active).toBeNull()
  } finally {
    rmSync(join(legacyRoot, '.git/global-path-lane'), { recursive: true, force: true })
  }
})

cliIt('replacement alias cannot hide as an ordinary batch member', () => {
  const f = fixture(),
    store = memberReservation(true, A, 33),
    before = store.inspect().digest
  try {
    const r = f.invoke()
    expect(mutations(f, 'create')).toHaveLength(0)
    expect(mutations(f, 'merge')).toHaveLength(0)
    expect(r.status).not.toBe(0)
    expect(store.inspect().digest).toBe(before)
  } finally {
    rmSync(join(legacyRoot, '.git/global-path-lane'), { recursive: true, force: true })
  }
})
cliIt('prepared descendant cannot hide as an ordinary batch member', () => {
  const prepared = '8'.repeat(40),
    f = fixture(),
    store = memberReservation(false, prepared),
    before = store.inspect().digest
  f.change({ ancestors: [prepared + ':' + A] })
  try {
    const r = f.invoke()
    expect(mutations(f, 'create')).toHaveLength(0)
    expect(mutations(f, 'merge')).toHaveLength(0)
    expect(r.status).not.toBe(0)
    expect(store.inspect().digest).toBe(before)
  } finally {
    rmSync(join(legacyRoot, '.git/global-path-lane'), { recursive: true, force: true })
  }
})

cliIt('hidden integration ancestry is refused even when every member is independent', () => {
  const f = fixture()
  expect(f.invoke().status).toBe(3)
  f.review()
  const held = '8'.repeat(40),
    store = memberReservation(true, held, 33),
    before = store.inspect().digest
  f.change({ ancestors: [held + ':' + H] })
  try {
    const r = f.invoke()
    expect(mutations(f, 'merge')).toHaveLength(0)
    expect(r.stderr).toContain('held source')
    expect(store.inspect().digest).toBe(before)
  } finally {
    rmSync(join(legacyRoot, '.git/global-path-lane'), { recursive: true, force: true })
  }
})
