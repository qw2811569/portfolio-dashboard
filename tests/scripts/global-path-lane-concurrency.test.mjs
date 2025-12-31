// @vitest-environment node
// @ts-check
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { LaneStore, laneHash } from '../../scripts/lib/global-path-lane.mjs'
import { acquireLock } from '../../scripts/lib/main-ci-safety.mjs'
const roots = []
afterEach(() => roots.splice(0).forEach((p) => rmSync(p, { recursive: true, force: true })))
async function witness(direct) {
  const root = mkdtempSync(join(tmpdir(), 'lane-concurrent-'))
  roots.push(root)
  const state = join(root, 'lane/state.json'),
    lock = join(root, 'same-safety.lock'),
    events = join(root, 'events'),
    blocked = join(root, 'blocked'),
    list = join(root, 'LIST')
  const store = new LaneStore({
    path: state,
    safety: () => ({ release: acquireLock(lock, 1000) }),
    metadataSafety: () => ({ release: acquireLock(lock, 1000) }),
    verifyMain: () => true,
  })
  store.init()
  const a = store.reserve(
    { pr: 1, head: 'a'.repeat(40), bodyDigest: laneHash('reviewed source') },
    'b'.repeat(40),
    '/fixture',
    undefined,
    'MANUAL'
  )
  store.bind(a.lane.generation, {
    pr: 9,
    head: 'c'.repeat(40),
    bodyDigest: laneHash('candidate'),
    machineDigest: laneHash('manual'),
  })
  const script = join(root, 'actor.mjs')
  writeFileSync(
    script,
    `import {appendFileSync,writeFileSync} from 'node:fs';import {LaneStore,admitLane} from ${JSON.stringify(resolve('scripts/lib/global-path-lane.mjs'))};import {acquireLock} from ${JSON.stringify(resolve('scripts/lib/main-ci-safety.mjs'))};
 const actor=process.argv[2],state=${JSON.stringify(state)},lock=${JSON.stringify(lock)},events=${JSON.stringify(events)};
 const store=new LaneStore({path:state,safety:()=>({release:acquireLock(lock,1000)}),metadataSafety:()=>({release:acquireLock(lock,1000)}),verifyMain:()=>true});
 const deadline=Date.now()+5000;
 do{const release=acquireLock(lock,4000),lease={armed:true,release};try{const gate=admitLane({pr:actor==='H'?9:10,head:actor==='H'?'c'.repeat(40):'d'.repeat(40),main:'b'.repeat(40)},store,()=>false);gate.assertLive();
 // Fake transport + independent readback oracle: no GitHub mutation in this fixture.
 if(actor==='H')store.beginMerge(${JSON.stringify(a.lane.generation)},lease);
 appendFileSync(events,JSON.stringify({actor,at:Date.now()})+'\\n');
 if(actor==='H')store.complete(${JSON.stringify(a.lane.generation)},lease);process.exitCode=0;break;
 }catch(error){if(error.code!==4)throw error;writeFileSync(${JSON.stringify(blocked)},'busy');process.exitCode=2}finally{release()}
 await new Promise(r=>setTimeout(r,50));}while(Date.now()<deadline);
 `
  )
  const start = (actor) => {
    const child = spawn(process.execPath, [script, actor], { stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    child.stderr.on('data', (b) => (err += b))
    const done = new Promise((r) => child.once('exit', (code) => r({ code, err })))
    return { child, done }
  }
  const b = start('B')
  let h
  try {
    const until = Date.now() + 5000
    while (!existsSync(blocked) && Date.now() < until) await new Promise((r) => setTimeout(r, 20))
    expect(existsSync(blocked)).toBe(true)
    // Private LIST only. A sequential controller already waiting on B cannot consume this row.
    writeFileSync(list, '9\n')
    if (direct) {
      h = start('H')
      expect(await h.done).toMatchObject({ code: 0 })
    }
    const outcome = await b.done
    const observed = existsSync(events)
      ? readFileSync(events, 'utf8').trim().split('\n').map(JSON.parse)
      : []
    if (direct) {
      expect(outcome).toMatchObject({ code: 0 })
      expect(observed.map((e) => e.actor)).toEqual(['H', 'B'])
      expect(observed[1].at - observed[0].at).toBeLessThan(5000)
      expect(observed[1].at).toBeLessThan(a.lane.expires)
    } else {
      expect(outcome.code).toBe(2)
      expect(observed).toEqual([])
      expect(store.inspect().state.active.generation).toBe(a.lane.generation)
    }
  } finally {
    for (const c of [b, h]) if (c && c.child.exitCode === null) c.child.kill('SIGKILL')
  }
}
describe('external scheduling witness with real processes/flock and fake merge transport', () => {
  it(
    'direct owner completes before the waiting peer, within one bounded retry interval',
    () => witness(true),
    15000
  )
  it(
    'only appending LIST cannot dispatch H while the sequential driver waits on B (limitation witness)',
    () => witness(false),
    15000
  )
})

it('idle polls preserve the operator digest across a separate-process acknowledgement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lane-idle-ack-'))
  roots.push(root)
  const state = join(root, 'lane/state.json'),
    lock = join(root, 'safety.lock'),
    read = join(root, 'digest-read'),
    polled = join(root, 'polled'),
    go = join(root, 'ack-go')
  const store = new LaneStore({
    path: state,
    safety: () => ({ release: acquireLock(lock, 1000) }),
    metadataSafety: () => ({ release: acquireLock(lock, 1000) }),
  })
  store.init()
  const source = { pr: 1, head: 'a'.repeat(40), bodyDigest: laneHash('source') }
  store.needsHuman(source, 'operator review')
  const before = readFileSync(state),
    tipBefore = readFileSync(join(root, 'lane/tip.json')),
    receiptsBefore = readdirSync(join(root, 'lane/receipts')).sort()
  const script = join(root, 'actor.mjs')
  writeFileSync(
    script,
    `import {existsSync,writeFileSync} from 'node:fs';
import {LaneStore} from ${JSON.stringify(resolve('scripts/lib/global-path-lane.mjs'))};
import {laneCli} from ${JSON.stringify(resolve('scripts/global-path-lane.mjs'))};
import {acquireLock} from ${JSON.stringify(resolve('scripts/lib/main-ci-safety.mjs'))};
const store=new LaneStore({path:${JSON.stringify(state)},safety:()=>({release:acquireLock(${JSON.stringify(lock)},1000)}),metadataSafety:()=>({release:acquireLock(${JSON.stringify(lock)},1000)})});
if(process.argv[2]==='ack'){
  const digest=store.inspect().digest;
  writeFileSync(${JSON.stringify(read)},digest);
  const deadline=Date.now()+10000;
  while(!existsSync(${JSON.stringify(go)})){
    if(Date.now()>deadline)throw Error('ack barrier timed out');
    await new Promise(r=>setTimeout(r,10));
  }
  console.log(JSON.stringify(store.ack(1,'a'.repeat(40),digest)));
}else{
  for(let i=0;i<5;i++){
    await new Promise(r=>setTimeout(r,25));
    if(laneCli(['--claim-next'],store)!=='')throw Error('unexpected claim');
  }
  writeFileSync(${JSON.stringify(polled)},'polls=5');
  const deadline=Date.now()+10000;
  while(!existsSync(${JSON.stringify(go)})){
    if(Date.now()>deadline)throw Error('poll barrier timed out');
    await new Promise(r=>setTimeout(r,10));
  }
  if(laneCli(['--claim-next'],store)!=='')throw Error('unexpected concurrent claim');
  console.log('polls=6');
}
`
  )
  const start = (role) => {
    const child = spawn(process.execPath, [script, role], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '',
      err = ''
    child.stdout.on('data', (b) => (out += b))
    child.stderr.on('data', (b) => (err += b))
    const done = new Promise((r) => child.once('close', (code) => r({ code, out, err })))
    return { child, done }
  }
  const ack = start('ack')
  let poll
  try {
    const deadline = Date.now() + 5000
    while (!existsSync(read) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
    expect(existsSync(read)).toBe(true)
    expect(readFileSync(read, 'utf8')).toBe(laneHash(before))
    poll = start('poll')
    const pollDeadline = Date.now() + 5000
    while (!existsSync(polled) && Date.now() < pollDeadline)
      await new Promise((r) => setTimeout(r, 10))
    expect(existsSync(polled)).toBe(true)
    // Parent observes the files after all polls and before allowing the ack process to proceed.
    const afterPoll = readFileSync(state),
      tipAfterPoll = readFileSync(join(root, 'lane/tip.json')),
      receiptsAfterPoll = readdirSync(join(root, 'lane/receipts')).sort()
    writeFileSync(go, 'ack now')
    const acknowledged = await ack.done
    expect(acknowledged.err, 'ack must accept the digest read before idle polls').toBe('')
    expect(acknowledged.code).toBe(0)
    expect(await poll.done).toMatchObject({ code: 0, out: 'polls=6\n' })
    expect(afterPoll.equals(before), 'idle polls must preserve state bytes').toBe(true)
    expect(tipAfterPoll.equals(tipBefore)).toBe(true)
    expect(receiptsAfterPoll).toEqual(receiptsBefore)
    expect(JSON.parse(acknowledged.out).digest).toBe(store.inspect().digest)
    expect(readdirSync(join(root, 'lane/receipts'))).toHaveLength(receiptsBefore.length + 1)
    expect(store.inspect().state.entries[0]).toMatchObject({ status: 'manual', attempts: 0 })
  } finally {
    for (const c of [ack, poll]) if (c && c.child.exitCode === null) c.child.kill('SIGKILL')
    await Promise.all([ack.done, ...(poll ? [poll.done] : [])])
  }
}, 15000)
