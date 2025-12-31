/** Offline witness; all state/locks are private. Only base-source Git reads, no merge transport. */
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  cpSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { LaneStore, laneHash, admitLane } from '../../../../scripts/lib/global-path-lane.mjs'

const root = mkdtempSync(join(tmpdir(), 'ci-wait-witness-'))
const repoRoot = new URL('../../../../', import.meta.url)
const baseSourceHash = '89ab47022d59187961b40738c89a3b344c9bee6b31897480a050a5f0e2500574'
const main = 'b'.repeat(40),
  hour = 60 * 60_000
let time = Date.parse('2026-11-07T03:12:46+08:00')
const source = { pr: 1658, head: 'a'.repeat(40), bodyDigest: laneHash('source') }
const candidate = {
  pr: 1659,
  head: 'c'.repeat(40),
  bodyDigest: laneHash('candidate'),
  machineDigest: laneHash('proof'),
}
const ports = (name) => ({
  path: join(root, name, 'state.json'),
  now: () => time,
  safety: () => ({ armed: true, release() {} }),
  lock: () => () => {},
  verifyMain: () => true,
})
function prepare(store, src = source, replacement = candidate, request = 'first') {
  const r = store.reserve(
    src,
    main,
    join(root, 'attempt'),
    laneHash('proof'),
    'PASS',
    request,
    replacement.head
  )
  assert.equal(r.code, 0, 'independent CI waits must coexist')
  store.bind(r.lane.generation, replacement)
  return r.lane.generation
}
function activate(store, generation, replacement = candidate) {
  const gate = admitLane(
    { pr: replacement.pr, head: replacement.head, main, preflight: true, generation },
    store,
    () => false
  )
  gate.activate({ armed: true })
  gate.assertLive()
  return store.inspect().state.active
}
const results = []
const requested = process.argv[2]?.startsWith('--') ? undefined : process.argv[2]
function copyDependencies(lib) {
  mkdirSync(lib)
  for (const name of [
    'main-ci-safety.mjs',
    'strict-json-projection.mjs',
    'gh-read-errors.mjs',
    'ci-verify-local-steps.mjs',
  ])
    cpSync(new URL('scripts/lib/' + name, repoRoot), join(lib, name))
  // The safety/step helpers import this sibling from ../; preserve that layout.
  cpSync(
    new URL('scripts/ci-reuse-pr-verification.mjs', repoRoot),
    join(lib, '..', 'ci-reuse-pr-verification.mjs')
  )
}
async function loadBase() {
  const flag = process.argv.indexOf('--base-lane')
  const sealed = new URL('base-c8575b21c.mjs', import.meta.url)
  let bytes
  if (flag >= 0) {
    assert.ok(process.argv[flag + 1], '--base-lane requires a source file')
    bytes = readFileSync(process.argv[flag + 1])
  } else if (existsSync(sealed)) bytes = readFileSync(sealed)
  else {
    const read = spawnSync('git', ['show', 'c8575b21c:scripts/lib/global-path-lane.mjs'], {
      cwd: repoRoot,
      encoding: 'utf8',
    })
    assert.equal(read.error?.code, undefined, 'base source Git read must succeed')
    assert.equal(read.status, 0, 'base c8575b21c source must be available')
    bytes = Buffer.from(read.stdout)
  }
  assert.equal(laneHash(bytes), baseSourceHash, 'replay must use the exact c8575b21c lane source')
  const lib = join(root, 'base-lib')
  copyDependencies(lib)
  writeFileSync(join(lib, 'lane.mjs'), bytes)
  return import(pathToFileURL(join(lib, 'lane.mjs')).href)
}
const run = (name, fn) => {
  if (!requested || name === requested) {
    fn()
    results.push(name)
  }
}
try {
  run('150m', () => {
    const store = new LaneStore(ports('slow'))
    store.init()
    const generation = prepare(store),
      start = time
    assert.equal(store.inspect().state.active, null)
    time += 150 * 60_000
    assert.equal(store.claimNext().pr, undefined)
    assert.equal(
      store.inspect().state.entries[0].status,
      'awaitingCi',
      'slow CI must not consume merge windows'
    )
    const active = activate(store, generation)
    assert.equal(active.started, start + 150 * 60_000)
    assert.equal(active.expires, time + hour)
  })
  run('parallel', () => {
    const store = new LaneStore(ports('parallel'))
    store.init()
    const a = prepare(store),
      other = { pr: 20, head: 'd'.repeat(40), bodyDigest: laneHash('other') }
    const replacement = { ...candidate, pr: 21, head: 'e'.repeat(40) }
    const b = prepare(store, other, replacement, 'other')
    const active = activate(store, b, replacement)
    assert.equal(store.candidate(candidate.pr, candidate.head).phase, 'awaitingCi')
    store.needsHuman(source, 'known CI red', a)
    assert.deepEqual(store.inspect().state.active, active)
    assert.throws(() => activate(store, a), /generation changed/)
  })
  run('budget', () => {
    const store = new LaneStore(ports('budget'))
    store.init()
    const a = prepare(store)
    store.yield(source, 'known drift', a)
    time += 15 * 60_000
    const restarted = new LaneStore(ports('budget')),
      b = prepare(restarted, source, candidate, 'second')
    assert.equal(restarted.inspect().state.entries[0].attempts, 2, 'cumulative budget cannot reset')
    restarted.yield(source, 'known drift', b)
    time += 15 * 60_000
    assert.equal(restarted.reserve(source, main, '/third', laneHash('proof')).code, 6)
  })
  run('unknown', () => {
    const store = new LaneStore(ports('unknown'))
    store.init()
    const generation = prepare(store)
    activate(store, generation)
    store.beginMerge(generation, { armed: true })
    assert.throws(() => store.beginMerge(generation, { armed: true }), /intent/)
    assert.equal(store.availability(source).code, 6)
  })
  run('migration', () => {
    const store = new LaneStore(ports('migration'))
    store.init()
    const first = prepare(store)
    store.yield(source, 'known drift', first)
    time += 15 * 60_000
    prepare(store, source, candidate, 'second')
    const state = store.inspect().state,
      entry = state.entries[0]
    state.schema = 'global-path-lane/v1'
    entry.status = 'needs-human'
    for (const history of entry.history) {
      history.started = history.reservedAt
      history.expires = history.started + hour
      for (const key of [
        'reservedAt',
        'ciDeadline',
        'requestId',
        'mergeStartedAt',
        'mergeExpires',
        'candidateHead',
      ])
        delete history[key]
    }
    const digest = store.persist(state),
      bytes = readFileSync(store.path, 'utf8')
    assert.equal(store.inspect().state.schema, 'global-path-lane/v1')
    assert.throws(() => store.reserve(source, main, '/new'), /explicit reviewed migration/)
    assert.throws(() => store.migrate(laneHash('stale')), /acknowledgement/)
    assert.equal(readFileSync(store.path, 'utf8'), bytes)
    store.migrate(digest)
    assert.equal(store.inspect().state.schema, 'global-path-lane/v2')
    assert.deepEqual(store.inspect().state.entries, state.entries)
    assert.equal(store.reserve(source, main, '/third').code, 6)
    state.entries[0].history[0].replacement = undefined
    const blocked = store.persist(state),
      before = readFileSync(store.path, 'utf8')
    assert.equal(store.migratePreflight().ready, false)
    assert.throws(() => store.migrate(blocked), /unconfirmed publication/)
    assert.equal(readFileSync(store.path, 'utf8'), before)
  })
  if (!requested || requested === 'base-replay') {
    const base = await loadBase()
    const at = (clock) => Date.parse(`2026-11-07T${clock}+08:00`)
    // A retains the RCA source and time anchors. B and its earlier green are
    // synthetic independent demand, not claims about historical PR #20/#21.
    const other = { pr: 20, head: 'd'.repeat(40), bodyDigest: laneHash('other') }
    const replacement = { ...candidate, pr: 21, head: 'e'.repeat(40) }
    const compare = (api, name) => {
      time = at('03:12:46')
      const store = new api.LaneStore(ports(name))
      store.init()
      prepare(store)
      time = at('04:29:00')
      const second = store.reserve(
        other,
        main,
        join(root, 'second-attempt'),
        laneHash('proof'),
        'PASS',
        'other-request',
        replacement.head
      )
      let merged = false,
        mergeStartedAt = null
      if (second.code === 0) {
        store.bind(second.lane.generation, replacement)
        time = at('05:28:15') // B's fixture CI is green; A remains pending until 06:14:12.
        const gate = api.admitLane(
          {
            pr: replacement.pr,
            head: replacement.head,
            main,
            preflight: true,
            generation: second.lane.generation,
          },
          store,
          () => false
        )
        gate.activate({ armed: true })
        gate.assertLive()
        mergeStartedAt = store.inspect().state.active.started
        store.beginMerge(second.lane.generation, { armed: true })
        // A private readback oracle stands in for the transport; no GitHub write.
        store.complete(second.lane.generation, { armed: true })
        merged = store.inspect().state.entries.find((e) => e.pr === other.pr).status === 'done'
      }
      const result = {
        secondReserveCode: second.code,
        merged,
        mergeStartedAt,
        firstStatus: store.inspect().state.entries.find((e) => e.pr === source.pr).status,
      }
      return result
    }
    const before = compare(base, 'base-demand'),
      after = compare({ LaneStore, admitLane }, 'head-demand')
    assert.equal(before.secondReserveCode, 5, 'base must reproduce the second pending refusal')
    assert.equal(before.merged, false)
    assert.equal(
      before.firstStatus,
      'awaitingCi',
      'single-PR long-CI separation already exists in base'
    )
    assert.equal(after.secondReserveCode, 0, 'HEAD must admit a second independent CI wait')
    assert.equal(after.merged, true, 'HEAD must merge B while A is still pending')
    assert.equal(after.mergeStartedAt, at('05:28:15'))
    assert.equal(after.firstStatus, 'awaitingCi')
    results.push({
      scenario: 'base-vs-head-multiple-pending',
      baseRevision: 'c8575b21c',
      baseSourceHash,
      before,
      after,
    })
  }
  run('replay', () => {
    const lib = join(root, 'legacy-lib')
    copyDependencies(lib)
    cpSync(new URL('v1-writer.mjs', import.meta.url), join(lib, 'lane.mjs'))
  })
  if (!requested || requested === 'replay') {
    const { LaneStore: LegacyStore } = await import(
      pathToFileURL(join(root, 'legacy-lib/lane.mjs')).href
    )
    const at = (clock) => Date.parse(`2026-11-07T${clock}+08:00`)
    time = at('03:12:46')
    const old = new LegacyStore(ports('legacy'))
    old.init()
    prepare(old)
    time = at('04:12:01')
    old.yield(source, 'lane CI/wait budget expired')
    time = at('04:27:18')
    assert.equal(old.claimNext().pr, 1658)
    time = at('04:29:00')
    prepare(old)
    time = at('05:28:15')
    old.yield(source, 'lane CI/wait budget expired')
    assert.equal(old.inspect().state.entries[0].status, 'needs-human')
    time = at('03:12:46')
    const current = new LaneStore(ports('replay'))
    current.init()
    const generation = prepare(current)
    time = at('06:14:12')
    const active = activate(current, generation)
    assert.equal(active.expires, at('07:14:12'))
    assert.equal(current.inspect().state.entries[0].attempts, 1)
    const actual = JSON.parse(readFileSync(current.path, 'utf8'))
    assert.equal(actual.entries[0].status, 'active')
    results.push({
      comparison: 'historical-v1-to-current',
      historical: 'needs-human before green',
      current: 'active at green',
      started: new Date(active.started).toISOString(),
      expires: new Date(active.expires).toISOString(),
    })
  }
  assert.ok(results.length, 'unknown witness selection')
  console.log(JSON.stringify({ scope: 'temporary lane stores, fake clock, no transport', results }))
} finally {
  rmSync(root, { recursive: true, force: true })
}
