// @vitest-environment node
// @ts-check
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executeQueue, followLaneReplacement, parseArgs } from '../../scripts/merge-queue.mjs'
import { LaneStore, laneHash, admitLane } from '../../scripts/lib/global-path-lane.mjs'
import { driverEntry, verifyDriverResume } from '../../scripts/lib/global-path-lane-driver.mjs'
import { saveState } from '../../scripts/lib/main-ci-safety.mjs'
const roots = []
afterEach(() => roots.splice(0).forEach((p) => rmSync(p, { recursive: true, force: true })))
const H = 'a'.repeat(40),
  M = 'b'.repeat(40),
  N = 'c'.repeat(40),
  B = 'd'.repeat(40),
  repo = 'qw2811569/portfolio-dashboard'

it.each(['CLOSED', 'HEAD_CHANGED', 'DRY_RUN'])(
  'queue legacy acknowledgement uses its recorded head when the remote source is %s',
  (kind) => {
    const root = mkdtempSync(join(tmpdir(), 'lane-queue-legacy-'))
    roots.push(root)
    const time = 1000000,
      source = { pr: 123, head: H, bodyDigest: laneHash('approved') },
      attempt = join(root, 'attempt.json')
    writeFileSync(
      attempt,
      JSON.stringify({ schema: 'p1-reverification/v1', input: { ...source, main: M }, intents: [] })
    )
    const store = new LaneStore({
      path: join(root, 'lane/state.json'),
      now: () => time,
      safety: () => ({ release() {} }),
      verifyMain: () => true,
    })
    store.init()
    store.reserve(source, M, attempt, laneHash('proof'))
    const state = store.inspect().state,
      entry = state.entries[0]
    state.schema = 'global-path-lane/v1'
    entry.status = 'waiting'
    entry.history = [
      {
        generation: 'old-source',
        reviewStatus: 'PASS',
        main: M,
        started: time,
        expires: time + 60 * 60_000,
        attemptPath: attempt,
      },
    ]
    const digest = store.persist(state),
      before = store.inspect()
    store.safety = () => {
      throw Error('merge authority forbidden')
    }
    store.metadataSafety = () => ({ release() {} })
    const calls = [],
      receipts = []
    const code = executeQueue(
      parseArgs([
        '--pr',
        '123',
        '--ack-lane-receipt',
        digest,
        ...(kind === 'DRY_RUN' ? ['--dry-run'] : []),
      ]),
      {
        laneStore: store,
        acquireMergeSafety: () => {
          calls.push('merge-safety')
          if (kind === 'DRY_RUN') return { release() {} }
          throw Error('merge authority forbidden')
        },
        toolIdentity: () => ({ ok: true }),
        preflight: () => {
          calls.push('preflight')
          return kind === 'CLOSED'
            ? { ok: false, reason: 'PR #123 is CLOSED' }
            : { ok: true, branch: 'topic', base: 'main', worktree: root, head: 'e'.repeat(40) }
        },
        run: () => {
          calls.push('remote-git')
          throw Error('remote source must not be read')
        },
        merge: () => {
          calls.push('merge')
          throw Error('ack never merges')
        },
        mainHealth: () => {
          calls.push('health')
          throw Error('ack does not require main health')
        },
        writeReceipt: (r) => receipts.push(r),
      }
    )
    expect(code).toBe(0)
    if (kind === 'DRY_RUN') {
      expect(calls).toEqual(['merge-safety', 'preflight'])
      expect(receipts).toEqual([])
      expect(store.inspect()).toEqual(before)
      return
    }
    expect(calls).toEqual([])
    expect(receipts).toContainEqual(
      expect.objectContaining({ result: 'lane-legacy-acknowledged', pr: 123, sourceHead: H })
    )
    const after = store.inspect()
    expect(after.state.entries[0]).toMatchObject({ status: 'manual', manualAck: true, attempts: 1 })
    expect(after.state.entries[0].history).toEqual(before.state.entries[0].history)
    expect(store.migratePreflight().ready).toBe(true)
  }
)

function acknowledgementFixture(schema = 'global-path-lane/v2') {
  const root = mkdtempSync(join(tmpdir(), 'lane-queue-ack-'))
  roots.push(root)
  const now = 1_000_000,
    body = 'reviewed source\n\n## Authorized scope\n- `feature.txt`\n',
    store = new LaneStore({
      path: join(root, 'lane/state.json'),
      now: () => now,
      safety: () => ({ armed: true, release() {} }),
      verifyMain: () => true,
    })
  store.init()
  store.reserve({ pr: 123, head: H, bodyDigest: laneHash(body) }, M, '/initial')
  const state = store.inspect().state,
    template = state.entries[0]
  state.schema = schema
  state.entries = [H, N].map((head, index) => {
    const entry = structuredClone(template),
      attemptPath = join(root, `attempt-${index}.json`)
    Object.assign(entry, {
      id: `123:${head}`,
      head,
      status: schema === 'global-path-lane/v1' ? 'waiting' : 'needs-human',
      order: ++state.seq,
    })
    writeFileSync(
      attemptPath,
      JSON.stringify({
        schema: 'p1-reverification/v1',
        input: { pr: entry.pr, head, bodyDigest: entry.bodyDigest, main: M },
        intents: [],
      })
    )
    entry.history = [
      schema === 'global-path-lane/v1'
        ? {
            generation: `legacy-${index}`,
            reviewStatus: 'PASS',
            main: M,
            started: now,
            expires: now + 60 * 60_000,
            attemptPath,
          }
        : {
            ...entry.history[0],
            generation: `pending-${index}`,
            requestId: `request-${index}`,
            candidateHead: head,
            attemptPath,
          },
    ]
    return entry
  })
  store.persist(state)
  const merges = [],
    receipts = [],
    calls = []
  const execute = (remoteHead, prs = ['123']) =>
    executeQueue(
      parseArgs([
        ...prs.flatMap((pr) => ['--pr', pr]),
        '--ack-lane-receipt',
        store.inspect().digest,
      ]),
      {
        laneStore: store,
        acquireMergeSafety: () => {
          calls.push('merge-safety')
          return { release() {} }
        },
        toolIdentity: () => ({ ok: true }),
        optimisticPolicyEnabled: () => true,
        mainHealth: () => ({ ok: true }),
        now: () => now,
        preflight: () => ({ ok: true, branch: 'topic', base: 'main', worktree: root }),
        run: (_bin, args) => {
          calls.push('transport')
          if (args[0] === 'fetch') return { status: 0, out: '', err: '' }
          if (args[0] === 'rev-parse')
            return { status: 0, out: args[1] === 'HEAD' ? remoteHead : M, err: '' }
          if (args[0] === 'ls-remote')
            return {
              status: 0,
              out: `${args.at(-1) === 'refs/heads/main' ? M : remoteHead}\t${args.at(-1)}`,
              err: '',
            }
          if (args[0] === 'pr' && args[1] === 'view')
            return {
              status: 0,
              out: JSON.stringify({
                headRefOid: remoteHead,
                body,
                state: 'OPEN',
                baseRefName: 'main',
              }),
              err: '',
            }
          throw Error('unexpected ack transport: ' + args)
        },
        merge: () => {
          admitLane({ pr: 123, head: remoteHead, main: M }, store, () => false).assertLive()
          merges.push(remoteHead)
          return { status: 0, out: 'fixture merged', err: '' }
        },
        writeReceipt: (receipt) => receipts.push(receipt),
      }
    )
  return { store, execute, merges, receipts, calls }
}

it.each(['retired', 'moved', 'prefer-source', 'prefer-replacement'])(
  'queue v2 acknowledgement resolves recorded identity: %s',
  (kind) => {
    const f = acknowledgementFixture(),
      state = f.store.inspect().state
    if (kind === 'retired' || kind === 'moved') {
      state.entries[0].status = 'manual'
      state.entries[0].manualAck = true
    }
    if (kind === 'prefer-replacement') {
      state.entries[1].history[0].candidateHead = B
      state.entries[1].history[0].replacement = {
        pr: 456,
        head: B,
        bodyDigest: laneHash('candidate'),
        machineDigest: laneHash('proof'),
      }
    }
    f.store.persist(state)
    const before = f.store.inspect(),
      remoteHead = ['moved', 'prefer-replacement'].includes(kind) ? B : N
    expect(f.execute(remoteHead)).toBe(0)
    const after = f.store.inspect()
    expect(after.state.entries[0]).toEqual(before.state.entries[0])
    expect(after.state.entries[1]).toMatchObject({ status: 'manual', manualAck: true, attempts: 1 })
    expect(after.state.entries[1].history).toEqual(before.state.entries[1].history)
    expect(after.state.cooldownUntil).toBe(before.state.cooldownUntil)
    expect(f.merges).toEqual([remoteHead])
  }
)

it.each([
  ['global-path-lane/v1', false],
  ['global-path-lane/v2', false],
  ['global-path-lane/v2', true],
])(
  'queue acknowledgement refuses ambiguous entries without guessing: %s exact-both=%s',
  (schema, exactBoth) => {
    const f = acknowledgementFixture(schema),
      error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      if (exactBoth) {
        const state = f.store.inspect().state
        state.entries[0].history[0].candidateHead = N
        state.entries[0].history[0].replacement = {
          pr: 456,
          head: N,
          bodyDigest: laneHash('candidate'),
          machineDigest: laneHash('proof'),
        }
        f.store.persist(state)
      }
      const before = f.store.inspect()
      let code, thrown
      try {
        code = f.execute(exactBoth ? N : B)
      } catch (error) {
        thrown = error
      }
      expect(f.store.inspect()).toEqual(before)
      expect(thrown).toBeUndefined()
      expect(code).toBe(1)
      expect(f.merges).toEqual([])
      if (schema === 'global-path-lane/v1')
        expect(error.mock.calls.flat().join(' ')).toContain('--ack-legacy')
    } finally {
      error.mockRestore()
    }
  }
)

it('queue v1 acknowledgement filters retired records before confirming the pending record', () => {
  const f = acknowledgementFixture('global-path-lane/v1'),
    state = f.store.inspect().state
  state.entries[0].status = 'manual'
  state.entries[0].manualAck = true
  f.store.persist(state)
  f.store.safety = () => {
    throw Error('legacy acknowledgement must not acquire merge safety')
  }
  const before = f.store.inspect()
  expect(f.execute(B)).toBe(0)
  const after = f.store.inspect()
  expect(after.state.entries[0]).toEqual(before.state.entries[0])
  expect(after.state.entries[1]).toMatchObject({ status: 'manual', manualAck: true, attempts: 1 })
  expect(after.state.entries[1].history).toEqual(before.state.entries[1].history)
  expect(f.calls).toEqual([])
  expect(f.merges).toEqual([])
})

it('queue v1 acknowledgement refuses multiple requested PRs without acknowledging the first', () => {
  const f = acknowledgementFixture('global-path-lane/v1'),
    state = f.store.inspect().state
  state.entries[0].status = 'manual'
  state.entries[0].manualAck = true
  f.store.persist(state)
  const before = f.store.inspect()
  expect(f.execute(B, ['123', '124'])).toBe(1)
  expect(f.store.inspect()).toEqual(before)
  expect(f.merges).toEqual([])
})

function scenario({
  overlap = [],
  peerPhase = null,
  drift = false,
  ci = [3, 0],
  mainDrift = false,
  registered = false,
  registeredPending = false,
  queueArgs = [],
  acknowledge = false,
  blockedAfterReserve = false,
  expiredManual = false,
  pollElapsedMs = 30_000,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lane-queue-'))
  roots.push(root)
  let time = 1_000_000,
    sourceReads = 0,
    prepared = 0,
    legacyPrepared = 0,
    followed = 0,
    observations = 0
  const store = new LaneStore({
    path: join(root, 'lane/state.json'),
    now: () => time,
    safety: () => ({ release() {} }),
    verifyMain: () => true,
  })
  store.init()
  let peer
  if (peerPhase) {
    const source = { pr: 44, head: 'e'.repeat(40), bodyDigest: laneHash('other') }
    const reserved = store.reserve(source, M, '/other')
    expect(reserved.code).toBe(0)
    const replacement = {
      pr: 45,
      head: 'f'.repeat(40),
      bodyDigest: laneHash('peer candidate'),
      machineDigest: laneHash('peer proof'),
    }
    store.bind(reserved.lane.generation, replacement)
    if (peerPhase === 'active')
      store.activate(
        reserved.lane.generation,
        { pr: replacement.pr, head: replacement.head, main: M },
        { armed: true }
      )
    else expect(peerPhase).toBe('awaitingCi')
    peer = { source, replacement, generation: reserved.lane.generation }
  }
  const body = 'reviewed source\n\n## Authorized scope\n- `feature.txt`\n',
    candidateBody = 'candidate body',
    calls = [],
    receipts = [],
    preflights = []
  let ack, manualCandidate
  if (expiredManual) {
    const a = store.reserve(
      { pr: 123, head: H, bodyDigest: laneHash(body) },
      M,
      '/manual',
      undefined,
      'MANUAL'
    )
    manualCandidate = {
      pr: 456,
      head: N,
      bodyDigest: laneHash(candidateBody),
      machineDigest: laneHash('manual'),
    }
    store.bind(a.lane.generation, manualCandidate)
    time += 60 * 60_000
  }
  if (registered || registeredPending) {
    const src = { pr: 99, head: 'e'.repeat(40), bodyDigest: laneHash('original') }
    const a = store.reserve(src, M, '/old')
    store.bind(a.lane.generation, {
      pr: 123,
      head: H,
      bodyDigest: laneHash(body),
      machineDigest: laneHash('proof'),
    })
    if (!registeredPending) store.needsHuman(src, 'expired registered candidate', a.lane.generation)
    if (acknowledge) ack = store.inspect().digest
  }
  const proof = {
    schema: 'optimistic-overlap-refusal/v1',
    repo,
    pr: 123,
    head: H,
    main: M,
    base: 'main',
    branch: 'topic',
    proof: {
      ok: false,
      mode: 'optimistic',
      base: B,
      head: H,
      main: M,
      overlap,
      global: ['config/raw-number-ratchet-baseline.json'],
    },
  }
  const initialDigest = store.inspect().digest
  const code = executeQueue(
    parseArgs([
      '--pr',
      '123',
      ...(queueArgs.length ? queueArgs : ['--pr', '124']),
      ...(ack ? ['--ack-lane-receipt', ack] : []),
    ]),
    {
      laneStore: store,
      acquireMergeSafety: () => ({ release() {} }),
      toolIdentity: () => ({ ok: true }),
      optimisticPolicyEnabled: () => true,
      mainHealth: () => ({ ok: true }),
      receiptDir: root,
      now: () => time,
      sleep: (n) => (time += Math.max(n, pollElapsedMs)),
      writeReceipt: (r) => receipts.push(r),
      preflight: (pr) => {
        preflights.push(pr)
        return { ok: true, branch: 'topic', base: 'main', worktree: root }
      },
      run: (bin, args) => {
        calls.push({ bin, args })
        if (args[0] === 'fetch') return { status: 0, out: '', err: '' }
        if (args[0] === 'rev-parse') return { status: 0, out: args[1] === 'HEAD' ? H : M, err: '' }
        if (args[0] === 'ls-remote')
          return {
            status: 0,
            out:
              (args.at(-1) === 'refs/heads/main' ? (mainDrift ? 'f'.repeat(40) : M) : H) +
              '\t' +
              args.at(-1),
            err: '',
          }
        if (args[0] === 'pr' && args[1] === 'view') {
          if (args[2] === '456')
            return {
              status: 0,
              out: JSON.stringify({
                headRefOid: N,
                body: candidateBody,
                state: 'OPEN',
                baseRefName: 'main',
              }),
              err: '',
            }
          sourceReads++
          return {
            status: 0,
            out: JSON.stringify({
              headRefOid: H,
              state: 'OPEN',
              baseRefName: 'main',
              body: drift && sourceReads > 1 ? body + 'scope drift' : body,
            }),
            err: '',
          }
        }
        throw Error('unexpected ' + args)
      },
      merge: (args) => {
        calls.push({ merge: args })
        if (args[args.indexOf('--pr') + 1] === '124')
          return { status: 0, out: 'merged next', err: '' }
        if (args.includes('--overlap-receipt')) {
          saveState(args[args.indexOf('--overlap-receipt') + 1], proof)
          return { status: 1, out: '', err: 'overlap' }
        }
        if (args.includes('--observe-ci-once')) {
          observations++
          const status = ci.shift() ?? 3
          const candidate = store.candidate(456, N)
          return {
            status,
            err: '',
            out: JSON.stringify({
              schema: 'merge-pr-ci-observation/v1',
              status: status === 0 ? 'success' : status === 3 ? 'pending' : 'refused',
              repo,
              sourcePr: 123,
              sourceHead: H,
              sourceBodyDigest: laneHash(body),
              candidatePr: 456,
              candidateHead: N,
              candidateBodyDigest: laneHash(candidateBody),
              generation: candidate.generation,
              reservedMain: M,
            }),
          }
        }
        followed++
        expect(args).not.toContain('--overlap-receipt')
        expect(args[args.indexOf('--expect-head') + 1]).toBe(N)
        const owner = store.candidate(456, N)
        store.activate(owner.generation, { pr: 456, head: N, main: M }, { armed: true })
        store.beginMerge(owner.generation, { armed: true })
        return { status: 0, out: '', err: '' }
      },
      reverify: (input) => {
        prepared++
        if (!input.globalLane) legacyPrepared++
        const r = {
          status: 'pending',
          originalPr: 123,
          sourceHead: H,
          main: M,
          newHead: N,
          reviewInherited: false,
          ciInherited: false,
          worktree: root,
          replacementBodyDigest: laneHash(candidateBody),
          replacementPr: { number: 456, head: N, url: `https://github.com/${repo}/pull/456` },
        }
        if (input.globalLane) {
          expect(
            receipts.some((r) => r.result === 'source-snapshot' && r.bodyDigest === laneHash(body))
          ).toBe(true)
          const reserved = store.reserve(
            { pr: 123, head: H, bodyDigest: laneHash(body) },
            M,
            '/prepared',
            undefined,
            overlap.length ? 'MANUAL' : 'PASS'
          )
          expect(reserved.code).toBe(0)
          r.lane = store.bind(reserved.lane.generation, {
            pr: 456,
            head: N,
            bodyDigest: laneHash(candidateBody),
            machineDigest: laneHash('proof'),
          }).lane
          r.mechanicalReview = { status: overlap.length ? 'MANUAL' : 'PASS' }
        }
        if (blockedAfterReserve)
          return {
            status: 'blocked',
            reason: 'source changed',
            mutationStarted: false,
            lane: r.lane,
          }
        return r
      },
    }
  )
  return {
    initialDigest,
    code,
    prepared,
    legacyPrepared,
    followed,
    observations,
    store,
    receipts,
    calls,
    preflights,
    manualCandidate,
    peer,
  }
}
describe('global lane reaches actual ordered queue consumer', () => {
  it('fresh replacement waits exact-head CI then merges and continues the original sequence', () => {
    const f = scenario()
    expect(f.code).toBe(0)
    expect(f.prepared).toBe(1)
    expect(f.followed).toBe(1)
    expect(f.observations).toBe(2)
    expect(f.preflights).toEqual(['123', '124'])
    expect(f.store.inspect().state.active).toBeNull()
    expect(
      f.receipts.some((r) => r.result === 'merged' && r.replacementPr === 456 && r.head === N)
    ).toBe(true)
  })
  it('overlap AND global keeps manual exit3 and protects its CI without automatic follow', () => {
    const f = scenario({ overlap: ['feature.txt'] })
    expect(f.code).toBe(3)
    expect(f.prepared).toBe(1)
    expect(f.followed).toBe(0)
    expect(f.store.inspect().state.active.reviewStatus).toBe('MANUAL')
  })
  it('pending global-only peer allows another candidate to merge through the lane protocol', () => {
    const f = scenario({ peerPhase: 'awaitingCi' })
    expect(f.code).toBe(0)
    expect(f.prepared).toBe(1)
    expect(f.legacyPrepared).toBe(0)
    expect(f.followed).toBe(1)
    expect(f.preflights).toEqual(['123', '124'])
    const peer = f.store.candidate(f.peer.replacement.pr, f.peer.replacement.head)
    expect(peer.phase).toBe('awaitingCi')
    expect(peer.history.mergeStartedAt).toBeNull()
    expect(peer.history.mergeExpires).toBeNull()
    expect(f.store.inspect().state.entries.find((e) => e.pr === 44).attempts).toBe(1)
  })
  it('busy global-only source with an active peer never reaches the old replacement builder', () => {
    const f = scenario({ peerPhase: 'active' })
    expect(f.code).toBe(5)
    expect(f.prepared).toBe(0)
    expect(f.legacyPrepared).toBe(0)
    expect(f.followed).toBe(0)
    expect(f.preflights).toEqual(['123'])
    expect(f.receipts.at(-1)).toMatchObject({ result: 'lane-yielded', code: 5 })
    expect(f.store.inspect().state.active.generation).toBe(f.peer.generation)
  })
  it('body widened during initial wait cannot inherit source equivalence', () => {
    const f = scenario({ drift: true })
    expect(f.code).toBe(6)
    expect(f.prepared).toBe(0)
  })
  it('main drift while following yields without a replacement-of-replacement', () => {
    const f = scenario({ mainDrift: true })
    expect(f.code).toBe(5)
    expect(f.prepared).toBe(1)
    expect(f.followed).toBe(0)
  })
  it('never treats red CI as merge success and never continues later queue entries', () => {
    const f = scenario({ ci: [1] })
    expect(f.code).toBe(6)
    expect(f.prepared).toBe(1)
    expect(f.preflights).toEqual(['123'])
    expect(f.receipts.some((r) => r.result === 'merged')).toBe(false)
  })
  it('pending CI ends at the ORIGINAL lane deadline, without renewal', () => {
    const f = scenario({ ci: [], pollElapsedMs: 120 * 60_000 })
    expect(f.code).toBe(6)
    expect(f.prepared).toBe(1)
    expect(f.store.inspect().state.entries[0].attempts).toBe(1)
    expect(f.observations).toBeGreaterThan(1)
    expect(f.receipts.at(-1)).toMatchObject({ result: 'needs-human' })
  })
  it('pending observation is a bounded restart checkpoint, never an admission token', () => {
    const deadline = 1_000_000 + 600 * 60_000
    const f = scenario({ ci: [3, 0], queueArgs: ['--deadline', String(deadline)] })
    expect(f.code).toBe(0)
    const pending = f.receipts.find(
      (r) => r.result === 'lane-ci-observation' && r.status === 'pending'
    )
    expect(() => verifyDriverResume(pending, deadline, 1_000_000)).not.toThrow()
    expect(pending).toMatchObject({
      phase: 'awaitingCi',
      phaseDeadline: 1_000_000 + 360 * 60_000,
      deadline,
    })
  })
  it('inactive registered candidates never enter the old replacement builder', () => {
    const f = scenario({ registered: true })
    expect(f.code).toBe(6)
    expect(f.prepared).toBe(0)
    expect(f.followed).toBe(0)
  })
  it('exact receipt acknowledgement returns ONLY the latest candidate to the manual old path', () => {
    const f = scenario({ registered: true, acknowledge: true })
    expect(f.code).toBe(3)
    expect(f.prepared).toBe(1)
    expect(f.followed).toBe(0)
    expect(f.store.inspect().state.entries[0].attempts).toBe(1)
  })
  it('blocked pre-publication child releases its active window', () => {
    const f = scenario({ blockedAfterReserve: true })
    expect(f.code).toBe(6)
    expect(f.store.inspect().state.active).toBeNull()
    expect(f.store.inspect().state.entries[0].status).toBe('needs-human')
  })
  it('expired MANUAL source exits3 with latest candidate without reaching reverify', () => {
    const f = scenario({ expiredManual: true })
    expect(f.code).toBe(3)
    expect(f.prepared).toBe(0)
    expect(f.receipts.at(-1)).toMatchObject({
      result: 'manual-replacement',
      candidate: { ...f.manualCandidate, reviewStatus: 'MANUAL' },
    })
    expect(f.store.inspect().state.entries[0].status).toBe('manual')
  })
})

function observationFixture(race = false) {
  const root = mkdtempSync(join(tmpdir(), 'lane-observation-'))
  roots.push(root)
  let time = 1_000_000,
    observations = 0,
    merges = 0
  const start = time,
    source = { pr: 123, head: H, bodyDigest: laneHash('source') }
  const store = new LaneStore({
    path: join(root, 'lane/state.json'),
    now: () => time,
    safety: () => ({ release() {} }),
    lock: () => () => {},
    verifyMain: () => true,
  })
  store.init()
  const r = store.reserve(source, M, '/attempt', laneHash('proof'), 'PASS', 'one-request')
  store.bind(r.lane.generation, {
    pr: 456,
    head: N,
    bodyDigest: laneHash('candidate'),
    machineDigest: laneHash('proof'),
  })
  const replacement = {
    lane: store.assertReservation(r.lane.generation),
    replacementPr: { number: 456 },
    newHead: N,
    replacementBodyDigest: laneHash('candidate'),
    worktree: root,
  }
  const receipts = []
  const deps = {
    laneStore: store,
    now: () => time,
    sleep: (ms) => {
      time += ms
    },
    toolIdentity: () => ({ ok: true }),
    writeReceipt: (r) => receipts.push(r),
    run: (_bin, args) => ({
      status: 0,
      err: '',
      out:
        args[0] === 'ls-remote'
          ? M + '\trefs/heads/main'
          : JSON.stringify({
              headRefOid: args[2] === '123' ? H : N,
              body: args[2] === '123' ? 'source' : 'candidate',
              state: 'OPEN',
              baseRefName: 'main',
            }),
    }),
    merge: (args) => {
      if (args.includes('--observe-ci-once')) {
        observations++
        const observation = {
          status: time - start >= 120 * 60_000 ? 0 : 3,
          out: JSON.stringify({
            schema: 'merge-pr-ci-observation/v1',
            repo,
            status: time - start >= 120 * 60_000 ? 'success' : 'pending',
            sourcePr: 123,
            sourceHead: H,
            sourceBodyDigest: source.bodyDigest,
            candidatePr: 456,
            candidateHead: N,
            candidateBodyDigest: laneHash('candidate'),
            generation: r.lane.generation,
            reservedMain: M,
          }),
        }
        if (race && observation.status === 0) {
          store.yield(source, 'known drift', r.lane.generation)
          time += 15 * 60_000
          const next = store.reserve(
            source,
            M,
            '/attempt',
            laneHash('proof'),
            'PASS',
            'second-request'
          )
          expect(next.code).toBe(0)
          store.bind(next.lane.generation, {
            pr: 456,
            head: N,
            bodyDigest: laneHash('candidate'),
            machineDigest: laneHash('proof'),
          })
        }
        return observation
      }
      try {
        const generation = args.includes('--lane-generation')
          ? args[args.indexOf('--lane-generation') + 1]
          : undefined
        const admission = admitLane(
          { pr: 456, head: N, main: M, preflight: true, generation },
          store,
          () => false
        )
        admission.activate({ armed: true })
        admission.assertLive()
        store.beginMerge(admission.generation, { armed: true })
        merges++
        return { status: 0, out: 'merged' }
      } catch (error) {
        return { status: error.code ?? 1, out: '', err: error.message }
      }
    },
  }
  const follow = (waitMinutes = 0, deadline) =>
    followLaneReplacement(
      {
        replacement,
        input: { ...source, repo, main: M },
        opts: { waitMinutes, deadline },
        pre: { worktree: root },
        reqArgs: [],
        repoArgs: [],
        deadline: time + (waitMinutes || 90) * 60_000,
      },
      deps
    )
  return {
    store,
    follow,
    start,
    receipts,
    deps,
    observations: () => observations,
    merges: () => merges,
  }
}
it('CI success observed for G1 cannot submit or release a later G2 for the same candidate', () => {
  const f = observationFixture(true)
  expect(f.follow()).toBe(6)
  expect(f.merges()).toBe(0)
  const entry = f.store.inspect().state.entries[0]
  expect(entry).toMatchObject({ status: 'awaitingCi', attempts: 2 })
  expect(entry.history.every((h) => h.mergeStartedAt === null)).toBe(true)
  expect(f.store.inspect().state.active).toBeNull()
})
it('120 minutes of CI waiting ignores the old parent deadline and grants a complete window once', () => {
  const f = observationFixture()
  expect(f.follow()).toBe(0)
  const entry = f.store.inspect().state.entries[0],
    history = entry.history[0]
  expect(entry.attempts).toBe(1)
  expect(history.mergeStartedAt).toBe(f.start + 120 * 60_000)
  expect(history.mergeExpires - history.mergeStartedAt).toBe(60 * 60_000)
  expect(f.merges()).toBe(1)
})
it('short observation ends read-only and restart keeps the same request generation and CI deadline', () => {
  const f = observationFixture(),
    before = f.store.inspect()
  expect(f.follow(30)).toBe(7)
  expect(f.store.inspect().digest).toBe(before.digest)
  expect(f.store.inspect().state.active).toBeNull()
  expect(f.receipts.at(-1)).toMatchObject({
    schema: 'lane-observation-ended/v1',
    phase: 'awaitingCi',
    generation: before.state.entries[0].history[0].generation,
  })
  expect(f.follow()).toBe(0)
  expect(f.store.inspect().state.entries[0].history).toHaveLength(1)
  expect(f.store.inspect().state.entries[0].history[0].ciDeadline).toBe(
    before.state.entries[0].history[0].ciDeadline
  )
  expect(f.merges()).toBe(1)
})

it('generation-pinned resume refuses a newer owner without mutation or publication', () => {
  const f = scenario({
    registeredPending: true,
    queueArgs: ['--lane-generation', 'stale-generation'],
  })
  expect(f.code).toBe(6)
  expect(f.prepared).toBe(0)
  expect(f.followed).toBe(0)
  expect(f.store.inspect().digest).toBe(f.initialDigest)
  expect(f.store.inspect().state.entries[0]).toMatchObject({ attempts: 1, status: 'awaitingCi' })
})
it.each(
  [
    ['--pr', '1', '--pr', '2', '--lane-generation', 'g'],
    ['--pr', '1', '--lane-generation', 'g', '--lane-generation', 'h'],
    ['--pr', '1', '--lane-generation', '../escape'],
  ].map((args) => ({ args }))
)('rejects invalid generation resume arguments %j', ({ args }) => {
  expect(() => parseArgs(args)).toThrow(/generation/)
})

it.each([1, 3, 4])(
  'temporary child refusal %s leaves a bounded resumable lane-poll checkpoint',
  (status) => {
    const f = observationFixture(),
      original = f.deps.merge,
      deadline = f.start + 600 * 60_000
    let attempts = 0
    f.deps.merge = (args, ...rest) =>
      !args.includes('--observe-ci-once') && attempts++ === 0
        ? { status, out: '', err: 'temporary pre-intent refusal' }
        : original(args, ...rest)
    expect(f.follow(0, deadline)).toBe(0)
    const poll = f.receipts.find((r) => r.result === 'lane-poll' && r.status === status)
    expect(poll).toMatchObject({
      retryable: true,
      phase: 'awaitingCi',
      deadline,
      phaseDeadline: f.start + 360 * 60_000,
    })
    expect(() => verifyDriverResume(poll, deadline, f.store.now())).not.toThrow()
    expect(f.merges()).toBe(1)
  }
)
it('pre-submission child failure is reconciled before retry and known red CI releases FIFO', () => {
  const f = observationFixture(),
    original = f.deps.merge
  let failed = false
  f.deps.merge = (args, ...rest) => {
    if (!args.includes('--observe-ci-once')) {
      failed = true
      return { status: 1, out: '', err: 'not a machine protocol' }
    }
    const r = original(args, ...rest)
    if (failed) {
      const v = JSON.parse(r.out)
      v.status = 'refused'
      return { status: 1, out: JSON.stringify(v), err: '' }
    }
    return r
  }
  expect(f.follow()).toBe(6)
  expect(f.store.inspect().state.entries[0]).toMatchObject({ status: 'needs-human', attempts: 1 })
  expect(f.store.inspect().state.cooldownUntil).toBeGreaterThan(f.store.now())
  expect(f.store.inspect().state.active).toBeNull()
  expect(f.merges()).toBe(0)
})
it('unknown child merge intent is never marked retryable or converted to a known refusal', () => {
  const f = observationFixture(),
    original = f.deps.merge
  f.deps.merge = (args, ...rest) => {
    if (args.includes('--observe-ci-once')) return original(args, ...rest)
    const h = f.store.inspect().state.entries[0].history[0]
    f.store.activate(h.generation, { pr: 456, head: N, main: M }, { armed: true })
    f.store.beginMerge(h.generation, { armed: true })
    return { status: 1, out: '', err: 'unknown transport' }
  }
  expect(f.follow()).toBe(1)
  expect(f.store.inspect().state.entries[0]).toMatchObject({ status: 'active', mergeIntent: true })
  expect(f.receipts.some((r) => r.result === 'lane-poll' && r.retryable === true)).toBe(false)
  expect(f.merges()).toBe(0)
})

it('known terminal child failure is read back without another poll or cooldown renewal', () => {
  const f = observationFixture(),
    original = f.deps.merge
  let childCalls = 0,
    terminal
  f.deps.merge = (args, ...rest) => {
    if (args.includes('--observe-ci-once')) return original(args, ...rest)
    childCalls++
    const h = f.store.inspect().state.entries[0].history[0]
    f.store.needsHumanGeneration(h.generation, 'latest CI red')
    terminal = f.store.inspect().digest
    return { status: 1, out: '', err: 'human diagnostic, not protocol' }
  }
  expect(f.follow()).toBe(6)
  expect(childCalls).toBe(1)
  expect(f.store.inspect().digest).toBe(terminal)
  expect(f.receipts.at(-1).result).toBe('needs-human')
  expect(f.receipts.some((r) => r.retryable === true)).toBe(false)
})

it('child activation before a safe refusal checkpoints the canonical active clock', () => {
  const f = observationFixture(),
    original = f.deps.merge,
    deadline = f.start + 600 * 60_000
  let calls = 0
  f.deps.merge = (args, ...rest) => {
    if (args.includes('--observe-ci-once') || calls++ > 0) return original(args, ...rest)
    const h = f.store.inspect().state.entries[0].history[0]
    f.store.activate(h.generation, { pr: 456, head: N, main: M }, { armed: true })
    return { status: 4, out: '', err: 'safe pre-intent refusal' }
  }
  expect(f.follow(0, deadline)).toBe(0)
  const poll = f.receipts.find((r) => r.result === 'lane-poll' && r.status === 4)
  expect(poll).toMatchObject({
    retryable: true,
    phase: 'active',
    phaseDeadline: f.start + 180 * 60_000,
    deadline,
  })
  expect(() => verifyDriverResume(poll, deadline, f.store.now())).not.toThrow()
  expect(f.merges()).toBe(1)
  const h = f.store.inspect().state.entries[0].history[0]
  expect(h.mergeStartedAt).toBe(f.start + 120 * 60_000)
  expect(h.mergeExpires).toBe(f.start + 180 * 60_000)
})

it.each(['active', 'expired', 'unknown'])(
  'resume after cached CI expiry uses the canonical %s phase',
  (kind) => {
    const f = observationFixture(),
      h = f.store.inspect().state.entries[0].history[0]
    f.deps.sleep(359 * 60_000)
    if (kind !== 'expired')
      f.store.activate(h.generation, { pr: 456, head: N, main: M }, { armed: true })
    if (kind === 'unknown') f.store.beginMerge(h.generation, { armed: true })
    f.deps.sleep(2 * 60_000)
    const before = f.store.inspect().digest
    expect(f.follow(0, f.start + 600 * 60_000)).toBe(
      kind === 'active' ? 0 : kind === 'expired' ? 6 : 1
    )
    const state = f.store.inspect().state,
      current = state.entries[0]
    expect(current.attempts).toBe(1)
    expect(current.history).toHaveLength(1)
    expect(current.history[0].ciDeadline).toBe(h.ciDeadline)
    expect(current.history[0].generation).toBe(h.generation)
    expect(f.merges()).toBe(kind === 'active' ? 1 : 0)
    if (kind === 'active') {
      expect(current.status).toBe('done')
      expect(current.history[0].mergeStartedAt).toBe(f.start + 359 * 60_000)
      expect(current.history[0].mergeExpires).toBe(f.start + 419 * 60_000)
    } else if (kind === 'expired') {
      expect(state.active).toBeNull()
      expect(current.status).toBe('needs-human')
    } else expect(f.store.inspect().digest).toBe(before)
  }
)

it('merge child deadline leaves a separate parent readback grace', () => {
  const f = observationFixture(),
    original = f.deps.merge
  let observed = false
  f.deps.merge = (args, cwd, options) => {
    if (!args.includes('--observe-ci-once')) {
      const deadline = Number(args[args.indexOf('--deadline') + 1])
      expect(options.timeout - (deadline - f.store.now())).toBeGreaterThanOrEqual(30_000)
      observed = true
    }
    return original(args, cwd, options)
  }
  expect(f.follow()).toBe(0)
  expect(observed).toBe(true)
  expect(f.merges()).toBe(1)
})
it('a known child yield writes the typed receipt that permits the next driver entry', () => {
  const f = observationFixture(),
    original = f.deps.merge,
    source = { pr: 123, head: H, bodyDigest: laneHash('source') }
  f.deps.merge = (args, ...rest) => {
    if (args.includes('--observe-ci-once')) return original(args, ...rest)
    const generation = f.store.inspect().state.entries[0].history.at(-1).generation
    f.store.yield(source, 'known owner main drift', generation)
    return { status: 5, out: '', err: 'owner yielded before submission' }
  }
  expect(f.follow()).toBe(5)
  expect(f.receipts.at(-1)).toMatchObject({
    schema: 'global-lane-follow/v2',
    result: 'lane-yielded',
    code: 5,
  })
  const path = join(f.store.dir, 'driver.ndjson')
  writeFileSync(path, f.receipts.map((r) => JSON.stringify(r)).join('\n') + '\n')
  expect(driverEntry(path, `123:${H}`, f.store.now()).mode).toBe('fresh')
  expect(f.store.inspect().state.entries[0]).toMatchObject({ attempts: 1, status: 'waiting' })
  expect(f.store.inspect().state.active).toBeNull()
  expect(f.merges()).toBe(0)
})
