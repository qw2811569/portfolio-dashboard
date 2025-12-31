// @vitest-environment node
// @ts-check
import { afterEach, expect, it } from 'vitest'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  readdirSync,
  existsSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { LaneStore, COOLDOWN_MS, LANE_MS, laneHash } from '../../scripts/lib/global-path-lane.mjs'

const roots = []
afterEach(() => roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })))

it.each(['empty', 'waiting', 'claimed', 'active', 'handoff', 'diagnostic-failure'])(
  'v1 cutover %s keeps the real runner and ordinary LIST PR working without changing lane state',
  async (kind) => {
    const root = mkdtempSync(join(tmpdir(), 'lane-v1-runner-')),
      repo = join(root, 'repo'),
      statePath = join(root, 'lane/state.json'),
      lane = join(repo + '.worktrees', 'queue-head/scripts/global-path-lane.mjs')
    roots.push(root)
    for (const p of [join(repo, '.tmp/tools'), join(repo + '.worktrees', 'queue-head/scripts')])
      mkdirSync(p, { recursive: true })
    const oldModule = join(root, 'v1-writer.mjs')
    let oldSource = readFileSync(
      resolve('tests/scripts/fixtures/global-path-lane/v1-writer.mjs'),
      'utf8'
    )
    for (const dependency of ['main-ci-safety.mjs', 'strict-json-projection.mjs'])
      oldSource = oldSource.replace(
        `'./${dependency}'`,
        JSON.stringify('file://' + resolve('scripts/lib', dependency))
      )
    writeFileSync(oldModule, oldSource)
    const { LaneStore: V1Store } = await import('file://' + oldModule)
    expect(spawnSync('git', ['init', '-q', repo]).status).toBe(0)
    expect(
      spawnSync(
        'git',
        [
          '-c',
          'user.name=fixture',
          '-c',
          'user.email=fixture@example.invalid',
          'commit',
          '--allow-empty',
          '-qm',
          'fixture',
        ],
        { cwd: repo }
      ).status
    ).toBe(0)
    let now = 1000000
    const source = { pr: 1, head: 'a'.repeat(40), bodyDigest: laneHash('source') },
      main = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim(),
      ports = {
        path: statePath,
        now: () => now,
        safety: () => ({ armed: true, release() {} }),
        verifyMain: () => true,
      },
      old = new V1Store(ports)
    old.init()
    if (kind !== 'empty') {
      const attempt = join(root, 'attempt.json')
      writeFileSync(
        attempt,
        JSON.stringify({ schema: 'p1-reverification/v1', input: { ...source, main }, intents: [] })
      )
      old.reserve(source, main, attempt, laneHash('proof'))
      if (kind !== 'active') {
        old.yield(source, 'before publication')
        if (['claimed', 'handoff'].includes(kind)) {
          now += COOLDOWN_MS
          old.claimNext()
        }
      }
    }
    // An unexpired legacy exclusive window still has its original v1 meaning.
    if (kind === 'active') now += LANE_MS + COOLDOWN_MS
    const before = readFileSync(statePath, 'utf8')
    if (kind === 'diagnostic-failure')
      writeFileSync(join(root, 'lane/compatibility'), 'unwritable diagnostic directory')
    writeFileSync(
      lane,
      `import {LaneStore,admitLane,assertOrdinaryLaneMembers} from ${JSON.stringify('file://' + resolve('scripts/lib/global-path-lane.mjs'))};
import {laneCli} from ${JSON.stringify('file://' + resolve('scripts/global-path-lane.mjs'))};
import {existsSync,writeFileSync} from 'node:fs';
const store=new LaneStore({path:${JSON.stringify(statePath)},now:()=>${now},safety:()=>({armed:true,release(){}}),verifyMain:()=>true});
try {const args=process.argv.slice(2);
// The first claim completed with the old tool immediately before queue-head switched.
if(${JSON.stringify(kind)}==='handoff'&&args[0]==='--claim-next'&&!existsSync(${JSON.stringify(join(root, 'cutover'))})){
 writeFileSync(${JSON.stringify(join(root, 'cutover'))},'switched');console.log('1 '+store.inspect().state.entries[0].claim.token);
}else if(args[0]==='--fixture-admission'){
 const ordinary={pr:9,head:${JSON.stringify(main)},main:${JSON.stringify(main)}};
 admitLane(ordinary,store,()=>false).assertLive();
 assertOrdinaryLaneMembers([ordinary],store,ordinary.main);
 let refused=false;try{store.reserve(${JSON.stringify(source)},ordinary.main,'/new', 'e'.repeat(64))}catch(e){refused=/v1.*migration/.test(e.message)}
 if(!refused)throw Error('global source must refuse v1');
}else{const out=laneCli(args,store);if(out)console.log(out)}}catch(e){console.error(e.message);process.exitCode=e.code||1}
`
    )
    writeFileSync(join(repo, '.tmp/merge-backlog.txt'), '9\n')
    const marker = join(root, 'ordinary-ran')
    writeFileSync(
      join(repo, '.tmp/tools/queue-with-chain-resolve.sh'),
      `if [ "$2" = 1 ]; then echo '[driver] STOP v1 cutover' > "$1"; exit 1; fi\nnode '${lane}' --fixture-admission || exit 1\necho ordinary > '${marker}'\necho '[driver] merged' > "$1"\nexit 0\n`
    )
    const runner = readFileSync(
      resolve('tests/scripts/fixtures/global-path-lane/merge-backlog-runner.sh.txt'),
      'utf8'
    )
      .replace('T=/home/chenkuichen/app/test', `T=${repo}`)
      .replace(/^others\(\).*$/m, 'others() { :; }')
      .replace(
        'while true; do\n  pr=',
        `for fixture_round in ${kind === 'handoff' ? '1 2' : '1'}; do\n  pr=`
      )
    const script = join(root, 'runner.sh')
    writeFileSync(script, runner)
    const result = spawnSync('bash', [script], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 20000,
      env: {
        ...process.env,
        MERGE_RUNNER_COORDINATION: join(root, 'coordination'),
        MERGE_RUNNER_INBOX: join(root, 'inbox'),
      },
    })
    const logdir = join(repo, '.tmp/merge-backlog-logs'),
      errors = existsSync(logdir)
        ? readdirSync(logdir)
            .filter((n) => n.startsWith('lane-call.'))
            .map((n) => readFileSync(join(logdir, n, 'err'), 'utf8'))
            .join('\n')
        : ''
    expect(result.status, result.stderr + errors).toBe(0)
    expect(existsSync(marker)).toBe(true)
    const compatibilityReceipt = join(root, 'lane/compatibility', laneHash(before) + '.json')
    if (kind === 'diagnostic-failure')
      expect(readFileSync(join(root, 'lane/compatibility'), 'utf8')).toBe(
        'unwritable diagnostic directory'
      )
    else {
      expect(existsSync(compatibilityReceipt)).toBe(true)
      expect(JSON.parse(readFileSync(compatibilityReceipt, 'utf8'))).toMatchObject({
        schema: 'global-path-lane-compatibility/v1',
        stateDigest: laneHash(before),
        message: expect.stringContaining('v1 compatibility: no lane claims'),
      })
    }
    const claim = spawnSync(process.execPath, [lane, '--claim-next'], {
      cwd: repo,
      encoding: 'utf8',
    })
    expect(claim.status, claim.stderr).toBe(0)
    expect(claim.stdout).toBe('')
    expect(claim.stderr).toMatch(/v1.*ordinary.*migration/i)
    expect(readFileSync(statePath, 'utf8')).toBe(before)
    expect(readFileSync(join(repo, '.tmp/merge-backlog.done'), 'utf8')).toContain('9 merged')
  },
  25000
)

it.each(['known-ci-red', 'ci-deadline-expiry', 'priority-expiry'])(
  'claimed %s finishes through the real runner and continues the unrelated LIST PR',
  (kind) => {
    const root = mkdtempSync(join(tmpdir(), 'lane-runner-')),
      repo = join(root, 'repo'),
      lane = join(repo + '.worktrees', 'queue-head/scripts/global-path-lane.mjs'),
      clock = join(root, 'clock'),
      statePath = join(root, 'lane/state.json')
    roots.push(root)
    for (const p of [join(repo, '.tmp/tools'), join(repo + '.worktrees', 'queue-head/scripts')])
      mkdirSync(p, { recursive: true })
    writeFileSync(clock, '1000000')
    const source = { pr: 1, head: 'a'.repeat(40), bodyDigest: laneHash('source') }
    const store = new LaneStore({
      path: statePath,
      now: () => Number(readFileSync(clock, 'utf8')),
      safety: () => ({ armed: true, release() {} }),
      verifyMain: () => true,
    })
    store.init()
    store.yield(source, 'registered for runner')
    writeFileSync(clock, String(1000000 + COOLDOWN_MS))
    const moduleUrl = 'file://' + resolve('scripts/lib/global-path-lane.mjs'),
      cliUrl = 'file://' + resolve('scripts/global-path-lane.mjs')
    writeFileSync(
      lane,
      `import {LaneStore, CI_MS, PRIORITY_MS, laneHash} from ${JSON.stringify(moduleUrl)};
import {laneCli} from ${JSON.stringify(cliUrl)};
import {readFileSync,writeFileSync} from 'node:fs';
const clock=${JSON.stringify(clock)}, store=new LaneStore({path:${JSON.stringify(statePath)},now:()=>Number(readFileSync(clock,'utf8')),safety:()=>({armed:true,release(){}}),verifyMain:()=>true});
try {
 const args=process.argv.slice(2);
 if(args[0]==='--fixture-outcome') {
  const source=${JSON.stringify(source)}, main='b'.repeat(40);
  if(${JSON.stringify(kind)}==='priority-expiry'){
   writeFileSync(clock,String(store.now()+PRIORITY_MS));store.availability(source);
  } else {
  const r=store.reserve(source,main,${JSON.stringify(join(root, 'attempt'))},laneHash('proof'));
  if(r.code!==0)throw Error('fixture reserve refused');
  store.bind(r.lane.generation,{pr:2,head:'c'.repeat(40),bodyDigest:laneHash('candidate'),machineDigest:laneHash('proof')});
  if(${JSON.stringify(kind)}==='ci-deadline-expiry') {
   writeFileSync(clock,String(store.now()+CI_MS));
   store.needsHuman(source,'CI/publication deadline expired',r.lane.generation);
  } else store.needsHumanGeneration(r.lane.generation,'latest CI refused');
  }
 } else {const out=laneCli(args,store);if(out)console.log(out)}
} catch(e){console.error('[global-path-lane] REFUSED: '+e.message);process.exitCode=1}
`
    )
    writeFileSync(join(repo, '.tmp/merge-backlog.txt'), '9\n')
    const marker = join(root, 'ordinary-ran')
    writeFileSync(
      join(repo, '.tmp/tools/queue-with-chain-resolve.sh'),
      `if [ "$2" = 1 ]; then node '${lane}' --fixture-outcome || exit 1; echo '[driver] STOP fixture' > "$1"; exit 1; fi\necho ordinary > '${marker}'\necho '[driver] merged' > "$1"\nexit 0\n`
    )
    let runner = readFileSync(
      resolve('tests/scripts/fixtures/global-path-lane/merge-backlog-runner.sh.txt'),
      'utf8'
    )
    // Only paths, driver transport, competing-driver port and loop bound are fixture adapters.
    runner = runner
      .replace('T=/home/chenkuichen/app/test', `T=${repo}`)
      .replace(/^others\(\).*$/m, 'others() { :; }')
      .replace('while true; do\n  pr=', 'for fixture_round in 1 2; do\n  pr=')
    const script = join(root, 'runner.sh')
    writeFileSync(script, runner)
    const r = spawnSync('bash', [script], {
      encoding: 'utf8',
      timeout: 20000,
      env: {
        ...process.env,
        MERGE_RUNNER_COORDINATION: join(root, 'coordination'),
        MERGE_RUNNER_INBOX: join(root, 'inbox'),
      },
    })
    const logdir = join(repo, '.tmp/merge-backlog-logs')
    const diagnostics =
      r.stdout +
      r.stderr +
      (existsSync(join(logdir, 'runner.log'))
        ? readFileSync(join(logdir, 'runner.log'), 'utf8')
        : '') +
      (existsSync(logdir)
        ? readdirSync(logdir)
            .filter((n) => n.startsWith('lane-call.'))
            .map((n) => {
              const file = join(logdir, n, 'err')
              return existsSync(file) ? readFileSync(file, 'utf8') : ''
            })
            .join('\n')
        : '')
    expect(r.status, diagnostics).toBe(0)
    expect(readFileSync(marker, 'utf8')).toBe('ordinary\n')
    const state = store.inspect().state
    expect(state.entries[0]).toMatchObject({
      status: 'needs-human',
      attempts: kind === 'priority-expiry' ? 0 : 1,
      claim: null,
    })
    expect(state.active).toBeNull()
    expect(readFileSync(join(repo, '.tmp/merge-backlog.done'), 'utf8')).toContain('9 merged')
  },
  25000
)
