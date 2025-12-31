// @vitest-environment node
// @ts-check
import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import * as driverLibrary from '../../scripts/lib/global-path-lane-driver.mjs'
const { DRIVER_MS, verifyDriverResume } = driverLibrary
import { renderDriverPatch } from '../../scripts/render-global-path-lane-runner-patch.mjs'

const roots = []
afterEach(() => roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })))
const H = 'a'.repeat(40)
const source = `123:${H}`
const baseline = readFileSync(
  resolve('tests/scripts/fixtures/global-path-lane/queue-with-chain-resolve.sh.txt'),
  'utf8'
)
function root() {
  const r = mkdtempSync(join(tmpdir(), 'lane-driver-'))
  roots.push(r)
  return r
}

it('fresh visits get a new envelope while nonterminal restart keeps its original deadline', () => {
  const path = join(root(), 'receipt.ndjson'),
    start = 1_000_000
  expect(DRIVER_MS).toBe(600 * 60_000)
  const first = driverLibrary.driverEntry(path, source, start)
  expect(first).toEqual({ mode: 'fresh', deadline: start + 600 * 60_000 })
  expect(driverLibrary.driverEntry(path, source, start + 660 * 60_000).deadline).toBe(
    start + 1260 * 60_000
  )
  writeFileSync(
    path,
    JSON.stringify({
      schema: 'lane-observation-ended/v1',
      result: 'lane-observation-ended',
      phase: 'awaitingCi',
      phaseDeadline: start + 360 * 60_000,
      deadline: first.deadline,
      generation: 'same-generation',
      pr: 123,
      sourceHead: H,
    }) + '\n'
  )
  expect(driverLibrary.driverEntry(path, source, start + 120 * 60_000)).toEqual({
    mode: 'resume',
    generation: 'same-generation',
    deadline: first.deadline,
  })
  expect(() => driverLibrary.driverEntry(path, `124:${H}`, start + 1)).toThrow(/identity/)
  expect(() => driverLibrary.driverEntry(path, source, start - 1)).toThrow(/bounded/)
})

/** Real Bash and the generated patch; only paths/clock/GitHub/queue transport are fixture ports. */
function shellWitness(kind) {
  const dir = root(),
    repo = join(dir, 'repo'),
    qh = join(dir, 'qh'),
    bin = join(dir, 'bin')
  for (const p of [repo, qh, bin, join(repo, '.tmp/tools')]) mkdirSync(p, { recursive: true })
  writeFileSync(join(dir, 'clock'), '1000000')
  const file = (name, body) => {
    const p = join(bin, name)
    writeFileSync(p, body)
    chmodSync(p, 0o755)
    return p
  }
  const events = join(dir, 'events')
  const entry = join(dir, 'driver.sh')
  mkdirSync(join(dir, '.tmp/tools'), { recursive: true })
  writeFileSync(join(dir, '.tmp/tools/queue-with-chain-resolve.sh'), baseline)
  const patch = join(dir, 'patch')
  writeFileSync(patch, renderDriverPatch(baseline))
  const applied = spawnSync('git', ['apply', patch], { cwd: dir, encoding: 'utf8' })
  expect(applied.status, applied.stderr).toBe(0)
  const patched = readFileSync(join(dir, '.tmp/tools/queue-with-chain-resolve.sh'), 'utf8')
  writeFileSync(
    entry,
    'export PD10_DRIVER_PID=$$\n' +
      patched
        .replace('REPO=/home/chenkuichen/app/test', `REPO=${repo}`)
        .replace('QH=/home/chenkuichen/app/test.worktrees/queue-head', `QH=${qh}`)
        .replaceAll('/usr/bin/gh', join(bin, 'gh'))
  )
  writeFileSync(join(repo, '.tmp/tools/quiet-window.sh'), 'exit 1\n')
  file(
    'git',
    `#!/bin/sh\ncase "$*" in\n*ls-remote*) echo '${H} refs/heads/topic';;\n*rev-parse*) echo '${H}';;\nesac\nexit 0\n`
  )
  file(
    'gh',
    `#!/bin/sh\nprintf '%s\\n' "gh:$*" >> '${events}'\ncase "$*" in\n*'pr view'*) echo topic;;\n*'run list'*) echo 99;;\n*'run view'*) echo completed;;\nesac\nexit 0\n`
  )
  file('python3', '#!/bin/sh\nexit 0\n')
  file(
    'sleep',
    `#!${process.execPath}\nimport {readFileSync,writeFileSync} from 'node:fs';const p=${JSON.stringify(join(dir, 'clock'))};writeFileSync(p,String(Number(readFileSync(p,'utf8'))+Number(process.argv[2])*1000));`
  )
  const adapter = resolve('scripts/lib/global-path-lane-driver.mjs')
  const fakeNode = file(
    'node',
    `#!${process.execPath}
import {readFileSync,writeFileSync,appendFileSync,existsSync} from 'node:fs';
import * as driverLibrary from ${JSON.stringify(adapter)};
const {driverBudget,driverReceipt,verifyDriverResume}=driverLibrary;
import {LaneStore,CI_MS,LANE_MS,COOLDOWN_MS,laneHash} from ${JSON.stringify(resolve('scripts/lib/global-path-lane.mjs'))};
const a=process.argv.slice(2), clock=${JSON.stringify(join(dir, 'clock'))},events=${JSON.stringify(events)},now=()=>Number(readFileSync(clock,'utf8'));
if(a[0].endsWith('global-path-lane-driver.mjs')){
 const [op,path,source,bound]=a.slice(1);
 if(op==='--budget')console.log(driverBudget(path,source,now()));
 else if(op==='--entry'){try{const e=driverLibrary.driverEntry(path,source,now());console.log(e.mode+' '+e.deadline+(e.generation?' '+e.generation:''))}catch(e){console.error(e.message);process.exit(2)}}
 else if(op==='--remaining'){const seconds=Math.floor((Number(path)-now())/1000);if(seconds<45)process.exit(2);console.log(seconds)}
 else if(op==='--resume'){try{const receipt=driverReceipt(path,source);verifyDriverResume(receipt,Number(bound),now());console.log(receipt.generation)}catch(e){console.error(e.message);process.exit(2)}}
 else if(op==='--registered'){try{process.exit(driverReceipt(path,source)?0:1)}catch{process.exit(2)}}
 else process.exit(97);
}else if(a[0]==='scripts/merge-queue.mjs'){
 const marker=${JSON.stringify(join(dir, 'calls'))},n=existsSync(marker)?Number(readFileSync(marker,'utf8')):0;
 writeFileSync(marker,String(n+1));appendFileSync(events,JSON.stringify({queue:a,at:now()})+'\\n');
 const deadline=Number(a[a.indexOf('--deadline')+1]);
 const receipt=a[a.indexOf('--receipt-file')+1];
 const common={pr:123,requestedPr:123,sourceHead:'${H}',candidateHead:'c'.repeat(40),generation:'one-generation',deadline};
 if(${JSON.stringify(kind)}==='killpending'&&n===0){
  appendFileSync(receipt,JSON.stringify({...common,schema:'global-lane-follow/v2',result:'lane-ci-observation',status:'pending',phase:'awaitingCi',phaseDeadline:1000000+360*60_000})+'\\n');
  process.kill(Number(process.env.PD10_DRIVER_PID),'SIGKILL');process.exit(9);
 }
 if(['killpoll','killunknown'].includes(${JSON.stringify(kind)})&&n===0){
  appendFileSync(receipt,JSON.stringify({...common,schema:'global-lane-follow/v2',result:'lane-ci-observation',status:'success',phase:'awaitingCi',phaseDeadline:1000000+360*60_000})+'\\n');
  appendFileSync(receipt,JSON.stringify({...common,schema:'global-lane-follow/v2',result:'lane-poll',status:${JSON.stringify(kind)}==='killpoll'?4:1,retryable:${JSON.stringify(kind)}==='killpoll',phase:'awaitingCi',phaseDeadline:1000000+360*60_000})+'\\n');
  process.kill(Number(process.env.PD10_DRIVER_PID),'SIGKILL');process.exit(9);
 }
 if(['endedactive','endedexpired','endedunknown'].includes(${JSON.stringify(kind)})){
  const state=${JSON.stringify(join(dir, 'canonical'))};
  if(n===0){
   writeFileSync(state,JSON.stringify({generation:'one-generation',phase:${JSON.stringify(kind)}==='endedexpired'?'awaitingCi':'active',ciDeadline:1000000+360*60_000,mergeExpires:1000000+419*60_000,mergeIntent:${JSON.stringify(kind)}==='endedunknown'}));
   writeFileSync(clock,String(1000000+361*60_000));
   appendFileSync(receipt,JSON.stringify({...common,schema:'lane-observation-ended/v1',result:'lane-observation-ended',phase:'awaitingCi',phaseDeadline:1000000+360*60_000})+'\\n');
   process.kill(Number(process.env.PD10_DRIVER_PID),'SIGKILL');process.exit(9);
  }
  const canonical=JSON.parse(readFileSync(state,'utf8'));
  appendFileSync(events,'canonical-read\\n');
  if(a[a.indexOf('--lane-generation')+1]!==canonical.generation)process.exit(98);
  if(canonical.mergeIntent)process.exit(1);
  if(canonical.phase==='awaitingCi'&&now()>=canonical.ciDeadline)process.exit(6);
  if(now()>=canonical.mergeExpires)process.exit(5);
  appendFileSync(events,'submitted\\n');process.exit(0);
 }
 if(['freshyield','queuedvisit','ordinaryvisit'].includes(${JSON.stringify(kind)})){
  const kind=${JSON.stringify(kind)}, start=1000000;
  if(kind==='ordinaryvisit'){
   if(n===0){writeFileSync(clock,String(start+660*60_000));console.log('MAIN_RED');process.exit(1)}
   console.log('merged');process.exit(0);
  }
  const path=${JSON.stringify(join(dir, 'lane/state.json'))};
  const store=new LaneStore({path,now,safety:()=>({armed:true,release(){}}),verifyMain:()=>true});
  if(!existsSync(path))store.init();
  const src={pr:123,head:'${H}',bodyDigest:laneHash('source')}, main='b'.repeat(40);
  const bind=(r)=>store.bind(r.lane.generation,{pr:456,head:'c'.repeat(40),bodyDigest:laneHash('candidate'),machineDigest:laneHash('proof')});
  if(kind==='queuedvisit'&&n===0){
   const peer={pr:999,head:'d'.repeat(40),bodyDigest:laneHash('peer')};
   const r=store.reserve(peer,main,'/peer',laneHash('peer-proof'),'PASS','peer-request','e'.repeat(40));
   store.bind(r.lane.generation,{pr:1000,head:'e'.repeat(40),bodyDigest:laneHash('peer-candidate'),machineDigest:laneHash('peer-proof')});
   store.yield(src,'earlier FIFO owner');
   appendFileSync(receipt,JSON.stringify({...common,generation:undefined,schema:'global-lane-follow/v2',result:'lane-yielded',code:5})+String.fromCharCode(10));
   writeFileSync(clock,String(start+440*60_000));process.exit(5);
  }
  if(a.includes('--lane-generation'))throw Error('yielded source needs fresh canonical admission');
  const r=store.reserve(src,main,'/attempt',laneHash('proof'),'PASS',kind+'-'+n,'c'.repeat(40));
  if(r.code!==0)throw Error('fixture reserve refused '+JSON.stringify(r));bind(r);
  if(kind==='freshyield'&&n===0){
   store.yield(src,'known main drift',r.lane.generation);appendFileSync(events,'publication'+String.fromCharCode(10));
   appendFileSync(receipt,JSON.stringify({...common,generation:r.lane.generation,schema:'global-lane-follow/v2',result:'lane-yielded',code:5})+String.fromCharCode(10));
   writeFileSync(clock,String(now()+COOLDOWN_MS));process.exit(5);
  }
  if(kind==='queuedvisit'){
   appendFileSync(events,'publication'+String.fromCharCode(10));
   if(deadline-now()<CI_MS+LANE_MS+45_000){
    const h=store.inspect().state.entries.find(e=>e.pr===123).history[0];
    writeFileSync(clock,String(deadline-30_000));
    appendFileSync(receipt,JSON.stringify({...common,generation:r.lane.generation,schema:'lane-observation-ended/v1',result:'lane-observation-ended',phase:'awaitingCi',phaseDeadline:h.ciDeadline})+String.fromCharCode(10));process.exit(7);
   }
   writeFileSync(clock,String(now()+CI_MS-60_000));
  }
  store.activate(r.lane.generation,{pr:456,head:'c'.repeat(40),main},{armed:true});
  store.beginMerge(r.lane.generation,{armed:true});appendFileSync(events,'submitted'+String.fromCharCode(10));
  if(kind==='queuedvisit')writeFileSync(clock,String(now()+LANE_MS-45_001));
  store.complete(r.lane.generation);console.log('merged');process.exit(0);
 }
 if(['text','corrupt'].includes(${JSON.stringify(kind)})){
  appendFileSync(receipt,${JSON.stringify(kind)}==='corrupt'?'broken JSON\\n':JSON.stringify({...common,schema:'global-lane-follow/v2',result:'lane-stopped'})+'\\n');
  console.log('required check is completed/failure on ${H}');process.exit(1);
 }
 if(${JSON.stringify(kind)}==='resume'&&n<2){
  writeFileSync(clock,String(now()+120*60_000));
  appendFileSync(receipt,JSON.stringify({...common,schema:'lane-observation-ended/v1',result:'lane-observation-ended',phase:'awaitingCi',phaseDeadline:1000000+360*60_000})+'\\n');process.exit(7);
 }
 writeFileSync(clock,String(now()+(${JSON.stringify(kind)}==='long'?400:100)*60_000));
 console.log('merged');process.exit(0);
}else process.exit(97);
`
  )
  file(
    'timeout',
    `#!${process.execPath}
import {spawnSync} from 'node:child_process';import {appendFileSync} from 'node:fs';
const seconds=Number(process.argv[2]);
appendFileSync(${JSON.stringify(events)},'timeout:'+seconds+'\\n');
if(${JSON.stringify(kind)}==='long'&&seconds<400*60){appendFileSync(${JSON.stringify(events)},'timeout-before-CI-ready\\n');process.exit(124)}
const r=spawnSync(process.argv[3],process.argv.slice(4),{stdio:'inherit'});process.exit(r.status??1);
`
  )
  const parsed = spawnSync(process.execPath, ['--check', fakeNode], { encoding: 'utf8' })
  expect(parsed.status, parsed.stderr).toBe(0)
  const invoke = () =>
    spawnSync('bash', [entry, join(dir, 'log'), '123'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 20000,
      env: { ...process.env, PATH: bin + ':' + process.env.PATH },
    })
  if (['unrelatedcorrupt', 'relatedcorrupt'].includes(kind)) {
    const receipts = join(repo, '.tmp/tools/receipts')
    mkdirSync(receipts, { recursive: true })
    writeFileSync(join(repo, '.tmp/merge-queue-driver.ndjson'), 'broken JSON\n')
    writeFileSync(
      join(receipts, `${kind === 'relatedcorrupt' ? '123' : '999'}-${H}.ndjson`),
      'broken JSON\n'
    )
  }
  const first = invoke()
  const result = [
    'killpending',
    'killpoll',
    'killunknown',
    'endedactive',
    'endedexpired',
    'endedunknown',
    'freshyield',
    'queuedvisit',
    'ordinaryvisit',
  ].includes(kind)
    ? invoke()
    : first
  const rows = readFileSync(events, 'utf8').trim().split('\n')
  return { result, first, rows, dir, fakeNode, log: readFileSync(join(dir, 'log'), 'utf8') }
}
it('real shell driver allows CI plus merge beyond the old 320 minute timeout', () => {
  const f = shellWitness('long')
  expect(f.result.status, f.result.stderr + '\n' + f.log).toBe(0)
  expect(f.rows).not.toContain('timeout-before-CI-ready')
})
it('real shell driver resumes nonterminal observations under one unchanged deadline', () => {
  const f = shellWitness('resume')
  expect(f.result.status, f.result.stderr + '\n' + f.log).toBe(0)
  const calls = f.rows.filter((r) => r.startsWith('{')).map(JSON.parse)
  expect(calls).toHaveLength(3)
  for (const call of calls.slice(1))
    expect(call.queue[call.queue.indexOf('--lane-generation') + 1]).toBe('one-generation')
  expect(new Set(calls.map((r) => r.queue[r.queue.indexOf('--deadline') + 1])).size).toBe(1)
})
it('real shell driver refuses registered failure before legacy text-triggered CI rerun', () => {
  const f = shellWitness('text')
  expect(f.result.status).toBe(1)
  expect(f.rows.some((r) => r.includes('run rerun'))).toBe(false)
  expect(f.rows.filter((r) => r.startsWith('{'))).toHaveLength(1)
})

it('real shell driver treats unreadable receipts as unknown and never falls back to text rerun', () => {
  const f = shellWitness('corrupt')
  expect(f.result.status).toBe(1)
  expect(f.rows.some((r) => r.includes('run rerun'))).toBe(false)
  expect(f.rows.filter((r) => r.startsWith('{'))).toHaveLength(1)
})

it('real shell driver recovers the same generation after SIGKILL during pending CI', () => {
  const f = shellWitness('killpending')
  expect(f.first.signal).toBe('SIGKILL')
  expect(f.result.status, f.result.stderr + '\n' + f.log).toBe(0)
  const calls = f.rows.filter((r) => r.startsWith('{')).map(JSON.parse)
  expect(calls).toHaveLength(2)
  expect(calls[1].queue[calls[1].queue.indexOf('--lane-generation') + 1]).toBe('one-generation')
  expect(new Set(calls.map((r) => r.queue[r.queue.indexOf('--deadline') + 1])).size).toBe(1)
  expect(f.rows.some((r) => r.includes('run rerun'))).toBe(false)
})

it('pending checkpoints are only restart hints and retain identity/deadline refusal', () => {
  const receipt = {
    schema: 'global-lane-follow/v2',
    result: 'lane-ci-observation',
    status: 'pending',
    phase: 'awaitingCi',
    generation: 'same',
    deadline: 1_000_000,
    phaseDeadline: 100,
  }
  // Cached CI phase may have advanced to active; queue must read canonical phase and intent.
  expect(() => verifyDriverResume(receipt, 1_000_000, 200)).not.toThrow()
  for (const delta of [
    { generation: '' },
    { deadline: 2_000_000 },
    { phase: 'done' },
    { status: 'refused' },
    { schema: 'unknown' },
    { phaseDeadline: null },
  ])
    expect(() => verifyDriverResume({ ...receipt, ...delta }, 1_000_000, 200)).toThrow()
})

it('real shell driver recovers after SIGKILL following a temporary lane-poll refusal', () => {
  const f = shellWitness('killpoll')
  expect(f.first.signal).toBe('SIGKILL')
  expect(f.result.status, f.result.stderr + '\n' + f.log).toBe(0)
  const calls = f.rows.filter((r) => r.startsWith('{')).map(JSON.parse)
  expect(calls).toHaveLength(2)
  expect(calls[1].queue[calls[1].queue.indexOf('--lane-generation') + 1]).toBe('one-generation')
  expect(new Set(calls.map((r) => r.queue[r.queue.indexOf('--deadline') + 1])).size).toBe(1)
})
it('real shell driver never falls back to an older checkpoint after unknown merge outcome', () => {
  const f = shellWitness('killunknown')
  expect(f.first.signal).toBe('SIGKILL')
  expect(f.result.status).toBe(1)
  expect(f.rows.filter((r) => r.startsWith('{'))).toHaveLength(1)
})

it.each([
  ['endedactive', 0, 1],
  ['endedexpired', 1, 0],
  ['endedunknown', 1, 0],
])('old observation receipt reads current phase after restart: %s', (kind, code, submissions) => {
  const f = shellWitness(kind)
  expect(f.first.signal).toBe('SIGKILL')
  expect(f.result.status, f.result.stderr + '\n' + f.log).toBe(code)
  const calls = f.rows.filter((r) => r.startsWith('{')).map(JSON.parse)
  expect(calls).toHaveLength(2)
  expect(calls[1].queue[calls[1].queue.indexOf('--lane-generation') + 1]).toBe('one-generation')
  expect(new Set(calls.map((r) => r.queue[r.queue.indexOf('--deadline') + 1])).size).toBe(1)
  expect(f.rows.filter((r) => r === 'canonical-read')).toHaveLength(1)
  if (kind === 'endedexpired') expect(f.log).toContain('rc=6')
  expect(f.rows.filter((r) => r === 'submitted')).toHaveLength(submissions)
  expect(f.rows.some((r) => r.includes('run rerun'))).toBe(false)
})
it('old observation receipt is only a hint within the unchanged outer deadline', () => {
  const r = {
    schema: 'lane-observation-ended/v1',
    result: 'lane-observation-ended',
    phase: 'awaitingCi',
    generation: 'one',
    phaseDeadline: 100,
    deadline: 1_000_000,
  }
  expect(() => verifyDriverResume(r, 1_000_000, 200)).not.toThrow()
  expect(() => verifyDriverResume(r, 1_000_000, 960_000)).toThrow()
  expect(() => verifyDriverResume({ ...r, deadline: 2_000_000 }, 1_000_000, 200)).toThrow()
})

it('yielded first generation can use the second reservation through the real driver', () => {
  const f = shellWitness('freshyield')
  expect(f.result.status, f.result.stderr + '\n' + f.log).toBe(0)
  const rows = f.rows.filter((r) => r.startsWith('{')).map(JSON.parse)
  expect(rows).toHaveLength(2)
  expect(rows[1].queue).not.toContain('--lane-generation')
  expect(Number(rows[1].queue[rows[1].queue.indexOf('--deadline') + 1]) - rows[1].at).toBe(
    600 * 60_000
  )
  const state = JSON.parse(readFileSync(join(f.dir, 'lane/state.json'), 'utf8')),
    entry = state.entries.find((e) => e.pr === 123)
  expect(entry.attempts).toBe(2)
  expect(entry.history).toHaveLength(2)
  expect(new Set(entry.history.map((h) => h.generation)).size).toBe(2)
  expect(entry.status).toBe('done')
  expect(f.rows.filter((r) => r === 'publication')).toHaveLength(1)
  expect(f.rows.filter((r) => r === 'submitted')).toHaveLength(1)
})
it('outer driver timeout leaves thirty seconds for deadline readback', () => {
  const f = shellWitness('long')
  expect(f.result.status, f.result.stderr + '\n' + f.log).toBe(0)
  const rows = f.rows.filter((r) => r.startsWith('{')).map(JSON.parse)
  const queue = rows.find((r) => r.queue)
  const outer = Number(f.rows.find((r) => r.startsWith('timeout:')).slice('timeout:'.length))
  const deadline = Number(queue.queue[queue.queue.indexOf('--deadline') + 1])
  expect(outer).toBe(Math.floor((deadline - queue.at) / 1000) + 30)
})
it('queued global source starts its current visit budget after seven hours in FIFO', () => {
  const f = shellWitness('queuedvisit')
  expect(f.result.status, f.result.stderr + '\n' + f.log).toBe(0)
  const rows = f.rows.filter((r) => r.startsWith('{')).map(JSON.parse)
  expect(rows).toHaveLength(2)
  const state = JSON.parse(readFileSync(join(f.dir, 'lane/state.json'), 'utf8')),
    entry = state.entries.find((e) => e.pr === 123),
    h = entry.history[0]
  expect(entry).toMatchObject({ status: 'done', attempts: 1 })
  expect(h.reservedAt).toBe(1000000 + 440 * 60_000)
  expect(h.ciDeadline - h.reservedAt).toBe(360 * 60_000)
  expect(h.mergeExpires - h.mergeStartedAt).toBe(60 * 60_000)
  expect(Number(rows[1].queue[rows[1].queue.indexOf('--deadline') + 1]) - rows[1].at).toBe(
    600 * 60_000
  )
  expect(f.rows.filter((r) => r === 'submitted')).toHaveLength(1)
})
it('ordinary same-head revisit after eleven hours has no stale lane budget', () => {
  const f = shellWitness('ordinaryvisit')
  expect(f.result.status, f.result.stderr + '\n' + f.log).toBe(0)
  const rows = f.rows.filter((r) => r.startsWith('{')).map(JSON.parse)
  expect(rows).toHaveLength(2)
  expect(rows[1].at - rows[0].at).toBe(660 * 60_000)
  expect(Number(rows[1].queue[rows[1].queue.indexOf('--deadline') + 1]) - rows[1].at).toBe(
    600 * 60_000
  )
})
it.each([
  ['unrelatedcorrupt', 0, 1],
  ['relatedcorrupt', 1, 0],
])('receipt corruption is isolated to its source: %s', (kind, code, calls) => {
  const f = shellWitness(kind)
  expect(f.result.status, f.result.stderr + '\n' + f.log).toBe(code)
  expect(f.rows.filter((r) => r.startsWith('{'))).toHaveLength(calls)
  expect(f.rows.some((r) => r.includes('run rerun'))).toBe(false)
})
