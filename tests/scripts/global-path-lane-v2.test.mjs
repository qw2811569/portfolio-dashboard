// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  cpSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  chmodSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { SAFETY_TOOL_FILES, saveState } from '../../scripts/lib/main-ci-safety.mjs'
import {
  admitLane,
  validateLaneState,
  lanePolicyDigest,
  printLaneCiObservation,
} from '../../scripts/lib/global-path-lane.mjs'
import {
  CI_MS,
  LANE_MS,
  COOLDOWN_MS,
  LaneStore,
  laneHash,
} from '../../scripts/lib/global-path-lane.mjs'
import { laneCli } from '../../scripts/global-path-lane.mjs'

const roots = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

const source = { pr: 1, head: 'a'.repeat(40), bodyDigest: laneHash('source') }
const main = 'b'.repeat(40)
const replacement = {
  pr: 2,
  head: 'c'.repeat(40),
  bodyDigest: laneHash('replacement'),
  machineDigest: laneHash('proof'),
}

it('CI observation serialization preserves policy identity and never grants admission', () => {
  const required = [
    { context: 'pr-scope', appId: 2 },
    { context: 'CI', appId: 1 },
  ]
  expect(lanePolicyDigest(required)).toBe(lanePolicyDigest([...required].reverse()))
  expect(lanePolicyDigest(required)).not.toBe(
    lanePolicyDigest([{ context: 'CI', appId: 3 }, required[0]])
  )
  const candidate = vi.fn(() => ({
    source,
    replacement,
    reservation: { main, machineDigest: replacement.machineDigest },
    generation: 'owned-generation',
  }))
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    printLaneCiObservation(
      'success',
      {
        repository: 'qw2811569/portfolio-dashboard',
        pr: String(replacement.pr),
        head: replacement.head,
        baseHead: main,
        required,
        verdict: { runs: [], statuses: [] },
        extraRawResponse: 'must not enter the observation',
      },
      { candidate }
    )
    expect(candidate).toHaveBeenCalledTimes(1)
    expect(candidate).toHaveBeenCalledWith(replacement.pr, replacement.head)
    const value = JSON.parse(log.mock.calls[0][0])
    expect(value).toMatchObject({
      schema: 'merge-pr-ci-observation/v1',
      admission: false,
      status: 'success',
      sourcePr: source.pr,
      sourceHead: source.head,
      candidatePr: replacement.pr,
      candidateHead: replacement.head,
      candidateBodyDigest: replacement.bodyDigest,
      generation: 'owned-generation',
      reservedMain: main,
      mechanicalDigest: replacement.machineDigest,
      policyDigest: lanePolicyDigest(required),
      requiredContexts: required,
      checkRunMetadata: { runs: [], statuses: [] },
    })
    expect(value).not.toHaveProperty('extraRawResponse')
    expect(Number.isFinite(Date.parse(value.observedAt))).toBe(true)
  } finally {
    log.mockRestore()
  }
})

it('CI observation treats a failed lane read as unverified and pure checks skip the read', () => {
  const candidate = vi.fn(() => {
    throw new Error('canonical receipt unavailable')
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const input = {
    repository: 'qw2811569/portfolio-dashboard',
    pr: String(replacement.pr),
    head: replacement.head,
    baseHead: main,
    required: [{ context: 'CI', appId: 1 }],
  }
  try {
    printLaneCiObservation('success', { ...input }, { candidate })
    expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({
      status: 'unverified',
      admission: false,
      generation: null,
      reason: 'canonical receipt unavailable',
    })
    printLaneCiObservation('success', { ...input, skipLane: true }, { candidate })
    expect(candidate).toHaveBeenCalledTimes(1)
    expect(JSON.parse(log.mock.calls[1][0])).toMatchObject({
      status: 'success',
      admission: false,
      generation: null,
    })
  } finally {
    log.mockRestore()
  }
})

function fixture(start = 1_000_000) {
  const root = mkdtempSync(join(tmpdir(), 'lane-v2-'))
  roots.push(root)
  let now = start
  const store = new LaneStore({
    path: join(root, 'lane/state.json'),
    now: () => now,
    safety: () => ({ armed: true, release() {} }),
    verifyMain: () => true,
  })
  store.init()
  return { root, store, tick: (ms) => (now += ms), now: () => now }
}

it('CI waiting consumes one attempt without opening or renewing the exclusive window', () => {
  const f = fixture()
  const requestId = 'durable-request'
  const first = f.store.reserve(
    source,
    main,
    join(f.root, 'attempt.json'),
    laneHash('proof'),
    'PASS',
    requestId
  )
  expect(first.code).toBe(0)
  expect(first.lane.ciDeadline).toBe(f.now() + CI_MS)
  expect(f.store.inspect().state.active).toBeNull()

  f.tick(120 * 60_000)
  const resumed = f.store.reserve(
    source,
    main,
    join(f.root, 'attempt.json'),
    laneHash('proof'),
    'PASS',
    requestId
  )
  expect(resumed).toMatchObject({ code: 0, resumed: true })
  expect(f.store.inspect().state.entries[0]).toMatchObject({ attempts: 1, status: 'awaitingCi' })
  expect(resumed.lane.ciDeadline).toBe(first.lane.ciDeadline)
  expect(f.store.claimNext().pr).toBeUndefined()
  expect(f.store.inspect().state.entries[0].status).toBe('awaitingCi')
})

it('reservation request replay refuses changed mechanical or review identity', () => {
  const f = fixture()
  const requestId = 'durable-request'
  const attempt = join(f.root, 'attempt.json')
  f.store.reserve(source, main, attempt, laneHash('proof'), 'PASS', requestId)
  expect(() =>
    f.store.reserve(source, main, attempt, laneHash('different-proof'), 'PASS', requestId)
  ).toThrow(/request identity changed/)
  expect(f.store.inspect().state.entries[0].attempts).toBe(1)
})
it('prepared head is durable before publication, blocks unbound admission, and still admits independent PRs', () => {
  const f = fixture(),
    path = join(f.root, 'attempt')
  const r = f.store.reserve(
    source,
    main,
    path,
    laneHash('proof'),
    'PASS',
    'prepared-request',
    replacement.head
  )
  const before = f.store.inspect()
  expect(before.state.entries[0].history[0].candidateHead).toBe(replacement.head)
  expect(() => admitLane({ pr: 2, head: replacement.head, main }, f.store, () => false)).toThrow(
    /unconfirmed/
  )
  expect(() => admitLane({ pr: 3, head: 'd'.repeat(40), main }, f.store, () => false)).not.toThrow()
  expect(() => f.store.bind(r.lane.generation, { ...replacement, head: 'e'.repeat(40) })).toThrow(
    /prepared head/
  )
  expect(() =>
    f.store.reserve(
      source,
      main,
      path,
      laneHash('proof'),
      'PASS',
      'prepared-request',
      'e'.repeat(40)
    )
  ).toThrow(/identity changed/)
  expect(f.store.inspect().digest).toBe(before.digest)
  f.store.bind(r.lane.generation, replacement)
  expect(() =>
    admitLane({ pr: 2, head: replacement.head, main, preflight: true }, f.store, () => false)
  ).not.toThrow()
})
it('an old unbound reservation without prepared identity fails closed without changing state', () => {
  const f = fixture()
  f.store.reserve(source, main, join(f.root, 'attempt'), laneHash('proof'))
  const before = f.store.inspect().digest
  expect(() => admitLane({ pr: 3, head: 'd'.repeat(40), main }, f.store, () => false)).toThrow(
    /unconfirmed/
  )
  expect(f.store.inspect().digest).toBe(before)
})

it('activation starts one full 60 minute window and repeated activation does not extend it', () => {
  const f = fixture()
  const reserved = f.store.reserve(source, main, join(f.root, 'attempt.json'), laneHash('proof'))
  f.store.bind(reserved.lane.generation, replacement)
  f.tick(CI_MS - 60_000)
  const lease = { armed: true }
  const first = f.store.activate(
    reserved.lane.generation,
    { pr: 2, head: replacement.head, main },
    lease
  )
  expect(first.lane.expires).toBe(f.now() + LANE_MS)
  f.tick(5 * 60_000)
  let again
  expect(() => {
    again = f.store.activate(
      reserved.lane.generation,
      { pr: 2, head: replacement.head, main },
      lease
    )
  }).not.toThrow()
  expect(again.lane.started).toBe(first.lane.started)
  expect(again.lane.expires).toBe(first.lane.expires)
})

it('request lookup recovers without changing canonical bytes or consuming another attempt', () => {
  const f = fixture()
  const requestId = 'lost-response-request'
  f.store.reserve(source, main, join(f.root, 'attempt.json'), laneHash('proof'), 'PASS', requestId)
  const before = f.store.inspect()
  for (let n = 0; n < 20; n++) {
    expect(f.store.lookupRequest(source, requestId)).toMatchObject({ latest: true, ended: false })
  }
  const after = f.store.inspect()
  expect(after.digest).toBe(before.digest)
  expect(after.state.entries[0].attempts).toBe(1)
})
it('native status reads expired v2 without advancing or persisting it', () => {
  const f = fixture()
  f.store.reserve(source, main, join(f.root, 'attempt'), laneHash('proof'))
  const before = readFileSync(f.store.path, 'utf8')
  const script = `import {LaneStore} from ${JSON.stringify('file://' + resolve('scripts/lib/global-path-lane.mjs'))};import {laneCli} from ${JSON.stringify('file://' + resolve('scripts/global-path-lane.mjs'))};const store=new LaneStore({path:${JSON.stringify(f.store.path)},now:()=>${f.now() + CI_MS},safety:()=>({release(){}})});console.log(laneCli(['--status'],store));`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
  })
  expect(child.status, child.stderr).toBe(0)
  expect(JSON.parse(child.stdout).state.entries[0].status).toBe('awaitingCi')
  expect(readFileSync(f.store.path, 'utf8')).toBe(before)
})

it('deadline boundary is fail closed and the next legal mutation expires pending ownership', () => {
  const f = fixture()
  const r = f.store.reserve(source, main, join(f.root, 'attempt.json'), laneHash('proof'))
  f.store.bind(r.lane.generation, replacement)
  f.tick(CI_MS)
  expect(() =>
    f.store.activate(r.lane.generation, { pr: 2, head: replacement.head, main }, { armed: true })
  ).toThrow(/identity|unavailable/)
  expect(
    f.store.availability({ pr: 3, head: 'd'.repeat(40), bodyDigest: laneHash('next') })
  ).toMatchObject({ code: 5 })
  expect(f.store.inspect().state.entries[0]).toMatchObject({ status: 'needs-human', attempts: 1 })
})

it('finishClaim only clears a claim retained by an awaiting reservation', () => {
  const f = fixture()
  const claimed = f.store.claimNext()
  expect(claimed).toEqual({ enabled: true, digest: expect.any(String) })
  // Register first, then claim it.
  const other = { pr: 3, head: 'd'.repeat(40), bodyDigest: laneHash('other') }
  f.store.yield(other, 'registered for driver')
  f.tick(15 * 60_000)
  const c = f.store.claimNext()
  const r = f.store.reserve(other, main, join(f.root, 'attempt.json'), laneHash('proof'))
  expect(r.code).toBe(0)
  expect(f.store.finishClaim(c.token, false).status).toBe('awaitingCi')
  expect(f.store.inspect().state.entries[0]).toMatchObject({ status: 'awaitingCi', claim: null })
})

it('stale generation cannot stop, complete, or mark the newer owner needs-human', () => {
  const f = fixture()
  const first = f.store.reserve(source, main, join(f.root, 'attempt.json'), laneHash('proof'))
  f.store.yield(source, 'known main drift', first.lane.generation)
  f.tick(15 * 60_000)
  const second = f.store.reserve(source, main, join(f.root, 'attempt.json'), laneHash('proof2'))
  expect(second.code).toBe(0)
  expect(() => f.store.stop(first.lane.generation, 'late')).toThrow(/stale/)
  expect(() => f.store.complete(first.lane.generation)).toThrow(/newer/)
  expect(() => f.store.needsHumanGeneration(first.lane.generation, 'late')).toThrow(/stale/)
  expect(f.store.inspect().state.entries[0]).toMatchObject({ status: 'awaitingCi', attempts: 2 })
})

it('stale generation after newer completion is refused before the idempotent done response', () => {
  const f = fixture()
  const first = f.store.reserve(source, main, join(f.root, 'attempt'), laneHash('proof'))
  f.store.yield(source, 'known main drift', first.lane.generation)
  f.tick(15 * 60_000)
  const second = f.store.reserve(source, main, join(f.root, 'second'), laneHash('proof2'))
  f.store.bind(second.lane.generation, { ...replacement, machineDigest: laneHash('proof2') })
  f.store.activate(second.lane.generation, { pr: 2, head: replacement.head, main }, { armed: true })
  f.store.complete(second.lane.generation)
  const before = f.store.inspect()
  expect(() => f.store.complete(first.lane.generation)).toThrow(/newer/)
  expect(f.store.inspect().digest).toBe(before.digest)
  expect(before.state.entries[0]).toMatchObject({ attempts: 2, status: 'done' })
})

it('explicit v1 migration preserves legacy active/history/TTL and old writers fail closed', () => {
  const f = fixture()
  const legacyStarted = f.now() - 10_000
  const state = f.store.inspect().state
  state.schema = 'global-path-lane/v1'
  state.seq = 7
  state.cooldownUntil = 123
  state.entries = [
    {
      id: `${source.pr}:${source.head}`,
      ...source,
      order: 2,
      yieldSequence: 4,
      status: 'active',
      attempts: 1,
      headReadyAt: legacyStarted - 5_000,
      priorityUntil: legacyStarted - 5_000 + 60 * 60_000,
      nextEligibleAt: 456,
      claim: { token: 'legacy-claim', sequence: 4 },
      stopAutomatic: true,
      history: [
        {
          generation: 'legacy-generation',
          reviewStatus: 'PASS',
          main,
          started: legacyStarted,
          expires: legacyStarted + LANE_MS,
          attemptPath: join(f.root, 'legacy-attempt.json'),
          machineDigest: laneHash('legacy-proof'),
          replacement,
        },
      ],
    },
  ]
  state.active = {
    generation: 'legacy-generation',
    reviewStatus: 'PASS',
    sourceId: state.entries[0].id,
    main,
    started: legacyStarted,
    expires: legacyStarted + LANE_MS,
    attemptPath: join(f.root, 'legacy-attempt.json'),
    pr: replacement.pr,
    head: replacement.head,
  }
  const v1Digest = f.store.persist(state)
  const before = readFileSync(f.store.path, 'utf8')
  expect(f.store.inspect().state.schema).toBe('global-path-lane/v1')
  expect(() => f.store.reserve(source, main, '/new', laneHash('new'))).toThrow(
    /explicit reviewed migration/
  )
  expect(readFileSync(f.store.path, 'utf8')).toBe(before)

  f.tick(1)
  f.store.migrate(v1Digest)
  const migrated = f.store.inspect().state
  expect(migrated).toMatchObject({ schema: 'global-path-lane/v2', seq: 7, cooldownUntil: 123 })
  expect(migrated.entries[0]).toMatchObject({
    attempts: 1,
    yieldSequence: 4,
    nextEligibleAt: 456,
    stopAutomatic: true,
  })
  expect(migrated.entries[0].history[0]).toMatchObject({
    generation: 'legacy-generation',
    started: legacyStarted,
    expires: legacyStarted + LANE_MS,
  })
  expect(migrated.active).toMatchObject({
    generation: 'legacy-generation',
    started: legacyStarted,
    expires: legacyStarted + LANE_MS,
  })
})

it('pending CI leaves preparation FIFO free and does not start its own priority clock', () => {
  const f = fixture(),
    other = { pr: 3, head: 'd'.repeat(40), bodyDigest: laneHash('other') }
  const r = f.store.reserve(source, main, join(f.root, 'attempt'), laneHash('proof'))
  f.store.bind(r.lane.generation, replacement)
  f.store.yield(other, 'queued for preparation')
  f.tick(15 * 60_000)
  const claim = f.store.claimNext()
  expect(claim.pr).toBe(other.pr)
  const next = f.store.reserve(other, main, '/other', laneHash('other'))
  expect(next.code).toBe(0)
  f.store.bind(next.lane.generation, {
    pr: 4,
    head: 'f'.repeat(40),
    bodyDigest: laneHash('other candidate'),
    machineDigest: laneHash('other'),
  })
  const before = f.store.inspect()
  expect(before.state.entries[0]).toMatchObject({
    status: 'awaitingCi',
    headReadyAt: null,
    priorityUntil: null,
  })
  expect(before.state.active).toBeNull()
  expect(() =>
    admitLane({ pr: 99, head: 'e'.repeat(40), main }, f.store, () => false)
  ).not.toThrow()
  for (let i = 0; i < 5; i++) {
    f.store.claimNext()
    f.store.availability(source)
  }
  expect(f.store.inspect().digest).toBe(before.digest)
})
it('valid second request resumes read-only and a third new reserve is refused', () => {
  const f = fixture(),
    path = join(f.root, 'attempt')
  const a = f.store.reserve(source, main, path, laneHash('proof'), 'PASS', 'first')
  f.store.bind(a.lane.generation, replacement)
  f.store.yield(source, 'known drift', a.lane.generation)
  f.tick(15 * 60_000)
  const b = f.store.reserve(source, main, path, laneHash('proof'), 'PASS', 'second')
  f.store.bind(b.lane.generation, replacement)
  expect(f.store.lookupRequest(source, 'second').lane.generation).toBe(b.lane.generation)
  expect(f.store.availability(source)).toMatchObject({ code: 0, resume: true })
  expect(f.store.reserve(source, main, path, laneHash('proof'), 'PASS', 'third').code).toBe(6)
  expect(f.store.inspect().state.entries[0].attempts).toBe(2)
  expect(() => f.store.yield(source, 'late', a.lane.generation)).toThrow(/stale/)
  expect(() => f.store.needsHuman(source, 'late', a.lane.generation)).toThrow(/stale/)
})
it('mechanical binding, current main, armed safety and cooldown guard activation', () => {
  const f = fixture()
  const r = f.store.reserve(source, main, join(f.root, 'attempt'), laneHash('proof'))
  expect(() =>
    f.store.bind(r.lane.generation, { ...replacement, machineDigest: laneHash('changed') })
  ).toThrow(/mechanical/)
  f.store.bind(r.lane.generation, replacement)
  expect(() => admitLane({ pr: 2, head: replacement.head, main }, f.store, () => false)).toThrow(
    /activation admission/
  )
  expect(() =>
    f.store.activate(r.lane.generation, { pr: 3, head: replacement.head, main }, { armed: true })
  ).toThrow(/identity/)
  expect(() =>
    f.store.activate(r.lane.generation, { pr: 2, head: replacement.head, main }, {})
  ).toThrow(/armed/)
  expect(() =>
    f.store.activate(
      r.lane.generation,
      { pr: 2, head: replacement.head, main, generation: 'stale' },
      { armed: true }
    )
  ).toThrow(/identity/)
  f.store.verifyMain = () => false
  expect(() =>
    f.store.activate(r.lane.generation, { pr: 2, head: replacement.head, main }, { armed: true })
  ).toThrow(/main drift/)
  f.store.verifyMain = () => true
  const state = f.store.inspect().state
  state.cooldownUntil = f.now() + 1000
  f.store.persist(state)
  expect(() =>
    f.store.activate(r.lane.generation, { pr: 2, head: replacement.head, main }, { armed: true })
  ).toThrow(/unavailable/)
  expect(f.store.inspect().state.active).toBeNull()
})
it('v2 validator rejects duplicate request/generation and active history mismatch', () => {
  const f = fixture(),
    a = f.store.reserve(source, main, join(f.root, 'attempt'), laneHash('proof'))
  f.store.bind(a.lane.generation, replacement)
  const state = f.store.inspect().state
  const duplicate = structuredClone(state.entries[0].history[0])
  duplicate.requestId = 'different-request'
  state.entries[0].history.push(duplicate)
  state.entries[0].attempts = 2
  expect(() => validateLaneState(state)).toThrow(/history/)
  duplicate.generation = 'different-generation'
  duplicate.requestId = state.entries[0].history[0].requestId
  expect(() => validateLaneState(state)).toThrow(/request/)
  const active = f.store.activate(
    a.lane.generation,
    { pr: 2, head: replacement.head, main },
    { armed: true }
  )
  const wrong = f.store.inspect().state
  wrong.active.main = 'e'.repeat(40)
  expect(() => validateLaneState(wrong)).toThrow(/active/)
})
function legacyState(f) {
  const state = f.store.inspect().state
  state.schema = 'global-path-lane/v1'
  state.seq = 10
  const started = f.now() - 1000
  state.entries = [
    {
      id: `${source.pr}:${source.head}`,
      ...source,
      order: 1,
      yieldSequence: 3,
      status: 'active',
      attempts: 1,
      headReadyAt: started,
      priorityUntil: started + LANE_MS,
      nextEligibleAt: 20,
      claim: { token: 'old-claim', sequence: 3 },
      mergeIntent: true,
      stopAutomatic: true,
      history: [
        {
          generation: 'old-generation',
          reviewStatus: 'PASS',
          main,
          started,
          expires: started + LANE_MS,
          attemptPath: join(f.root, 'unknown-attempt'),
          replacement,
        },
      ],
    },
  ]
  state.active = {
    sourceId: state.entries[0].id,
    generation: 'old-generation',
    reviewStatus: 'PASS',
    main,
    started,
    expires: started + LANE_MS,
    attemptPath: join(f.root, 'unknown-attempt'),
    pr: 2,
    head: replacement.head,
  }
  return state
}
it('native v1 reader and writer reject v2 without changing canonical bytes', () => {
  const f = fixture(),
    old = join(f.root, 'old-tools')
  for (const path of SAFETY_TOOL_FILES) {
    mkdirSync(dirname(join(old, path)), { recursive: true })
    cpSync(resolve(path), join(old, path))
  }
  cpSync(
    resolve('tests/scripts/fixtures/global-path-lane/v1-writer.mjs'),
    join(old, 'scripts/lib/global-path-lane.mjs')
  )
  const before = readFileSync(f.store.path, 'utf8')
  for (const operation of [
    'inspect()',
    'claimNext()',
    'reserve(' + JSON.stringify(source) + ',' + JSON.stringify(main) + ',"/attempt")',
  ]) {
    const script = `import {LaneStore} from ${JSON.stringify('file://' + join(old, 'scripts/lib/global-path-lane.mjs'))};const s=new LaneStore({path:${JSON.stringify(f.store.path)},now:()=>${f.now()},safety:()=>({release(){}}),verifyMain:()=>true,lock:()=>()=>{}});try{s.${operation};process.exit(0)}catch(e){console.error(e.message);process.exit(17)}`
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
    })
    expect(r.status, r.stderr).toBe(17)
    expect(r.stderr).toContain('invalid lane schema')
    expect(readFileSync(f.store.path, 'utf8')).toBe(before)
  }
})
it.each(['archive', 'tip', 'state'])(
  'migration response loss after %s preserves authority and every old intent/claim',
  (point) => {
    const f = fixture(),
      original = legacyState(f),
      digest = f.store.persist(original)
    f.store.write = (path, value) => {
      saveState(path, value)
      if (
        (point === 'archive' && path.includes('/receipts/')) ||
        (point === 'tip' && path.endsWith('/tip.json')) ||
        (point === 'state' && path === f.store.path)
      )
        throw Error('injected publication crash')
    }
    expect(() => f.store.migrate(digest)).toThrow(/crash/)
    if (point === 'tip') expect(() => f.store.inspect()).toThrow(/mismatch/)
    else {
      const after = f.store.inspect().state
      expect(after.entries).toEqual(original.entries)
      expect(after.active).toEqual(original.active)
      expect(after.schema).toBe(point === 'state' ? 'global-path-lane/v2' : 'global-path-lane/v1')
      if (point === 'archive') expect(f.store.claimNext().pr).toBeUndefined()
      else expect(() => f.store.migrate(digest)).toThrow(/acknowledgement|v1/)
    }
  }
)

it('unowned preparation cannot release a concurrent reservation and done is terminal', () => {
  const f = fixture(),
    path = join(f.root, 'attempt')
  const r = f.store.reserve(source, main, path, laneHash('proof'))
  const before = f.store.inspect().digest
  expect(f.store.yield(source, 'competing preparation').code).toBe(5)
  expect(f.store.needsHuman(source, 'competing preparation').code).toBe(5)
  expect(f.store.inspect().digest).toBe(before)
  expect(() => f.store.complete(r.lane.generation)).toThrow(/unactivated/)
  f.store.bind(r.lane.generation, replacement)
  f.store.activate(r.lane.generation, { pr: 2, head: replacement.head, main }, { armed: true })
  f.store.complete(r.lane.generation)
  const done = f.store.inspect().digest
  f.store.stop(r.lane.generation, 'late unknown')
  f.store.needsHumanGeneration(r.lane.generation, 'late failure')
  expect(f.store.inspect().digest).toBe(done)
  f.tick(15 * 60_000)
  expect(f.store.reserve(source, main, path, laneHash('proof')).code).toBe(6)
})

it.each(['activation', 'merge-intent', 'submission'])(
  'native SIGKILL after %s keeps one window and never replays a merge',
  async (point) => {
    const f = fixture(),
      ready = join(f.root, 'ready'),
      events = join(f.root, 'submissions')
    const r = f.store.reserve(
      source,
      main,
      join(f.root, 'attempt'),
      laneHash('proof'),
      'PASS',
      'durable'
    )
    f.store.bind(r.lane.generation, replacement)
    const script = `import {writeFileSync,appendFileSync} from 'node:fs';import {LaneStore} from ${JSON.stringify('file://' + resolve('scripts/lib/global-path-lane.mjs'))};
const store=new LaneStore({path:${JSON.stringify(f.store.path)},now:()=>${f.now()},safety:()=>({release(){}}),verifyMain:()=>true});
const generation=${JSON.stringify(r.lane.generation)},lease={armed:true};
store.activate(generation,${JSON.stringify({ pr: 2, head: replacement.head, main })},lease);
if(${JSON.stringify(point)}!=='activation')store.beginMerge(generation,lease);
if(${JSON.stringify(point)}==='submission')appendFileSync(${JSON.stringify(events)},'submitted\\n');
writeFileSync(${JSON.stringify(ready)},'ready');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000);`
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      stdio: 'ignore',
      detached: true,
    })
    try {
      const until = Date.now() + 10000
      while (!existsSync(ready) && Date.now() < until) await new Promise((r) => setTimeout(r, 20))
      expect(existsSync(ready)).toBe(true)
      const exited = new Promise((r) => child.once('exit', r))
      process.kill(-child.pid, 'SIGKILL')
      await exited
      const before = f.store.inspect(),
        history = before.state.entries[0].history[0]
      f.tick(5 * 60_000)
      if (point === 'activation') {
        f.store.activate(
          r.lane.generation,
          { pr: 2, head: replacement.head, main },
          { armed: true }
        )
        expect(f.store.inspect().state.active.expires).toBe(history.expires)
      } else {
        expect(() =>
          admitLane({ pr: 2, head: replacement.head, main, preflight: true }, f.store, () => false)
        ).toThrow(/readback only/)
        expect(() => f.store.beginMerge(r.lane.generation, { armed: true })).toThrow(
          /readback only/
        )
      }
      expect(f.store.inspect().state.entries[0].attempts).toBe(1)
      expect(existsSync(events) ? readFileSync(events, 'utf8') : '').toBe(
        point === 'submission' ? 'submitted\n' : ''
      )
      expect(f.store.inspect().state.entries[0].history[0].expires).toBe(history.expires)
    } finally {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {}
    }
  },
  20000
)

it('two native activation contenders publish exactly one started time under the guard', async () => {
  const f = fixture(Date.now()),
    r = f.store.reserve(source, main, join(f.root, 'attempt'), laneHash('proof'))
  f.store.bind(r.lane.generation, replacement)
  const script = `import {LaneStore} from ${JSON.stringify('file://' + resolve('scripts/lib/global-path-lane.mjs'))};const store=new LaneStore({path:${JSON.stringify(f.store.path)},safety:()=>({release(){}}),verifyMain:()=>true});console.log(JSON.stringify(store.activate(${JSON.stringify(r.lane.generation)},${JSON.stringify({ pr: 2, head: replacement.head, main })},{armed:true}).lane));`
  const launch = () =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script])
      let out = '',
        err = ''
      child.stdout.on('data', (b) => {
        out += b
      })
      child.stderr.on('data', (b) => {
        err += b
      })
      child.once('exit', (code) => resolve({ code, out, err }))
    })
  const results = await Promise.all([launch(), launch()])
  for (const r of results) expect(r.code, r.err).toBe(0)
  const lanes = results.map((r) => JSON.parse(r.out))
  expect(lanes[0].started).toBe(lanes[1].started)
  expect(lanes[0].expires).toBe(lanes[1].expires)
  expect(lanes[0].expires - lanes[0].started).toBe(LANE_MS)
  f.store.now = Date.now
  expect(f.store.inspect().state.entries[0].attempts).toBe(1)
}, 15000)

it('known refusal cannot clear unknown merge intent', () => {
  const f = fixture(),
    r = f.store.reserve(source, main, join(f.root, 'attempt'), laneHash('proof'))
  f.store.bind(r.lane.generation, replacement)
  f.store.activate(r.lane.generation, { pr: 2, head: replacement.head, main }, { armed: true })
  f.store.beginMerge(r.lane.generation, { armed: true })
  const before = f.store.inspect().digest
  expect(() => f.store.needsHumanGeneration(r.lane.generation, 'late CI red')).toThrow(/readback/)
  expect(() => f.store.yield(source, 'late drift', r.lane.generation)).toThrow(/readback/)
  expect(() => f.store.needsHuman(source, 'late CI red', r.lane.generation)).toThrow(/readback/)
  expect(f.store.inspect().digest).toBe(before)
})

it('known refusal releases only its generation and never renews a terminal cooldown', () => {
  const f = fixture(),
    r = f.store.reserve(source, main, join(f.root, 'attempt'), laneHash('proof'))
  f.store.bind(r.lane.generation, replacement)
  const admission = admitLane(
    { pr: 2, head: replacement.head, main, preflight: true },
    f.store,
    () => false
  )
  expect(admission.rejectKnown('CI refused', { armed: true }).code).toBe(6)
  const before = f.store.inspect()
  expect(before.state.entries[0]).toMatchObject({ status: 'needs-human', attempts: 1, claim: null })
  f.tick(60_000)
  expect(admission.rejectKnown('late duplicate', { armed: true }).code).toBe(6)
  expect(f.store.inspect().digest).toBe(before.digest)
  expect(f.store.inspect().state.cooldownUntil).toBe(before.state.cooldownUntil)
})

function legacyUnbound(status, intents, completeIdentity = true) {
  const f = fixture(),
    attempt = join(f.root, 'legacy-unbound.json')
  f.store.reserve(source, main, attempt, laneHash('proof'))
  const state = f.store.inspect().state,
    entry = state.entries[0]
  state.schema = 'global-path-lane/v1'
  entry.status = status
  entry.history = [
    {
      generation: 'legacy-unbound',
      reviewStatus: 'PASS',
      main,
      started: f.now(),
      expires: f.now() + LANE_MS,
      attemptPath: attempt,
      machineDigest: laneHash('proof'),
    },
  ]
  writeFileSync(
    attempt,
    JSON.stringify({
      schema: 'p1-reverification/v1',
      ...(completeIdentity ? { input: { ...source, main } } : {}),
      phase: 'initial',
      intents,
    })
  )
  f.store.persist(state)
  return f
}
it('migration preflight is read-only, digest-free and reports every unresolved legacy history', () => {
  const f = legacyUnbound('waiting', []),
    before = f.store.inspect()
  f.tick(120 * 60_000)
  f.store.write = () => {
    throw Error('preflight must never persist')
  }
  const result = JSON.parse(laneCli(['--migrate-preflight'], f.store))
  expect(result).toMatchObject({
    enabled: true,
    schema: 'global-path-lane/v1',
    ready: false,
    digest: before.digest,
  })
  expect(result.unresolved).toEqual([
    { pr: source.pr, head: source.head, generations: ['legacy-unbound'] },
  ])
  expect(f.store.inspect()).toEqual(before)
})
it('v1 registered global source cannot use the ordinary admission path', () => {
  const f = legacyUnbound('waiting', []),
    before = f.store.inspect()
  expect(() => admitLane({ pr: source.pr, head: source.head, main }, f.store, () => false)).toThrow(
    /v1.*migration/
  )
  expect(f.store.inspect()).toEqual(before)
})
it('v1 registered active replacement requires migration before owner admission', () => {
  const f = legacyUnbound('waiting', []),
    state = f.store.inspect().state,
    e = state.entries[0],
    h = e.history[0]
  e.status = 'active'
  h.replacement = replacement
  state.active = { sourceId: e.id, ...h, pr: replacement.pr, head: replacement.head }
  f.store.persist(state)
  const before = f.store.inspect()
  expect(() =>
    admitLane({ pr: replacement.pr, head: replacement.head, main }, f.store, () => false)
  ).toThrow(/v1 global source\/candidate requires explicit reviewed migration/)
  expect(f.store.inspect()).toEqual(before)
})
it.each(['CLOSED', 'HEAD_CHANGED'])(
  'legacy CLI acknowledges the recorded source when its remote PR is %s without merge authority',
  (kind) => {
    const f = legacyUnbound('waiting', []),
      before = f.store.inspect(),
      script = join(f.root, 'legacy-cli.mjs')
    // The remote fixture has changed; any attempt to consult it or obtain merge authority fails.
    writeFileSync(
      join(f.root, 'remote.json'),
      JSON.stringify({
        state: kind === 'CLOSED' ? 'CLOSED' : 'OPEN',
        headRefOid: kind === 'HEAD_CHANGED' ? 'e'.repeat(40) : source.head,
      })
    )
    const gh = join(f.root, 'gh'),
      ghCalls = join(f.root, 'gh-calls')
    writeFileSync(gh, '#!/bin/sh\nprintf called >> "$PD10_GH_CALLS"\ncat "$PD10_REMOTE_FIXTURE"\n')
    chmodSync(gh, 0o755)
    writeFileSync(
      script,
      `import {LaneStore} from ${JSON.stringify('file://' + resolve('scripts/lib/global-path-lane.mjs'))};
import {laneCli} from ${JSON.stringify('file://' + resolve('scripts/global-path-lane.mjs'))};
const store=new LaneStore({path:${JSON.stringify(f.store.path)},now:()=>${f.now()},safety:()=>{throw Error('merge authority forbidden')},metadataSafety:()=>({release(){}})});
try{const out=laneCli(process.argv.slice(2),store);if(out)console.log(out)}catch(e){console.error(e.message);process.exitCode=1}
`
    )
    const result = spawnSync(
      process.execPath,
      [
        script,
        '--ack-legacy',
        '--pr',
        String(source.pr),
        '--head',
        source.head,
        '--ack-state-sha',
        before.digest,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          GH_BIN: gh,
          PATH: f.root + ':' + process.env.PATH,
          PD10_GH_CALLS: ghCalls,
          PD10_REMOTE_FIXTURE: join(f.root, 'remote.json'),
        },
      }
    )
    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(ghCalls)).toBe(false)
    expect(JSON.parse(result.stdout)).toMatchObject({ sourceId: before.state.entries[0].id })
    const after = f.store.inspect()
    expect(after.state.entries[0]).toMatchObject({ status: 'manual', manualAck: true, attempts: 1 })
    expect(after.state.entries[0].history).toEqual(before.state.entries[0].history)
    expect(f.store.migratePreflight().ready).toBe(true)
  }
)
it.each(['expired-bound', 'live-bound', 'live-unbound', 'expires-minus-1'])(
  'legacy ack handles a foreign active window without advancing it: %s',
  (kind) => {
    const expired = kind === 'expired-bound',
      f = legacyUnbound(expired ? 'needs-human' : 'waiting', []),
      state = f.store.inspect().state,
      target = state.entries[0]
    target.claim = { token: 'held-target', sequence: target.yieldSequence }
    const foreign = structuredClone(target)
    Object.assign(foreign, {
      pr: 9,
      head: '9'.repeat(40),
      bodyDigest: laneHash('foreign'),
      order: ++state.seq,
      status: 'active',
      claim: null,
    })
    foreign.id = `${foreign.pr}:${foreign.head}`
    foreign.history[0].generation = 'foreign-active'
    if (kind !== 'live-unbound') foreign.history[0].replacement = { ...replacement, pr: 10 }
    const h = foreign.history[0]
    state.entries.push(foreign)
    state.active = {
      sourceId: foreign.id,
      ...h,
      pr: h.replacement?.pr ?? null,
      head: h.replacement?.head ?? null,
    }
    const digest = f.store.persist(state)
    if (expired) f.tick(LANE_MS)
    if (kind === 'expires-minus-1') f.tick(LANE_MS - 1)
    const before = f.store.inspect()
    if (!expired) {
      expect(() => f.store.ack(source.pr, source.head, digest)).toThrow(/active/)
      expect(f.store.inspect()).toEqual(before)
    } else {
      f.store.ack(source.pr, source.head, digest)
      const after = f.store.inspect()
      expect(after.state.entries[0]).toMatchObject({
        status: 'manual',
        manualAck: true,
        attempts: 1,
        claim: null,
      })
      expect(after.state.entries[1]).toEqual(before.state.entries[1])
      expect(after.state.active).toEqual(before.state.active)
      expect(after.state.cooldownUntil).toBe(before.state.cooldownUntil)
      f.store.migrate(after.digest)
      f.store.claimNext()
      expect(f.store.inspect().state.active).toBeNull()
      expect(f.store.inspect().state.entries[1].attempts).toBe(1)
    }
  }
)
it.each([0, 60_000])(
  'legacy own expired acknowledgement preserves the full cooldown across migration with extension %s',
  (extension) => {
    const f = legacyUnbound('waiting', []),
      state = f.store.inspect().state,
      entry = state.entries[0],
      h = entry.history[0]
    entry.status = 'active'
    state.active = { sourceId: entry.id, ...h, pr: null, head: null }
    if (extension) state.cooldownUntil = h.expires + COOLDOWN_MS + extension
    const next = structuredClone(entry)
    Object.assign(next, {
      pr: 9,
      head: '9'.repeat(40),
      status: 'waiting',
      attempts: 0,
      history: [],
      order: ++state.seq,
    })
    next.id = `${next.pr}:${next.head}`
    state.entries.push(next)
    const digest = f.store.persist(state),
      before = f.store.inspect()
    f.tick(LANE_MS + 60_000)
    f.store.ack(source.pr, source.head, digest)
    const acked = f.store.inspect()
    expect(acked.state.active).toBeNull()
    expect(acked.state.cooldownUntil).toBe(h.expires + COOLDOWN_MS + extension)
    expect(acked.state.entries[0].history).toEqual(before.state.entries[0].history)
    expect(acked.state.entries[0].attempts).toBe(1)
    expect(acked.state.entries[1]).toEqual(before.state.entries[1])
    f.store.migrate(acked.digest)
    expect(f.store.claimNext().pr).toBeUndefined()
    f.tick(COOLDOWN_MS + extension - 60_001)
    expect(f.store.claimNext().pr).toBeUndefined()
    f.tick(1)
    expect(f.store.claimNext().pr).toBe(next.pr)
  }
)
it('legacy ack refuses its own unexpired active window without changing state', () => {
  const f = legacyUnbound('waiting', []),
    state = f.store.inspect().state,
    e = state.entries[0],
    h = e.history[0]
  e.status = 'active'
  state.active = { sourceId: e.id, ...h, pr: null, head: null }
  f.store.persist(state)
  const before = f.store.inspect()
  expect(() => f.store.ack(source.pr, source.head, before.digest)).toThrow(/active/)
  expect(f.store.inspect()).toEqual(before)
})
it.each(['v2', 'candidate-alias', 'stale-digest'])(
  'legacy CLI rejects %s without changing state',
  (kind) => {
    const f = legacyUnbound('needs-human', []),
      state = f.store.inspect().state
    if (kind === 'v2') state.schema = 'global-path-lane/v2'
    if (kind === 'candidate-alias') state.entries[0].history[0].replacement = replacement
    f.store.persist(state)
    const before = f.store.inspect()
    expect(() =>
      laneCli(
        [
          '--ack-legacy',
          '--pr',
          String(kind === 'candidate-alias' ? replacement.pr : source.pr),
          '--head',
          kind === 'candidate-alias' ? replacement.head : source.head,
          '--ack-state-sha',
          kind === 'stale-digest' ? 'f'.repeat(64) : before.digest,
        ],
        f.store
      )
    ).toThrow()
    expect(f.store.inspect()).toEqual(before)
  }
)
it('legacy CLI cannot create an uninitialized lane directory', () => {
  const f = fixture(),
    store = new LaneStore({
      path: join(f.root, 'missing/state.json'),
      safety: () => ({ release() {} }),
    })
  expect(() =>
    laneCli(
      [
        '--ack-legacy',
        '--pr',
        String(source.pr),
        '--head',
        source.head,
        '--ack-state-sha',
        'f'.repeat(64),
      ],
      store
    )
  ).toThrow()
  expect(existsSync(store.dir)).toBe(false)
})
it('v1 cutover finish only reads back its owned claim and rejects an unknown token', () => {
  const f = legacyUnbound('claimed', []),
    state = f.store.inspect().state
  state.entries[0].claim = {
    token: 'owned-before-cutover',
    sequence: state.entries[0].yieldSequence,
  }
  f.store.persist(state)
  const before = f.store.inspect()
  expect(() => f.store.finishClaim('foreign-token', false)).toThrow(/claim is absent/)
  for (const success of [false, true]) {
    expect(f.store.finishClaim('owned-before-cutover', success)).toMatchObject({
      readOnly: true,
      status: 'claimed',
      digest: before.digest,
    })
    expect(f.store.inspect()).toEqual(before)
  }
})
it('v1 ordinary compatibility retains the original unexpired exclusive window', () => {
  const f = legacyUnbound('waiting', []),
    state = f.store.inspect().state,
    e = state.entries[0],
    h = e.history[0]
  e.status = 'active'
  state.active = { sourceId: e.id, ...h, pr: null, head: null }
  f.store.persist(state)
  const before = f.store.inspect(),
    ordinary = () =>
      admitLane({ pr: 99, head: 'd'.repeat(40), main }, f.store, () => false).assertLive()
  expect(ordinary).toThrow(/global lane held/)
  f.tick(LANE_MS)
  expect(ordinary).not.toThrow()
  expect(f.store.inspect()).toEqual(before)
})
it('v1 unpublished latest attempt has an ack exit with an older confirmed history', () => {
  const f = legacyUnbound('waiting', []),
    state = f.store.inspect().state,
    e = state.entries[0]
  e.history.unshift({ ...e.history[0], generation: 'confirmed-older', replacement })
  e.attempts = 2
  const digest = f.store.persist(state),
    before = f.store.inspect().state
  expect(() => f.store.ack(source.pr, source.head, digest)).not.toThrow()
  const acked = f.store.inspect()
  expect(acked.state.entries[0]).toMatchObject({ status: 'manual', manualAck: true, attempts: 2 })
  expect(acked.state.entries[0].history).toEqual(before.entries[0].history)
  f.store.migrate(acked.digest)
  expect(f.store.inspect().state.entries[0].history).toEqual(before.entries[0].history)
})
it.each(['waiting', 'claimed', 'active'])(
  'v1 nonterminal %s has a proven-unpublished acknowledgement exit without resetting history',
  (status) => {
    const f = legacyUnbound(status === 'active' ? 'waiting' : status, [{ phase: 'fetch-intent' }]),
      state = f.store.inspect().state,
      e = state.entries[0],
      h = e.history[0]
    e.status = status
    e.claim = { token: 'old-claim', sequence: e.yieldSequence }
    if (status === 'active') state.active = { sourceId: e.id, ...h, pr: null, head: null }
    const digest = f.store.persist(state),
      before = f.store.inspect().state
    expect(() => f.store.migrate(digest)).toThrow(/unconfirmed/)
    if (status === 'active') f.tick(LANE_MS)
    expect(() => f.store.ack(source.pr, source.head, digest)).not.toThrow()
    const acked = f.store.inspect()
    expect(acked.state.entries[0]).toMatchObject({
      status: 'manual',
      manualAck: true,
      claim: null,
      attempts: 1,
    })
    expect(acked.state.entries[0].history).toEqual(before.entries[0].history)
    expect(acked.state.seq).toBe(before.seq)
    expect(acked.state.active).toBeNull()
    expect(JSON.parse(laneCli(['--migrate-preflight'], f.store)).ready).toBe(true)
    f.store.migrate(acked.digest)
    expect(f.store.inspect().state.entries[0].history).toEqual(before.entries[0].history)
  }
)
it.each([
  'push-intent',
  'foreign-identity',
  'merge-intent',
  'stop-automatic',
  'bound',
  'stale-digest',
  'v2-state',
])('v1 nonterminal acknowledgement rejects %s and preserves all state', (kind) => {
  const f = legacyUnbound('waiting', []),
    state = f.store.inspect().state,
    e = state.entries[0],
    h = e.history[0]
  if (kind === 'merge-intent') e.mergeIntent = true
  if (kind === 'stop-automatic') e.stopAutomatic = true
  if (kind === 'bound') h.replacement = replacement
  if (kind === 'v2-state') state.schema = 'global-path-lane/v2'
  if (kind === 'push-intent' || kind === 'foreign-identity') {
    const journal = JSON.parse(readFileSync(h.attemptPath, 'utf8'))
    if (kind === 'push-intent') journal.intents = [{ phase: 'push-intent' }]
    else journal.input.head = 'e'.repeat(40)
    writeFileSync(h.attemptPath, JSON.stringify(journal))
  }
  f.store.persist(state)
  const before = f.store.inspect()
  expect(() =>
    f.store.ack(source.pr, source.head, kind === 'stale-digest' ? 'f'.repeat(64) : before.digest)
  ).toThrow()
  expect(f.store.inspect()).toEqual(before)
})
it.each(['claim', 'merge-intent', 'waiting'])(
  'legacy unpublished proof rejects entry guard %s even with a safe journal',
  (kind) => {
    const f = legacyUnbound(kind === 'waiting' ? 'waiting' : 'done', []),
      state = f.store.inspect().state
    if (kind === 'claim')
      state.entries[0].claim = { token: 'unconsumed', sequence: state.entries[0].yieldSequence }
    if (kind === 'merge-intent') state.entries[0].mergeIntent = true
    f.store.persist(state)
    const before = f.store.inspect()
    expect(() => f.store.migrate(before.digest)).toThrow(/unconfirmed/)
    expect(f.store.inspect().digest).toBe(before.digest)
    // The v2 quarantine is stricter than the temporary v1 ordinary-PR compatibility path.
    state.schema = 'global-path-lane/v2'
    f.store.persist(state)
    expect(() => admitLane({ pr: 99, head: 'd'.repeat(40), main }, f.store, () => false)).toThrow(
      /unconfirmed/
    )
  }
)
it('migration preflight checks an older unresolved history even when the latest is safe', () => {
  const f = legacyUnbound('done', []),
    state = f.store.inspect().state,
    e = state.entries[0],
    older = structuredClone(e.history[0])
  older.generation = 'older-unknown'
  older.attemptPath = join(f.root, 'older.json')
  writeFileSync(
    older.attemptPath,
    JSON.stringify({
      schema: 'p1-reverification/v1',
      input: { ...source, main },
      intents: [{ phase: 'create-intent' }],
    })
  )
  e.history.unshift(older)
  e.attempts = 2
  f.store.persist(state)
  const before = f.store.inspect()
  expect(f.store.migratePreflight().unresolved).toEqual([
    { pr: source.pr, head: source.head, generations: ['older-unknown'] },
  ])
  expect(() => f.store.migrate(before.digest)).toThrow(/unconfirmed/)
  expect(f.store.inspect()).toEqual(before)
})
it.each(['needs-human', 'done'])(
  'migration preflight refuses unresolved legacy publication in %s without changing bytes',
  (status) => {
    const f = legacyUnbound(status, [{ phase: 'push-intent' }]),
      before = f.store.inspect()
    expect(() => f.store.migrate(before.digest)).toThrow(/legacy.*unconfirmed|unconfirmed.*legacy/)
    expect(f.store.inspect().digest).toBe(before.digest)
    expect(f.store.inspect().state.schema).toBe('global-path-lane/v1')
    expect(f.store.inspect().state.entries[0].attempts).toBe(1)
  }
)
it.each(['needs-human', 'done'])(
  'positively unpublished legacy %s does not globally block independent PRs',
  (status) => {
    const f = legacyUnbound(status, []),
      before = f.store.inspect()
    const ordinary = () =>
      admitLane({ pr: 99, head: 'd'.repeat(40), main }, f.store, () => false).assertLive()
    expect(ordinary).not.toThrow()
    expect(f.store.inspect().digest).toBe(before.digest)
    f.store.migrate(before.digest)
    expect(ordinary).not.toThrow()
    expect(f.store.inspect().state.entries[0].history).toEqual(before.state.entries[0].history)
    expect(f.store.inspect().state.entries[0].attempts).toBe(1)
  }
)
it('legacy manual acknowledgement remains an explicit escape from unconfirmed head quarantine', () => {
  const f = legacyUnbound('needs-human', [], false)
  expect(() =>
    admitLane({ pr: 99, head: 'd'.repeat(40), main }, f.store, () => false)
  ).not.toThrow()
  f.store.ack(source.pr, source.head, f.store.inspect().digest)
  const before = f.store.inspect()
  f.store.migrate(before.digest)
  expect(() =>
    admitLane({ pr: 99, head: 'd'.repeat(40), main }, f.store, () => false).assertLive()
  ).not.toThrow()
  expect(f.store.inspect().state.entries[0]).toMatchObject({
    manualAck: true,
    status: 'manual',
    attempts: 1,
  })
  expect(f.store.inspect().state.entries[0].history).toEqual(before.state.entries[0].history)
})
it('unpublished legacy proof cannot borrow another source identity', () => {
  const f = legacyUnbound('done', []),
    state = f.store.inspect().state,
    path = state.entries[0].history[0].attemptPath
  const value = JSON.parse(readFileSync(path, 'utf8'))
  value.input.head = 'e'.repeat(40)
  writeFileSync(path, JSON.stringify(value))
  const before = f.store.inspect()
  expect(() => f.store.migrate(before.digest)).toThrow(/legacy.*unconfirmed|unconfirmed.*legacy/)
  expect(f.store.inspect().digest).toBe(before.digest)
})
it.each(['schema', 'pr', 'bodyDigest', 'main', 'unknown-intent', 'invalid-intents', 'malformed'])(
  'legacy unpublished proof rejects %s before migration or ordinary admission',
  (kind) => {
    const f = legacyUnbound('done', []),
      path = f.store.inspect().state.entries[0].history[0].attemptPath,
      value = JSON.parse(readFileSync(path, 'utf8'))
    if (kind === 'schema') value.schema = 'foreign/v1'
    else if (kind === 'pr') value.input.pr = 99
    else if (kind === 'bodyDigest') value.input.bodyDigest = laneHash('foreign body')
    else if (kind === 'main') value.input.main = 'e'.repeat(40)
    else if (kind === 'unknown-intent') value.intents = [{ phase: 'future-publication' }]
    else if (kind === 'invalid-intents') delete value.intents
    writeFileSync(path, kind === 'malformed' ? '{torn' : JSON.stringify(value))
    const before = f.store.inspect()
    expect(() => f.store.migrate(before.digest)).toThrow(/legacy.*unconfirmed|unconfirmed.*legacy/)
    expect(f.store.inspect().digest).toBe(before.digest)
    const quarantined = f.store.inspect().state
    quarantined.schema = 'global-path-lane/v2'
    f.store.persist(quarantined)
    const v2Digest = f.store.inspect().digest
    expect(() => admitLane({ pr: 99, head: 'd'.repeat(40), main }, f.store, () => false)).toThrow(
      /unconfirmed/
    )
    expect(f.store.inspect().digest).toBe(v2Digest)
  }
)
