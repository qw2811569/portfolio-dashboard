// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  LaneStore,
  laneHash,
  admitLane,
  CI_MS,
  LANE_MS,
  COOLDOWN_MS,
} from '../../scripts/lib/global-path-lane.mjs'
import { followLaneReplacement } from '../../scripts/merge-queue.mjs'

const roots = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))
const main = 'b'.repeat(40)
const repo = 'qw2811569/portfolio-dashboard'
function fixture(start = 1_000_000) {
  const root = mkdtempSync(join(tmpdir(), 'lane-ci-wait-'))
  roots.push(root)
  let time = start
  const ports = {
    path: join(root, 'lane/state.json'),
    now: () => time,
    safety: () => ({ armed: true, release() {} }),
    lock: () => () => {},
    verifyMain: () => true,
  }
  const store = new LaneStore(ports)
  store.init()
  const reserve = (pr, letter) => {
    const source = { pr, head: letter.repeat(40), bodyDigest: laneHash('source') }
    const replacement = {
      pr: pr + 1,
      head: (letter === 'a' ? 'c' : 'e').repeat(40),
      bodyDigest: laneHash('candidate'),
      machineDigest: laneHash('proof'),
    }
    const reservation = store.reserve(
      source,
      main,
      join(root, `attempt-${pr}`),
      laneHash('proof'),
      'PASS',
      `request-${pr}`,
      replacement.head
    )
    expect(reservation.code, 'independent CI waits must coexist').toBe(0)
    store.bind(reservation.lane.generation, replacement)
    return { source, replacement, generation: reservation.lane.generation }
  }
  const activate = (r) => {
    const gate = admitLane(
      {
        pr: r.replacement.pr,
        head: r.replacement.head,
        main,
        preflight: true,
        generation: r.generation,
      },
      store,
      () => false
    )
    gate.activate({ armed: true })
    gate.assertLive()
    return store.inspect().state.active
  }
  return { root, store, ports, reserve, activate, now: () => time, set: (t) => (time = t) }
}

it('two pending CI waits allow the later green candidate to take the only merge window', () => {
  const f = fixture(),
    a = f.reserve(10, 'a'),
    b = f.reserve(20, 'd')
  const before = f.store.inspect().state
  expect(before.entries.map((e) => e.status)).toEqual(['awaitingCi', 'awaitingCi'])
  expect(before.active).toBeNull()
  f.set(f.now() + 150 * 60_000)
  const active = f.activate(b)
  expect(active).toMatchObject({
    generation: b.generation,
    started: f.now(),
    expires: f.now() + LANE_MS,
  })
  expect(f.store.candidate(a.replacement.pr, a.replacement.head).phase).toBe('awaitingCi')
  expect(() => f.activate(a)).toThrow(/held/)
  const after = f.store.inspect().state
  expect(after.entries[0]).toMatchObject({ attempts: 1, headReadyAt: null, priorityUntil: null })
  expect(after.entries[0].history[0].ciDeadline).toBe(before.entries[0].history[0].ciDeadline)
  expect(f.store.claimNext().pr).toBeUndefined()
})

it.each(['yield', 'needsHuman', 'needsHumanGeneration', 'ci-timeout'])(
  'ending a CI wait via %s preserves another candidate active window',
  (operation) => {
    const f = fixture(),
      a = f.reserve(10, 'a'),
      b = f.reserve(20, 'd')
    if (operation === 'ci-timeout') f.set(f.now() + CI_MS - 30 * 60_000)
    const active = f.activate(b)
    if (operation === 'yield') f.store.yield(a.source, 'known drift', a.generation)
    if (operation === 'needsHuman')
      f.store.needsHuman(a.source, 'required CI refused', a.generation)
    if (operation === 'needsHumanGeneration') f.store.needsHumanGeneration(a.generation, 'CI red')
    if (operation === 'ci-timeout') {
      f.set(f.now() + 30 * 60_000)
      f.store.claimNext()
    }
    expect(f.store.inspect().state.active).toEqual(active)
    expect(f.store.inspect().state.entries[0].attempts).toBe(1)
  }
)

it('pending source cannot reserve a new request and cumulative attempts survive restarts', () => {
  const f = fixture(),
    a = f.reserve(10, 'a')
  const before = f.store.inspect()
  expect(
    f.store.reserve(a.source, main, '/new', laneHash('proof'), 'PASS', 'new-request').code
  ).toBe(5)
  expect(f.store.inspect()).toEqual(before)
  f.store.yield(a.source, 'known main drift', a.generation)
  f.set(f.now() + COOLDOWN_MS)
  const restarted = new LaneStore(f.ports)
  const second = restarted.reserve(a.source, main, '/second', laneHash('proof'), 'PASS', 'second')
  expect(second.code).toBe(0)
  expect(restarted.inspect().state.entries[0].attempts).toBe(2)
  restarted.bind(second.lane.generation, a.replacement)
  restarted.yield(a.source, 'known drift', second.lane.generation)
  f.set(f.now() + COOLDOWN_MS)
  expect(new LaneStore(f.ports).reserve(a.source, main, '/third', laneHash('proof')).code).toBe(6)
  expect(restarted.inspect().state.entries[0].history).toHaveLength(2)
})

function follow(f, r, greenAt, status = 'pending') {
  const receipts = [],
    submitted = [],
    observations = []
  const observation = (value) => ({
    schema: 'merge-pr-ci-observation/v1',
    repo,
    status: value,
    sourcePr: r.source.pr,
    sourceHead: r.source.head,
    sourceBodyDigest: r.source.bodyDigest,
    candidatePr: r.replacement.pr,
    candidateHead: r.replacement.head,
    candidateBodyDigest: r.replacement.bodyDigest,
    generation: r.generation,
    reservedMain: main,
    unsettled: ['verify-local'],
  })
  const code = followLaneReplacement(
    {
      replacement: {
        lane: f.store.assertReservation(r.generation),
        replacementPr: { number: r.replacement.pr },
        newHead: r.replacement.head,
        replacementBodyDigest: r.replacement.bodyDigest,
        worktree: f.root,
      },
      input: { ...r.source, repo, main },
      opts: {},
      pre: { worktree: f.root },
      reqArgs: [],
      repoArgs: [],
      deadline: f.now() + 90 * 60_000,
    },
    {
      laneStore: f.store,
      now: f.now,
      sleep: (ms) => f.set(f.now() + ms),
      toolIdentity: () => ({ ok: true }),
      writeReceipt: (row) => receipts.push(row),
      run: (_bin, args) => ({
        status: 0,
        out:
          args[0] === 'ls-remote'
            ? main + '\trefs/heads/main'
            : JSON.stringify({
                headRefOid: Number(args[2]) === r.source.pr ? r.source.head : r.replacement.head,
                body: Number(args[2]) === r.source.pr ? 'source' : 'candidate',
                state: 'OPEN',
                baseRefName: 'main',
              }),
      }),
      merge: (args) => {
        if (args.includes('--observe-ci-once')) {
          observations.push(f.now())
          const value = f.now() >= greenAt ? 'success' : status
          return {
            status: value === 'success' ? 0 : value === 'refused' ? 1 : 3,
            out: JSON.stringify(observation(value)),
          }
        }
        f.activate(r)
        f.store.beginMerge(r.generation, { armed: true })
        submitted.push(f.now())
        return { status: 0, out: 'fixture transport and readback' }
      },
    }
  )
  return { code, receipts, submitted, observations }
}

it('150 minutes queued and running CI opens a full window only after green', () => {
  const f = fixture(),
    start = f.now(),
    a = f.reserve(10, 'a')
  const result = follow(f, a, start + 150 * 60_000)
  expect(result.code).toBe(0)
  expect(result.submitted).toEqual([start + 150 * 60_000])
  const entry = f.store.inspect().state.entries[0]
  expect(entry).toMatchObject({ status: 'done', attempts: 1 })
  expect(entry.history[0]).toMatchObject({
    mergeStartedAt: start + 150 * 60_000,
    mergeExpires: start + 210 * 60_000,
  })
  const polls = result.receipts.filter((r) => r.result === 'lane-ci-observation')
  expect(polls[0]).toMatchObject({
    poll: 1,
    observedAt: new Date(start).toISOString(),
    childStatus: 3,
    unsettled: ['verify-local'],
    reason: 'required CI pending',
  })
  expect(polls.at(-1)).toMatchObject({ childStatus: 0, status: 'success' })
  expect(polls.map((r) => r.poll)).toEqual(polls.map((_, i) => i + 1))
})

it.each(['refused', 'timeout'])('CI %s keeps the original failure and cooldown rules', (kind) => {
  const f = fixture(),
    start = f.now(),
    a = f.reserve(10, 'a')
  const result = follow(f, a, Infinity, kind === 'refused' ? 'refused' : 'pending')
  expect(result.code).toBe(6)
  expect(result.submitted).toEqual([])
  expect(f.now()).toBe(kind === 'refused' ? start : start + CI_MS)
  expect(f.store.inspect().state.entries[0]).toMatchObject({ status: 'needs-human', attempts: 1 })
  f.set(f.now() + COOLDOWN_MS)
  const b = f.reserve(20, 'd')
  expect(f.activate(b).generation).toBe(b.generation)
})

it('RCA replay #1658/#1659 keeps the window until the real 06:14:12 green time', () => {
  const at = (clock) => Date.parse(`2026-11-07T${clock}+08:00`)
  // Historical immutable-receipt timeline from the RCA, never read the real lane.
  const oldAttempts = [
    { reserve: at('03:12:46'), yield: at('04:12:01') },
    { reserve: at('04:29:00'), yield: at('05:28:15') },
  ]
  const green = at('06:14:12')
  expect(oldAttempts.every((a) => a.yield === a.reserve + 60 * 60_000 - 45_000)).toBe(true)
  expect(oldAttempts.at(-1).yield).toBeLessThan(green)

  const f = fixture(at('03:12:46')),
    a = f.reserve(1658, 'a')
  expect(a.replacement.pr).toBe(1659)
  const result = follow(f, a, green)
  expect(result.code).toBe(0)
  const entry = f.store.inspect().state.entries[0]
  expect(entry).toMatchObject({ status: 'done', attempts: 1 })
  // Polls are 30s; the first observed green is no later than green+30s.
  expect(entry.history[0].mergeStartedAt).toBeGreaterThanOrEqual(green)
  expect(entry.history[0].mergeStartedAt).toBeLessThan(green + 30_000)
  expect(entry.history[0].mergeExpires - entry.history[0].mergeStartedAt).toBe(LANE_MS)
  // External reader sees the actual persisted state without a shared-lane fallback.
  const read = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import {readFileSync} from 'node:fs'; console.log(readFileSync(${JSON.stringify(f.store.path)},'utf8'))`,
    ],
    { encoding: 'utf8' }
  )
  expect(read.status).toBe(0)
  expect(JSON.parse(read.stdout)).toEqual(JSON.parse(readFileSync(f.store.path, 'utf8')))
})

it('unknown merge outcome is observed without a second mutation', () => {
  const f = fixture(),
    a = f.reserve(10, 'a')
  f.activate(a)
  f.store.beginMerge(a.generation, { armed: true })
  expect(f.store.candidate(a.replacement.pr, a.replacement.head).blocked).toBe(true)
  expect(() => f.store.beginMerge(a.generation, { armed: true })).toThrow(/intent/)
  expect(f.store.availability(a.source).code).toBe(6)
  expect(f.store.inspect().state.entries[0].attempts).toBe(1)
})

it('native offline replay distinguishes historical v1 from base-to-HEAD pending demand', () => {
  const child = spawnSync(
    process.execPath,
    [resolve('tests/scripts/fixtures/global-path-lane/ci-wait-witness.mjs')],
    { encoding: 'utf8', timeout: 10_000 }
  )
  expect(child.status, child.stdout + child.stderr).toBe(0)
  expect(JSON.parse(child.stdout).results).toContain('150m')
  expect(JSON.parse(child.stdout).results).toContainEqual(
    expect.objectContaining({ historical: 'needs-human before green', current: 'active at green' })
  )
  expect(JSON.parse(child.stdout).results).toContainEqual(
    expect.objectContaining({
      scenario: 'base-vs-head-multiple-pending',
      baseRevision: 'fda6ceb-single-pending-v2-fixture',
      before: {
        secondReserveCode: 5,
        merged: false,
        mergeStartedAt: null,
        firstStatus: 'awaitingCi',
      },
      after: expect.objectContaining({
        secondReserveCode: 0,
        merged: true,
        firstStatus: 'awaitingCi',
      }),
    })
  )
})
