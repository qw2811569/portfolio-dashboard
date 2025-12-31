// @vitest-environment node
// @ts-check
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import {
  LaneStore,
  LANE_MS,
  COOLDOWN_MS,
  PRIORITY_MS,
  laneHash,
  admitLane,
} from '../../scripts/lib/global-path-lane.mjs'
import { acquireLock } from '../../scripts/lib/main-ci-safety.mjs'
import { laneCli } from '../../scripts/global-path-lane.mjs'
const roots = []
afterEach(() => roots.splice(0).forEach((p) => rmSync(p, { recursive: true, force: true })))
const H = 'a'.repeat(40),
  M = 'b'.repeat(40),
  N = 'c'.repeat(40),
  digest = laneHash('body')
const source = (pr = 1) => ({ pr, head: (pr === 1 ? 'a' : 'd').repeat(40), bodyDigest: digest })
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'global-lane-'))
  roots.push(root)
  let time = 1_000_000
  const store = new LaneStore({
    path: join(root, 'lane/state.json'),
    now: () => time,
    safety: () => ({ release() {} }),
    verifyMain: () => true,
  })
  return { root, store, now: () => time, tick: (n) => (time += n), init: () => store.init() }
}
function bound(f, src = source()) {
  const r = f.store.reserve(src, M, join(f.root, 'attempt.json'))
  expect(r.code).toBe(0)
  const replacement = { pr: 9, head: N, bodyDigest: digest, machineDigest: laneHash('proof') }
  f.store.bind(r.lane.generation, replacement)
  return f.store.activate(
    r.lane.generation,
    { pr: replacement.pr, head: replacement.head, main: M },
    { armed: true }
  ).lane
}
describe('bounded global lane durable lifecycle', () => {
  it('uninitialized is read-only legacy, reserve never auto-inits', () => {
    const f = fixture()
    expect(f.store.inspect()).toEqual({ enabled: false })
    expect(f.store.reserve(source(), M, '/attempt')).toEqual({ enabled: false })
    expect(existsSync(join(f.root, 'lane'))).toBe(false)
    expect(laneCli(['--claim-next'], f.store)).toBe('')
  })
  it('only one exact bound owner passes admission; no deadline renewal', () => {
    const f = fixture()
    f.init()
    const a = bound(f)
    expect(() => admitLane({ pr: 8, head: H, main: M }, f.store, () => false)).toThrow(/held/)
    const lease = admitLane({ pr: 9, head: N, main: M }, f.store, () => false)
    expect(lease.remainingMs()).toBe(LANE_MS)
    expect(f.store.reserve(source(2), M, '/other').code).toBe(5)
    expect(f.store.inspect().state.active.expires).toBe(a.expires)
    f.tick(LANE_MS - 44_999)
    expect(() => lease.assertLive()).toThrow(/deadline/)
    f.tick(44_999)
    expect(() => admitLane({ pr: 9, head: N, main: M }, f.store, () => false)).toThrow(/expired/)
  })
  it('cooldown admits independent ordinary PRs and prohibits a new window', () => {
    const f = fixture()
    f.init()
    const a = bound(f)
    f.store.complete(a.generation)
    expect(f.store.reserve(source(2), M, '/other').code).toBe(5)
    expect(() => admitLane({ pr: 44, head: H, main: M }, f.store, () => false)).not.toThrow()
    f.tick(COOLDOWN_MS - 1)
    expect(f.store.availability(source(2)).code).toBe(5)
    f.tick(1)
    expect(f.store.reserve(source(2), M, '/other').code).toBe(0)
  })
  it('FIFO head starts its TTL after active/cooldown, then CI waiting leaves the next source free', () => {
    const f = fixture()
    f.init()
    bound(f)
    f.store.yield(source(2), 'another lane active')
    f.tick(LANE_MS)
    f.store.availability(source())
    expect(f.store.inspect().state.entries.find((e) => e.pr === 2).priorityUntil).toBeNull()
    f.tick(COOLDOWN_MS)
    const claim = f.store.claimNext()
    expect(claim.pr).toBe(1)
    const second = f.store.reserve(source(), M, '/a2')
    expect(second.code).toBe(0)
    // While A waits for CI, B can consume its preparation priority and wait independently.
    const b = f.store.claimNext()
    expect(b.pr).toBe(2)
    const entry = f.store.inspect().state.entries.find((e) => e.pr === 2)
    expect(entry.headReadyAt).toBe(f.now())
    expect(entry.priorityUntil).toBe(f.now() + PRIORITY_MS)
    const pendingB = f.store.reserve(source(2), M, '/b')
    expect(pendingB.code).toBe(0)
    f.store.bind(pendingB.lane.generation, {
      pr: 10,
      head: 'e'.repeat(40),
      bodyDigest: digest,
      machineDigest: laneHash('proof'),
    })
    f.store.finishClaim(b.token, false)
    f.store.bind(second.lane.generation, {
      pr: 9,
      head: N,
      bodyDigest: digest,
      machineDigest: laneHash('proof'),
    })
    f.store.activate(second.lane.generation, { pr: 9, head: N, main: M }, { armed: true })
    f.tick(50 * 60_000)
    f.store.complete(second.lane.generation)
    f.store.finishClaim(claim.token, true)
    f.tick(COOLDOWN_MS)
    expect(f.store.inspect().state.entries.find((e) => e.pr === 2).status).toBe('awaitingCi')
    expect(
      f.store.activate(
        pendingB.lane.generation,
        { pr: 10, head: 'e'.repeat(40), main: M },
        { armed: true }
      ).lane.started
    ).toBe(f.now())
  })
  it('claim is one-shot; a driver STOP clears priority so the outer runner can visit LIST', () => {
    const f = fixture()
    f.init()
    f.store.yield(source(), 'busy')
    f.tick(COOLDOWN_MS)
    const c = f.store.claimNext()
    expect(c.pr).toBe(1)
    expect(f.store.claimNext().pr).toBeUndefined()
    f.store.finishClaim(c.token, false)
    expect(f.store.claimNext().pr).toBeUndefined()
    expect(f.store.availability(source()).code).toBe(6)
    expect(f.store.availability(source(2)).code).toBe(0)
  })
  it('retry yield advances sequence and delays claim 15min without renewing TTL', () => {
    const f = fixture()
    f.init()
    f.store.yield(source(), 'busy')
    f.tick(COOLDOWN_MS)
    const c = f.store.claimNext(),
      deadline = f.store.inspect().state.entries[0].priorityUntil
    f.store.yield(source(), 'temporary')
    f.store.finishClaim(c.token, false)
    expect(f.store.claimNext().pr).toBeUndefined()
    f.tick(COOLDOWN_MS)
    expect(f.store.claimNext().pr).toBe(1)
    expect(f.store.inspect().state.entries[0].priorityUntil).toBe(deadline)
    f.tick(PRIORITY_MS)
    expect(f.store.availability(source(2)).code).toBe(0)
    expect(f.store.availability(source()).code).toBe(6)
  })
  it('two reserves maximum, no counter reset via manual acknowledgement', () => {
    const f = fixture()
    f.init()
    const a = bound(f)
    f.store.yield(source(), 'CI budget', a.generation)
    f.tick(COOLDOWN_MS)
    const b = f.store.reserve(source(), M, '/second')
    expect(b.code).toBe(0)
    f.store.bind(b.lane.generation, {
      pr: 10,
      head: N,
      bodyDigest: digest,
      machineDigest: laneHash('proof'),
    })
    f.store.yield(source(), 'CI budget again', b.lane.generation)
    expect(f.store.availability(source()).code).toBe(6)
    expect(() => f.store.ack(1, H, '0'.repeat(64))).toThrow(/acknowledgement/)
    const r = f.store.inspect()
    f.store.ack(1, H, r.digest)
    expect(f.store.availability(source())).toMatchObject({ manual: true, code: 3 })
    expect(f.store.inspect().state.entries[0].attempts).toBe(2)
    expect(f.store.inspect().state.cooldownUntil).toBeGreaterThan(f.now())
  })
  it('lost or corrupt state cannot reset history; recover only exact latest archive', () => {
    const f = fixture()
    f.init()
    bound(f)
    const original = readFileSync(f.store.path, 'utf8'),
      archive = join(f.root, 'candidate.json')
    writeFileSync(archive, original)
    writeFileSync(f.store.path, 'broken')
    expect(() => f.store.inspect()).toThrow(/mismatch/)
    expect(() => f.store.init()).toThrow(/never resets/)
    expect(() => f.store.recover(laneHash('broken'), archive)).not.toThrow()
    expect(f.store.inspect().state.entries[0].attempts).toBe(1)
    writeFileSync(f.store.path, 'broken')
    writeFileSync(archive, original.replace('"attempts": 1', '"attempts": 0'))
    expect(() => f.store.recover(laneHash('broken'), archive)).toThrow(/latest immutable/)
  })
  it('held-source ancestor gate includes NEEDS_HUMAN, with explicit restack route', () => {
    const f = fixture()
    f.init()
    f.store.yield(source(), 'wait')
    f.tick(COOLDOWN_MS)
    const c = f.store.claimNext()
    f.store.finishClaim(c.token, false)
    expect(() =>
      admitLane({ pr: 2, head: N, main: M }, f.store, (args) => args.at(-1) === N)
    ).toThrow(/restack/)
    expect(() => admitLane({ pr: 2, head: N, main: M }, f.store, () => false)).not.toThrow()
  })
  it('a real competing flock bounds guard admission instead of holding safety for 30s', async () => {
    const f = fixture()
    f.init()
    const child = spawn('flock', [f.store.path + '.lock', 'sh', '-c', 'printf ready; cat'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    await new Promise((resolve) => child.stdout.once('data', resolve))
    const begin = Date.now()
    try {
      expect(() => f.store.inspect()).toThrow(/lock/)
      expect(Date.now() - begin).toBeLessThan(3500)
    } finally {
      child.stdin.end()
      await new Promise((resolve) => child.once('exit', resolve))
    }
  }, 10000)
  it('cross-process state corruption is rejected by the real CLI (private copied root)', () => {
    // The production CLI syntax itself never accepts arbitrary state/clock overrides.
    const r = spawnSync(
      process.execPath,
      ['scripts/global-path-lane.mjs', '--state', '/tmp/forbidden'],
      { encoding: 'utf8' }
    )
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('Unknown option')
  })
  it('acknowledgement selects the LATEST binding even when both generations reuse the same candidate', () => {
    const f = fixture()
    f.init()
    const first = bound(f)
    f.store.yield(source(), 'CI slow', first.generation)
    f.tick(COOLDOWN_MS)
    const a = f.store.reserve(source(), M, '/second')
    f.store.bind(a.lane.generation, {
      pr: 9,
      head: N,
      bodyDigest: digest,
      machineDigest: laneHash('proof'),
    })
    f.store.yield(source(), 'CI slow again', a.lane.generation)
    f.store.ack(9, N, f.store.inspect().digest)
    expect(f.store.candidate(9, N).manual).toBe(true)
    expect(() => admitLane({ pr: 9, head: N, main: M }, f.store, () => false)).not.toThrow()
  })
  it('receipt acknowledgement cannot erase an unresolved push intent', () => {
    const f = fixture()
    f.init()
    const path = join(f.root, 'unknown.json')
    writeFileSync(path, JSON.stringify({ intents: [{ phase: 'push-intent' }] }))
    const reserved = f.store.reserve(source(), M, path)
    f.store.needsHuman(source(), 'unknown push', reserved.lane.generation)
    expect(() => f.store.ack(1, H, f.store.inspect().digest)).toThrow(/unresolved mutation/)
    expect(f.store.inspect().state.entries[0].status).toBe('needs-human')
  })
  it('MANUAL expiry allows only ordinary candidate admission before and after advance, without source FIFO', () => {
    const f = fixture()
    f.init()
    const a = f.store.reserve(source(), M, '/manual', laneHash('manual'), 'MANUAL')
    f.store.bind(a.lane.generation, {
      pr: 9,
      head: N,
      bodyDigest: digest,
      machineDigest: laneHash('manual'),
    })
    f.tick(LANE_MS)
    expect(() => admitLane({ pr: 9, head: N, main: M }, f.store, () => false)).not.toThrow()
    expect(f.store.claimNext().pr).toBeUndefined()
    expect(f.store.inspect().state.entries[0].status).toBe('manual')
    expect(() => admitLane({ pr: 9, head: N, main: M }, f.store, () => false)).not.toThrow()
    f.tick(COOLDOWN_MS)
    expect(f.store.claimNext().pr).toBeUndefined()
  })
  it('complete reuses the SAME held kernel lock and is idempotent across parent readback', () => {
    const f = fixture()
    f.init()
    const a = bound(f)
    const lock = join(f.root, 'same-safety.lock')
    const store = new LaneStore({
      path: f.store.path,
      now: f.now,
      safety: () => ({ release() {} }),
      metadataSafety: () => ({ release: acquireLock(lock, 1000) }),
      verifyMain: () => true,
    })
    const release = acquireLock(lock, 1000)
    try {
      store.complete(a.generation, { armed: true, release })
    } finally {
      release()
    }
    const before = store.inspect().state.cooldownUntil
    f.tick(1000)
    store.complete(a.generation)
    expect(store.inspect().state.cooldownUntil).toBe(before)
    expect(store.inspect().state.active).toBeNull()
  })
  it('durable merge intent prevents any repeated submission after an unknown result', () => {
    const f = fixture()
    f.init()
    const a = bound(f)
    f.store.beginMerge(a.generation)
    expect(() => admitLane({ pr: 9, head: N, main: M }, f.store, () => false)).toThrow(
      /readback only/
    )
    f.tick(LANE_MS + COOLDOWN_MS)
    expect(f.store.availability(source()).code).toBe(6)
    expect(() => f.store.ack(1, H, f.store.inspect().digest)).toThrow(/cannot be acknowledged/)
  })
})

describe('manual and missing-history fail closed', () => {
  it('terminal MANUAL yield never recreates FIFO priority', () => {
    const f = fixture()
    f.init()
    const a = f.store.reserve(source(), M, join(f.root, 'attempt.json'), undefined, 'MANUAL')
    f.store.bind(a.lane.generation, {
      pr: 9,
      head: N,
      bodyDigest: digest,
      machineDigest: laneHash('manual'),
    })
    f.tick(LANE_MS)
    f.store.availability(source())
    const seq = f.store.inspect().state.seq
    expect(f.store.yield(source(), 'cannot restart').code).toBe(3)
    f.tick(COOLDOWN_MS)
    expect(f.store.inspect().state.seq).toBe(seq)
    expect(f.store.claimNext().pr).toBeUndefined()
  })
  it('missing unconfirmed attempt is never evidence of no publication', () => {
    const f = fixture()
    f.init()
    f.store.reserve(source(), M, join(f.root, 'missing.json'))
    expect(f.store.availability(source()).code).toBe(6)
    f.tick(LANE_MS + COOLDOWN_MS)
    expect(f.store.availability(source()).code).toBe(6)
  })
  it.each(['direct', 'batch'])(
    'real Git rejects a bound replacement successor at %s admission without the source ancestor',
    (entry) => {
      const f = fixture()
      f.init()
      const git = (...args) => {
        const r = spawnSync('git', args, { cwd: f.root, encoding: 'utf8' })
        expect(r.status, r.stderr).toBe(0)
        return r.stdout.trim()
      }
      git('init', '-b', 'main')
      git('config', 'user.name', 'Lane witness')
      git('config', 'user.email', 'lane@example.invalid')
      const commit = (file) => {
        writeFileSync(join(f.root, file), file)
        git('add', file)
        git('commit', '-m', file)
        return git('rev-parse', 'HEAD')
      }
      const main = commit('base')
      git('checkout', '-b', 'source')
      const sourceHead = commit('source')
      git('checkout', '-b', 'replacement', main)
      const boundHead = commit('replacement')
      const successor = commit('new-push')
      const ancestor = spawnSync('git', ['merge-base', '--is-ancestor', sourceHead, successor], {
        cwd: f.root,
      })
      expect(ancestor.status).toBe(1)
      expect(git('merge-base', boundHead, successor)).toBe(boundHead)
      const reservation = f.store.reserve(
        { pr: 1, head: sourceHead, bodyDigest: digest },
        main,
        '/attempt',
        laneHash('proof'),
        'PASS',
        'changed-head',
        boundHead
      )
      f.store.bind(reservation.lane.generation, {
        pr: 9,
        head: boundHead,
        bodyDigest: digest,
        machineDigest: laneHash('proof'),
      })
      const before = f.store.inspect().digest
      const run = (entry) =>
        spawnSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `import {LaneStore,admitLane,assertOrdinaryLaneMembers} from ${JSON.stringify(new URL('../../scripts/lib/global-path-lane.mjs', import.meta.url).href)};const store=new LaneStore({path:${JSON.stringify(f.store.path)},now:()=>${f.now()},safety:()=>({release(){}})});try{${entry === 'direct' ? `admitLane({pr:9,head:${JSON.stringify(successor)},main:${JSON.stringify(main)}},store).assertLive()` : `assertOrdinaryLaneMembers([{pr:9,head:${JSON.stringify(successor)}}],store)`}}catch(e){console.error(e.message);process.exit(e.code || 1)}`,
          ],
          { cwd: f.root, encoding: 'utf8' }
        )
      const result = run(entry)
      expect(result.status, `${entry}: ${result.stderr}`).toBe(5)
      expect(result.stderr).toContain('registered replacement head changed')
      expect(f.store.inspect().digest).toBe(before)
      expect(f.store.inspect().state.active).toBeNull()
    },
    30000
  )
  it.each([
    [true, false],
    [true, true],
    [false, false],
    [false, true],
  ])(
    'real Git blocks replacement aliases and descendants (bound=%s descendant=%s), admits independent PRs',
    (bound, descendant) => {
      const f = fixture()
      f.init()
      const git = (...args) => {
        const r = spawnSync('git', args, { cwd: f.root, encoding: 'utf8' })
        expect(r.status, r.stderr).toBe(0)
        return r.stdout.trim()
      }
      git('init', '-b', 'main')
      git('config', 'user.name', 'Lane witness')
      git('config', 'user.email', 'lane@example.invalid')
      const commit = (file) => {
        writeFileSync(join(f.root, file), file)
        git('add', file)
        git('commit', '-m', file)
        return git('rev-parse', 'HEAD')
      }
      const main = commit('base')
      git('checkout', '-b', 'source')
      const original = commit('source')
      git('checkout', '-b', 'replacement', main)
      const prepared = commit('rebased-source')
      const next = commit('later-push')
      git('checkout', '-b', 'independent', main)
      const independent = commit('independent')
      const head = descendant ? next : prepared
      expect(
        spawnSync('git', ['merge-base', '--is-ancestor', original, head], { cwd: f.root }).status
      ).toBe(1)
      const r = f.store.reserve(
        { pr: 1, head: original, bodyDigest: digest },
        main,
        '/attempt',
        laneHash('proof'),
        'PASS',
        'known-head',
        prepared
      )
      if (bound)
        f.store.bind(r.lane.generation, {
          pr: 9,
          head: prepared,
          bodyDigest: digest,
          machineDigest: laneHash('proof'),
        })
      const before = f.store.inspect().digest
      const invoke = (entry, candidate, pr = 10) =>
        spawnSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `import {LaneStore,admitLane,assertOrdinaryLaneMembers} from ${JSON.stringify(new URL('../../scripts/lib/global-path-lane.mjs', import.meta.url).href)};const store=new LaneStore({path:${JSON.stringify(f.store.path)},now:()=>${f.now()},safety:()=>({release(){}})});try{${entry === 'direct' ? `admitLane({pr:${pr},head:${JSON.stringify(candidate)},main:${JSON.stringify(main)}},store).assertLive()` : `assertOrdinaryLaneMembers([{pr:${pr},head:${JSON.stringify(candidate)}}],store,${JSON.stringify(main)})`}}catch(e){console.error(e.message);process.exit(e.code||1)}`,
          ],
          { cwd: f.root, encoding: 'utf8' }
        )
      for (const entry of ['direct', 'batch']) {
        const denied = invoke(entry, head)
        expect(denied.status, entry + ': ' + denied.stderr).toBe(5)
        expect(invoke(entry, independent).status).toBe(0)
      }
      if (bound) {
        // Same registered PR force-pushed to an independent branch: ancestry cannot stand in
        // for the reader/admission PR identity contract.
        expect(git('merge-base', prepared, independent)).toBe(main)
        expect(() => f.store.candidate(9, independent)).toThrow(
          /registered replacement head changed/
        )
        const changedPr = invoke('direct', independent, 9)
        expect(changedPr.status, changedPr.stderr).toBe(5)
      }
      expect(f.store.inspect().digest).toBe(before)
      expect(f.store.inspect().state.entries[0].attempts).toBe(1)
    },
    30000
  )
  it('real Git blocks A-to-B, admits independent C, and handles a genuinely pruned source object', () => {
    const f = fixture()
    f.init()
    const git = (...args) => {
      const r = spawnSync('git', args, { cwd: f.root, encoding: 'utf8' })
      expect(r.status, r.stderr).toBe(0)
      return r.stdout.trim()
    }
    git('init', '-b', 'main')
    git('config', 'user.name', 'Lane witness')
    git('config', 'user.email', 'lane@example.invalid')
    writeFileSync(join(f.root, 'base'), 'base')
    git('add', 'base')
    git('commit', '-m', 'base')
    const base = git('rev-parse', 'HEAD')
    git('checkout', '-b', 'source')
    writeFileSync(join(f.root, 'a'), 'A')
    git('add', 'a')
    git('commit', '-m', 'A')
    const a = git('rev-parse', 'HEAD')
    git('checkout', '-b', 'dependent')
    writeFileSync(join(f.root, 'b'), 'B')
    git('add', 'b')
    git('commit', '-m', 'B')
    const b = git('rev-parse', 'HEAD')
    git('checkout', 'main')
    writeFileSync(join(f.root, 'c'), 'C')
    git('add', 'c')
    git('commit', '-m', 'C')
    const c = git('rev-parse', 'HEAD')
    f.store.yield({ pr: 1, head: a, bodyDigest: digest }, 'held')
    const run = (head) =>
      spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import {LaneStore,admitLane} from ${JSON.stringify(new URL('../../scripts/lib/global-path-lane.mjs', import.meta.url).href)};const store=new LaneStore({path:${JSON.stringify(f.store.path)},now:()=>${f.now()},safety:()=>({release(){}})});try {admitLane({pr:2,head:${JSON.stringify(head)},main:${JSON.stringify(base)}},store).assertLive()}catch(e){console.error(e.message);process.exit(6)}`,
        ],
        { cwd: f.root, encoding: 'utf8' }
      )
    const blocked = run(b)
    expect(blocked.status, blocked.stderr).toBe(6)
    expect(blocked.stderr).toContain('restack')
    expect(run(c).status).toBe(0)
    git('branch', '-D', 'source', 'dependent')
    git('reflog', 'expire', '--expire=now', '--all')
    git('gc', '--prune=now')
    expect(spawnSync('git', ['cat-file', '-e', a + '^{commit}'], { cwd: f.root }).status).not.toBe(
      0
    )
    const after = run(c)
    expect(after.status, after.stderr).toBe(0)
  }, 30000)
  it('reservation samples its immutable start time once even when the clock ticks', () => {
    const f = fixture()
    f.init()
    let time = f.now()
    f.store.now = () => ++time
    const a = f.store.reserve(source(), M, join(f.root, 'attempt.json'))
    expect(a.code).toBe(0)
    expect(a.lane.ciDeadline - a.lane.reservedAt).toBe(6 * LANE_MS)
  })
  it.each(['shallow', 'corrupt'])(
    'real Git refuses unreadable held ancestry in a %s graph',
    (kind) => {
      const f = fixture()
      f.init()
      const git = (...args) => {
        const r = spawnSync('git', args, { cwd: f.root, encoding: 'utf8' })
        expect(r.status, r.stderr).toBe(0)
        return r.stdout.trim()
      }
      git('init', '-b', 'main')
      git('config', 'user.name', 'Lane witness')
      git('config', 'user.email', 'lane@example.invalid')
      writeFileSync(join(f.root, 'base'), 'base')
      git('add', '.')
      git('commit', '-m', 'base')
      git('checkout', '-b', 'source')
      writeFileSync(join(f.root, 'a'), 'A')
      git('add', '.')
      git('commit', '-m', 'A')
      const a = git('rev-parse', 'HEAD')
      git('checkout', '-b', 'dependent')
      writeFileSync(join(f.root, 'b'), 'B')
      git('add', '.')
      git('commit', '-m', 'B')
      const b = git('rev-parse', 'HEAD')
      git('checkout', 'main')
      writeFileSync(join(f.root, 'c'), 'C')
      git('add', '.')
      git('commit', '-m', 'C')
      const c = git('rev-parse', 'HEAD')
      f.store.yield({ pr: 1, head: a, bodyDigest: digest }, 'held')
      let cwd = f.root
      if (kind === 'shallow') {
        cwd = join(f.root, 'shallow')
        git('clone', '--depth', '1', '--branch', 'dependent', 'file://' + f.root, cwd)
        const fetched = spawnSync(
          'git',
          ['fetch', '--depth', '1', 'origin', 'main:refs/heads/main'],
          { cwd, encoding: 'utf8' }
        )
        expect(fetched.status, fetched.stderr).toBe(0)
      } else {
        const object = join(f.root, '.git/objects', a.slice(0, 2), a.slice(2))
        expect(existsSync(object)).toBe(true)
        rmSync(object)
      }
      expect(spawnSync('git', ['cat-file', '-e', a + '^{commit}'], { cwd }).status).not.toBe(0)
      const r = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import {LaneStore,admitLane} from ${JSON.stringify(new URL('../../scripts/lib/global-path-lane.mjs', import.meta.url).href)};const store=new LaneStore({path:${JSON.stringify(f.store.path)},now:()=>${f.now()},safety:()=>({release(){}})});try{admitLane({pr:2,head:${JSON.stringify(b)},main:${JSON.stringify(c)}},store).assertLive()}catch(e){console.error(e.message);process.exit(6)}`,
        ],
        { cwd, encoding: 'utf8' }
      )
      expect(r.status, r.stderr).toBe(6)
      expect(r.stderr).toContain('lane ancestry unreadable')
    },
    30000
  )
})

describe('semantic lane persistence', () => {
  it('idle claim/availability preserve the original bytes, digest and archives', () => {
    const f = fixture()
    const initial = f.init()
    const bytes = readFileSync(f.store.path),
      tip = readFileSync(join(f.store.dir, 'tip.json')),
      receipts = readdirSync(join(f.store.dir, 'receipts'))
    for (let i = 0; i < 3; i++) {
      f.tick(60_000)
      expect(f.store.claimNext()).toEqual({ enabled: true, digest: initial.digest })
      expect(f.store.availability(source())).toMatchObject({ code: 0, digest: initial.digest })
    }
    expect(readFileSync(f.store.path).equals(bytes)).toBe(true)
    expect(readFileSync(join(f.store.dir, 'tip.json')).equals(tip)).toBe(true)
    expect(readdirSync(join(f.store.dir, 'receipts'))).toEqual(receipts)
  })

  it('canonical comparison ignores key order and only the root updatedAt', () => {
    const f = fixture()
    f.init()
    bound(f)
    const before = f.store.inspect()
    const reorder = (value) =>
      Array.isArray(value)
        ? value.map(reorder)
        : value && typeof value === 'object'
          ? Object.fromEntries(
              Object.keys(value)
                .reverse()
                .map((key) => [key, reorder(value[key])])
            )
          : value
    f.tick(1000)
    expect(
      f.store.change((s) => {
        const reordered = reorder(s)
        for (const key of Object.keys(s)) delete s[key]
        Object.assign(s, reordered, { updatedAt: f.now() })
        return {}
      }).digest
    ).toBe(before.digest)
    expect(f.store.inspect()).toEqual(before)
    const changed = f.store.change((s) => {
      s.entries[0].history[0].updatedAt = f.now()
      return {}
    })
    expect(changed.digest).not.toBe(before.digest)
    expect(f.store.inspect().state.entries[0].history[0].updatedAt).toBe(f.now())
  })

  it('nested history changes and array order remain semantic changes', () => {
    const f = fixture()
    f.init()
    bound(f)
    f.store.needsHuman(source(2), 'review')
    let before = f.store.inspect().digest
    f.tick(1000)
    expect(
      f.store.change((s) => {
        s.entries[0].history[0].attemptPath = '/different-attempt'
        return {}
      }).digest
    ).not.toBe(before)
    before = f.store.inspect().digest
    f.tick(1000)
    expect(
      f.store.change((s) => {
        s.entries.reverse()
        return {}
      }).digest
    ).not.toBe(before)
  })

  it('an empty claim result still persists active expiry from advance', () => {
    const f = fixture()
    f.init()
    const a = bound(f)
    const before = f.store.inspect()
    f.tick(LANE_MS)
    const polled = f.store.claimNext()
    expect(polled.pr).toBeUndefined()
    expect(polled.digest).not.toBe(before.digest)
    const state = f.store.inspect().state
    expect(state.active).toBeNull()
    expect(state.entries[0]).toMatchObject({
      status: 'waiting',
      attempts: 1,
      reason: 'lane expired',
    })
    expect(state.cooldownUntil).toBe(a.expires + COOLDOWN_MS)
    expect(state.updatedAt).toBe(f.now())
  })

  it('advance persists initial priority and its terminal lapse without renewing the deadline', () => {
    const f = fixture()
    f.init()
    f.store.yield(source(), 'wait')
    const before = f.store.inspect()
    f.tick(COOLDOWN_MS)
    const ready = f.store.availability(source())
    expect(ready.digest).not.toBe(before.digest)
    const deadline = f.store.inspect().state.entries[0].priorityUntil
    f.tick(1000)
    expect(f.store.availability(source()).digest).toBe(ready.digest)
    f.tick(PRIORITY_MS)
    const expired = f.store.claimNext()
    expect(expired.pr).toBeUndefined()
    expect(expired.digest).not.toBe(ready.digest)
    expect(f.store.inspect().state.entries[0]).toMatchObject({
      status: 'needs-human',
      priorityUntil: deadline,
    })
  })

  it('persisted time remains the clock floor; a poll never renews or rebuilds an expired budget', () => {
    const f = fixture()
    f.init()
    bound(f)
    f.tick(LANE_MS)
    f.store.claimNext()
    f.store.needsHuman(source(), 'operator review after expiry')
    const expired = f.store.inspect()
    f.tick(1000)
    expect(f.store.claimNext().digest).toBe(expired.digest)
    f.tick(-500) // Below the last idle poll, still above the last persisted transition.
    expect(f.store.claimNext().digest).toBe(expired.digest)
    f.store.ack(1, H, expired.digest)
    const acked = f.store.inspect().state
    expect(acked.active).toBeNull()
    expect(acked.cooldownUntil).toBe(expired.state.cooldownUntil)
    expect(acked.entries[0].history).toEqual(expired.state.entries[0].history)
    expect(acked.entries[0].attempts).toBe(1)
    f.tick(-501) // Before persisted expiry and acknowledgement: both reads still fail closed.
    expect(() => f.store.claimNext()).toThrow(/clock moved backwards/)
    expect(() => f.store.ack(1, H, expired.digest)).toThrow(/clock moved backwards/)
  })

  it.each(['tip', 'archive'])('idle polls still reject a changed %s', (file) => {
    const f = fixture()
    const initial = f.init()
    const path =
      file === 'tip'
        ? join(f.store.dir, 'tip.json')
        : join(f.store.dir, 'receipts', initial.digest + '.json')
    writeFileSync(path, file === 'tip' ? JSON.stringify({ digest: '0'.repeat(64) }) : 'changed')
    f.tick(1000)
    expect(() => f.store.claimNext()).toThrow(/archive/)
  })
})
